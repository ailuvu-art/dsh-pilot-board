import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runMergePipeline } from '../../src/core/integrate.mjs'

/** A repository where the pilot tip is already in main, so the pipeline goes straight to cleanup. */
function fakeGit({ tree = '/wt', removeWorktree, deleteBranch } = {}) {
  return {
    mainWorktreeRoot: () => '/repo',
    worktreeStatus: async path => ({ exists: true, branch: path === '/repo' ? 'main' : 'pilot/m1', dirty: [], operation: null }),
    branchHead: async (_root, branch) => branch === 'main' ? 'base-tip' : 'task-tip',
    checkoutMatches: async () => true,
    integrationWorktree: async () => tree,
    commitInBranch: async () => true,
    removeWorktree: removeWorktree ?? (async () => ({ ok: true, message: '' })),
    deleteBranch: deleteBranch ?? (async () => ({ ok: true, message: '' })),
  }
}
const run = git => runMergePipeline({
  project: { commonDir: '/repo/.git', baseBranch: 'main', verifyCommand: '' },
  target: { branch: 'pilot/m1', worktree: '/wt', mergeTitle: 'Merge M1' },
  config: { gitTimeoutMs: 1000, verifyTimeoutMs: 1000 },
  git,
  revalidate: async () => true,
})

test('a clean cleanup reports the worktree and branch removed', async () => {
  const result = await run(fakeGit({}))
  assert.equal(result.outcome, 'already-merged')
  assert.deepEqual(result.cleanup, {
    worktree: { state: 'removed', path: '/wt' },
    branch: { state: 'removed', name: 'pilot/m1' },
  })
})

test('a refused removal is reported as kept with git\'s reason', async () => {
  const result = await run(fakeGit({
    removeWorktree: async () => ({ ok: false, message: "fatal: '/wt' contains modified or untracked files" }),
    deleteBranch: async () => ({ ok: false, message: 'branch is checked out or registration could not be read' }),
  }))
  assert.deepEqual(result.cleanup, {
    worktree: { state: 'kept', path: '/wt', message: "fatal: '/wt' contains modified or untracked files" },
    branch: { state: 'kept', name: 'pilot/m1', message: 'branch is checked out or registration could not be read' },
  })
  assert.match(result.detail, /Kept worktree \/wt/)
})

test('a target without a worktree reports it absent', async () => {
  const result = await run(fakeGit({ tree: null }))
  assert.deepEqual(result.cleanup.worktree, { state: 'absent', path: '/wt' })
  assert.equal(result.cleanup.branch.state, 'removed')
})

test('cleanup that stops early reports both items kept with the reason', async () => {
  const result = await run(fakeGit({ removeWorktree: async () => { throw new Error('git timed out') } }))
  assert.equal(result.outcome, 'already-merged')
  assert.deepEqual(result.cleanup, {
    worktree: { state: 'kept', path: '/wt', message: 'Cleanup stopped: git timed out' },
    branch: { state: 'kept', name: 'pilot/m1', message: 'Cleanup stopped: git timed out' },
  })
})

test('a skipped cleanup after a checkout repair reports both items kept', async () => {
  let merged = false
  const result = await run({
    ...fakeGit({}),
    commitInBranch: async (_root, commit) => commit === 'task-tip' ? merged : true,
    rebaseOnto: async () => ({ ok: true, changed: false, tip: 'task-tip' }),
    mergeNoFf: async () => {
      merged = true
      return { ok: true, commit: 'merged-tip', warnings: [], checkoutRepairRequired: true }
    },
  })
  assert.equal(result.outcome, 'merged')
  assert.deepEqual(result.cleanup, {
    worktree: { state: 'kept', path: '/wt', message: 'Skipped: the base checkout needs repair.' },
    branch: { state: 'kept', name: 'pilot/m1', message: 'Skipped: the base checkout needs repair.' },
  })
})
