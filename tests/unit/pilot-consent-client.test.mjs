import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('merge consent is invalidated when shown data changes even if the token stays the same', () => {
  const source = readFileSync(new URL('../../client/655-pilot.js', import.meta.url), 'utf8')
  const gate = source.slice(source.indexOf('    function PilotReviewGate('), source.indexOf('    /** Which gate card'))
  const h = (type, props, ...children) => ({ type, props, children })
  let state = [], index = 0
  const useState = initial => {
    const slot = index++
    if (!(slot in state)) state[slot] = initial
    return [state[slot], value => { state[slot] = value }]
  }
  const render = new Function('h', 'useState', 'PILOT_GATE_REVIEW', 'Glyph', 'PilotDisclosure', 'useRef', 'useEffect', 'pilotFooter', `${gate}\nreturn PilotReviewGate`)(h, useState, 'review', 'glyph', 'details', value => ({ current: value }), () => {}, actions => actions)
  const find = (node, key) => node?.props?.[key] ? node : node?.children?.map(child => find(child, key)).find(Boolean)
  const pilot = { id: 'r1', phase: 'awaiting_review', confirmation: 'token', branch: 'pilot/one', worktree: '/wt', taskIds: ['T1'], qaRuns: [{ commit: 'abcdef123' }] }
  const calls = []
  const draw = (p, project) => { index = 0; return render({ pilot: p, project, busy: false, onAction: { run: (...args) => calls.push(args) }, t: (key, params) => `${key}:${JSON.stringify(params)}` }) }
  const original = { baseBranch: 'main', verifyCommand: 'npm test' }
  for (const [changedPilot, changedProject] of [
    [pilot, { ...original, baseBranch: 'release' }],
    [pilot, { ...original, verifyCommand: 'npm run check' }],
    [{ ...pilot, taskIds: ['T1', 'T2'] }, original],
    [{ ...pilot, worktree: '/other' }, original],
    [{ ...pilot, qaRuns: [{ commit: 'fedcba321' }] }, original],
  ]) {
    state = []
    find(draw(pilot, original), 'data-pilot-confirm').props.onClick()
    const changed = draw(changedPilot, changedProject)
    const merge = find(changed, 'data-pilot-merge')
    assert.equal(merge.props.disabled, true)
    merge.props.onClick()
    assert.deepEqual(calls, [])
    // A newer token never replaces the one the human opened: still disabled.
    assert.equal(find(draw({ ...pilot, confirmation: 'newer-token' }, original), 'data-pilot-merge').props.disabled, true)
  }
  state = []
  find(draw(pilot, original), 'data-pilot-confirm').props.onClick()
  const current = draw(pilot, original)
  assert.match(JSON.stringify(current), /npm test/)
  assert.match(JSON.stringify(current), /abcdef123/)
  find(current, 'data-pilot-merge').props.onClick()
  assert.deepEqual(calls, [['decide', 'r1', { gate: 'review', decision: 'approve', confirmation: 'token' }]])
  // Cancel, then a fresh confirmation carries the token the human now sees.
  state = []
  find(draw(pilot, original), 'data-pilot-confirm').props.onClick()
  const fresh = draw({ ...pilot, confirmation: 'newer-token' }, original)
  assert.equal(find(fresh, 'data-pilot-merge').props.disabled, true, 'the dialog still carries the old token')
  state = []
  find(draw({ ...pilot, confirmation: 'newer-token' }, original), 'data-pilot-confirm').props.onClick()
  find(draw({ ...pilot, confirmation: 'newer-token' }, original), 'data-pilot-merge').props.onClick()
  assert.deepEqual(calls.at(-1), ['decide', 'r1', { gate: 'review', decision: 'approve', confirmation: 'newer-token' }])
})
