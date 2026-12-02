/**
 * Unit tests for M13.2, the blank-board onboarding on the board client
 * (client/680-onboarding.js): the blank rule, the automatic Master open (once
 * per browser and project, never again after a close, a frame or on another
 * board), the quick actions, the blank card on the Kanban board, the roadmap
 * editor opened on New milestone, and the English copy.
 *
 * The bundle loads through a stub module loader and a stub `react`; a test
 * swaps in `hookHarness()` (state, refs and effects that persist across
 * renders). A real React commit is left to GUI QA.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const source = readFileSync(resolve(root, 'client.js'), 'utf8')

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

/** Hooks whose state, refs and effects persist across renders. */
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
const onb = hooks.onboarding

/* ── fetch recorder and localStorage ──────────────────────────────────────── */

const BASE = '/api/roadmap-board'
const calls = []
let replies = new Map()
function reply(key, body, failure = null) {
  replies.set(key, { body, failure })
}
globalThis.fetch = async (url, init = {}) => {
  const method = init.method ?? 'GET'
  const path = String(url).slice(BASE.length)
  calls.push({ method, path, body: init.body === undefined ? undefined : JSON.parse(init.body) })
  const answer = replies.get(`${method} ${path}`)
  if (answer?.failure) {
    return { ok: false, status: answer.failure.status, statusText: 'Failed', json: async () => ({ code: answer.failure.code, message: '' }) }
  }
  return { ok: true, status: 200, statusText: 'OK', json: async () => answer?.body ?? {} }
}
const storage = new Map()
globalThis.localStorage = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => { storage.set(key, String(value)) },
}
function reset() {
  calls.length = 0
  replies = new Map()
  storage.clear()
  onb.claimed.clear()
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
  if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}))
  return textOf(node.props?.children)
}
const t = hooks.t
const keyT = (key, params) => (params === undefined ? key : `${key}${JSON.stringify(params)}`)

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const MISSING = { code: 'roadmap-missing', message: 'No ROADMAP.md on branch main.' }
const project = (over = {}) => ({ projectId: 'p', repoName: 'fresh', baseBranch: 'main', roadmapPath: 'ROADMAP.md', roadmapSource: 'db', roadmapVersion: 0, configVersion: 1, ...over })
const blankDb = (over = {}) => ({ title: 'fresh', project: project(), milestones: [], removedTasks: [], errors: [], ...over })
const legacyGit = () => blankDb({ project: project({ roadmapSource: undefined, roadmapVersion: undefined, configVersion: 3 }), errors: [MISSING] })
const withMilestone = () => blankDb({ milestones: [{ id: 'M1', title: 'First', tasks: [{ id: 'M1.1', title: 'Do', status: 'todo', depends: [], claim: null }] }] })
const NO_MASTER = Object.freeze({ sessionId: null, previous: [], state: 'none', reason: null, model: { kind: 'default' }, modelPending: false, proposals: [] })

/** Drive `useOnboarding` in a harness; `chatId` and `view` can change between renders. */
function onboardingHarness(initial) {
  const harness = hookHarness()
  const opened = []
  const props = { store: hooks.store('onb'), projectId: 'p', view: blankDb(), chatId: null, compact: false, openChat: id => opened.push(id), ...initial }
  const render = () => {
    const out = harness.render(() => onb.useOnboarding(props))
    harness.flush()
    return out
  }
  return { harness, opened, props, render }
}

/* ── the blank rule ───────────────────────────────────────────────────────── */

test('blankBoard: no milestones, no removed tasks, no error but roadmap-missing', () => {
  assert.deepEqual(onb.blankBoard(blankDb()), { db: true, missing: false })
  assert.deepEqual(onb.blankBoard(legacyGit()), { db: false, missing: true })
  assert.deepEqual(onb.blankBoard(blankDb({ project: project({ roadmapSource: 'git' }) })), { db: false, missing: false })
  assert.equal(onb.blankBoard(withMilestone()), null)
  assert.equal(onb.blankBoard(blankDb({ removedTasks: [{ id: 'M1.1' }] })), null)
  assert.equal(onb.blankBoard(blankDb({ errors: [{ code: 'parse-error', message: 'x', line: 3 }] })), null)
  assert.equal(onb.blankBoard(null), null)
})

/* ── automatic Master open ────────────────────────────────────────────────── */

test('a blank project without a Master opens the Master pane once; frames and a close never reopen it', async () => {
  reset()
  reply('GET /projects/p/master', NO_MASTER)
  const { opened, props, render } = onboardingHarness()
  render()
  await settle()
  assert.deepEqual(opened, ['@master'])
  assert.deepEqual(calls.map(c => [c.method, c.path]), [['GET', '/projects/p/master']])
  assert.equal(storage.get(`${onb.key}.p`), '1', 'remembered per browser')
  // The human closes the pane; SSE frames keep arriving with new view objects.
  props.chatId = null
  for (let frame = 0; frame < 3; frame += 1) {
    props.view = blankDb()
    render()
    await settle()
  }
  assert.deepEqual(opened, ['@master'])
  assert.equal(calls.length, 1)
  // A second board of the same project (e.g. the compact tab) does not open it either.
  const other = onboardingHarness()
  other.render()
  await settle()
  assert.deepEqual(other.opened, [])
  assert.equal(calls.length, 1)
})

test('after a reload (new page) a remembered project is not opened again', async () => {
  reset()
  storage.set(`${onb.key}.p`, '1')
  reply('GET /projects/p/master', NO_MASTER)
  const { opened, render } = onboardingHarness()
  render()
  await settle()
  assert.deepEqual(opened, [])
  assert.equal(calls.length, 0)
})

test('a project that already has a Master session, or a board with milestones, is not opened', async () => {
  reset()
  reply('GET /projects/p/master', { ...NO_MASTER, sessionId: 'm1', state: 'ready' })
  const first = onboardingHarness()
  first.render()
  await settle()
  assert.deepEqual(first.opened, [])
  assert.equal(storage.size, 0)

  reset()
  const second = onboardingHarness({ view: withMilestone() })
  second.render()
  await settle()
  assert.deepEqual(second.opened, [])
  assert.equal(calls.length, 0)
})

test('a chat the human opened meanwhile keeps its seat', async () => {
  reset()
  reply('GET /projects/p/master', NO_MASTER)
  const { opened, props, render } = onboardingHarness()
  render()
  props.chatId = 'M1.1'
  render()
  await settle()
  assert.deepEqual(opened, [])
  assert.equal(storage.get(`${onb.key}.p`), '1')
})

test('a failed Master read or an unmount before the answer releases the claim', async () => {
  reset()
  reply('GET /projects/p/master', null, { status: 503, code: 'master-unavailable' })
  const failed = onboardingHarness()
  failed.render()
  await settle()
  assert.deepEqual(failed.opened, [])
  assert.equal(onb.claimed.has('p'), false)

  reset()
  reply('GET /projects/p/master', NO_MASTER)
  const gone = onboardingHarness()
  gone.render()
  gone.harness.unmount()
  await settle()
  assert.deepEqual(gone.opened, [])
  assert.equal(onb.claimed.has('p'), false)
  assert.equal(storage.size, 0)
})

test('switching project before the answer opens nothing, remembers nothing and releases the claim', async () => {
  reset()
  reply('GET /projects/p/master', NO_MASTER)
  reply('GET /projects/q/master', { ...NO_MASTER, sessionId: 'mq', state: 'ready' })
  const { opened, props, render } = onboardingHarness()
  render()
  props.projectId = 'q'
  props.view = blankDb({ project: project({ projectId: 'q' }) })
  render()
  await settle()
  assert.deepEqual(opened, [], 'no Master pane on q for p\'s answer')
  assert.equal(storage.has(`${onb.key}.p`), false, 'p was never shown, so it is not remembered')
  assert.equal(onb.claimed.has('p'), false)
})

test('an effect re-run (development double run) resumes the read instead of losing the open', async () => {
  reset()
  reply('GET /projects/p/master', NO_MASTER)
  const { harness, opened, props, render } = onboardingHarness()
  render()
  // Force the same effect to clean up and run again with unchanged inputs.
  props.view = blankDb({ milestones: [{ id: 'M1', title: 'x', tasks: [] }] })
  render()
  props.view = blankDb()
  render()
  await settle()
  assert.deepEqual(opened, ['@master'])
  assert.equal(calls.length, 1, 'one read only')
  harness.unmount()
})

/* ── quick actions ────────────────────────────────────────────────────────── */

test('quick actions: Master guide always; New milestone on a full db board; database switch on a legacy git board', async () => {
  reset()
  storage.set(`${onb.key}.p`, '1')
  const db = onboardingHarness().render()
  assert.equal(typeof db.onOpenMaster, 'function')
  assert.equal(typeof db.onAddMilestone, 'function')
  assert.equal(db.onInitDb, null)
  assert.equal(onboardingHarness({ compact: true }).render().onAddMilestone, null, 'the compact board has no roadmap editor')
  const legacy = onboardingHarness({ view: legacyGit() }).render()
  assert.equal(legacy.onAddMilestone, null)
  assert.equal(typeof legacy.onInitDb, 'function')
  assert.deepEqual(legacy.errors, [], 'the blank card explains roadmap-missing itself')
  const parse = [{ code: 'parse-error', message: 'x' }]
  assert.equal(onboardingHarness({ view: blankDb({ errors: parse }) }).render().errors, parse)
})

test('Master guide opens the Master; Add a milestone raises a new editor request each time', () => {
  reset()
  storage.set(`${onb.key}.p`, '1')
  const { opened, render } = onboardingHarness()
  const first = render()
  first.onOpenMaster()
  assert.deepEqual(opened, ['@master'])
  first.onAddMilestone()
  const second = render()
  assert.deepEqual(second.editorRequest, { nonce: 1, form: 'milestone-new' })
  second.onAddMilestone()
  assert.deepEqual(render().editorRequest, { nonce: 2, form: 'milestone-new' })
})

test('Use a database roadmap switches the legacy project to an empty database roadmap', async () => {
  reset()
  storage.set(`${onb.key}.p`, '1')
  reply('POST /projects/p/roadmap/source', blankDb())
  const { render } = onboardingHarness({ view: legacyGit() })
  render().onInitDb()
  assert.equal(render().busy, true)
  await settle()
  await settle()
  assert.deepEqual(calls.map(c => [c.method, c.path, c.body]), [
    ['POST', '/projects/p/roadmap/source', { source: 'db', mode: 'empty', baseConfigVersion: 3 }],
  ])
  const after = render()
  assert.equal(after.busy, false)
  assert.equal(after.error, null)
})

test('a failed database switch shows its error on the card', async () => {
  reset()
  storage.set(`${onb.key}.p`, '1')
  reply('POST /projects/p/roadmap/source', null, { status: 409, code: 'roadmap-empty' })
  const { render } = onboardingHarness({ view: legacyGit() })
  render().onInitDb()
  await settle()
  await settle()
  const state = render()
  assert.equal(state.error?.code, 'roadmap-empty')
  const card = expand(onb.blankCard({ ...state, t }))
  assert.ok(card.some(node => node.props?.role === 'alert'))
})

/* ── the blank card ───────────────────────────────────────────────────────── */

test('the blank card names the source case and shows only the actions it has', () => {
  const noop = () => {}
  const db = expand(onb.blankCard({ blank: { db: true, missing: false }, project: project(), onOpenMaster: noop, onAddMilestone: noop, onInitDb: null, t: keyT }))
  const actions = tree => tree.filter(node => node.type === 'button').map(node => node.props['data-onboarding-action'])
  assert.equal(db[0].props['data-roadmap-blank'], 'db')
  assert.deepEqual(actions(db), ['master', 'milestone'])
  assert.match(textOf(db[0]), /onboarding\.body\.db/)
  assert.match(textOf(db[0]), /onboarding\.step\.milestones/)
  const legacy = expand(onb.blankCard({ blank: { db: false, missing: true }, project: project(), onOpenMaster: noop, onAddMilestone: null, onInitDb: noop, t: keyT }))
  assert.equal(legacy[0].props['data-roadmap-blank'], 'missing')
  assert.deepEqual(actions(legacy), ['master', 'init-db'])
  assert.match(textOf(legacy[0]), /onboarding\.body\.missing\{"path":"ROADMAP\.md","base":"main"\}/)
  const plain = expand(onb.blankCard({ blank: null, t: keyT }))
  assert.equal(textOf(plain[0]), 'milestones.empty', 'any other empty board keeps the plain notice')
})

test('the Kanban board shows the blank card and no error banner on a blank db board', () => {
  reset()
  storage.set(`${onb.key}.p`, '1')
  const harness = hookHarness()
  const store = { snapshot: { projectId: 'p', view: blankDb(), connected: true, streamError: null, loadError: null } }
  const tree = expand(harness.render(() => hooks.kanbanBoard({ store, projects: [], t })))
  assert.equal(tree.filter(node => node.props?.['data-roadmap-blank'] === 'db').length, 1)
  assert.equal(tree.filter(node => node.props?.className === 'rb-errors').length, 0)
  assert.equal(tree.filter(node => node.props?.['data-kanban-column']).length, 0)
  assert.match(textOf(tree.find(node => node.props?.['data-roadmap-blank'])), /Start your roadmap/)
  // A legacy git project without its file: the card explains it, no roadmap-missing banner.
  const legacyStore = { snapshot: { projectId: 'p', view: legacyGit(), connected: true, streamError: null, loadError: null } }
  const legacy = expand(hookHarness().render(() => hooks.kanbanBoard({ store: legacyStore, projects: [], t })))
  assert.equal(legacy.filter(node => node.props?.['data-roadmap-blank'] === 'missing').length, 1)
  assert.equal(legacy.filter(node => node.props?.className === 'rb-errors').length, 0)
})

/* ── roadmap editor opened on New milestone ───────────────────────────────── */

test('an editor request opens the roadmap dialog on the New milestone form', async () => {
  reset()
  reply('GET /projects/p/roadmap', { source: 'db', version: 0, roadmap: null })
  const harness = hookHarness()
  const props = { store: hooks.store('onb'), projectId: 'p', view: blankDb(), t, openRequest: null }
  const render = () => {
    const out = harness.render(() => hooks.roadmapStore.tool(props))
    harness.flush()
    return out
  }
  assert.equal(render().filter(Boolean).some(node => node.type === 'dialog'), false)
  props.openRequest = { nonce: 1, form: 'milestone-new' }
  render()
  const dialog = render().filter(Boolean).find(node => node.type === 'dialog')
  assert.ok(dialog, 'the request opens the dialog')
  const panel = walk(dialog).find(node => node.type === hooks.roadmapStore.panel)
  assert.deepEqual(panel.props.initialForm, { nonce: 1, form: 'milestone-new' })

  // The panel starts in that form.
  const panelHarness = hookHarness()
  const renderPanel = () => {
    const out = panelHarness.render(() => hooks.roadmapStore.panel(panel.props))
    panelHarness.flush()
    return out
  }
  renderPanel()
  await settle()
  const form = walk(renderPanel()).find(node => typeof node.type === 'function' && node.props?.form?.kind === 'milestone-new')
  assert.ok(form, 'the New milestone form is open')
  assert.equal(form.props.form.baseVersion, 0)
})

/* ── copy ─────────────────────────────────────────────────────────────────── */

test('every onboarding copy key exists in English', () => {
  const keys = ['onboarding.title', 'onboarding.body.db', 'onboarding.body.git', 'onboarding.body.missing',
    'onboarding.step.milestones', 'onboarding.step.agents', 'onboarding.step.review',
    'onboarding.master', 'onboarding.addMilestone', 'onboarding.initDb', 'onboarding.initializing']
  for (const key of keys) assert.equal(typeof hooks.copy[key], 'string', key)
  const fragment = readFileSync(resolve(root, 'client/680-onboarding.js'), 'utf8')
  for (const [, key] of fragment.matchAll(/t\('(onboarding\.[\w.]+)'/g)) assert.equal(typeof hooks.copy[key], 'string', key)
})
