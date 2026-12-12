/**
 * M18.1: which spec and plan files a pilot's plan gate can open in DSH Preview.
 *
 * The resolver only names files the pilot itself committed on its branch, so an
 * inherited document from the base branch, an uncommitted draft, or a deleted
 * document never becomes the preview target.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { pilotDocuments } from '../../src/features/pilot/documents.mjs'

const SPECDIR = 'docs/superpowers/specs'
const PLANDIR = 'docs/superpowers/plans'

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.test',
      GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.test',
    },
  })
}

function commit(cwd, at, message) {
  git(cwd, 'add', '-A')
  execFileSync('git', ['commit', '-qm', message], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.test',
      GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.test',
      GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at,
    },
  })
}

async function repo(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pilot-documents-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  git(dir, 'init', '-qb', 'main')
  await mkdir(join(dir, SPECDIR), { recursive: true })
  await mkdir(join(dir, PLANDIR), { recursive: true })
  await writeFile(join(dir, SPECDIR, '2026-01-01-base-design.md'), '# Base spec\n')
  await writeFile(join(dir, PLANDIR, '2026-01-01-base.md'), '# Base plan\n')
  commit(dir, '2026-01-01T10:00:00Z', 'base')
  return dir
}

test('the latest files the pilot committed are returned worktree-relative', async t => {
  const dir = await repo(t)
  git(dir, 'checkout', '-qb', 'pilot/m1')

  await writeFile(join(dir, SPECDIR, '2026-02-01-first-design.md'), '# First spec\n')
  await writeFile(join(dir, PLANDIR, '2026-02-01-first.md'), '# First plan\n')
  commit(dir, '2026-02-01T10:00:00Z', 'first documents')

  await writeFile(join(dir, SPECDIR, '2026-02-02-second-design.md'), '# Second spec\n')
  commit(dir, '2026-02-02T10:00:00Z', 'second spec')

  // A newer draft exists on disk but is not committed: it must not win.
  await writeFile(join(dir, SPECDIR, '2026-03-03-uncommitted-design.md'), '# Uncommitted\n')

  assert.deepEqual(await pilotDocuments({ worktree: dir, baseBranch: 'main' }), {
    spec: 'docs/superpowers/specs/2026-02-02-second-design.md',
    plan: 'docs/superpowers/plans/2026-02-01-first.md',
  })
})

test('a modification makes an older filename the latest document', async t => {
  const dir = await repo(t)
  git(dir, 'checkout', '-qb', 'pilot/m1')
  await writeFile(join(dir, SPECDIR, '2026-02-01-design.md'), '# One\n')
  commit(dir, '2026-02-01T10:00:00Z', 'spec one')
  await writeFile(join(dir, SPECDIR, '2026-02-02-design.md'), '# Two\n')
  commit(dir, '2026-02-02T10:00:00Z', 'spec two')
  await writeFile(join(dir, SPECDIR, '2026-02-01-design.md'), '# One, revised\n')
  commit(dir, '2026-02-03T10:00:00Z', 'revise spec one')

  const documents = await pilotDocuments({ worktree: dir, baseBranch: 'main' })
  assert.equal(documents.spec, 'docs/superpowers/specs/2026-02-01-design.md')
})

test('nothing committed on the pilot branch leaves both paths empty', async t => {
  const dir = await repo(t)
  git(dir, 'checkout', '-qb', 'pilot/empty')
  await writeFile(join(dir, SPECDIR, '2026-02-01-uncommitted-design.md'), '# Draft\n')
  await writeFile(join(dir, PLANDIR, '2026-02-01-uncommitted.md'), '# Draft\n')

  assert.deepEqual(await pilotDocuments({ worktree: dir, baseBranch: 'main' }), { spec: null, plan: null })
})

test('a deleted document is not offered and a missing worktree is safe', async t => {
  const dir = await repo(t)
  git(dir, 'checkout', '-qb', 'pilot/m1')
  await writeFile(join(dir, SPECDIR, '2026-02-01-design.md'), '# Spec\n')
  commit(dir, '2026-02-01T10:00:00Z', 'spec')
  await rm(join(dir, SPECDIR, '2026-02-01-design.md'))
  commit(dir, '2026-02-02T10:00:00Z', 'drop spec')

  assert.deepEqual(await pilotDocuments({ worktree: dir, baseBranch: 'main' }), { spec: null, plan: null })
  assert.deepEqual(await pilotDocuments({ worktree: join(dir, 'missing'), baseBranch: 'main' }), { spec: null, plan: null })
  assert.deepEqual(await pilotDocuments({}), { spec: null, plan: null })
})
