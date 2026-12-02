import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tail, runCheck, runMergePipeline } from '../../src/core/integrate.mjs'

test('tail trims CR/LF and clamps to max characters with a leading ellipsis', () => {
  assert.equal(tail('hello\r\nworld\n', 100), 'hello\nworld')
  assert.equal(tail('abcdefghij', 5), '…ghij')
})

test('runCheck runs a shell command and returns ok/output', async () => {
  const ok = await runCheck('echo ready', process.cwd(), { timeoutMs: 5000 })
  assert.equal(ok.ok, true)
  assert.match(ok.output, /ready/)

  const bad = await runCheck('echo boom >&2; exit 2', process.cwd(), { timeoutMs: 5000 })
  assert.equal(bad.ok, false)
  assert.match(bad.output, /boom/)
})

test('runMergePipeline stops cleanly when halted before preflight', async () => {
  const result = await runMergePipeline({
    project: { commonDir: '/repo/.git', baseBranch: 'main', verifyCommand: '' },
    target: { branch: 'pilot/m1', worktree: '/wt', mergeTitle: 'Merge M1' },
    config: { gitTimeoutMs: 1000, verifyTimeoutMs: 1000 },
    halted: () => true,
    revalidate: async () => true,
  })
  assert.equal(result.outcome, 'halted')
})

test('runMergePipeline returns a rebase conflict without advancing to verification or merge', async () => {
  const result = await runMergePipeline({
    project: { commonDir: '/repo/.git', baseBranch: 'main', verifyCommand: 'npm test' },
    target: { branch: 'pilot/m1', worktree: '/wt', mergeTitle: 'Merge M1' },
    config: { gitTimeoutMs: 1000, verifyTimeoutMs: 1000 },
    git: {
      mainWorktreeRoot: () => '/repo',
      worktreeStatus: async path => ({ branch: path === '/repo' ? 'main' : 'pilot/m1', dirty: [], operation: null }),
      branchHead: async (_root, branch) => branch === 'main' ? 'base-tip' : 'task-tip',
      checkoutMatches: async () => true,
      integrationWorktree: async () => '/wt',
      commitInBranch: async () => false,
      rebaseOnto: async () => ({ ok: false, message: 'Conflict', conflicts: ['README.md'] }),
    },
    revalidate: async () => assert.fail('Must not advance to merge after a conflict'),
  })
  assert.equal(result.outcome, 'conflict')
  assert.equal(result.detail, 'Conflict\nconflict: README.md')
  assert.equal(result.verificationPending, false)
})
