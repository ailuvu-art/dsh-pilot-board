/** Git primitives for merging approved work, on real repositories (spec 2026-11-28-integrate-on-approval §2). */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import * as git from '../../src/core/git.mjs'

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
  const tip = f.run(f.wt, 'rev-parse', 'HEAD')
  assert.deepEqual(moved, { ok: true, changed: true, tip, conflicts: [] })
  assert.ok(fs.existsSync(path.join(f.wt, 'c.txt')))
  assert.deepEqual(await git.rebaseOnto(f.wt, 'main', OPTS), { ok: true, changed: false, tip, conflicts: [] })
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

test('a switch to a same-tip branch at merge time cannot merge into it', async (t) => {
  const f = fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  const baseTip = f.run(f.main, 'rev-parse', 'HEAD')
  f.run(f.main, 'branch', 'other')
  const bin = path.join(f.root, 'bin')
  fs.mkdirSync(bin)
  const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim()
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
if [ "$1" = merge ] && [ "$2" = --no-ff ]; then
  "${real}" -C "$FIXTURE_MAIN" switch -q other || exit 3
fi
exec "${real}" "$@"
`, { mode: 0o755 })
  const savedPath = process.env.PATH
  process.env.PATH = `${bin}${path.delimiter}${savedPath}`
  process.env.FIXTURE_MAIN = f.main
  t.after(() => { process.env.PATH = savedPath; delete process.env.FIXTURE_MAIN })
  const result = await git.mergeNoFf(f.main, f.branch, 'Merge', {
    ...OPTS, commonDir: path.join(f.main, '.git'), baseBranch: 'main', baseTip,
    taskTip: f.run(f.wt, 'rev-parse', 'HEAD'),
  }).catch(error => ({ ok: false, message: error.message }))
  assert.equal(f.run(f.main, 'symbolic-ref', '--short', 'HEAD'), 'other')
  assert.equal(f.run(f.main, 'rev-parse', 'other'), baseTip)
  assert.equal(f.run(f.main, 'rev-parse', 'main'), baseTip)
  assert.equal(fs.existsSync(path.join(f.main, 'b.txt')), false)
  assert.equal(result.ok, false)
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
  assert.equal((await git.deleteBranch(f.main, f.branch, OPTS)).ok, false, 'a removed but unmerged branch is still kept')
  await git.mergeNoFf(f.main, f.branch, 'Merge', OPTS)
  assert.equal((await git.deleteBranch(f.main, f.branch, OPTS)).ok, true)
  assert.equal(await git.branchHead(f.main, f.branch, OPTS), null)
})

/** Start a conflicting merge or rebase by hand, leaving it in progress. */
function startConflict(f, cwd, ...args) {
  f.commit(f.wt, 'a.txt', 'two\n', 'task edit')
  f.commit(f.main, 'a.txt', 'three\n', 'main edit')
  assert.throws(() => f.run(cwd, ...args))
}

test('mergeNoFf leaves a merge that was already in progress alone', async (t) => {
  const f = fixture(t)
  startConflict(f, f.main, 'merge', '--no-edit', f.branch)
  fs.writeFileSync(path.join(f.main, 'a.txt'), 'half resolved\n')
  const result = await git.mergeNoFf(f.main, f.branch, 'Merge', OPTS)
  assert.equal(result.ok, false)
  assert.equal(result.commit, null)
  assert.deepEqual(result.conflicts, [])
  assert.match(result.message, /merge/)
  assert.equal((await git.worktreeStatus(f.main, OPTS)).operation, 'merge')
  assert.ok(fs.existsSync(path.join(f.main, '.git', 'MERGE_HEAD')))
  assert.equal(fs.readFileSync(path.join(f.main, 'a.txt'), 'utf8'), 'half resolved\n')
})

test('rebaseOnto leaves a rebase that was already in progress alone', async (t) => {
  const f = fixture(t)
  startConflict(f, f.wt, 'rebase', 'main')
  const result = await git.rebaseOnto(f.wt, 'main', OPTS)
  assert.deepEqual([result.ok, result.changed, result.conflicts], [false, false, []])
  assert.match(result.message, /rebase/)
  assert.equal((await git.worktreeStatus(f.wt, OPTS)).operation, 'rebase')
})

test('mergeNoFf refuses a dirty main tree without merging', async (t) => {
  const f = fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  const head = f.run(f.main, 'rev-parse', 'HEAD')
  fs.writeFileSync(path.join(f.main, 'a.txt'), 'local edit\n')
  const result = await git.mergeNoFf(f.main, f.branch, 'Merge', OPTS)
  assert.deepEqual([result.ok, result.commit, result.conflicts], [false, null, []])
  assert.match(result.message, /a\.txt/)
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), head)
  assert.equal(fs.existsSync(path.join(f.main, 'b.txt')), false)
  assert.equal(fs.readFileSync(path.join(f.main, 'a.txt'), 'utf8'), 'local edit\n')
  assert.equal((await git.worktreeStatus(f.main, OPTS)).operation, null)
})

test('worktreeStatus: a plain subdirectory of a tree does not exist as a worktree', async (t) => {
  const f = fixture(t)
  fs.mkdirSync(path.join(f.main, 'sub'))
  assert.deepEqual(await git.worktreeStatus(path.join(f.main, 'sub'), OPTS), { exists: false, branch: null, dirty: [], operation: null })
})

test('unmergedBranches gives full branch names and throws when git fails', async (t) => {
  const f = fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  f.run(f.main, 'tag', f.branch, 'main')
  assert.deepEqual(await git.unmergedBranches(f.main, 'main', OPTS), [f.branch])
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-int-plain-'))
  t.after(() => fs.rmSync(plain, { recursive: true, force: true }))
  await assert.rejects(git.unmergedBranches(plain, 'main', OPTS), /for-each-ref/)
})

test('a merge that git() throws on is still aborted, and the error is rethrown', async (t) => {
  const f = fixture(t)
  f.commit(f.wt, 'a.txt', 'two\n', 'task edit')
  f.commit(f.main, 'a.txt', 'three\n', 'main edit')
  const head = f.run(f.main, 'rev-parse', 'HEAD')
  // A git that runs the real merge (which stops on the conflict) and then exits 3, an unexpected code.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-int-bin-'))
  const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim()
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n"${real}" "$@"\nstatus=$?\nif [ "$1" = merge ] && [ "$2" = --no-ff ]; then exit 3; fi\nexit $status\n`, { mode: 0o755 })
  const savedPath = process.env.PATH
  process.env.PATH = `${bin}${path.delimiter}${savedPath}`
  t.after(() => {
    process.env.PATH = savedPath
    fs.rmSync(bin, { recursive: true, force: true })
  })
  await assert.rejects(git.mergeNoFf(f.main, f.branch, 'Merge', OPTS), /git merge failed/)
  process.env.PATH = savedPath
  assert.equal((await git.worktreeStatus(f.main, OPTS)).operation, null)
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), head)
  assert.equal(fs.readFileSync(path.join(f.main, 'a.txt'), 'utf8'), 'three\n')
})

test('commitInBranch: a full sha contained in the base branch', async (t) => {
  const f = fixture(t)
  const first = f.run(f.main, 'rev-parse', 'HEAD')
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  const task = f.run(f.wt, 'rev-parse', 'HEAD')
  assert.equal(await git.commitInBranch(f.main, first, 'main', OPTS), true, 'the head itself counts')
  assert.equal(await git.commitInBranch(f.main, task, 'main', OPTS), false)
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  assert.equal(await git.commitInBranch(f.main, first, 'main', OPTS), true, 'an ancestor counts')
  assert.equal(await git.commitInBranch(f.main, 'f'.repeat(40), 'main', OPTS), false, 'an unknown commit is not contained')
  await assert.rejects(git.commitInBranch(f.main, 'HEAD', 'main', OPTS), TypeError)
  await assert.rejects(git.commitInBranch(f.main, first.slice(0, 7), 'main', OPTS), TypeError)
})
