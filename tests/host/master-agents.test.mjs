/**
 * Host test: Master agent and model proposals (M10.4) over the real roadmap
 * service, the real agents service on a temp repo, and the master_* tools.
 * A proposal changes nothing until the human confirms it; Confirm writes the
 * stored definitions (M12.4) on the shared write slot, never the file.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { resolveConfig } from '../../src/core/config.mjs'
import { agentTables, memoryTable } from '../../src/core/store.mjs'
import { createAgentService } from '../../src/features/agents/service.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { createTools } from '../../src/tools.mjs'

const ROADMAP = `# Roadmap: Master agents fixture

## M1: Foundation
### M1.1: CI setup
- Done when: pipeline green on PR
- Depends: —
`
const REVIEWER = '---\nname: reviewer\ndescription: Reviews diffs.\n---\n\nFind bugs.\n'

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}

let root
let counter = 0
before(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'roadmap-master-agents-')) })
after(async () => { if (root !== undefined) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }) })

async function setup() {
  counter += 1
  const repo = path.join(root, `repo${counter}`)
  mkdirSync(path.join(repo, '.agent', 'agents'), { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'Roadmap Test')
  git(repo, 'config', 'user.email', 'roadmap@test.local')
  git(repo, 'config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(repo, 'ROADMAP.md'), ROADMAP)
  await fs.writeFile(path.join(repo, '.agent', 'agents', 'reviewer.md'), REVIEWER)
  git(repo, 'add', '--', 'ROADMAP.md', '.agent')
  git(repo, 'commit', '-q', '-m', 'roadmap')

  const delivered = []
  const cancelled = []
  const sessions = {
    available: () => true,
    create: async () => 'm1',
    deliver: async (id, text) => { delivered.push({ id, text }); return { ok: true } },
    isArchived: () => false,
    exists: async () => true,
    selectModel: async () => {},
    cancel: async (id) => { cancelled.push(id) },
  }
  const models = {
    available: () => true,
    catalog: async () => ({ choices: [{ provider: 'p', model: 'big', efforts: [{ id: 'high' }] }] }),
    defaultSelection: () => ({ provider: 'p', model: 'big' }),
    check: async () => null,
  }
  const masterPorts = { sessions, modelsPort: models }
  const config = resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 1000 })
  const service = createRoadmapService({ table: memoryTable(), config, masterSessions: memoryTable(), masterProposals: memoryTable(), masterPorts })
  const agents = createAgentService({
    rootOf: projectId => service.projectRoot(projectId),
    mappings: agentTables({ mappings: memoryTable(), delegations: memoryTable(), definitions: memoryTable() }),
    models,
    // The kernel's write slot, as index.mjs wires it: Confirm must not re-enter it.
    serialize: service.serialize,
    revision: service.bumpAgentsRevision,
    republish: service.republishShown,
  })
  masterPorts.agents = agents
  const projectId = await service.projectForCwd(repo)
  await service.masterOpen(projectId)
  const tools = createTools({ service, config, cwdOf: () => repo })
  const call = (name, args, id = 'm1') => tools.find(t => t.name === name).execute(args, { agent: { session: { header: { id } } } })
  const file = path.join(repo, '.agent', 'agents', 'reviewer.md')
  return { repo, service, agents, projectId, call, file, delivered, cancelled, masterPorts }
}
const idOf = text => /^Proposal (\S+) \(pending\)/.exec(text)?.[1]

test('an agent edit changes the stored definition only after Confirm; the file waits for an export', async () => {
  const f = await setup()
  try {
    const text = await f.call('master_propose_agent_upsert', { name: 'reviewer', description: 'Reviews diffs and tests.', body: 'Find bugs and gaps.' })
    assert.match(text, /^Proposal \S+ \(pending\): Edit agent reviewer$/m)
    assert.match(text, /^\+description: "Reviews diffs and tests\."$/m)
    assert.equal(await fs.readFile(f.file, 'utf8'), REVIEWER, 'propose writes nothing')
    assert.equal((await f.agents.directory(f.projectId)).version, 0)
    const confirmed = await f.service.masterConfirm(f.projectId, idOf(text))
    assert.equal(confirmed.status, 'applied')
    assert.equal(await fs.readFile(f.file, 'utf8'), REVIEWER, 'Confirm does not dirty the main working tree')
    assert.equal((await f.agents.directory(f.projectId)).version, 1)
    await f.agents.exportFiles(f.projectId)
    assert.match(await fs.readFile(f.file, 'utf8'), /^description: "Reviews diffs and tests\."$/m)
    const reviewer = (await f.agents.list(f.projectId)).find(a => a.name === 'reviewer')
    assert.equal(reviewer.description, 'Reviews diffs and tests.')
    assert.equal(reviewer.body, 'Find bugs and gaps.')
    assert.match(f.delivered.at(-1).text, /Confirmed: Edit agent reviewer — applied\./)

    assert.match(await f.call('master_propose_agent_upsert', { name: 'reviewer', description: 'Reviews diffs and tests.', body: 'Find bugs and gaps.' }), /^Error proposal-invalid: .*changes nothing/)
    assert.match(await f.call('master_propose_agent_upsert', { name: 'Bad Name', description: 'x', body: 'y' }), /^Error proposal-invalid:/)
    assert.match(await f.call('master_propose_agent_remove', { name: 'reviewer' }, 'w9'), /^Error not-master:/)
  } finally {
    await f.service.close?.()
  }
})

test('a board edit between propose and Confirm makes the proposal stale and keeps that edit', async () => {
  const f = await setup()
  try {
    const id = idOf(await f.call('master_propose_agent_upsert', { name: 'reviewer', description: 'Mine.', body: 'New.' }))
    await f.agents.update(f.projectId, 'reviewer', { description: 'Edited on the board.', body: 'Board body.', baseVersion: 0 })
    await assert.rejects(f.service.masterConfirm(f.projectId, id), { code: 'proposal-stale' })
    assert.equal((await f.agents.list(f.projectId)).find(a => a.name === 'reviewer').description, 'Edited on the board.')
    assert.equal((await f.service.masterInfo(f.projectId)).proposals.find(p => p.id === id).status, 'stale')
    assert.match(f.delivered.at(-1).text, /is stale: The project agents changed/)
  } finally {
    await f.service.close?.()
  }
})

test('create, model map and remove apply through the agents service on Confirm', async () => {
  const f = await setup()
  try {
    const created = idOf(await f.call('master_propose_agent_upsert', { name: 'qa', description: 'QA.', body: 'Verify.' }))
    await assert.rejects(fs.access(path.join(f.repo, '.agent', 'agents', 'qa.md')))
    const before = f.service.view(f.projectId).agentsRevision
    await f.service.masterConfirm(f.projectId, created)
    assert.ok((await f.agents.list(f.projectId)).some(a => a.name === 'qa'))
    assert.ok(f.service.view(f.projectId).agentsRevision > before, 'Confirm bumps the agents revision')
    await f.agents.exportFiles(f.projectId)
    assert.match(await fs.readFile(path.join(f.repo, '.agent', 'agents', 'qa.md'), 'utf8'), /^name: qa$/m)

    const mapText = await f.call('master_propose_model_map', { agent: 'qa', selection: { kind: 'route', provider: 'p', model: 'big', reasoning_effort: 'high' } })
    assert.match(mapText, /^-not assigned\n\+p\/big \(high\)$/m)
    assert.equal((await f.agents.list(f.projectId)).find(a => a.name === 'qa').model, null)
    await f.service.masterConfirm(f.projectId, idOf(mapText))
    const qa = (await f.agents.list(f.projectId)).find(a => a.name === 'qa')
    assert.deepEqual([qa.model, qa.status], [{ kind: 'route', provider: 'p', model: 'big', reasoningEffort: 'high' }, 'ready'])
    assert.match(await f.call('master_propose_model_map', { agent: 'qa', selection: { kind: 'route', provider: 'p', model: 'nope' } }), /^Error proposal-invalid:/)
    for (const selection of [{ kind: 'route', provider: 'p' }, { kind: 'route', model: 'big' }, { kind: 'route', provider: ' ', model: 'big' }]) {
      assert.match(await f.call('master_propose_model_map', { agent: 'qa', selection }), /^Error proposal-invalid: selection kind "route" needs "provider" and "model" \(plus optional "reasoning_effort"\)/)
    }

    const clearText = await f.call('master_propose_model_map', { agent: 'qa', selection: { kind: 'none' } })
    assert.match(clearText, /^-p\/big \(high\)\n\+not assigned$/m)
    await f.service.masterConfirm(f.projectId, idOf(clearText))
    assert.equal((await f.agents.list(f.projectId)).find(a => a.name === 'qa').model, null)

    const masterMap = await f.call('master_propose_model_map', { agent: 'master', selection: { kind: 'route', provider: 'p', model: 'big' } })
    assert.match(masterMap, /^Warning: Applies to the next New conversation\.$/m)
    const beforeMaster = f.service.view(f.projectId).agentsRevision
    await f.service.masterConfirm(f.projectId, idOf(masterMap))
    assert.deepEqual((await f.service.masterInfo(f.projectId)).model, { kind: 'route', provider: 'p', model: 'big' })
    assert.ok(f.service.view(f.projectId).agentsRevision > beforeMaster, 'a master-role model-map bumps the agents revision')

    const masterClear = await f.call('master_propose_model_map', { agent: 'master', selection: { kind: 'none' } })
    assert.match(masterClear, /^-p\/big\n\+DSH default$/m)
    await f.service.masterConfirm(f.projectId, idOf(masterClear))
    assert.deepEqual((await f.service.masterInfo(f.projectId)).model, { kind: 'default' })

    const removed = idOf(await f.call('master_propose_agent_remove', { name: 'qa' }))
    assert.ok((await f.agents.list(f.projectId)).some(a => a.name === 'qa'))
    await f.service.masterConfirm(f.projectId, removed)
    assert.ok(!(await f.agents.list(f.projectId)).some(a => a.name === 'qa'))
    await fs.access(path.join(f.repo, '.agent', 'agents', 'qa.md')) // export never deletes an agent file
  } finally {
    await f.service.close?.()
  }
})

test('message and stop tools act only on sessions in a claimed task activity tree', async () => {
  const f = await setup()
  try {
    const claim = await f.call('roadmap_claim', { task_id: 'M1.1' }, 'w1')
    assert.match(claim, /^Claimed M1\.1/)
    f.masterPorts.activityOf = id => (id === 'w1' ? { sessionId: 'w1', children: [{ sessionId: 'c1', children: [] }] } : null)
    assert.equal(await f.call('master_message_session', { session_id: 'c1', text: 'status?' }), 'Delivered to c1.')
    assert.deepEqual(f.delivered.at(-1), { id: 'c1', text: '[Roadmap master] status?' })
    assert.match(await f.call('master_stop_session', { session_id: 'w1' }), /^Stopped the running turn of w1/)
    assert.deepEqual(f.cancelled, ['w1'])
    assert.match(await f.call('master_stop_session', { session_id: 'stranger' }), /^Error session-not-supervisable:/)
    assert.match(await f.call('master_stop_session', { session_id: 'm1' }), /^Error session-not-supervisable:/)
    assert.match(await f.call('master_message_session', { session_id: 'c1', text: 'x' }, 'w1'), /^Error not-master:/)
    assert.deepEqual(f.cancelled, ['w1'])
  } finally {
    await f.service.close?.()
  }
})
