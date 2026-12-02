/**
 * Host test: Master roadmap proposals on a stored (db) roadmap (M12.3;
 * docs/features/roadmap-store.md §7.2, §1.4). Confirm writes the document at
 * the drafted version — never git — and records `resultVersion`/`resultHash`.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, promises as fs, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { resolveConfig } from '../../src/core/config.mjs'
import { renderRoadmapMarkdown } from '../../src/core/roadmap-markdown.mjs'
import { agentTables, memoryRoadmapTable, memoryTable } from '../../src/core/store.mjs'
import { createAgentService } from '../../src/features/agents/service.mjs'
import { applyMasterProposal, docHash } from '../../src/features/master/db-roadmap.mjs'
import { createRoadmapService } from '../../src/service.mjs'

const ROADMAP = `# Roadmap: Master db fixture

## M1: Foundation
### M1.1: CI setup
- Done when: pipeline green on PR
- Depends: —

## M2: Product
### M2.1: Feature
- Done when: it works
- Depends: M1.1
`
const REVIEWER = '---\nname: reviewer\ndescription: Reviews diffs.\n---\n\nFind bugs.\n'

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}

let root
let counter = 0
before(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'roadmap-master-db-')) })
after(async () => { if (root !== undefined) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }) })

async function newRepo() {
  counter += 1
  const repo = path.join(root, `repo${counter}`)
  mkdirSync(path.join(repo, '.agent', 'agents'), { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'Roadmap Test')
  git(repo, 'config', 'user.email', 'roadmap@test.local')
  git(repo, 'config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(repo, 'ROADMAP.md'), ROADMAP)
  await fs.writeFile(path.join(repo, 'other.txt'), 'keep\n')
  await fs.writeFile(path.join(repo, '.agent', 'agents', 'reviewer.md'), REVIEWER)
  git(repo, 'add', '--', 'ROADMAP.md', 'other.txt', '.agent')
  git(repo, 'commit', '-q', '-m', 'roadmap')
  return repo
}

const models = {
  available: () => true,
  catalog: async () => ({ choices: [{ provider: 'p', model: 'big', efforts: [{ id: 'high' }] }] }),
  defaultSelection: () => ({ provider: 'p', model: 'big' }),
  check: async () => null,
}

/** A roadmap service (with agents) over `tables`; calling it again is a Host restart. */
function build(tables, delivered) {
  const sessions = {
    available: () => true,
    create: async () => 'm1',
    deliver: async (id, text) => { delivered.push({ id, text }); return { ok: true } },
    isArchived: () => false,
    exists: async () => true,
    selectModel: async () => {},
    cancel: async () => {},
  }
  const masterPorts = { sessions, modelsPort: models }
  const service = createRoadmapService({
    table: tables.table, roadmaps: tables.roadmaps, config: resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 1000 }),
    masterSessions: tables.masterSessions, masterProposals: tables.masterProposals, masterPorts,
  })
  masterPorts.agents = createAgentService({ rootOf: id => service.projectRoot(id), mappings: agentTables({ mappings: tables.mappings, delegations: memoryTable() }), models })
  return service
}

async function setup() {
  const repo = await newRepo()
  const tables = { table: memoryTable(), roadmaps: memoryRoadmapTable(), masterSessions: memoryTable(), masterProposals: memoryTable(), mappings: memoryTable() }
  const delivered = []
  const service = build(tables, delivered)
  const projectId = await service.projectForCwd(repo)
  await service.masterOpen(projectId)
  await service.roadmapSetSource(projectId, { source: 'db', baseConfigVersion: 1 })
  const caller = { sessionId: 'm1', cwd: repo }
  const doc = () => service.readRoadmapDoc(projectId)
  return { repo, tables, delivered, service, projectId, caller, doc }
}

test('db propose: +N resolved before storage, version and hash pinned, nothing written before Confirm', async () => {
  const f = await setup()
  const before = await f.doc()
  const head = git(f.repo, 'rev-parse', 'main')
  const p = await f.service.masterProposeRoadmap(f.caller, {
    kind: 'milestone-add', title: 'New', goal: 'g',
    tasks: [{ title: 'a', doneWhen: 'b', depends: [] }, { title: 'c', doneWhen: 'd', depends: ['+1', 'M2.1'] }],
  })
  const payload = JSON.parse(p.payload)
  assert.equal(payload.source, 'db')
  assert.equal(payload.baseVersion, before.version)
  assert.equal(payload.milestoneId, 'M3')
  assert.deepEqual(payload.tasks.map(task => task.depends), [[], ['M3.1', 'M2.1']])
  assert.equal(JSON.stringify(payload).includes('+1'), false)
  assert.equal(p.baseCommit, null)
  assert.equal(p.fileHash, docHash(before))
  assert.equal(p.afterHash, docHash(applyMasterProposal(before, 'milestone-add', payload)))
  assert.match(p.diff, /^--- a\/ROADMAP\.md \(db\)/)
  assert.match(p.diff, /\+## M3: New/)
  assert.equal((await f.doc()).version, before.version)
  assert.equal(git(f.repo, 'rev-parse', 'main'), head)
})

test('db Confirm writes version + 1 with resultVersion/resultHash, ignores a dirty tree, never commits, and survives a restart', async () => {
  const f = await setup()
  const head = git(f.repo, 'rev-parse', 'main')
  const before = await f.doc()
  const p = await f.service.masterProposeRoadmap(f.caller, { kind: 'milestone-drop', milestoneId: 'M1', reason: 'Out of scope' })
  writeFileSync(path.join(f.repo, 'other.txt'), 'dirty\n')
  const applied = await f.service.masterConfirm(f.projectId, p.id)
  assert.equal(applied.status, 'applied')
  assert.equal(applied.commit, null)
  assert.equal(applied.resultVersion, before.version + 1)
  const after = await f.doc()
  assert.equal(after.version, before.version + 1)
  assert.equal(applied.resultHash, docHash(after))
  assert.equal(after.milestones[0].dropped.reason, 'Out of scope')
  assert.equal(git(f.repo, 'rev-parse', 'main'), head)
  assert.equal((await f.service.readView(f.projectId)).project.roadmapVersion, after.version)
  assert.match(f.delivered.at(-1).text, new RegExp(`Confirmed: Drop M1: Out of scope — applied \\(roadmap v${after.version}\\)\\.`))
  await assert.rejects(f.service.masterConfirm(f.projectId, p.id), { code: 'proposal-closed' })

  // Restart: a new service over the same tables reads the stored proposal and document.
  const again = build(f.tables, [])
  const info = await again.masterInfo(f.projectId)
  const stored = info.proposals.find(x => x.id === p.id)
  assert.equal(stored.status, 'applied')
  assert.equal(stored.resultVersion, after.version)
  assert.equal((await again.readView(f.projectId)).milestones[0].dropped.reason, 'Out of scope')
})

test('db Confirm is stale when the document moved, and when the source changed', async () => {
  const f = await setup()
  const p = await f.service.masterProposeRoadmap(f.caller, { kind: 'milestone-drop', milestoneId: 'M2', reason: 'Later' })
  const current = await f.doc()
  await f.service.roadmapAddTask(f.projectId, 'M1', { baseVersion: current.version, title: 'Extra' })
  const moved = await f.doc()
  await assert.rejects(f.service.masterConfirm(f.projectId, p.id), { code: 'proposal-stale' })
  assert.equal((await f.doc()).version, moved.version)
  assert.match(f.delivered.at(-1).text, /is stale: The roadmap changed/)

  const q = await f.service.masterProposeRoadmap(f.caller, { kind: 'milestone-drop', milestoneId: 'M2', reason: 'Later' })
  const record = await f.service.readView(f.projectId)
  await f.service.roadmapSetSource(f.projectId, { source: 'git', baseConfigVersion: record.project.configVersion })
  await assert.rejects(f.service.masterConfirm(f.projectId, q.id), { code: 'proposal-stale' })
  assert.match(f.delivered.at(-1).text, /roadmap source changed/)
})

test('a git proposal is stale after a switch to the database', async () => {
  const repo = await newRepo()
  const tables = { table: memoryTable(), roadmaps: memoryRoadmapTable(), masterSessions: memoryTable(), masterProposals: memoryTable(), mappings: memoryTable() }
  const delivered = []
  const service = build(tables, delivered)
  const projectId = await service.projectForCwd(repo)
  await service.masterOpen(projectId)
  const p = await service.masterProposeRoadmap({ sessionId: 'm1', cwd: repo }, { kind: 'milestone-drop', milestoneId: 'M2', reason: 'Later' })
  assert.notEqual(p.baseCommit, null)
  await service.roadmapSetSource(projectId, { source: 'db', baseConfigVersion: 1 })
  await assert.rejects(service.masterConfirm(projectId, p.id), { code: 'proposal-stale' })
  assert.equal((await service.readRoadmapDoc(projectId)).milestones[1].dropped, null)
})

test('compensation: a document already at baseVersion + 1 with the after-hash closes applied without a second write', async () => {
  const f = await setup()
  const p = await f.service.masterProposeRoadmap(f.caller, { kind: 'milestone-drop', milestoneId: 'M2', reason: 'Later' })
  const before = await f.doc()
  // Simulate a crash after the document write and before the proposal close.
  const written = { ...applyMasterProposal(before, 'milestone-drop', JSON.parse(p.payload)), version: before.version + 1, updatedAt: before.updatedAt + 1 }
  await f.service.serialize(f.projectId, () => f.service.writeRoadmapDoc(f.projectId, written))
  const applied = await f.service.masterConfirm(f.projectId, p.id)
  assert.equal(applied.status, 'applied')
  assert.equal(applied.resultVersion, before.version + 1)
  assert.equal((await f.doc()).version, before.version + 1)
  assert.equal(applied.resultHash, docHash(written))
})

test('invalid db drafts never create a card; drop then restore round-trips', async () => {
  const f = await setup()
  const count = async () => (await f.service.masterInfo(f.projectId)).proposals.length
  const before = await count()
  await assert.rejects(f.service.masterProposeRoadmap(f.caller, { kind: 'milestone-add', title: 'X', tasks: [] }), { code: 'proposal-invalid' })
  await assert.rejects(f.service.masterProposeRoadmap(f.caller, { kind: 'milestone-add', title: 'X', tasks: [{ title: 'a', doneWhen: 'b', depends: ['M9.9'] }] }), { code: 'proposal-invalid' })
  await assert.rejects(f.service.masterProposeRoadmap(f.caller, { kind: 'milestone-drop', milestoneId: 'M9', reason: 'x' }), { code: 'proposal-invalid' })
  await assert.rejects(f.service.masterProposeRoadmap(f.caller, { kind: 'milestone-restore', milestoneId: 'M1' }), { code: 'proposal-invalid' })
  await assert.rejects(f.service.masterProposeRoadmap(f.caller, { kind: 'nonsense' }), { code: 'proposal-invalid' })
  assert.equal(await count(), before)
  const drop = await f.service.masterProposeRoadmap(f.caller, { kind: 'milestone-drop', milestoneId: 'M1', reason: 'r' })
  await f.service.masterConfirm(f.projectId, drop.id)
  const restore = await f.service.masterProposeRoadmap(f.caller, { kind: 'milestone-restore', milestoneId: 'M1' })
  assert.match(restore.diff, /-<!-- roadmap-dropped/)
  await f.service.masterConfirm(f.projectId, restore.id)
  assert.equal((await f.doc()).milestones[0].dropped, null)
  assert.equal(renderRoadmapMarkdown(await f.doc()).includes('roadmap-dropped'), false)
})

test('agent-upsert and model-map proposals Confirm without hanging in db mode and in git mode', async () => {
  for (const mode of ['db', 'git']) {
    const repo = await newRepo()
    const tables = { table: memoryTable(), roadmaps: memoryRoadmapTable(), masterSessions: memoryTable(), masterProposals: memoryTable(), mappings: memoryTable() }
    const service = build(tables, [])
    const projectId = await service.projectForCwd(repo)
    await service.masterOpen(projectId)
    if (mode === 'db') await service.roadmapSetSource(projectId, { source: 'db', baseConfigVersion: 1 })
    const caller = { sessionId: 'm1', cwd: repo }
    const upsert = await service.masterProposeAgent(caller, { kind: 'agent-upsert', name: 'reviewer', description: 'Reviews diffs and tests.', body: 'Find bugs.' })
    const map = await service.masterProposeAgent(caller, { kind: 'model-map', agent: 'reviewer', selection: { kind: 'route', provider: 'p', model: 'big' } })
    const deadline = (promise) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${mode}: Confirm hung`)), 5000))])
    assert.equal((await deadline(service.masterConfirm(projectId, upsert.id))).status, 'applied', mode)
    assert.equal((await deadline(service.masterConfirm(projectId, map.id))).status, 'applied', mode)
  }
})
