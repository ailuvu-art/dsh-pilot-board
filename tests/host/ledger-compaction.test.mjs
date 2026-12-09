import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { performance } from 'node:perf_hooks'
import test from 'node:test'
import { resolveConfig } from '../../src/core/config.mjs'
import { roadmapDomainSpec, roadmapArchiveDomainSpec } from '../../src/domain.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { archiveKey, fromDomain, DOMAIN_SPEC, ARCHIVE_DOMAIN_SPEC } from '../../src/core/store.mjs'

const require = createRequire(import.meta.url)
const total = 10_000
const projectId = 'fixture'
const epoch = 1_700_000_000_000
const config = { ...resolveConfig(), maxEventsPerProject: Infinity }

function fixture() {
  const tasks = []
  const events = []
  for (let i = 1; i <= 100; i++) {
    const taskId = `M1.${i}`
    const status = i <= 80 ? 'done' : i <= 90 ? 'in_progress' : i <= 95 ? 'blocked' : 'review'
    tasks.push([taskId, status])
    const ending = status === 'done' ? ['submit', 'approve'] : status === 'review' ? ['submit'] : status === 'blocked' ? ['block'] : []
    const kinds = ['claim', ...Array(99 - ending.length).fill('note'), ...ending]
    // Defer the last completed task's approval until after all other activity.
    if (i === 80) kinds.pop()
    for (const kind of kinds) {
      const seq = events.length + 1
      const actor = kind === 'approve' ? 'human' : 'agent'
      events.push({ seq, taskId, kind, actor, at: epoch + seq,
        ...(actor === 'agent' ? { sessionId: `session-${i}`, worktree: `/fixture/worktrees/${i}`, branch: `feature/task-${i}` } : {}),
        ...(['note', 'submit', 'block'].includes(kind) ? { text: `Update ${seq}: checked test results and recorded progress on ${taskId}.` } : {}),
      })
    }
  }
  const seq = events.length + 1
  events.push({ seq, taskId: 'M1.80', kind: 'approve', actor: 'human', at: epoch + seq })
  const text = '# Roadmap: Benchmark\n\n## M1: Delivery\n\n' + tasks.map(([id]) => `### ${id}: Deliver ${id}\n\n`).join('')
  return { tasks, events, git: { baseHead: async () => 'fixture-head', readBaseFile: async () => ({ text, commit: 'fixture-head' }) } }
}

// Dependency-free correctness coverage. Mirrors DSH's versioned per-record
// medium, but not its Zod validation or durable write machinery.
function jsonFixtureBackend(root) {
  const open = async (spec) => {
    const dir = join(root, spec.name, spec.table)
    const records = new Map()
    for (const file of await readdir(dir).catch(error => { if (error.code === 'ENOENT') return []; throw error })) {
      const { version, record } = JSON.parse(await readFile(join(dir, file), 'utf8'))
      if (version === spec.version) records.set(file.slice(0, -5), record)
    }
    return { table: () => ({
      get: key => records.get(key),
      async put(key, record) {
        const file = join(dir, `${key}.json`)
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, JSON.stringify({ version: spec.version, record }, null, 2) + '\n')
        records.set(key, record)
      },
      entries: () => records.entries(),
      async delete(key) {
        const file = join(dir, `${key}.json`)
        records.delete(key)
        await rm(file, { force: true })
        return true
      },
    }) }
  }
  return { name: 'JSON test adapter (no DSH peers)', start: () => ({ open, close: async () => {} }),
    active: { ...DOMAIN_SPEC, table: 'projects' }, archive: { ...ARCHIVE_DOMAIN_SPEC, table: 'archives' } }
}

function backend(root) {
  // An explicit request for the real backend must fail if dependencies are
  // missing or incompatible, rather than silently measuring the fallback.
  if (process.env.ROADMAP_BENCHMARK_DSH !== '1') return jsonFixtureBackend(root)
  const { DomainFacility } = require('@deepseek-ai/dsh-storage-domain')
  const { JsonStorageBackend } = require('@deepseek-ai/dsh-storage-json')
  return {
    name: `DSH JSON ${require('@deepseek-ai/dsh-storage-json/package.json').version}`,
    active: roadmapDomainSpec(), archive: roadmapArchiveDomainSpec(),
    start() {
      const json = new JsonStorageBackend(root)
      const facility = new DomainFacility({ storage: { backend: { get: () => json } }, emit() {} }, { backend: 'json' })
      return { open: spec => facility.open(spec), close: async () => { await facility.closeAll(); await json.close() } }
    },
  }
}

const statuses = view => view.milestones.flatMap(milestone => milestone.tasks.map(task => [task.id, task.status]))

test('cold load preserves every status for a persisted 10,000-event ledger without loading the archive', async t => {
  const root = await mkdtemp(join(tmpdir(), 'roadmap-compaction-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const medium = backend(root)
  const { tasks, events, git } = fixture()
  const approval = events.at(-1)
  const writer = medium.start()
  const store = fromDomain(await writer.open(medium.active), { spec: () => medium.archive, open: writer.open })
  const service = createRoadmapService({ ...store, config, git, now: () => approval.at })
  // Seed the full pre-compaction reference, then omit one approval so the
  // production write path can replay that same event and trigger compaction.
  const record = { projectId, commonDir: '/fixture/.git', repoName: 'fixture', baseBranch: 'main', roadmapPath: 'ROADMAP.md', events, updatedAt: epoch + total }
  let reference
  try {
    await store.table.put(projectId, record)
    reference = await service.refresh(projectId, { force: true })
    assert.deepEqual(reference.errors, [])
    assert.deepEqual(statuses(reference), tasks)
    await store.table.put(projectId, { ...record, events: events.slice(0, -1) })
    await service.approve({ projectId, taskId: approval.taskId })
    assert.equal(store.archives.isOpen(), true)
  } finally {
    service.close()
    await writer.close()
  }

  const reader = medium.start()
  const opens = []
  const open = spec => { opens.push(spec.name); return reader.open(spec) }
  let fresh
  try {
    const start = performance.now()
    const cold = fromDomain(await open(medium.active), { spec: () => medium.archive, open })
    fresh = createRoadmapService({ ...cold, config, git })
    const view = await fresh.refresh(projectId)
    const elapsed = performance.now() - start

    assert.deepEqual(opens, [DOMAIN_SPEC.name])
    assert.equal(cold.archives.isOpen(), false)
    assert.deepEqual(view.errors, [])
    assert.deepEqual(statuses(view), statuses(reference))
    const retained = cold.table.get(projectId).events
    const archived = await readdir(join(root, ARCHIVE_DOMAIN_SPEC.name, 'archives'))
    const retainedSeqs = new Set(retained.map(event => event.seq))
    assert.equal(retained.length, 6_000)
    assert.equal(archived.length, 4_000)
    assert.equal(retained.length + archived.length, total)
    assert.deepEqual(archived.sort(), events.filter(event => !retainedSeqs.has(event.seq))
      .map(event => `${archiveKey(projectId, event.taskId, event.seq)}.json`).sort())
    t.diagnostic(`${medium.name}; Node ${process.version}; 80 done, 10 in progress, 5 blocked, 5 in review; ${retained.length} retained + ${archived.length} archived; cold load ${elapsed.toFixed(2)} ms (target <100 ms, observed ${elapsed < 100 ? 'met' : 'not met'})`)
  } finally {
    fresh?.close()
    await reader.close()
  }
})
