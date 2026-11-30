/**
 * Host test: commitFileToBase runs every git command with the plugin's git
 * environment (LC_ALL=C, no optional locks, no prompts) and survives a git that
 * exits without reading its stdin. A wrapper `git` on PATH records the env.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { commitFileToBase } from '../../src/core/git-commit.mjs'

const OPTS = { timeoutMs: 20_000 }

function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-commit-env-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const realGit = execFileSync('sh', ['-c', 'command -v git']).toString().trim()
  const repo = path.join(dir, 'repo')
  fs.mkdirSync(repo)
  const run = (...args) => execFileSync(realGit, args, { cwd: repo, stdio: 'pipe' }).toString().trim()
  run('init', '-qb', 'main'); run('config', 'user.email', 'a@b'); run('config', 'user.name', 't'); run('config', 'commit.gpgsign', 'false')
  fs.writeFileSync(path.join(repo, 'ROADMAP.md'), '# Roadmap: x\n')
  run('add', '.'); run('commit', '-qm', 'init')
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  const log = path.join(dir, 'env.log')
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    `printf '%s %s %s %s\\n' "$1" "$LC_ALL" "$GIT_OPTIONAL_LOCKS" "$GIT_TERMINAL_PROMPT" >> '${log}'`,
    'if [ "$1" = hash-object ] && [ -n "$FAKE_GIT_EXIT_EARLY" ]; then exit 1; fi',
    `exec '${realGit}' "$@"`,
  ].join('\n'), { mode: 0o755 })
  const saved = { PATH: process.env.PATH, LC_ALL: process.env.LC_ALL, GIT_OPTIONAL_LOCKS: process.env.GIT_OPTIONAL_LOCKS, GIT_TERMINAL_PROMPT: process.env.GIT_TERMINAL_PROMPT }
  Object.assign(process.env, { PATH: `${bin}${path.delimiter}${process.env.PATH}`, LC_ALL: 'fr_FR.UTF-8', GIT_OPTIONAL_LOCKS: '1', GIT_TERMINAL_PROMPT: '1' })
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
    delete process.env.FAKE_GIT_EXIT_EARLY
  })
  const input = text => ({ commonDir: path.join(repo, '.git'), baseBranch: 'main', filePath: 'ROADMAP.md', text, expected: run('rev-parse', 'HEAD'), message: 'roadmap: test' })
  return { repo, run, log, input }
}

test('every git command of commitFileToBase runs with LC_ALL=C, GIT_OPTIONAL_LOCKS=0, GIT_TERMINAL_PROMPT=0', async (t) => {
  const f = setup(t)
  const result = await commitFileToBase(f.repo, f.input('# Roadmap: x\n\n## M1: New\n'), OPTS)
  assert.equal(result.ok, true)
  const lines = fs.readFileSync(f.log, 'utf8').trim().split('\n')
  for (const sub of ['hash-object', 'read-tree', 'update-index', 'write-tree', 'commit-tree', 'update-ref']) {
    assert.ok(lines.some(l => l.startsWith(`${sub} `)), `${sub} ran through the wrapper`)
  }
  for (const line of lines) assert.match(line, / C 0 0$/, line)
})

test('a git that exits without reading stdin is a refusal, not a crash', async (t) => {
  const f = setup(t)
  process.env.FAKE_GIT_EXIT_EARLY = '1'
  const before = f.run('rev-parse', 'main')
  const result = await commitFileToBase(f.repo, f.input(`# Roadmap: x\n${'x'.repeat(8 * 1024 * 1024)}\n`), OPTS)
  assert.deepEqual([result.ok, result.code], [false, 'busy'])
  assert.equal(f.run('rev-parse', 'main'), before)
})
