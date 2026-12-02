/**
 * Host test: M13.1 blank-repo bootstrap over real git (docs/features/onboarding.md).
 * A repository without ROADMAP.md on main opens on a blank stored board; the
 * Master gets the onboarding walkthrough and bootstraps M1 from version 0.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { resolveConfig } from '../../src/core/config.mjs'
import { resolveProject } from '../../src/core/git.mjs'
import { memoryRoadmapTable, memoryTable, newProjectRecord } from '../../src/core/store.mjs'
import { ONBOARDING } from '../../src/features/master/prompt.mjs'
import { createRoadmapService } from '../../src/service.mjs'

const ROADMAP = '# Roadmap: existing\n\n## M1: Foundation\n### M1.1: CI setup\n- Done when: pipeline green\n- Depends: —\n'
const M1 = {
  kind: 'milestone-add', title: 'Get started', goal: 'First useful outcome.',
  tasks: [{ title: 'Scaffold', doneWhen: 'the app runs', depends: [] }, { title: 'CI', doneWhen: 'CI is green', depends: ['+1'] }],
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}

let root
let counter = 0
before(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'roadmap-onboarding-')) })
after(async () => { if (root !== undefined) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }) })

/** A repository on main: 'init' has no commit; 'commits' has a README commit; 'roadmap' commits ROADMAP.md. */
async function newRepo(kind, branch = 'main') {
  counter += 1
  const repo = path.join(root, `repo${counter}`)
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', branch)
  git(repo, 'config', 'user.name', 'Roadmap Test')
  git(repo, 'config', 'user.email', 'roadmap@test.local')
  git(repo, 'config', 'commit.gpgsign', 'false')
  if (kind === 'init') return repo
  const file = kind === 'roadmap' ? 'ROADMAP.md' : 'README.md'
  await fs.writeFile(path.join(repo, file), kind === 'roadmap' ? ROADMAP : '# hello\n')
  git(repo, 'add', '--', file)
  git(repo, 'commit', '-q', '-m', 'first')
  return repo
}

function build(table = memoryTable()) {
  const delivered = []
  const sessions = {
    available: () => true,
    create: async () => 'm1',
    deliver: async (id, text) => { delivered.push({ id, text }); return { ok: true } },
    isArchived: () => false,
    exists: async () => true,
    selectModel: async () => {},
    cancel: async () => {},
  }
  const service = createRoadmapService({
    table, roadmaps: memoryRoadmapTable(), config: resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 1000 }),
    masterSessions: memoryTable(), masterProposals: memoryTable(), masterPorts: { sessions },
  })
  return { service, delivered, table }
}

for (const kind of ['init', 'commits']) {
  test(`a repository without ROADMAP.md (${kind === 'init' ? 'git init, 0 commits' : 'commits, no ROADMAP.md'}) opens on a clean blank db board`, async () => {
    const repo = await newRepo(kind)
    const { service, table } = build()
    try {
      const projectId = await service.projectForCwd(repo)
      assert.equal(table.get(projectId).roadmapSource, 'db')
      const view = await service.refresh(projectId, { force: true })
      assert.deepEqual(view.errors, [])
      assert.deepEqual(view.milestones, [])
      assert.equal(view.project.roadmapSource, 'db')
      assert.equal(view.project.roadmapVersion, 0)
      const status = await service.status({ sessionId: 's', cwd: repo })
      assert.deepEqual(status.view.errors, [])
      assert.deepEqual(status.claimable, [])
      assert.equal(await service.readRoadmapDoc(projectId), null)
    } finally {
      service.close()
    }
  })
}

test('with base branch main missing, the checked-out branch decides: ROADMAP.md on master keeps git, none is db', async () => {
  for (const [kind, source, errors] of [['roadmap', 'git', ['roadmap-missing']], ['commits', 'db', []], ['init', 'db', []]]) {
    const repo = await newRepo(kind, 'master')
    const { service, table } = build()
    try {
      const projectId = await service.projectForCwd(repo)
      assert.equal(table.get(projectId).roadmapSource ?? 'git', source, kind)
      const view = await service.refresh(projectId, { force: true })
      assert.deepEqual(view.errors.map(error => error.code), errors, kind)
    } finally {
      service.close()
    }
  }
})

test('a git project with ledger history that loses ROADMAP.md keeps git and roadmap-missing', async () => {
  const repo = await newRepo('roadmap')
  const { service, table } = build()
  try {
    const projectId = await service.projectForCwd(repo)
    await service.claim({ sessionId: 'agent', cwd: repo, taskId: 'M1.1' })
    git(repo, 'rm', '-q', '--', 'ROADMAP.md')
    git(repo, 'commit', '-q', '-m', 'drop roadmap')
    assert.equal(await service.projectForCwd(repo), projectId)
    assert.equal(table.get(projectId).roadmapSource, undefined)
    assert.ok(table.get(projectId).events.length > 0)
    const view = await service.refresh(projectId, { force: true })
    assert.equal(view.project.roadmapSource, 'git')
    assert.equal(view.errors[0].code, 'roadmap-missing')
    assert.deepEqual(view.milestones, [])
    assert.deepEqual(view.removedTasks.map(task => [task.id, task.status]), [['M1.1', 'in_progress']])
  } finally {
    service.close()
  }
})

test('a repository with ROADMAP.md on main stays on git', async () => {
  const repo = await newRepo('roadmap')
  const { service, table } = build()
  try {
    const projectId = await service.projectForCwd(repo)
    assert.equal(table.get(projectId).roadmapSource, undefined)
    const view = await service.refresh(projectId, { force: true })
    assert.equal(view.project.roadmapSource, 'git')
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.milestones.map(m => m.id), ['M1'])
  } finally {
    service.close()
  }
})

for (const kind of ['init', 'commits']) {
  test(`Master onboards and bootstraps M1 from version 0 on a blank db board (${kind})`, async () => {
    const repo = await newRepo(kind)
    const head = kind === 'init' ? null : git(repo, 'rev-parse', 'main')
    const { service, delivered } = build()
    try {
      const projectId = await service.projectForCwd(repo)
      await service.masterOpen(projectId)
      assert.ok(delivered[0].text.includes(ONBOARDING), 'the kickoff carries the onboarding walkthrough')
      const p = await service.masterProposeRoadmap({ sessionId: 'm1', cwd: repo }, M1)
      const payload = JSON.parse(p.payload)
      assert.equal(payload.source, 'db')
      assert.equal(payload.baseVersion, 0)
      assert.equal(payload.milestoneId, 'M1')
      assert.equal(await service.readRoadmapDoc(projectId), null)
      const applied = await service.masterConfirm(projectId, p.id)
      assert.equal(applied.status, 'applied')
      assert.equal(applied.resultVersion, 1)
      assert.equal((await service.readRoadmapDoc(projectId)).version, 1)
      const view = await service.readView(projectId)
      assert.deepEqual(view.errors, [])
      assert.equal(view.project.roadmapVersion, 1)
      assert.deepEqual(view.milestones.map(m => [m.id, m.tasks.map(t => [t.id, t.status])]), [['M1', [['M1.1', 'todo'], ['M1.2', 'todo']]]])
      assert.match(delivered.at(-1).text, /Confirmed: Add milestone "Get started" with 2 task\(s\) — applied \(roadmap v1\)\./)
      // Git is never touched in db mode.
      if (head === null) assert.throws(() => git(repo, 'rev-parse', '--verify', '-q', 'main'))
      else assert.equal(git(repo, 'rev-parse', 'main'), head)
    } finally {
      service.close()
    }
  })
}

test('Master kickoff on a board with milestones has no onboarding', async () => {
  const repo = await newRepo('roadmap')
  const { service, delivered } = build()
  try {
    await service.masterOpen(await service.projectForCwd(repo))
    assert.equal(delivered[0].text.includes(ONBOARDING), false)
  } finally {
    service.close()
  }
})

test('a git project recorded before M13.1 without ROADMAP.md keeps roadmap-missing, and Master M1 creates ROADMAP.md on main', async () => {
  const repo = await newRepo('commits')
  const table = memoryTable()
  const project = await resolveProject(repo)
  await table.put(project.projectId, newProjectRecord({ ...project, baseBranch: 'main', roadmapPath: 'ROADMAP.md' }, 1))
  const { service, delivered } = build(table)
  try {
    const projectId = await service.projectForCwd(repo)
    const view = await service.refresh(projectId, { force: true })
    assert.equal(view.project.roadmapSource, 'git')
    assert.deepEqual(view.errors.map(error => error.code), ['roadmap-missing'])
    await service.masterOpen(projectId)
    assert.ok(delivered[0].text.includes(ONBOARDING))
    const head = git(repo, 'rev-parse', 'main')
    const p = await service.masterProposeRoadmap({ sessionId: 'm1', cwd: repo }, M1)
    assert.equal(p.baseCommit, head)
    assert.match(p.diff, /\+## M1: Get started/)
    const applied = await service.masterConfirm(projectId, p.id)
    assert.equal(applied.status, 'applied')
    assert.equal(git(repo, 'rev-parse', 'main^'), head)
    assert.match(git(repo, 'log', '-1', '--format=%s', 'main'), /^roadmap: add M1 — Get started$/)
    assert.match(git(repo, 'show', 'main:ROADMAP.md'), /^# Roadmap\n\n## M1: Get started/)
    const after = await service.readView(projectId)
    assert.deepEqual(after.errors, [])
    assert.equal(after.title, 'Roadmap')
    assert.deepEqual(after.milestones.map(m => m.id), ['M1'])
  } finally {
    service.close()
  }
})
