import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createApiHandler } from '../../src/api.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import { memoryTable, memoryPilotsTable } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { pilotConfirmationToken } from '../../src/features/pilot/model.mjs'
import { createPilotMerger } from '../../src/features/pilot/merge.mjs'

const exists = path => access(path).then(() => true, () => false)

/** A pilot at its final review on a real repository; `archive` fakes the DSH registry. */
async function fixture(t, { archive = async () => ({ ok: true, message: '' }), untracked = false } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'pilot-cleanup-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const run = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim()
  const git = (...args) => run(cwd, ...args)
  git('init', '-qb', 'main')
  git('config', 'user.email', 'test@example.test')
  git('config', 'user.name', 'Test')
  await writeFile(join(cwd, 'ROADMAP.md'), '# Roadmap: Demo\n\n## M1: Ship\n\n### M1.1: One\n- Done when: One works\n')
  git('add', '.')
  git('commit', '-qm', 'Base')
  const worktree = join(cwd, '.git', 'pilot-tree')
  const branch = 'pilot/m1-ship'
  git('worktree', 'add', '-qb', branch, worktree)
  await writeFile(join(worktree, 'one'), 'pilot\n')
  run(worktree, 'add', 'one')
  run(worktree, 'commit', '-qm', 'One')
  // Untracked files do not block the merge, but `git worktree remove` refuses them.
  if (untracked) await writeFile(join(worktree, 'scratch.txt'), 'notes\n')
  const config = resolveConfig({})
  const pilots = memoryPilotsTable()
  const archived = []
  const service = createRoadmapService({ table: memoryTable(), pilots, config, pilotPorts: {
    goals: { pause() {}, resume() {}, complete() {} },
    sessions: { deliver: async () => ({ ok: true }), archive: async id => { archived.push(id); return archive(id) } },
  } })
  const { view } = await service.status({ sessionId: 'observer', cwd })
  const { projectId } = view.project
  const row = await service.pilotCreateRow({ projectId, milestoneId: 'M1', milestoneTitle: 'Ship', taskIds: ['M1.1'], sessionId: 'pilot-session', goalId: 'goal', branch, worktree })
  const pilot = { ...row, phase: 'awaiting_review', qaRuns: [{ commit: run(worktree, 'rev-parse', 'HEAD'), verdict: 'approve', summary: 'Pass', subagentSessionId: null, reportIds: [], at: row.updatedAt }] }
  await pilots.put(pilot)
  const project = service.pilotProject(projectId)
  const merger = createPilotMerger({ service, config })
  const merge = async () => {
    await merger.begin({ pilotId: pilot.id, confirmation: pilotConfirmationToken(project, pilot) })
    await merger.settledAll()
    return service.pilotGetById(pilot.id)
  }
  return { cwd, git, run, service, pilot, worktree, branch, archived, merge }
}

test('a clean merge removes the worktree and branch, archives the session and records it', async t => {
  const f = await fixture(t)
  const done = await f.merge()
  assert.equal(done.phase, 'done')
  assert.deepEqual(done.cleanup, {
    worktree: { state: 'removed', path: f.worktree },
    branch: { state: 'removed', name: f.branch },
    session: { state: 'removed', id: 'pilot-session' },
    at: done.cleanup.at,
    dismissedAt: null,
  })
  assert.deepEqual(f.archived, ['pilot-session'])
  assert.equal(done.history.at(-1).text, 'Cleanup: worktree removed, branch deleted, session archived')
  assert.equal(await exists(f.worktree), false)
  assert.equal(f.git('branch', '--list', f.branch), '')
})

test('a worktree with untracked files is kept with git\'s reason, and so is its checked-out branch', async t => {
  const f = await fixture(t, { untracked: true })
  const done = await f.merge()
  assert.equal(done.phase, 'done')
  assert.equal(done.cleanup.worktree.state, 'kept')
  assert.match(done.cleanup.worktree.message, /untracked|modified/)
  assert.equal(done.cleanup.branch.state, 'kept')
  assert.equal(done.cleanup.session.state, 'removed')
  assert.equal(await exists(join(f.worktree, 'scratch.txt')), true)
})

test('a busy session is kept and never stopped', async t => {
  const f = await fixture(t, { archive: async () => ({ ok: false, message: 'Session pilot-session is active: turn' }) })
  const done = await f.merge()
  assert.deepEqual(done.cleanup.session, { state: 'kept', id: 'pilot-session', message: 'Session pilot-session is active: turn' })
  assert.equal(done.cleanup.worktree.state, 'removed')
})

test('recording cleanup is refused outside done and changes nothing', async t => {
  const f = await fixture(t)
  await assert.rejects(f.service.pilotRecordCleanup({ pilotId: f.pilot.id, cleanup: {} }), { code: 'pilot-wrong-phase' })
  assert.deepEqual(f.archived, [])
})

function api(service) {
  const handle = createApiHandler({ service })
  return async path => {
    const req = Object.assign(Readable.from([Buffer.from('{}')]), { method: 'POST', url: `/pilot/${path}`, headers: { 'content-type': 'application/json' } })
    const res = { setHeader() {}, end(data) { this.body = JSON.parse(data) } }
    await handle(req, res)
    return [res.statusCode, res.body]
  }
}

test('retry removes a worktree once it is clean, then the branch, and refuses a second retry', async t => {
  const f = await fixture(t, { untracked: true })
  const kept = await f.merge()
  const post = api(f.service)
  // Still untracked: git refuses again and the reason is kept.
  const [status1, body1] = await post(`runs/${f.pilot.id}/cleanup`)
  assert.equal(status1, 200)
  assert.equal(body1.pilot.cleanup.worktree.state, 'kept')
  assert.equal(body1.pilot.history.at(-1).actor, 'human')
  await rm(join(f.worktree, 'scratch.txt'))
  const [, body2] = await post(`runs/${f.pilot.id}/cleanup`)
  assert.equal(body2.pilot.cleanup.worktree.state, 'removed')
  assert.equal(body2.pilot.cleanup.branch.state, 'removed')
  assert.equal(await exists(f.worktree), false)
  assert.equal(f.git('branch', '--list', f.branch), '')
  assert.equal(kept.cleanup.session.state, 'removed')
  const [status3, body3] = await post(`runs/${f.pilot.id}/cleanup`)
  assert.equal(status3, 409)
  assert.equal(body3.code, 'pilot-cleanup-not-needed')
})

test('retry never deletes a branch with commits that are not in the base', async t => {
  const f = await fixture(t, { untracked: true })
  await f.merge()
  await rm(join(f.worktree, 'scratch.txt'))
  await writeFile(join(f.worktree, 'late'), 'late\n')
  f.run(f.worktree, 'add', 'late')
  f.run(f.worktree, 'commit', '-qm', 'Late work')
  // Detach the worktree so only the branch rule decides.
  f.run(f.worktree, 'checkout', '-q', '--detach')
  const retried = await f.service.pilotRetryCleanup({ pilotId: f.pilot.id })
  assert.equal(retried.cleanup.branch.state, 'kept')
  assert.match(retried.cleanup.branch.message, /not in main/)
  assert.notEqual(f.git('branch', '--list', f.branch), '')
})

test('retry leaves a worktree that is no longer the registered checkout of the pilot branch', async t => {
  const f = await fixture(t, { untracked: true })
  await f.merge()
  await rm(join(f.worktree, 'scratch.txt'))
  // The tree is clean, but it no longer checks out the pilot branch.
  f.run(f.worktree, 'checkout', '-q', '--detach')
  const retried = await f.service.pilotRetryCleanup({ pilotId: f.pilot.id })
  assert.equal(retried.cleanup.worktree.state, 'kept')
  assert.match(retried.cleanup.worktree.message, /not the registered worktree/)
  assert.equal(await exists(f.worktree), true)
})

test('retry keeps a registered worktree with uncommitted tracked changes', async t => {
  const f = await fixture(t, { untracked: true })
  await f.merge()
  await rm(join(f.worktree, 'scratch.txt'))
  // A modified tracked file: the board's own check refuses before Git is asked.
  await writeFile(join(f.worktree, 'one'), 'changed after the merge\n')
  const retried = await f.service.pilotRetryCleanup({ pilotId: f.pilot.id })
  assert.equal(retried.cleanup.worktree.state, 'kept')
  assert.match(retried.cleanup.worktree.message, /uncommitted changes: one/)
  assert.equal(await exists(join(f.worktree, 'one')), true)
})

test('retry refuses when a merge starts before it takes the project lock', async t => {
  let onArchive = null
  let busy = true
  const f = await fixture(t, {
    untracked: true,
    archive: async () => { onArchive?.(); return busy ? { ok: false, message: 'busy' } : { ok: true, message: '' } },
  })
  await f.merge()
  await rm(join(f.worktree, 'scratch.txt'))
  busy = false
  // The archive runs after the early check and before the lock: a merge starting there must still stop the retry.
  onArchive = () => f.service.setIntegrating(f.pilot.projectId, { taskId: 'M9.9', step: 'merge' })
  t.after(() => f.service.setIntegrating(f.pilot.projectId, null))
  await assert.rejects(f.service.pilotRetryCleanup({ pilotId: f.pilot.id }), { code: 'integration-running' })
  assert.equal(await exists(f.worktree), true)
  assert.equal((await f.service.pilotGetById(f.pilot.id)).cleanup.worktree.state, 'kept')
})

test('retry archives a session that was busy before', async t => {
  let busy = true
  const f = await fixture(t, { archive: async () => (busy ? { ok: false, message: 'busy' } : { ok: true, message: '' }) })
  await f.merge()
  busy = false
  const retried = await f.service.pilotRetryCleanup({ pilotId: f.pilot.id })
  assert.equal(retried.cleanup.session.state, 'removed')
  assert.deepEqual(f.archived, ['pilot-session', 'pilot-session'])
})

test('dismiss deletes nothing and ends the cleanup', async t => {
  const f = await fixture(t, { untracked: true })
  await f.merge()
  const post = api(f.service)
  const [status, body] = await post(`runs/${f.pilot.id}/cleanup/dismiss`)
  assert.equal(status, 200)
  assert.equal(typeof body.pilot.cleanup.dismissedAt, 'number')
  assert.equal(await exists(f.worktree), true)
  assert.notEqual(f.git('branch', '--list', f.branch), '')
  assert.equal((await post(`runs/${f.pilot.id}/cleanup/dismiss`))[1].code, 'pilot-cleanup-not-needed')
  assert.equal((await post(`runs/${f.pilot.id}/cleanup`))[1].code, 'pilot-cleanup-not-needed')
})

test('retry and dismiss refuse a pilot that is not done', async t => {
  const f = await fixture(t)
  const post = api(f.service)
  for (const path of ['cleanup', 'cleanup/dismiss']) {
    const [status, body] = await post(`runs/${f.pilot.id}/${path}`)
    assert.equal(status, 409)
    assert.equal(body.code, 'pilot-wrong-phase')
  }
})
