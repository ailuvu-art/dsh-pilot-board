/**
 * Host tests for the forge-sync Git helpers (M17.2; src/core/git-forge.mjs)
 * on a real temporary repository with a real bare remote.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { deleteBranchAt, fastForwardBase, fetchRemote, remoteBranchHead } from '../../src/core/git-forge.mjs'

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  }).trim()
}

async function tempRoot(t) {
  const raw = await fs.mkdtemp(path.join(os.tmpdir(), 'rb-forge-git-'))
  const real = await fs.realpath(raw)
  t.after(() => fs.rm(real, { recursive: true, force: true, maxRetries: 3 }))
  return real
}

function configure(dir) {
  git(dir, 'config', 'user.name', 'Forge Git Test')
  git(dir, 'config', 'user.email', 'forge-git@test.local')
  git(dir, 'config', 'commit.gpgsign', 'false')
}

async function commitFile(dir, name, text) {
  await fs.writeFile(path.join(dir, name), text, 'utf8')
  git(dir, 'add', name)
  git(dir, 'commit', '-q', '-m', `add ${name}`)
  return git(dir, 'rev-parse', 'HEAD')
}

/** A repository on `main` with a bare `origin` that already has `main`. */
async function setup(t) {
  const root = await tempRoot(t)
  const repo = path.join(root, 'repo')
  const bare = path.join(root, 'origin.git')
  await fs.mkdir(repo)
  await fs.mkdir(bare)
  git(bare, 'init', '-q', '--bare', '-b', 'main')
  git(repo, 'init', '-q', '-b', 'main')
  configure(repo)
  await commitFile(repo, 'README.md', '# Demo\n')
  git(repo, 'remote', 'add', 'origin', bare)
  git(repo, 'push', '-q', 'origin', 'main')
  return { root, repo, bare }
}

/** Advance the remote's `main` by one commit from a second clone; returns the new sha. */
async function advanceRemote(root, bare) {
  const other = path.join(root, 'other')
  git(root, 'clone', '-q', bare, other)
  configure(other)
  const sha = await commitFile(other, 'remote.txt', 'from the host\n')
  git(other, 'push', '-q', 'origin', 'main')
  return sha
}

test('fetchRemote fetches and remoteBranchHead reads the remote-tracking tip', async (t) => {
  const { root, repo, bare } = await setup(t)
  const sha = await advanceRemote(root, bare)
  assert.notEqual(await remoteBranchHead(repo, 'origin', 'main'), sha, 'not fetched yet')
  assert.deepEqual(await fetchRemote(repo, 'origin'), { ok: true, reason: null })
  assert.equal(await remoteBranchHead(repo, 'origin', 'main'), sha)
  assert.equal(await remoteBranchHead(repo, 'origin', 'no-such-branch'), null)
})

test('fetchRemote reports an unreachable remote without throwing', async (t) => {
  const { root, repo } = await setup(t)
  git(repo, 'remote', 'add', 'gone', path.join(root, 'missing.git'))
  const result = await fetchRemote(repo, 'gone')
  assert.equal(result.ok, false)
  assert.equal(typeof result.reason, 'string')
  assert.notEqual(result.reason, '')
})

test('the helpers reject option-like remotes and branches', async (t) => {
  const { repo } = await setup(t)
  await assert.rejects(fetchRemote(repo, '--upload-pack=x'), TypeError)
  await assert.rejects(remoteBranchHead(repo, 'origin', '-x'), TypeError)
  await assert.rejects(remoteBranchHead(repo, 'origin', 'a b'), TypeError)
  await assert.rejects(fastForwardBase(repo, 'main', 'HEAD~1'), TypeError)
  await assert.rejects(deleteBranchAt(repo, 'main@{1}', 'a'.repeat(40)), TypeError)
  await assert.rejects(fetchRemote('relative/dir', 'origin'), TypeError)
  for (const bad of [null, undefined, '', ' origin ', 42, '..']) {
    await assert.rejects(fetchRemote(repo, bad), TypeError, `remote ${JSON.stringify(bad)} is rejected`)
    await assert.rejects(remoteBranchHead(repo, bad, 'main'), TypeError)
  }
})

test('fastForwardBase moves the checked-out base to the fetched remote tip', async (t) => {
  const { root, repo, bare } = await setup(t)
  const sha = await advanceRemote(root, bare)
  await fetchRemote(repo, 'origin')
  const result = await fastForwardBase(repo, 'main', sha)
  assert.deepEqual(result, { ok: true, reason: null, commit: sha })
  assert.equal(git(repo, 'rev-parse', 'HEAD'), sha)
  assert.equal(await fs.readFile(path.join(repo, 'remote.txt'), 'utf8'), 'from the host\n', 'the working tree follows')
})

test('fastForwardBase refuses a diverged base and a root on another branch', async (t) => {
  const { root, repo, bare } = await setup(t)
  const sha = await advanceRemote(root, bare)
  await fetchRemote(repo, 'origin')
  const local = await commitFile(repo, 'local.txt', 'local only\n')
  const diverged = await fastForwardBase(repo, 'main', sha)
  assert.equal(diverged.ok, false)
  assert.equal(typeof diverged.reason, 'string')
  assert.equal(git(repo, 'rev-parse', 'HEAD'), local, 'a refused fast-forward leaves main alone')

  git(repo, 'switch', '-q', '-c', 'side')
  const elsewhere = await fastForwardBase(repo, 'main', sha)
  assert.equal(elsewhere.ok, false)
  assert.match(elsewhere.reason, /main/)
  assert.equal(elsewhere.commit, null)
})

test('fastForwardBase is not fooled by a tag named like the base branch', async (t) => {
  const { root, repo, bare } = await setup(t)
  git(repo, 'tag', 'main')
  const sha = await advanceRemote(root, bare)
  await fetchRemote(repo, 'origin')
  assert.deepEqual(await fastForwardBase(repo, 'main', sha), { ok: true, reason: null, commit: sha })
})

test('deleteBranchAt deletes an unmerged branch at its expected tip only', async (t) => {
  const { repo } = await setup(t)
  git(repo, 'switch', '-q', '-c', 'task/m1-1')
  const tip = await commitFile(repo, 'task.txt', 'task work\n')
  git(repo, 'switch', '-q', 'main')

  const stale = await deleteBranchAt(repo, 'task/m1-1', 'c'.repeat(40))
  assert.equal(stale.ok, false, 'a moved branch is not deleted')
  assert.equal(git(repo, 'rev-parse', 'refs/heads/task/m1-1'), tip)

  const done = await deleteBranchAt(repo, 'task/m1-1', tip)
  assert.equal(done.ok, true)
  assert.throws(() => git(repo, 'rev-parse', '--verify', '--quiet', 'refs/heads/task/m1-1'))
})

test('deleteBranchAt refuses a branch checked out in a worktree', async (t) => {
  const { root, repo } = await setup(t)
  const worktree = path.join(root, 'wt')
  git(repo, 'worktree', 'add', '-q', '-b', 'task/m1-2', worktree)
  const tip = git(worktree, 'rev-parse', 'HEAD')
  const result = await deleteBranchAt(repo, 'task/m1-2', tip)
  assert.equal(result.ok, false)
  assert.match(result.message, /checked out/)
  assert.equal(git(repo, 'rev-parse', 'refs/heads/task/m1-2'), tip)

  const main = await deleteBranchAt(repo, 'main', git(repo, 'rev-parse', 'HEAD'))
  assert.equal(main.ok, false, 'the checked-out base is never deleted')
})
