import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createApiHandler } from '../../src/api.mjs'
import { fail } from '../../src/core/errors.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { memoryTable, memoryPilotsTable } from '../../src/core/store.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function api(deps = {}) {
  const handle = createApiHandler({ service: {}, ...deps })
  return async (path, input, method = 'POST') => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(input ?? {}))]), { method, url: `/pilot/${path}`, headers: { 'content-type': 'application/json' } })
    const res = { setHeader() {}, end(data) { this.body = JSON.parse(data) } }
    await handle(req, res)
    return [res.statusCode, res.body]
  }
}

test('pilot start requires a starter and returns its provisioning result', async () => {
  const input = { projectId: 'p', milestoneId: 'M1' }
  assert.equal((await api()('start', input))[1].code, 'pilot-goal-unavailable')
  assert.deepEqual(await api({ pilotStarter: { start: async args => ({ ...args, pilotId: 'run' }) } })('start', input), [202, { pilot: { ...input, pilotId: 'run' } }])
})

test('answer and plan approval update the stored pilot; resume restores or rearms, and abort keeps Git artifacts', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'pilot-routes-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' })
  git('init', '-qb', 'main')
  await writeFile(join(cwd, 'ROADMAP.md'), '# Roadmap: Demo\n\n## M1: Ship\n\n### M1.1: One\n- Done when: One works\n')
  git('add', '.')
  git('-c', 'user.email=test@example.test', '-c', 'user.name=Test', 'commit', '-qm', 'Base')
  const config = resolveConfig({})
  const calls = []
  let activation = 'armed'
  const service = createRoadmapService({ table: memoryTable(), pilots: memoryPilotsTable(), config, pilotPorts: {
    goals: {
      get: () => ({ id: 'goal', phase: 'active', activation }),
      pause: (...args) => calls.push(['pause', ...args]),
      resume: (...args) => { activation = 'armed'; calls.push(['resume', ...args]) },
      clear: (...args) => calls.push(['clear', ...args]),
    },
    sessions: { deliver: (_session, text) => calls.push(['deliver', text]) },
  } })
  const { view } = await service.status({ sessionId: 'observer', cwd })
  const { projectId } = view.project
  const sessionId = 'pilot-session'
  const branch = 'pilot/m1-ship'
  const run = await service.pilotCreateRow({ projectId, milestoneId: 'M1', milestoneTitle: 'Ship', taskIds: ['M1.1'], sessionId, goalId: 'goal', branch, worktree: cwd })
  const request = api({ service })
  const post = async (action, input) => {
    const [status, body] = await request(`runs/${run.id}/${action}`, input)
    assert.equal(status, 200, JSON.stringify(body))
    return body.pilot
  }
  await service.pilotAsk({ sessionId, cwd, question: 'Proceed?' })
  assert.equal((await request(`runs/${run.id}/resume`))[0], 409)
  assert.equal((await post('answer', { text: 'Yes' })).pendingQuestion.answer, 'Yes')
  await service.pilotSubmitSpec({ sessionId, cwd, spec: 'Spec' })
  await service.pilotSubmitPlan({ sessionId, cwd, plan: 'Plan' })
  assert.equal((await post('decide', { gate: 'plan', revision: 1, decision: 'approve' })).phase, 'implementing')
  assert.equal((await post('pause')).phase, 'paused')
  const resumed = await post('resume')
  assert.equal(resumed.phase, 'implementing')
  calls.length = 0
  activation = 'disarmed'
  const detail = `projects/${projectId}/milestones/M1`
  assert.equal((await request(detail, undefined, 'GET'))[1].pilot.goalDisarmed, true)
  assert.deepEqual(await post('resume'), resumed)
  assert.equal((await request(detail, undefined, 'GET'))[1].pilot.goalDisarmed, false)
  assert.deepEqual(await service.pilotGetById(run.id), resumed)
  assert.deepEqual(calls[0], ['resume', sessionId, 'goal'])
  assert.equal(calls[1][0], 'deliver')
  const aborted = await post('abort')
  assert.deepEqual([aborted.phase, aborted.branch, aborted.worktree], ['aborted', branch, cwd])
  assert.deepEqual(calls.at(-1), ['clear', sessionId, 'goal'])
  assert.deepEqual(await request(`projects/${projectId}`, undefined, 'GET'), [200, { active: [], pilots: [aborted], roster: null }])
  assert.deepEqual(await request(`projects/${projectId}/milestones/M1`, undefined, 'GET'), [200, { pilot: aborted }])
})

test('review approval passes consent to the merger and preserves its HTTP error', async () => {
  const input = { gate: 'review', decision: 'approve', confirmation: 'fresh' }
  const path = 'runs/run/decide'
  // Origin-mode projects merge through PR/MRs; the route must read the pilot's project.
  const local = { pilotGetById: async () => ({ projectId: 'p' }), forgeSyncModeOf: () => 'local' }
  assert.equal((await api({ service: local })(path, input))[0], 503)
  const approve = api({ service: local, pilotMerger: { async begin({ pilotId, confirmation }) {
    assert.equal(pilotId, 'run')
    if (confirmation !== 'fresh') throw fail('integration-confirmation-required', 'Stale consent')
    return { started: true }
  } } })
  assert.deepEqual(await approve(path, input), [202, { started: true }])
  const [status, body] = await approve(path, { ...input, confirmation: 'old' })
  assert.equal(status, 409)
  assert.equal(body.code, 'integration-confirmation-required')
})
