/** Delegation to project agents (M7.3; docs/features/delegate.md). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resolveConfig } from '../../src/core/config.mjs'
import { RoadmapError, fail } from '../../src/core/errors.mjs'
import { memoryTable, agentTables } from '../../src/core/store.mjs'
import { createDelegationRegistry } from '../../src/features/delegate/registry.mjs'
import { delegationPrompt, markDelegated, renderRoster } from '../../src/features/delegate/model.mjs'
import { extendService } from '../../src/features/delegate/service.mjs'
import { createSpawner } from '../../src/features/delegate/spawner.mjs'
import { createTools } from '../../src/tools.mjs'

const AGENT = { name: 'reviewer', description: 'Reviews diffs.', body: 'You review code.', extra: [], hash: 'h', error: null }
const ROUTE = { provider: 'omni', model: 'codex' }

test('delegationPrompt puts instructions first, then the task, then the assignment', () => {
  const prompt = delegationPrompt({ agent: AGENT, task: { id: 'M1.1', title: 'CI setup' }, assignment: 'Review src/ci.mjs.' })
  assert.ok(prompt.startsWith('You review code.\n'))
  assert.ok(prompt.indexOf('roadmap task M1.1: CI setup') > prompt.indexOf('You review code.'))
  assert.ok(prompt.endsWith('Review src/ci.mjs.'))
  assert.match(prompt, /Do not claim, submit, block or release roadmap tasks/)
})

test('renderRoster lists ready agents with their model, or says there are none', () => {
  assert.equal(renderRoster([{ name: 'reviewer', description: 'Reviews diffs.', route: { provider: 'omni', model: 'claude', reasoningEffort: 'high' } }]),
    'Project agents — delegate with roadmap_delegate; keep coordinating, review gating and roadmap_submit yourself:\n- reviewer — Reviews diffs. (omni/claude (high))')
  assert.match(renderRoster([]), /^No project agent is ready for delegation/)
  const long = renderRoster([{ name: 'a', description: 'x'.repeat(500), route: ROUTE }])
  assert.match(long, /… \(omni\/codex\)$/)
})

test('markDelegated marks delegated and ad hoc children, and leaves unknown rows unlabelled', () => {
  const tree = { sessionId: 's1', name: 'main', state: 'working', children: [
    { sessionId: 'c1', name: 'reviewer', state: 'working', children: [] },
    { sessionId: 'c2', name: 'explore', state: 'idle', children: [{ sessionId: 'c3', name: 'deep', state: 'idle', children: [] }] },
  ] }
  const marked = markDelegated(tree, id => (id === 'c1' ? 'reviewer' : id === 'c2' ? null : undefined))
  assert.equal('delegated' in marked, false)
  assert.equal('agent' in marked, false)
  assert.deepEqual(marked.children.map(child => [child.sessionId, child.delegated, child.agent]), [['c1', true, 'reviewer'], ['c2', false, undefined]])
  assert.equal('delegated' in marked.children[1].children[0], false, 'the registry cannot classify c3 yet')
  assert.equal(markDelegated(null, () => undefined), null)
})

test('the registry is tri-state and loads lazily; load and record repaint the card', async () => {
  const tables = agentTables({ mappings: memoryTable(), delegations: memoryTable() })
  await tables.putDelegation({ projectId: 'p1', taskId: 'M1.1', agent: 'qa', parentSessionId: 's1', childSessionId: 'old', childName: 'agent-1', ...ROUTE, at: 1 })
  let lists = 0
  let changes = 0
  const registry = createDelegationRegistry({ ...tables, listDelegations: async () => { lists += 1; return tables.listDelegations() } }, { onChange: () => { changes += 1 } })
  assert.equal(lists, 0, 'creating the registry reads nothing')
  assert.equal(registry.delegationOf('old'), undefined, 'an unloaded row is unknown, not ad hoc')
  await registry.load()
  assert.equal(changes, 1, 'a completed load repaints the card')
  assert.equal(registry.delegationOf('old'), 'qa')
  assert.equal(registry.delegationOf('missing'), null, 'a loaded registry knows an unknown child is ad hoc')
  await registry.record({ projectId: 'p1', taskId: 'M1.1', agent: 'reviewer', parentSessionId: 's1', childSessionId: 'new', childName: 'agent-2', ...ROUTE, at: 2 })
  assert.equal(registry.delegationOf('new'), 'reviewer')
  assert.equal(changes, 2, 'a record repaints the card')
  assert.equal(lists, 1)
})

test('a cold start never shows a stored delegation as ad hoc', async () => {
  const tables = agentTables({ mappings: memoryTable(), delegations: memoryTable() })
  await tables.putDelegation({ projectId: 'p1', taskId: 'M1.1', agent: 'reviewer', parentSessionId: 's1', childSessionId: 'c1', childName: 'agent-1', ...ROUTE, at: 1 })
  const registry = createDelegationRegistry(tables)
  const tree = { sessionId: 's1', name: 'main', children: [{ sessionId: 'c1', name: 'reviewer', children: [] }] }
  const before = markDelegated(tree, id => registry.delegationOf(id))
  assert.equal('delegated' in before.children[0], false, 'unknown until the stored rows are read')
  await registry.load()
  const after = markDelegated(tree, id => registry.delegationOf(id))
  assert.deepEqual([after.children[0].delegated, after.children[0].agent], [true, 'reviewer'])
})

test('the spawner starts a spawn-provider child with the mapped route and parent delivery', async () => {
  const specs = []
  const subagents = {
    getProvider: name => (name === 'spawn' ? {} : undefined),
    resolveMaxDepth: () => 1,
    startActivation: async (spec) => { specs.push(spec); return { childId: 'c1', name: 'agent-1' } },
  }
  const spawner = createSpawner({ get: name => (name === 'subagents' ? subagents : undefined) })
  assert.equal(spawner.available(), true)
  const parent = { id: 'parent' }
  const signal = new AbortController().signal
  assert.deepEqual(await spawner.start({ parent, cwd: '/wt', label: 'reviewer', route: { provider: 'omni', model: 'claude', reasoningEffort: 'high' }, prompt: 'Do it.', signal }), { childId: 'c1', name: 'agent-1' })
  assert.deepEqual(specs, [{
    provider: 'spawn', label: 'reviewer', parent, cwd: '/wt',
    prompt: [{ type: 'text', text: 'Do it.' }],
    agentOptions: { provider: 'omni', model: 'claude', reasoningEffort: 'high' },
    maxDepth: 1, signal, delivery: 'parent',
  }])
  assert.equal(createSpawner({ get: () => ({ startActivation() {}, getProvider: () => undefined }) }).available(), false)
  assert.equal(createSpawner({ get: () => undefined }).available(), false)
})

test('an empty route inherits the parent model instead of overriding it with undefined', async () => {
  const specs = []
  const subagents = {
    getProvider: () => ({}),
    startActivation: async (spec) => { specs.push(spec); return { childId: 'c1', name: 'agent-1' } },
  }
  const spawner = createSpawner({ get: name => (name === 'subagents' ? subagents : undefined) })
  await spawner.start({ parent: { id: 'parent' }, cwd: '/wt', label: 'blind-qa', route: {}, prompt: 'Verify.', signal: new AbortController().signal })
  // Keys with undefined values would overwrite the inherited provider/model and
  // make DSH throw MODEL_UNAVAILABLE before the child starts.
  assert.deepEqual(specs[0].agentOptions, {})
})

test('a partial route only overrides the fields it names', async () => {
  const specs = []
  const subagents = {
    getProvider: () => ({}),
    startActivation: async (spec) => { specs.push(spec); return { childId: 'c1', name: 'agent-1' } },
  }
  const spawner = createSpawner({ get: name => (name === 'subagents' ? subagents : undefined) })
  await spawner.start({ parent: { id: 'parent' }, cwd: '/wt', label: 'blind-qa', route: { reasoningEffort: 'high' }, prompt: 'Verify.', signal: new AbortController().signal })
  assert.deepEqual(specs[0].agentOptions, { reasoningEffort: 'high' })
})

/* ── the service ─────────────────────────────────────────────────────────── */

const TASK = { id: 'M1.1', title: 'CI setup', status: 'in_progress', claim: { sessionId: 's1', worktree: '/wt', branch: 'task/m1-1' } }
const VIEW = { project: { projectId: 'p1' }, milestones: [{ id: 'M1', tasks: [TASK] }], removedTasks: [] }

function harness({ own = ['M1.1', 'M1.1'], resolve, spawnerAvailable = true, record } = {}) {
  const calls = { refresh: 0, start: [], record: [] }
  const owned = [...own]
  const kernel = {
    projectForCwd: async () => 'p1',
    refresh: async () => {
      calls.refresh += 1
      return VIEW
    },
    ownTaskOf: () => (owned.length > 1 ? owned.shift() : owned[0]),
    findTask: (view, taskId) => ({ task: view.milestones[0].tasks.find(task => task.id === taskId) ?? null }),
  }
  const agents = {
    resolveForDelegation: resolve ?? (async (projectId, name) => {
      if (name !== 'reviewer') throw fail('agent-not-found', `No project agent named "${name}" in .agent/agents.`)
      return { agent: AGENT, route: ROUTE }
    }),
    roster: async () => [{ name: 'reviewer', description: 'Reviews diffs.', route: ROUTE }],
  }
  const spawner = {
    available: () => spawnerAvailable,
    start: async (spec) => { calls.start.push(spec); return { childId: 'child-1', name: 'agent-1' } },
  }
  const registry = { record: record ?? (async (row) => { calls.record.push(row) }) }
  const service = extendService(kernel, { delegate: { agents, spawner, registry } })
  const parent = { session: { header: { id: 's1' } } }
  const signal = new AbortController().signal
  return { service, calls, parent, signal, run: (args) => service.delegate({ sessionId: 's1', cwd: '/wt', parent, signal, ...args }) }
}

test('roadmap_delegate starts the mapped agent under the caller in the task worktree and records it', async () => {
  const h = harness()
  const result = await h.run({ name: 'reviewer', assignment: 'Review src/ci.mjs.' })
  assert.match(result.text, /^Started reviewer as subagent agent-1 on omni\/codex in \/wt\./)
  assert.equal(result.taskId, 'M1.1')
  assert.equal(result.note, 'Delegated to reviewer on omni/codex as agent-1 (session child-1).')
  assert.equal(result.warning, null)
  assert.equal(h.calls.start.length, 1)
  const [spec] = h.calls.start
  assert.equal(spec.parent, h.parent)
  assert.deepEqual([spec.cwd, spec.label, spec.route, spec.signal], ['/wt', 'reviewer', ROUTE, h.signal])
  assert.match(spec.prompt, /Review src\/ci\.mjs\./)
  assert.deepEqual(h.calls.record.map(row => [row.taskId, row.agent, row.childSessionId, row.childName, row.provider, row.model]), [['M1.1', 'reviewer', 'child-1', 'agent-1', 'omni', 'codex']])
})

test('roadmap_delegate refuses without a claim, or when the claim ends before activation', async () => {
  const none = harness({ own: [null] })
  await assert.rejects(none.run({ name: 'reviewer', assignment: 'x' }), error => error instanceof RoadmapError && error.code === 'not-claimant')
  const ended = harness({ own: ['M1.1', null] })
  await assert.rejects(ended.run({ name: 'reviewer', assignment: 'x' }), error => error.code === 'not-claimant' && /The claim on M1\.1 ended/.test(error.message) && /- reviewer/.test(error.message))
  assert.equal(ended.calls.start.length, 0)
})

test('roadmap_delegate refusals list the ready agents', async () => {
  const h = harness()
  await assert.rejects(h.run({ name: 'nobody', assignment: 'x' }), error => error.code === 'agent-not-found'
    && /- reviewer — Reviews diffs\. \(omni\/codex\)/.test(error.message))
  const unassigned = harness({ resolve: async () => { throw fail('model-not-assigned', 'Agent qa has no model yet; a human maps it on the board.') } })
  await assert.rejects(unassigned.run({ name: 'qa', assignment: 'x' }), error => error.code === 'model-not-assigned'
    && /- reviewer/.test(error.message))
  const invalid = harness({ resolve: async () => { throw fail('agent-invalid', '.agent/agents/bad.md is invalid: name is missing') } })
  await assert.rejects(invalid.run({ name: 'bad', assignment: 'x' }), error => error.code === 'agent-invalid' && /- reviewer/.test(error.message))
  assert.equal(unassigned.calls.start.length, 0)
  assert.equal(invalid.calls.start.length, 0)
})

test('every refusal lists the ready agents when the project is readable', async () => {
  const none = harness({ own: [null] })
  await assert.rejects(none.run({ name: 'reviewer', assignment: 'x' }), error => error.code === 'not-claimant' && /- reviewer — Reviews diffs\. \(omni\/codex\)/.test(error.message))
  const h = harness()
  await assert.rejects(h.run({ assignment: 'x' }), error => error.code === 'invalid-delegation' && /- reviewer — Reviews diffs\. \(omni\/codex\)/.test(error.message))
  const off = harness({ spawnerAvailable: false })
  await assert.rejects(off.run({ name: 'reviewer', assignment: 'x' }), error => error.code === 'delegate-unavailable' && /- reviewer — Reviews diffs\. \(omni\/codex\)/.test(error.message))
})

test('roadmap_delegate validates its arguments and the spawner', async () => {
  const h = harness()
  await assert.rejects(h.run({ assignment: 'x' }), error => error.code === 'invalid-delegation')
  await assert.rejects(h.run({ name: 'reviewer' }), error => error.code === 'invalid-delegation')
  await assert.rejects(h.run({ name: 'reviewer', assignment: 'x'.repeat(8 * 1024 + 1) }), error => error.code === 'invalid-delegation' && /8192 bytes/.test(error.message))
  await assert.rejects(h.run({ name: 'reviewer', assignment: 'é'.repeat(4097) }), error => error.code === 'invalid-delegation' && /8192 bytes/.test(error.message))
  const off = harness({ spawnerAvailable: false })
  await assert.rejects(off.run({ name: 'reviewer', assignment: 'x' }), error => error.code === 'delegate-unavailable')
  assert.equal(off.calls.refresh, 1, 'the claim is checked before host capability')
})

test('a failed record still reports the started subagent, with a warning', async () => {
  const h = harness({ record: async () => { throw new Error('disk full') } })
  const result = await h.run({ name: 'reviewer', assignment: 'x' })
  assert.match(result.text, /^Started reviewer as subagent agent-1/)
  assert.match(result.warning, /Warning: the delegation could not be recorded for the task card/)
})

test('the service exposes the roster text; an unreadable roster is said, not thrown', async () => {
  const h = harness()
  assert.match(await h.service.rosterText('p1'), /- reviewer — Reviews diffs\. \(omni\/codex\)/)
  const broken = extendService({}, { delegate: { agents: { roster: async () => { throw new Error('no catalog') } } } })
  assert.match(await broken.rosterText('p1'), /could not be read \(no catalog\)/)
})

/* ── the tool ────────────────────────────────────────────────────────────── */

test('roadmap_delegate passes the live agent, signal and arguments to the service, then notes the timeline', async () => {
  const calls = []
  const notes = []
  const service = {
    delegate: async (input) => {
      calls.push(input)
      return { text: 'Started.', taskId: 'M1.1', note: 'Delegated to reviewer as agent-1 (session child-1).', warning: null }
    },
    note: async (op) => { notes.push(op) },
  }
  const tools = createTools({ service, config: resolveConfig(), cwdOf: () => '/wt' })
  const tool = tools.find(entry => entry.name === 'roadmap_delegate')
  assert.ok(tool, 'the tool is registered for a session')
  const agent = { session: { header: { id: 's1' } } }
  const signal = new AbortController().signal
  assert.equal(await tool.execute({ agent: 'reviewer', assignment: 'Review.' }, { agent, signal }), 'Started.')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].sessionId, 's1')
  assert.equal(calls[0].cwd, '/wt')
  assert.equal(calls[0].parent, agent)
  assert.equal(calls[0].signal, signal)
  assert.deepEqual([calls[0].name, calls[0].assignment], ['reviewer', 'Review.'])
  assert.deepEqual(notes.map(op => [op.sessionId, op.taskId, op.text]), [['s1', 'M1.1', 'Delegated to reviewer as agent-1 (session child-1).']])
})

test('a failed timeline note is a warning after the started message', async () => {
  const tools = createTools({
    service: {
      delegate: async () => ({ text: 'Started.', taskId: 'M1.1', note: 'Delegated.', warning: null }),
      note: async () => { throw new Error('ledger busy') },
    },
    config: resolveConfig(),
    cwdOf: () => '/wt',
  })
  const text = await tools.find(entry => entry.name === 'roadmap_delegate').execute({ agent: 'x', assignment: 'y' }, { agent: { session: { header: { id: 's1' } } } })
  assert.match(text, /^Started\.\nWarning: the delegation note could not be added/)
})

test('roadmap_delegate is not registered without a delegate service, and a refusal is text', async () => {
  const names = createTools({ service: {}, config: resolveConfig(), cwdOf: () => '/wt' }).map(tool => tool.name)
  assert.equal(names.includes('roadmap_delegate'), false)
  const tools = createTools({
    service: { delegate: async () => { throw fail('not-claimant', 'This session holds no active task claim.') } },
    config: resolveConfig(),
    cwdOf: () => '/wt',
  })
  const text = await tools.find(entry => entry.name === 'roadmap_delegate').execute({ agent: 'x', assignment: 'y' }, { agent: { session: { header: { id: 's1' } } } })
  assert.equal(text, 'Error not-claimant: This session holds no active task claim.')
})
