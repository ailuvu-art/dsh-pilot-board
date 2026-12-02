/**
 * Host test (M12.4; docs/features/roadmap-store.md §7.3, §9): stored agent
 * definitions and per-project config over the real roadmap service, the real
 * agents service sharing its write slot, real git, a real socket, and a
 * file-backed storage double that is reread on every open (a Host restart).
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
import { fromDomain } from '../../src/core/store.mjs'
import { listAgents, parseAgentFile, GENERATED_HEADER } from '../../src/features/agents/directory.mjs'
import { createAgentService } from '../../src/features/agents/service.mjs'
import { createRoadmapService } from '../../src/service.mjs'

const ROADMAP = '# Roadmap: Agents fixture\n\n## M1: Foundation\n\n### M1.1: CI setup\n- Done when: green\n- Depends: —\n'

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}

let root
before(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'agents-store-sync-')) })
after(async () => { if (root !== undefined) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }) })

let count = 0
async function newRepo() {
  count += 1
  const repo = path.join(root, `repo${count}`)
  await fs.mkdir(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'T')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(repo, 'ROADMAP.md'), ROADMAP)
  git(repo, 'add', '--', 'ROADMAP.md')
  git(repo, 'commit', '-q', '-m', 'roadmap')
  return repo
}

/** One JSON file per record, reread on every open. */
function fileFacility(dir) {
  return {
    async open(spec) {
      const name = typeof spec === 'string' ? spec : spec.name
      const tables = new Map()
      for (const table of ['projects', 'qa_reports', 'qa_evidence', 'master_sessions', 'master_proposals', 'mappings', 'delegations', 'definitions']) {
        const folder = path.join(dir, name, table)
        const records = new Map()
        for (const file of await fs.readdir(folder).catch(() => [])) records.set(file.slice(0, -5), JSON.parse(await fs.readFile(path.join(folder, file), 'utf8')))
        tables.set(table, {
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
        })
      }
      return { table: table => tables.get(table), close: async () => {} }
    },
  }
}

/** The Host wiring of index.mjs over one medium: kernel, agents on its write slot, HTTP. */
async function boot(dir) {
  const facility = fileFacility(dir)
  const store = fromDomain(await facility.open('active'), undefined, undefined, { spec: () => 'agents', open: spec => facility.open(spec) })
  const service = createRoadmapService({ ...store, config: resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 60_000 }) })
  const agents = createAgentService({
    rootOf: projectId => service.projectRoot(projectId),
    mappings: store.agents,
    serialize: service.serialize,
    revision: service.bumpAgentsRevision,
    republish: service.republishShown,
  })
  const handler = createApiHandler({ service, agents })
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}${BASE_PATH}`
  const call = async (method, route, body) => {
    const response = await fetch(`${origin}${route}`, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await response.text()
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text) }
  }
  const stream = async (projectId) => {
    const controller = new AbortController()
    const response = await fetch(`${origin}/stream?projectId=${encodeURIComponent(projectId)}`, { headers: { accept: 'text/event-stream' }, signal: controller.signal })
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
  const stop = async () => {
    handler.close()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    await service.close()
    await store.close()
  }
  return { service, agents, call, stream, stop }
}

const waitUntil = async (predicate, label) => {
  for (let i = 0; i < 300; i += 1) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${label}`)
}

test('agent definitions and project config persist across a Host restart without touching the repository', async () => {
  const repo = await newRepo()
  const dir = path.join(root, `medium-${count}`)
  const first = await boot(dir)
  let projectId
  try {
    projectId = await first.service.projectForCwd(repo)
    const agentsPath = `/projects/${projectId}/agents`
    assert.equal((await first.call('POST', agentsPath, { name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.', baseVersion: 0 })).status, 201)
    assert.equal((await first.call('PUT', `${agentsPath}/reviewer`, { description: 'Reviews diffs and tests.', body: 'Find bugs.', baseVersion: 1 })).status, 200)
    const settings = await first.call('PUT', `/projects/${projectId}/settings`, { verifyCommand: 'npm test', baseConfigVersion: 1 })
    assert.equal(settings.status, 200, JSON.stringify(settings.body))
    assert.equal(git(repo, 'status', '--porcelain'), '', 'no repository file changed')
  } finally {
    await first.stop()
  }
  const second = await boot(dir)
  try {
    const listed = await second.call('GET', `/projects/${projectId}/agents`)
    assert.deepEqual([listed.body.version, listed.body.agents.map(a => [a.name, a.description])], [2, [['reviewer', 'Reviews diffs and tests.']]])
    const view = await second.call('GET', `/view?projectId=${projectId}`)
    assert.deepEqual([view.body.project.verifyCommand, view.body.project.configVersion], ['npm test', 2])
  } finally {
    await second.stop()
  }
})

test('two SSE clients see agent and config changes at once; stale writes are 409 and change nothing', async () => {
  const repo = await newRepo()
  const host = await boot(path.join(root, `medium-${count}`))
  const a = { stream: null }
  const b = { stream: null }
  try {
    const projectId = await host.service.projectForCwd(repo)
    await host.call('GET', `/view?projectId=${projectId}`)
    a.stream = await host.stream(projectId)
    b.stream = await host.stream(projectId)
    await waitUntil(() => a.stream.frames.length > 0 && b.stream.frames.length > 0, 'initial frames')
    const revision0 = a.stream.frames.at(-1).agentsRevision ?? 0

    const agentsPath = `/projects/${projectId}/agents`
    await host.call('POST', agentsPath, { name: 'qa', description: 'Checks.', body: 'Check.', baseVersion: 0 })
    for (const client of [a, b]) await waitUntil(() => (client.stream.frames.at(-1)?.agentsRevision ?? 0) > revision0, 'agentsRevision bump')

    const stale = await host.call('PUT', `${agentsPath}/qa`, { description: 'Old editor.', body: 'Check.', baseVersion: 0 })
    assert.deepEqual([stale.status, stale.body.code, stale.body.version], [409, 'agent-conflict', 1])
    assert.equal(stale.body.agents[0].description, 'Checks.')
    const staleImport = await host.call('POST', `${agentsPath}/import`, { baseVersion: 0 })
    assert.deepEqual([staleImport.status, staleImport.body.code], [409, 'agent-conflict'])
    assert.equal((await host.call('GET', agentsPath)).body.version, 1)

    await host.call('PUT', `/projects/${projectId}/settings`, { verifyCommand: 'npm run check', baseConfigVersion: 1 })
    for (const client of [a, b]) await waitUntil(() => client.stream.frames.at(-1)?.project?.verifyCommand === 'npm run check', 'settings frame')
    assert.equal(a.stream.frames.at(-1).project.configVersion, 2)
    const staleSettings = await host.call('PUT', `/projects/${projectId}/settings`, { verifyCommand: 'rm -rf', baseConfigVersion: 1 })
    assert.deepEqual([staleSettings.status, staleSettings.body.code, staleSettings.body.configVersion], [409, 'config-version-conflict', 2])
    assert.equal((await host.call('GET', `/view?projectId=${projectId}`)).body.project.verifyCommand, 'npm run check')
  } finally {
    a.stream?.close()
    b.stream?.close()
    await host.stop()
  }
})

test('export writes .agent/agents and the Codex copy the M7.4 CLIs discover through the links', async () => {
  const repo = await newRepo()
  const host = await boot(path.join(root, `medium-${count}`))
  try {
    const projectId = await host.service.projectForCwd(repo)
    const agentsPath = `/projects/${projectId}/agents`
    await host.call('POST', agentsPath, { name: 'reviewer', description: 'Reviews "diffs": carefully.', body: '# Role\n\nFind bugs.', baseVersion: 0 })
    await host.call('POST', agentsPath, { name: 'qa', description: 'Checks.', body: 'Check.', baseVersion: 1 })
    const linked = await host.call('POST', `/projects/${projectId}/agent-links`, {})
    assert.equal(linked.status, 200, JSON.stringify(linked.body))
    assert.deepEqual([linked.body.links.map(link => link.state), linked.body.syncStatus], [['linked', 'linked', 'linked', 'linked'], 'synced'])

    // Claude Code reads .claude/agents/<name>.md: YAML frontmatter with name and description.
    for (const name of ['qa', 'reviewer']) {
      const text = await fs.readFile(path.join(repo, '.claude', 'agents', `${name}.md`), 'utf8')
      const parsed = parseAgentFile(`${name}.md`, text)
      assert.equal(parsed.error, null, `${name}.md is a valid agent file`)
      assert.match(text, /^---\nname: [a-z-]+\ndescription: ".*"\n---\n\n/)
      // Codex reads .codex/agents/<name>.toml, generated from the same definition.
      const toml = await fs.readFile(path.join(repo, '.codex', 'agents', `${name}.toml`), 'utf8')
      assert.ok(toml.startsWith(GENERATED_HEADER))
      assert.match(toml, new RegExp(`^name = "${name}"$`, 'm'))
    }
    assert.deepEqual((await listAgents(repo)).map(agent => [agent.name, agent.description]), [['qa', 'Checks.'], ['reviewer', 'Reviews "diffs": carefully.']])

    // A hand edit is imported back; then an outside edit refuses export.
    await fs.writeFile(path.join(repo, '.agent/agents/qa.md'), '---\nname: qa\ndescription: Checks harder.\n---\n\nCheck twice.\n')
    const { version } = (await host.call('GET', agentsPath)).body
    const imported = await host.call('POST', `${agentsPath}/import`, { baseVersion: version, mode: 'merge' })
    assert.equal(imported.status, 200, JSON.stringify(imported.body))
    assert.deepEqual([imported.body.counts.updated, imported.body.syncStatus], [1, 'synced'])
    await fs.writeFile(path.join(repo, '.agent/agents/qa.md'), '---\nname: qa\ndescription: Outside.\n---\n\nX.\n')
    await host.call('PUT', `${agentsPath}/qa`, { description: 'Board.', body: 'Y.', baseVersion: imported.body.version })
    const refused = await host.call('POST', `${agentsPath}/export`, {})
    assert.deepEqual([refused.status, refused.body.code, refused.body.files.map(f => f.name)], [409, 'agent-file-conflict', ['qa']])
    assert.match(await fs.readFile(path.join(repo, '.agent/agents/qa.md'), 'utf8'), /Outside/)
  } finally {
    await host.stop()
  }
})
