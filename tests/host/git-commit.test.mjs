import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { commitFileToBase } from '../../src/core/git-commit.mjs'

const OPTS = { timeoutMs: 20_000 }
function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-commit-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const run = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString().trim()
  run('init', '-qb', 'main'); run('config', 'user.email', 'a@b'); run('config', 'user.name', 't'); run('config', 'commit.gpgsign', 'false')
  fs.writeFileSync(path.join(dir, 'ROADMAP.md'), '# Roadmap: x\n')
  fs.writeFileSync(path.join(dir, 'other.txt'), 'keep\n')
  run('add', '.'); run('commit', '-qm', 'init')
  return { dir, run, commonDir: path.join(dir, '.git'), head: run('rev-parse', 'HEAD') }
}
const input = (f, extra = {}) => ({ commonDir: f.commonDir, baseBranch: 'main', filePath: 'ROADMAP.md', text: '# Roadmap: x\n\n## M1: New\n', expected: f.head, message: 'roadmap: add M1 — New', ...extra })

test('commits exactly the file on the pinned base and updates the checkout', async (t) => {
  const f = fixture(t)
  const result = await commitFileToBase(f.dir, input(f), OPTS)
  assert.equal(result.ok, true)
  assert.equal(f.run('rev-parse', 'main'), result.commit)
  assert.equal(f.run('rev-parse', `${result.commit}^`), f.head)
  assert.equal(f.run('log', '-1', '--format=%s'), 'roadmap: add M1 — New')
  assert.equal(f.run('diff', '--name-only', f.head, result.commit), 'ROADMAP.md')
  assert.equal(fs.readFileSync(path.join(f.dir, 'ROADMAP.md'), 'utf8'), '# Roadmap: x\n\n## M1: New\n')
  assert.equal(f.run('status', '--porcelain'), '')
})

test('a moved base refuses with moved and changes nothing', async (t) => {
  const f = fixture(t)
  fs.writeFileSync(path.join(f.dir, 'other.txt'), 'moved\n'); f.run('commit', '-qam', 'move')
  const tip = f.run('rev-parse', 'main')
  const result = await commitFileToBase(f.dir, input(f), OPTS)
  assert.deepEqual([result.ok, result.code], [false, 'moved'])
  assert.equal(f.run('rev-parse', 'main'), tip)
})

test('a dirty tracked file or a running merge refuses with busy', async (t) => {
  const f = fixture(t)
  fs.writeFileSync(path.join(f.dir, 'other.txt'), 'dirty\n')
  const dirty = await commitFileToBase(f.dir, input(f), OPTS)
  assert.deepEqual([dirty.ok, dirty.code], [false, 'busy'])
  f.run('checkout', '--', 'other.txt')
  fs.writeFileSync(path.join(f.commonDir, 'MERGE_HEAD'), `${f.head}\n`)
  const merging = await commitFileToBase(f.dir, input(f), OPTS)
  assert.deepEqual([merging.ok, merging.code], [false, 'busy'])
  assert.equal(f.run('rev-parse', 'main'), f.head)
})

test('a checkout on another branch refuses with busy', async (t) => {
  const f = fixture(t)
  f.run('checkout', '-qb', 'side')
  const result = await commitFileToBase(f.dir, input(f), OPTS)
  assert.deepEqual([result.ok, result.code], [false, 'busy'])
})
