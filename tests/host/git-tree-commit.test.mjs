import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { RoadmapError } from '../../src/core/errors.mjs'
import { baseHead, resolveProject } from '../../src/core/git.mjs'
import {
  BUNDLE_FILE_BYTES_MAX,
  BUNDLE_TOTAL_BYTES_MAX,
  commitTreeToBase,
  readBaseTree,
  readWorktreeTree,
  writeWorktreeTree,
} from '../../src/core/git-tree.mjs'

function makeRepo(t, { initialCommit = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-git-tree-')))
  t?.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  execFileSync('git', ['init', '-qb', 'main'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir })
  if (initialCommit) {
    fs.writeFileSync(path.join(dir, 'README.md'), '# hello\n')
    fs.writeFileSync(path.join(dir, 'ROADMAP.md'), '# Roadmap: Legacy\n')
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir })
  }
  return dir
}

test('commitTreeToBase writes .roadmap/ files, prunes removed milestones, short-circuits no-op, and optionally removes ROADMAP.md', async (t) => {
  const root = makeRepo(t)
  const project = await resolveProject(root)
  const head0 = await baseHead(root, 'main')
  assert.equal(await readBaseTree(project.commonDir, 'main'), null)

  const files1 = new Map([
    ['manifest.json', '{"schemaVersion":1}\n'],
    ['milestones/M1.json', '{"id":"M1"}\n'],
    ['milestones/M2.json', '{"id":"M2"}\n'],
    ['state/tasks.json', '{\n  "schemaVersion": 1,\n  "tasks": []\n}\n'],
  ])
  const res1 = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files: files1,
    removePaths: ['ROADMAP.md'], expected: head0, message: 'chore(roadmap): init bundle',
  })
  assert.equal(res1.ok, true)
  assert.equal(res1.noop, false)
  assert.deepEqual(res1.warnings, [])
  assert.equal(fs.existsSync(path.join(root, 'ROADMAP.md')), false)
  assert.equal(fs.existsSync(path.join(root, '.roadmap/milestones/M2.json')), true)
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root }).toString().trim(), '')

  const expectedSubtree1 = execFileSync('git', ['rev-parse', `${res1.commit}:.roadmap`], { cwd: root }).toString().trim()
  assert.equal(res1.treeSha, expectedSubtree1)

  // Identical second commit is a no-op (no empty commit created)
  const resNoop = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files: files1,
    expected: res1.commit, message: 'chore(roadmap): noop',
  })
  assert.equal(resNoop.ok, true)
  assert.equal(resNoop.noop, true)
  assert.equal(resNoop.commit, res1.commit)
  assert.equal(resNoop.treeSha, expectedSubtree1)

  // If .roadmap/ is unchanged, removing an existing root path (like README.md) is NOT a no-op because root tree changes
  fs.writeFileSync(path.join(root, 'ROADMAP.md'), '# Roadmap: Restored\n')
  execFileSync('git', ['add', 'ROADMAP.md'], { cwd: root })
  execFileSync('git', ['commit', '-qm', 're-add legacy roadmap'], { cwd: root })
  const headWithLegacy = await baseHead(root, 'main')

  const resRemoveOnly = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files: files1,
    removePaths: ['ROADMAP.md'], expected: headWithLegacy, message: 'chore(roadmap): remove legacy only',
  })
  assert.equal(resRemoveOnly.ok, true)
  assert.equal(resRemoveOnly.noop, false)
  assert.notEqual(resRemoveOnly.commit, headWithLegacy)
  assert.equal(resRemoveOnly.treeSha, expectedSubtree1)
  assert.equal(fs.existsSync(path.join(root, 'ROADMAP.md')), false)

  // Removing M2.json from files map deletes .roadmap/milestones/M2.json from git tree and checkout
  const files2 = new Map([
    ['manifest.json', '{"schemaVersion":1,"v":2}\n'],
    ['milestones/M1.json', '{"id":"M1"}\n'],
  ])
  const res2 = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files: files2,
    expected: resRemoveOnly.commit, message: 'chore(roadmap): drop M2 file',
  })
  assert.equal(res2.ok, true)
  assert.equal(res2.noop, false)
  assert.equal(fs.existsSync(path.join(root, '.roadmap/milestones/M2.json')), false)
  assert.equal(fs.existsSync(path.join(root, '.roadmap/state/tasks.json')), false)

  const readBack = await readBaseTree(project.commonDir, 'main')
  assert.equal(readBack.commit, res2.commit)
  assert.equal(readBack.treeSha, res2.treeSha)
  assert.deepEqual([...readBack.files.keys()].sort(), ['manifest.json', 'milestones/M1.json'])
  assert.equal(readBack.files.get('manifest.json'), '{"schemaVersion":1,"v":2}\n')
})

test('commitTreeToBase refuses dirty, wrong-branch, merging, and moved checkouts without mutating git state', async (t) => {
  const root = makeRepo(t)
  const project = await resolveProject(root)
  const head0 = await baseHead(root, 'main')
  const files = new Map([['manifest.json', '{}\n']])

  // Dirty tracked file -> busy
  fs.writeFileSync(path.join(root, 'README.md'), 'dirty\n')
  const dirty = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files, expected: head0, message: 'blocked dirty',
  })
  assert.deepEqual([dirty.ok, dirty.code], [false, 'busy'])
  execFileSync('git', ['checkout', '--', 'README.md'], { cwd: root })

  // Untracked colliding file under .roadmap/ -> busy before committing
  fs.mkdirSync(path.join(root, '.roadmap'), { recursive: true })
  fs.writeFileSync(path.join(root, '.roadmap/manifest.json'), '{"untracked":true}\n')
  const untrackedPrefix = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files, expected: head0, message: 'blocked untracked .roadmap',
  })
  assert.deepEqual([untrackedPrefix.ok, untrackedPrefix.code], [false, 'busy'])
  assert.equal(await baseHead(root, 'main'), head0)
  fs.rmSync(path.join(root, '.roadmap'), { recursive: true, force: true })

  // Merge in progress -> busy
  fs.writeFileSync(path.join(project.commonDir, 'MERGE_HEAD'), `${head0}\n`)
  const merging = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files, expected: head0, message: 'blocked merge',
  })
  assert.deepEqual([merging.ok, merging.code], [false, 'busy'])
  fs.rmSync(path.join(project.commonDir, 'MERGE_HEAD'))

  // Checkout on another branch -> busy
  execFileSync('git', ['checkout', '-qb', 'feature'], { cwd: root })
  const wrongBranch = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files, expected: head0, message: 'blocked branch',
  })
  assert.deepEqual([wrongBranch.ok, wrongBranch.code], [false, 'busy'])
  execFileSync('git', ['checkout', '-q', 'main'], { cwd: root })

  // Base moved -> moved
  fs.writeFileSync(path.join(root, 'README.md'), '# moved\n')
  execFileSync('git', ['commit', '-qam', 'advance main'], { cwd: root })
  const head1 = await baseHead(root, 'main')
  const moved = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files, expected: head0, message: 'blocked moved',
  })
  assert.deepEqual([moved.ok, moved.code], [false, 'moved'])
  assert.equal(await baseHead(root, 'main'), head1)
})

test('commitTreeToBase supports initial commit on an unborn base branch (expected === null) and leaves clean status', async (t) => {
  const root = makeRepo(t, { initialCommit: false })
  const project = await resolveProject(root)
  assert.equal(await baseHead(root, 'main'), null)
  assert.equal(await readBaseTree(project.commonDir, 'main'), null)

  // Staged file on unborn branch -> dirty -> busy
  fs.writeFileSync(path.join(root, 'staged.txt'), 'staged\n')
  execFileSync('git', ['add', 'staged.txt'], { cwd: root })
  const busyStaged = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main',
    files: new Map([['manifest.json', '{"init":true}\n']]), expected: null, message: 'blocked staged',
  })
  assert.deepEqual([busyStaged.ok, busyStaged.code], [false, 'busy'])
  execFileSync('git', ['rm', '-f', '-q', 'staged.txt'], { cwd: root })

  // Untracked colliding file under .roadmap/ -> refused cleanly or avoided; clean unborn checkout succeeds
  const files = new Map([
    ['manifest.json', '{\n  "schemaVersion": 1\n}\n'],
    ['milestones/M1.json', '{\n  "id": "M1"\n}\n'],
  ])
  const res = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main',
    files, expected: null, message: 'chore(roadmap): initial commit on unborn main',
  })
  assert.equal(res.ok, true)
  assert.equal(res.noop, false)
  assert.deepEqual(res.warnings, [])
  assert.equal(await baseHead(root, 'main'), res.commit)
  assert.equal(execFileSync('git', ['rev-list', '--count', 'main'], { cwd: root }).toString().trim(), '1')
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root }).toString().trim(), '')
  assert.equal(fs.readFileSync(path.join(root, '.roadmap/manifest.json'), 'utf8'), '{\n  "schemaVersion": 1\n}\n')

  // Attempting expected: null again now that main exists returns moved
  const secondNull = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main',
    files, expected: null, message: 'should fail CAS',
  })
  assert.deepEqual([secondNull.ok, secondNull.code], [false, 'moved'])

  // Untracked colliding file under .roadmap/ on an unborn branch -> refused cleanly with busy without advancing ref
  const rootUnbornCollide = makeRepo(t, { initialCommit: false })
  const projCollide = await resolveProject(rootUnbornCollide)
  fs.mkdirSync(path.join(rootUnbornCollide, '.roadmap'), { recursive: true })
  fs.writeFileSync(path.join(rootUnbornCollide, '.roadmap/manifest.json'), '{"untracked":"local"}\n')
  const refusedCollide = await commitTreeToBase(rootUnbornCollide, {
    commonDir: projCollide.commonDir, baseBranch: 'main',
    files, expected: null, message: 'blocked untracked collision',
  })
  assert.deepEqual([refusedCollide.ok, refusedCollide.code], [false, 'busy'])
  assert.equal(await baseHead(rootUnbornCollide, 'main'), null)
  assert.equal(fs.readFileSync(path.join(rootUnbornCollide, '.roadmap/manifest.json'), 'utf8'), '{"untracked":"local"}\n')
})

test('readBaseTree works against a bare repository without a working tree', async (t) => {
  const root = makeRepo(t)
  const project = await resolveProject(root)
  const head0 = await baseHead(root, 'main')
  const files = new Map([
    ['manifest.json', '{"bare":true}\n'],
    ['milestones/M1.json', '{"id":"M1"}\n'],
    ['state/feedback.json', '{"items":[]}\n'],
  ])
  const committed = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files, expected: head0, message: 'chore(roadmap): seed for bare clone',
  })
  assert.equal(committed.ok, true)

  const bareDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-git-tree-bare-')))
  t.after(() => fs.rmSync(bareDir, { recursive: true, force: true }))
  const bareRepo = path.join(bareDir, 'origin.git')
  execFileSync('git', ['clone', '--bare', '-q', root, bareRepo])

  const readBare = await readBaseTree(bareRepo, 'main')
  assert.notEqual(readBare, null)
  assert.equal(readBare.commit, committed.commit)
  assert.equal(readBare.treeSha, committed.treeSha)
  assert.deepEqual(readBare.files, files)
})

test('writeWorktreeTree and readWorktreeTree round-trip, prune stale files, reject invalid paths, and refuse symlinks', async (t) => {
  const root = makeRepo(t)

  // Missing manifest.json returns null
  assert.equal(await readWorktreeTree(root), null)
  fs.mkdirSync(path.join(root, '.roadmap/milestones'), { recursive: true })
  fs.writeFileSync(path.join(root, '.roadmap/milestones/M99.json'), '{"stale":true}\n')
  assert.equal(await readWorktreeTree(root), null)

  // Write bundle and verify M99.json + nested stale files are pruned
  fs.mkdirSync(path.join(root, '.roadmap/state'), { recursive: true })
  fs.writeFileSync(path.join(root, '.roadmap/state/feedback.json'), '{"old":true}\n')
  const written = await writeWorktreeTree(root, new Map([
    ['manifest.json', '{"disk":true}\n'],
    ['milestones/M1.json', '{"id":"M1"}\n'],
    ['state/tasks.json', '{"tasks":[]}\n'],
  ]))
  assert.equal(written.filesWritten, 3)
  assert.equal(fs.existsSync(path.join(root, '.roadmap/milestones/M99.json')), false)
  assert.equal(fs.existsSync(path.join(root, '.roadmap/state/feedback.json')), false)

  const disk = await readWorktreeTree(root)
  assert.deepEqual([...disk.keys()].sort(), ['manifest.json', 'milestones/M1.json', 'state/tasks.json'])
  assert.equal(disk.get('manifest.json'), '{"disk":true}\n')

  // Reject path traversal, leading slash, and backslashes
  for (const badPath of ['../outside.json', 'milestones/../../escape.json', '/abs.json', 'state\\tasks.json', '-flag.json', '']) {
    await assert.rejects(
      () => writeWorktreeTree(root, new Map([[badPath, '{}\n']])),
      TypeError,
      `writeWorktreeTree must reject ${JSON.stringify(badPath)}`,
    )
    await assert.rejects(
      () => commitTreeToBase(root, {
        commonDir: path.join(root, '.git'), baseBranch: 'main',
        files: new Map([[badPath, '{}\n']]), expected: null, message: 'bad path',
      }),
      TypeError,
      `commitTreeToBase must reject ${JSON.stringify(badPath)}`,
    )
  }

  // Refuse symlinks at <root>/.roadmap or inside subdirectories
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-git-tree-outside-')))
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }))
  fs.writeFileSync(path.join(outside, 'manifest.json'), '{"hijack":true}\n')

  // Case 1: subdirectory inside .roadmap is a symlink
  fs.rmSync(path.join(root, '.roadmap/state'), { recursive: true, force: true })
  fs.symlinkSync(outside, path.join(root, '.roadmap/state'))
  await assert.rejects(() => readWorktreeTree(root), /symlink|symbolic link/i)
  await assert.rejects(
    () => writeWorktreeTree(root, new Map([['manifest.json', '{}\n'], ['state/tasks.json', '{}\n']])),
    /symlink|symbolic link/i,
  )

  // Case 2: .roadmap itself is a symlink
  fs.rmSync(path.join(root, '.roadmap'), { recursive: true, force: true })
  fs.symlinkSync(outside, path.join(root, '.roadmap'))
  await assert.rejects(() => readWorktreeTree(root), /symlink|symbolic link/i)
  await assert.rejects(
    () => writeWorktreeTree(root, new Map([['manifest.json', '{}\n']])),
    /symlink|symbolic link/i,
  )
})

test('every git command of commitTreeToBase and readBaseTree runs with LC_ALL=C, GIT_OPTIONAL_LOCKS=0, GIT_TERMINAL_PROMPT=0', async (t) => {
  const root = makeRepo(t)
  const project = await resolveProject(root)
  const head0 = await baseHead(root, 'main')

  const realGit = execFileSync('sh', ['-c', 'command -v git']).toString().trim()
  const bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-git-tree-bin-')))
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }))
  const log = path.join(bin, 'env.log')
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    `printf '%s %s %s %s\\n' "$1" "$LC_ALL" "$GIT_OPTIONAL_LOCKS" "$GIT_TERMINAL_PROMPT" >> '${log}'`,
    `exec '${realGit}' "$@"`,
  ].join('\n'), { mode: 0o755 })

  const saved = {
    PATH: process.env.PATH,
    LC_ALL: process.env.LC_ALL,
    GIT_OPTIONAL_LOCKS: process.env.GIT_OPTIONAL_LOCKS,
    GIT_TERMINAL_PROMPT: process.env.GIT_TERMINAL_PROMPT,
  }
  Object.assign(process.env, {
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    LC_ALL: 'fr_FR.UTF-8',
    GIT_OPTIONAL_LOCKS: '1',
    GIT_TERMINAL_PROMPT: '1',
  })
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  const committed = await commitTreeToBase(root, {
    commonDir: project.commonDir,
    baseBranch: 'main',
    files: new Map([['manifest.json', '{"env":true}\n']]),
    expected: head0,
    message: 'chore(roadmap): test git env',
  })
  assert.equal(committed.ok, true)
  const read = await readBaseTree(project.commonDir, 'main')
  assert.equal(read.files.get('manifest.json'), '{"env":true}\n')

  const lines = fs.readFileSync(log, 'utf8').trim().split('\n')
  for (const sub of ['hash-object', 'read-tree', 'update-index', 'write-tree', 'commit-tree', 'update-ref', 'ls-tree', 'cat-file']) {
    assert.ok(lines.some(line => line.startsWith(`${sub} `)), `${sub} ran through wrapper`)
  }
  for (const line of lines) assert.match(line, / C 0 0$/, line)
})

test('a git that exits early without reading stdin during commitTreeToBase returns busy refusal instead of crashing', async (t) => {
  const root = makeRepo(t)
  const project = await resolveProject(root)
  const head0 = await baseHead(root, 'main')

  const realGit = execFileSync('sh', ['-c', 'command -v git']).toString().trim()
  const bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-git-tree-early-')))
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }))
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    'if [ "$1" = hash-object ]; then exit 1; fi',
    `exec '${realGit}' "$@"`,
  ].join('\n'), { mode: 0o755 })

  const savedPath = process.env.PATH
  process.env.PATH = `${bin}${path.delimiter}${savedPath}`
  t.after(() => { process.env.PATH = savedPath })

  const res = await commitTreeToBase(root, {
    commonDir: project.commonDir,
    baseBranch: 'main',
    files: new Map([['manifest.json', `${'x'.repeat(8 * 1024 * 1024)}\n`]]),
    expected: head0,
    message: 'chore(roadmap): early exit',
  })
  assert.deepEqual([res.ok, res.code], [false, 'busy'])
  assert.equal(await baseHead(root, 'main'), head0)
})

test('readBaseTree throws on unexpected git errors, timeouts, and committed symlinks instead of returning null', async (t) => {
  const root = makeRepo(t)
  const project = await resolveProject(root)
  const head0 = await baseHead(root, 'main')

  const seeded = await commitTreeToBase(root, {
    commonDir: project.commonDir,
    baseBranch: 'main',
    files: new Map([['manifest.json', '{"ok":true}\n']]),
    expected: head0,
    message: 'chore(roadmap): seed',
  })
  assert.equal(seeded.ok, true)

  // 1. Timeout via blocking FIFO in include.path -> must reject, not return null
  const fifoDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-git-tree-fifo-')))
  t.after(() => fs.rmSync(fifoDir, { recursive: true, force: true }))
  const fifo = path.join(fifoDir, 'slow.fifo')
  let hasFifo = true
  try {
    execFileSync('mkfifo', [fifo])
  } catch {
    hasFifo = false
  }
  if (hasFifo) {
    await assert.rejects(
      () => readBaseTree(project.commonDir, 'main', '.roadmap', { timeoutMs: 300, gitArgs: ['-c', `include.path=${fifo}`] }),
      /timed out/i,
    )
  }

  // 2. Unexpected failure in ls-tree / cat-file after subtree resolves -> must reject, not return null
  const realGit = execFileSync('sh', ['-c', 'command -v git']).toString().trim()
  const bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-git-tree-fail-')))
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }))
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    'if [ "$1" = "ls-tree" ]; then echo "corrupt tree" >&2; exit 128; fi',
    `exec '${realGit}' "$@"`,
  ].join('\n'), { mode: 0o755 })

  const savedPath = process.env.PATH
  process.env.PATH = `${bin}${path.delimiter}${savedPath}`
  try {
    await assert.rejects(
      () => readBaseTree(project.commonDir, 'main'),
      /ls-tree failed/i,
    )
  } finally {
    process.env.PATH = savedPath
  }

  // 2b. Timeout in readBaseTree's own rev-parse/ls-tree call (after baseHead succeeds) -> must reject, not return null
  const binSlowSub = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-git-tree-slowsub-')))
  t.after(() => fs.rmSync(binSlowSub, { recursive: true, force: true }))
  fs.writeFileSync(path.join(binSlowSub, 'git'), [
    '#!/bin/sh',
    'if [ "$1" = "ls-tree" ]; then sleep 2; fi',
    `exec '${realGit}' "$@"`,
  ].join('\n'), { mode: 0o755 })
  process.env.PATH = `${binSlowSub}${path.delimiter}${savedPath}`
  try {
    await assert.rejects(
      () => readBaseTree(project.commonDir, 'main', '.roadmap', { timeoutMs: 250 }),
      /timed out/i,
    )
  } finally {
    process.env.PATH = savedPath
  }

  // 3. Committed symlink at an owned bundle path (mode 120000) -> rejects with 422 bundle-invalid
  fs.mkdirSync(path.join(root, '.roadmap/state'), { recursive: true })
  fs.symlinkSync('../README.md', path.join(root, '.roadmap/state/tasks.json'))
  execFileSync('git', ['add', '.roadmap/state/tasks.json'], { cwd: root })
  execFileSync('git', ['commit', '-qm', 'add committed symlink'], { cwd: root })
  await assert.rejects(
    () => readBaseTree(project.commonDir, 'main'),
    (err) => err instanceof RoadmapError && err.code === 'bundle-invalid' && err.status === 422,
  )
})

test('readBaseTree loads every blob through one cat-file --batch, caches the same commit, and notices a moved branch', async (t) => {
  const root = makeRepo(t)
  const project = await resolveProject(root)
  const head0 = await baseHead(root, 'main')
  const files = new Map([
    ['manifest.json', '{"schemaVersion":1}\n'],
    ['milestones/M1.json', '{"schemaVersion":1,"id":"M1","tasks":[]}\n'],
    ['state/tasks.json', '{"schemaVersion":1,"tasks":[]}\n'],
    ['state/feedback.json', '{"schemaVersion":1,"items":[]}\n'],
  ])
  const seeded = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files, expected: head0, message: 'chore(roadmap): seed batch',
  })
  assert.equal(seeded.ok, true)

  const realGit = execFileSync('sh', ['-c', 'command -v git']).toString().trim()
  const bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-git-tree-count-')))
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }))
  const log = path.join(bin, 'calls.log')
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> '${log}'`,
    `exec '${realGit}' "$@"`,
  ].join('\n'), { mode: 0o755 })
  const savedPath = process.env.PATH
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
  t.after(() => { process.env.PATH = savedPath })
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [])

  const first = await readBaseTree(project.commonDir, 'main')
  assert.equal(first.commit, seeded.commit)
  assert.equal(first.files.get('milestones/M1.json'), files.get('milestones/M1.json'))
  assert.equal(calls().filter(line => line === 'cat-file --batch').length, 1, 'one batch process reads every blob')
  assert.equal(calls().some(line => line.startsWith('cat-file blob ')), false, 'no per-file cat-file process')

  const afterFirst = calls().length
  const second = await readBaseTree(project.commonDir, 'main')
  assert.equal(second.commit, first.commit)
  assert.equal(calls().length, afterFirst, 'the same commit costs no git process')
  assert.notEqual(second.files, first.files, 'a cache hit still hands out its own Map')

  // Moving the branch creates a new commit, a new cache key, and fresh content.
  const moved = await commitTreeToBase(root, {
    commonDir: project.commonDir,
    baseBranch: 'main',
    files: new Map([...files, ['milestones/M2.json', '{"schemaVersion":1,"id":"M2","tasks":[]}\n']]),
    expected: seeded.commit,
    message: 'chore(roadmap): move the branch',
  })
  assert.equal(moved.ok, true)
  const afterMove = calls().length
  const third = await readBaseTree(project.commonDir, 'main')
  assert.equal(third.commit, moved.commit)
  assert.notEqual(third.commit, first.commit)
  assert.equal(third.files.has('milestones/M2.json'), true)
  assert.ok(calls().length > afterMove, 'a moved branch is resolved through git again')
})

test('readBaseTree refuses an oversized .roadmap/ file or bundle with 422 bundle-invalid before parsing', async (t) => {
  const root = makeRepo(t)
  const project = await resolveProject(root)
  const head0 = await baseHead(root, 'main')
  const invalid = error => error instanceof RoadmapError && error.code === 'bundle-invalid' && error.status === 422

  const oneBig = await commitTreeToBase(root, {
    commonDir: project.commonDir,
    baseBranch: 'main',
    files: new Map([
      ['manifest.json', '{"schemaVersion":1}\n'],
      ['state/tasks.json', 'x'.repeat(BUNDLE_FILE_BYTES_MAX + 1)],
    ]),
    expected: head0,
    message: 'chore(roadmap): oversized file',
  })
  assert.equal(oneBig.ok, true)
  await assert.rejects(() => readBaseTree(project.commonDir, 'main'), error => invalid(error) && /at most/.test(error.message))

  const chunk = 'y'.repeat(900 * 1024)
  const totalBig = await commitTreeToBase(root, {
    commonDir: project.commonDir,
    baseBranch: 'main',
    files: new Map([
      ['manifest.json', '{"schemaVersion":1}\n'],
      ['milestones/M1.json', chunk],
      ['milestones/M2.json', chunk],
      ['state/tasks.json', chunk],
      ['state/feedback.json', chunk],
      ['state/qa-reports.json', chunk],
    ]),
    expected: oneBig.commit,
    message: 'chore(roadmap): oversized bundle',
  })
  assert.equal(totalBig.ok, true)
  assert.ok(chunk.length * 5 > BUNDLE_TOTAL_BYTES_MAX, 'the fixture exceeds the total budget')
  await assert.rejects(() => readBaseTree(project.commonDir, 'main'), error => invalid(error) && /total limit/.test(error.message))
})

test('writeWorktreeTree prunes only bundle-owned paths, keeps unowned files (~ / spaces), and removePaths handles spaced legacy paths', async (t) => {
  const root = makeRepo(t)
  const project = await resolveProject(root)

  // (a) Stray editor backup / spaced filenames inside .roadmap/ do not crash writeWorktreeTree or readWorktreeTree
  fs.mkdirSync(path.join(root, '.roadmap/milestones'), { recursive: true })
  fs.writeFileSync(path.join(root, '.roadmap/manifest.json'), '{"ok":true}\n')
  fs.writeFileSync(path.join(root, '.roadmap/manifest.json~'), '{"backup":true}\n')
  fs.writeFileSync(path.join(root, '.roadmap/notes (1).txt'), 'scratch\n')

  const rawDisk = await readWorktreeTree(root)
  assert.equal(rawDisk.has('manifest.json~'), false, 'unowned files are ignored by the bundle reader')
  assert.equal(rawDisk.has('notes (1).txt'), false)
  assert.deepEqual([...rawDisk.keys()], ['manifest.json'])

  await writeWorktreeTree(root, new Map([['manifest.json', '{"clean":true}\n']]))
  assert.equal(fs.existsSync(path.join(root, '.roadmap/manifest.json~')), true, 'an unowned backup file is not the bundle\'s to delete')
  assert.equal(fs.existsSync(path.join(root, '.roadmap/notes (1).txt')), true, 'an unowned note is not the bundle\'s to delete')
  const cleanedDisk = await readWorktreeTree(root)
  assert.deepEqual([...cleanedDisk.keys()], ['manifest.json'])

  // Clear working tree .roadmap before testing commitTreeToBase
  fs.rmSync(path.join(root, '.roadmap'), { recursive: true, force: true })

  // (b) commitTreeToBase removes legacy roadmapPath with spaces (e.g. docs/My Roadmap.md)
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true })
  fs.writeFileSync(path.join(root, 'docs/My Roadmap.md'), '# Legacy Spaced Roadmap\n')
  execFileSync('git', ['add', 'docs/My Roadmap.md'], { cwd: root })
  execFileSync('git', ['commit', '-qm', 'add spaced roadmap'], { cwd: root })
  const headSpaced = await baseHead(root, 'main')

  const res = await commitTreeToBase(root, {
    commonDir: project.commonDir,
    baseBranch: 'main',
    files: new Map([['manifest.json', '{"migrated":true}\n']]),
    removePaths: ['docs/My Roadmap.md'],
    expected: headSpaced,
    message: 'chore(roadmap): migrate spaced legacy path',
  })
  assert.equal(res.ok, true)
  assert.equal(fs.existsSync(path.join(root, 'docs/My Roadmap.md')), false)

  // Also ensure dangerous removePaths are still rejected with TypeError
  for (const badRemove of ['', '../outside.md', 'docs/../escape.md', '/abs.md', '-flag.md', 'docs\\win.md']) {
    await assert.rejects(
      () => commitTreeToBase(root, {
        commonDir: project.commonDir,
        baseBranch: 'main',
        files: new Map([['manifest.json', '{}\n']]),
        removePaths: [badRemove],
        expected: res.commit,
        message: 'bad removePath',
      }),
      TypeError,
    )
  }

  // (c) Invalid baseBranch throws TypeError upfront even if working tree is dirty or missing
  fs.writeFileSync(path.join(root, 'README.md'), 'dirty\n')
  await assert.rejects(
    () => commitTreeToBase(root, {
      commonDir: project.commonDir,
      baseBranch: 'HEAD',
      files: new Map([['manifest.json', '{}\n']]),
      expected: res.commit,
      message: 'invalid branch',
    }),
    TypeError,
  )
})
