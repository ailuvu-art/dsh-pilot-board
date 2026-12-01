/**
 * Host test: Master roadmap proposals (M10.3) over the real service, real git
 * and memory tables. A proposal changes nothing until the human confirms it;
 * Confirm commits exactly the shown diff, pinned to the drafted base commit.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, promises as fs, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { BASE_PATH, createApiHandler } from '../../src/api.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import { memoryTable } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { createTools } from '../../src/tools.mjs'
import { editRoadmap } from '../../src/features/master/propose.mjs'

const ROADMAP = `# Roadmap: Master roadmap fixture

## M1: Foundation
### M1.1: CI setup
- Done when: pipeline green on PR
- Depends: —

## M2: Product
### M2.1: Feature
- Done when: it works
- Depends: M1.1
`

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}
const gitRaw = (cwd, ...args) => execFileSync('git', args, { cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).toString('utf8')

let root
let counter = 0
async function newRepo(text = ROADMAP) {
  counter += 1
  const repo = path.join(root, `repo${counter}`)
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'Roadmap Test')
  git(repo, 'config', 'user.email', 'roadmap@test.local')
  git(repo, 'config', 'commit.gpgsign', 'false')
  git(repo, 'config', 'core.autocrlf', 'false')
  await fs.writeFile(path.join(repo, 'ROADMAP.md'), text)
  await fs.writeFile(path.join(repo, 'other.txt'), 'keep\n')
  git(repo, 'add', '--', 'ROADMAP.md', 'other.txt')
  git(repo, 'commit', '-q', '-m', 'roadmap')
  return repo
}
function commitOther(repo) {
  writeFileSync(path.join(repo, 'other.txt'), `moved ${Date.now()}\n`)
  git(repo, 'commit', '-q', '-am', 'other')
}

function fakeSessions(delivered, id = 'm1') {
  return {
    available: () => true,
    create: async () => id,
    deliver: async (sessionId, text) => { delivered.push({ id: sessionId, text }); return { ok: true } },
    isArchived: () => false,
    exists: async () => true,
    selectModel: async () => {},
    cancel: async () => {},
  }
}

function build(tables, delivered) {
  const config = resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 1000 })
  return createRoadmapService({
    table: tables.table, config,
    masterSessions: tables.masterSessions, masterProposals: tables.masterProposals, masterPorts: { sessions: fakeSessions(delivered) },
  })
}

before(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'roadmap-master-roadmap-')) })
after(async () => { if (root !== undefined) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }) })

// ── the main scenario: one repo, one service, tests run in order ───────────

let repo, service, projectId, base, tables
const delivered = []
const master = () => ({ sessionId: 'm1', cwd: repo })
const statusOf = async id => (await service.masterInfo(projectId)).proposals.find(x => x.id === id).status

test('setup: a project with a Master session and a claimed task', async () => {
  repo = await newRepo()
  tables = { table: memoryTable(), masterSessions: memoryTable(), masterProposals: memoryTable() }
  service = build(tables, delivered)
  projectId = await service.projectForCwd(repo)
  await service.masterOpen(projectId)
  await service.claim({ sessionId: 'w1', cwd: repo, taskId: 'M1.1' })
  base = git(repo, 'rev-parse', 'main')
})

let p
test('drop: proposal shows the diff and warnings; nothing changes before Confirm', async () => {
  p = await service.masterProposeRoadmap(master(), { kind: 'milestone-drop', milestoneId: 'M1', reason: 'Out of scope' })
  assert.equal(p.status, 'pending')
  assert.equal(p.baseCommit, base)
  assert.match(p.diff, /\+<!-- roadmap-dropped: \d{4}-\d{2}-\d{2} \| Out of scope -->/)
  assert.match(p.warnings.join('\n'), /M1\.1 .*in_progress.*w1/)
  assert.match(p.warnings.join('\n'), /M2\.1 depends on a task of M1/)
  assert.equal(git(repo, 'rev-parse', 'main'), base)
  assert.equal(await statusOf(p.id), 'pending')
})

test('Confirm commits exactly the diff, refreshes the view, and tells the Master session', async () => {
  const applied = await service.masterConfirm(projectId, p.id)
  assert.equal(applied.status, 'applied')
  assert.equal(git(repo, 'rev-parse', 'main'), applied.commit)
  assert.equal(git(repo, 'rev-parse', `${applied.commit}^`), base)
  assert.equal(git(repo, 'diff', '--name-only', base, applied.commit), 'ROADMAP.md')
  assert.equal(git(repo, 'log', '-1', '--format=%s', 'main'), 'roadmap: drop M1 — Out of scope')
  assert.equal(git(repo, 'status', '--porcelain'), '')
  assert.equal((await service.readView(projectId)).milestones[0].dropped.reason, 'Out of scope')
  assert.equal(delivered.at(-1).id, 'm1')
  assert.match(delivered.at(-1).text, new RegExp(`Confirmed: Drop M1: Out of scope — applied as ${applied.commit.slice(0, 7)}`))
  await assert.rejects(service.masterConfirm(projectId, p.id), { code: 'proposal-closed' })
  base = applied.commit
})

test('a moved base marks the proposal stale, tells the Master and writes nothing', async () => {
  const p2 = await service.masterProposeRoadmap(master(), { kind: 'milestone-restore', milestoneId: 'M1' })
  commitOther(repo)
  const tip = git(repo, 'rev-parse', 'main')
  await assert.rejects(service.masterConfirm(projectId, p2.id), { code: 'proposal-stale' })
  assert.equal(await statusOf(p2.id), 'stale')
  assert.equal(git(repo, 'rev-parse', 'main'), tip)
  assert.match(delivered.at(-1).text, /is stale: .*Redraft/)
  base = tip
})

test('a dirty main tree refuses with base-busy and the proposal stays pending', async () => {
  const p3 = await service.masterProposeRoadmap(master(), { kind: 'milestone-restore', milestoneId: 'M1' })
  writeFileSync(path.join(repo, 'other.txt'), 'dirty\n')
  await assert.rejects(service.masterConfirm(projectId, p3.id), { code: 'base-busy' })
  assert.equal(await statusOf(p3.id), 'pending')
  assert.equal(git(repo, 'rev-parse', 'main'), base)
  git(repo, 'checkout', '--', 'other.txt')
  const restored = await service.masterConfirm(projectId, p3.id)
  assert.equal(restored.status, 'applied')
  assert.equal((await service.readView(projectId)).milestones[0].dropped, null)
  assert.equal(git(repo, 'log', '-1', '--format=%s', 'main'), 'roadmap: restore M1 — Foundation')
  base = restored.commit
})

test('add: invalid drafts never create a card; a valid one commits a new milestone', async () => {
  const before = (await service.masterInfo(projectId)).proposals.length
  await assert.rejects(service.masterProposeRoadmap(master(), { kind: 'milestone-add', title: 'X', tasks: [] }), { code: 'proposal-invalid' })
  await assert.rejects(service.masterProposeRoadmap(master(), { kind: 'nonsense' }), { code: 'proposal-invalid' })
  await assert.rejects(service.masterProposeRoadmap(master(), { kind: 'milestone-drop', milestoneId: 'M9', reason: 'x' }), { code: 'proposal-invalid' })
  assert.equal((await service.masterInfo(projectId)).proposals.length, before)
  const add = await service.masterProposeRoadmap(master(), { kind: 'milestone-add', title: 'New', goal: 'g', tasks: [{ title: 'a', doneWhen: 'b', depends: [] }, { title: 'c', doneWhen: 'd', depends: ['+1', 'M2.1'] }] })
  assert.match(add.diff, /\+## M3: New/)
  const done = await service.masterConfirm(projectId, add.id)
  assert.equal(done.status, 'applied')
  assert.equal(git(repo, 'log', '-1', '--format=%s', 'main'), 'roadmap: add M3 — New')
  const m3 = (await service.readView(projectId)).milestones.find(m => m.title === 'New')
  assert.deepEqual(m3.tasks.map(t => [t.id, t.depends]), [['M3.1', []], ['M3.2', ['M3.1', 'M2.1']]])
  base = done.commit
})

test('reject records the reason and tells the Master session; a non-Master caller cannot propose', async () => {
  const p4 = await service.masterProposeRoadmap(master(), { kind: 'milestone-drop', milestoneId: 'M2', reason: 'x' })
  const rejected = await service.masterReject(projectId, p4.id, '  keep it  ')
  assert.deepEqual([rejected.status, rejected.reason], ['rejected', 'keep it'])
  assert.match(delivered.at(-1).text, /Rejected: Drop M2: x — reason: keep it\. Nothing was changed\./)
  assert.equal(git(repo, 'rev-parse', 'main'), base)
  await assert.rejects(service.masterReject(projectId, p4.id, 'again'), { code: 'proposal-closed' })
  await assert.rejects(service.masterConfirm(projectId, 'nope'), { code: 'unknown-proposal' })
  await assert.rejects(service.masterProposeRoadmap({ sessionId: 'w1', cwd: repo }, { kind: 'milestone-restore', milestoneId: 'M1' }), { code: 'not-master' })
})

test('Confirm and reject are serialized: racing calls apply once and close once', async () => {
  const p5 = await service.masterProposeRoadmap(master(), { kind: 'milestone-drop', milestoneId: 'M2', reason: 'race' })
  const results = await Promise.allSettled([service.masterConfirm(projectId, p5.id), service.masterConfirm(projectId, p5.id), service.masterReject(projectId, p5.id, 'no')])
  assert.equal(results[0].status, 'fulfilled')
  assert.deepEqual(results.slice(1).map(r => r.reason?.code), ['proposal-closed', 'proposal-closed'])
  assert.equal(git(repo, 'rev-list', '--count', `${base}..main`), '1')
  base = git(repo, 'rev-parse', 'main')
  const p6 = await service.masterProposeRoadmap(master(), { kind: 'milestone-restore', milestoneId: 'M2' })
  commitOther(repo)
  // A stale confirm racing a reject must not deadlock the write slot.
  const raced = await Promise.allSettled([service.masterConfirm(projectId, p6.id), service.masterReject(projectId, p6.id, 'late')])
  assert.deepEqual(raced.map(r => r.reason?.code), ['proposal-stale', 'proposal-closed'])
  const p7 = await service.masterProposeRoadmap(master(), { kind: 'milestone-restore', milestoneId: 'M2' })
  assert.equal((await service.masterConfirm(projectId, p7.id)).status, 'applied')
  base = git(repo, 'rev-parse', 'main')
})

test('a proposal from a replaced Master conversation is stale at Confirm', async () => {
  const p8 = await service.masterProposeRoadmap(master(), { kind: 'milestone-drop', milestoneId: 'M2', reason: 'old' })
  const row = tables.masterSessions.get(projectId)
  await tables.masterSessions.put(projectId, { ...row, sessionId: 'm-newer', previous: [...row.previous, 'm1'] })
  await assert.rejects(service.masterConfirm(projectId, p8.id), (error) => {
    assert.equal(error.code, 'proposal-stale')
    assert.match(error.message, /A newer Master conversation replaced the one that drafted this\./)
    return true
  })
  const closed = (await service.masterInfo(projectId)).proposals.find(x => x.id === p8.id)
  assert.deepEqual([closed.status, closed.reason], ['stale', 'A newer Master conversation replaced the one that drafted this.'])
  assert.equal(git(repo, 'rev-parse', 'main'), base)
  await tables.masterSessions.put(projectId, row)
})

test('the propose tools are Master-only and render the proposal', async () => {
  const tools = createTools({ service, config: resolveConfig({}), cwdOf: () => repo })
  const tool = name => tools.find(definition => definition.name === name)
  const exec = id => ({ agent: { session: { header: { id } } } })
  const drop = await tool('master_propose_milestone_drop').execute({ milestone_id: 'M2', reason: 'Tool test' }, exec('m1'))
  assert.match(drop, /^Proposal [0-9a-f-]{36} \(pending\): Drop M2: Tool test/)
  assert.match(drop, /\+<!-- roadmap-dropped: .* \| Tool test -->/)
  assert.match(drop, /Confirm \/ Reject/)
  const add = await tool('master_propose_milestone_add').execute({ title: 'Tooling', goal: 'g', tasks: [{ title: 't', done_when: 'd', depends: [] }] }, exec('m1'))
  assert.match(add, /Add milestone "Tooling" with 1 task\(s\)/)
  const restore = await tool('master_propose_milestone_restore').execute({ milestone_id: 'M1' }, exec('m1'))
  assert.match(restore, /^Error proposal-invalid: .*M1 is not dropped/)
  for (const [name, args] of [['master_propose_milestone_drop', { milestone_id: 'M2', reason: 'x' }], ['master_propose_milestone_restore', { milestone_id: 'M1' }], ['master_propose_milestone_add', { title: 'x', tasks: [{ title: 't', done_when: 'd' }] }]]) {
    assert.match(await tool(name).execute(args, exec('other')), /^Error not-master:/, name)
  }
  assert.equal(git(repo, 'rev-parse', 'main'), base)
})

test('confirm and reject routes: JSON-only, status codes, results', async () => {
  const handler = createApiHandler({ service })
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const call = async (route, body, contentType = 'application/json') => {
    const headers = body === undefined ? {} : { 'content-type': contentType }
    const response = await fetch(`${origin}${BASE_PATH}${route}`, { method: 'POST', headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
    const text = await response.text()
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text) }
  }
  try {
    const prefix = `/projects/${encodeURIComponent(projectId)}/master/proposals`
    const a = await service.masterProposeRoadmap(master(), { kind: 'milestone-drop', milestoneId: 'M2', reason: 'route' })
    for (const verb of ['confirm', 'reject']) {
      const refused = await call(`${prefix}/${a.id}/${verb}`, '{}', 'text/plain')
      assert.deepEqual([refused.status, refused.body.code], [415, 'unsupported-media-type'], verb)
    }
    assert.equal(await statusOf(a.id), 'pending')
    const confirmed = await call(`${prefix}/${a.id}/confirm`, {})
    assert.equal(confirmed.status, 200)
    assert.equal(confirmed.body.proposal.status, 'applied')
    assert.equal(git(repo, 'rev-parse', 'main'), confirmed.body.proposal.commit)
    assert.equal((await call(`${prefix}/${a.id}/confirm`, {})).status, 409)
    assert.equal((await call(`${prefix}/missing/confirm`, {})).status, 404)
    assert.equal((await call(`/projects/nope/master/proposals/${a.id}/confirm`, {})).status, 404)

    const b = await service.masterProposeRoadmap(master(), { kind: 'milestone-restore', milestoneId: 'M2' })
    const rejected = await call(`${prefix}/${b.id}/reject`, { reason: 'not now' })
    assert.equal(rejected.status, 200)
    assert.deepEqual([rejected.body.proposal.status, rejected.body.proposal.reason], ['rejected', 'not now'])
    const c = await service.masterProposeRoadmap(master(), { kind: 'milestone-restore', milestoneId: 'M2' })
    const bare = await call(`${prefix}/${c.id}/reject`, {})
    assert.deepEqual([bare.status, bare.body.proposal.reason], [200, null])
    assert.match(delivered.at(-1).text, /Rejected: Restore M2\. Nothing was changed\./)
    base = git(repo, 'rev-parse', 'main')
  } finally {
    handler.close(); server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve))
  }
})

test('proposals survive a service restart on the same tables', async () => {
  const pending = await service.masterProposeRoadmap(master(), { kind: 'milestone-restore', milestoneId: 'M2' })
  await service.close()
  const service2 = build(tables, delivered)
  try {
    const listed = (await service2.masterInfo(projectId)).proposals.find(x => x.id === pending.id)
    assert.equal(listed.status, 'pending')
    const applied = await service2.masterConfirm(projectId, pending.id)
    assert.equal(applied.status, 'applied')
    assert.equal(git(repo, 'rev-parse', 'main'), applied.commit)
    assert.equal((await service2.readView(projectId)).milestones.find(m => m.id === 'M2').dropped, null)
  } finally {
    await service2.close?.()
  }
})

// ── line endings: written exactly; mixed endings refused ───────────────────

async function masterOn(text) {
  const r = await newRepo(text)
  const own = []
  const s = build({ table: memoryTable(), masterSessions: memoryTable(), masterProposals: memoryTable() }, own)
  const id = await s.projectForCwd(r)
  await s.masterOpen(id)
  return { r, s, id, caller: { sessionId: 'm1', cwd: r } }
}

test('a CRLF roadmap with a BOM is committed exactly as the edit renders it', async () => {
  const crlf = `\uFEFF${ROADMAP.replace(/\n/g, '\r\n')}`
  const { r, s, id, caller } = await masterOn(crlf)
  try {
    const drop = await s.masterProposeRoadmap(caller, { kind: 'milestone-drop', milestoneId: 'M2', reason: 'crlf' })
    const applied = await s.masterConfirm(id, drop.id)
    const blob = gitRaw(r, 'cat-file', 'blob', `${applied.commit}:ROADMAP.md`)
    assert.ok(blob.startsWith('\uFEFF'))
    assert.ok(!/(^|[^\r])\n/.test(blob), 'every line ending stays CRLF')
    assert.equal(blob.replace(/<!-- roadmap-dropped: [^\r]*\r\n/, ''), crlf)
    assert.equal(gitRaw(r, 'diff', '--numstat', `${applied.commit}^`, applied.commit).trim(), '1\t0\tROADMAP.md')
  } finally {
    await s.close()
  }
})

test('mixed line endings or a lone CR refuse the proposal before any card exists', async () => {
  for (const text of [ROADMAP.replace('## M2', '\r\n## M2'), ROADMAP.replace('## M2', '\r## M2')]) {
    const { s, id, caller } = await masterOn(text)
    try {
      await assert.rejects(s.masterProposeRoadmap(caller, { kind: 'milestone-drop', milestoneId: 'M2', reason: 'x' }), (error) => {
        assert.equal(error.code, 'proposal-invalid')
        assert.match(error.message, /normalize the file's line endings first/)
        return true
      })
      assert.deepEqual((await s.masterInfo(id)).proposals, [])
    } finally {
      await s.close()
    }
  }
})

// ── recovery and error shape ───────────────────────────────────────────────

test('Confirm after a crash between commit and close closes the proposal as applied with that commit', async () => {
  const { r, s, id, caller } = await masterOn(ROADMAP)
  try {
    const drop = await s.masterProposeRoadmap(caller, { kind: 'milestone-drop', milestoneId: 'M2', reason: 'crash' })
    const payload = JSON.parse(drop.payload)
    writeFileSync(path.join(r, 'ROADMAP.md'), editRoadmap(ROADMAP, 'milestone-drop', payload))
    git(r, 'commit', '-q', '-am', payload.commitSubject)
    const tip = git(r, 'rev-parse', 'main')
    assert.equal(git(r, 'rev-parse', `${tip}^`), drop.baseCommit)
    const applied = await s.masterConfirm(id, drop.id)
    assert.deepEqual([applied.status, applied.commit], ['applied', tip])
    assert.equal(git(r, 'rev-parse', 'main'), tip)
    assert.equal((await s.readView(id)).milestones.find(m => m.id === 'M2').dropped.reason, 'crash')
  } finally {
    await s.close()
  }
})

test('project-scoped master methods reject (never throw synchronously) for an unknown project', async () => {
  for (const call of [() => service.masterInfo('nope'), () => service.masterConfirm('nope', 'x'), () => service.masterReject('nope', 'x')]) {
    const pending = call()
    assert.ok(pending instanceof Promise)
    await assert.rejects(pending, { code: 'unknown-project' })
  }
})
