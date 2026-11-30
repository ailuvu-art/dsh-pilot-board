/**
 * Host tests for src/core/git.mjs against real repositories in a temp directory:
 * a main checkout, a linked worktree on another branch, and detached HEAD.
 *
 * Everything runs inside one `describe` so the fixture hooks run before the
 * suites (node:test runs top-level describes before a top-level `before`).
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'

import { addWorktree, baseHead, currentBranch, readBaseFile, resolveProject, worktreeTarget } from '../../src/core/git.mjs'

const ROADMAP = '# Roadmap: Fixture\n\n## M1: Foundation\n### M1.1: CI setup\n- Depends: —\n'
const OPTIONS = { timeoutMs: 10_000 }

/** Run git in `cwd`, returning trimmed stdout. */
function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}

/** Create a repository with a local identity so commits work without global config. */
function initRepo(dir) {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 'Roadmap Test')
  git(dir, 'config', 'user.email', 'roadmap@test.local')
  git(dir, 'config', 'commit.gpgsign', 'false')
  return dir
}

/** Write and commit one file; returns the new HEAD sha. */
async function commitFile(dir, rel, text, message) {
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
  await fs.writeFile(path.join(dir, rel), text)
  git(dir, 'add', '--', rel)
  git(dir, 'commit', '-q', '-m', message)
  return git(dir, 'rev-parse', 'HEAD')
}

// concurrency: 1 — tests here share the fixture repos and some mutate them (detach, dirty file).
describe('src/core/git.mjs', { concurrency: 1 }, () => {
  /** @type {string} temp root, removed afterwards */
  let root
  /** @type {string} main checkout on `main` */
  let main
  /** @type {string} linked worktree on `feature` */
  let linked
  /** @type {string} commit of `main` that carries ROADMAP.md */
  let baseCommit
  /** @type {string} directory outside every repository */
  let plain

  before(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'roadmap-git-'))
    plain = path.join(root, 'plain')
    await fs.mkdir(plain)
    main = initRepo(path.join(root, 'main'))
    await commitFile(main, 'docs/notes.md', 'notes\n', 'add docs')
    // Last commit on main, so it is also the value of `git rev-parse main`.
    baseCommit = await commitFile(main, 'ROADMAP.md', ROADMAP, 'add roadmap')
    linked = path.join(root, 'linked')
    git(main, 'worktree', 'add', '-q', '-b', 'feature', linked, 'main')
  })

  after(async () => {
    if (root !== undefined) await fs.rm(root, { recursive: true, force: true })
  })

  describe('resolveProject', () => {
    test('main checkout and linked worktree share one projectId', async () => {
      const a = await resolveProject(main, OPTIONS)
      const b = await resolveProject(linked, OPTIONS)
      assert.ok(a && b)
      assert.match(a.projectId, /^[0-9a-f]{16}$/)
      assert.equal(a.projectId, b.projectId)
      assert.equal(a.commonDir, b.commonDir)
      assert.equal(a.repoName, 'main')
      assert.equal(a.commonDir, await fs.realpath(path.join(main, '.git')))
      assert.notEqual(a.toplevel, b.toplevel)
      assert.equal(a.toplevel, await fs.realpath(main))
      assert.equal(b.toplevel, await fs.realpath(linked))
    })

    test('projectId is sha256(realpath(commonDir)) truncated to 16 hex', async () => {
      const project = await resolveProject(main, OPTIONS)
      const expected = createHash('sha256').update(await fs.realpath(path.join(main, '.git'))).digest('hex').slice(0, 16)
      assert.equal(project.projectId, expected)
    })

    test('a subdirectory resolves to the same project and keeps its toplevel', async () => {
      const project = await resolveProject(path.join(linked, 'docs'), OPTIONS)
      assert.ok(project)
      assert.equal(project.projectId, (await resolveProject(main, OPTIONS)).projectId)
      assert.equal(project.toplevel, await fs.realpath(linked))
    })

    test('non-repository directory → null', async () => {
      assert.equal(await resolveProject(plain, OPTIONS), null)
      assert.equal(await resolveProject(os.tmpdir(), OPTIONS), null)
    })

    test('rejects a cwd that git could read as an option', async () => {
      await assert.rejects(resolveProject('-C', OPTIONS), TypeError)
      await assert.rejects(resolveProject('relative/dir', OPTIONS), TypeError)
    })
  })

  describe('readBaseFile', () => {
    test('reads main even when the worktree committed and then edited a different ROADMAP.md', async () => {
      await commitFile(linked, 'ROADMAP.md', '# Roadmap: Feature branch\n', 'feature roadmap')
      await fs.writeFile(path.join(linked, 'ROADMAP.md'), '# Roadmap: Dirty edit\n')
      assert.equal(await fs.readFile(path.join(linked, 'ROADMAP.md'), 'utf8'), '# Roadmap: Dirty edit\n')
      assert.notEqual(git(linked, 'rev-parse', 'HEAD'), baseCommit)

      for (const cwd of [main, linked]) {
        assert.deepEqual(await readBaseFile(cwd, 'main', 'ROADMAP.md', OPTIONS), { commit: baseCommit, text: ROADMAP })
      }
    })

    test('accepts the common dir as the base directory', async () => {
      const project = await resolveProject(main, OPTIONS)
      assert.deepEqual(
        await readBaseFile(project.commonDir, 'main', 'ROADMAP.md', OPTIONS),
        { commit: baseCommit, text: ROADMAP },
      )
    })

    test('reads a nested path as committed on main', async () => {
      assert.deepEqual(await readBaseFile(linked, 'main', 'docs/notes.md', OPTIONS), { commit: baseCommit, text: 'notes\n' })
    })

    test('missing branch → null', async () => {
      assert.equal(await readBaseFile(main, 'does-not-exist', 'ROADMAP.md', OPTIONS), null)
      assert.equal(await readBaseFile(linked, 'does-not-exist', 'ROADMAP.md', OPTIONS), null)
    })

    test('missing file → null, including a path that is a tree', async () => {
      assert.equal(await readBaseFile(main, 'main', 'NOPE.md', OPTIONS), null)
      assert.equal(await readBaseFile(main, 'main', 'docs', OPTIONS), null)
    })

    test('rejects arguments that git could read as options', async () => {
      await assert.rejects(readBaseFile(main, '--help', 'ROADMAP.md', OPTIONS), TypeError)
      await assert.rejects(readBaseFile(main, 'main', '--output=/tmp/x', OPTIONS), TypeError)
      await assert.rejects(readBaseFile(main, 'main', '/etc/passwd', OPTIONS), TypeError)
      await assert.rejects(readBaseFile(main, 'main', '../outside.md', OPTIONS), TypeError)
      await assert.rejects(readBaseFile(main, 'main', 'a\0b', OPTIONS), TypeError)
    })
  })

  describe('baseHead', () => {
    test('returns the sha of the base branch from any worktree or the common dir', async () => {
      assert.equal(await baseHead(main, 'main', OPTIONS), baseCommit)
      assert.equal(await baseHead(linked, 'main', OPTIONS), baseCommit)
      assert.equal(await baseHead(path.join(main, '.git'), 'main', OPTIONS), baseCommit)
    })

    test('missing branch → null', async () => {
      assert.equal(await baseHead(main, 'nope', OPTIONS), null)
    })

    test('rejects a branch that git could read as an option', async () => {
      await assert.rejects(baseHead(main, '-x', OPTIONS), TypeError)
      await assert.rejects(baseHead(main, 'main:ROADMAP.md', OPTIONS), TypeError)
    })

    test('rejects revision expressions instead of resolving them', async () => {
      // The repo has two commits, so `main~1`, `main@{1}` and `main^0` are all
      // resolvable revisions; baseHead must refuse them as branch names.
      for (const name of ['main^0', 'main~1', 'main@{1}', 'main^{tree}', 'HEAD', 'main..other', 'main /x']) {
        await assert.rejects(baseHead(main, name, OPTIONS), TypeError, `baseHead accepted ${JSON.stringify(name)}`)
        await assert.rejects(readBaseFile(main, name, 'ROADMAP.md', OPTIONS), TypeError, `readBaseFile accepted ${JSON.stringify(name)}`)
      }
      // A plain branch name still works.
      assert.equal(await baseHead(main, 'main', OPTIONS), baseCommit)
    })
  })

  describe('currentBranch', () => {
    test('names the checked-out branch in the main checkout and the worktree', async () => {
      assert.equal(await currentBranch(main, OPTIONS), 'main')
      assert.equal(await currentBranch(linked, OPTIONS), 'feature')
    })

    test('detached HEAD → HEAD@<sha7>', async () => {
      // Detach at the current commit: an earlier test left ROADMAP.md modified.
      git(linked, 'checkout', '-q', '--detach', 'HEAD')
      try {
        const short = git(linked, 'rev-parse', '--short=7', 'HEAD')
        assert.equal(await currentBranch(linked, OPTIONS), `HEAD@${short}`)
        assert.match(await currentBranch(linked, OPTIONS), /^HEAD@[0-9a-f]{7}$/)
      } finally {
        git(linked, 'checkout', '-q', 'feature')
      }
    })

    test('a non-repository directory throws', async () => {
      await assert.rejects(currentBranch(plain, OPTIONS), /cannot determine branch/)
    })

    test('a repository without commits reports the unborn branch', async () => {
      // HEAD is a symbolic ref before the first commit, so the branch name is known.
      const fresh = initRepo(path.join(root, 'fresh'))
      assert.equal(await currentBranch(fresh, OPTIONS), 'main')
    })
  })

  describe('failures', { concurrency: 1 }, () => {
    test('a git command that exceeds timeoutMs throws instead of returning null', async (t) => {
      // A FIFO in include.path blocks git while it reads config, so a real
      // builtin (`rev-parse`) hangs until the deadline fires. The test supplies
      // its own repository so nothing here touches the shared fixtures.
      const slowRepo = initRepo(path.join(root, 'slow'))
      await commitFile(slowRepo, 'ROADMAP.md', ROADMAP, 'add roadmap')
      const fifo = path.join(root, 'slow.fifo')
      try {
        execFileSync('mkfifo', [fifo])
      } catch {
        t.skip('mkfifo is not available on this platform')
        return
      }
      const slow = { timeoutMs: 400, gitArgs: ['-c', `include.path=${fifo}`] }
      await assert.rejects(baseHead(slowRepo, 'main', slow), /git rev-parse timed out after 400ms/)
      await assert.rejects(resolveProject(slowRepo, slow), /git rev-parse timed out after 400ms/)
      await assert.rejects(readBaseFile(slowRepo, 'main', 'ROADMAP.md', slow), /git rev-parse timed out after 400ms/)
    })

    test('git that cannot be started throws an unexpected-failure error', async () => {
      // Run in a child: a broken PATH must not leak into sibling tests.
      const moduleUrl = new URL('../../src/core/git.mjs', import.meta.url).href
      const script = `
        const { baseHead } = await import(${JSON.stringify(moduleUrl)})
        try {
          await baseHead(${JSON.stringify(main)}, 'main', { timeoutMs: 5000 })
          console.log('no-error')
        } catch (err) {
          // Branch-name validation runs git first, so the missing binary surfaces there.
          console.log(/git check-ref-format failed/.test(err.message) ? 'expected-error' : 'wrong-error: ' + err.message)
        }
      `
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        encoding: 'utf8',
        env: { ...process.env, PATH: path.join(root, 'no-bin') },
      }).trim()
      assert.equal(out, 'expected-error')
    })
  })

  describe('worktreeTarget', () => {
    test('branch and path from id and title', () => {
      const target = worktreeTarget({ commonDir: '/repos/demo/.git', repoName: 'demo', taskId: 'M1.1', title: 'Start a task from the board!' })
      assert.deepEqual(target, {
        root: '/repos/demo',
        branch: 'task/m1-1-start-a-task-from-the-board',
        path: '/repos/demo-worktrees/m1-1',
      })
    })
    test('slug is cut to 40 characters without a trailing dash', () => {
      const { branch } = worktreeTarget({ commonDir: '/r/x/.git', repoName: 'x', taskId: 'M2.10', title: 'a'.repeat(39) + ' bbbb' })
      assert.equal(branch, `task/m2-10-${'a'.repeat(39)}`)
    })
    test('non-ascii characters become dashes; a title with nothing left gives a bare id branch', () => {
      assert.equal(worktreeTarget({ commonDir: '/r/x/.git', repoName: 'x', taskId: 'M1.2', title: 'Nhiệm vụ' }).branch, 'task/m1-2-nhi-m-v')
      assert.equal(worktreeTarget({ commonDir: '/r/x/.git', repoName: 'x', taskId: 'M1.2', title: '!!!' }).branch, 'task/m1-2')
    })
  })

  describe('addWorktree', () => {
    test('creates the branch from the base and checks it out at the path', async () => {
      const dir = initRepo(path.join(root, 'wt-main'))
      await commitFile(dir, 'ROADMAP.md', ROADMAP, 'init')
      const target = { root: dir, branch: 'task/m1-1-x', path: path.join(root, 'wt-main-worktrees', 'm1-1'), baseBranch: 'main' }
      assert.deepEqual(await addWorktree(target, OPTIONS), { branch: 'task/m1-1-x', path: target.path })
      assert.equal(git(target.path, 'symbolic-ref', '--short', 'HEAD'), 'task/m1-1-x')
      assert.equal(git(target.path, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', 'main'))
    })
    test('existing branch or path → worktree-exists, nothing created', async () => {
      const dir = initRepo(path.join(root, 'wt-exists'))
      await commitFile(dir, 'ROADMAP.md', ROADMAP, 'init')
      git(dir, 'branch', 'task/m1-1-x')
      const wtPath = path.join(root, 'wt-exists-worktrees', 'm1-1')
      await assert.rejects(addWorktree({ root: dir, branch: 'task/m1-1-x', path: wtPath, baseBranch: 'main' }, OPTIONS), { code: 'worktree-exists' })
      await assert.rejects(fs.stat(wtPath))
      mkdirSync(path.join(root, 'wt-exists-worktrees', 'm1-2'), { recursive: true })
      await assert.rejects(addWorktree({ root: dir, branch: 'task/m1-2-y', path: path.join(root, 'wt-exists-worktrees', 'm1-2'), baseBranch: 'main' }, OPTIONS), { code: 'worktree-exists' })
      assert.equal(git(dir, 'branch', '--list', 'task/m1-2-y'), '')
    })
    test('invalid branch or base → TypeError', async () => {
      const dir = initRepo(path.join(root, 'wt-invalid'))
      await commitFile(dir, 'ROADMAP.md', ROADMAP, 'init')
      const wtPath = path.join(root, 'wt-invalid-worktrees', 'm1-1')
      for (const branch of ['-x', 'a..b']) {
        await assert.rejects(addWorktree({ root: dir, branch, path: wtPath, baseBranch: 'main' }, OPTIONS), TypeError)
      }
      await assert.rejects(addWorktree({ root: dir, branch: 'task/m1-1-x', path: wtPath, baseBranch: '-main' }, OPTIONS), TypeError)
      await assert.rejects(fs.lstat(wtPath))
    })
    test('missing base branch → throws, no branch and no path', async () => {
      const dir = initRepo(path.join(root, 'wt-nobase'))
      await commitFile(dir, 'ROADMAP.md', ROADMAP, 'init')
      const wtPath = path.join(root, 'wt-nobase-worktrees', 'm1-1')
      await assert.rejects(addWorktree({ root: dir, branch: 'task/m1-1-x', path: wtPath, baseBranch: 'nope' }, OPTIONS))
      assert.equal(git(dir, 'branch', '--list', 'task/m1-1-x'), '')
      await assert.rejects(fs.lstat(wtPath))
    })
    test('registered but missing worktree path → worktree-exists, no new branch', async () => {
      const dir = initRepo(path.join(root, 'wt-registered'))
      await commitFile(dir, 'ROADMAP.md', ROADMAP, 'init')
      const wtPath = path.join(root, 'wt-registered-worktrees', 'm1-1')
      await addWorktree({ root: dir, branch: 'task/m1-1-x', path: wtPath, baseBranch: 'main' }, OPTIONS)
      await fs.rm(wtPath, { recursive: true, force: true })
      await assert.rejects(addWorktree({ root: dir, branch: 'task/m1-1-y', path: wtPath, baseBranch: 'main' }, OPTIONS), { code: 'worktree-exists' })
      assert.equal(git(dir, 'branch', '--list', 'task/m1-1-y'), '')
    })
    test('broken symlink at the path → worktree-exists', async () => {
      const dir = initRepo(path.join(root, 'wt-symlink'))
      await commitFile(dir, 'ROADMAP.md', ROADMAP, 'init')
      const wtPath = path.join(root, 'wt-symlink-worktrees', 'm1-1')
      mkdirSync(path.dirname(wtPath), { recursive: true })
      await fs.symlink(path.join(root, 'does-not-exist'), wtPath)
      await assert.rejects(addWorktree({ root: dir, branch: 'task/m1-1-x', path: wtPath, baseBranch: 'main' }, OPTIONS), { code: 'worktree-exists' })
      assert.equal(git(dir, 'branch', '--list', 'task/m1-1-x'), '')
    })
  })
})
