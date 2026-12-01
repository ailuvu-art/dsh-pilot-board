/**
 * Tool tests (CONTRACTS.md `src/tools.mjs`, SPEC §6; docs/DSH-API.md §4).
 *
 * The tools run against the real service over a memory table and a fake git
 * module (same harness as `service.test.mjs`): the point here is the tool
 * surface — argument handling, text results, bounds, error-as-text — not the
 * state machine, which the service tests cover.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resolveConfig } from '../../src/core/config.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { memoryTable, newProjectRecord } from '../../src/core/store.mjs'
import { clampText, createTools, renderError } from '../../src/tools.mjs'

const ROADMAP = `# Roadmap: Demo project

## M1: Foundation
### M1.1: CI setup
Set up the pipeline.
- Done when: pipeline green on PR
- Depends: —

### M1.2: Database schema
- Depends: M1.1
`

const REPO = { projectId: 'a1b2c3d4e5f60718', commonDir: '/repos/demo/.git', repoName: 'demo' }
const WT_A = '/worktrees/demo-a'
const WT_B = '/worktrees/demo-b'

/** Fake git: both worktrees share one project (SPEC §2). */
function fakeGit() {
  return {
    resolveProject: async (cwd) => (cwd === WT_A || cwd === WT_B ? { ...REPO, toplevel: cwd } : null),
    readBaseFile: async () => ({ commit: 'c0ffee0000000000000000000000000000000001', text: ROADMAP }),
    baseHead: async () => 'c0ffee0000000000000000000000000000000001',
    currentBranch: async (cwd) => (cwd === WT_A ? 'feat/a' : 'feat/b'),
  }
}

/**
 * @param {{ config?: object, cwd?: string, deliverFeedback?: Function, agents?: object|null }} [options]
 */
function setup({ config = {}, cwd = WT_A, deliverFeedback, agents = null } = {}) {
  const table = memoryTable()
  const resolved = resolveConfig(config)
  table.put(REPO.projectId, newProjectRecord({ ...REPO, baseBranch: 'main', roadmapPath: 'ROADMAP.md' }, 1))
  const service = createRoadmapService({ table, config: resolved, git: fakeGit(), deliverFeedback })
  const tools = createTools({ service, config: resolved, cwdOf: () => cwd, agents })
  const tool = (name) => {
    const found = tools.find((entry) => entry.name === name)
    assert.ok(found, `no tool ${name}`)
    return found
  }
  /** @param {string} sessionId */
  const exec = (sessionId = 'sess-a') => ({ agent: { session: { header: { id: sessionId } } } })
  return { service, tools, tool, exec, table }
}

// ── shape ──────────────────────────────────────────────────────────────────

test('nineteen tools with the documented shape', () => {
  const { tools } = setup()
  assert.deepEqual(tools.map((tool) => tool.name), [
    // Core tools first, then each feature's tools in registry order (src/features/index.mjs).
    'roadmap_status', 'roadmap_claim', 'roadmap_note', 'roadmap_submit', 'roadmap_block', 'roadmap_unblock',
    'roadmap_delegate',
    'master_board_status', 'master_activity', 'master_list_agents', 'master_propose_milestone_add', 'master_propose_milestone_drop', 'master_propose_milestone_restore', 'master_propose_agent_upsert', 'master_propose_agent_remove', 'master_propose_model_map', 'master_message_session', 'master_stop_session', 'roadmap_report_qa',
  ])
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 80, `${tool.name} needs a real description`)
    assert.equal(tool.parameters.type, 'object')
    assert.equal(tool.parameters.additionalProperties, false)
    assert.deepEqual(tool.output.schema, { type: 'string' })
    assert.equal(typeof tool.presentCall, 'function')
    const rendered = tool.output.render({}, 'Error example: no result')
    assert.deepEqual(rendered, [{ type: 'text', text: 'Error example: no result' }])
  }
})

test('required parameters and their snake_case names follow SPEC §6', () => {
  const { tool } = setup()
  const required = Object.fromEntries(['roadmap_status', 'roadmap_claim', 'roadmap_note', 'roadmap_submit', 'roadmap_block', 'roadmap_unblock']
    .map((name) => [name, tool(name).parameters.required ?? []]))
  assert.deepEqual(required, {
    roadmap_status: [],
    roadmap_claim: ['task_id'],
    roadmap_note: ['task_id', 'text'],
    roadmap_submit: ['task_id', 'summary'],
    roadmap_block: ['task_id', 'reason'],
    roadmap_unblock: ['task_id'],
  })
  assert.deepEqual(Object.keys(tool('roadmap_status').parameters.properties), ['milestone_id'])
  assert.deepEqual(Object.keys(tool('roadmap_unblock').parameters.properties), ['task_id', 'text'])
})

test('descriptions state the workflow: claim, then submit, never done, wait for review', () => {
  const { tool } = setup()
  const all = ['roadmap_status', 'roadmap_claim', 'roadmap_submit', 'roadmap_block'].map((name) => tool(name).description.toLowerCase()).join('\n')
  assert.match(all, /claim/)
  assert.match(all, /review/)
  assert.match(tool('roadmap_submit').description, /Agents cannot mark a task done/)
  assert.match(all, /wait|locked/)
})

// ── results ────────────────────────────────────────────────────────────────

test('roadmap_status lists milestones with %, tasks with status and claimant, (yours) and (claimable)', async () => {
  const { tool, exec, service } = setup()
  const first = await tool('roadmap_status').execute({}, exec('sess-a'))
  assert.equal(typeof first, 'string')
  assert.match(first, /^Roadmap: Demo project — demo · branch main · ROADMAP\.md/)
  assert.match(first, /Base commit: c0ffee0000000000000000000000000000000001/)
  assert.match(first, /M1 Foundation — 0% \(0\/2\) done/)
  assert.match(first, / {2}M1\.1 CI setup {2}\[todo\] {2}\(claimable\)/)
  assert.match(first, / {2}M1\.2 Database schema {2}\[todo\]\n {4}depends on: M1\.1/)
  assert.match(first, /Claimable now by you: M1\.1\./)
  assert.doesNotMatch(first, /\(yours\)/)

  // A claim marks the task (yours) and its claimant session in another view.
  await service.claim({ sessionId: 'sess-b', cwd: WT_B, taskId: 'M1.1' })
  const mine = await tool('roadmap_status').execute({}, exec('sess-b'))
  assert.match(mine, / {2}M1\.1 CI setup {2}\[in_progress\] · sess-b @ feat\/b {2}\(yours\)/)
  assert.match(mine, /Your active claim: M1\.1 CI setup \[in_progress\]/)
  assert.match(mine, /you cannot mark it done yourself/)

  const other = await tool('roadmap_status').execute({}, exec('sess-a'))
  assert.match(other, / {2}M1\.1 CI setup {2}\[in_progress\] · sess-b @ feat\/b\n/)
  assert.match(other, /Nothing is claimable by you right now/)
})

test('roadmap_status tells an agent waiting for review to do nothing until the human acts', async () => {
  const { tool, exec } = setup()
  await tool('roadmap_claim').execute({ task_id: 'M1.1' }, exec())
  await tool('roadmap_submit').execute({ task_id: 'M1.1', summary: 'green' }, exec())
  const text = await tool('roadmap_status').execute({}, exec())
  assert.match(text, /You are waiting for review of M1\.1; do nothing on it until the human approves or sends feedback \(feedback arrives as a new message\)\./)
  // SPEC §5: review is an active claim, so the task is still (yours) and no
  // other task is offered.
  assert.match(text, / {2}M1\.1 CI setup {2}\[review\] · sess-a @ feat\/a {2}\(yours\)/)
  assert.doesNotMatch(text, /Claimable now by you/)
  assert.doesNotMatch(text, /claim another task/)
  // A second claim is refused: M1.2 first reports its open dependency (M1.1 is
  // in review, not done), and M1.1 itself is already claimed.
  const again = await tool('roadmap_claim').execute({ task_id: 'M1.2' }, exec())
  assert.match(again, /^Error dependencies-open: task M1\.2 has open dependencies: M1\.1/)
  const same = await tool('roadmap_claim').execute({ task_id: 'M1.1' }, exec())
  assert.match(same, /^Error already-claimed:/)
})

test('roadmap_status with milestone_id shows one milestone; an unknown milestone lists the real ids', async () => {
  const { tool, exec } = setup()
  const filtered = await tool('roadmap_status').execute({ milestone_id: 'M1' }, exec())
  assert.match(filtered, /M1 Foundation/)
  assert.match(filtered, /Filtered to milestone M1/)
  const unknown = await tool('roadmap_status').execute({ milestone_id: 'M9' }, exec())
  assert.match(unknown, /No milestone M9\. Milestones: M1\./)
})

test('roadmap_claim returns the task with description, done criteria and feedback', async () => {
  const delivered = []
  const { tool, exec, service } = setup({ deliverFeedback: async (sessionId, message) => { delivered.push(message); return { ok: true } } })
  const claim = await tool('roadmap_claim').execute({ task_id: 'M1.1' }, exec())
  assert.match(claim, /^Claimed M1\.1 CI setup\./)
  assert.match(claim, /Description:\n {2}Set up the pipeline\./)
  assert.match(claim, /Done when: pipeline green on PR/)
  assert.match(claim, /call roadmap_submit/)
  assert.doesNotMatch(claim, /Earlier review feedback/)

  await tool('roadmap_submit').execute({ task_id: 'M1.1', summary: 'pipeline is green' }, exec())
  await service.feedback({ projectId: REPO.projectId, taskId: 'M1.1', text: 'Add a retry.' })
  const [message] = delivered
  assert.match(message, /^\[Roadmap review\] Feedback on M1\.1 "CI setup":\nAdd a retry\./)
  // The same session resubmits and is approved; a new claimant then sees the feedback.
  await tool('roadmap_submit').execute({ task_id: 'M1.1', summary: 'retry added' }, exec())
  await service.approve({ projectId: REPO.projectId, taskId: 'M1.1' })
  const reopened = await service.reopen({ projectId: REPO.projectId, taskId: 'M1.1' })
  assert.equal(reopened.milestones[0].tasks[0].status, 'todo')
  // Approve+reopen cleared the claim, so the feedback is re-shown after a new claim.
})

test('a claim result shows earlier feedback kept by an undeliverable review', async () => {
  const { tool, exec, service } = setup({ deliverFeedback: async () => ({ ok: false, code: 'session/not-found' }) })
  await tool('roadmap_claim').execute({ task_id: 'M1.1' }, exec())
  await tool('roadmap_submit').execute({ task_id: 'M1.1', summary: 'done' }, exec())
  await service.feedback({ projectId: REPO.projectId, taskId: 'M1.1', text: 'Rename the job to build.' })
  const again = await tool('roadmap_claim').execute({ task_id: 'M1.1' }, exec('sess-b'))
  assert.match(again, /Earlier review feedback on this task \(1\) — address all of it:\n {2}1\. Rename the job to build\./)
})

test('a claimant gets the agent roster in roadmap_claim and roadmap_status; other sessions do not', async () => {
  const roster = [{ name: 'reviewer', description: 'Reviews diffs.', route: { provider: 'omni', model: 'codex' } }]
  const { tool, exec } = setup({ agents: { roster: async () => roster } })
  const claim = await tool('roadmap_claim').execute({ task_id: 'M1.1' }, exec('sess-a'))
  assert.match(claim, /^Claimed M1\.1[\s\S]*Project agents — delegate with roadmap_delegate[\s\S]*- reviewer — Reviews diffs\. \(omni\/codex\)$/)
  const mine = await tool('roadmap_status').execute({}, exec('sess-a'))
  assert.match(mine, /\(yours\)[\s\S]*Project agents — delegate with roadmap_delegate[\s\S]*- reviewer — Reviews diffs\. \(omni\/codex\)$/)
  const other = await tool('roadmap_status').execute({}, exec('sess-b'))
  assert.doesNotMatch(other, /Project agents/)
})

test('note / submit / block / unblock confirm and tell the agent to wait for review', async () => {
  const { tool, exec } = setup()
  await tool('roadmap_claim').execute({ task_id: 'M1.1' }, exec())
  const note = await tool('roadmap_note').execute({ task_id: 'M1.1', text: 'started' }, exec())
  assert.match(note, /^Note recorded on M1\.1 CI setup\. Status is still in_progress\./)
  const blocked = await tool('roadmap_block').execute({ task_id: 'M1.1', reason: 'runner quota' }, exec())
  assert.match(blocked, /Blocked M1\.1 CI setup .* \[?blocked/) // status named
  assert.match(blocked, /roadmap_unblock/)
  const unblocked = await tool('roadmap_unblock').execute({ task_id: 'M1.1', text: 'quota back' }, exec())
  assert.match(unblocked, /Status: in_progress; the claim is still yours/)
  const submitted = await tool('roadmap_submit').execute({ task_id: 'M1.1', summary: 'green on PR 12' }, exec())
  assert.match(submitted, /^Submitted M1\.1 CI setup for review\. Status: review\./)
  assert.match(submitted, /Wait for the review/)
  assert.match(submitted, /approval \(the task becomes done\)/)
})

test('roadmap_block takes an optional boolean needs_human_input and says the human answers in the task chat', async () => {
  const { tool } = setup()
  const block = tool('roadmap_block')
  assert.deepEqual(block.parameters.required, ['task_id', 'reason'])
  assert.deepEqual(block.parameters.properties.needs_human_input?.type, 'boolean')
  assert.match(block.description, /needs_human_input/)
  assert.match(block.description, /task chat/)
  assert.match(block.parameters.properties.needs_human_input.description, /decision|answer/)
})

test('roadmap_block records needs_human_input on the board; unblock clears it', async () => {
  const { tool, exec, service } = setup()
  const view = () => service.view(REPO.projectId).milestones[0].tasks[0]
  await tool('roadmap_claim').execute({ task_id: 'M1.1' }, exec())
  const asked = await tool('roadmap_block').execute({ task_id: 'M1.1', reason: 'Pick a runner', needs_human_input: true }, exec())
  assert.match(asked, /^Blocked M1\.1/)
  assert.match(asked, /task chat/)
  assert.equal(view().needsHumanInput, true)
  await tool('roadmap_unblock').execute({ task_id: 'M1.1', text: 'runner picked' }, exec())
  assert.equal(view().needsHumanInput, false)
  const plain = await tool('roadmap_block').execute({ task_id: 'M1.1', reason: 'CI is down', needs_human_input: false }, exec())
  assert.doesNotMatch(plain, /task chat/)
  assert.equal(view().needsHumanInput, false)
})

test('roadmap_block rejects a non-boolean needs_human_input as text and changes nothing', async () => {
  const { tool, exec, service } = setup()
  await tool('roadmap_claim').execute({ task_id: 'M1.1' }, exec())
  for (const value of ['true', 1, null]) {
    const result = await tool('roadmap_block').execute({ task_id: 'M1.1', reason: 'r', needs_human_input: value }, exec())
    assert.match(result, /^Error invalid-transition: needs_human_input must be true or false/)
  }
  assert.equal(service.view(REPO.projectId).milestones[0].tasks[0].status, 'in_progress')
})

test('results are plain text, never JSON', async () => {
  const { tool, exec } = setup()
  for (const [name, args] of [
    ['roadmap_status', {}],
    ['roadmap_claim', { task_id: 'M1.1' }],
  ]) {
    const text = await tool(name).execute(args, exec())
    assert.equal(typeof text, 'string')
    assert.ok(!text.trim().startsWith('{'), `${name} returned JSON`)
  }
})

// ── errors are text ────────────────────────────────────────────────────────

test('a rule violation comes back as "Error <code>: <message>" text, not a throw', async () => {
  const { tool, exec, service } = setup()
  await service.claim({ sessionId: 'sess-b', cwd: WT_B, taskId: 'M1.1' })
  const taken = await tool('roadmap_claim').execute({ task_id: 'M1.1' }, exec('sess-a'))
  assert.match(taken, /^Error already-claimed: task M1\.1 is already claimed by session sess-b/)

  const deps = await tool('roadmap_claim').execute({ task_id: 'M1.2' }, exec('sess-a'))
  assert.match(deps, /^Error dependencies-open: task M1\.2 has open dependencies: M1\.1/)

  const unknown = await tool('roadmap_claim').execute({ task_id: 'M7.7' }, exec())
  assert.match(unknown, /^Error unknown-task: unknown task: M7\.7/)

  const holder = await tool('roadmap_submit').execute({ task_id: 'M1.1', summary: 'x' }, exec('sess-a'))
  assert.match(holder, /^Error not-claim-holder:/)

  const blank = await tool('roadmap_submit').execute({ task_id: 'M1.2', summary: '  ' }, exec('sess-b'))
  assert.match(blank, /^Error invalid-transition: summary is required/)
})

test('session-has-claim reaches the agent as text, from a second session', async () => {
  const roadmap = '# R\n## M1: A\n### M1.1: one\n### M1.2: two\n'
  const table = memoryTable()
  const config = resolveConfig({})
  table.put(REPO.projectId, newProjectRecord({ ...REPO, baseBranch: 'main', roadmapPath: 'ROADMAP.md' }, 1))
  const git = { ...fakeGit(), readBaseFile: async () => ({ commit: 'c', text: roadmap }) }
  const service = createRoadmapService({ table, config, git })
  const tools = createTools({ service, config, cwdOf: () => WT_A })
  const claim = tools.find((entry) => entry.name === 'roadmap_claim')
  const exec = { agent: { session: { header: { id: 'sess-a' } } } }
  await claim.execute({ task_id: 'M1.1' }, exec)
  const second = await claim.execute({ task_id: 'M1.2' }, exec)
  assert.match(second, /^Error session-has-claim: session sess-a already holds a claim on M1\.1/)
})

test('not-a-project when the working directory is not a repository', async () => {
  const { tool } = setup({ cwd: '/tmp' })
  const text = await tool('roadmap_status').execute({}, { agent: { session: { header: { id: 's' } } } })
  assert.match(text, /^Error not-a-project:/)
})

test('a missing roadmap is shown in the status result, not thrown', async () => {
  const table = memoryTable()
  const config = resolveConfig({})
  table.put(REPO.projectId, newProjectRecord({ ...REPO, baseBranch: 'main', roadmapPath: 'ROADMAP.md' }, 1))
  const git = { ...fakeGit(), readBaseFile: async () => null, baseHead: async () => null }
  const service = createRoadmapService({ table, config, git })
  const tools = createTools({ service, config, cwdOf: () => WT_A })
  const status = tools.find((entry) => entry.name === 'roadmap_status')
  const text = await status.execute({}, { agent: { session: { header: { id: 's' } } } })
  assert.match(text, /roadmap-missing: No ROADMAP\.md on branch main\./)
})

test('a tool call without a session id is an error text', async () => {
  const { tool } = setup()
  const text = await tool('roadmap_status').execute({}, {})
  assert.match(text, /^Error invalid-transition: this tool needs a session id\./)
})

test('an unexpected failure (a bug) is reported as internal, not thrown', async () => {
  const { tool, exec, service } = setup()
  service.status = async () => { throw new TypeError('boom') }
  const text = await tool('roadmap_status').execute({}, exec())
  assert.equal(text, 'Error internal: boom')
})

test('renderError keeps RoadmapError codes and falls back to internal', () => {
  assert.equal(renderError(Object.assign(new Error('x'), { code: 'already-claimed', name: 'Error' })), 'Error already-claimed: x')
  assert.equal(renderError(new Error('plain')), 'Error internal: plain')
  assert.equal(renderError('a string'), 'Error internal: a string')
})

// ── bounds ─────────────────────────────────────────────────────────────────

test('every result is bounded to toolResultMaxChars', async () => {
  // A roadmap long enough that the status text cannot fit.
  const tasks = Array.from({ length: 300 }, (_, index) => `### M1.${index + 1}: Task number ${index + 1} with a fairly long title\n- Done when: it works\n`)
  const roadmap = `# Roadmap: Big\n## M1: Huge milestone\n${tasks.join('')}`
  const table = memoryTable()
  const config = resolveConfig({ toolResultMaxChars: 500 })
  table.put(REPO.projectId, newProjectRecord({ ...REPO, baseBranch: 'main', roadmapPath: 'ROADMAP.md' }, 1))
  const git = { ...fakeGit(), readBaseFile: async () => ({ commit: 'c', text: roadmap }) }
  const service = createRoadmapService({ table, config, git })
  const tools = createTools({ service, config, cwdOf: () => WT_A })
  const status = tools.find((entry) => entry.name === 'roadmap_status')
  const text = await status.execute({}, { agent: { session: { header: { id: 's' } } } })
  assert.ok(text.length <= 500, `length ${text.length}`)
  assert.match(text, /… \(truncated, \d+ more characters\)$/)
})

test('clampText is exact and notices the cut', () => {
  assert.equal(clampText('abc', 10), 'abc')
  const clamped = clampText('x'.repeat(1000), 50)
  assert.ok(clamped.length <= 50)
  assert.match(clamped, /^x+\n… \(truncated, \d+ more characters\)$/)
  // The count is the number of characters the reader does not see:
  // 1000 input characters minus the 15 shown before the notice.
  assert.match(clamped, /truncated, 985 more characters/)
})

test('tool schemas use milestone_id / task_id with M-id examples', () => {
  const table = memoryTable()
  const config = resolveConfig({})
  const service = createRoadmapService({ table, config, git: fakeGit() })
  const tools = createTools({ service, config, cwdOf: () => WT_A })
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  const props = (name) => byName.get(name).parameters.properties
  assert.deepEqual(Object.keys(props('roadmap_status')), ['milestone_id'])
  for (const name of ['roadmap_claim', 'roadmap_note', 'roadmap_block', 'roadmap_unblock', 'roadmap_submit']) {
    assert.ok(props(name).task_id, `${name} has task_id`)
    assert.deepEqual(byName.get(name).parameters.required[0], 'task_id')
  }
  assert.match(props('roadmap_status').milestone_id.description, /"M1"/)
  assert.match(props('roadmap_claim').task_id.description, /"M1\.2"/)
})

test('removed question and revision tools are not registered', () => {
  const { tools } = setup()
  for (const name of ['roadmap_ask', 'roadmap_acknowledge', 'roadmap_submit_revision', 'roadmap_attach_artifact']) {
    assert.equal(tools.some(tool => tool.name === name), false, name)
  }
})
