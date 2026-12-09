import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { STATES, fold, applyCommand, capEvents, activeClaimOf } from '../../src/core/ledger.mjs'
import { RoadmapError } from '../../src/core/errors.mjs'

// --- helpers ---------------------------------------------------------------

/** Command context that knows every task and its dependencies. */
const ctx = (depends = {}, sessions = []) => ({
  taskExists: (id) => id in depends || true,
  dependsOf: (id) => depends[id] ?? [],
  sessionExists: (id) => sessions.includes(id),
})

let clock = 1_000
const at = () => clock++

const cmd = (kind, actor, taskId = 'M1.1', extra = {}) => ({ kind, actor, taskId, at: at(), ...extra })

const agentClaim = (sessionId, taskId = 'M1.1', extra = {}) =>
  ({ kind: 'claim', actor: 'agent', taskId, sessionId, worktree: '/wt/' + sessionId, branch: 'feat/x', at: at(), ...extra })

/** Build a ledger by applying commands in order. */
function ledger(cmds, context = ctx()) {
  const events = []
  for (const c of cmds) events.push(applyCommand(events, c, context))
  return events
}

function throwsCode(fn, code) {
  let caught
  try {
    fn()
  } catch (err) {
    caught = err
  }
  assert.ok(caught, `expected a RoadmapError(${code}), nothing was thrown`)
  assert.ok(caught instanceof RoadmapError, `expected RoadmapError, got ${caught?.name}: ${caught?.message}`)
  assert.equal(caught.code, code, `expected code ${code}, got ${caught.code}: ${caught.message}`)
}

const statusOf = (events, taskId = 'M1.1') => fold(events).get(taskId)?.status ?? 'todo'
const stateOf = (events, taskId = 'M1.1') => fold(events).get(taskId)

/** A task sitting in `review`, claimed by `agent-1`. */
const reviewed = () =>
  ledger([agentClaim('agent-1'), cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'done: spec' })])

/** A task held by `agent-1` (in_progress). */
const inProgress = () => ledger([agentClaim('agent-1')])
/** A task held by `agent-1` and blocked. */
const blocked = () => ledger([agentClaim('agent-1'), cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'stuck' })])
/** A task released back to `todo`. */
const released = () => [...inProgress(), applyCommand(inProgress(), cmd('release', 'human'), ctx())]
/** A task approved to `done`. */
const done = () => [...reviewed(), applyCommand(reviewed(), cmd('approve', 'human'), ctx())]

// --- STATES ----------------------------------------------------------------

describe('STATES', () => {
  test('matches SPEC §5 exactly and is immutable', () => {
    assert.deepEqual([...STATES], ['todo', 'in_progress', 'blocked', 'review', 'done'])
    assert.throws(() => STATES.push('x'), TypeError)
  })
})

// --- SPEC §5 transition rows ----------------------------------------------

describe('SPEC §5 transitions', () => {
  test('[*] -> todo for a task with no events', () => {
    assert.equal(fold([]).size, 0)
    assert.equal(statusOf([]), 'todo')
  })

  test('todo -> in_progress: claim (agent)', () => {
    const ev = applyCommand([], agentClaim('agent-1'), ctx())
    assert.equal(ev.seq, 1)
    assert.deepEqual(ev, {
      seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent',
      at: ev.at, sessionId: 'agent-1', worktree: '/wt/agent-1', branch: 'feat/x',
    })
    const s = fold([ev]).get('M1.1')
    assert.equal(s.status, 'in_progress')
    assert.deepEqual(s.claim, { sessionId: 'agent-1', worktree: '/wt/agent-1', branch: 'feat/x', at: ev.at })
    assert.equal(s.lastClaimant, 'agent-1')
  })

  test('a local claim clears the provenance of a hydrated synced claim', () => {
    const synced = { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 'synced:M1.1', synced: true, branch: 'task/remote', at: at() }
    const released = { seq: 2, taskId: 'M1.1', kind: 'release', actor: 'human', at: at() }
    const s = fold([synced, released, { ...agentClaim('agent-1'), seq: 3 }]).get('M1.1')
    assert.equal(s.claim.sessionId, 'agent-1')
    assert.equal('synced' in s, false)
  })

  test('in_progress -> review: submit (agent)', () => {
    const events = ledger([agentClaim('agent-1'), cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'ready for review' })])
    const s = stateOf(events)
    assert.equal(s.status, 'review')
    assert.equal(s.lastSummary, 'ready for review')
    assert.equal(s.claim.sessionId, 'agent-1', 'claim is kept through review')
  })

  test('in_progress -> blocked: block (agent)', () => {
    const events = ledger([agentClaim('agent-1'), cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'waiting on CI' })])
    assert.equal(statusOf(events), 'blocked')
    assert.equal(stateOf(events).claim.sessionId, 'agent-1')
    assert.equal(events.at(-1).text, 'waiting on CI')
  })

  test('blocked -> in_progress: unblock (agent)', () => {
    const events = ledger([
      agentClaim('agent-1'),
      cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'waiting' }),
      cmd('unblock', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'CI green' }),
    ])
    assert.equal(statusOf(events), 'in_progress')
    assert.equal(events.at(-1).text, 'CI green')
  })

  test('review -> done: approve (human)', () => {
    const events = [...reviewed(), cmd('approve', 'human')]
    const sLedger = applyCommand(reviewed(), cmd('approve', 'human'), ctx())
    const all = [...reviewed(), sLedger]
    const s = stateOf(all)
    assert.equal(s.status, 'done')
    assert.equal(s.claim, null, 'approve clears the claim')
    assert.equal(events.length, 3)
  })

  test('review -> in_progress: feedback (human), claim and text kept', () => {
    const base = reviewed()
    const ev = applyCommand(base, cmd('feedback', 'human', 'M1.1', { text: 'add tests' }), ctx())
    const s = stateOf([...base, ev])
    assert.equal(s.status, 'in_progress')
    assert.equal(s.lastFeedback, 'add tests')
    assert.equal(s.claim.sessionId, 'agent-1', 'feedback keeps the claim')
  })

  for (const startKind of ['in_progress', 'blocked', 'review']) {
    test(`${startKind} -> todo: release (human)`, () => {
      const base =
        startKind === 'review'
          ? reviewed()
          : ledger([
              agentClaim('agent-1'),
              ...(startKind === 'blocked' ? [cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'stuck' })] : []),
            ])
      assert.equal(stateOf(base).status, startKind)
      const ev = applyCommand(base, cmd('release', 'human', 'M1.1', { text: 'taken back' }), ctx())
      const s = stateOf([...base, ev])
      assert.equal(s.status, 'todo')
      assert.equal(s.claim, null)
      assert.equal(ev.text, 'taken back')
    })
  }

  for (const startKind of ['in_progress', 'blocked']) {
    test(`${startKind} -> todo: auto-release (system) with cause`, () => {
      const base = ledger([
        agentClaim('agent-1'),
        ...(startKind === 'blocked' ? [cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'stuck' })] : []),
      ])
      const ev = applyCommand(base, cmd('release', 'system', 'M1.1', { text: 'turn ended with error' }), ctx())
      assert.equal(ev.actor, 'system')
      assert.equal(ev.text, 'turn ended with error')
      const s = stateOf([...base, ev])
      assert.equal(s.status, 'todo')
      assert.equal(s.claim, null)
    })
  }

  test('done -> in_progress: reopen (human) reassigned to the last claimant', () => {
    const base = [...reviewed(), applyCommand(reviewed(), cmd('approve', 'human'), ctx())]
    assert.equal(statusOf(base), 'done')
    const ev = applyCommand(base, cmd('reopen', 'human'), ctx({}, ['agent-1']))
    assert.equal(ev.sessionId, 'agent-1', 'reassignment is encoded as sessionId on the event')
    const s = stateOf([...base, ev])
    assert.equal(s.status, 'in_progress')
    assert.deepEqual(s.claim, { sessionId: 'agent-1', worktree: '/wt/agent-1', branch: 'feat/x', at: ev.at })
    assert.equal(s.lastClaimant, 'agent-1')
  })

  test('done -> todo: reopen (human) when the session is gone', () => {
    const base = [...reviewed(), applyCommand(reviewed(), cmd('approve', 'human'), ctx())]
    const ev = applyCommand(base, cmd('reopen', 'human'), ctx({}, ['someone-else']))
    assert.equal(ev.sessionId, undefined)
    const s = stateOf([...base, ev])
    assert.equal(s.status, 'todo')
    assert.equal(s.claim, null)
  })

  test('reopen falls back to todo when the claimant holds another active claim', () => {
    const base = ledger([
      agentClaim('agent-1', 'M1.1'),
      cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's1' }),
      cmd('approve', 'human', 'M1.1'),
      agentClaim('agent-1', 'M2.1'),
    ])
    assert.equal(statusOf(base, 'M1.1'), 'done')
    const ev = applyCommand(base, cmd('reopen', 'human', 'M1.1'), ctx({}, ['agent-1']))
    assert.equal(ev.sessionId, undefined)
    assert.equal(statusOf([...base, ev], 'M1.1'), 'todo')
  })

  test('reopen returns todo when no sessionExists checker is supplied', () => {
    const base = [...reviewed(), applyCommand(reviewed(), cmd('approve', 'human'), ctx())]
    const ev = applyCommand(base, cmd('reopen', 'human'), { taskExists: () => true })
    assert.equal(ev.sessionId, undefined)
    assert.equal(statusOf([...base, ev]), 'todo')
  })

  test('full lifecycle todo -> done -> reopened -> done', () => {
    const context = ctx({}, ['agent-1'])
    const events = ledger(
      [
        agentClaim('agent-1'),
        cmd('note', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'progress' }),
        cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'v1' }),
        cmd('feedback', 'human', 'M1.1', { text: 'more' }),
        cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'v2' }),
        cmd('approve', 'human', 'M1.1'),
        cmd('reopen', 'human', 'M1.1'),
        cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'v3' }),
        cmd('approve', 'human', 'M1.1'),
      ],
      context,
    )
    assert.deepEqual(events.map((e) => e.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9])
    const s = stateOf(events)
    assert.equal(s.status, 'done')
    assert.equal(s.lastSummary, 'v3')
    assert.equal(s.lastFeedback, 'more')
    assert.equal(s.events.length, 9)
  })

  test('note is allowed in in_progress, blocked and review and changes no status', () => {
    const active = {
      in_progress: ledger([agentClaim('agent-1')]),
      blocked: ledger([agentClaim('agent-1'), cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'r' })]),
      review: reviewed(),
    }
    for (const [expected, events] of Object.entries(active)) {
      assert.equal(statusOf(events), expected)
      const ev = applyCommand(events, cmd('note', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'n' }), ctx())
      assert.equal(ev.kind, 'note')
      assert.equal(stateOf([...events, ev]).status, expected, `note keeps status ${expected}`)
    }
    // Not allowed from todo or done.
    throwsCode(() => applyCommand([], cmd('note', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'n' }), ctx()), 'invalid-transition')
    throwsCode(() => applyCommand(done(), cmd('note', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'n' }), ctx()), 'invalid-transition')
  })
})

// --- error codes -----------------------------------------------------------

describe('error codes', () => {
  test('unknown-task', () => {
    const context = { taskExists: (id) => id !== 'M9.9', dependsOf: () => [] }
    throwsCode(() => applyCommand([], agentClaim('agent-1', 'M9.9'), context), 'unknown-task')
    throwsCode(() => applyCommand([], cmd('approve', 'human', 'M9.9'), context), 'unknown-task')
  })

  test('already-claimed for in_progress, blocked and review', () => {
    const p = [agentClaim('agent-1')]
    throwsCode(() => applyCommand(p, agentClaim('agent-2'), ctx()), 'already-claimed')
    throwsCode(() => applyCommand(ledger([...p, cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'r' })]), agentClaim('agent-2'), ctx()), 'already-claimed')
    throwsCode(() => applyCommand(reviewed(), agentClaim('agent-1'), ctx()), 'already-claimed')
  })

  test('dependencies-open lists the open dependencies', () => {
    const context = ctx({ 'M1.2': ['M1.1'] })
    // The dependency is still todo.
    throwsCode(() => applyCommand([], agentClaim('agent-1', 'M1.2'), context), 'dependencies-open')
    // The dependency is in progress (or review) but not done.
    throwsCode(() => applyCommand(ledger([agentClaim('agent-1', 'M1.1')], context), agentClaim('agent-2', 'M1.2'), context), 'dependencies-open')
    throwsCode(() => applyCommand(reviewed(), agentClaim('agent-2', 'M1.2'), context), 'dependencies-open')
    // The error names the open dependency.
    try {
      applyCommand([], agentClaim('agent-1', 'M1.2'), context)
    } catch (err) {
      assert.match(err.message, /M1\.1/)
    }
    const contextOk = ctx({ 'M1.2': ['M1.1'] }, ['agent-1'])
    const depsDone = ledger(
      [agentClaim('agent-1', 'M1.1'), cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's' }), cmd('approve', 'human', 'M1.1')],
      contextOk,
    )
    const claimed = applyCommand(depsDone, agentClaim('agent-2', 'M1.2'), contextOk)
    assert.equal(stateOf([...depsDone, claimed], 'M1.2').status, 'in_progress', 'precondition holds when deps are done')
  })

  test('dependencies-open only checks open deps: all done -> claim succeeds', () => {
    const context = ctx({ 'M1.2': ['M1.1'] })
    const deps = ledger(
      [agentClaim('agent-1', 'M1.1'), cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's' }), cmd('approve', 'human', 'M1.1')],
      context,
    )
    const ev = applyCommand(deps, agentClaim('agent-2', 'M1.2'), context)
    assert.equal(ev.kind, 'claim')
    assert.equal(ev.seq, 4)
  })

  test('session-has-claim: one active claim per session', () => {
    for (const extra of [[], [cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'r' })]]) {
      const events = ledger([agentClaim('agent-1'), ...extra])
      throwsCode(
        () => applyCommand(events, agentClaim('agent-1', 'M2.1'), ctx({ 'M2.1': [] })),
        'session-has-claim',
      )
    }
    throwsCode(() => applyCommand(reviewed(), agentClaim('agent-1', 'M2.1'), ctx()), 'session-has-claim')
    // After release the session is free again.
    const released = [...reviewed(), applyCommand(reviewed(), cmd('release', 'human'), ctx())]
    assert.equal(applyCommand(released, agentClaim('agent-1', 'M1.1'), ctx()).kind, 'claim')
  })

  test('not-claim-holder for agent events from another session', () => {
    const events = inProgress()
    for (const [kind, text] of [['submit', 's'], ['block', 'r'], ['note', 'n']]) {
      throwsCode(() => applyCommand(events, cmd(kind, 'agent', 'M1.1', { sessionId: 'agent-2', text }), ctx()), 'not-claim-holder')
    }
    throwsCode(() => applyCommand(blocked(), cmd('unblock', 'agent', 'M1.1', { sessionId: 'agent-2', text: 'u' }), ctx()), 'not-claim-holder')
    throwsCode(() => applyCommand(reviewed(), cmd('note', 'agent', 'M1.1', { sessionId: 'agent-2', text: 'n' }), ctx()), 'not-claim-holder')
    // The holder still can.
    assert.equal(applyCommand(blocked(), cmd('unblock', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'u' }), ctx()).kind, 'unblock')
  })

  test('invalid-transition', () => {
    const cases = [
      [[], cmd('approve', 'human')],
      [[], cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's' })],
      [[], cmd('release', 'human')],
      [[], cmd('reopen', 'human')],
      [[], cmd('feedback', 'human', 'M1.1', { text: 'f' })],
      [released(), cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's' })],
      [released(), cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'r' })],
      [released(), cmd('unblock', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'u' })],
      [ledger([agentClaim('agent-1')]), cmd('unblock', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'u' })],
      [ledger([agentClaim('agent-1')]), cmd('approve', 'human')],
      [ledger([agentClaim('agent-1')]), cmd('feedback', 'human', 'M1.1', { text: 'f' })],
      [reviewed(), cmd('reopen', 'human')],
      [reviewed(), cmd('release', 'system', 'M1.1', { text: 'cause' })],
      [done(), cmd('release', 'human')],
      [done(), cmd('reopen', 'system')],
      [ledger([agentClaim('agent-1')]), cmd('claim', 'human', 'M1.1', { sessionId: 'agent-1' })],
      [[], { kind: 'bogus', actor: 'human', taskId: 'M1.1', at: 1 }],
      [[], cmd('approve', 'robot', 'M1.1')],
      [[], { kind: 'claim', actor: 'agent', taskId: 'M1.1', sessionId: 'agent-1' }],
    ]
    for (const [events, c] of cases) throwsCode(() => applyCommand(events, c, ctx({}, ['agent-1'])), 'invalid-transition')
    // A command without taskId cannot be matched to a task.
    throwsCode(() => applyCommand([], { kind: 'approve', actor: 'human', at: 1 }, { taskExists: () => true }), 'unknown-task')
    throwsCode(() => applyCommand([], { kind: 'claim', actor: 'agent', at: 1, sessionId: 'agent-1' }, { taskExists: () => true }), 'unknown-task')
  })

  test('invalid-transition for missing required text', () => {
    const base = ledger([agentClaim('agent-1')])
    throwsCode(() => applyCommand(base, cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1' }), ctx()), 'invalid-transition')
    throwsCode(() => applyCommand(base, cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: '   ' }), ctx()), 'invalid-transition')
    throwsCode(() => applyCommand(base, cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1' }), ctx()), 'invalid-transition')
    throwsCode(() => applyCommand(reviewed(), cmd('feedback', 'human', 'M1.1', { text: '' }), ctx()), 'invalid-transition')
    throwsCode(() => applyCommand(reviewed(), cmd('feedback', 'human'), ctx()), 'invalid-transition')
  })

  test('invalid-transition when at is missing', () => {
    throwsCode(() => applyCommand([], { kind: 'claim', actor: 'agent', taskId: 'M1.1', sessionId: 'a' }, ctx()), 'invalid-transition')
  })
})

// --- actor restrictions ----------------------------------------------------

describe('actor restrictions', () => {
  test('agents can never reach done', () => {
    // No agent command kind produces `done`, whatever the state.
    for (const kind of ['claim', 'note', 'submit', 'block', 'unblock', 'approve', 'feedback', 'release', 'reopen', 'integrate']) {
      for (const events of [[], inProgress(), reviewed(), blocked()]) {
        const c = { kind, actor: 'agent', taskId: 'M1.1', sessionId: 'agent-1', text: 'x', at: at() }
        try {
          const ev = applyCommand(events, c, ctx({}, ['agent-1']))
          const status = stateOf([...events, ev]).status
          assert.notEqual(status, 'done', `agent ${kind} must not reach done`)
        } catch (err) {
          // Refusals that leave the task in place are equally acceptable.
          assert.ok(
            ['invalid-transition', 'already-claimed', 'not-claim-holder'].includes(err.code),
            `agent ${kind}: unexpected ${err.code}`,
          )
          assert.notEqual(statusOf(events), 'done')
        }
      }
    }
    throwsCode(() => applyCommand(reviewed(), cmd('approve', 'agent', 'M1.1', { sessionId: 'agent-1' }), ctx()), 'invalid-transition')
    throwsCode(() => applyCommand(reviewed(), cmd('release', 'agent', 'M1.1', { sessionId: 'agent-1' }), ctx()), 'invalid-transition')
    throwsCode(() => applyCommand(inProgress(), cmd('reopen', 'agent', 'M1.1', { sessionId: 'agent-1' }), ctx()), 'invalid-transition')
  })

  test('agents may only claim/note/submit/block/unblock (human-only kinds rejected)', () => {
    const base = reviewed()
    for (const kind of ['approve', 'feedback', 'release', 'reopen', 'integrate']) {
      throwsCode(() => applyCommand(base, cmd(kind, 'agent', 'M1.1', { sessionId: 'agent-1', text: 'x' }), ctx()), 'invalid-transition')
    }
    // Human cannot use the agent commands.
    for (const kind of ['claim', 'note', 'submit', 'block', 'unblock']) {
      throwsCode(() => applyCommand(inProgress(), cmd(kind, 'human', 'M1.1', { text: 'x' }), ctx()), 'invalid-transition')
    }
  })

  test('system may only release, and never from review', () => {
    throwsCode(() => applyCommand(inProgress(), cmd('claim', 'system', 'M1.1'), ctx()), 'invalid-transition')
    throwsCode(() => applyCommand(reviewed(), cmd('approve', 'system'), ctx()), 'invalid-transition')
    throwsCode(() => applyCommand(reviewed(), cmd('feedback', 'system', 'M1.1', { text: 'f' }), ctx()), 'invalid-transition')
    throwsCode(() => applyCommand([], cmd('reopen', 'system'), ctx()), 'invalid-transition')
    throwsCode(() => applyCommand(reviewed(), cmd('release', 'system', 'M1.1', { text: 'error' }), ctx()), 'invalid-transition')
    assert.equal(statusOf([...blocked(), applyCommand(blocked(), cmd('release', 'system', 'M1.1', { text: 'archived' }), ctx())]), 'todo')
  })

  test('system release requires a text cause; human release does not', () => {
    throwsCode(() => applyCommand(inProgress(), cmd('release', 'system', 'M1.1'), ctx()), 'invalid-transition')
    throwsCode(() => applyCommand(inProgress(), cmd('release', 'system', 'M1.1', { text: '  ' }), ctx()), 'invalid-transition')
    const ev = applyCommand(inProgress(), cmd('release', 'human'), ctx())
    assert.equal(ev.kind, 'release')
    assert.equal(ev.text, undefined)
  })

  test('agent commands require a sessionId', () => {
    throwsCode(() => applyCommand([], { kind: 'claim', actor: 'agent', taskId: 'M1.1', at: at() }, ctx()), 'invalid-transition')
  })
})

// --- fold ------------------------------------------------------------------

describe('fold', () => {
  test('replays a human reopen from a checkpoint without mutating it', () => {
    const history = [...reviewed()]
    history.push(applyCommand(history, cmd('approve', 'human')))
    const taskId = 'M1.1'
    const checkpoints = [{ taskId, state: { ...stateOf(history), events: [] } }]
    const original = structuredClone(checkpoints)
    const reopen = applyCommand(history, cmd('reopen', 'human'), ctx({}, ['agent-1']))
    const full = stateOf([...history, reopen])

    assert.deepEqual(fold([reopen], checkpoints).get(taskId), {
      ...full,
      events: full.events.slice(history.length),
    })
    assert.deepEqual(checkpoints, original)
  })

  test('groups by task, keeps timeline order and records updatedAt', () => {
    const events = ledger([
      agentClaim('agent-1', 'M1.1'),
      agentClaim('agent-2', 'M2.1'),
      cmd('note', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'n' }),
    ])
    const states = fold(events)
    assert.deepEqual([...states.keys()], ['M1.1', 'M2.1'])
    const p1 = states.get('M1.1')
    assert.equal(p1.events.length, 2)
    assert.deepEqual(p1.events.map((e) => e.seq), [1, 3])
    assert.equal(p1.updatedAt, events[2].at)
    assert.equal(states.get('M2.1').claim.sessionId, 'agent-2')
    assert.equal(states.get('M2.1').status, 'in_progress')
  })

  test('is ordered by seq, not by array position', () => {
    const events = ledger([agentClaim('agent-1'), cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's' })])
    const shuffled = [events[1], events[0]]
    assert.equal(fold(shuffled).get('M1.1').status, 'review')
  })

  test('default fields of an unseen state', () => {
    const s = fold([{ seq: 1, taskId: 'M1.1', kind: 'note', actor: 'human', at: 5 }]).get('M1.1')
    assert.deepEqual(
      { status: s.status, claim: s.claim, lastSummary: s.lastSummary, lastFeedback: s.lastFeedback, lastClaimant: s.lastClaimant },
      { status: 'todo', claim: null, lastSummary: null, lastFeedback: null, lastClaimant: null },
    )
    assert.equal(s.updatedAt, 0)
  })

  test('ignores events that do not apply to the state but keeps them in the timeline', () => {
    const events = [
      { seq: 1, taskId: 'M1.1', kind: 'submit', actor: 'agent', sessionId: 'a', text: 's', at: 1 },
      { seq: 2, taskId: 'M1.1', kind: 'bogus-kind', actor: 'agent', sessionId: 'a', at: 2 },
      { seq: 3, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 'b', at: 3 },
    ]
    const s = fold(events).get('M1.1')
    assert.equal(s.status, 'in_progress')
    assert.equal(s.claim.sessionId, 'b')
    assert.equal(s.events.length, 3)
  })

  test('ignores an agent approve: never reaches done, event kept in the timeline', () => {
    const base = reviewed()
    const forged = { seq: base.length + 1, taskId: 'M1.1', kind: 'approve', actor: 'agent', sessionId: 'agent-1', at: at() }
    const s = stateOf([...base, forged])
    assert.equal(s.status, 'review', 'agent approve cannot move a task to done')
    assert.equal(s.claim.sessionId, 'agent-1')
    assert.equal(s.events.length, base.length + 1)
    assert.equal(s.events.at(-1), forged)
  })

  test('ignores a system release from review', () => {
    const base = reviewed()
    const forged = { seq: base.length + 1, taskId: 'M1.1', kind: 'release', actor: 'system', text: 'error', at: at() }
    const s = stateOf([...base, forged])
    assert.equal(s.status, 'review')
    assert.equal(s.claim.sessionId, 'agent-1')
    assert.equal(s.events.at(-1), forged)
    // ...but the same event in in_progress / blocked is applied.
    for (const events of [inProgress(), blocked()]) {
      const ev = { seq: events.length + 1, taskId: 'M1.1', kind: 'release', actor: 'system', text: 'archived', at: 9_999 }
      assert.equal(statusOf([...events, ev]), 'todo')
    }
  })

  test('ignores agent events from a session that does not hold the claim', () => {
    const base = inProgress()
    for (const [kind, text] of [['note', 'n'], ['submit', 's'], ['block', 'r'], ['unblock', 'u']]) {
      const forged = { seq: base.length + 1, taskId: 'M1.1', kind, actor: 'agent', sessionId: 'agent-2', text, at: 9_999 }
      const s = stateOf([...base, forged])
      assert.equal(s.status, 'in_progress', `${kind} from a non-holder is ignored`)
      assert.equal(s.claim.sessionId, 'agent-1')
      assert.equal(s.updatedAt, base[0].at, `${kind} from a non-holder does not touch updatedAt`)
      assert.equal(s.events.at(-1), forged, 'event stays in the timeline')
    }
    // An agent event without a sessionId is ignored too.
    const anonymous = { seq: base.length + 1, taskId: 'M1.1', kind: 'submit', actor: 'agent', text: 's', at: 9_999 }
    assert.equal(statusOf([...base, anonymous]), 'in_progress')
  })

  test('ignores a human doing an agent command and a system doing anything but release', () => {
    const base = inProgress()
    const forged = [
      { seq: base.length + 1, taskId: 'M1.1', kind: 'submit', actor: 'human', text: 's', at: 9_999 },
      { seq: base.length + 2, taskId: 'M1.1', kind: 'approve', actor: 'system', at: 9_999 },
      { seq: base.length + 3, taskId: 'M1.1', kind: 'bogus-kind', actor: 'human', at: 9_999 },
    ]
    const s = stateOf([...base, ...forged])
    assert.equal(s.status, 'in_progress')
    assert.equal(s.events.length, base.length + 3)
  })

  test('lastClaimant survives release/approve; lastFeedback survives later submits', () => {
    const context = ctx({}, ['agent-1'])
    const events = ledger(
      [
        agentClaim('agent-1'),
        cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's1' }),
        cmd('feedback', 'human', 'M1.1', { text: 'tighten it' }),
        cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's2' }),
        cmd('approve', 'human', 'M1.1'),
      ],
      context,
    )
    const s = stateOf(events)
    assert.equal(s.status, 'done')
    assert.equal(s.lastClaimant, 'agent-1')
    assert.equal(s.lastFeedback, 'tighten it')
    assert.equal(s.lastSummary, 's2')
  })

  test('does not mutate its input', () => {
    const events = ledger([agentClaim('agent-1'), cmd('note', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'n' })])
    const copy = structuredClone(events)
    fold([events[1], events[0]])
    fold(events)
    assert.deepEqual(events, copy)
  })

  test('tolerates junk input', () => {
    assert.equal(fold(undefined).size, 0)
    assert.equal(fold([null, {}, { taskId: '' }]).size, 0)
  })
})

// --- applyCommand sequencing ----------------------------------------------

describe('applyCommand', () => {
  test('reopens a checkpoint-only task and honors the sequence floor', () => {
    const checkpoints = [{ taskId: 'M1.1', state: { ...stateOf(done()), events: [] } }]
    const context = { ...ctx({}, ['agent-1']), checkpoints, sequenceFloor: 12 }
    const reopen = applyCommand([], cmd('reopen', 'human'), context)
    assert.equal(reopen.sessionId, 'agent-1')
    assert.equal(reopen.seq, 13)
    const submit = cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'revised' })
    assert.equal(applyCommand([reopen], submit, context).seq, 14)
  })

  test('seq = last seq + 1, or 1 for an empty ledger', () => {
    let events = []
    const first = applyCommand(events, agentClaim('agent-1'), ctx())
    assert.equal(first.seq, 1)
    events = [first]
    assert.equal(applyCommand(events, cmd('note', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'n' }), ctx()).seq, 2)
    // Unordered input: seq follows the max.
    assert.equal(applyCommand([{ seq: 7, taskId: 'M1.1', kind: 'bogus-kind', actor: 'human', at: 1 }], agentClaim('a'), ctx()).seq, 8)
  })

  test('does not mutate the ledger or the command', () => {
    const events = ledger([agentClaim('agent-1')])
    const copy = structuredClone(events)
    const c = cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's' })
    const cCopy = structuredClone(c)
    const ev = applyCommand(events, c, ctx())
    assert.deepEqual(events, copy)
    assert.deepEqual(c, cCopy)
    assert.equal(events.length, 1)
    assert.ok(ev)
  })

  test('every agent event carries the validated sessionId, worktree and branch', () => {
    const worktree = '/wt/agent-1'
    const branch = 'feat/ledger'
    let events = []
    const push = (c) => {
      events.push(applyCommand(events, c, ctx()))
      return events.at(-1)
    }
    const base = { sessionId: 'agent-1', worktree, branch }
    const all = [
      push({ kind: 'claim', actor: 'agent', taskId: 'M1.1', at: at(), ...base }),
      push({ kind: 'note', actor: 'agent', taskId: 'M1.1', at: at(), ...base, text: 'n' }),
      push({ kind: 'block', actor: 'agent', taskId: 'M1.1', at: at(), ...base, text: 'r' }),
      push({ kind: 'unblock', actor: 'agent', taskId: 'M1.1', at: at(), ...base, text: 'u' }),
      push({ kind: 'submit', actor: 'agent', taskId: 'M1.1', at: at(), ...base, text: 's' }),
    ]
    assert.deepEqual(all.map((e) => e.kind), ['claim', 'note', 'block', 'unblock', 'submit'])
    for (const ev of all) {
      assert.equal(ev.sessionId, 'agent-1', `${ev.kind} carries sessionId`)
      assert.equal(ev.worktree, worktree, `${ev.kind} carries worktree`)
      assert.equal(ev.branch, branch, `${ev.kind} carries branch`)
    }
    const s = stateOf(events)
    assert.equal(s.status, 'review')
    assert.deepEqual(s.claim, { sessionId: 'agent-1', worktree, branch, at: all[0].at })
    assert.ok(s.events.every((e) => e.sessionId === 'agent-1'))
    // worktree/branch are optional but recorded when supplied.
    const noMeta = applyCommand([], { kind: 'claim', actor: 'agent', taskId: 'M2.1', sessionId: 'agent-2', at: at() }, ctx())
    assert.equal(noMeta.sessionId, 'agent-2')
    assert.equal(noMeta.worktree, undefined)
    assert.equal(noMeta.branch, undefined)
  })

  test('errors are RoadmapError instances with a status', () => {    try {
      applyCommand([], cmd('approve', 'human'), ctx())
      assert.fail('expected throw')
    } catch (err) {
      assert.ok(err instanceof RoadmapError)
      assert.equal(err.code, 'invalid-transition')
      assert.equal(err.status, 409)
    }
  })
})

// --- capEvents -------------------------------------------------------------

describe('capEvents', () => {
  const make = (kinds) =>
    kinds.map((kind, i) => ({ seq: i + 1, taskId: 'M1.1', kind, actor: kind === 'note' ? 'agent' : 'human', at: 100 + i }))

  test('no-op when under the cap; copies the array', () => {
    const events = make(['claim', 'note'])
    const out = capEvents(events, 5)
    assert.deepEqual(out, events)
    assert.notEqual(out, events)
  })

  test('drops only the oldest notes', () => {
    const events = make(['note', 'claim', 'note', 'submit', 'note'])
    const out = capEvents(events, 3)
    assert.deepEqual(out.map((e) => e.kind), ['claim', 'submit', 'note'])
    assert.deepEqual(out.map((e) => e.seq), [2, 4, 5], 'seq is never renumbered')
  })

  test('never drops transition events: the cap is soft and may stay above max', () => {
    const events = make(['note', 'claim', 'note', 'submit', 'note'])
    const out = capEvents(events, 1)
    assert.deepEqual(out.map((e) => e.kind), ['claim', 'submit'], 'notes all gone, transitions all kept')
    assert.deepEqual(out.map((e) => e.seq), [2, 4])
    assert.ok(out.length > 1, 'result exceeds max because only transitions remain')

    const noNotes = make(['claim', 'submit', 'approve', 'reopen'])
    assert.deepEqual(capEvents(noNotes, 2), noNotes, 'nothing to drop')

    const many = make(['claim', 'submit', 'approve', 'note', 'reopen', 'note'])
    assert.deepEqual(capEvents(many, 4).map((e) => e.kind), ['claim', 'submit', 'approve', 'reopen'])
  })

  test('never renumbers seq and preserves order', () => {
    const events = make(['claim', 'note', 'note', 'submit'])
    const out = capEvents(events, 2)
    assert.deepEqual(out, [events[0], events[3]])
  })

  test('edges: max 0 keeps transitions, empty input', () => {
    assert.deepEqual(capEvents(make(['note', 'claim']), 0), [make(['note', 'claim'])[1]])
    assert.deepEqual(capEvents([], 0), [])
    assert.deepEqual(capEvents(undefined, 3), [])
  })

  const histories = {
    'claim -> submit -> approve': (context) =>
      ledger([agentClaim('agent-1'), cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's' }), cmd('approve', 'human')], context),
    'claim -> block -> unblock -> submit': (context) =>
      ledger(
        [
          agentClaim('agent-1'),
          cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'r' }),
          cmd('unblock', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'u' }),
          cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's' }),
        ],
        context,
      ),
    'review -> feedback -> submit -> approve': (context) =>
      ledger(
        [
          agentClaim('agent-1'),
          cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's1' }),
          cmd('feedback', 'human', 'M1.1', { text: 'more' }),
          cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's2' }),
          cmd('approve', 'human', 'M1.1'),
        ],
        context,
      ),
    'claim -> release -> claim -> submit': (context) =>
      ledger(
        [
          agentClaim('agent-1'),
          cmd('release', 'human'),
          agentClaim('agent-2'),
          cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-2', text: 's' }),
        ],
        context,
      ),
    'done -> reopen -> submit': (context) =>
      ledger(
        [
          agentClaim('agent-1'),
          cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's' }),
          cmd('approve', 'human'),
          cmd('reopen', 'human'),
          cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's2' }),
        ],
        ctx({}, ['agent-1']),
      ),
  }

  for (const [name, build] of Object.entries(histories)) {
    test(`fold(capEvents(x, max)) keeps status and claim: ${name}`, () => {
      const events = build()
      const full = fold(events).get('M1.1')
      for (const max of [0, 1, 2, 3, events.length - 1, events.length]) {
        const capped = capEvents(events, max)
        const state = fold(capped).get('M1.1')
        assert.equal(state.status, full.status, `status with max=${max}`)
        assert.deepEqual(state.claim, full.claim, `claim with max=${max}`)
        assert.deepEqual(capped.map((e) => e.kind), events.map((e) => e.kind), `no transition dropped with max=${max}`)
      }
    })
  }

  test('the fold is unchanged once every note is dropped', () => {
    const events = ledger([
      agentClaim('agent-1'),
      ...Array.from({ length: 6 }, (_, i) => cmd('note', 'agent', 'M1.1', { sessionId: 'agent-1', text: `n${i}` })),
      cmd('submit', 'agent', 'M1.1', { sessionId: 'agent-1', text: 's' }),
      cmd('approve', 'human', 'M1.1'),
    ])
    const full = stateOf(events)
    const capped = capEvents(events, 2)
    assert.deepEqual(capped.map((e) => e.kind), ['claim', 'submit', 'approve'])
    assert.deepEqual(capped.map((e) => e.seq), [1, 8, 9])
    const state = stateOf(capped)
    assert.equal(state.status, 'done')
    assert.equal(state.status, full.status)
    assert.deepEqual(state.claim, full.claim)
    assert.equal(state.lastSummary, 's')
  })
})

// --- activeClaimOf ---------------------------------------------------------

describe('activeClaimOf', () => {
  test('returns the session task id in every active state', () => {
    for (const events of [
      ledger([agentClaim('agent-1')]),
      ledger([agentClaim('agent-1'), cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'r' })]),
      reviewed(),
    ]) {
      assert.equal(activeClaimOf(fold(events), 'agent-1'), 'M1.1')
    }
  })

  test('null for done, todo, unknown session and empty ledger', () => {
    const approved = [...reviewed(), applyCommand(reviewed(), cmd('approve', 'human'), ctx())]
    assert.equal(activeClaimOf(fold(approved), 'agent-1'), null)
    assert.equal(activeClaimOf(fold([]), 'agent-1'), null)
    assert.equal(activeClaimOf(fold(ledger([agentClaim('agent-1')])), 'agent-2'), null)
    assert.equal(activeClaimOf(fold(ledger([agentClaim('agent-1')])), undefined), null)
    assert.equal(activeClaimOf(null, 'agent-1'), null)
  })

  test('works across tasks', () => {
    const states = fold(ledger([agentClaim('agent-1', 'M1.1'), agentClaim('agent-2', 'M2.1')]))
    assert.equal(activeClaimOf(states, 'agent-1'), 'M1.1')
    assert.equal(activeClaimOf(states, 'agent-2'), 'M2.1')
  })
})

test('integrate: a human record in review or done that keeps the status', () => {
  let events = []
  const push = (command) => {
    events = [...events, applyCommand(events, { at: events.length + 1, ...command })]
    return events.at(-1)
  }
  push({ kind: 'claim', taskId: 'T1', actor: 'agent', sessionId: 's1', branch: 'task/t1', worktree: '/wt' })
  push({ kind: 'submit', taskId: 'T1', actor: 'agent', sessionId: 's1', text: 'done' })
  const stopped = push({ kind: 'integrate', taskId: 'T1', actor: 'human', outcome: 'conflict', text: 'Rebase stopped.', detail: 'conflict: a.txt' })
  assert.deepEqual([stopped.outcome, stopped.text, stopped.detail, stopped.commit], ['conflict', 'Rebase stopped.', 'conflict: a.txt', undefined])
  assert.equal(fold(events).get('T1').status, 'review')
  const merged = push({ kind: 'integrate', taskId: 'T1', actor: 'human', outcome: 'merged', text: 'Merged.', commit: 'a'.repeat(40), detail: 'x'.repeat(5000) })
  assert.equal(merged.commit, 'a'.repeat(40))
  assert.equal(merged.detail.length, 4000)
  push({ kind: 'approve', taskId: 'T1', actor: 'human' })
  push({ kind: 'integrate', taskId: 'T1', actor: 'human', outcome: 'merged', text: 'Cleaned up.' })
  assert.equal(fold(events).get('T1').status, 'done')

  const refuse = (command, pattern) => assert.throws(() => applyCommand(events, { at: 99, taskId: 'T1', ...command }), pattern)
  refuse({ kind: 'integrate', actor: 'agent', sessionId: 's1', outcome: 'merged', text: 'x' }, /agent cannot integrate/)
  refuse({ kind: 'integrate', actor: 'human', outcome: 'maybe', text: 'x' }, /outcome/)
  refuse({ kind: 'integrate', actor: 'human', outcome: 'merged' }, /integration summary must be non-empty/)
  refuse({ kind: 'integrate', actor: 'human', outcome: 'merged', text: 'x', commit: 'HEAD' }, /commit/)
  assert.throws(() => applyCommand([], { at: 1, kind: 'integrate', taskId: 'T2', actor: 'human', outcome: 'merged', text: 'x' }), /cannot integrate task T2 in state todo/)
})

// --- human-input marker (spec 2026-11-30-embedded-task-chat, increment 2) ---

describe('block with needsHumanInput', () => {
  const block = (extra = {}) => cmd('block', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'Which option?', ...extra })

  test('a marked block records the marker on its event and in the folded state', () => {
    const events = ledger([agentClaim('agent-1'), block({ needsHumanInput: true })])
    assert.equal(events.at(-1).needsHumanInput, true)
    const s = stateOf(events)
    assert.equal(s.status, 'blocked')
    assert.equal(s.needsHumanInput, true)
    assert.equal(s.blockerReason, 'Which option?')
  })

  test('an unmarked block (absent or false) writes the same event and state as before', () => {
    for (const extra of [{}, { needsHumanInput: false }]) {
      const events = ledger([agentClaim('agent-1'), block(extra)])
      assert.equal('needsHumanInput' in events.at(-1), false, `no marker on the event for ${JSON.stringify(extra)}`)
      assert.equal('needsHumanInput' in stateOf(events), false, 'no marker key in the state')
    }
  })

  test('a non-boolean marker is rejected', () => {
    for (const value of ['true', 1, null, {}]) {
      throwsCode(() => applyCommand(inProgress(), block({ needsHumanInput: value }), ctx()), 'invalid-transition')
    }
  })

  test('unblock by the owner clears the marker; release clears it too', () => {
    const marked = ledger([agentClaim('agent-1'), block({ needsHumanInput: true })])
    const unblocked = [...marked, applyCommand(marked, cmd('unblock', 'agent', 'M1.1', { sessionId: 'agent-1', text: 'answered' }), ctx())]
    assert.equal(statusOf(unblocked), 'in_progress')
    assert.equal('needsHumanInput' in stateOf(unblocked), false)
    const released = [...marked, applyCommand(marked, cmd('release', 'human'), ctx())]
    assert.equal('needsHumanInput' in stateOf(released), false)
  })

  test('a later unmarked block does not inherit an earlier marker', () => {
    const events = ledger([
      agentClaim('agent-1'), block({ needsHumanInput: true }),
      cmd('unblock', 'agent', 'M1.1', { sessionId: 'agent-1' }),
      block({ text: 'CI is down' }),
    ])
    assert.equal(stateOf(events).status, 'blocked')
    assert.equal('needsHumanInput' in stateOf(events), false)
  })

  test('a marked block from a session that does not hold the claim is rejected and marks nothing', () => {
    const events = inProgress()
    throwsCode(() => applyCommand(events, block({ sessionId: 'agent-2', needsHumanInput: true }), ctx()), 'not-claim-holder')
    // A hand-written non-holder event is kept in the timeline but changes nothing.
    const smuggled = [...events, { seq: 99, taskId: 'M1.1', kind: 'block', actor: 'agent', sessionId: 'agent-2', text: 'x', needsHumanInput: true, at: 99 }]
    assert.equal(statusOf(smuggled), 'in_progress')
    assert.equal('needsHumanInput' in stateOf(smuggled), false)
  })

  test('an old hand-written ledger without the field folds exactly as before', () => {
    const old = [
      { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 'agent-1', at: 1 },
      { seq: 2, taskId: 'M1.1', kind: 'block', actor: 'agent', sessionId: 'agent-1', text: 'stuck', at: 2 },
    ]
    assert.deepEqual(fold(old).get('M1.1'), {
      status: 'blocked', claim: { sessionId: 'agent-1', worktree: null, branch: null, at: 1 },
      lastSummary: null, lastFeedback: null, lastClaimant: 'agent-1', updatedAt: 2, events: old,
      chatSessionIds: ['agent-1'], blockerReason: 'stuck',
    })
  })

  test('only a literal true on a stored event marks the state (never the reason text)', () => {
    const base = { taskId: 'M1.1', actor: 'agent', sessionId: 'agent-1' }
    for (const value of ['true', 1]) {
      const events = [
        { ...base, seq: 1, kind: 'claim', at: 1 },
        { ...base, seq: 2, kind: 'block', text: 'Needs your input: which DB?', needsHumanInput: value, at: 2 },
      ]
      assert.equal('needsHumanInput' in fold(events).get('M1.1'), false)
    }
  })
})
