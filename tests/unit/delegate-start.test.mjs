/** The roster in the Start kickoff (M7.3; docs/features/delegate.md). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createStarter, kickoffMessage } from '../../src/features/start/service.mjs'

const TASK = { id: 'M1.1', title: 'Start a task', description: 'Two controls.', doneWhen: 'both work', status: 'todo', depends: [], claim: null }
const RECORD = { commonDir: '/repos/demo/.git', repoName: 'demo', baseBranch: 'main' }
const WORKTREE = '/repos/demo-worktrees/m1-1'

function harness({ rosterText = null } = {}) {
  const delivered = []
  const service = {
    checkClaimable: async () => ({ task: TASK, record: RECORD }),
    claim: async () => ({ view: {}, task: { ...TASK, status: 'in_progress' }, feedback: [] }),
  }
  const git = {
    resolveProject: async () => ({ projectId: 'p' }),
    worktreeTarget: (input) => ({ root: '/repos/demo', branch: 'task/m1-1-start-a-task', path: WORKTREE, input }),
    addWorktree: async target => ({ branch: target.branch, path: target.path }),
  }
  const sessions = {
    available: () => true,
    create: async () => 'S-new',
    setCwd: async () => {},
    isArchived: () => false,
    isBusy: () => false,
    cwdOf: async () => '/repos/demo',
    deliver: async (id, text) => { delivered.push(text); return { ok: true } },
  }
  return { delivered, starter: createStarter({ service, git, sessions, rosterText }) }
}

test('the kickoff carries the agent roster before the AGENTS.md rule', () => {
  const text = kickoffMessage(TASK, [], 'Project agents — delegate with roadmap_delegate; …\n- reviewer — Reviews diffs. (omni/codex)')
  const lines = text.split('\n')
  assert.ok(lines.indexOf('- reviewer — Reviews diffs. (omni/codex)') < lines.findIndex(line => line.startsWith('Follow AGENTS.md')))
  assert.equal(kickoffMessage(TASK, []).includes('Project agents'), false, 'no roster without a roster source')
})

test('Start reads the roster of the project and delivers it in the kickoff', async () => {
  const seen = []
  const { delivered, starter } = harness({ rosterText: async (projectId) => { seen.push(projectId); return 'Project agents:\n- reviewer — Reviews diffs. (omni/codex)' } })
  await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' })
  await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'current', sessionId: 'S1' })
  assert.deepEqual(seen, ['p', 'p'])
  for (const text of delivered) assert.match(text, /- reviewer — Reviews diffs\. \(omni\/codex\)/)
})

test('a roster read failure is said in the kickoff, not thrown', async () => {
  const { delivered, starter } = harness({ rosterText: async () => { const error = new Error('no catalog'); error.code = 'models-unavailable'; throw error } })
  const result = await starter.start({ projectId: 'p', taskId: 'M1.1', mode: 'new' })
  assert.deepEqual(result.kickoff, { ok: true })
  assert.match(delivered[0], /Project agents could not be read \(models-unavailable\)/)
})
