/** Merging approved work end to end: real git, real service (spec 2026-11-28-integrate-on-approval). */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import * as gitModule from '../../src/core/git.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import { createIntegrator, runCheck } from '../../src/features/integration/service.mjs'
import { createRoadmapService } from '../../src/core/service.mjs'
import { memoryTable } from '../../src/core/store.mjs'

const ROADMAP = '# Roadmap: Demo\n\n## M1: Foundation\n\n### M1.1: CI setup\n- Depends: —\n\n### M1.2: Schema\n- Depends: —\n'

async function fixture(t, { verifyCommand = '', table = memoryTable() } = {}) {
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
    table,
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
    assert.equal(await integrator.approve({ projectId, taskId: 'M1.1', confirmation: (await taskNow()).integrationToken }), true)
    await integrator.settled(projectId)
    return taskNow()
  }
  return { root, main, wt, branch, run, commit, service, projectId, integrator, submitTask, taskNow, approve, delivered, token: () => service.view(projectId).milestones[0].tasks[0].integrationToken }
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

test('failed merge recording retains the branch and worktree for restart', async (t) => {
  const storage = memoryTable()
  let failWrite = false
  const table = { ...storage, put(id, record) {
    if (failWrite && record.events.at(-1)?.outcome === 'merged') throw new Error('merge record unavailable')
    return storage.put(id, record)
  } }
  const f = await fixture(t, { table })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  failWrite = true
  assert.equal((await f.approve()).status, 'review')
  const merged = f.run(f.main, 'rev-parse', 'HEAD')
  assert.ok(fs.existsSync(f.wt))
  assert.notEqual(f.run(f.main, 'branch', '--list', f.branch), '')
  failWrite = false
  const config = resolveConfig({ gitTimeoutMs: 20_000 })
  const service = createRoadmapService({ table, config })
  const integrator = createIntegrator({ service, config })
  const view = await service.refresh(f.projectId, { force: true })
  await integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: view.milestones[0].tasks[0].integrationToken })
  await integrator.settled(f.projectId)
  const task = service.view(f.projectId).milestones[0].tasks[0]
  assert.equal(task.status, 'done')
  assert.equal(task.integration.commit, merged)
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), merged)
  assert.equal(fs.existsSync(f.wt), false)
})

test('a merge that removes its own roadmap entry is recorded and clears the claim', async (t) => {
  const table = memoryTable()
  const f = await fixture(t, { table })
  f.commit(f.wt, 'ROADMAP.md', ROADMAP.replace(/### M1\.1:[\s\S]+?(?=### M1\.2)/, ''), 'remove own entry')
  await f.submitTask()
  await f.integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() })
  await f.integrator.settled(f.projectId)
  const events = table.get(f.projectId).events.filter(event => event.taskId === 'M1.1')
  assert.deepEqual(events.slice(-2).map(event => event.kind), ['integrate', 'approve'])
  assert.equal(events.at(-2).commit, f.run(f.main, 'rev-parse', 'HEAD'))
  assert.equal(fs.existsSync(f.wt), false)
})

test('failed recording of a self-removing merge keeps both task artifacts', async (t) => {
  const storage = memoryTable()
  const table = { ...storage, put(id, record) {
    if (record.events.at(-1)?.outcome === 'merged') throw new Error('merge record unavailable')
    return storage.put(id, record)
  } }
  const f = await fixture(t, { table })
  f.commit(f.wt, 'ROADMAP.md', ROADMAP.replace(/### M1\.1:[\s\S]+?(?=### M1\.2)/, ''), 'remove own entry')
  const tip = f.run(f.wt, 'rev-parse', 'HEAD')
  await f.submitTask()
  await f.integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() })
  await f.integrator.settledAll()
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD^2'), tip)
  assert.equal(f.run(f.wt, 'rev-parse', 'HEAD'), tip)
  assert.equal(f.run(f.main, 'rev-parse', f.branch), tip)
})

test('reservation waits for a release already in the project write slot', async (t) => {
  const storage = memoryTable()
  const entered = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const table = { ...storage, async put(id, record) {
    if (record.events.at(-1)?.kind === 'release') {
      entered.resolve()
      await finish.promise
    }
    return storage.put(id, record)
  } }
  const f = await fixture(t, { table })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  const confirmation = f.token()
  const release = f.service.release({ projectId: f.projectId, taskId: 'M1.1' })
  await entered.promise
  const attempt = f.integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation })
  const premature = await Promise.race([attempt.then(() => true, () => false), new Promise(resolve => setImmediate(() => resolve(false)))])
  finish.resolve()
  await release
  await f.integrator.settledAll()
  assert.equal(premature, false)
  await assert.rejects(attempt, { code: 'invalid-transition' })
})

for (const method of ['copyFile', 'rename']) {
  test(`index ${method} failure distinguishes unpublished and published merges`, async (t) => {
    const f = await fixture(t)
    f.commit(f.wt, 'b.txt', 'b\n', 'task work')
    await f.submitTask()
    const before = f.run(f.main, 'rev-parse', 'HEAD')
    const original = fs.promises[method]
    t.mock.method(fs.promises, method, async (...args) => {
      if (args.some(arg => arg === path.join(f.main, '.git', 'index.lock'))) throw new Error('injected index failure')
      return original(...args)
    })
    const task = await f.approve()
    assert.ok(fs.existsSync(f.wt))
    if (method === 'copyFile') {
      assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), before)
      assert.equal(f.run(f.main, 'status', '--porcelain'), '')
      assert.equal(task.integration.outcome, 'blocked')
    } else {
      assert.notEqual(f.run(f.main, 'rev-parse', 'HEAD'), before)
      assert.equal(task.integration.commit, f.run(f.main, 'rev-parse', 'HEAD'))
      assert.equal(task.integration.outcome, 'merged')
      assert.match(task.integration.detail, /index.*injected index failure/i)
    }
  })
}

for (const selfRemoving of [false, true]) {
  test(`temporary checkout removal failure preserves the merge (self-removing: ${selfRemoving})`, async (t) => {
    const table = memoryTable()
    const f = await fixture(t, { table })
    if (selfRemoving) f.commit(f.wt, 'ROADMAP.md', ROADMAP.replace(/### M1\.1:[\s\S]+?(?=### M1\.2)/, ''), 'remove own entry')
    else f.commit(f.wt, 'b.txt', 'b\n', 'task work')
    await f.submitTask()
    const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim()
    const bin = path.join(f.root, 'bin')
    fs.mkdirSync(bin)
    const marker = path.join(f.root, 'temp-checkout')
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
if [ "$1 $2 $3" = "worktree remove --force" ]; then
  printf '%s' "$4" > '${marker}'
  echo 'injected temporary removal failure' >&2
  exit 1
fi
exec '${real}' "$@"
`, { mode: 0o755 })
    const saved = process.env.PATH
    process.env.PATH = `${bin}${path.delimiter}${saved}`
    try {
      await f.integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() })
      await f.integrator.settledAll()
    } finally {
      process.env.PATH = saved
      if (fs.existsSync(marker)) f.run(f.main, 'worktree', 'remove', '--force', fs.readFileSync(marker, 'utf8'))
    }
    const events = table.get(f.projectId).events.filter(event => event.taskId === 'M1.1')
    assert.equal(events.at(-1).kind, 'approve')
    const merged = events.findLast(event => event.kind === 'integrate')
    assert.equal(merged.commit, f.run(f.main, 'rev-parse', 'HEAD'))
    assert.match(merged.detail, /injected temporary removal failure/)
  })
}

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
  const retry = await f.approve()
  assert.deepEqual([retry.status, retry.integration.outcome], ['review', 'check-failed'])
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), head)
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
  await f.integrator.merge({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() })
  await assert.rejects(f.integrator.merge({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }), error => error.code === 'integration-running')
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
  await assert.rejects(f.integrator.merge({ projectId: f.projectId, taskId: 'M1.2' }), error => error.code === 'invalid-transition')
})

test('a retry after a merge whose approve failed only approves', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  const original = f.service.approve
  let failures = 1
  f.service.approve = async (op) => {
    if (failures-- > 0) throw new Error('storage went away')
    return original(op)
  }
  const first = await f.approve()
  assert.deepEqual([first.status, first.integration.outcome], ['review', 'merged'])
  assert.equal(f.run(f.main, 'branch', '--list', f.branch), '')
  const events = first.timeline.length
  const second = await f.approve()
  assert.deepEqual([second.status, second.integration.outcome], ['done', 'merged'])
  assert.deepEqual(second.timeline.slice(events).map(event => event.kind), ['approve'], 'no blocked integrate event')
})

test('a merge conflict at merge time is aborted; the task stays in review', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'a.txt', 'two\n', 'task edit')
  await f.submitTask()
  f.run(f.main, 'worktree', 'remove', f.wt)
  f.commit(f.main, 'a.txt', 'three\n', 'main edit')
  const head = f.run(f.main, 'rev-parse', 'HEAD')
  const task = await f.approve()
  assert.deepEqual([task.status, task.integration.outcome], ['review', 'conflict'])
  assert.match(task.integration.detail, /conflict: a\.txt/)
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), head)
  assert.throws(() => f.run(f.main, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'))
  assert.notEqual(f.run(f.main, 'branch', '--list', f.branch), '')
})

test('a missing task worktree with a clean merge merges and deletes the branch', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  f.run(f.main, 'worktree', 'remove', f.wt)
  const task = await f.approve()
  assert.deepEqual([task.status, task.integration.outcome], ['done', 'merged'])
  assert.ok(fs.existsSync(path.join(f.main, 'b.txt')))
  assert.equal(f.run(f.main, 'branch', '--list', f.branch), '')
})

test('two simultaneous approvals start exactly one integration', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  const results = await Promise.allSettled([
    f.integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }),
    f.integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }),
  ])
  await f.integrator.settled(f.projectId)
  assert.deepEqual(results.filter(r => r.status === 'fulfilled').map(r => r.value), [true])
  assert.deepEqual(results.filter(r => r.status === 'rejected').map(r => r.reason.code), ['integration-running'])
  assert.equal((await f.taskNow()).status, 'done')
})

test('a failing cleanup of the progress marker never rejects the job', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  const warnings = []
  const service = Object.create(f.service)
  service.setIntegrating = (projectId, value) => {
    if (value === null) throw new Error('store closed')
    return f.service.setIntegrating(projectId, value)
  }
  const integrator = createIntegrator({ service, config: resolveConfig({ gitTimeoutMs: 20_000 }), logger: { warn: m => warnings.push(m) } })
  const unhandled = []
  const onUnhandled = reason => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.off('unhandledRejection', onUnhandled))
  assert.equal(await integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }), true)
  await integrator.settled(f.projectId)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(unhandled, [])
  assert.ok(warnings.some(m => /store closed/.test(m)))
  await assert.rejects(integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }), error => error.code === 'invalid-transition', 'the run itself finished and freed the project')
})

test('runCheck: a timeout kills the whole process group', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-check-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const started = Date.now()
  const result = await runCheck('(sleep 3; touch late.txt) & sleep 3', dir, { timeoutMs: 300 })
  assert.equal(result.ok, false)
  assert.match(result.output, /timed out after 300 ms/)
  assert.ok(Date.now() - started < 2000, 'answered at the timeout')
  await new Promise(resolve => setTimeout(resolve, 3500))
  assert.equal(fs.existsSync(path.join(dir, 'late.txt')), false, 'the background child was killed too')
})

test('runCheck: exit codes, output, and output over the cap', async () => {
  const dir = os.tmpdir()
  assert.deepEqual(await runCheck('echo fine', dir, { timeoutMs: 5000 }), { ok: true, output: 'fine\n' })
  const failed = await runCheck('echo boom >&2; exit 3', dir, { timeoutMs: 5000 })
  assert.deepEqual(failed, { ok: false, output: 'exit code 3\nboom\n' })
  const big = await runCheck("head -c 17000000 /dev/zero | tr '\\0' a; sleep 5", dir, { timeoutMs: 5000 })
  assert.equal(big.ok, false)
  assert.match(big.output, /^output exceeded 16 MB/)
  assert.ok(big.output.length <= 4000)
})

/** Wait until the project's running integration reaches `step`. */
async function untilStep(f, step) {
  for (let i = 0; i < 200; i += 1) {
    if (f.service.view(f.projectId).integrating?.step === step) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`integration never reached ${step}`)
}

test('Release and Feedback are refused while the task is being merged', async (t) => {
  const f = await fixture(t, { verifyCommand: 'sleep 1' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  assert.equal(await f.integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }), true)
  await untilStep(f, 'check')
  await assert.rejects(async () => f.service.release({ projectId: f.projectId, taskId: 'M1.1' }), error => error.code === 'integration-running' && error.status === 409)
  await assert.rejects(async () => f.service.feedback({ projectId: f.projectId, taskId: 'M1.1', text: 'wait' }), error => error.code === 'integration-running')
  await f.integrator.settled(f.projectId)
  const task = await f.taskNow()
  assert.deepEqual([task.status, task.integration.outcome], ['done', 'merged'])
})

test('Reopen is refused while a done task is being merged', async (t) => {
  const f = await fixture(t, { verifyCommand: 'sleep 1' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  await f.service.approve({ projectId: f.projectId, taskId: 'M1.1' })
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  await f.integrator.merge({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() })
  await untilStep(f, 'check')
  await assert.rejects(async () => f.service.reopen({ projectId: f.projectId, taskId: 'M1.1' }), error => error.code === 'integration-running')
  await f.integrator.settled(f.projectId)
  assert.deepEqual([(await f.taskNow()).status, (await f.taskNow()).integration.outcome], ['done', 'merged'])
})

test('a task that left review before the merge step is not merged', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  const head = f.run(f.main, 'rev-parse', 'HEAD')
  let reads = 0
  const service = Object.create(f.service)
  service.integrationTarget = async (op) => {
    const target = await f.service.integrationTarget(op)
    reads += 1
    return reads === 1 ? target : { ...target, task: { ...target.task, status: 'todo' } }
  }
  const warnings = []
  const integrator = createIntegrator({ service, config: resolveConfig({ gitTimeoutMs: 20_000 }), logger: { warn: m => warnings.push(m) } })
  assert.equal(await integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }), true)
  await integrator.settled(f.projectId)
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), head)
  assert.notEqual(f.run(f.main, 'branch', '--list', f.branch), '')
  assert.ok(warnings.some(m => /M1\.1 is todo, not review/.test(m)), warnings.join('\n'))
  assert.equal((await f.taskNow()).integration, null)
})

test('a branch merged and deleted by hand is blocked, then approved without merging', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  f.run(f.main, 'merge', '--no-ff', '-qm', 'merged by hand', f.branch)
  f.run(f.main, 'worktree', 'remove', f.wt)
  f.run(f.main, 'branch', '-d', f.branch)
  const blocked = await f.approve()
  assert.deepEqual([blocked.status, blocked.integration.outcome], ['review', 'blocked'])
  assert.equal(blocked.integration.text, `Branch ${f.branch} does not exist. Nothing was changed. If it was merged by hand, approve without merging.`)
  await f.service.approve({ projectId: f.projectId, taskId: 'M1.1' })
  assert.equal((await f.taskNow()).status, 'done')
})

test('stop() during a check kills it, merges nothing, and settles promptly', async (t) => {
  const f = await fixture(t, { verifyCommand: 'sleep 3' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  const head = f.run(f.main, 'rev-parse', 'HEAD')
  assert.equal(await f.integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }), true)
  await untilStep(f, 'check')
  const started = Date.now()
  f.integrator.stop()
  await f.integrator.settledAll()
  assert.ok(Date.now() - started < 1500, `settled in ${Date.now() - started} ms`)
  assert.equal(f.run(f.main, 'rev-parse', 'HEAD'), head)
  const task = await f.taskNow()
  assert.equal(task.status, 'review')
  assert.equal(task.integration.outcome, 'blocked', 'a stopped run preserves its pending verification')
})

test('stop() after the merge lets the run finish and record', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  let integrator
  const git = { ...gitModule, removeWorktree: (...args) => { integrator.stop(); return gitModule.removeWorktree(...args) } }
  integrator = createIntegrator({ service: f.service, config: resolveConfig({ gitTimeoutMs: 20_000 }), git, logger: { warn() {} } })
  assert.equal(await integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }), true)
  await integrator.settledAll()
  const task = await f.taskNow()
  assert.deepEqual([task.status, task.integration.outcome], ['done', 'merged'])
  assert.equal(fs.existsSync(f.wt), false)
})

test('a task without its own branch is approved the old way while another task merges', async (t) => {
  const f = await fixture(t, { verifyCommand: 'sleep 1' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  await f.service.claim({ sessionId: 's2', cwd: f.main, taskId: 'M1.2' })
  await f.service.submit({ sessionId: 's2', cwd: f.main, taskId: 'M1.2', text: 'done' })
  f.commit(f.main, 'c.txt', 'c\n', 'main moved')
  assert.equal(await f.integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }), true)
  await untilStep(f, 'check')
  assert.equal(await f.integrator.approve({ projectId: f.projectId, taskId: 'M1.2' }), false)
  await f.integrator.settled(f.projectId)
})

test('runCheck decodes a multi-byte character split across chunks', async () => {
  const result = await runCheck("printf '\\303'; sleep 0.3; printf '\\251\\n'", os.tmpdir(), { timeoutMs: 5000 })
  assert.deepEqual(result, { ok: true, output: 'é\n' })
})

test('after stop() no new run starts', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  f.integrator.stop()
  await assert.rejects(f.integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }), error => error.code === 'integration-unavailable' && error.status === 503)
  await assert.rejects(f.integrator.merge({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }), error => error.code === 'integration-unavailable')
  assert.equal(f.service.view(f.projectId).integrating, null)
  assert.equal((await f.taskNow()).status, 'review')
})

for (const moved of ['checkout', 'base tip', 'task tip']) {
  test(`a check that moves the ${moved} prevents merge and cleanup`, async (t) => {
    const commands = {
      checkout: 'git -C ../../repo checkout -qb other',
      'base tip': 'git -C ../../repo commit -qm moved --allow-empty',
      'task tip': 'git commit -qm unchecked --allow-empty',
    }
    const f = await fixture(t, { verifyCommand: commands[moved] })
    f.commit(f.wt, 'b.txt', 'b\n', 'task work')
    await f.submitTask()
    f.commit(f.main, 'c.txt', 'c\n', 'main moved')
    const task = await f.approve()
    assert.deepEqual([task.status, task.integration.outcome], ['review', 'blocked'])
    assert.ok(fs.existsSync(f.wt))
    assert.equal(f.run(f.main, 'log', '--all', '--format=%s').includes('Merge M1.1'), false)
  })
}

test('a same-named branch in a replacement repository is not an integration worktree', async (t) => {
  const f = await fixture(t, { verifyCommand: 'touch should-not-run' })
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  fs.renameSync(f.wt, `${f.wt}-original`)
  fs.mkdirSync(f.wt)
  f.run(f.wt, 'init', '-qb', f.branch)
  f.run(f.wt, '-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'replacement', '--allow-empty')
  const task = await f.approve()
  assert.deepEqual([task.status, task.integration.outcome], ['review', 'blocked'])
  assert.equal(f.run(f.wt, 'log', '-1', '--format=%s'), 'replacement')
  assert.match(task.integration.text, /registered/)
})

test('already-merged cleanup is refused if base loses the task tip', async (t) => {
  const f = await fixture(t)
  const before = f.run(f.main, 'rev-parse', 'HEAD')
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  f.run(f.main, 'merge', '--no-ff', '-qm', 'merged by hand', f.branch)
  let reads = 0
  const service = Object.create(f.service)
  service.integrationTarget = async (op) => {
    if (++reads === 2) f.run(f.main, 'reset', '--hard', before)
    return f.service.integrationTarget(op)
  }
  const integrator = createIntegrator({ service, config: resolveConfig({ gitTimeoutMs: 20_000 }) })
  await integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() })
  await integrator.settledAll()
  assert.equal((await f.taskNow()).integration.outcome, 'blocked')
  assert.ok(fs.existsSync(f.wt))
})

test('unexpected post-202 Git failure is recorded on the task', async (t) => {
  const f = await fixture(t)
  await f.submitTask()
  const git = { ...gitModule, worktreeStatus: async () => { throw new Error('git unavailable mid-run') } }
  const integrator = createIntegrator({ service: f.service, config: resolveConfig({}), git })
  assert.equal(await integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() }), true)
  await integrator.settledAll()
  assert.equal((await f.taskNow()).integration?.outcome, 'blocked')
  assert.match((await f.taskNow()).integration.detail, /git unavailable/)
})

test('cleanup exception preserves the merged result and approval', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'b.txt', 'b\n', 'task work')
  await f.submitTask()
  const git = { ...gitModule, removeWorktree: async () => { throw new Error('cleanup interrupted') } }
  const integrator = createIntegrator({ service: f.service, config: resolveConfig({}), git })
  await integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation: f.token() })
  await integrator.settledAll()
  const task = await f.taskNow()
  assert.deepEqual([task.status, task.integration?.outcome], ['done', 'merged'])
  assert.match(task.integration.detail, /cleanup interrupted/)
})

test('own-branch approval rejects missing and stale confirmation before integration Git', async (t) => {
  const f = await fixture(t)
  await f.submitTask()
  const token = (await f.taskNow()).integrationToken
  await f.service.setProjectSettings(f.projectId, { verifyCommand: 'echo changed' })
  const git = { ...gitModule, worktreeStatus: () => assert.fail('invalid confirmation reached Git') }
  const integrator = createIntegrator({ service: f.service, config: resolveConfig({}), git })
  for (const confirmation of [undefined, token]) {
    await assert.rejects(integrator.approve({ projectId: f.projectId, taskId: 'M1.1', confirmation }), { code: 'integration-confirmation-required' })
  }
  assert.equal(f.service.view(f.projectId).integrating, null)
})

test('a failed rebase abort is persisted without claiming the checkout was restored', async (t) => {
  const f = await fixture(t)
  f.commit(f.wt, 'a.txt', 'two\n', 'task edit')
  await f.submitTask()
  f.commit(f.main, 'a.txt', 'three\n', 'main edit')
  const bin = path.join(f.root, 'bin')
  fs.mkdirSync(bin)
  const originalPath = process.env.PATH
  const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
if [ "$1 $2" = "rebase --abort" ]; then echo 'abort refused' >&2; exit 1; fi
exec "$RB_REAL_GIT" "$@"
`, { mode: 0o700 })
  t.after(() => { process.env.PATH = originalPath; delete process.env.RB_REAL_GIT })
  process.env.RB_REAL_GIT = realGit
  process.env.PATH = `${bin}:${originalPath}`
  const task = await f.approve()
  assert.deepEqual([task.status, task.integration.outcome], ['review', 'blocked'])
  assert.match(task.integration.detail, /rebase --abort failed.*abort refused/)
  assert.equal((await gitModule.worktreeStatus(f.wt)).operation, 'rebase')
})
