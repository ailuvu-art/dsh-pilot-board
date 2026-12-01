/**
 * Unit tests for M10.5, the Master pane on the board client (client.js): the
 * HTTP requests it builds, the pane per Master state, proposal cards per
 * status, the toolbar button that puts the Master in the chat seat, the
 * built-in `master` row of Subagent configuration, and the en/vi copy.
 *
 * The bundle loads through a stub module loader and a stub `react`; a test may
 * swap in `hookHarness()` (state, refs and effects that persist across renders)
 * as client.test.mjs does. A real React commit (focus, refs on DOM nodes) is
 * left to GUI QA.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const source = readFileSync(resolve(root, 'client.js'), 'utf8')
const locales = {
  en: JSON.parse(readFileSync(resolve(root, 'locale/en.json'), 'utf8')),
  vi: JSON.parse(readFileSync(resolve(root, 'locale/vi.json'), 'utf8')),
}

/* ── stub react with swappable hooks ──────────────────────────────────────── */

function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && typeof child !== 'boolean')
  return { type, props: { ...(props ?? {}), children: flat } }
}
class StubComponent {
  constructor(props) {
    this.props = props
    this.state = {}
  }
}
StubComponent.prototype.isReactComponent = {}
const STUB_HOOKS = {
  useCallback: fn => fn,
  useEffect: () => undefined,
  useLayoutEffect: () => undefined,
  useMemo: fn => fn(),
  useRef: value => ({ current: value }),
  useState: value => [typeof value === 'function' ? value() : value, () => {}],
  useReducer: (_reducer, value) => [value, () => {}],
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  useId: () => ':r0:',
  useContext: () => ({}),
}
let currentHooks = STUB_HOOKS
const stubReact = { createElement, Fragment: Symbol('Fragment'), Component: StubComponent }
for (const name of Object.keys(STUB_HOOKS)) stubReact[name] = (...args) => currentHooks[name](...args)

/** Hooks whose state, refs and effects persist across renders (client.test.mjs). */
function hookHarness() {
  const slots = []
  let cursor = 0
  let queue = []
  const changed = (before, deps) => before === undefined || deps === undefined || deps.length !== before.length || deps.some((dep, i) => !Object.is(dep, before[i]))
  const impl = {
    ...STUB_HOOKS,
    useState(initial) {
      const at = cursor++
      if (!(at in slots)) slots[at] = { value: typeof initial === 'function' ? initial() : initial }
      const slot = slots[at]
      return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
    },
    useRef(initial) {
      const at = cursor++
      if (!(at in slots)) slots[at] = { current: initial }
      return slots[at]
    },
    useCallback(fn, deps) {
      const at = cursor++
      if (!(at in slots) || changed(slots[at].deps, deps)) slots[at] = { fn, deps }
      return slots[at].fn
    },
    useEffect(fn, deps) {
      const at = cursor++
      const before = slots[at]
      if (before !== undefined && !changed(before.deps, deps)) return
      slots[at] = { deps, cleanup: before?.cleanup }
      queue.push(() => {
        before?.cleanup?.()
        const cleanup = fn()
        slots[at].cleanup = typeof cleanup === 'function' ? cleanup : undefined
      })
    },
  }
  return {
    render(fn) {
      const previous = currentHooks
      currentHooks = impl
      cursor = 0
      try {
        return fn()
      } finally {
        currentHooks = previous
      }
    },
    flush() {
      const run = queue
      queue = []
      for (const effect of run) effect()
    },
    unmount() {
      for (const slot of slots) slot?.cleanup?.()
    },
  }
}

let registered
globalThis.window = { __ModuleLoader__: { load: (entry) => { registered = entry } } }
new Function(source)()
const face = registered.factory((specifier) => {
  if (specifier === 'react') return stubReact
  throw new Error(`unexpected module request: ${specifier}`)
})
const hooks = face.testHooks()

/* ── fetch recorder ───────────────────────────────────────────────────────── */

const BASE = '/api/roadmap-board'
const calls = []
let replies = new Map()
/** Answer `path` (method and path, e.g. 'POST /projects/p/master/open') with `body`, or fail it with `{ status, code }`. */
function reply(key, body, failure = null) {
  replies.set(key, { body, failure })
}
globalThis.fetch = async (url, init = {}) => {
  const method = init.method ?? 'GET'
  const path = String(url).slice(BASE.length)
  calls.push({ method, path, body: init.body === undefined ? undefined : JSON.parse(init.body), type: init.headers?.['content-type'] })
  const answer = replies.get(`${method} ${path}`)
  if (answer?.gate) await answer.gate
  if (answer?.failure) {
    return { ok: false, status: answer.failure.status, statusText: 'Failed', json: async () => ({ code: answer.failure.code, message: answer.failure.message ?? '' }) }
  }
  return { ok: true, status: 200, statusText: 'OK', json: async () => answer?.body ?? {} }
}
/** Answer `key` with `body` only when the returned function is called (a deferred fetch). */
function hold(key, body) {
  let release
  replies.set(key, { body, failure: null, gate: new Promise((done) => { release = done }) })
  return release
}
function reset() {
  calls.length = 0
  replies = new Map()
}
const settle = () => new Promise(done => setImmediate(done))

/* ── tree helpers ─────────────────────────────────────────────────────────── */

function walk(node, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out)
    return out
  }
  if (node === null || typeof node !== 'object' || !('type' in node)) return out
  out.push(node)
  walk(node.props?.children, out)
  return out
}
/** Every host element, function components called (with the current hooks). */
function expand(node, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) expand(child, out)
    return out
  }
  if (node === null || typeof node !== 'object' || !('type' in node)) return out
  if (typeof node.type === 'function' && node.type.prototype?.isReactComponent) return expand(new node.type(node.props ?? {}).render(), out)
  if (typeof node.type === 'function') return expand(node.type(node.props ?? {}), out)
  out.push(node)
  expand(node.props?.children, out)
  return out
}
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node !== 'object') return ''
  if (typeof node.type === 'function' && node.type.prototype?.isReactComponent) return textOf(new node.type(node.props ?? {}).render())
  if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}))
  return textOf(node.props?.children)
}
const buttonByText = (tree, text) => expand(tree).find(node => node.type === 'button' && textOf(node).includes(text))

function translate(dict) {
  return (key, params) => {
    const template = dict[key]
    assert.notEqual(template, undefined, `missing copy key ${key}`)
    return params === undefined ? template : template.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m))
  }
}
const t = translate(locales.en)
/** A `t` that answers keys (and their params) as text, so assertions do not depend on copy. */
const keyT = (key, params) => (params === undefined ? key : `${key}${JSON.stringify(params)}`)

const INFO = Object.freeze({ sessionId: 'm1', previous: [], state: 'ready', reason: null, model: { kind: 'default' }, modelPending: false, proposals: [] })

function fakeSessions() {
  const retained = []
  const released = []
  return {
    retained, released,
    retain(id) {
      retained.push(id)
      return { ready: Promise.resolve(), release: () => released.push(id) }
    },
  }
}
const seatFor = sessions => ({ SessionProvider: function SP() { return null }, renderSlot: () => 'SLOT', slot: 'roadmap.task.conversation', getSessions: () => sessions })

/* ── requests ─────────────────────────────────────────────────────────────── */

test('masterRequests build the Master routes with JSON bodies', async () => {
  reset()
  const r = hooks.masterRequests
  await r.info('p 1')
  await r.open('p 1')
  await r.fresh('p 1')
  await r.setModel('p 1', { kind: 'default' })
  await r.confirm('p 1', 'x/1')
  await r.reject('p 1', 'x/1', 'not now')
  await r.reject('p 1', 'x/1', '')
  assert.deepEqual(calls.map(c => [c.method, c.path, c.body]), [
    ['GET', '/projects/p%201/master', undefined],
    ['POST', '/projects/p%201/master/open', {}],
    ['POST', '/projects/p%201/master/new', {}],
    ['PUT', '/projects/p%201/master/model', { selection: { kind: 'default' } }],
    ['POST', '/projects/p%201/master/proposals/x%2F1/confirm', {}],
    ['POST', '/projects/p%201/master/proposals/x%2F1/reject', { reason: 'not now' }],
    ['POST', '/projects/p%201/master/proposals/x%2F1/reject', {}],
  ])
  assert.ok(calls.filter(c => c.method !== 'GET').every(c => c.type === 'application/json'))
  assert.equal(hooks.MASTER_CHAT, '@master')
})

/* ── pane ─────────────────────────────────────────────────────────────────── */

test('opening the pane POSTs open once and mounts the conversation of the returned session', async () => {
  reset()
  reply('POST /projects/p/master/open', INFO)
  const sessions = fakeSessions()
  const chat = seatFor(sessions)
  const harness = hookHarness()
  const props = { projectId: 'p', chat, compact: false, onClose() {}, t: keyT, version: 1 }
  const render = () => harness.render(() => hooks.masterPane(props))
  render()
  harness.flush()
  await settle()
  render()
  harness.flush()
  await settle()
  const tree = render()
  harness.flush()
  assert.deepEqual(calls.map(c => [c.method, c.path]), [['POST', '/projects/p/master/open']])
  assert.deepEqual(sessions.retained, ['m1'])
  const body = walk(tree).find(node => node.props?.['data-chat-session'] === 'm1')
  assert.ok(body, 'the conversation of the Master session is mounted')
  assert.equal(walk(tree)[0].props['data-kanban-chat-pane'], '@master')
  // A new board frame re-reads the Master (GET), it does not open again.
  props.version = 2
  render()
  harness.flush()
  await settle()
  assert.deepEqual(calls.map(c => [c.method, c.path]).at(-1), ['GET', '/projects/p/master'])
  harness.unmount()
  assert.deepEqual(sessions.released, ['m1'], 'closing the pane releases the reference')
})

test('an unavailable session shows Retry and Start new, and Start new POSTs /master/new', async () => {
  reset()
  reply('POST /projects/p/master/open', { ...INFO, state: 'unavailable', reason: 'archived' })
  reply('POST /projects/p/master/new', { ...INFO, sessionId: 'm2', previous: ['m1'] })
  const sessions = fakeSessions()
  const harness = hookHarness()
  const render = () => harness.render(() => hooks.masterPane({ projectId: 'p', chat: seatFor(sessions), compact: false, onClose() {}, t, version: 1 }))
  render()
  harness.flush()
  await settle()
  const tree = render()
  harness.flush()
  assert.match(textOf(tree), /The Master session is unavailable: archived/)
  assert.deepEqual(sessions.retained, [], 'an unavailable session is never retained')
  assert.ok(buttonByText(tree, 'Try again'))
  buttonByText(tree, 'Start new').props.onClick()
  await settle()
  assert.deepEqual(calls.at(-1), { method: 'POST', path: '/projects/p/master/new', body: {}, type: 'application/json' })
  render()
  harness.flush()
  await settle()
  assert.deepEqual(sessions.retained, ['m2'], 'the new session is shown')
})

test('a failed open shows the error with Retry, which opens again', async () => {
  reset()
  reply('POST /projects/p/master/open', null, { status: 503, code: 'master-unavailable' })
  const harness = hookHarness()
  const render = () => harness.render(() => hooks.masterPane({ projectId: 'p', chat: seatFor(fakeSessions()), compact: false, onClose() {}, t, version: 1 }))
  render()
  harness.flush()
  await settle()
  const tree = render()
  assert.match(textOf(tree), new RegExp(locales.en['error.master-unavailable'].slice(0, 20)))
  buttonByText(tree, 'Try again').props.onClick()
  render()
  harness.flush()
  await settle()
  assert.equal(calls.filter(c => c.path === '/projects/p/master/open').length, 2)
})

test('the pane header shows the model, pending note, New conversation and close; compact shows Back', async () => {
  reset()
  reply('POST /projects/p/master/open', { ...INFO, model: { kind: 'route', provider: 'ds', model: 'v4', reasoningEffort: 'high' }, modelPending: true })
  let closed = 0
  const harness = hookHarness()
  const render = compact => harness.render(() => hooks.masterPane({ projectId: 'p', chat: seatFor(fakeSessions()), compact, onClose: () => { closed += 1 }, t, version: 1 }))
  render(false)
  harness.flush()
  await settle()
  const full = render(false)
  const head = walk(full).find(node => node.type === 'header')
  assert.match(textOf(head), /ds\/v4/)
  assert.match(textOf(head), /applies after New conversation/)
  assert.ok(buttonByText(head, 'New conversation'))
  walk(head).find(node => node.props?.['aria-label'] === 'Close chat').props.onClick()
  assert.equal(closed, 1)
  const compact = render(true)
  const back = buttonByText(walk(compact).find(node => node.type === 'header'), 'Back to board')
  assert.ok(back)
  back.props.onClick()
  assert.equal(closed, 2)
  assert.equal(walk(compact).find(node => node.props?.['aria-label'] === 'Close chat'), undefined)
})

test('pending proposals render as cards above the conversation; closed ones fold into history', async () => {
  reset()
  const proposals = [
    { id: 'a', status: 'pending', summary: 'Drop M2: scope', warnings: [], diff: '' },
    { id: 'b', status: 'applied', summary: 'Restore M1', warnings: [], diff: '', commit: 'abcdef1234', reason: null },
  ]
  reply('POST /projects/p/master/open', { ...INFO, proposals })
  const harness = hookHarness()
  const render = () => harness.render(() => hooks.masterPane({ projectId: 'p', chat: seatFor(fakeSessions()), compact: false, onClose() {}, t, version: 1 }))
  render()
  harness.flush()
  await settle()
  const tree = render()
  const cards = walk(tree).filter(node => node.type === hooks.proposalCard)
  assert.deepEqual(cards.map(card => card.props.proposal.id), ['a'], 'only pending cards show by default')
  const toggle = buttonByText(tree, 'Earlier proposals (1)')
  assert.equal(toggle.props['aria-expanded'], false)
  toggle.props.onClick()
  assert.deepEqual(walk(render()).filter(node => node.type === hooks.proposalCard).map(card => card.props.proposal.id), ['a', 'b'])
})

/* ── proposal cards ───────────────────────────────────────────────────────── */

const PENDING = Object.freeze({
  id: 'x1', status: 'pending', kind: 'milestone-drop', summary: 'Drop M2: scope', warnings: ['M2.1 is in_progress'],
  diff: '--- a/ROADMAP.md\n+++ b/ROADMAP.md\n+<!-- roadmap-dropped -->\n-old line\n', reason: null, commit: null,
})

test('a pending proposal card shows summary, warnings and diff; Confirm calls the human route', async () => {
  reset()
  reply('POST /projects/p/master/proposals/x1/confirm', { proposal: { ...PENDING, status: 'applied' } })
  let done = 0
  const tree = hooks.proposalCard({ proposal: PENDING, projectId: 'p', onDone: () => { done += 1 }, t })
  const text = textOf(tree)
  assert.match(text, /Drop M2: scope/)
  assert.match(text, /M2\.1 is in_progress/)
  assert.match(text, /Waiting for you/)
  const diff = walk(tree).find(node => node.type === 'pre')
  const lines = walk(diff).filter(node => node.type === 'span')
  assert.deepEqual(lines.map(line => line.props.className), [undefined, undefined, 'rb-diff-add', 'rb-diff-del'])
  buttonByText(tree, 'Confirm').props.onClick()
  await settle()
  assert.deepEqual(calls.at(-1), { method: 'POST', path: '/projects/p/master/proposals/x1/confirm', body: {}, type: 'application/json' })
  assert.equal(done, 1)
})

test('Reject asks for an optional reason and sends it', async () => {
  reset()
  reply('POST /projects/p/master/proposals/x1/reject', { proposal: { ...PENDING, status: 'rejected' } })
  const harness = hookHarness()
  const render = () => harness.render(() => hooks.proposalCard({ proposal: PENDING, projectId: 'p', onDone() {}, t }))
  buttonByText(render(), 'Reject').props.onClick()
  assert.deepEqual(calls, [], 'the first Reject only asks for a reason')
  const asking = render()
  const input = walk(asking).find(node => node.type === 'input')
  assert.equal(input.props['aria-label'], 'Reason (optional)')
  input.props.onChange({ target: { value: '  out of scope  ' } })
  buttonByText(render(), 'Reject').props.onClick()
  await settle()
  assert.deepEqual(calls.at(-1), { method: 'POST', path: '/projects/p/master/proposals/x1/reject', body: { reason: 'out of scope' }, type: 'application/json' })
  // Escape in the reason cancels it and stays inside the card (the board's Escape would close the pane).
  let stopped = false
  buttonByText(render(), 'Reject').props.onClick()
  walk(render()).find(node => node.type === 'input').props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation: () => { stopped = true } })
  assert.equal(stopped, true)
  assert.ok(buttonByText(render(), 'Confirm'))
  // Cancel returns to Confirm / Reject without a request.
  const again = hookHarness()
  const r2 = () => again.render(() => hooks.proposalCard({ proposal: PENDING, projectId: 'p', onDone() {}, t }))
  buttonByText(r2(), 'Reject').props.onClick()
  buttonByText(r2(), 'Cancel').props.onClick()
  assert.ok(buttonByText(r2(), 'Confirm'))
})

test('a failed Confirm shows the localized error and keeps the card actionable', async () => {
  reset()
  reply('POST /projects/p/master/proposals/x1/confirm', null, { status: 409, code: 'base-busy', message: 'dirty tree' })
  const harness = hookHarness()
  let done = 0
  const render = () => harness.render(() => hooks.proposalCard({ proposal: PENDING, projectId: 'p', onDone: () => { done += 1 }, t }))
  buttonByText(render(), 'Confirm').props.onClick()
  await settle()
  const tree = render()
  assert.match(textOf(tree), new RegExp(locales.en['error.base-busy'].slice(0, 20)))
  assert.equal(done, 0)
  assert.equal(buttonByText(tree, 'Confirm').props.disabled, false)
})

for (const [status, label] of [['stale', 'Stale'], ['rejected', 'Rejected'], ['applied', 'Applied']]) {
  test(`a ${status} proposal has no actions and shows its state and reason`, () => {
    const proposal = { ...PENDING, status, reason: 'base moved', commit: status === 'applied' ? 'abcdef1234' : null }
    const tree = hooks.proposalCard({ proposal, projectId: 'p', onDone() {}, t })
    const text = textOf(tree)
    assert.match(text, new RegExp(label))
    assert.match(text, /base moved/)
    assert.equal(buttonByText(tree, 'Confirm'), undefined)
    assert.equal(buttonByText(tree, 'Reject'), undefined)
    if (status === 'applied') assert.match(text, /abcdef1/)
  })
}

test('every known kind shows a localized caption; an unknown kind shows as sent', () => {
  const kinds = { 'milestone-add': 'Add milestone', 'milestone-drop': 'Drop milestone', 'milestone-restore': 'Restore milestone',
    'agent-upsert': 'Create or edit agent', 'agent-remove': 'Remove agent', 'model-map': 'Change model' }
  for (const [kind, caption] of Object.entries(kinds)) {
    const tree = hooks.proposalCard({ proposal: { ...PENDING, kind }, projectId: 'p', onDone() {}, t })
    assert.equal(textOf(walk(tree).find(node => node.props?.className === 'rb-caption rb-master-kind')), caption)
  }
  const vi = hooks.proposalCard({ proposal: { ...PENDING, kind: 'model-map' }, projectId: 'p', onDone() {}, t: translate(locales.vi) })
  assert.match(textOf(vi), /Đổi model/)
  const unknown = hooks.proposalCard({ proposal: { ...PENDING, kind: 'future-kind' }, projectId: 'p', onDone() {}, t })
  assert.equal(textOf(walk(unknown).find(node => node.props?.className === 'rb-caption rb-master-kind')), 'future-kind')
})

test('an unknown proposal status shows its raw text, not Stale, and no actions', () => {
  const tree = hooks.proposalCard({ proposal: { ...PENDING, status: 'archived' }, projectId: 'p', onDone() {}, t })
  const text = textOf(tree)
  assert.match(text, /archived/)
  assert.doesNotMatch(text, /Stale/)
  assert.equal(buttonByText(tree, 'Confirm'), undefined)
})

test('two clicks on Confirm in one tick send one request', async () => {
  reset()
  reply('POST /projects/p/master/proposals/x1/confirm', { proposal: { ...PENDING, status: 'applied' } })
  const harness = hookHarness()
  const tree = harness.render(() => hooks.proposalCard({ proposal: PENDING, projectId: 'p', onDone() {}, t }))
  const confirm = buttonByText(tree, 'Confirm')
  confirm.props.onClick()
  confirm.props.onClick()
  await settle()
  assert.equal(calls.filter(c => c.path.endsWith('/confirm')).length, 1)
})

test('opening Reject focuses the reason input', () => {
  const harness = hookHarness()
  const render = () => harness.render(() => hooks.proposalCard({ proposal: PENDING, projectId: 'p', onDone() {}, t }))
  render()
  harness.flush()
  buttonByText(render(), 'Reject').props.onClick()
  const input = walk(render()).find(node => node.type === 'input')
  let focused = 0
  input.props.ref.current = { focus: () => { focused += 1 } }
  harness.flush()
  assert.equal(focused, 1)
})

/* ── pane: project, ordering, focus ───────────────────────────────────────── */

/** Mount a pane through its open; returns the harness, a render function and the props. */
async function mountPane(extra = {}) {
  const harness = hookHarness()
  const props = { projectId: 'p', chat: seatFor(fakeSessions()), compact: false, onClose() {}, t, version: 1, ...extra }
  const render = () => harness.render(() => hooks.masterPane(props))
  const cycle = async () => {
    render()
    harness.flush()
    await settle()
  }
  await cycle()
  await cycle()
  return { harness, render, props, cycle }
}

test('the pane header and label name the project, falling back to its id', async () => {
  reset()
  reply('POST /projects/p/master/open', INFO)
  const named = await mountPane({ projectName: 'repo' })
  const tree = named.render()
  const title = walk(tree).find(node => node.props?.className === 'rb-kb-chattitle')
  assert.equal(textOf(title), 'Master · repo')
  assert.equal(title.props.role, 'heading')
  assert.match(tree.props['aria-label'], /repo/)
  const bare = await mountPane()
  assert.equal(textOf(walk(bare.render()).find(node => node.props?.className === 'rb-kb-chattitle')), 'Master · p')
})

test('a frame read sent before New conversation cannot overwrite its answer', async () => {
  reset()
  reply('POST /projects/p/master/open', INFO)
  const sessions = fakeSessions()
  const pane = await mountPane({ chat: seatFor(sessions) })
  const release = hold('GET /projects/p/master', { ...INFO, sessionId: 'm1' })
  pane.props.version = 2
  await pane.cycle()
  reply('POST /projects/p/master/new', { ...INFO, sessionId: 'm2', previous: ['m1'] })
  buttonByText(pane.render(), 'New conversation').props.onClick()
  await settle()
  await pane.cycle()
  assert.equal(sessions.retained.at(-1), 'm2')
  release()
  await settle()
  await pane.cycle()
  assert.equal(sessions.retained.at(-1), 'm2', 'the older read is dropped')
  assert.ok(walk(pane.render()).find(node => node.props?.['data-chat-session'] === 'm2'))
})

test('after a card closes, older reads are dropped and focus moves to Earlier proposals', async () => {
  reset()
  const open = { ...INFO, proposals: [{ ...PENDING, id: 'a' }, { ...PENDING, id: 'b', status: 'rejected' }] }
  reply('POST /projects/p/master/open', open)
  const pane = await mountPane()
  const release = hold('GET /projects/p/master', open)
  pane.props.version = 2
  await pane.cycle()
  // Confirm answered; the card asks the pane to re-read.
  reply('GET /projects/p/master', { ...INFO, proposals: [{ ...PENDING, id: 'a', status: 'applied' }, { ...PENDING, id: 'b', status: 'rejected' }] })
  walk(pane.render()).find(node => node.type === hooks.proposalCard).props.onDone('a')
  await settle()
  const tree = pane.render()
  let focused = 0
  buttonByText(tree, 'Earlier proposals').props.ref.current = { focus: () => { focused += 1 } }
  pane.harness.flush()
  assert.equal(focused, 1, 'focus moves to the Earlier proposals toggle')
  release()
  await settle()
  await pane.cycle()
  const after = pane.render()
  assert.deepEqual(walk(after).filter(node => node.type === hooks.proposalCard && node.props.proposal.status === 'pending'), [], 'the stale read is dropped')
  assert.equal(walk(after).find(node => node.props?.role === 'list' && node.props['aria-label'] === 'Earlier proposals').type, 'div')
})

test('a failed re-read after a card closes shows the error', async () => {
  reset()
  reply('POST /projects/p/master/open', { ...INFO, proposals: [{ ...PENDING, id: 'a' }] })
  const pane = await mountPane()
  reply('GET /projects/p/master', null, { status: 503, code: 'master-unavailable' })
  walk(pane.render()).find(node => node.type === hooks.proposalCard).props.onDone('a')
  await settle()
  assert.match(textOf(pane.render()), new RegExp(locales.en['error.master-unavailable'].slice(0, 20)))
})

test('Open in DSH shows an error when the session cannot be opened', async () => {
  for (const [openSession, code] of [[async () => ({ ok: false, code: 'gone' }), 'gone'], [async () => { throw new Error('boom') }, 'open-failed']]) {
    reset()
    reply('POST /projects/p/master/open', INFO)
    const pane = await mountPane({ chat: null, openSession })
    buttonByText(pane.render(), 'Open in DSH').props.onClick()
    await settle()
    assert.match(textOf(pane.render()), new RegExp(`Could not open the session in DSH \\(${code}\\)`))
  }
})

/* ── board seat ───────────────────────────────────────────────────────────── */

const VIEW = {
  v: 1,
  project: { projectId: 'p', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md', baseCommit: 'abcdef1234' },
  title: 'Demo', errors: [], removedTasks: [], updatedAt: 1,
  milestones: [{ id: 'M1', title: 'One', description: '', progress: { done: 0, total: 1 }, tasks: [
    { id: 'M1.1', title: 'Task', description: '', doneWhen: null, depends: [], status: 'todo', claim: null, timeline: [], chatSessionIds: [] },
  ] }],
}

for (const compact of [false, true]) {
  test(`the Master toolbar button opens the pane in the chat seat (${compact ? 'compact' : 'full'} board)`, () => {
    reset()
    const harness = hookHarness()
    const store = { snapshot: { projectId: 'p', view: VIEW, connected: true, streamError: null, loadError: null } }
    const chat = seatFor(fakeSessions())
    const render = () => harness.render(() => hooks.kanbanBoard({ store, projects: [], t, chat, compact, onOpenFull() {} }))
    const first = render()
    assert.doesNotMatch(first.props.className, /rb-kb-chatopen/)
    const toolbar = expand(first).find(node => node.props?.className === 'rb-kb-tools')
    const button = walk(toolbar).find(node => node.type === 'button' && node.props['aria-label'] === 'Master agent')
    assert.ok(button, 'the toolbar has a Master button')
    assert.equal(button.props['aria-pressed'], false)
    button.props.onClick()
    const opened = render()
    assert.match(opened.props.className, /rb-kb-chatopen/)
    const pane = walk(opened).find(node => node.type === hooks.masterPane)
    assert.ok(pane, 'the Master pane takes the chat seat')
    assert.equal(pane.props.projectId, 'p')
    assert.equal(pane.props.projectName, 'repo', 'the pane names the project')
    assert.equal(pane.props.compact, compact)
    assert.equal(pane.props.version, VIEW, 'every board frame is a new version')
    const pressed = walk(expand(opened).find(node => node.props?.className === 'rb-kb-tools'))
      .find(node => node.type === 'button' && node.props['aria-label'] === 'Master agent')
    assert.equal(pressed.props['aria-pressed'], true)
    pane.props.onClose()
    const closedTree = render()
    assert.doesNotMatch(closedTree.props.className, /rb-kb-chatopen/)
    assert.equal(walk(closedTree).find(node => node.type === hooks.masterPane), undefined)
  })
}

/* ── master model row ─────────────────────────────────────────────────────── */

test('the built-in master row loads the Master model and maps "not assigned" to the DSH default', async () => {
  reset()
  reply('GET /projects/p/master', { ...INFO, model: { kind: 'route', provider: 'ds', model: 'v4' } })
  reply('PUT /projects/p/master/model', { ...INFO, model: { kind: 'default' } })
  const harness = hookHarness()
  const models = { default: { provider: 'ds', model: 'v4' }, choices: [{ provider: 'ds', providerName: 'DS', model: 'v4', modelName: 'V4', efforts: [] }] }
  const render = () => harness.render(() => hooks.masterModelRow({ projectId: 'p', models, t }))
  assert.equal(render(), null, 'nothing until the Master info loads')
  harness.flush()
  await settle()
  const row = render()
  assert.equal(row.props['data-agent-row'], 'master')
  assert.match(textOf(row), /built-in/)
  assert.equal(walk(row).find(node => node.type === 'button'), undefined, 'no Edit or Remove')
  const select = walk(row).find(node => node.type === hooks.agentModelSelect)
  assert.deepEqual(select.props.agent.model, { kind: 'route', provider: 'ds', model: 'v4' })
  select.props.onChange(null)
  await settle()
  assert.deepEqual(calls.at(-1), { method: 'PUT', path: '/projects/p/master/model', body: { selection: { kind: 'default' } }, type: 'application/json' })
  select.props.onChange({ kind: 'route', provider: 'ds', model: 'v4' })
  await settle()
  assert.deepEqual(calls.at(-1).body, { selection: { kind: 'route', provider: 'ds', model: 'v4' } })
})

test('a refused master model shows the localized error', async () => {
  reset()
  reply('GET /projects/p/master', INFO)
  reply('PUT /projects/p/master/model', null, { status: 409, code: 'master-model-unavailable' })
  const harness = hookHarness()
  const render = () => harness.render(() => hooks.masterModelRow({ projectId: 'p', models: null, t }))
  render()
  harness.flush()
  await settle()
  walk(render()).find(node => node.type === hooks.agentModelSelect).props.onChange({ kind: 'route', provider: 'x', model: 'y' })
  await settle()
  assert.match(textOf(render()), new RegExp(locales.en['error.master-model-unavailable'].slice(0, 20)))
})

test('Subagent configuration lists the master row first, even with no project agents', () => {
  const panel = hooks.agentsPanel({ projectId: 'p', t, initial: { open: true, agents: [], models: null } })
  const list = walk(panel).find(node => node.type === 'ul')
  assert.ok(list, 'the list renders for the master row')
  assert.equal(list.props.children[0].type, hooks.masterModelRow)
  assert.match(textOf(panel), new RegExp(locales.en['agents.empty']))
})

/* ── copy ─────────────────────────────────────────────────────────────────── */

test('the master copy exists in en and vi with the same keys, including every master error code', () => {
  const keys = lang => Object.keys(locales[lang]).filter(key => key.startsWith('master.')).sort()
  assert.ok(keys('en').length > 10)
  assert.deepEqual(keys('vi'), keys('en'))
  for (const code of ['proposal-stale', 'base-busy', 'not-master', 'invalid-master-model', 'master-model-unavailable',
    'master-session-unavailable', 'master-unavailable', 'proposal-closed', 'proposal-invalid', 'unknown-proposal']) {
    for (const lang of ['en', 'vi']) assert.equal(typeof locales[lang][`error.${code}`], 'string', `${lang} error.${code}`)
  }
})
