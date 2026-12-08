/**
 * Host test: stored roadmaps over the real service, real git, a real socket,
 * and memory or file-backed tables (M12.2; docs/features/roadmap-store.md §9).
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { BASE_PATH, createApiHandler } from '../../src/api.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import * as gitModule from '../../src/core/git.mjs'
import { renderRoadmapMarkdown } from '../../src/core/roadmap-markdown.mjs'
import { fromDomain, memoryRoadmapTable, memoryTable } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { createTools } from '../../src/tools.mjs'

const ROADMAP = `# Roadmap: Store fixture

Shared context before the first milestone.

## M1: Foundation
Goal: the basics.

### M1.1: CI setup
Set up the pipeline.
- Done when: pipeline green on PR
- Depends: —

### M1.2: Database schema
- Done when: tables exist
- Depends: M1.1
`

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}

let root

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'roadmap-store-api-'))
})

after(async () => {
  if (root !== undefined) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
})

let repoCount = 0
/** A fresh repository with ROADMAP.md committed on main. */
async function newRepo() {
  repoCount += 1
  const repo = path.join(root, `repo${repoCount}`)
  await fs.mkdir(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'Roadmap Test')
  git(repo, 'config', 'user.email', 'roadmap@test.local')
  git(repo, 'config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(repo, 'ROADMAP.md'), ROADMAP)
  git(repo, 'add', '--', 'ROADMAP.md')
  git(repo, 'commit', '-q', '-m', 'roadmap')
  return repo
}

function newService() {
  return createRoadmapService({ table: memoryTable(), roadmaps: memoryRoadmapTable(), config: resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 1000 }) })
}

/** Serve a service on a real socket; `call` answers `{ status, body }`. */
async function serve(service) {
  const handler = createApiHandler({ service })
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const call = async (method, route, body) => {
    const headers = body === undefined ? {} : { 'content-type': 'application/json' }
    const response = await fetch(`${origin}${BASE_PATH}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await response.text()
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text) }
  }
  /** An SSE subscriber collecting parsed frames. */
  const stream = async (projectId) => {
    const controller = new AbortController()
    const response = await fetch(`${origin}${BASE_PATH}/stream?projectId=${encodeURIComponent(projectId)}`, { headers: { accept: 'text/event-stream' }, signal: controller.signal })
    const frames = []
    const decoder = new TextDecoder()
    let raw = ''
    void (async () => {
      try {
        for await (const chunk of response.body) {
          raw += decoder.decode(chunk, { stream: true })
          let index
          while ((index = raw.indexOf('\n\n')) >= 0) {
            const block = raw.slice(0, index)
            raw = raw.slice(index + 2)
            if (block.startsWith('data: ')) frames.push(JSON.parse(block.slice(6)))
          }
        }
      } catch {
        // aborted
      }
    })()
    return { frames, close: () => controller.abort() }
  }
  const stop = async () => { handler.close(); server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)) }
  return { call, stream, stop, handler }
}

const waitUntil = async (predicate, label) => {
  for (let i = 0; i < 300; i += 1) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${label}`)
}

const taskIds = view => view.milestones.map(milestone => [milestone.id, milestone.tasks.map(task => task.id)])

/** Switch a project to the database by importing ROADMAP.md; answers the view. */
async function cutover(call, projectId) {
  const switched = await call('POST', `/projects/${projectId}/roadmap/source`, { source: 'db', baseConfigVersion: 1 })
  assert.equal(switched.status, 200, JSON.stringify(switched.body))
  return switched.body
}

test('cutover imports ROADMAP.md; CRUD, ordering, drop/restore, dependency rules and 409 stale versions', async () => {
  const repo = await newRepo()
  const service = newService()
  const { call, stop } = await serve(service)
  try {
    const projectId = await service.projectForCwd(repo)
    const base = `/projects/${projectId}/roadmap`

    const before = await call('GET', base)
    assert.deepEqual(before.body, { source: 'git', version: 0, roadmap: null })
    const gitView = await call('GET', `/view?projectId=${projectId}`)
    assert.equal(gitView.body.project.roadmapSource, 'git')
    assert.equal(gitView.body.project.roadmapVersion, null)
    assert.equal(gitView.body.project.configVersion, 1)
    assert.match(gitView.body.project.baseCommit, /^[0-9a-f]{40}$/)

    // Editing is refused while the project reads git.
    const refused = await call('PUT', `${base}/meta`, { baseVersion: 0, title: 'x' })
    assert.deepEqual([refused.status, refused.body.code], [409, 'roadmap-source-git'])

    const view = await cutover(call, projectId)
    assert.deepEqual([view.project.roadmapSource, view.project.roadmapVersion, view.project.configVersion, view.project.baseCommit], ['db', 1, 2, null])
    assert.deepEqual(taskIds(view), [['M1', ['M1.1', 'M1.2']]])
    assert.equal(view.roadmap.preamble, 'Shared context before the first milestone.')
    assert.equal(view.roadmap.importedFrom.path, 'ROADMAP.md')
    assert.match(view.roadmap.importedFrom.commit, /^[0-9a-f]{40}$/)

    // A stale config version on the next switch.
    const staleConfig = await call('POST', `${base}/source`, { source: 'git', baseConfigVersion: 1 })
    assert.deepEqual([staleConfig.status, staleConfig.body.code, staleConfig.body.configVersion], [409, 'config-version-conflict', 2])

    // Create a milestone (id allocated) and a task depending on M1.2.
    const milestone = await call('POST', `${base}/milestones`, { baseVersion: 1, title: 'Delivery', description: 'Ship it.' })
    assert.equal(milestone.status, 201)
    assert.equal(milestone.body.milestone.id, 'M2')
    assert.equal(milestone.body.project.roadmapVersion, 2)
    assert.equal(milestone.body.roadmap.version, 2)

    const stale = await call('POST', `${base}/milestones`, { baseVersion: 1, title: 'Late' })
    assert.deepEqual([stale.status, stale.body.code, stale.body.version], [409, 'roadmap-version-conflict', 2])
    assert.equal(stale.body.roadmap.version, 2)
    const missing = await call('POST', `${base}/milestones`, { title: 'No version' })
    assert.deepEqual([missing.status, missing.body.code], [400, 'bad-request'])

    const task = await call('POST', `${base}/milestones/M2/tasks`, { baseVersion: 2, title: 'Release', doneWhen: 'tagged', depends: ['M1.2'] })
    assert.equal(task.status, 201)
    assert.deepEqual([task.body.task.id, task.body.task.depends], ['M2.1', ['M1.2']])
    const explicit = await call('POST', `${base}/milestones/M2/tasks`, { baseVersion: 3, id: 'M2.1', title: 'Again' })
    assert.deepEqual([explicit.status, explicit.body.code], [409, 'duplicate-roadmap-id'])
    const unknownMilestone = await call('POST', `${base}/milestones/M9/tasks`, { baseVersion: 3, title: 'Nowhere' })
    assert.deepEqual([unknownMilestone.status, unknownMilestone.body.code], [404, 'unknown-milestone'])

    // Dependency rules: unknown id and cycles are refused; nothing is written.
    const unknownDep = await call('PUT', `${base}/tasks/M1.1`, { baseVersion: 3, depends: ['M7.7'] })
    assert.deepEqual([unknownDep.status, unknownDep.body.code], [400, 'invalid-roadmap-edit'])
    assert.equal(unknownDep.body.errors[0].code, 'unknown-dependency')
    const cycle = await call('PUT', `${base}/tasks/M1.1`, { baseVersion: 3, depends: ['M2.1'] })
    assert.deepEqual([cycle.status, cycle.body.code], [400, 'invalid-roadmap-edit'])
    assert.ok(cycle.body.errors.some(error => error.code === 'dependency-cycle'), JSON.stringify(cycle.body.errors))
    const multilineTitle = await call('PUT', `${base}/tasks/M1.1`, { baseVersion: 3, title: 'two\nlines' })
    assert.deepEqual([multilineTitle.status, multilineTitle.body.code], [400, 'invalid-roadmap-edit'])
    assert.equal((await call('GET', base)).body.version, 3)

    // Update (including free Markdown headings in db mode), order, drop and restore.
    const renamed = await call('PUT', `${base}/tasks/M1.1`, { baseVersion: 3, title: 'CI pipeline', description: 'text\n## Subheading allowed in DB', doneWhen: 'green\nfast' })
    assert.equal(renamed.status, 200)
    assert.deepEqual([renamed.body.task.title, renamed.body.task.description, renamed.body.task.doneWhen], ['CI pipeline', 'text\n## Subheading allowed in DB', 'green\nfast'])
    const ordered = await call('PUT', `${base}/order/milestones`, { baseVersion: 4, milestoneIds: ['M2', 'M1'] })
    assert.deepEqual(taskIds(ordered.body), [['M2', ['M2.1']], ['M1', ['M1.1', 'M1.2']]])
    const badOrder = await call('PUT', `${base}/order/milestones`, { baseVersion: 5, milestoneIds: ['M2'] })
    assert.deepEqual([badOrder.status, badOrder.body.code], [400, 'invalid-roadmap-edit'])
    const tasksOrdered = await call('PUT', `${base}/order/milestones/M1/tasks`, { baseVersion: 5, taskIds: ['M1.2', 'M1.1'] })
    assert.deepEqual(taskIds(tasksOrdered.body)[1], ['M1', ['M1.2', 'M1.1']])
    const dropped = await call('PUT', `${base}/milestones/M2`, { baseVersion: 6, dropped: { reason: 'Not now' } })
    assert.match(dropped.body.milestone.dropped.date, /^\d{4}-\d{2}-\d{2}$/)
    assert.equal(dropped.body.milestones[0].tasks[0].status, 'dropped')
    const restored = await call('PUT', `${base}/milestones/M2`, { baseVersion: 7, dropped: null })
    assert.equal(restored.body.milestone.dropped, null)
    assert.equal(restored.body.milestones[0].tasks[0].status, 'todo')

    // Delete guards: dependents, then an active claim.
    const dependents = await call('DELETE', `${base}/tasks/M1.2`, { baseVersion: 8 })
    assert.deepEqual([dependents.status, dependents.body.code, dependents.body.dependents], [409, 'task-has-dependents', ['M2.1']])
    await service.claim({ sessionId: 's-active', cwd: repo, taskId: 'M1.1' })
    const active = await call('DELETE', `${base}/tasks/M1.1`, { baseVersion: 8 })
    assert.deepEqual([active.status, active.body.code], [409, 'task-active'])
    const removed = await call('DELETE', `${base}/tasks/M2.1`, { baseVersion: 8 })
    assert.deepEqual([removed.status, removed.body.removed.id, removed.body.project.roadmapVersion], [200, 'M2.1', 9])
    const removedMilestone = await call('DELETE', `${base}/milestones/M2`, { baseVersion: 9 })
    assert.deepEqual(taskIds(removedMilestone.body), [['M1', ['M1.2', 'M1.1']]])

    // Meta.
    const meta = await call('PUT', `${base}/meta`, { baseVersion: 10, title: 'Renamed', preamble: 'New context.' })
    assert.deepEqual([meta.body.title, meta.body.roadmap.preamble, meta.body.roadmap.version], ['Renamed', 'New context.', 11])

    // The claim survived every edit: ledger continuity.
    assert.equal(meta.body.milestones[0].tasks.find(entry => entry.id === 'M1.1').status, 'in_progress')
  } finally {
    await stop()
    await service.close()
  }
})

test('ROADMAP.md import/export round-trip: canonical export, byte-identical re-export, export-file and rollback', async () => {
  const repo = await newRepo()
  const service = newService()
  const { call, stop } = await serve(service)
  try {
    const projectId = await service.projectForCwd(repo)
    const base = `/projects/${projectId}/roadmap`
    // Import works in git mode too, staging a document before cutover.
    const staged = await call('POST', `${base}/import`, { baseVersion: 0 })
    assert.equal(staged.status, 200, JSON.stringify(staged.body))
    assert.equal(staged.body.roadmap.version, 1)
    assert.equal(staged.body.project.roadmapSource, 'git')

    const exported = await call('GET', `${base}/export?source=db`)
    assert.deepEqual([exported.body.version, exported.body.filename], [1, 'ROADMAP.md'])
    assert.equal(exported.body.markdown, renderRoadmapMarkdown(staged.body.roadmap))
    const gitExport = await call('GET', `${base}/export?source=git`)
    assert.deepEqual([gitExport.body.markdown, gitExport.body.version], [ROADMAP, null])

    // Re-import the export: the same semantic document, the same bytes.
    const again = await call('POST', `${base}/import`, { baseVersion: 1, from: 'markdown', markdown: exported.body.markdown })
    assert.equal(again.body.roadmap.version, 2)
    assert.equal(again.body.roadmap.importedFrom, null)
    assert.equal((await call('GET', `${base}/export?source=db`)).body.markdown, exported.body.markdown)
    const { version: _v1, updatedAt: _u1, importedFrom: _i1, ...first } = staged.body.roadmap
    const { version: _v2, updatedAt: _u2, importedFrom: _i2, ...second } = again.body.roadmap
    assert.deepEqual(second, first)

    // A lossy file is refused with its line, and nothing is written.
    const lossy = await call('POST', `${base}/import`, { baseVersion: 2, from: 'markdown', markdown: `${ROADMAP}\n## Notes\nlost text\n` })
    assert.deepEqual([lossy.status, lossy.body.code], [422, 'roadmap-invalid'])
    assert.equal((await call('GET', base)).body.version, 2)

    // Cutover keeps the staged document; edit it; roll back with an export to the working tree.
    const switched = await call('POST', `${base}/source`, { source: 'db', baseConfigVersion: 1 })
    assert.deepEqual([switched.body.project.roadmapVersion, switched.body.roadmap.version], [2, 2])
    await call('POST', `${base}/milestones`, { baseVersion: 2, title: 'Added in the database' })
    const file = await call('POST', `${base}/export-file`, {})
    assert.equal(file.status, 200, JSON.stringify(file.body))
    assert.equal(file.body.commit, null)
    const written = await fs.readFile(path.join(repo, 'ROADMAP.md'), 'utf8')
    assert.match(written, /## M2: Added in the database/)
    assert.equal(file.body.bytes, Buffer.byteLength(written))

    // Git mode shows the base branch file; database edits stay stored.
    const rolledBack = await call('POST', `${base}/source`, { source: 'git', baseConfigVersion: 2 })
    assert.equal(rolledBack.status, 200, JSON.stringify(rolledBack.body))
    assert.deepEqual([rolledBack.body.project.roadmapSource, rolledBack.body.project.configVersion], ['git', 3])
    assert.deepEqual(taskIds(rolledBack.body), [['M1', ['M1.1', 'M1.2']]])
    assert.equal((await call('GET', base)).body.version, 3)

    // baseConfigVersion is required on every switch request.
    for (const body of [{ source: 'db' }, { source: 'db', baseConfigVersion: null }, { source: 'db', baseConfigVersion: '3' }]) {
      const unversioned = await call('POST', `${base}/source`, body)
      assert.deepEqual([unversioned.status, unversioned.body.code], [400, 'bad-request'], JSON.stringify(body))
    }
    assert.equal((await call('GET', `/view?projectId=${projectId}`)).body.project.roadmapSource, 'git')

    // A no-op switch writes nothing and does not compare the config version.
    const noop = await call('POST', `${base}/source`, { source: 'git', baseConfigVersion: 99 })
    assert.deepEqual([noop.status, noop.body.project.configVersion], [200, 3])

    // Commit the database roadmap to main, then switch back to the stored document.
    git(repo, 'checkout', '--', 'ROADMAP.md')
    const back = await call('POST', `${base}/source`, { source: 'db', baseConfigVersion: 3, mode: 'existing' })
    assert.deepEqual(taskIds(back.body).map(([id]) => id), ['M1', 'M2'])
    const committed = await call('POST', `${base}/export-file`, { commitToBase: true })
    assert.equal(committed.status, 200, JSON.stringify(committed.body))
    assert.match(committed.body.commit, /^[0-9a-f]{40}$/)
    assert.equal(git(repo, 'show', 'main:ROADMAP.md') + '\n', (await call('GET', `${base}/export`)).body.markdown)

    // Agent tool: a bounded preview of the active roadmap.
    const tools = createTools({ service, config: resolveConfig(), cwdOf: () => repo })
    const tool = tools.find(definition => definition.name === 'roadmap_export_markdown')
    const text = await tool.execute({ milestone_id: 'M2' }, { agent: { session: { header: { id: 'agent-1' } } } })
    assert.match(text, /^Source: database, version 3\./)
    assert.match(text, /## M2: Added in the database/)
    assert.doesNotMatch(text, /## M1:/)
  } finally {
    await stop()
    await service.close()
  }
})

test('settings: baseConfigVersion guards a stale editor and every write bumps configVersion', async () => {
  const repo = await newRepo()
  const service = newService()
  const { call, stop } = await serve(service)
  try {
    const projectId = await service.projectForCwd(repo)
    const ok = await call('PUT', `/projects/${projectId}/settings`, { verifyCommand: 'npm test', baseConfigVersion: 1 })
    assert.deepEqual([ok.status, ok.body.project.configVersion], [200, 2])
    const stale = await call('PUT', `/projects/${projectId}/settings`, { verifyCommand: 'npm run check', baseConfigVersion: 1 })
    assert.deepEqual([stale.status, stale.body.code, stale.body.configVersion], [409, 'config-version-conflict', 2])
    const unguarded = await call('PUT', `/projects/${projectId}/settings`, { verifyCommand: 'npm run check' })
    assert.deepEqual([unguarded.status, unguarded.body.project.configVersion], [200, 3])
    const bad = await call('PUT', `/projects/${projectId}/settings`, { verifyCommand: 'x', baseConfigVersion: 'one' })
    assert.equal(bad.status, 400)
  } finally {
    await stop()
    await service.close()
  }
})

test('two SSE clients see a database edit immediately; a db project never polls git', async () => {
  const repo = await newRepo()
  let heads = 0
  const git = { ...gitModule, baseHead: async (...args) => { heads += 1; return gitModule.baseHead(...args) } }
  const service = createRoadmapService({ table: memoryTable(), roadmaps: memoryRoadmapTable(), git, config: resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 250 }) })
  const { call, stream, stop } = await serve(service)
  const streams = []
  try {
    const projectId = await service.projectForCwd(repo)
    await cutover(call, projectId)
    const first = await stream(projectId)
    const second = await stream(projectId)
    streams.push(first, second)
    await waitUntil(() => first.frames.length >= 1 && second.frames.length >= 1, 'initial frames')
    heads = 0
    await new Promise(resolve => setTimeout(resolve, 700))
    assert.equal(heads, 0, 'no git head check while only db-mode boards watch')
    const framesBefore = [first.frames.length, second.frames.length]
    assert.deepEqual(framesBefore, [1, 1], 'no periodic publish in db mode')

    const created = await call('POST', `/projects/${projectId}/roadmap/milestones`, { baseVersion: 1, title: 'Live' })
    assert.equal(created.status, 201)
    await waitUntil(() => first.frames.length >= 2 && second.frames.length >= 2, 'pushed frames')
    for (const client of [first, second]) {
      const frame = client.frames.at(-1)
      assert.equal(frame.project.roadmapVersion, 2)
      assert.deepEqual(frame.milestones.map(milestone => milestone.id), ['M1', 'M2'])
    }

    // Switching back to git re-arms the head check for the open boards.
    await call('POST', `/projects/${projectId}/roadmap/source`, { source: 'git', baseConfigVersion: 2 })
    heads = 0
    await waitUntil(() => heads >= 1, 'git polling after rollback')
  } finally {
    for (const client of streams) client.close()
    await stop()
    await service.close()
  }
})

test('approving a review task with its own unmerged branch is mergeable in the same answer (db mode)', async () => {
  const repo = await newRepo()
  const service = newService()
  const { call, stop } = await serve(service)
  try {
    const projectId = await service.projectForCwd(repo)
    await cutover(call, projectId)
    const worktree = path.join(root, `wt-${repoCount}`)
    git(repo, 'worktree', 'add', '-q', '-b', 'task/m1-1', worktree)
    await fs.writeFile(path.join(worktree, 'work.txt'), 'done\n')
    git(worktree, 'add', 'work.txt')
    git(worktree, 'commit', '-q', '-m', 'work')
    await service.claim({ sessionId: 's1', cwd: worktree, taskId: 'M1.1' })
    await service.submit({ sessionId: 's1', cwd: worktree, taskId: 'M1.1', text: 'ready' })
    const view = await service.approve({ projectId, taskId: 'M1.1' })
    const task = view.milestones[0].tasks.find(entry => entry.id === 'M1.1')
    assert.deepEqual([task.status, task.mergeable], ['done', true])
  } finally {
    await stop()
    await service.close()
  }
})

/** A file-backed domain double: one JSON file per record, reread on every open (a Host restart). */
function fileFacility(dir) {
  return {
    async open(spec) {
      const name = typeof spec === 'string' ? spec : spec.name
      const tables = new Map()
      const tableOf = async (table) => {
        const folder = path.join(dir, name, table)
        const records = new Map()
        for (const file of await fs.readdir(folder).catch(() => [])) records.set(file.slice(0, -5), JSON.parse(await fs.readFile(path.join(folder, file), 'utf8')))
        return {
          get: key => records.get(key),
          entries: () => records.entries(),
          get size() { return records.size },
          async put(key, value) {
            await fs.mkdir(folder, { recursive: true })
            await fs.writeFile(path.join(folder, `${key}.json`), JSON.stringify(value))
            records.set(key, value)
          },
          async delete(key) {
            await fs.rm(path.join(folder, `${key}.json`), { force: true })
            return records.delete(key)
          },
        }
      }
      for (const table of ['projects', 'qa_reports', 'qa_evidence', 'master_sessions', 'master_proposals', 'roadmaps']) tables.set(table, await tableOf(table))
      return { table: table => tables.get(table), close: async () => {} }
    },
  }
}

test('restart durability: the stored document and the source survive a new service over the same medium', async () => {
  const repo = await newRepo()
  const dir = path.join(root, `medium-${repoCount}`)
  const facility = fileFacility(dir)
  const open = async () => fromDomain(await facility.open('active'), undefined, undefined, undefined, undefined, { spec: () => 'roadmaps', open: spec => facility.open(spec) })
  const config = resolveConfig({ gitTimeoutMs: 10_000 })

  const store = await open()
  const service = createRoadmapService({ ...store, config })
  const first = await serve(service)
  let projectId
  try {
    projectId = await service.projectForCwd(repo)
    assert.equal(store.roadmaps.isOpen(), false, 'a git project never opens the roadmaps domain')
    await cutover(first.call, projectId)
    assert.equal(store.roadmaps.isOpen(), true)
    await first.call('POST', `/projects/${projectId}/roadmap/milestones`, { baseVersion: 1, title: 'Persisted' })
  } finally {
    await first.stop()
    await service.close()
    await store.close()
  }

  const reopened = await open()
  const restarted = createRoadmapService({ ...reopened, config })
  const second = await serve(restarted)
  try {
    const doc = await second.call('GET', `/projects/${projectId}/roadmap`)
    assert.deepEqual([doc.body.source, doc.body.version], ['db', 2])
    const view = await second.call('GET', `/view?projectId=${projectId}`)
    assert.deepEqual(view.body.milestones.map(milestone => milestone.title), ['Foundation', 'Persisted'])
    assert.deepEqual([view.body.project.roadmapVersion, view.body.project.configVersion], [2, 2])
  } finally {
    await second.stop()
    await restarted.close()
    await reopened.close()
  }
})

test('cutover compensation: a failed record write leaves git active and the orphan document is reused', async () => {
  const repo = await newRepo()
  const table = memoryTable()
  const roadmaps = memoryRoadmapTable()
  let failRecord = false
  const flaky = { ...table, get: key => table.get(key), entries: () => table.entries(), put: async (key, value) => {
    if (failRecord && value.roadmapSource === 'db') throw new Error('disk full')
    return table.put(key, value)
  } }
  const service = createRoadmapService({ table: flaky, roadmaps, config: resolveConfig({ gitTimeoutMs: 10_000 }) })
  const { call, stop } = await serve(service)
  try {
    const projectId = await service.projectForCwd(repo)
    failRecord = true
    const crashed = await call('POST', `/projects/${projectId}/roadmap/source`, { source: 'db', baseConfigVersion: 1 })
    assert.equal(crashed.status, 500)
    assert.equal(table.get(projectId).roadmapSource, undefined, 'the source stays git')
    assert.equal((await roadmaps.get(projectId)).version, 1, 'the document was written first')
    failRecord = false
    // An explicit import retry must name the orphan's version.
    const blind = await call('POST', `/projects/${projectId}/roadmap/source`, { source: 'db', baseConfigVersion: 1, mode: 'import', baseVersion: 0 })
    assert.deepEqual([blind.status, blind.body.code], [409, 'roadmap-version-conflict'])
    const retried = await call('POST', `/projects/${projectId}/roadmap/source`, { source: 'db', baseConfigVersion: 1 })
    assert.equal(retried.status, 200)
    assert.deepEqual([retried.body.project.roadmapSource, retried.body.project.roadmapVersion], ['db', 1])
    const empty = await call('POST', `/projects/${projectId}/roadmap/source`, { source: 'git', baseConfigVersion: 2 })
    assert.equal(empty.status, 200)
    const overwrite = await call('POST', `/projects/${projectId}/roadmap/source`, { source: 'db', baseConfigVersion: 3, mode: 'empty' })
    assert.deepEqual([overwrite.status, overwrite.body.code], [409, 'roadmap-empty'])
    const replaced = await call('POST', `/projects/${projectId}/roadmap/source`, { source: 'db', baseConfigVersion: 3, mode: 'empty', allowOverwrite: true, baseVersion: 1 })
    assert.deepEqual([replaced.status, replaced.body.project.roadmapVersion, replaced.body.milestones.length], [200, 2, 0])
  } finally {
    await stop()
    await service.close()
  }
})

test('meta edits normalize like every other edit: trailing newline, padded title, blank title', async () => {
  const repo = await newRepo()
  const service = newService()
  const { call, stop } = await serve(service)
  try {
    const projectId = await service.projectForCwd(repo)
    await cutover(call, projectId)
    const meta = await call('PUT', `/projects/${projectId}/roadmap/meta`, { baseVersion: 1, title: '  New  ', preamble: 'Context.\n\n' })
    assert.equal(meta.status, 200, JSON.stringify(meta.body))
    assert.deepEqual([meta.body.roadmap.title, meta.body.roadmap.preamble], ['New', 'Context.'])
    const blank = await call('PUT', `/projects/${projectId}/roadmap/meta`, { baseVersion: 2, title: '   ' })
    assert.equal(blank.body.roadmap.title, null)
  } finally {
    await stop()
    await service.close()
  }
})

test('a running merge refuses deletes and source switches first (integration-running)', async () => {
  const repo = await newRepo()
  const service = newService()
  const { call, stop } = await serve(service)
  try {
    const projectId = await service.projectForCwd(repo)
    await cutover(call, projectId)
    await service.claim({ sessionId: 's1', cwd: repo, taskId: 'M1.1' })
    service.setIntegrating(projectId, { taskId: 'M1.1', step: 'preflight' })
    const task = await call('DELETE', `/projects/${projectId}/roadmap/tasks/M1.1`, { baseVersion: 1 })
    assert.deepEqual([task.status, task.body.code], [409, 'integration-running'])
    const milestone = await call('DELETE', `/projects/${projectId}/roadmap/milestones/M1`, { baseVersion: 1 })
    assert.deepEqual([milestone.status, milestone.body.code], [409, 'integration-running'])
    const source = await call('POST', `/projects/${projectId}/roadmap/source`, { source: 'git', baseConfigVersion: 2 })
    assert.deepEqual([source.status, source.body.code], [409, 'integration-running'])
    service.setIntegrating(projectId, null)
    const active = await call('DELETE', `/projects/${projectId}/roadmap/tasks/M1.1`, { baseVersion: 1 })
    assert.deepEqual([active.status, active.body.code], [409, 'task-active'])
    assert.equal((await call('GET', `/projects/${projectId}/roadmap`)).body.version, 1)
  } finally {
    await stop()
    await service.close()
  }
})

test('rollback compensation: the export is written first; a failed record write keeps the database source', async () => {
  const repo = await newRepo()
  const table = memoryTable()
  let failRollback = false
  const flaky = { ...table, get: key => table.get(key), entries: () => table.entries(), put: async (key, value) => {
    if (failRollback && value.roadmapSource === 'git') throw new Error('disk full')
    return table.put(key, value)
  } }
  const service = createRoadmapService({ table: flaky, roadmaps: memoryRoadmapTable(), config: resolveConfig({ gitTimeoutMs: 10_000 }) })
  const { call, stop } = await serve(service)
  try {
    const projectId = await service.projectForCwd(repo)
    await cutover(call, projectId)
    await call('POST', `/projects/${projectId}/roadmap/milestones`, { baseVersion: 1, title: 'Only in the database' })
    failRollback = true
    const crashed = await call('POST', `/projects/${projectId}/roadmap/source`, { source: 'git', baseConfigVersion: 2, exportToFile: true })
    assert.equal(crashed.status, 500)
    assert.equal(table.get(projectId).roadmapSource, 'db', 'the source stays db')
    assert.match(await fs.readFile(path.join(repo, 'ROADMAP.md'), 'utf8'), /## M2: Only in the database/, 'the export was written first')
    failRollback = false
    const retried = await call('POST', `/projects/${projectId}/roadmap/source`, { source: 'git', baseConfigVersion: 2, exportToFile: true })
    assert.deepEqual([retried.status, retried.body.project.roadmapSource], [200, 'git'])
    assert.equal((await call('GET', `/projects/${projectId}/roadmap`)).body.version, 2, 'the document is kept')
  } finally {
    await stop()
    await service.close()
  }
})

test('parse before put: a document the storage schema rejects is never written', async () => {
  const repo = await newRepo()
  const roadmaps = memoryRoadmapTable()
  let reject = false
  const parseRoadmapDoc = doc => {
    if (reject) throw new Error('invalid-record: schema refused')
    return doc
  }
  const service = createRoadmapService({ table: memoryTable(), roadmaps, parseRoadmapDoc, config: resolveConfig({ gitTimeoutMs: 10_000 }) })
  const { call, stop } = await serve(service)
  try {
    const projectId = await service.projectForCwd(repo)
    await cutover(call, projectId)
    reject = true
    const refused = await call('POST', `/projects/${projectId}/roadmap/milestones`, { baseVersion: 1, title: 'Never stored' })
    assert.deepEqual([refused.status, refused.body.code], [422, 'roadmap-invalid'])
    assert.equal((await roadmaps.get(projectId)).version, 1)
  } finally {
    await stop()
    await service.close()
  }
})
