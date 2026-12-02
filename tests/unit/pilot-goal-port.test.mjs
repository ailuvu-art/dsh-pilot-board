import { test } from 'node:test'
import assert from 'node:assert/strict'

const load = async () => (await import('../../src/features/pilot/goal-port.mjs')).createGoalPort

function fixture(createGoalPort, { agent = { id: 'agent' }, error } = {}) {
  let goal
  const calls = []
  const mutate = (name, next) => (owner, ref) => {
    assert.equal(owner, agent)
    assert.deepEqual(ref, { id: goal.id, revision: goal.revision })
    calls.push(name)
    if (error) throw error
    goal = next ? { ...goal, ...next, revision: goal.revision + 1 } : undefined
    return goal
  }
  const deps = {
    sessionController: { async resolveAgent(id) { assert.equal(id, 's'); return 'error' in agent ? agent : { agent } } },
    goals: {
      get: () => goal,
      create(owner, input) {
        assert.equal(owner, agent)
        return goal = { ...input, id: 'g', revision: 1, phase: 'active', activation: 'armed' }
      },
      pause: mutate('pause', { phase: 'paused', activation: 'disarmed' }),
      resume: mutate('resume', { phase: 'active', activation: 'armed' }),
      complete: mutate('complete', { phase: 'complete', activation: 'disarmed' }),
      clear: mutate('clear'),
    },
  }
  return { port: createGoalPort({ get: key => deps[key] }), calls, deps }
}

const unavailable = { code: 'pilot-goal-unavailable', status: 503 }

test('goal service and resolvable session are required', async () => {
  const { port, deps } = fixture(await load(), { agent: { error: 'missing' } })
  assert.equal(port.available(), true)
  assert.equal(await port.get('s'), null)
  assert.equal(await port.pause('s'), null)
  await assert.rejects(port.create('s', { objective: 'work' }), unavailable)
  deps.sessionController = {}
  assert.equal(port.available(), false)
  deps.sessionController = { resolveAgent() {} }
  delete deps.goals
  assert.equal(port.available(), false)
})

test('goal mutations use a fresh revision and skip duplicates or mismatched IDs', async () => {
  const { port, calls } = fixture(await load())
  const initial = await port.create('s', { objective: 'work', maxGoalRounds: 25 })
  assert.equal(initial.maxGoalRounds, 25)
  assert.equal(await port.get('s'), initial)
  assert.equal(await port.resume('s', 'g'), initial)
  assert.equal(await port.pause('s', 'other'), null)
  await port.clear('s', 'other')
  initial.activation = 'disarmed'
  assert.equal((await port.resume('s')).activation, 'armed')
  const paused = await port.pause('s', 'g')
  assert.equal(await port.pause('s'), paused)
  assert.equal((await port.resume('s')).activation, 'armed')
  const complete = await port.complete('s')
  assert.equal(await port.complete('s'), complete)
  assert.equal(await port.pause('s'), complete)
  assert.equal(await port.clear('s'), undefined)
  assert.equal(await port.clear('s'), undefined)
  assert.equal(await port.complete('s'), null)
  assert.deepEqual(calls, ['resume', 'pause', 'resume', 'complete', 'clear'])
})

test('goal errors retain the DSH code and message in a board 503', async () => {
  const createGoalPort = await load()
  for (const code of ['GOAL_ALREADY_EXISTS', 'GOAL_NOT_FOUND', 'GOAL_INVALID_TRANSITION', 'GOAL_STALE_REVISION']) {
    const error = Object.assign(new Error('Goal budget exhausted'), { code })
    const { port, deps } = fixture(createGoalPort, { error })
    const goal = await port.create('s', { objective: 'work' })
    goal.phase = 'blocked'
    if (code === 'GOAL_ALREADY_EXISTS') deps.goals.create = () => { throw error }
    await assert.rejects(code === 'GOAL_ALREADY_EXISTS' ? port.create('s', {}) : port.resume('s'), {
      ...unavailable, message: new RegExp(`${code}.*Goal budget exhausted`),
    })
  }
})
