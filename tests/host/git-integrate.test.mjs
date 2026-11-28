/** Git primitives for merging approved work, on real repositories (spec 2026-11-28-integrate-on-approval §2). */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import * as git from '../../src/git.mjs'

const OPTS = { timeoutMs: 20_000 }

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-int-git-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const main = path.join(root, 'repo')
  const wt = path.join(root, 'repo-worktrees', 'm1-1')
  fs.mkdirSync(main)
  const run = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
  run(main, 'init', '-qb', 'main')
  run(main, 'config', 'user.email', 'a@b')
  run(main, 'config', 'user.name', 't')
  fs.writeFileSync(path.join(main, 'a.txt'), 'one\n')
  run(main, 'add', '.')
  run(main, 'commit', '-qm', 'init')
  run(main, 'worktree', 'add', '-q', '-b', 'task/m1-1-x', wt, 'main')
  const commit = (cwd, file, text, message) => {
    fs.writeFileSync(path.join(cwd, file), text)
    run(cwd, 'add', '.')
    run(cwd, 'commit', '-qm', message)
  }
  return { root, main: fs.realpathSync(main), wt: fs.realpathSync(wt), run, commit, branch: 'task/m1-1-x' }
}

test('mainWorktreeRoot is the parent of .git, null for a bare repository', () => {
  assert.equal(git.mainWorktreeRoot('/r/demo/.git'), '/r/demo')
  assert.equal(git.mainWorktreeRoot('/r/demo.git'), null)
})

test('worktreeStatus reports branch, tracked changes and missing trees', async (t) => {
  const f = fixture(t)
  assert.deepEqual(await git.worktreeStatus(f.main, OPTS), { exists: true, branch: 'main', dirty: [], operation: null })
  fs.writeFileSync(path.join(f.main, 'untracked.txt'), 'x')
  assert.deepEqual((await git.worktreeStatus(f.main, OPTS)).dirty, [], 'untracked files are not dirty')
  fs.writeFileSync(path.join(f.main, 'a.txt'), 'changed\n')
  assert.deepEqual((await git.worktreeStatus(f.main, OPTS)).dirty, ['a.txt'])
  assert.equal((await git.worktreeStatus(f.wt, OPTS)).branch, f.branch)
  assert.deepEqual(await git.worktreeStatus(path.join(f.root, 'gone'), OPTS), { exists: false, branch: null, dirty: [], operation: null })
})

test('rebaseOnto replays the branch on the base and says whether commits changed', async (t) => {
  const f = fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  const moved = await git.rebaseOnto(f.wt, 'main', OPTS)
  assert.deepEqual(moved, { ok: true, changed: true, conflicts: [] })
  assert.ok(fs.existsSync(path.join(f.wt, 'c.txt')))
  assert.deepEqual(await git.rebaseOnto(f.wt, 'main', OPTS), { ok: true, changed: false, conflicts: [] })
})

test('a rebase conflict is aborted and reported with its files', async (t) => {
  const f = fixture(t)
  f.commit(f.wt, 'a.txt', 'two\n', 'task edit')
  f.commit(f.main, 'a.txt', 'three\n', 'main edit')
  const before = f.run(f.wt, 'rev-parse', 'HEAD')
  const result = await git.rebaseOnto(f.wt, 'main', OPTS)
  assert.equal(result.ok, false)
  assert.deepEqual(result.conflicts, ['a.txt'])
  assert.equal(f.run(f.wt, 'rev-parse', 'HEAD'), before)
  assert.equal((await git.worktreeStatus(f.wt, OPTS)).operation, null)
})

test('mergeNoFf makes a merge commit; a conflict is aborted', async (t) => {
  const f = fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  const merged = await git.mergeNoFf(f.main, f.branch, 'Merge M1.1 CI setup', OPTS)
  assert.equal(merged.ok, true)
  assert.equal(merged.commit, f.run(f.main, 'rev-parse', 'HEAD'))
  assert.equal(f.run(f.main, 'rev-list', '--parents', '-n1', 'HEAD').split(' ').length, 3)
  assert.equal(f.run(f.main, 'log', '-1', '--format=%s'), 'Merge M1.1 CI setup')

  f.commit(f.wt, 'a.txt', 'two\n', 'task edit')
  f.commit(f.main, 'a.txt', 'three\n', 'main edit')
  const head = f.run(f.main, 'rev-parse', 'HEAD')
  const conflict = await git.mergeNoFf(f.main, f.branch, 'Merge again', OPTS)
  assert.deepEqual([conflict.ok, conflict.conflicts], [false, ['a.txt']])
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), head)
  assert.deepEqual(await git.worktreeStatus(f.main, OPTS), { exists: true, branch: 'main', dirty: [], operation: null })
})

test('branchHead, isAncestor and unmergedBranches', async (t) => {
  const f = fixture(t)
  assert.equal(await git.branchHead(f.main, 'nope', OPTS), null)
  assert.match(await git.branchHead(f.main, f.branch, OPTS), /^[0-9a-f]{40}$/)
  assert.equal(await git.isAncestor(f.main, f.branch, 'main', OPTS), true, 'a fresh branch is in main')
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  assert.equal(await git.isAncestor(f.main, f.branch, 'main', OPTS), false)
  assert.deepEqual(await git.unmergedBranches(f.main, 'main', OPTS), [f.branch])
  await assert.rejects(git.branchHead(f.main, '--force', OPTS), TypeError)
})

test('removeWorktree and deleteBranch never force', async (t) => {
  const f = fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  fs.writeFileSync(path.join(f.wt, 'scratch.txt'), 'keep me')
  const kept = await git.removeWorktree(f.main, f.wt, OPTS)
  assert.equal(kept.ok, false)
  assert.ok(fs.existsSync(path.join(f.wt, 'scratch.txt')))
  assert.equal((await git.deleteBranch(f.main, f.branch, OPTS)).ok, false, 'an unmerged branch is kept')
  fs.rmSync(path.join(f.wt, 'scratch.txt'))
  assert.equal((await git.removeWorktree(f.main, f.wt, OPTS)).ok, true)
  assert.equal(fs.existsSync(f.wt), false)
  await git.mergeNoFf(f.main, f.branch, 'Merge', OPTS)
  assert.equal((await git.deleteBranch(f.main, f.branch, OPTS)).ok, true)
  assert.equal(await git.branchHead(f.main, f.branch, OPTS), null)
})
