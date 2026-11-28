/** Merging approved work end to end: real git, real service (spec 2026-11-28-integrate-on-approval). */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { resolveConfig } from '../../src/config.mjs'
import { createIntegrator } from '../../src/integrate.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { memoryTable } from '../../src/store.mjs'

const ROADMAP = '# Roadmap: Demo\n\n## M1: Foundation\n\n### M1.1: CI setup\n- Depends: —\n\n### M1.2: Schema\n- Depends: —\n'

async function fixture(t, { verifyCommand = '' } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-int-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const main = path.join(root, 'repo')
  const wt = path.join(root, 'repo-worktrees', 'm1-1')
  const branch = 'task/m1-1-ci-setup'
  fs.mkdirSync(main)
  const run = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
  run(main, 'init', '-qb', 'main')
  run(main, 'config', 'user.email', 'a@b')
  run(main, 'config', 'user.name', 't')
  fs.writeFileSync(path.join(main, 'ROADMAP.md'), ROADMAP)
  fs.writeFileSync(path.join(main, 'a.txt'), 'one\n')
  run(main, 'add', '.')
  run(main, 'commit', '-qm', 'init')
  run(main, 'worktree', 'add', '-q', '-b', branch, wt, 'main')
  const commit = (cwd, file, text, message) => {
    fs.writeFileSync(path.join(cwd, file), text)
    run(cwd, 'add', '.')
    run(cwd, 'commit', '-qm', message)
  }
  const delivered = []
  const service = createRoadmapService({
    table: memoryTable(),
    config: resolveConfig({ gitTimeoutMs: 20_000 }),
    deliverFeedback: async (sessionId, message) => { delivered.push({ sessionId, message }); return { ok: true } },
    logger: { info() {}, warn() {} },
  })
  const projectId = await service.projectForCwd(main)
  if (verifyCommand !== '') await service.setProjectSettings(projectId, { verifyCommand })
  const integrator = createIntegrator({ service, config: resolveConfig({ gitTimeoutMs: 20_000, verifyTimeoutMs: 20_000 }), logger: { warn() {} } })
  const submitTask = async () => {
    await service.claim({ sessionId: 's1', cwd: wt, taskId: 'M1.1' })
    await service.submit({ sessionId: 's1', cwd: wt, taskId: 'M1.1', text: 'done' })
  }
  const taskNow = async () => (await service.refresh(projectId, { force: true })).milestones[0].tasks[0]
  const approve = async () => {
    assert.equal(await integrator.approve({ projectId, taskId: 'M1.1' }), true)
    await integrator.settled(projectId)
    return taskNow()
  }
  return { root, main, wt, branch, run, commit, service, projectId, integrator, submitTask, taskNow, approve, delivered }
}

test('approve rebases, checks, merges, cleans up and records', async (t) => {
  const f = await fixture(t, { verifyCommand: 'echo checked >> ../../check.log' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  const task = await f.approve()
  assert.equal(task.status, 'done')
  assert.equal(task.integration.outcome, 'merged')
  assert.match(task.integration.detail, /Removed worktree/)
  assert.match(task.integration.detail, /Deleted branch task\/m1-1-ci-setup/)
  assert.equal(f.run(f.main, 'log', '-1', '--format=%s'), 'Merge M1.1 CI setup')
  assert.equal(f.run(f.main, 'rev-list', '--parents', '-n1', 'HEAD').split(' ').length, 3)
  assert.ok(fs.existsSync(path.join(f.main, 'b.txt')))
  assert.equal(fs.existsSync(f.wt), false)
  assert.equal(f.run(f.main, 'branch', '--list', f.branch), '')
  assert.equal(fs.readFileSync(path.join(f.root, 'check.log'), 'utf8'), 'checked\n')
  assert.match(f.delivered.at(-1).message, /Merged into main as [0-9a-f]{7}\./)
  assert.deepEqual(task.timeline.slice(-2).map(event => event.kind), ['integrate', 'approve'])
})

test('no check runs when the rebase changes nothing', async (t) => {
  const f = await fixture(t, { verifyCommand: 'echo checked >> ../../check.log' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  assert.equal((await f.approve()).integration.outcome, 'merged')
  assert.equal(fs.existsSync(path.join(f.root, 'check.log')), false)
})

test('a rebase conflict leaves the task in review and changes nothing', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'a.txt', 'two\n', 'task edit')
  await f.submitTask()
  f.commit(f.main, 'a.txt', 'three\n', 'main edit')
  const head = f.run(f.main, 'rev-parse', 'HEAD')
  const task = await f.approve()
  assert.deepEqual([task.status, task.integration.outcome], ['review', 'conflict'])
  assert.match(task.integration.detail, /conflict: a\.txt/)
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), head)
  assert.ok(fs.existsSync(f.wt))
  assert.notEqual(f.run(f.main, 'branch', '--list', f.branch), '')
})

test('a failed check stops before the merge; the branch keeps the rebase', async (t) => {
  const f = await fixture(t, { verifyCommand: 'echo boom; exit 3' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  const head = f.run(f.main, 'rev-parse', 'HEAD')
  const task = await f.approve()
  assert.deepEqual([task.status, task.integration.outcome], ['review', 'check-failed'])
  assert.match(task.integration.detail, /exit code 3/)
  assert.match(task.integration.detail, /boom/)
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), head)
  assert.ok(fs.existsSync(path.join(f.wt, 'c.txt')), 'the task branch was rebased')
})

test('a dirty main working tree blocks the merge', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  fs.writeFileSync(path.join(f.main, 'a.txt'), 'local edit\n')
  const task = await f.approve()
  assert.deepEqual([task.status, task.integration.outcome], ['review', 'blocked'])
  assert.match(task.integration.text, /uncommitted changes: a\.txt/)
  assert.ok(fs.existsSync(f.wt))
})

test('an already merged branch is only cleaned up; a refused cleanup is reported', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  f.run(f.main, 'merge', '--no-ff', '-qm', 'merged by hand', f.branch)
  fs.writeFileSync(path.join(f.wt, 'scratch.txt'), 'keep')
  const task = await f.approve()
  assert.deepEqual([task.status, task.integration.outcome], ['done', 'merged'])
  assert.match(task.integration.text, /already in main/)
  assert.match(task.integration.detail, /Kept worktree/)
  assert.match(task.integration.detail, /Kept branch/)
  assert.ok(fs.existsSync(path.join(f.wt, 'scratch.txt')))
})

test('Merge on a done task integrates its branch; one integration per project', async (t) => {
  const f = await fixture(t, { verifyCommand: 'sleep 1' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  await f.service.approve({ projectId: f.projectId, taskId: 'M1.1' })
  assert.equal((await f.taskNow()).mergeable, true)
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  await f.integrator.merge({ projectId: f.projectId, taskId: 'M1.1' })
  await assert.rejects(f.integrator.merge({ projectId: f.projectId, taskId: 'M1.1' }), error => error.code === 'integration-running')
  assert.deepEqual(f.service.view(f.projectId).integrating?.taskId, 'M1.1')
  await f.integrator.settled(f.projectId)
  const task = await f.taskNow()
  assert.deepEqual([task.status, task.integration.outcome, task.mergeable], ['done', 'merged', false])
  assert.equal(f.service.view(f.projectId).integrating, null)
})

test('a task without its own branch is approved the old way', async (t) => {
  const f = await fixture(t)
  await f.service.claim({ sessionId: 's2', cwd: f.main, taskId: 'M1.2' })
  await f.service.submit({ sessionId: 's2', cwd: f.main, taskId: 'M1.2', text: 'done' })
  assert.equal(await f.integrator.approve({ projectId: f.projectId, taskId: 'M1.2' }), false)
  await assert.rejects(f.integrator.merge({ projectId: f.projectId, taskId: 'M1.2' }), error => error.code === 'invalid-transition' || error.code === 'not-integrable')
})
