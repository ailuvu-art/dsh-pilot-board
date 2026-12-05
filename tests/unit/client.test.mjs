/**
 * Unit tests: the browser half loads through the module loader, registers the
 * `roadmap-board` tab and its body/title/main slots with inline English copy,
 * and keeps the bundle within the SPEC §8 rules (tokens only, no HTML sinks).
 *
 * The bundle is a plain script for the module loader (not an ES module) with
 * inline English copy.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const read = (path) => readFileSync(resolve(root, path), 'utf8')
const clientSource = read('client.js')

test('roadmap root can shrink and scroll inside the sidebar tab', () => {
  const css = clientSource.match(/\.rb-root\{([^}]*)\}/)?.[1] ?? ''
  assert.match(css, /(?:^|;)flex:1 1 auto(?:;|$)/)
  assert.match(css, /(?:^|;)min-height:0(?:;|$)/)
  assert.match(css, /(?:^|;)overflow-y:auto(?:;|$)/)
})

/* ── the page, as far as the bundle can tell ──────────────────────────────── */
// Deliberately NO `document.currentScript`: the bundle ships its dictionaries
// inline (like dsh-working-note), so it must load without reading its own tag.

const STYLE = { id: '', textContent: '' }
const created = []
const toasts = []
const streams = []

globalThis.document = {
  head: { appendChild() {} },
  body: {
    appendChild(node) {
      toasts.push(node)
    },
  },
  // No sheet in the document yet: the bundle injects one.
  getElementById: () => null,
  createElement: (tag) => {
    if (tag !== 'style') throw new Error(`unexpected element ${tag}`)
    created.push(STYLE)
    return STYLE
  },
}

/**
 * The browser's EventSource, scripted: a connection opens asynchronously and
 * delivers nothing until a test calls `frame()`, because every real frame is a
 * BoardView and a test always wants to say which one.
 */
globalThis.EventSource = class {
  constructor(url) {
    this.url = url
    this.onopen = null
    this.onmessage = null
    this.onerror = null
    this.closed = false
    streams.push(this)
    setTimeout(() => {
      if (!this.closed) this.onopen?.()
    }, 0)
  }

  /** Deliver one BoardView frame, as the Host does after a mutation. */
  frame(view) {
    this.onmessage?.({ data: JSON.stringify(view) })
  }

  close() {
    this.closed = true
  }
}

/** Every request the bundle makes, in order. */
const requests = []
/** A fetch that fails every request with one canned response. */
const failingFetch = (_match, response) => async (url, init = {}) => {
  requests.push({ url, method: init.method ?? 'GET', body: init.body, headers: init.headers ?? {}, credentials: init.credentials })
  return response
}
const defaultFetch = async (url, init = {}) => {
  requests.push({ url, method: init.method ?? 'GET', body: init.body, headers: init.headers ?? {}, credentials: init.credentials })
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => ({
      v: 1,
      project: { projectId: 'p1', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md', baseCommit: 'abcdef1234' },
      title: 'Demo',
      errors: [],
      milestones: [{ id: 'M1', title: 'Foundation', description: '', progress: { done: 0, total: 0 }, tasks: [] }],
      removedTasks: [],
      updatedAt: 1,
    }),
  }
}
globalThis.fetch = defaultFetch

/* ── timers ───────────────────────────────────────────────────────────────── */

/**
 * The browser fires a 0 ms timer on the next turn, before pending immediates;
 * Node would run it after every `setImmediate`. A test Host must not depend on
 * that difference, so main-milestone 0 ms timers run on the next microtask.
 */
const nodeSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (handler, delay = 0, ...rest) => {
  if (delay <= 0 && typeof handler === 'function') {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) handler(...rest)
    })
    return { unref() {}, cancel: () => { cancelled = true } }
  }
  return nodeSetTimeout(handler, delay, ...rest)
}

/* ── stub `react`: plain objects, hooks return their initial value ────────── */

const hookNames = [
  'useCallback', 'useEffect', 'useMemo', 'useRef', 'useState', 'useSyncExternalStore',
  'useLayoutEffect', 'useId', 'useTransition', 'useDeferredValue', 'useContext', 'useReducer',
]
/** A class-component base: enough for an error boundary rendered by `boundaryHost`. */
class StubComponent {
  constructor(props) {
    this.props = props
    this.state = {}
  }

  setState(next) {
    this.state = { ...this.state, ...(typeof next === 'function' ? next(this.state, this.props) : next) }
  }
}
StubComponent.prototype.isReactComponent = {}
const stubReact = { Fragment: Symbol('Fragment'), createElement, Component: StubComponent }
/** The default hooks: every hook returns its initial value and no effect runs. */
const STUB_HOOKS = {}
/** What the bundle's hooks call right now; a test may swap in `hookHarness()` (the bundle destructures React once). */
let currentHooks = STUB_HOOKS
for (const name of hookNames) {
  stubReact[name] = (...args) => currentHooks[name](...args)
  STUB_HOOKS[name] = {
    useCallback: (fn) => fn,
    useEffect: () => undefined,
    useLayoutEffect: () => undefined,
    useMemo: (fn) => fn(),
    useRef: (value) => ({ current: value }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useReducer: (reducer, value) => [value, () => {}],
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    useId: () => ':r0:',
    useTransition: () => [false, (fn) => fn()],
    useDeferredValue: (value) => value,
    useContext: () => ({}),
  }[name]
}

function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && typeof child !== 'boolean')
  return { type, props: { ...(props ?? {}), children: flat } }
}

/* ── load the bundle the way __ModuleLoader__ does ────────────────────────── */

let registered
globalThis.window = { __ModuleLoader__: { load: (entry) => { registered = entry } } }
new Function(clientSource)()
assert.equal(typeof registered, 'object', 'the bundle registers with the module loader')
// DSH loads a bundle by the package name and fails one that registers another id,
// so the loader id must equal the manifest name rather than a second literal.
assert.equal(registered.id, JSON.parse(read('package.json')).name)

const face = registered.factory((specifier) => {
  if (specifier === 'react') return stubReact
  // Any other module-table word is optional to the bundle and must be guarded.
  throw new Error(`unexpected module request: ${specifier}`)
})

/* ── helpers over the rendered element tree ───────────────────────────────── */

const CSS = read('client.js')
const hooks = face.testHooks()
const t = hooks.t

/** Every element of a tree, depth first. */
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

/**
 * The text of a rendered node, children included. Function components are
 * called (the hooks are stubs), so a board's nested Header counts as text.
 * @param {unknown} node
 * @param {number} [depth] guard against a component that returns itself
 */
function textOf(node, depth = 0) {
  if (node === null || node === undefined || depth > 40) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(child => textOf(child, depth)).join('')
  if (typeof node !== 'object') return ''
  if (typeof node.type === 'function' && node.type.prototype?.isReactComponent) return textOf(new node.type(node.props ?? {}).render(), depth + 1)
  if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}), depth + 1)
  return textOf(node.props?.children, depth + 1)
}

/* ── the face ─────────────────────────────────────────────────────────────── */

test('the face exports apply, inject, and the test hooks, at module level', () => {
  // `apply`/`inject` are what the module system acts on; `testHooks` is an inert helper.
  assert.deepEqual(Object.keys(face).sort(), ['apply', 'inject', 'testHooks'])
  assert.equal(typeof face.apply, 'function')
  assert.equal(typeof face.testHooks().renderSnapshot, 'function')
  // uiWorkspace is NOT injected: a missing service would hold activation.
  assert.deepEqual(face.inject, ['slots', 'sidebarRightTabs', 'layout'])
})

test('apply registers the tab type and slots with inline English copy', () => {
  const tabs = []
  const slots = []
  const effects = []
  const opened = []
  const ctx = {
    effect(fn, label) {
      effects.push(label)
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    sidebarRightTabs: { register: (definition) => { tabs.push(definition); return () => {} } },
    slots: {
      inject: (name, callback) => { callback(); return () => {} },
      register: (options, component) => { slots.push({ ...options, component }); return () => {} },
    },
    // Only reachable via `ctx.get` / `ctx.uiWorkspace`: not declared in inject.
    uiWorkspace: { openSession: (target) => { opened.push(target) } },
    get(name) {
      if (name === 'uiWorkspace') return this.uiWorkspace
      throw new Error(`cannot get property "${name}" without inject`)
    },
  }
  face.apply(ctx)

  // Tab type: unique id, the road map kind, a guide entry, an English title.
  assert.equal(tabs.length, 1)
  const tab = tabs[0]
  assert.equal(tab.id, 'dsh-roadmap-board')
  assert.equal(tab.kind, 'roadmap-board')
  assert.equal(tab.priority, 'extension')
  assert.equal(tab.keepMounted, true)
  assert.equal(tab.title(''), 'Roadmap')
  assert.equal(tab.guide.length, 1)
  assert.equal(tab.guide[0].title(), 'Roadmap board')
  assert.equal(tab.guide[0].description(), hooks.copy['tab.guideDescription'])

  // Slots: the body and the live title, both keyed by the tab id, without a locale namespace.
  assert.deepEqual(slots.map(slot => slot.name), [
    'sidebar.right.pane.tab', 'roadmap.task.conversation.sidebar', 'sidebar.right.pane.tab.title',
    'main', 'roadmap.task.conversation', 'sidebar.panellist',
  ])
  for (const slot of slots.filter(slot => ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title', 'main'].includes(slot.name))) {
    assert.equal(slot.key, 'dsh-roadmap-board')
    assert.equal('locale' in slot, false)
    assert.equal(typeof slot.component, 'function')
  }
  // M9.1: the Kanban panel's left-sidebar entry addresses the `main` key by the same id.
  const entry = slots.find(slot => slot.name === 'sidebar.panellist')
  assert.equal(entry.id, 'dsh-roadmap-board')
  assert.equal('locale' in entry, false)
  assert.equal(entry.label(), 'Roadmap board')
  assert.equal(typeof entry.component, 'function')

  // Every registration rides an effect so an unload removes it.
  assert.ok(effects.includes('roadmap-board: tab type'))

  // A stylesheet is injected once, token-coloured only.
  assert.equal(created.length, 1)
  assert.match(STYLE.textContent, /--dsw-alias-label-primary/)
  for (const literal of ['#', 'rgb(', 'hsl(']) {
    assert.equal(/var\(--dsw-alias-[a-z0-9-]+\)/.test(STYLE.textContent), true, `${literal}: tokens present`)
  }

  // The body renders while the first frame is pending (no Host round-trip yet).
  const body = slots[0].component({ sessionId: 's1' })
  const bodyText = textOf(body)
  assert.match(bodyText, /Roadmap|Loading the board/)
  assert.equal(streams.length, 0, 'no stream before the mount effect runs')

  // The title uses the inline English `t` directly.
  const title = slots.find(slot => slot.name === 'sidebar.right.pane.tab.title').component({ sessionId: 's1' })
  assert.match(textOf(title), /Roadmap/)

  // Claimant navigation is only called through the lazily resolved service.
  assert.deepEqual(opened, [])
})

test('sidebar opens the exact full-board project on each navigation, even if the panel stays mounted', () => {
  const selected = []
  const slots = applyWith({ layout: { selectPanel: id => selected.push(id) } })
  const sidebar = slots.find(slot => slot.name === 'sidebar.right.pane.tab').component({ sessionId: 's1' })
  const panel = slots.find(slot => slot.name === 'main').component()
  let unsubscribe
  let notifications = 0
  const previous = currentHooks
  currentHooks = {
    ...STUB_HOOKS,
    useSyncExternalStore(subscribe, getSnapshot) {
      unsubscribe ??= subscribe(() => { notifications += 1 })
      return getSnapshot()
    },
  }
  try {
    panel.type(panel.props) // Mount the full panel before any sidebar request.
  } finally {
    currentHooks = previous
  }
  const keys = []
  try {
    for (const project of ['same-repo:b', 'same-repo:a', 'same-repo:b', 'same-repo:b']) {
      sidebar.props.onOpenFull(project)
      const child = panel.type(panel.props)
      keys.push(child.props.key)
      const board = child.type(child.props)
      assert.equal(board.props.store.projectId, project)
    }
  } finally {
    unsubscribe?.()
  }
  assert.equal(notifications, 4, 'each request reaches the mounted panel')
  assert.equal(new Set(keys).size, 4, 'repeat opens reset any manual picker selection')
  assert.deepEqual(selected, Array(4).fill('dsh-roadmap-board'))
})

/** Store teardown from the last apply(): drops every store a test created. */
let applyTeardown = () => {}

/**
 * Apply against a minimal context and return the registrations. The previous
 * apply's stores are dropped first, so a workspace registered by one test can
 * never leak into another.
 */
function applyWith(ctx) {
  applyTeardown()
  const slots = []
  const services = {
    effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (name, callback) => { callback(); return () => {} },
      register: (options, component) => { slots.push({ ...options, component }); return () => {} },
    },
    ...ctx,
  }
  face.apply(services)
  applyTeardown = () => face.testHooks().clear()
  return slots
}

const CLAIMANT_VIEW = {
  v: 1,
  project: { projectId: 'p1', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md', baseCommit: 'abcdef12' },
  title: 'Demo',
  errors: [],
  milestones: [{
    id: 'M1', title: 'Foundation', progress: { done: 0, total: 1 },
    tasks: [{
      id: 'M1.1', title: 'CI setup', description: '', doneWhen: null, depends: [],
      status: 'review',
      claim: { sessionId: 'sess-claimant-1', worktree: '/repo', branch: 'main', at: 1 },
      lastSummary: 'done', timeline: [],
    }],
  }],
  removedTasks: [],
  updatedAt: 2,
}

/** Open `taskId`'s drawer on a rendered KanbanBoard and return its TaskCard element. */
function drawerCard(board, taskId) {
  const harness = hookHarness()
  const render = () => harness.render(() => board.type(board.props))
  walk(render()).find(node => node.type?.name === 'KanbanColumn').props.onOpen(taskId)
  const drawer = findComponent(render(), 'KanbanDrawer')
  assert.ok(drawer !== undefined, `the ${taskId} drawer opens`)
  const card = findComponent(drawer.type(drawer.props), 'TaskCard')
  assert.ok(card !== undefined, `the ${taskId} task card renders in the drawer`)
  return card
}

function claimantCard(slots, sessionId) {
  face.testHooks().renderSnapshot(CLAIMANT_VIEW, (key) => key, sessionId)
  const sidebar = slots[0].component({ sessionId })
  const board = findComponent(sidebar, 'KanbanBoard')
  assert.ok(board !== undefined, 'the compact Kanban board renders directly in the sidebar')
  return drawerCard(board, 'M1.1')
}

test('the claimant link is resolved lazily and called with the Session id', async () => {
  const opened = []
  const slots = applyWith({
    get: (name) => {
      if (name === 'uiWorkspace') return { openSession: (target) => { opened.push(target) } }
      return undefined
    },
  })
  const card = claimantCard(slots, 's-claim')
  assert.equal(typeof card.props.handlers?.openSession, 'function', 'the claimant link is bound')
  const result = await card.props.handlers.openSession('sess-claimant-1')
  assert.deepEqual(result, { ok: true })
  // SessionTarget = SessionId | SubagentAddress, so the id string is the target.
  assert.deepEqual(opened, ['sess-claimant-1'], 'openSession receives the id string')
  face.testHooks().reset('s-claim')
})

test('without uiWorkspace at apply time the board still registers; a later one is used', async () => {
  let workspace
  const slots = applyWith({ get: (name) => (name === 'uiWorkspace' ? workspace : undefined) })
  assert.equal(slots.length, 6, 'every slot registers without the optional services')
  // No service yet: the link answers, and the board says why it did not open.
  const early = await claimantCard(slots, 's-late').props.handlers.openSession('sess-claimant-1')
  assert.deepEqual(early, { ok: false, code: 'no-workspace' })
  // The service arrives after activation: the per-click lookup picks it up.
  const opened = []
  workspace = { openSession: (target) => { opened.push(target) } }
  const later = await claimantCard(slots, 's-late').props.handlers.openSession('sess-claimant-1')
  assert.deepEqual(later, { ok: true })
  assert.deepEqual(opened, ['sess-claimant-1'])
  face.testHooks().reset('s-late')
})

test('a refused navigation is reported as a code, never thrown', async () => {
  const slots = applyWith({
    // openSession -> sessions.retain throws for an id this client does not know.
    get: (name) => (name === 'uiWorkspace'
      ? { openSession: () => { throw new Error('sessions.retain: unknown session s-x') } }
      : undefined),
  })
  const result = await claimantCard(slots, 's-refuse').props.handlers.openSession('s-x')
  assert.equal(result.ok, false)
  assert.match(result.code, /unknown session s-x/)
  face.testHooks().reset('s-refuse')
})

/** The first element of `name` in a tree, calling function components as it goes. */
function findComponent(node, name, depth = 0) {
  if (node === null || node === undefined || typeof node !== 'object' || depth > 40) return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findComponent(child, name, depth)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (typeof node.type === 'function') {
    if (node.type.name === name) return node
    return findComponent(node.type(node.props ?? {}), name, depth + 1)
  }
  return findComponent(node.props?.children, name, depth + 1)
}

test('a shell without uiWorkspace or sidebarRightTabs still activates', () => {
  const slots = []
  const ctx = {
    effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    slots: {
      inject: (name, callback) => { callback(); return () => {} },
      register: (options, component) => { slots.push({ ...options, component }); return () => {} },
    },
  }
  assert.doesNotThrow(() => face.apply(ctx))
  assert.equal(slots.length, 6)
  assert.doesNotThrow(() => slots[0].component({ sessionId: 's-shell' }))
})

/* ── copy ─────────────────────────────────────────────────────────────────── */

test('COPY is a frozen table of non-empty English strings and t interpolates {name} placeholders', () => {
  assert.equal(Object.isFrozen(hooks.copy), true)
  const keys = Object.keys(hooks.copy)
  assert.ok(keys.length > 250)
  for (const key of keys) {
    assert.equal(typeof hooks.copy[key], 'string', key)
    assert.notEqual(hooks.copy[key].trim(), '', `${key} is empty`)
  }
  assert.equal(hooks.t('kanban.inboxCount', { count: 3 }), 'Inbox (3)')
  assert.equal(hooks.t('kanban.inboxCount', { count: null }), 'Inbox ()')
  assert.equal(hooks.t('integrate.qaCounts', { passed: 4, total: 5 }), '4/5 criteria passed')
  assert.equal(hooks.t('unknown.key'), 'unknown.key')
})

/* ── colours and strings ──────────────────────────────────────────────────── */


test('client.js uses no colour literals outside the alias tokens', () => {
  const findAll = (pattern) => clientSource.match(pattern) ?? []
  assert.ok(clientSource.includes('const CSS = '), 'the stylesheet is inline')
  const css = clientSource.match(/const CSS = `([\s\S]*?)`\n/)?.[1] ?? ''
  assert.deepEqual(findAll(/#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z_-])/g), [], 'no hex colours')
  assert.deepEqual(findAll(/\brgba?\(|\bhsla?\(/g), [], 'no rgb()/hsl() colours')
  // A colour word is only a literal inside a style: `white-space` and prose are not.
  assert.deepEqual(css.match(/:(?:[^;{}]*[\s])?(?:red|green|blue|orange|purple|yellow|black|white|gray|grey)(?:[\s;]|$)/g) ?? [], [], 'no colour words in CSS')
  // Every `--dsw-*` token in the sheet is an alias (colour) or a sanctioned radius token.
  assert.ok(css.length > 1000, 'the stylesheet was extracted')
  const tokens = new Set(css.match(/--dsw-[a-z0-9-]+/g) ?? [])
  assert.ok(tokens.size > 10, 'the sheet uses theme tokens')
  for (const token of tokens) {
    assert.match(token, /^--dsw-(?:alias-[a-z0-9-]+|radius-(?:xs|sm|md|lg|xl))$/, token)
  }
})

test('the copy is inline; the bundle never reads its own <script> tag', () => {
  assert.match(clientSource, /const COPY = Object\.freeze\(\{/, 'inline English copy')
  assert.equal(clientSource.includes('currentScript'), false, 'no document.currentScript')
  assert.equal(clientSource.includes('new Function'), false, 'no source evaluation at runtime')
})

test('client.js never inserts Host text as HTML', () => {
  // Descriptions and summaries are plain text; a markup sink would be an XSS path.
  for (const banned of ['dangerouslySetInnerHTML', 'insertAdjacentHTML', 'innerHTML', 'outerHTML']) {
    assert.equal(clientSource.includes(`.${banned}`), false, `${banned} sink`)
  }
})

test('the icon is a 24px currentColor glyph', () => {
  const icon = read('icon.svg')
  assert.match(icon, /viewBox="0 0 24 24"/)
  assert.match(icon, /currentColor/)
  assert.equal(/#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z_-])/.test(icon), false)
  for (const banned of ['<script', 'onload=', '<foreignObject', '<image', 'href=', 'xlink']) {
    assert.equal(icon.includes(banned), false, banned)
  }
})

/* ── transport ────────────────────────────────────────────────────────────── */

/** Await a request and report whether it failed, and why. */
async function settled(promise) {
  try {
    return { ok: true, value: await promise }
  } catch (error) {
    return { ok: false, error }
  }
}

test('every mutation sends a JSON object and survives a no-content answer', async () => {
  const hooksNow = face.testHooks()
  hooksNow.reset()
  requests.length = 0
  // /view?projectId= is a read, and it is what gives later mutations a project.
  await hooksNow.requests.view('p1')
  const view = await hooksNow.requests.reload()
  assert.equal(view.title, 'Demo')
  await hooksNow.requests.task('M1.1', 'approve', {})
  await hooksNow.requests.task('M1.1', 'feedback', { text: 'please fix' })
  await hooksNow.requests.task('M1.1', 'release', {})
  await hooksNow.requests.settings('p1', { baseBranch: 'trunk' })
  const mutations = requests.filter(entry => entry.method !== 'GET')
  assert.deepEqual(mutations.map(entry => `${entry.method} ${entry.url.replace(/^\/api\/roadmap-board/, '')}`), [
    'POST /reload',
    'POST /tasks/M1.1/approve',
    'POST /tasks/M1.1/feedback',
    'POST /tasks/M1.1/release',
    'PUT /projects/p1/settings',
  ])
  for (const entry of mutations) {
    // readBody() requires a JSON object; without this header a stricter API answers 415.
    assert.equal(entry.headers['content-type'], 'application/json', `${entry.method} ${entry.url}`)
    assert.equal(typeof entry.body, 'string')
    assert.equal(typeof JSON.parse(entry.body), 'object')
    assert.equal(entry.credentials, 'same-origin')
  }
  assert.deepEqual(JSON.parse(mutations[0].body), { projectId: 'p1' })
  assert.deepEqual(JSON.parse(mutations[3].body), { projectId: 'p1' })
  assert.deepEqual(JSON.parse(mutations[4].body), { baseBranch: 'trunk' })
  for (const entry of requests.filter(item => item.method === 'GET')) assert.equal(entry.body, undefined)
  hooksNow.reset()
})

test('a { code, message } error body becomes an inline error code', async () => {
  const hooksNow = face.testHooks()
  hooksNow.reset()
  await hooksNow.requests.view('p1')
  globalThis.fetch = failingFetch((url) => url.includes('/tasks/'), {
    ok: false, status: 409, statusText: 'Conflict',
    json: async () => ({ code: 'invalid-transition', message: 'Task M1.1 cannot be approved from todo.' }),
  })
  try {
    const outcome = await settled(hooksNow.requests.task('M1.1', 'approve', {}))
    assert.equal(outcome.ok, false)
    assert.equal(outcome.error.code, 'invalid-transition', 'the Host code is kept')
    assert.equal(outcome.error.message, 'Task M1.1 cannot be approved from todo.')
    assert.equal(outcome.error.status, 409)
  } finally {
    globalThis.fetch = defaultFetch
  }
  hooksNow.reset()
})

test('a 415 is reported by code, so the UI can label it', async () => {
  const hooksNow = face.testHooks()
  hooksNow.reset()
  await hooksNow.requests.view('p1')
  globalThis.fetch = failingFetch(() => false, {
    ok: false, status: 415, statusText: 'Unsupported Media Type', json: async () => ({ code: 'unsupported-media-type', message: 'Send application/json.' }),
  })
  try {
    const outcome = await settled(hooksNow.requests.reload())
    assert.equal(outcome.ok, false)
    assert.equal(outcome.error.status, 415)
    assert.equal(outcome.error.code, 'unsupported-media-type')
    // The UI has copy for unknown codes too: it never renders a raw stack.
    assert.equal(hooks.t('error.unknown', { code: outcome.error.code }), 'Something went wrong (unsupported-media-type).')
  } finally {
    globalThis.fetch = defaultFetch
  }
  hooksNow.reset()
})

/* ── helpers and the rendered board ───────────────────────────────────────── */

/** A BoardView with every shape the UI branches on (SPEC §9). */
const VIEW = {
  v: 1,
  project: {
    projectId: 'p1', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md',
    baseCommit: 'abcdef1234567890abcdef1234567890abcdef12',
  },
  title: 'Demo project',
  errors: [
    { code: 'duplicate-id', message: 'M1.2 is defined twice', line: 12 },
    { code: 'orphan-state', message: 'M9.9 has state but no roadmap entry' },
  ],
  milestones: [
    {
      id: 'M1', title: 'Foundation', description: '**Goal:** get the basics in place.',
      progress: { done: 1, total: 2 },
      tasks: [
        {
          id: 'M1.1', title: 'CI setup',
          description: '# Pipeline\nRun on every PR.\n- Depends: —',
          doneWhen: 'pipeline green on PR', depends: [],
          status: 'done',
          claim: { sessionId: 'sess-aaaaaaaaaaaaaaaaaaaaaaaa', worktree: '/repo/.worktrees/ci', branch: 'feat/ci', at: 1_000 },
          lastSummary: 'Added the workflow.',
          timeline: [
            { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 'sess-a', worktree: '/repo/.worktrees/ci', branch: 'feat/ci', at: 1_000 },
            { seq: 2, taskId: 'M1.1', kind: 'submit', actor: 'agent', sessionId: 'sess-a', text: 'Added the workflow.', at: 2_000 },
            { seq: 3, taskId: 'M1.1', kind: 'approve', actor: 'human', at: 3_000 },
          ],
        },
        {
          id: 'M1.2', title: 'Database schema', description: '', doneWhen: null, depends: ['M1.1'],
          status: 'review',
          claim: { sessionId: 'sess-bbbbbbbbbbbbbbbbbbbb', worktree: '/repo/.worktrees/db', branch: 'feat/db', at: 4_000 },
          lastSummary: 'Migration plus seed data.\nWaiting for a look.',
          timeline: [
            { seq: 4, taskId: 'M1.2', kind: 'claim', actor: 'agent', sessionId: 'sess-b', at: 4_000 },
            { seq: 5, taskId: 'M1.2', kind: 'block', actor: 'agent', sessionId: 'sess-b', text: 'Needs the CI cache', at: 5_000 },
            { seq: 6, taskId: 'M1.2', kind: 'unblock', actor: 'agent', sessionId: 'sess-b', at: 6_000 },
            { seq: 7, taskId: 'M1.2', kind: 'feedback', actor: 'human', text: 'Please add index', at: 7_000 },
            { seq: 8, taskId: 'M1.2', kind: 'submit', actor: 'agent', sessionId: 'sess-b', text: 'Migration plus seed data.', at: 8_000 },
          ],
        },
      ],
    },
    {
      id: 'M2', title: 'Core features', description: '', progress: { done: 0, total: 1 },
      tasks: [
        {
          id: 'M2.1', title: 'Login', description: 'Not started.', doneWhen: null, depends: ['M1.2', 'M1.1', 'M0.9'],
          status: 'todo', claim: null, lastSummary: null, timeline: [],
        },
      ],
    },
  ],
  removedTasks: [
    {
      id: 'M9.9', title: 'Old idea', description: '', doneWhen: null, depends: [],
      status: 'blocked',
      claim: { sessionId: 'sess-c', worktree: '/repo', branch: 'HEAD@abc1234', at: 9_000 },
      lastSummary: null,
      timeline: [{ seq: 9, taskId: 'M9.9', kind: 'block', actor: 'system', text: 'auto-released', at: 9_500 }],
    },
  ],
  updatedAt: 9_500,
}

test('Markdown descriptions become plain text', () => {
  assert.equal(hooks.plainText('# Title\n**bold** and _it_ and `code`'), 'Title\nbold and it and code')
  assert.equal(hooks.plainText('- one\n- two\n1. three'), '• one\n• two\n1. three')
  assert.equal(hooks.plainText('[link](https://example.test) ![alt](x.png)'), 'link alt')
  assert.equal(hooks.plainText('> quoted\n\n```\ncode block\n```'), 'quoted\n\ncode block')
  assert.equal(hooks.plainText('snake_case_name stays'), 'snake_case_name stays')
  assert.equal(hooks.plainText(undefined), '')
  assert.equal(hooks.plainText('   '), '')
})

test('pure helpers describe the board', () => {
  assert.deepEqual({ ...hooks.overallProgress(VIEW) }, { done: 1, total: 3, percent: 33 })
  assert.deepEqual({ ...hooks.overallProgress(null) }, { done: 0, total: 0, percent: 0 })

  const index = hooks.taskIndex(VIEW)
  assert.deepEqual([...index.keys()], ['M1.1', 'M1.2', 'M2.1', 'M9.9'])
  assert.equal(index.get('M1.1').milestoneId, 'M1')
  assert.equal(index.get('M9.9').removed, true)

  // Release / Reopen / Mark as done follow SPEC §5 (2026-12-02 design).
  assert.deepEqual(hooks.actionsAllowed('todo'), ['mark-done'])
  assert.deepEqual(hooks.actionsForTask({ status: 'todo', claim: null }), ['mark-done'])
  assert.deepEqual(hooks.actionsForTask({ status: 'todo', claim: { sessionId: 's1' } }), [], 'a claimed To Do card is never completed here')
  assert.deepEqual(hooks.actionsAllowed('in_progress'), ['release'])
  assert.deepEqual(hooks.actionsAllowed('review'), ['release'])
  assert.deepEqual(hooks.actionsAllowed('done'), ['reopen'])
  assert.deepEqual(hooks.actionsAllowed(undefined), [])

  assert.equal(hooks.relativeTime(10_000, 15_000, t), 'just now')
  assert.equal(hooks.relativeTime(0, 60_000 * 12, t), '12m ago')
  assert.equal(hooks.relativeTime(0, 3_600_000 * 5, t), '5h ago')
  assert.equal(hooks.relativeTime(0, 86_400_000 * 3, t), '3d ago')
  assert.equal(hooks.relativeTime(undefined, Date.now(), t), '')

  // TaskView timelines arrive oldest first; the card shows newest first.
  assert.deepEqual(hooks.timelineOfTask(VIEW.milestones[0].tasks[0]).map(event => event.seq), [3, 2, 1])
})

test('the board renders a full BoardView without throwing', () => {
  const count = hooks.renderSnapshot(VIEW)
  assert.ok(count > 40, `rendered ${count} elements`)
  assert.equal(hooks.snapshot('render-session').view.title, 'Demo project')
})

test('the board renders every degraded frame shape', () => {
  const shapes = [
    ['null view', null],
    ['empty roadmap', { ...VIEW, title: null, milestones: [], removedTasks: [], errors: [] }],
    ['no project block', { ...VIEW, project: undefined }],
    ['task without claim or timeline', {
      ...VIEW,
      milestones: [{ id: 'M1', title: 'Only', description: '', progress: undefined, tasks: [{ id: 'M1.1', title: 'Bare', status: 'todo' }] }],
      removedTasks: undefined,
      errors: undefined,
    }],
    ['unknown status, kind, and actor', {
      ...VIEW,
      milestones: [{
        ...VIEW.milestones[0],
        tasks: [{ ...VIEW.milestones[0].tasks[0], status: 'mystery', timeline: [{ seq: 1, kind: 'mystery', actor: 'mystery', at: 1 }] }],
      }],
    }],
    ['milestone with no tasks', { ...VIEW, milestones: [{ id: 'M3', title: 'Later', progress: { done: 0, total: 0 } }], removedTasks: [] }],
    ['malformed lists', { ...VIEW, milestones: [null, { id: 'M4' }], removedTasks: [null, { title: 'no id' }], errors: [null] }],
  ]
  for (const [label, view] of shapes) {
    assert.doesNotThrow(() => hooks.renderSnapshot(view, t, 'render-shapes'), label)
  }
})

test('a tab without a Session renders the session error, not a crash', () => {
  // No Session and no view: the board explains it instead of crashing.
  assert.doesNotThrow(() => hooks.renderSnapshot(null, t, ''))
  // A Session whose resolution failed shows the Host's code through the copy.
  const count = hooks.renderSnapshot(null, t, 'no-session-case', { code: 'not-a-project', message: 'not a repo' })
  assert.ok(count > 0, 'the shell renders')
  const store = hooks.store('no-session-case')
  assert.equal(store.snapshot.loadError?.code, 'not-a-project')
  hooks.reset('no-session-case')
})

/* ── a test-controlled Host ───────────────────────────────────────────────── */

/**
 * A Host the test drives: every request answers from `route(url, init)` and
 * may be held open (`deferred: true`) so a response can arrive late.
 */
function hostFor(route) {
  const calls = []
  const held = []
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const entry = { url: String(url), method, body: init.body, headers: init.headers ?? {} }
    calls.push(entry)
    const answer = route(entry) ?? { view: viewFor('p1', { title: 'Demo' }) }
    if (answer.deferred === true) {
      let resolve
      const promise = new Promise((done) => { resolve = done })
      held.push({ entry, resolve: (response) => resolve(respond(response)) })
      return promise
    }
    return respond(answer)
  }
  return { fetchImpl, calls, held, release: (index = 0, response) => held[index].resolve(response) }
}

const respond = (answer) => ({
  ok: answer.ok ?? true,
  status: answer.status ?? (answer.ok === false ? 400 : 200),
  statusText: answer.statusText ?? '',
  json: async () => (answer.body === undefined ? answer.view : answer.body),
})

/** One BoardView; `overrides` may replace the project id and title. */
function viewFor(projectId, { title = projectId } = {}) {
  return {
    v: 1,
    project: { projectId, repoName: `repo-${projectId}`, baseBranch: 'main', roadmapPath: 'ROADMAP.md', baseCommit: 'abcdef12' },
    title,
    errors: [],
    milestones: [{ id: 'M1', title: 'Foundation', description: '', progress: { done: 0, total: 0 }, tasks: [] }],
    removedTasks: [],
    updatedAt: 1,
  }
}

/**
 * Let a request chain settle: a few rounds also waits on any timers the store
 * would have passed on the way. Kept explicit so a test reads as: act, await.
 */
const flush = async (rounds = 30) => {
  for (let round = 0; round < rounds; round += 1) await new Promise((resolve) => setImmediate(resolve))
}

/**
 * A context whose `effect` runs like a mount. Returns the slots, the opened
 * claimant targets and the effects' disposers.
 */
function mountHarness({ get } = {}) {
  const slots = []
  const opened = []
  const disposers = []
  const cleanups = []
  const ctx = {
    effect(fn, label) {
      const dispose = fn()
      if (typeof dispose === 'function') {
        disposers.push({ label, dispose })
        cleanups.push(() => dispose())
      }
      return () => {}
    },
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (name, callback) => { callback(); return () => {} },
      register: (options, component) => { slots.push({ ...options, component }); return () => {} },
    },
    get: get ?? ((name) => (name === 'uiWorkspace'
      ? { openSession: (target) => { opened.push(target) } }
      : undefined)),
  }
  face.apply(ctx)
  return { slots, opened, ctx, teardown: () => { for (const fn of cleanups.splice(0)) fn() } }
}

/** Swap the global fetch for the duration of one test and restore it. */
async function withHost(route, work) {
  const previous = globalThis.fetch
  const host = hostFor(route)
  globalThis.fetch = host.fetchImpl
  try {
    return await work(host)
  } finally {
    globalThis.fetch = previous
  }
}

/* ── 1. stale mutation responses ──────────────────────────────────────────── */

test('a late answer never overwrites a newer project', async () => {
  await withHost((entry) => {
    if (entry.url.includes('/tasks/')) return { deferred: true }
    return { view: viewFor('p1', { title: 'Old title' }) }
  }, async (host) => {
    const h = face.testHooks()
    h.reset('s-stale')
    h.attach('s-stale')
    const store = h.store('s-stale')
    await h.requests.view('p1', 's-stale')
    assert.equal(store.snapshot.projectId, 'p1')
    // Start an action on p1, hold its answer.
    const pending = h.requests.task('M1.1', 'approve', {}, 's-stale')
    await flush()
    // Meanwhile the user picks another project: new generation, new project.
    globalThis.fetch = async () => respond({ view: viewFor('p2', { title: 'New title' }) })
    await h.requests.view('p2', 's-stale')
    assert.equal(store.snapshot.projectId, 'p2')
    assert.equal(store.snapshot.view.title, 'New title')
    // The old answer arrives late: it must be ignored, not painted over p2.
    host.release(0, { ok: true, view: viewFor('p1', { title: 'Stale title' }) })
    await pending
    assert.equal(store.snapshot.projectId, 'p2')
    assert.equal(store.snapshot.view.title, 'New title', 'stale view ignored')
    h.reset('s-stale')
  })
})

test('a late answer from another project id is ignored even at the same generation', async () => {
  await withHost((entry) => (entry.url.includes('/tasks/') ? { deferred: true } : { view: viewFor('p1') }), async (host) => {
    const h = face.testHooks()
    h.reset('s-guard')
    h.attach('s-guard')
    const store = h.store('s-guard')
    await h.requests.view('p1', 's-guard')
    const pending = h.requests.task('M1.1', 'approve', {}, 's-guard')
    await flush()
    // The Host answers about a different project (a bug or a rename): refuse it.
    host.release(0, { ok: true, view: viewFor('p9', { title: 'Not mine' }) })
    await pending
    assert.equal(store.snapshot.projectId, 'p1')
    assert.notEqual(store.snapshot.view?.title, 'Not mine')
    h.reset('s-guard')
  })
})

/* ── 2. unmount refuses work ──────────────────────────────────────────────── */

test('no request, stream or reconnect happens after the last detach', async () => {
  await withHost(() => ({ view: viewFor('p1') }), async (host) => {
    const h = face.testHooks()
    h.reset('s-detach')
    const store = h.store('s-detach')
    h.attach('s-detach')
    await flush()
    assert.equal(store.attached, 1)
    assert.ok(store.source !== null, 'attached: one stream')
    h.detach('s-detach')
    assert.equal(store.source, null, 'detached: the stream is closed')
    const calls = host.calls.length
    // A late callback (a reconnect timer that already fired) must do nothing.
    await flush()
    assert.equal(host.calls.length, calls, 'no request after detach')
    assert.equal(streams.filter(stream => !stream.closed).length, 0, 'no open stream after detach')
    // A mutation on a detached store is refused before it reaches the Host.
    const refused = await settled(face.testHooks().requests.reload('s-detach'))
    assert.equal(refused.ok, false)
    assert.equal(host.calls.length, calls, 'a detached store sends nothing')
    h.reset('s-detach')
  })
})

test('detaching while a view request is in flight drops the answer', async () => {
  await withHost(() => ({ deferred: true }), async (host) => {
    const h = face.testHooks()
    h.reset('s-inflight')
    h.attach('s-inflight')
    const store = h.store('s-inflight')
    await flush()
    assert.equal(host.held.length, 1, 'one view request is pending')
    h.detach('s-inflight')
    host.release(0, { ok: true, view: viewFor('p1', { title: 'Too late' }) })
    await flush()
    assert.equal(store.snapshot.view, null, 'the detached store ignored the answer')
    assert.ok(store.generation > 0, 'the generation moved on detach')
    h.reset('s-inflight')
  })
})

/* ── 3. one store per Session ─────────────────────────────────────────────── */

test('two Sessions get two independent stores and streams', async () => {
  await withHost((entry) => {
    const sessionId = new URL(entry.url, 'http://x').searchParams.get('sessionId')
    return { view: viewFor(sessionId === 'sess-A' ? 'proj-A' : 'proj-B', { title: sessionId === 'sess-A' ? 'Board A' : 'Board B' }) }
  }, async () => {
    const h = face.testHooks()
    h.reset('sess-A')
    h.reset('sess-B')
    const a = h.store('sess-A')
    const b = h.store('sess-B')
    assert.notEqual(a, b, 'one store per Session')
    h.attach('sess-A')
    h.attach('sess-B')
    await flush()
    assert.equal(a.snapshot.projectId, 'proj-A')
    assert.equal(b.snapshot.projectId, 'proj-B')
    assert.equal(a.snapshot.view.title, 'Board A')
    assert.equal(b.snapshot.view.title, 'Board B')
    // Two streams, one per project.
    const live = streams.filter(stream => !stream.closed)
    assert.equal(live.length, 2)
    // Detaching one leaves the other's stream open.
    h.detach('sess-A')
    assert.equal(a.source, null)
    assert.ok(b.source !== null, 'B keeps streaming')
    // A frame for B never reaches A.
    if (b.onFrame !== null) b.onFrame({ data: JSON.stringify({ ...viewFor('proj-B', { title: 'B live' }) }) })
    assert.notEqual(a.snapshot.view?.title, 'B live')
    assert.equal(b.snapshot.view.title, 'B live')
    h.detach('sess-B')
    h.reset('sess-A')
    h.reset('sess-B')
  })
})

test('the attach refcount keeps one stream while any sibling surface is mounted', async () => {
  await withHost(() => ({ view: viewFor('p1') }), async () => {
    const h = face.testHooks()
    h.reset('sess-ref')
    h.attach('sess-ref')
    h.attach('sess-ref')
    await flush()
    const store = h.store('sess-ref')
    const created = streams.length
    h.detach('sess-ref')
    assert.equal(store.attached, 1, 'still attached')
    assert.ok(store.source !== null, 'the stream stays for the retained sibling')
    h.detach('sess-ref')
    assert.equal(store.source, null, 'the last detach closes the stream')
    assert.equal(streams.length, created, 'no extra stream was opened')
    h.reset('sess-ref')
  })
})

/* ── 4. uiWorkspace through ctx.get only ──────────────────────────────────── */

test('uiWorkspace is only found through ctx.get, never rejects', async () => {
  // A context WITHOUT a `uiWorkspace` property: reading it would be a Cordis error.
  const { slots } = mountHarness({
    get: (name) => {
      if (name === 'uiWorkspace') return undefined
      throw new Error(`cannot get property "${name}" without inject`)
    },
  })
  const view = CLAIMANT_VIEW
  face.testHooks().renderSnapshot(view, t, 's-get')
  const board = findComponent(slots[0].component({ sessionId: 's-get' }), 'KanbanBoard')
  const card = drawerCard(board, 'M1.1')
  const result = await card.props.handlers.openSession('sess-claimant-1')
  assert.deepEqual(result, { ok: false, code: 'no-workspace' })
  face.testHooks().reset('s-get')
})

/* ── 6. retry keeps the resolution mode ───────────────────────────────────── */

test('retry repeats the picked project, not the Session resolution', async () => {
  let fail = true
  await withHost((entry) => {
    if (fail) return { ok: false, status: 503, body: { code: 'roadmap-missing', message: 'down' } }
    return { view: viewFor(entry.url.includes('projectId=p2') ? 'p2' : 'p1') }
  }, async (host) => {
    const h = face.testHooks()
    h.reset('sess-retry')
    h.attach('sess-retry')
    const store = h.store('sess-retry')
    // Picked from the header; the Host is down.
    await h.requests.view('p2', 'sess-retry')
    assert.equal(store.snapshot.loadError?.code, 'roadmap-missing')
    assert.equal(store.mode, 'project', 'the store remembers the explicit pick')
    fail = false
    host.calls.length = 0
    // Retry through the request path a reader would get: same mode.
    await face.testHooks().requests.retry('sess-retry')
    assert.equal(host.calls[0].url, '/api/roadmap-board/view?projectId=p2', 'retry re-reads the picked project')
    h.detach('sess-retry')
    h.reset('sess-retry')
  })
})

test('retry after a Session-derived failure re-resolves by sessionId', async () => {
  let fail = true
  await withHost((entry) => {
    if (fail) return { ok: false, status: 404, body: { code: 'not-a-project', message: 'no git here' } }
    return { view: viewFor('p1') }
  }, async (host) => {
    const h = face.testHooks()
    h.reset('sess-mode')
    const store = h.store('sess-mode')
    h.attach('sess-mode')
    await flush()
    assert.equal(store.snapshot.loadError?.code, 'not-a-project')
    fail = false
    host.calls.length = 0
    await face.testHooks().requests.retry('sess-mode')
    assert.equal(host.calls[0].url, '/api/roadmap-board/view?sessionId=sess-mode')
    h.detach('sess-mode')
    h.reset('sess-mode')
  })
})

/* ── 7. backoff only resets after a healthy stretch ───────────────────────── */

test('a Host that drops right after a frame keeps backing off', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  try {
    await withHost(() => ({ view: viewFor('p1') }), async () => {
      const h = face.testHooks()
      h.reset('sess-backoff')
      const store = h.store('sess-backoff')
      store.projectId = 'p1'
      h.attach('sess-backoff')
      await flush()
      const current = () => [...streams].reverse().find(stream => !stream.closed)
      const drop = async () => {
        current().frame(viewFor('p1'))
        current().onerror()
        await flush()
      }
      await drop()
      assert.equal(store.attempt, 1)
      // A fresh connection, one frame, then a drop one second later: still failing.
      t.mock.timers.tick(1_000)
      await flush()
      t.mock.timers.tick(1_000)
      await drop()
      assert.equal(store.attempt, 2, 'a 1s health stretch does not reset the backoff')
      assert.equal(store.reconnectDelayMs, 2_000, 'the delay doubles')
      // Now the connection lives ≥10s before it drops: the backoff restarts.
      t.mock.timers.tick(2_000)
      await flush()
      current().frame(viewFor('p1'))
      t.mock.timers.tick(10_000)
      await flush()
      assert.equal(store.attempt, 0, 'healthy for 10s resets the attempts')
      current().onerror()
      await flush()
      assert.equal(store.reconnectDelayMs, 1_000, 'the next outage starts at 1s')
      h.detach('sess-backoff')
      h.reset('sess-backoff')
    })
  } finally {
    t.mock.timers.reset()
  }
})

/* ── remount and unload ───────────────────────────────────────────────────── */

test('a remount repeats the store\'s own resolution', async () => {
  await withHost((entry) => ({ view: viewFor(entry.url.includes('projectId=p2') ? 'p2' : 'p1') }), async (host) => {
    const h = face.testHooks()
    h.reset('s-remount')
    h.attach('s-remount')
    await h.requests.view('p2', 's-remount')
    assert.equal(h.store('s-remount').mode, 'project')
    h.detach('s-remount')
    // The picked project survives its store (no Session to re-derive it from)…
    assert.equal(h.store('s-remount').projectId, 'p2')
    host.calls.length = 0
    h.attach('s-remount')
    await flush()
    // …and the remount streams it again. Its single read is the resync
    // (/view?projectId=), never a Session resolution.
    await flush()
    assert.deepEqual(host.calls.map(call => call.url), ['/api/roadmap-board/view?projectId=p2'])
    assert.equal(h.store('s-remount').source?.url, '/api/roadmap-board/stream?projectId=p2')
    h.detach('s-remount')
    h.reset('s-remount')
  })
})

test('a Session-derived store drops its project on the last detach and re-resolves on attach', async () => {
  await withHost(() => ({ view: viewFor('p1') }), async (host) => {
    const h = face.testHooks()
    h.reset('s-again')
    h.attach('s-again')
    await flush()
    const store = h.store('s-again')
    assert.equal(store.view?.title, 'p1')
    h.detach('s-again')
    assert.equal(store.view, null, 'a hidden tab keeps no project to leak into the next Session view')
    assert.equal(store.projectId, null)
    host.calls.length = 0
    h.attach('s-again')
    await flush()
    assert.equal(host.calls[0].url, '/api/roadmap-board/view?sessionId=s-again')
    h.detach('s-again')
    h.reset('s-again')
  })
})

test('unloading the plugin closes every stream and forgets every store', async () => {
  await withHost(() => ({ view: viewFor('p1') }), async () => {
    const { slots } = mountHarness()
    void slots
    const h = face.testHooks()
    h.reset('s-unload')
    h.attach('s-unload')
    await flush()
    const store = h.store('s-unload')
    assert.ok(store.source !== null)
    // The disposer registered by ctx.effect for 'roadmap-board: stores'.
    applyTeardown()
    assert.equal(store.source, null, 'the stream is closed on unload')
    assert.notEqual(h.store('s-unload'), store, 'the store map was forgotten')
    const fresh = h.store('s-unload')
    assert.equal(fresh.attached, 0)
    h.reset('s-unload')
  })
})

test('a project picked from the header loads and streams on first attach', async () => {
  await withHost((entry) => ({ view: viewFor(entry.url.includes('projectId=p2') ? 'p2' : 'p1') }), async (host) => {
    const h = face.testHooks()
    const store = h.pickedStore('p2')
    assert.equal(store.projectId, 'p2')
    h.attachStore(store)
    await flush()
    await flush()
    assert.ok(host.calls.some((call) => call.url === '/api/roadmap-board/view?projectId=p2'), 'reads the picked project')
    assert.equal(store.snapshot.view?.project?.projectId, 'p2')
    assert.equal(store.source?.url, '/api/roadmap-board/stream?projectId=p2')
    h.detachStore(store)
  })
})

/* ── Start / Claim here ───────────────────────────────────────────────────── */

/** M1.0 done; M1.1 todo with its dependency done; M1.2 in progress; M1.3 waits on M1.2. */
function startView(claimSessionId = 'sess-other') {
  const task = (id, status, depends, claim = null) => ({
    id, title: `Task ${id}`, description: '', doneWhen: null, depends, status, claim, lastSummary: null, timeline: [],
  })
  return {
    v: 1,
    project: { projectId: 'p1', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md', baseCommit: 'abcdef12' },
    title: 'Demo',
    errors: [],
    milestones: [{
      id: 'M1', title: 'Foundation', progress: { done: 1, total: 4 },
      tasks: [
        task('M1.0', 'done', [], { sessionId: 'sess-done', worktree: '/repo', branch: 'main', at: 1 }),
        task('M1.1', 'todo', ['M1.0']),
        task('M1.2', 'in_progress', [], { sessionId: claimSessionId, worktree: '/repo/w', branch: 'task/m1-2', at: 2 }),
        task('M1.3', 'todo', ['M1.2']),
        task('M1.4', 'todo', ['MX.9']),
        task('M1.5', 'todo', [], { sessionId: 'sess-odd', worktree: '/repo', branch: 'main', at: 4 }),
      ],
    }],
    removedTasks: [],
    updatedAt: 3,
  }
}

/**
 * The rendered TaskCard of `taskId` (its element tree), for a board seeded
 * through renderSnapshot with `capabilities`.
 */
function startCard(taskId, {
  capabilities = { start: true }, claimSessionId, sessionId = 'render-session',
  view = startView(claimSessionId), picked = null,
} = {}) {
  const tr = hooks.t
  const slots = applyWith({})
  hooks.renderSnapshot(view, tr, sessionId, null, undefined, capabilities)
  const sidebar = slots[0].component({ sessionId })
  let board = findComponent(sidebar, 'KanbanBoard')
  if (picked !== null) {
    // The header picked another store: seed it, then select it on the compact board.
    hooks.seedView(hooks.pickedStore(picked.projectId), picked.view)
    const compactHarness = hookHarness()
    const renderCompact = () => compactHarness.render(() => sidebar.type(sidebar.props))
    findComponent(renderCompact(), 'KanbanBoard').props.onSelectProject(picked.projectId)
    board = findComponent(renderCompact(), 'KanbanBoard')
  }
  const card = drawerCard(board, taskId)
  return card.type(card.props)
}

const buttonsOf = (tree) => walk(tree).filter(node => node.type === 'button')
const buttonNamed = (tree, label) => buttonsOf(tree).find(node => textOf(node) === label)

test('a claimable task shows Start and Claim here when the Host can start sessions', () => {
  const tree = startCard('M1.1')
  const start = buttonNamed(tree, 'Start')
  assert.ok(start !== undefined, 'Start renders')
  assert.match(start.props.className, /\brb-btn-primary\b/)
  assert.equal(start.props.title, 'New session in a new worktree, task claimed')
  const claim = buttonNamed(tree, 'Claim here')
  assert.ok(claim !== undefined, 'Claim here renders')
  assert.match(claim.props.className, /\brb-btn-link\b/)
  assert.equal(claim.props.disabled, false)
  assert.equal(claim.props.title, 'Claim in this session and start the agent')
})

test('without the start capability no Start or Claim here renders', () => {
  const tree = startCard('M1.1', { capabilities: { start: false } })
  assert.equal(buttonNamed(tree, 'Start'), undefined)
  assert.equal(buttonNamed(tree, 'Claim here'), undefined)
})

test('Claim here is disabled while this session holds another claim', () => {
  const tree = startCard('M1.1', { claimSessionId: 'render-session' })
  const claim = buttonNamed(tree, 'Claim here')
  assert.ok(claim !== undefined)
  assert.equal(claim.props.disabled, true)
  assert.equal(claim.props.title, 'This session already holds M1.2')
  assert.equal(buttonNamed(tree, 'Start').props.disabled, false, 'Start opens a new session, so it stays available')
})

test('a todo task with an open dependency has no start controls', () => {
  const tree = startCard('M1.3')
  assert.equal(buttonNamed(tree, 'Start'), undefined)
  assert.equal(buttonNamed(tree, 'Claim here'), undefined)
})

test('a dependency that names no task, or a todo task that has a claim, gets no start controls', () => {
  for (const id of ['M1.4', 'M1.5']) {
    const tree = startCard(id)
    assert.equal(buttonNamed(tree, 'Start'), undefined, id)
    assert.equal(buttonNamed(tree, 'Claim here'), undefined, id)
  }
})

/** startView for project `projectId`, M1.2 claimed by `claimSessionId`. */
const startViewOf = (projectId, claimSessionId) => {
  const view = startView(claimSessionId)
  return { ...view, project: { ...view.project, projectId } }
}

test('a picked project other than the Session\'s offers Start but not Claim here', () => {
  const tree = startCard('M1.1', { picked: { projectId: 'p2', view: startViewOf('p2', 'sess-other') } })
  assert.ok(buttonNamed(tree, 'Start') !== undefined, 'Start renders on the picked project')
  assert.equal(buttonNamed(tree, 'Claim here'), undefined, 'Claim here binds the sidebar Session, so not on another project')
})

test('Claim here on a picked store of the Session\'s own project reads the claim from the Session store', () => {
  // The Session store's view says render-session holds M1.2; the picked copy does not.
  const tree = startCard('M1.1', {
    view: startViewOf('p1', 'render-session'),
    picked: { projectId: 'p1', view: startViewOf('p1', 'sess-other') },
  })
  const claim = buttonNamed(tree, 'Claim here')
  assert.ok(claim !== undefined, 'same project: Claim here renders')
  assert.equal(claim.props.disabled, true)
  assert.equal(claim.props.title, 'This session already holds M1.2')
})

test('a removed task does not count as the Session\'s claim', () => {
  const view = startView('sess-other')
  view.removedTasks = [{
    id: 'M9.9', title: 'Old', description: '', doneWhen: null, depends: [], status: 'in_progress',
    claim: { sessionId: 'render-session', worktree: '/repo', branch: 'x', at: 1 }, lastSummary: null, timeline: [],
  }]
  const claim = buttonNamed(startCard('M1.1', { view }), 'Claim here')
  assert.equal(claim.props.disabled, false)
})

test('the start notice names the task and session, or the kickoff failure code', () => {
  const tr = hooks.t
  const params = []
  hooks.startNotice((key, value) => { params.push([key, value]); return '' }, 'M1.1', { sessionId: 's-new', kickoff: { ok: true } })
  assert.equal(params[0][0], 'task.started')
  assert.equal(params[0][1].id, 'M1.1')
  assert.match(String(params[0][1].session), /^s-new/)
  assert.equal(hooks.startNotice(tr, 'M1.1', { sessionId: 's-new', kickoff: { ok: false, code: 'session-busy' } }),
    'Claimed, but the kickoff message was not delivered (session-busy)')
  assert.equal(hooks.startNotice(tr, 'M1.1', { sessionId: 's-new', kickoff: { ok: false } }),
    'Claimed, but the kickoff message was not delivered (error)')
})

test('start POSTs { projectId, mode } to /tasks/:id/start', async () => {
  const hooksNow = face.testHooks()
  hooksNow.reset()
  await hooksNow.requests.view('p1')
  requests.length = 0
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, method: init.method ?? 'GET', body: init.body, headers: init.headers ?? {}, credentials: init.credentials })
    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ sessionId: 's-new', kickoff: { ok: true } }) }
  }
  try {
    const result = await hooksNow.requests.start('M1.1', { mode: 'new' }, 's1')
    assert.deepEqual(result, { sessionId: 's-new', kickoff: { ok: true } })
    await hooksNow.requests.start('M1.1', { mode: 'current', sessionId: 's1' }, 's1')
  } finally {
    globalThis.fetch = defaultFetch
  }
  assert.deepEqual(requests.map(entry => `${entry.method} ${entry.url}`), [
    'POST /api/roadmap-board/tasks/M1.1/start',
    'POST /api/roadmap-board/tasks/M1.1/start',
  ])
  assert.equal(requests[0].headers['content-type'], 'application/json')
  assert.equal(requests[0].credentials, 'same-origin')
  assert.deepEqual(JSON.parse(requests[0].body), { projectId: 'p1', mode: 'new' })
  assert.deepEqual(JSON.parse(requests[1].body), { projectId: 'p1', mode: 'current', sessionId: 's1' })
  hooksNow.reset()
})

test('start reports its work like the other task requests', async () => {
  const hooksNow = face.testHooks()
  hooksNow.reset()
  await hooksNow.requests.view('p1')
  const seen = []
  const stop = hooksNow.watchWork((_store, busy) => seen.push(busy))
  globalThis.fetch = async () => ({ ok: true, status: 200, statusText: 'OK', json: async () => ({ sessionId: 's-new', kickoff: { ok: true } }) })
  try {
    await hooksNow.requests.start('M1.1', { mode: 'new' }, 's1')
  } finally {
    globalThis.fetch = defaultFetch
    stop()
  }
  assert.deepEqual(seen, [true, false])
  hooksNow.reset()
})

test('a start error keeps the Host code, and every start code has copy', async () => {
  const hooksNow = face.testHooks()
  hooksNow.reset()
  await hooksNow.requests.view('p1')
  globalThis.fetch = failingFetch(() => true, {
    ok: false, status: 409, statusText: 'Conflict',
    json: async () => ({ code: 'worktree-exists', message: 'exists' }),
  })
  try {
    const outcome = await settled(hooksNow.requests.start('M1.1', { mode: 'new' }, 's1'))
    assert.equal(outcome.ok, false)
    assert.equal(outcome.error.code, 'worktree-exists')
  } finally {
    globalThis.fetch = defaultFetch
  }
  for (const code of ['worktree-exists', 'session-busy', 'session-archived', 'start-unavailable', 'unknown-session', 'start-failed', 'not-a-project']) {
    assert.equal(typeof hooks.copy[`error.${code}`], 'string', `error.${code}`)
  }
  assert.equal(hooks.copy['error.start-failed'], 'Starting failed; any created worktree or session was kept.')
  hooksNow.reset()
})

/** A fetch answering GET /capabilities with `payload` (or failing), recording into `requests`. */
const capabilitiesFetch = (payload) => async (url, init = {}) => {
  requests.push({ url, method: init.method ?? 'GET' })
  if (payload === null) return { ok: false, status: 500, statusText: 'Error', json: async () => ({}) }
  return { ok: true, status: 200, statusText: 'OK', json: async () => payload }
}

test('a yes from /capabilities is cached for the page load', async () => {
  const hooksNow = face.testHooks()
  requests.length = 0
  globalThis.fetch = capabilitiesFetch({ start: true })
  try {
    assert.deepEqual(await hooksNow.requests.capabilities({ refresh: true }), { start: true })
    assert.deepEqual(await hooksNow.requests.capabilities(), { start: true })
  } finally {
    globalThis.fetch = defaultFetch
  }
  assert.deepEqual(requests.map(entry => `${entry.method} ${entry.url}`), ['GET /api/roadmap-board/capabilities'], 'asked once')
})

test('a no or a failure from /capabilities is asked again next time', async () => {
  const hooksNow = face.testHooks()
  for (const first of [{ start: false }, null]) {
    requests.length = 0
    try {
      globalThis.fetch = capabilitiesFetch(first)
      assert.deepEqual(await hooksNow.requests.capabilities({ refresh: true }), { start: false })
      globalThis.fetch = capabilitiesFetch({ start: true })
      assert.deepEqual(await hooksNow.requests.capabilities(), { start: true }, 'not answered from a cache')
    } finally {
      globalThis.fetch = defaultFetch
    }
    assert.equal(requests.length, 2, JSON.stringify(first))
  }
})

test('unloading the plugin forgets the cached capabilities', async () => {
  const disposers = []
  applyWith({ effect: (fn) => { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return () => {} } })
  hooks.renderSnapshot(startView(), t, 'render-session', null, undefined, { start: true })
  for (const dispose of disposers) dispose()
  requests.length = 0
  globalThis.fetch = capabilitiesFetch({ start: false })
  try {
    assert.deepEqual(await hooks.requests.capabilities(), { start: false })
  } finally {
    globalThis.fetch = defaultFetch
  }
  assert.equal(requests.length, 1, 'the cache was dropped, so the Host is asked')
})

test('a cancelled retry makes no further openSession call', async () => {
  let cancelled = false
  let calls = 0
  const waits = []
  const never = async () => { calls += 1; return { ok: false, code: 'unknown' } }
  const result = await hooks.openWithRetry(never, 's-new', {
    wait: async (ms) => { waits.push(ms); cancelled = true },
    isCancelled: () => cancelled,
  })
  assert.equal(calls, 1, 'only the attempt before the cancel')
  assert.deepEqual(result, { ok: false, code: 'cancelled' })
})

test('opening the started session retries while the client does not list it yet', async () => {
  const hooksNow = face.testHooks()
  const waits = []
  const wait = async (ms) => { waits.push(ms) }
  let calls = 0
  const late = async () => (++calls < 3 ? { ok: false, code: 'unknown' } : { ok: true })
  assert.deepEqual(await hooksNow.openWithRetry(late, 's-new', { wait }), { ok: true })
  assert.equal(calls, 3)
  assert.deepEqual(waits, [400, 400])
  calls = 0
  waits.length = 0
  const never = async () => { calls += 1; return { ok: false, code: 'unknown' } }
  assert.deepEqual(await hooksNow.openWithRetry(never, 's-new', { wait }), { ok: false, code: 'unknown' })
  assert.equal(calls, 5, 'five attempts in all')
  assert.deepEqual(waits, [400, 400, 400, 400])
})

test('Start opens the new session; Claim here claims in this session without navigating', async () => {
  const opened = []
  const tr = hooks.t
  const slots = applyWith({
    get: (name) => (name === 'uiWorkspace' ? { openSession: (target) => { opened.push(target) } } : undefined),
  })
  hooks.renderSnapshot(startView(), tr, 'render-session', null, undefined, { start: true })
  const board = findComponent(slots[0].component({ sessionId: 'render-session' }), 'KanbanBoard')
  const card = drawerCard(board, 'M1.1')
  const tree = card.type(card.props)
  requests.length = 0
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, method: init.method ?? 'GET', body: init.body })
    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ sessionId: 's-new', kickoff: { ok: true } }) }
  }
  try {
    buttonNamed(tree, 'Start').props.onClick()
    for (let i = 0; i < 10; i += 1) await flush()
    assert.deepEqual(opened, ['s-new'], 'the started session is opened')
    buttonNamed(tree, 'Claim here').props.onClick()
    for (let i = 0; i < 10; i += 1) await flush()
    assert.deepEqual(opened, ['s-new'], 'Claim here does not navigate')
  } finally {
    globalThis.fetch = defaultFetch
  }
  const starts = requests.filter(entry => entry.url.endsWith('/start'))
  assert.deepEqual(starts.map(entry => JSON.parse(entry.body)), [
    { projectId: 'p1', mode: 'new' },
    { projectId: 'p1', mode: 'current', sessionId: 'render-session' },
  ])
})

/** Render nested function components too (hooks are stubs), so `walk` sees their elements. */
const deep = (node, depth = 0) => {
  if (Array.isArray(node)) return node.map(child => deep(child, depth))
  if (node === null || typeof node !== 'object' || !('type' in node) || depth > 40) return node
  if (typeof node.type === 'function') return deep(node.type(node.props ?? {}), depth + 1)
  return { ...node, props: { ...node.props, children: deep(node.props?.children, depth + 1) } }
}

test('a roadmap blocker uses its latest reason and has no attention controls', () => {
  const task = { id: 'M1.2', title: 'Build', status: 'blocked', blockerReason: 'Awaiting approval', timeline: [
    { kind: 'note', text: 'Not the reason', seq: 54 },
  ] }
  const tree = hooks.attentionContent({ t: hooks.t, index: new Map([[task.id, task]]) })
  assert.match(textOf(tree), /Blocker.*M1\.2.*Build.*Awaiting approval/)
  assert.doesNotMatch(textOf(tree), /Old reason|Not the reason/)
  assert.equal(buttonsOf(tree).length, 0)
  assert.equal(walk(tree).some((node) => node.type === 'textarea'), false)
  assert.equal(hooks.attentionContent({ t: hooks.t, index: new Map() }), null)
})

/* ── milestone feedback inbox (M6.3) ─────────────────────────────────────── */

/** A 100% milestone M1 (M1.1 done, M1.2 done) and an open M2. */
function feedbackView() {
  const task = (id, status, extra = {}) => ({
    id, title: `Task ${id}`, description: '', doneWhen: null, depends: [], status, claim: null, lastSummary: null, timeline: [], ...extra,
  })
  return {
    v: 1,
    project: { projectId: 'p1', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md', baseCommit: 'abcdef1234567890' },
    title: 'Demo', errors: [],
    milestones: [
      { id: 'M1', title: 'Foundation', progress: { done: 2, total: 2 }, tasks: [task('M1.1', 'done'), task('M1.2', 'done')] },
      { id: 'M2', title: 'Later', progress: { done: 0, total: 1 }, tasks: [task('M2.1', 'in_progress')] },
    ],
    removedTasks: [], updatedAt: 5,
  }
}

const fbItem = (id, extra = {}) => ({
  id, projectId: 'p1', milestoneId: 'M1', sourceTaskId: null, text: `Feedback ${id}`, category: null, actor: 'human',
  createdAt: 1_800_000_000_000, version: 1, status: 'pending', resolution: null, ...extra,
})
const preparedItem = (id, publication, extra = {}) => fbItem(id, {
  version: 2,
  conversion: { destinationMilestoneId: 'M1', title: 'Fix it', criteria: 'works\nand is tested', taskId: 'M1.3', baseCommit: 'abcdef1234567890', actor: 'human', createdAt: 1 },
  preview: {
    taskId: 'M1.3', baseCommit: 'abcdef1234567890', destinationMilestoneId: 'M1',
    markdown: `### M1.3: Fix it\n- Done when: works\n  and is tested\n- Depends: —\n<!-- roadmap-feedback:${id} -->\n`,
  },
  publication,
  ...extra,
})

/** A fetch scripted by `route(url, init)` → body (or a Response-like with ok:false), recording calls. */
/** Requests a scripted fetch received after its test's withFetch had returned (checked by the last test). */
const lateCalls = []

function scriptedFetch(route) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    if (fetchImpl.closed) {
      lateCalls.push(`${init.method ?? 'GET'} ${url}`)
      throw new Error(`late request after the test: ${url}`)
    }
    calls.push({ url, method: init.method ?? 'GET', body: init.body === undefined ? undefined : JSON.parse(init.body) })
    fetchImpl.inFlight += 1
    try {
      const answer = await route(url, init)
      if (answer !== null && typeof answer === 'object' && answer.__status !== undefined) {
        const { __status, ...payload } = answer
        return { ok: false, status: __status, statusText: 'Error', json: async () => payload }
      }
      return { ok: true, status: 200, statusText: 'OK', json: async () => answer }
    } finally {
      fetchImpl.inFlight -= 1
    }
  }
  fetchImpl.inFlight = 0
  fetchImpl.closed = false
  return { calls, fetchImpl }
}

/**
 * Run `fn` with `fetchImpl` as the page's fetch, then let fire-and-forget work
 * (count refreshes, forced reloads, follow-up listings) settle before the
 * fetch is restored: no request of this test can land in a later one.
 */
async function withFetch(fetchImpl, fn) {
  const old = globalThis.fetch
  globalThis.fetch = fetchImpl
  try {
    return await fn()
  } finally {
    for (let round = 0; round < 20; round += 1) {
      await flush()
      if (!(fetchImpl.inFlight > 0)) break
    }
    await flush()
    fetchImpl.closed = true
    globalThis.fetch = old
  }
}

/** An inbox controller over `items`, with its last published state. */
function inbox(milestoneId = 'M1', callbacks = {}, { keepDrafts = false } = {}) {
  // Unsent drafts outlive an inbox (module memory); each test starts clean unless it tests that.
  if (!keepDrafts) hooks.clearFeedbackDrafts()
  const box = { state: null, linked: 0, changed: 0 }
  box.controls = hooks.feedbackInbox('p1', milestoneId, (value) => { box.state = value }, {
    onLinked: () => { box.linked += 1 }, onChanged: () => { box.changed += 1 }, ...callbacks,
  })
  return box
}

/** A tree with every function component rendered (the hooks are stubs), so walk() sees nested elements. */
function expand(node, depth = 0) {
  if (Array.isArray(node)) return node.map(child => expand(child, depth))
  if (node === null || typeof node !== 'object' || !('type' in node) || depth > 60) return node
  if (typeof node.type === 'function') return expand(node.type(node.props ?? {}), depth + 1)
  return { ...node, props: { ...node.props, children: expand(node.props?.children, depth + 1) } }
}

function inboxTree(state, { milestoneId = 'M1', controls = {}, view = feedbackView() } = {}) {
  const milestone = view.milestones.find(entry => entry.id === milestoneId)
  return expand(hooks.feedbackContent({
    milestone, milestones: view.milestones, index: hooks.taskIndex(view), baseBranch: view.project.baseBranch,
    state, controls, t: hooks.t,
  }))
}

const LIST = '/api/roadmap-board/projects/p1/milestones/M1/feedback'

test('feedback counts come from one project-wide request', async () => {
  const { calls, fetchImpl } = scriptedFetch(() => ({ counts: { M1: { pending: 2, linked: 1, closed: 0, prepared: 1 } } }))
  const counts = await withFetch(fetchImpl, () => hooks.requests.feedbackCounts('p &1'))
  assert.deepEqual(calls.map(call => `${call.method} ${call.url}`), ['GET /api/roadmap-board/projects/p%20%261/feedback'])
  assert.deepEqual(counts.M1, { pending: 2, linked: 1, closed: 0, prepared: 1 })
})

test('a done task offers Give feedback with its task id; other tasks do not', () => {
  const tr = hooks.t
  const opened = []
  const view = feedbackView()
  const index = hooks.taskIndex(view)
  const doneCard = hooks.taskCard({
    task: view.milestones[0].tasks[0], milestoneId: 'M1', index, now: 1, t: tr,
    handlers: { openFeedback: (milestoneId, taskId) => opened.push([milestoneId, taskId]) },
  })
  const button = buttonNamed(doneCard, 'Give feedback')
  assert.ok(button, 'done task has Give feedback')
  button.props.onClick()
  assert.deepEqual(opened, [['M1', 'M1.1']])
  const activeCard = hooks.taskCard({
    task: view.milestones[1].tasks[0], milestoneId: 'M2', index, now: 1, t: tr,
    handlers: { openFeedback: (milestoneId, taskId) => opened.push([milestoneId, taskId]) },
  })
  assert.equal(buttonNamed(activeCard, 'Give feedback'), undefined, 'not for an unfinished task')
})

test('capture from a done task prefills the source task and posts text, category and sourceTaskId', async () => {
  const added = fbItem('fb-9', { sourceTaskId: 'M1.1', category: 'bug', text: 'CI is slow' })
  const { calls, fetchImpl } = scriptedFetch((url, init) => (init.method === 'POST' ? { feedback: added } : { feedback: [] }))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    box.controls.openCapture('M1.1')
    let tree = inboxTree(box.state, { controls: box.controls })
    const source = walk(tree).find(node => node.type === 'select' && node.props.name === 'sourceTaskId')
    assert.equal(source.props.value, 'M1.1', 'the source task is prefilled')
    assert.deepEqual(walk(source).filter(node => node.type === 'option').map(node => node.props.value), ['', 'M1.1', 'M1.2'], 'only done tasks of this milestone')
    const save = buttonNamed(tree, 'Save feedback')
    assert.equal(save.props.disabled, true, 'blank text cannot be saved')
    box.controls.draft('capture', { text: 'CI is slow', category: 'bug' })
    tree = inboxTree(box.state, { controls: box.controls })
    assert.equal(buttonNamed(tree, 'Save feedback').props.disabled, false)
    const posting = box.controls.submit('add')
    assert.equal(box.state.busy, 'capture', 'in flight')
    assert.equal(buttonNamed(inboxTree(box.state, { controls: box.controls }), 'Saving…').props.disabled, true)
    await posting
    assert.deepEqual(box.state.items.map(item => item.id), ['fb-9'])
    assert.equal(box.state.drafts.has('capture'), false, 'the form closes after saving')
    assert.equal(box.changed, 2, 'counts refresh after the listing and after the add')
  })
  assert.deepEqual(calls.map(call => `${call.method} ${call.url}`), [`GET ${LIST}`, `POST ${LIST}`])
  assert.deepEqual(calls[1].body, { text: 'CI is slow', category: 'bug', sourceTaskId: 'M1.1' })
})

test('M6.4: with sessions available, Send and open session posts openSession and reports the opened session', async () => {
  const added = fbItem('fb-5', { text: 'Counts drift', sessions: [{ sessionId: 'session-abcdefgh-1234-5678-9abc', at: 2 }] })
  const { calls, fetchImpl } = scriptedFetch((url, init) => (init.method === 'POST'
    ? { feedback: added, session: { sessionId: 'session-abcdefgh-1234-5678-9abc', kickoff: { ok: true } } }
    : { feedback: [] }))
  const opened = []
  await withFetch(fetchImpl, async () => {
    const box = inbox('M1', { sessions: () => true, onSession: id => opened.push(id) })
    await box.controls.refresh()
    box.controls.openCapture(null)
    box.controls.draft('capture', { text: 'Counts drift' })
    const tree = expand(hooks.feedbackContent({
      milestone: feedbackView().milestones[0], milestones: feedbackView().milestones, index: hooks.taskIndex(feedbackView()),
      baseBranch: 'main', state: box.state, controls: box.controls, sessions: true, t: hooks.t,
    }))
    const box2 = walk(tree).find(node => node.type === 'input' && node.props.name === 'openSession')
    assert.equal(box2.props.checked, true, 'Open an agent session is on by default')
    assert.ok(buttonNamed(tree, 'Send and open session'), 'one button saves and opens')
    await box.controls.submit('add')
    assert.deepEqual(opened, ['session-abcdefgh-1234-5678-9abc'], 'the board opens the new session')
    assert.equal(box.state.notices.get('session:fb-5').key, 'sessionOpened')
    const after = expand(hooks.feedbackContent({
      milestone: feedbackView().milestones[0], milestones: feedbackView().milestones, index: hooks.taskIndex(feedbackView()),
      baseBranch: 'main', state: box.state, controls: box.controls, sessions: true, openSession: () => {}, t: hooks.t,
    }))
    assert.match(textOf(after), /Opened session session-…9abc with this feedback\./)
    assert.ok(walk(after).some(node => node.props?.['data-feedback-session'] === 'session-abcdefgh-1234-5678-9abc'), 'the item lists its session')
    assert.ok(buttonNamed(after, 'Open a session'), 'a pending item can open another session')
  })
  assert.deepEqual(calls.find(call => call.method === 'POST').body, { text: 'Counts drift', openSession: true })
})

test('M6.4: unchecking Open an agent session saves only; a failed session keeps the item and retries via /session', async () => {
  let answer = { feedback: fbItem('fb-6'), session: { error: { code: 'start-unavailable', message: 'no controller', status: 503 } } }
  const { calls, fetchImpl } = scriptedFetch((url, init) => (init.method === 'POST' ? answer : { feedback: [] }))
  const opened = []
  await withFetch(fetchImpl, async () => {
    const box = inbox('M1', { sessions: () => true, onSession: id => opened.push(id) })
    box.controls.openCapture(null)
    box.controls.draft('capture', { text: 'plain', openSession: false })
    answer = { feedback: fbItem('fb-7') }
    await box.controls.submit('add')
    box.controls.openCapture(null)
    box.controls.draft('capture', { text: 'with session' })
    answer = { feedback: fbItem('fb-6'), session: { error: { code: 'start-unavailable', message: 'no controller', status: 503 } } }
    await box.controls.submit('add')
    assert.deepEqual(box.state.items.map(item => item.id).sort(), ['fb-6', 'fb-7'], 'the item is saved')
    assert.equal(box.state.errors.get('fb-6').code, 'start-unavailable')
    assert.equal(box.state.notices.get('session:fb-6').key, 'sessionFailed')
    answer = { feedback: fbItem('fb-6', { sessions: [{ sessionId: 's-2', at: 3 }] }), session: { sessionId: 's-2', kickoff: { ok: false, code: 'resolve-failed' } } }
    await box.controls.retry('fb-6')
    assert.equal(box.state.errors.has('fb-6'), false)
    assert.deepEqual(box.state.notices.get('session:fb-6'), { key: 'sessionKickoffFailed', session: 's-2', code: 'resolve-failed' })
  })
  const posts = calls.filter(call => call.method === 'POST')
  assert.deepEqual(posts.map(call => [call.url, call.body]), [
    [LIST, { text: 'plain' }],
    [LIST, { text: 'with session', openSession: true }],
    ['/api/roadmap-board/projects/p1/feedback/fb-6/session', {}],
  ])
  assert.deepEqual(opened, ['s-2'])
})

test('M6.4: without the session capability the form saves only and offers no session', async () => {
  const { calls, fetchImpl } = scriptedFetch((url, init) => (init.method === 'POST' ? { feedback: fbItem('fb-8') } : { feedback: [] }))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    box.controls.openCapture(null)
    box.controls.draft('capture', { text: 'x' })
    const tree = inboxTree(box.state, { controls: box.controls })
    assert.equal(walk(tree).some(node => node.type === 'input' && node.props.name === 'openSession'), false)
    assert.ok(buttonNamed(tree, 'Save feedback'))
    await box.controls.submit('add')
    await box.controls.submit('session', 'fb-8')
    assert.equal(buttonNamed(inboxTree(box.state, { controls: box.controls }), 'Open a session'), undefined)
  })
  assert.deepEqual(calls.filter(call => call.method === 'POST').map(call => call.body), [{ text: 'x' }])
})

test('a milestone capture omits the source task and a blank category', async () => {
  const { calls, fetchImpl } = scriptedFetch((url, init) => (init.method === 'POST' ? { feedback: fbItem('fb-1') } : { feedback: [] }))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    box.controls.openCapture(null)
    box.controls.draft('capture', { text: '  docs are thin  ' })
    await box.controls.submit('add')
  })
  assert.deepEqual(calls.find(call => call.method === 'POST').body, { text: '  docs are thin  ' })
})

test('the inbox shows pending items by default and linked/closed ones in history', async () => {
  const items = [
    fbItem('fb-1'),
    fbItem('fb-2', { status: 'closed', version: 2, resolution: { actor: 'human', at: 2, reason: 'Not a bug' } }),
    fbItem('fb-3', { status: 'linked', version: 2, resolution: { actor: 'human', at: 2, targetTaskId: 'M2.1' }, targetAvailable: true, target: { taskId: 'M2.1', title: 'Task M2.1', status: 'todo', milestoneId: 'M2' } }),
  ]
  const { fetchImpl } = scriptedFetch(() => ({ feedback: items }))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    let tree = inboxTree(box.state, { controls: box.controls })
    let text = textOf(tree)
    assert.match(text, /Feedback fb-1/)
    assert.doesNotMatch(text, /Feedback fb-2|Feedback fb-3/)
    assert.ok(buttonsOf(tree).find(node => /Pending \(1\)/.test(textOf(node))))
    assert.ok(buttonsOf(tree).find(node => /History \(2\)/.test(textOf(node))))
    box.controls.setFilter('history')
    tree = inboxTree(box.state, { controls: box.controls })
    text = textOf(tree)
    assert.doesNotMatch(text, /Feedback fb-1/)
    assert.match(text, /Feedback fb-2/)
    assert.match(text, /Closed/)
    assert.match(text, /Not a bug/)
    assert.match(text, /Linked/)
    // The target's status comes from the board's canonical state (in_progress), not the stale item (todo).
    assert.match(text, /M2\.1.*Task M2\.1.*In progress/)
  })
})

test('link and close post the item version; a link forces a board reload', async () => {
  const linked = fbItem('fb-1', { status: 'linked', version: 2, resolution: { actor: 'human', at: 2, targetTaskId: 'M2.1' }, targetAvailable: true, target: null })
  const closed = fbItem('fb-2', { status: 'closed', version: 4, resolution: { actor: 'human', at: 2, reason: 'dup' } })
  const { calls, fetchImpl } = scriptedFetch((url, init) => {
    if (init.method === 'GET') return { feedback: [fbItem('fb-1'), fbItem('fb-2', { version: 3 })] }
    return { feedback: JSON.parse(init.body).targetTaskId ? linked : closed }
  })
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    box.controls.openForm('fb-1', 'link')
    let tree = inboxTree(box.state, { controls: box.controls })
    const select = walk(tree).find(node => node.type === 'select' && node.props.name === 'targetTaskId')
    assert.deepEqual(walk(select).filter(node => node.type === 'option').map(node => node.props.value), ['', 'M1.1', 'M1.2', 'M2.1'])
    assert.equal(buttonNamed(tree, 'Link task').props.disabled, true, 'pick a task first')
    box.controls.draft('link:fb-1', { targetTaskId: 'M2.1' })
    await box.controls.submit('link', 'fb-1')
    assert.equal(box.linked, 1, 'a manual link forces the board reload')

    box.controls.openForm('fb-2', 'close')
    tree = inboxTree(box.state, { controls: box.controls })
    assert.equal(buttonNamed(tree, 'Close item').props.disabled, true, 'a reason is required')
    box.controls.draft('close:fb-2', { reason: '   ' })
    await box.controls.submit('close', 'fb-2')
    box.controls.draft('close:fb-2', { reason: 'dup' })
    await box.controls.submit('close', 'fb-2')
    assert.equal(box.linked, 1, 'closing does not reload the board')
    assert.deepEqual(box.state.items.map(item => item.status), ['linked', 'closed'])
  })
  const posts = calls.filter(call => call.method === 'POST')
  assert.deepEqual(posts.map(call => call.url), [
    '/api/roadmap-board/projects/p1/feedback/fb-1/resolve',
    '/api/roadmap-board/projects/p1/feedback/fb-2/resolve',
  ], 'a blank reason is never sent')
  assert.deepEqual(posts.map(call => call.body), [{ version: 1, targetTaskId: 'M2.1' }, { version: 3, reason: 'dup' }])
})

test('create follow-up defaults to the source milestone and can target another one', async () => {
  const { calls, fetchImpl } = scriptedFetch((url, init) => {
    if (init.method === 'GET') return { feedback: [fbItem('fb-1'), fbItem('fb-2')] }
    const id = url.includes('fb-1') ? 'fb-1' : 'fb-2'
    const item = preparedItem(id, { state: 'awaiting-publication' })
    return { feedback: item, preview: item.preview }
  })
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    box.controls.openForm('fb-1', 'convert')
    let tree = inboxTree(box.state, { controls: box.controls })
    const destination = walk(tree).find(node => node.type === 'select' && node.props.name === 'destinationMilestoneId')
    assert.equal(destination.props.value, 'M1', 'the source milestone by default')
    assert.deepEqual(walk(destination).filter(node => node.type === 'option').map(node => node.props.value), ['M1', 'M2'])
    assert.equal(buttonNamed(tree, 'Prepare task').props.disabled, true, 'title and criteria are required')
    box.controls.draft('convert:fb-1', { title: 'Two\nlines', criteria: 'ok' })
    tree = inboxTree(box.state, { controls: box.controls })
    assert.equal(buttonNamed(tree, 'Prepare task').props.disabled, true, 'the title is one line')
    box.controls.draft('convert:fb-1', { title: 'Fix it', criteria: 'works\nand is tested' })
    await box.controls.submit('convert', 'fb-1')
    box.controls.openForm('fb-2', 'convert')
    box.controls.draft('convert:fb-2', { title: 'Elsewhere', criteria: 'done', destinationMilestoneId: 'M2' })
    await box.controls.submit('convert', 'fb-2')
  })
  const posts = calls.filter(call => call.method === 'POST')
  assert.deepEqual(posts.map(call => call.url), [
    '/api/roadmap-board/projects/p1/feedback/fb-1/conversion',
    '/api/roadmap-board/projects/p1/feedback/fb-2/conversion',
  ])
  assert.deepEqual(posts[0].body, { version: 1, title: 'Fix it', criteria: 'works\nand is tested', destinationMilestoneId: 'M1' })
  assert.deepEqual(posts[1].body, { version: 1, title: 'Elsewhere', criteria: 'done', destinationMilestoneId: 'M2' })
})

test('a prepared draft shows the task id, base commit, Markdown as text and publication steps; Check publication waits', async () => {
  const item = preparedItem('fb-1', { state: 'awaiting-publication' })
  const { calls, fetchImpl } = scriptedFetch((url, init) => (init.method === 'GET'
    ? { feedback: [item] }
    : { state: 'awaiting-publication', feedback: item }))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    let tree = inboxTree(box.state, { controls: box.controls })
    const text = textOf(tree)
    assert.match(text, /M1\.3/)
    assert.match(text, /abcdef1/)
    assert.match(text, /ROADMAP\.md/)
    assert.match(text, /main/)
    assert.match(text, /marker line/)
    const pre = walk(tree).find(node => node.type === 'pre' && /roadmap-feedback:fb-1/.test(textOf(node)))
    assert.equal(textOf(pre), item.preview.markdown, 'the exact Markdown, as text')
    assert.ok(buttonNamed(tree, 'Copy Markdown'))
    assert.match(text, /Not on main yet/)
    assert.equal(buttonNamed(tree, 'Regenerate task id'), undefined, 'no regenerate without a collision')
    for (const label of ['Link to task', 'Close', 'Create follow-up']) assert.equal(buttonNamed(tree, label), undefined, `${label} is locked while a draft is prepared`)
    await box.controls.submit('reconcile', 'fb-1')
    assert.equal(box.linked, 0)
    tree = inboxTree(box.state, { controls: box.controls })
    assert.match(textOf(tree), /Not on main yet/)
  })
  assert.deepEqual(calls.at(-1), { url: '/api/roadmap-board/projects/p1/feedback/fb-1/reconcile', method: 'POST', body: {} })
})

test('Check publication links once published and forces a board reload', async () => {
  const item = preparedItem('fb-1', { state: 'awaiting-publication' })
  const linked = { ...item, status: 'linked', version: 3, publication: undefined, preview: undefined, resolution: { actor: 'human', at: 3, targetTaskId: 'M1.3' }, targetAvailable: true, target: { taskId: 'M1.3', title: 'Fix it', status: 'todo', milestoneId: 'M1' } }
  const { fetchImpl } = scriptedFetch((url, init) => (init.method === 'GET' ? { feedback: [item] } : { state: 'linked', feedback: linked }))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    await box.controls.submit('reconcile', 'fb-1')
    assert.equal(box.linked, 1)
    assert.equal(box.state.items[0].status, 'linked')
  })
})

test('a listing that reconciled a prepared item to linked also reloads the board', async () => {
  let linkedNow = false
  const item = preparedItem('fb-1', { state: 'awaiting-publication' })
  const linked = { ...item, status: 'linked', version: 3, resolution: { actor: 'human', at: 3, targetTaskId: 'M1.3' }, targetAvailable: true, target: null }
  const { fetchImpl } = scriptedFetch(() => ({ feedback: [linkedNow ? linked : item] }))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    assert.equal(box.linked, 0)
    linkedNow = true
    await box.controls.refresh()
    assert.equal(box.linked, 1)
  })
})

test('a collision shows the server message, the marker line, the likely-same hint and Regenerate', async () => {
  const conflict = { kind: 'collision', message: 'M1.3 is already on main without the marker.', marker: '<!-- roadmap-feedback:fb-1 -->', likelySame: true }
  const item = preparedItem('fb-1', { state: 'conflict', conflict })
  const regenerated = preparedItem('fb-1', { state: 'awaiting-publication' }, { version: 3 })
  const { calls, fetchImpl } = scriptedFetch((url, init) => (init.method === 'GET' ? { feedback: [item] } : { feedback: regenerated, preview: regenerated.preview }))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    const tree = inboxTree(box.state, { controls: box.controls })
    const text = textOf(tree)
    assert.match(text, /already on main without the marker/)
    assert.ok(walk(tree).some(node => (node.type === 'pre' || node.type === 'code') && textOf(node) === conflict.marker), 'the marker line is shown verbatim')
    assert.match(text, /same title/)
    const regenerate = buttonNamed(tree, 'Regenerate task id')
    assert.ok(regenerate)
    await box.controls.submit('regenerate', 'fb-1')
    assert.equal(box.state.items[0].version, 3)
  })
  assert.deepEqual(calls.at(-1).body, { version: 2, regenerate: true })
  assert.equal(calls.at(-1).url, '/api/roadmap-board/projects/p1/feedback/fb-1/conversion')
})

test('other publication conflicts show their message without Regenerate', () => {
  const item = preparedItem('fb-1', { state: 'conflict', conflict: { kind: 'misplaced-marker', message: 'The marker sits under M2.1; move it into M1.3.' } })
  const tree = inboxTree({ ...hooks.emptyInbox(), loaded: true, items: [item] })
  assert.match(textOf(tree), /move it into M1\.3/)
  assert.equal(buttonNamed(tree, 'Regenerate task id'), undefined)
  const errored = preparedItem('fb-1', { state: 'error', error: { code: 'roadmap-missing', message: 'ROADMAP.md is missing on main.' } })
  assert.match(textOf(inboxTree({ ...hooks.emptyInbox(), loaded: true, items: [errored] })), /ROADMAP\.md is missing on main/)
})

test('Cancel draft posts cancel with the version and unlocks the item; a linked answer reloads the board', async () => {
  const item = preparedItem('fb-1', { state: 'awaiting-publication' })
  let answer = { state: 'cancelled', feedback: fbItem('fb-1', { version: 3, conversion: null, retiredTaskIds: ['M1.3'] }) }
  const { calls, fetchImpl } = scriptedFetch((url, init) => (init.method === 'GET' ? { feedback: [item] } : answer))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    assert.ok(buttonNamed(inboxTree(box.state, { controls: box.controls }), 'Cancel draft'))
    await box.controls.submit('cancel', 'fb-1')
    const tree = inboxTree(box.state, { controls: box.controls })
    assert.ok(buttonNamed(tree, 'Create follow-up'), 'the item is pending again')
    assert.equal(box.linked, 0)
    answer = { state: 'linked', feedback: { ...item, status: 'linked', version: 3, resolution: { actor: 'human', at: 3, targetTaskId: 'M1.3' }, targetAvailable: true, target: null } }
    await box.controls.refresh()
    await box.controls.submit('cancel', 'fb-1')
    assert.equal(box.linked, 1)
  })
  assert.deepEqual(calls.filter(call => call.method === 'POST')[0].body, { version: 2, cancel: true })
})

test('a linked target that left the roadmap and one that is unknown render distinctly', () => {
  const base = { status: 'linked', version: 2, resolution: { actor: 'human', at: 2, targetTaskId: 'M7.7' } }
  const state = (extra) => ({ ...hooks.emptyInbox(), loaded: true, filter: 'history', items: [fbItem('fb-1', { ...base, ...extra })] })
  const gone = textOf(inboxTree(state({ targetAvailable: false, target: null })))
  const unknown = textOf(inboxTree(state({ targetAvailable: null, target: null })))
  assert.match(gone, /M7\.7/)
  assert.match(gone, /no longer in the roadmap/)
  assert.match(unknown, /M7\.7/)
  assert.match(unknown, /status unknown/)
  assert.doesNotMatch(unknown, /no longer in the roadmap/)
})

test('a 409 keeps the entered text and refreshes the item from the returned latest record', async () => {
  const latest = fbItem('fb-1', { status: 'closed', version: 2, resolution: { actor: 'human', at: 2, reason: 'someone else closed it' } })
  const { fetchImpl } = scriptedFetch((url, init) => (init.method === 'GET'
    ? { feedback: [fbItem('fb-1')] }
    : { __status: 409, code: 'feedback-conflict', message: 'Feedback fb-1 is already closed.', feedback: latest }))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    box.controls.openForm('fb-1', 'convert')
    box.controls.draft('convert:fb-1', { title: 'My title', criteria: 'My criteria' })
    await box.controls.submit('convert', 'fb-1')
    assert.equal(box.state.items[0].version, 2, 'the latest record replaced the stale one')
    assert.equal(box.state.items[0].status, 'closed')
    assert.deepEqual(box.state.drafts.get('convert:fb-1'), { title: 'My title', criteria: 'My criteria', destinationMilestoneId: 'M1' })
    assert.equal(box.state.errors.get('fb-1')?.code, 'feedback-conflict')
    const tree = inboxTree(box.state, { controls: box.controls })
    const text = textOf(tree)
    assert.match(text, /Feedback fb-1/, 'the conflicted item stays visible in the pending view')
    assert.match(text, /already closed/)
    const kept = walk(tree).filter(node => node.type === 'textarea' && node.props.readOnly).map(node => node.props.value)
    assert.ok(kept.some(value => /My title/.test(value) && /My criteria/.test(value)), 'the unsent text stays copyable')
  })
})

test('a 409 on a still-pending item keeps the form open with the draft for a retry at the new version', async () => {
  let fail = true
  const { calls, fetchImpl } = scriptedFetch((url, init) => {
    if (init.method === 'GET') return { feedback: [fbItem('fb-1')] }
    if (fail) {
      fail = false
      return { __status: 409, code: 'feedback-conflict', message: 'changed', feedback: fbItem('fb-1', { version: 5 }) }
    }
    return { feedback: fbItem('fb-1', { status: 'closed', version: 6, resolution: { actor: 'human', at: 1, reason: 'Kept reason' } }) }
  })
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    box.controls.openForm('fb-1', 'close')
    box.controls.draft('close:fb-1', { reason: 'Kept reason' })
    await box.controls.submit('close', 'fb-1')
    const tree = inboxTree(box.state, { controls: box.controls })
    const field = walk(tree).find(node => node.type === 'textarea' && node.props.name === 'reason')
    assert.equal(field.props.value, 'Kept reason')
    await box.controls.submit('close', 'fb-1')
  })
  assert.deepEqual(calls.filter(call => call.method === 'POST').map(call => call.body.version), [1, 5])
})

test('a 503 is a retryable inline error; Try again resends the same request', async () => {
  let down = true
  const { calls, fetchImpl } = scriptedFetch((url, init) => {
    if (init.method === 'GET') return { feedback: [] }
    if (down) return { __status: 503, code: 'feedback-unavailable', message: 'storage closed' }
    return { feedback: fbItem('fb-1', { text: 'Keep me' }) }
  })
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    box.controls.openCapture(null)
    box.controls.draft('capture', { text: 'Keep me' })
    await box.controls.submit('add')
    assert.equal(box.state.errors.get('capture')?.code, 'feedback-unavailable')
    assert.equal(box.state.drafts.get('capture').text, 'Keep me')
    const tree = inboxTree(box.state, { controls: box.controls })
    assert.match(textOf(tree), /could not be reached.*try again/i)
    const again = buttonNamed(tree, 'Try again')
    assert.ok(again)
    down = false
    again.props.onClick()
    await flush()
    assert.deepEqual(box.state.items.map(item => item.text), ['Keep me'])
    assert.equal(box.state.errors.has('capture'), false)
  })
  assert.equal(calls.filter(call => call.method === 'POST').length, 2)
})

test('a failed inbox listing shows the error with Try again', async () => {
  let down = true
  const { fetchImpl } = scriptedFetch(() => (down ? { __status: 503, code: 'roadmap-missing', message: 'no roadmap' } : { feedback: [fbItem('fb-1')] }))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    const tree = inboxTree(box.state, { controls: box.controls })
    assert.equal(box.state.loadError?.code, 'roadmap-missing')
    down = false
    buttonNamed(tree, 'Try again').props.onClick()
    await flush()
    assert.equal(box.state.loadError, null)
    assert.equal(box.state.items.length, 1)
  })
})

test('only one inbox request runs at a time', async () => {
  let release
  let posts = 0
  const { fetchImpl } = scriptedFetch((url, init) => {
    if (init.method === 'GET') return { feedback: [fbItem('fb-1'), fbItem('fb-2')] }
    posts += 1
    return new Promise((resolve) => { release = () => resolve({ feedback: fbItem('fb-1', { status: 'closed', version: 2, resolution: { actor: 'human', at: 1, reason: 'r' } }) }) })
  })
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    box.controls.openForm('fb-1', 'close')
    box.controls.draft('close:fb-1', { reason: 'r' })
    box.controls.openForm('fb-2', 'close')
    box.controls.draft('close:fb-2', { reason: 'r' })
    const first = box.controls.submit('close', 'fb-1')
    await box.controls.submit('close', 'fb-2')
    const tree = inboxTree(box.state, { controls: box.controls })
    assert.ok(buttonsOf(tree).filter(node => /Close item|Closing…/.test(textOf(node))).every(node => node.props.disabled === true))
    assert.equal(posts, 1)
    release()
    await first
  })
})

test('feedback text, reasons and Markdown render as text, never as HTML', () => {
  const evil = '<img src=x onerror=alert(1)> **bold**'
  const items = [
    fbItem('fb-1', { text: evil }),
    preparedItem('fb-2', { state: 'awaiting-publication' }, { text: evil, preview: { taskId: 'M1.3', baseCommit: null, destinationMilestoneId: 'M1', markdown: `### M1.3: ${evil}\n` } }),
  ]
  const tree = inboxTree({ ...hooks.emptyInbox(), loaded: true, items })
  const strings = []
  const collect = (node) => {
    if (typeof node === 'string') strings.push(node)
    else if (Array.isArray(node)) node.forEach(collect)
    else if (node && typeof node === 'object') collect(node.props?.children)
  }
  collect(tree)
  assert.ok(strings.includes(evil), 'the raw text is one text child, unparsed')
  assert.ok(strings.includes(`### M1.3: ${evil}\n`), 'Markdown is shown verbatim')
  assert.equal(walk(tree).some(node => node.props?.dangerouslySetInnerHTML !== undefined), false)
})

test('multi-line done-when criteria keep their line breaks on every task card', () => {
  const view = feedbackView()
  view.milestones[1].tasks[0].doneWhen = 'first line\nsecond line\nthird line'
  const tree = hooks.taskCard({
    task: view.milestones[1].tasks[0], milestoneId: 'M2', index: hooks.taskIndex(view), now: 1, handlers: {}, t: hooks.t,
  })
  const lines = walk(tree).filter(node => node.props?.className === 'rb-criteria-line').map(node => textOf(node))
  assert.deepEqual(lines, ['first line', 'second line', 'third line'])
})

/* ── review fixes: hook harness for one component at a time ─────────────── */

/**
 * A minimal hook runtime for ONE function component: state and refs persist
 * across `render()` calls (in hook order), effects run on `flush()` when
 * their deps changed. Child components stay unrendered elements.
 */
function hookHarness() {
  const slots = []
  let cursor = 0
  let queue = []
  const changed = (before, deps) => before === undefined || deps === undefined || deps.length !== before.length || deps.some((dep, i) => !Object.is(dep, before[i]))
  const hooksImpl = {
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
      currentHooks = hooksImpl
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

test('opening an inbox whose draft the Host links during the first listing reloads the board and recounts', async () => {
  const item = preparedItem('fb-1', { state: 'awaiting-publication' })
  const linkedOnHost = { ...item, status: 'linked', version: 3, publication: undefined, preview: undefined, resolution: { actor: 'human', at: 3, targetTaskId: 'M1.3' }, targetAvailable: true, target: null }
  const manual = fbItem('fb-2', { status: 'linked', version: 2, resolution: { actor: 'human', at: 2, targetTaskId: 'M2.1' }, targetAvailable: true, target: null })
  let answer = [linkedOnHost, manual]
  const { fetchImpl } = scriptedFetch(() => ({ feedback: answer }))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    assert.equal(box.linked, 1, 'a follow-up linked by the Host while listing changed the roadmap')
    assert.equal(box.changed, 1, 'every successful listing recounts')
    await box.controls.refresh()
    assert.equal(box.linked, 1, 'an item already seen linked does not reload again')
    assert.equal(box.changed, 2)
    const only = inbox()
    answer = [manual]
    await only.controls.refresh()
    assert.equal(only.linked, 0, 'a manual link from the past is not a fresh publication')
  })
})

test('a mutation during the first listing still ends with a loaded inbox', async () => {
  let releaseList
  let lists = 0
  const { fetchImpl } = scriptedFetch((url, init) => {
    if (init.method === 'POST') return { feedback: fbItem('fb-9', { text: 'new' }) }
    lists += 1
    if (lists === 1) return new Promise((resolve) => { releaseList = () => resolve({ feedback: [] }) })
    return { feedback: [fbItem('fb-9', { text: 'new' })] }
  })
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    const first = box.controls.refresh()
    box.controls.openCapture(null)
    box.controls.draft('capture', { text: 'new' })
    await box.controls.submit('add')
    releaseList()
    await first
    await flush()
    assert.equal(box.state.loaded, true, 'not stuck on Loading')
    assert.deepEqual(box.state.items.map(item => item.id), ['fb-9'])
  })
})

test('closing an inbox mid-request still reloads the board and recounts', async () => {
  let release
  const linked = fbItem('fb-1', { status: 'linked', version: 2, resolution: { actor: 'human', at: 2, targetTaskId: 'M2.1' }, targetAvailable: true, target: null })
  const { fetchImpl } = scriptedFetch((url, init) => (init.method === 'GET'
    ? { feedback: [fbItem('fb-1')] }
    : new Promise((resolve) => { release = () => resolve({ feedback: linked }) })))
  await withFetch(fetchImpl, async () => {
    const box = inbox()
    await box.controls.refresh()
    const changedBefore = box.changed
    box.controls.openForm('fb-1', 'link')
    box.controls.draft('link:fb-1', { targetTaskId: 'M2.1' })
    const posting = box.controls.submit('link', 'fb-1')
    box.controls.dispose()
    release()
    await posting
    assert.equal(box.linked, 1)
    assert.equal(box.changed, changedBefore + 1)
  })
})

test('conflict kinds have English labels', () => {
  const item = preparedItem('fb-1', { state: 'conflict', conflict: { kind: 'duplicate-marker', message: 'two markers' } })
  const text = textOf(inboxTree({ ...hooks.emptyInbox(), loaded: true, items: [item] }))
  assert.match(text, /Duplicate marker/)
  assert.doesNotMatch(text, /\(duplicate-marker\)/)
  for (const kind of ['collision', 'duplicate-marker', 'misplaced-marker', 'duplicate-task']) {
    assert.equal(typeof hooks.copy[`feedback.kind.${kind}`], 'string', kind)
  }
})

test('a single-line Done when keeps the row layout; only multi-line criteria stack', () => {
  const view = feedbackView()
  const cardFor = (doneWhen) => {
    view.milestones[1].tasks[0].doneWhen = doneWhen
    const tree = hooks.taskCard({
      task: view.milestones[1].tasks[0], milestoneId: 'M2', index: hooks.taskIndex(view), now: 1, handlers: {}, t: hooks.t,
    })
    return walk(tree).find(node => /rb-task-meta/.test(node.props?.className ?? '') && /Done when/.test(textOf(node)))
  }
  const single = cardFor('pipeline green')
  assert.doesNotMatch(single.props.className, /rb-criteria\b/)
  assert.match(textOf(single), /pipeline green/)
  assert.match(cardFor('one\ntwo').props.className, /rb-criteria\b/)
})

test('Give feedback focuses the capture field and scrolls it into view', async () => {
  const { fetchImpl } = scriptedFetch(() => ({ feedback: [] }))
  await withFetch(fetchImpl, async () => {
    const harness = hookHarness()
    const view = feedbackView()
    const props = (nonce) => ({
      projectId: 'p1', milestone: view.milestones[0], milestones: view.milestones, index: hooks.taskIndex(view),
      baseBranch: 'main', roadmapPath: 'ROADMAP.md', capture: { nonce, sourceTaskId: 'M1.1' }, t: hooks.t,
    })
    harness.render(() => hooks.feedbackInboxComponent(props(0)))
    harness.flush()
    await flush()
    harness.render(() => hooks.feedbackInboxComponent(props(1)))
    harness.flush()
    const element = harness.render(() => hooks.feedbackInboxComponent(props(1)))
    assert.equal(element.props.state.drafts.get('capture')?.sourceTaskId, 'M1.1')
    const calls = []
    element.props.captureRef.current = { focus: () => calls.push('focus'), scrollIntoView: (options) => calls.push(['scroll', options]) }
    harness.flush()
    assert.deepEqual(calls, ['focus', ['scroll', { block: 'nearest' }]])
    const form = walk(expand(element)).find(node => node.type === 'textarea' && node.props.name === 'text')
    assert.equal(form.props.ref, element.props.captureRef, 'the capture textarea carries the focus ref')
    harness.render(() => hooks.feedbackInboxComponent(props(1)))
    harness.flush()
    assert.equal(calls.length, 2, 'focus happens once per Give feedback')
    harness.unmount()
  })
})

/* ── unsent drafts survive an inbox unmount (QA: roadmap-missing hides milestones) ── */

test('unsent capture and per-item drafts are restored by the next inbox of the same milestone', async () => {
  const { fetchImpl } = scriptedFetch(() => ({ feedback: [fbItem('fb-1'), fbItem('fb-2')] }))
  await withFetch(fetchImpl, async () => {
    const first = inbox()
    await first.controls.refresh()
    first.controls.openCapture('M1.1')
    first.controls.draft('capture', { text: 'Typed but not saved', category: 'change' })
    first.controls.openForm('fb-1', 'convert')
    first.controls.draft('convert:fb-1', { title: 'T', criteria: 'C', destinationMilestoneId: 'M2' })
    first.controls.openForm('fb-2', 'close')
    first.controls.draft('close:fb-2', { reason: 'Because' })
    first.controls.dispose()

    const second = inbox('M1', {}, { keepDrafts: true })
    assert.deepEqual(second.state?.drafts.get('capture'), { text: 'Typed but not saved', category: 'change', sourceTaskId: 'M1.1' }, 'restored at once')
    await second.controls.refresh()
    assert.deepEqual(second.state.drafts.get('convert:fb-1'), { title: 'T', criteria: 'C', destinationMilestoneId: 'M2' })
    assert.equal(second.state.forms.get('fb-1'), 'convert')
    assert.equal(second.state.forms.get('fb-2'), 'close')
    const tree = inboxTree(second.state, { controls: second.controls })
    assert.equal(walk(tree).find(node => node.type === 'textarea' && node.props.name === 'text').props.value, 'Typed but not saved')
    assert.equal(walk(tree).find(node => node.type === 'textarea' && node.props.name === 'reason').props.value, 'Because')

    const other = inbox('M2', {}, { keepDrafts: true })
    assert.equal(other.state?.drafts.has('capture') ?? false, false, 'drafts are per milestone')
    second.controls.dispose()
  })
})

test('a saved or cancelled draft is forgotten; a draft finished after the inbox closed too', async () => {
  let release
  const { fetchImpl } = scriptedFetch((url, init) => {
    if (init.method === 'GET') return { feedback: [fbItem('fb-1')] }
    if (url.endsWith('/resolve')) return new Promise((resolve) => { release = () => resolve({ feedback: fbItem('fb-1', { status: 'closed', version: 2, resolution: { actor: 'human', at: 1, reason: 'r' } }) }) })
    return { feedback: fbItem('fb-9', { text: 'saved' }) }
  })
  await withFetch(fetchImpl, async () => {
    const first = inbox()
    await first.controls.refresh()
    first.controls.openCapture(null)
    first.controls.draft('capture', { text: 'saved' })
    await first.controls.submit('add')
    first.controls.openForm('fb-1', 'link')
    first.controls.closeForm('fb-1')
    first.controls.dispose()
    const second = inbox('M1', {}, { keepDrafts: true })
    assert.equal(second.state?.drafts.size ?? 0, 0, 'nothing left after a save and an explicit cancel')
    await second.controls.refresh()
    second.controls.openForm('fb-1', 'close')
    second.controls.draft('close:fb-1', { reason: 'r' })
    const closing = second.controls.submit('close', 'fb-1')
    second.controls.dispose()
    release()
    await closing
    const third = inbox('M1', {}, { keepDrafts: true })
    assert.equal(third.state?.drafts.has('close:fb-1') ?? false, false, 'a request that succeeded after unmount clears its draft')
    third.controls.dispose()
  })
})

test('a remounted inbox does not replay an old Give feedback over a cancelled capture', async () => {
  hooks.clearFeedbackDrafts()
  const { fetchImpl } = scriptedFetch(() => ({ feedback: [] }))
  await withFetch(fetchImpl, async () => {
    const view = feedbackView()
    const props = { projectId: 'p1', milestone: view.milestones[0], milestones: view.milestones, index: hooks.taskIndex(view), baseBranch: 'main', roadmapPath: 'ROADMAP.md', capture: { nonce: 1, sourceTaskId: 'M1.1' }, t: hooks.t }
    const one = hookHarness()
    one.render(() => hooks.feedbackInboxComponent(props))
    one.flush()
    let element = one.render(() => hooks.feedbackInboxComponent(props))
    assert.equal(element.props.state.drafts.has('capture'), true)
    element.props.controls.cancelCapture()
    one.unmount()
    const two = hookHarness()
    two.render(() => hooks.feedbackInboxComponent(props))
    two.flush()
    element = two.render(() => hooks.feedbackInboxComponent(props))
    assert.equal(element.props.state.drafts.has('capture'), false, 'the same request is not opened twice')
    two.unmount()
    await flush()
  })
})

test('the kept-drafts note carries the milestones placeholder', () => {
  assert.match(hooks.copy['feedback.keptDrafts'], /\{milestones\}/)
})

test('Give feedback opens the form again after the inbox was closed (cancel or save in between)', async () => {
  hooks.clearFeedbackDrafts()
  const { fetchImpl } = scriptedFetch((url, init) => (init.method === 'POST' ? { feedback: fbItem('fb-7', { sourceTaskId: 'M1.1' }) } : { feedback: [] }))
  await withFetch(fetchImpl, async () => {
    const view = feedbackView()
    const mount = async (nonce, sourceTaskId) => {
      const harness = hookHarness()
      const props = {
        projectId: 'p1', milestone: view.milestones[0], milestones: view.milestones, index: hooks.taskIndex(view),
        baseBranch: 'main', roadmapPath: 'ROADMAP.md', capture: { nonce, sourceTaskId }, t: hooks.t,
      }
      harness.render(() => hooks.feedbackInboxComponent(props))
      harness.flush()
      await flush()
      const element = harness.render(() => hooks.feedbackInboxComponent(props))
      harness.flush()
      return { harness, element }
    }

    let first = await mount(1, 'M1.1')
    assert.equal(first.element.props.state.drafts.get('capture')?.sourceTaskId, 'M1.1')
    first.element.props.controls.cancelCapture()
    first.harness.unmount()

    let second = await mount(2, 'M1.2')
    assert.equal(second.element.props.state.drafts.get('capture')?.sourceTaskId, 'M1.2', 'the form opens again, prefilled with the new task')
    second.element.props.controls.draft('capture', { text: 'saved one' })
    await second.element.props.controls.submit('add')
    second.harness.unmount()

    let third = await mount(3, 'M1.1')
    assert.deepEqual(third.element.props.state.drafts.get('capture'), { text: '', category: '', sourceTaskId: 'M1.1' }, 'a fresh form after a save')
    third.harness.unmount()
  })
})

test('a draft saved by a closed inbox is dropped from the live inbox that restored it (unless edited since)', async () => {
  let release
  const { fetchImpl } = scriptedFetch((url, init) => (init.method === 'GET'
    ? { feedback: [] }
    : new Promise((resolve) => { release = () => resolve({ feedback: fbItem('fb-8', { text: 'once' }) }) })))
  await withFetch(fetchImpl, async () => {
    const first = inbox()
    await first.controls.refresh()
    first.controls.openCapture(null)
    first.controls.draft('capture', { text: 'once' })
    const saving = first.controls.submit('add')
    first.controls.dispose()
    const second = inbox('M1', {}, { keepDrafts: true })
    await second.controls.refresh()
    assert.equal(second.state.drafts.get('capture')?.text, 'once', 'restored while the save is in flight')
    release()
    await saving
    await flush()
    assert.equal(second.state.drafts.has('capture'), false, 'the saved text is not offered again')
    second.controls.dispose()

    // Edited in the live inbox meanwhile: kept.
    const third = inbox()
    await third.controls.refresh()
    third.controls.openCapture(null)
    third.controls.draft('capture', { text: 'v1' })
    const again = third.controls.submit('add')
    third.controls.dispose()
    const fourth = inbox('M1', {}, { keepDrafts: true })
    fourth.controls.draft('capture', { text: 'v2, edited' })
    release()
    await again
    await flush()
    assert.equal(fourth.state.drafts.get('capture')?.text, 'v2, edited')
    fourth.controls.dispose()
  })
})

// Keep this last: every scripted request happened inside its own test.
test('no scripted request outlived its test', () => {
  assert.deepEqual(lateCalls, [])
})

/* ── Agent activity on task cards (M1.2) ──────────────────────────────────── */

/** startView with an agent tree on M1.2: a working main agent, one working and one idle sub-agent, one nested. */
function activityView(activity = {
  sessionId: 'sess-main', name: 'main', provider: 'anthropic', model: 'claude', effort: 'high', preset: 'default', state: 'working',
  children: [
    {
      sessionId: 'sess-impl', name: 'impl-3', provider: 'anthropic', model: 'claude', state: 'working',
      children: [{ sessionId: 'sess-probe', name: 'probe', state: 'idle', children: [] }],
    },
    { sessionId: 'sess-review', name: 'review-2', model: 'claude', state: 'idle', children: [] },
  ],
}) {
  const view = startView('sess-main')
  view.milestones[0].tasks = view.milestones[0].tasks.map(task => ({ ...task, activity: task.id === 'M1.2' ? activity : null }))
  return view
}

/** The rendered M1.2 card with `openSession` recorded into `opened`. */
function activityCard({ view = activityView(), opened = [] } = {}) {
  const tr = hooks.t
  const slots = applyWith({})
  hooks.renderSnapshot(view, tr, 'render-session', null, undefined, { start: true })
  const board = findComponent(slots[0].component({ sessionId: 'render-session' }), 'KanbanBoard')
  const card = drawerCard(board, 'M1.2')
  const handlers = { ...card.props.handlers, openSession: (id) => { opened.push(id); return { ok: true } } }
  return card.type({ ...card.props, handlers })
}

/** Every rendered agent row (element with data-session), calling function components. */
function agentRows(tree) {
  const out = []
  const visit = (node, depth = 0) => {
    if (node === null || typeof node !== 'object' || depth > 60) return
    if (Array.isArray(node)) { for (const child of node) visit(child, depth); return }
    if (typeof node.type === 'function') { visit(node.type(node.props ?? {}), depth + 1); return }
    if (typeof node.props?.['data-session'] === 'string') out.push(node)
    visit(node.props?.children, depth + 1)
  }
  visit(tree)
  return out
}

test('a claimed task shows its agent tree: name, model and effort, preset, state, nesting', () => {
  const tree = activityCard()
  const text = textOf(tree)
  assert.match(text, /Agents/)
  const rows = agentRows(tree)
  assert.deepEqual(rows.map(row => row.props['data-session']), ['sess-main', 'sess-impl', 'sess-probe', 'sess-review'])
  assert.deepEqual(rows.map(row => row.props['data-depth']), [0, 1, 2, 1])
  assert.deepEqual(rows.map(row => row.props['data-state']), ['working', 'working', 'idle', 'idle'])
  const main = textOf(rows[0])
  assert.match(main, /main/)
  assert.match(main, /anthropic\/claude \(high\)/)
  assert.match(main, /preset: default/)
  assert.match(main, /working/)
  assert.match(textOf(rows[1]), /impl-3/)
  assert.doesNotMatch(textOf(rows[1]), /preset/, 'no preset, no preset label')
  assert.match(textOf(rows[2]), /idle/)
  assert.match(textOf(rows[3]), /^.*claude.*$/)
})

test('clicking an agent row opens that session', () => {
  const opened = []
  const tree = activityCard({ opened })
  const rows = agentRows(tree)
  const link = (row) => walk(row).find(node => node.type === 'button')
  link(rows[0]).props.onClick()
  link(rows[2]).props.onClick()
  assert.deepEqual(opened, ['sess-main', 'sess-probe'])
  assert.equal(link(rows[1]).props.title, 'Open session impl-3')
})

test('no tree renders without activity, and a malformed tree degrades to what is readable', () => {
  assert.equal(agentRows(activityCard({ view: activityView(null) })).length, 0)
  const odd = { sessionId: 'sess-main', state: 'weird', children: [null, { name: 'no-id' }, { sessionId: 'c', children: 'x' }] }
  const rows = agentRows(activityCard({ view: activityView(odd) }))
  assert.deepEqual(rows.map(row => row.props['data-session']), ['sess-main', 'c'])
  assert.deepEqual(rows.map(row => row.props['data-state']), ['idle', 'idle'])
})

/* ── project agents (spec 2026-11-28-agent-directory §3) ─────────────────── */

const AGENT_ROWS = [
  { name: 'reviewer', description: 'Reviews diffs.', body: 'x', extra: [], fileHash: null, version: 1, error: null, model: null, status: 'not-assigned' },
  { name: 'bad-file', description: '', body: '', extra: [], fileHash: null, version: 1, error: 'name is missing', model: null, status: 'invalid' },
]

test('the agents section is collapsed by default and lists agents with their status when open', () => {
  const t = hooks.t
  const collapsed = textOf(hooks.agentsPanel({ projectId: 'p1', t }))
  assert.match(collapsed, /Project agents/)
  assert.doesNotMatch(collapsed, /New agent/)
  const open = textOf(hooks.agentsPanel({ projectId: 'p1', t, initial: { open: true, agents: AGENT_ROWS } }))
  assert.match(open, /New agent/)
  assert.match(open, /reviewer/)
  assert.match(open, /Reviews diffs\./)
  assert.match(open, /no model — cannot be delegated to/)
  assert.match(open, /Invalid file in \.agent\/agents, not imported: name is missing/)
  assert.match(open, /Export to \.agent\/agents/)
})

test('the agent form locks the name of an existing agent', () => {
  const t = hooks.t
  const form = face.testHooks().agentForm({ draft: { name: 'reviewer', description: 'Reviews.', body: 'x', isNew: false }, busy: false, t, onCancel() {}, onSave() {} })
  const name = walk(form).find(node => node.type === 'input' && node.props.name === 'name')
  assert.equal(name.props.disabled, true)
  assert.match(textOf(form), /Edit reviewer/)
  const blank = face.testHooks().agentForm({ draft: { name: '', description: '', body: '', isNew: true }, busy: false, t, onCancel() {}, onSave() {} })
  assert.equal(walk(blank).find(node => node.type === 'input' && node.props.name === 'name').props.disabled, false)
})

test('agent requests use the documented routes and bodies', async () => {
  requests.length = 0
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, method: init.method ?? 'GET', body: init.body })
    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ agents: [], agent: { name: 'qa' }, removed: 'qa' }) }
  }
  try {
    const r = face.testHooks().agentRequests
    await r.list('p 1')
    await r.save('p 1', { name: 'qa', description: 'd', body: 'b', isNew: true }, 0)
    await r.save('p 1', { name: 'qa', description: 'd', body: 'b', isNew: false }, 1)
    await r.remove('p 1', 'qa', 2)
    await r.sync('p 1', 'import', { baseVersion: 3, mode: 'merge' })
    await r.sync('p 1', 'export', { force: true })
    assert.deepEqual(requests.map(entry => [entry.method, entry.url, entry.body === undefined ? null : JSON.parse(entry.body)]), [
      ['GET', '/api/roadmap-board/projects/p%201/agents', null],
      ['POST', '/api/roadmap-board/projects/p%201/agents', { name: 'qa', description: 'd', body: 'b', baseVersion: 0 }],
      ['PUT', '/api/roadmap-board/projects/p%201/agents/qa', { description: 'd', body: 'b', baseVersion: 1 }],
      ['POST', '/api/roadmap-board/projects/p%201/agents/qa/remove', { baseVersion: 2 }],
      ['POST', '/api/roadmap-board/projects/p%201/agents/import', { baseVersion: 3, mode: 'merge' }],
      ['POST', '/api/roadmap-board/projects/p%201/agents/export', { force: true }],
    ])
  } finally {
    globalThis.fetch = defaultFetch
  }
})

test('a failed request keeps the Host payload, so a conflict can show the current file', async () => {
  globalThis.fetch = async () => ({
    ok: false, status: 409, statusText: 'Conflict',
    json: async () => ({ code: 'agent-conflict', message: 'changed', agent: { name: 'qa', description: 'Now.', body: 'b', hash: 'h2' } }),
  })
  try {
    await assert.rejects(face.testHooks().agentRequests.save('p1', { name: 'qa', description: 'd', body: 'b', isNew: false }, 1),
      error => error.code === 'agent-conflict' && error.details.agent.hash === 'h2')
  } finally {
    globalThis.fetch = defaultFetch
  }
})

/* ── review fixes: per-project panel, reload after a conflict ─────────────── */

test('the agents section is keyed by project, so drafts never carry over to another project', () => {
  assert.match(CSS, /h\('dialog', \{\s*key: `agents:\$\{projectId\}`/)
})

/** Every element of a tree with function components expanded (their hooks are the current ones). */
function expandTree(node, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) expandTree(child, out)
    return out
  }
  if (node === null || typeof node !== 'object' || !('type' in node)) return out
  if (typeof node.type === 'function') return expandTree(node.type(node.props ?? {}), out)
  out.push(node)
  expandTree(node.props?.children, out)
  return out
}

test('a remove refused with agent-conflict shows the current agents and reloads, so the next try uses the current version', async () => {
  const t = hooks.t
  const harness = hookHarness()
  const calls = []
  const fresh = { ...AGENT_ROWS[0], description: 'Edited outside.', version: 2 }
  globalThis.fetch = async (url, init = {}) => {
    calls.push(`${init.method ?? 'GET'} ${url}`)
    if (init.method === 'POST') {
      return { ok: false, status: 409, statusText: 'Conflict', json: async () => ({ code: 'agent-conflict', message: 'changed', version: 2, agents: [fresh] }) }
    }
    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ version: 2, agents: [fresh], invalid: [], syncStatus: 'unsynced' }) }
  }
  try {
    const props = { projectId: 'p1', t, initial: { open: true, agents: [AGENT_ROWS[0]] } }
    const render = () => harness.render(() => expandTree(face.testHooks().agentsPanel(props)))
    const button = (tree, label) => tree.find(node => node.type === 'button' && textOf(node) === label)
    button(render(), 'Remove').props.onClick()
    button(render(), 'Remove the agent').props.onClick()
    for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, ['POST /api/roadmap-board/projects/p1/agents/reviewer/remove', 'GET /api/roadmap-board/projects/p1/agents', 'GET /api/roadmap-board/projects/p1/models'])
    const text = textOf(render())
    assert.match(text, /Edited outside\./)
    assert.match(text, /changed/)
  } finally {
    globalThis.fetch = defaultFetch
  }
})

const MODELS = {
  default: { provider: 'omni', model: 'codex' },
  choices: [
    { provider: 'omni', providerName: 'Omni', model: 'codex', modelName: 'Codex', efforts: [] },
    { provider: 'omni', providerName: 'Omni', model: 'claude', modelName: 'Claude', efforts: [{ id: 'high', name: 'High' }] },
  ],
  failures: [],
}

test('only DSH default and live catalog entries are selectable', () => {
  const t = hooks.t
  const options = hooks.modelOptions(MODELS, null, t)
  assert.deepEqual(options.map(option => option.label), ['Not assigned', 'DSH default (omni/codex)', 'Omni · Codex', 'Omni · Claude · High'])
  assert.deepEqual(options.filter(option => !option.disabled).map(option => option.label), ['DSH default (omni/codex)', 'Omni · Codex', 'Omni · Claude · High'])
  const gone = { kind: 'route', provider: 'omni', model: 'retired' }
  const stale = hooks.modelOptions(MODELS, gone, t).at(-1)
  assert.equal(stale.label, 'omni/retired (not available)')
  assert.equal(stale.disabled, true)
  for (const selection of [null, { kind: 'default' }, { kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'high' }, { kind: 'route', provider: 'a/b', model: 'c"d' }]) {
    assert.deepEqual(hooks.selectionFromValue(hooks.selectionValue(selection)), selection)
  }
})

test('the model select shows the current mapping and is disabled without a catalog', () => {
  const t = hooks.t
  const agent = { name: 'qa', model: { kind: 'default' }, status: 'ready' }
  const select = walk(face.testHooks().agentModelSelect({ agent, models: MODELS, busy: false, t, onChange() {} })).find(node => node.type === 'select')
  assert.equal(select.props.value, 'default')
  assert.equal(select.props.disabled, false)
  assert.equal(walk(select).some(node => node.type === 'option' && node.props.value === ''), false)
  const none = walk(face.testHooks().agentModelSelect({ agent, models: null, busy: false, t, onChange() {} })).find(node => node.type === 'select')
  assert.equal(none.props.disabled, true)
})

test('model requests use the documented routes', async () => {
  requests.length = 0
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, method: init.method ?? 'GET', body: init.body })
    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ models: MODELS, agent: { name: 'qa' } }) }
  }
  try {
    const r = face.testHooks().agentRequests
    assert.deepEqual(await r.models('p1'), MODELS)
    await r.setModel('p1', 'qa', { kind: 'default' })
    assert.deepEqual(requests.map(entry => [entry.method, entry.url, entry.body === undefined ? null : JSON.parse(entry.body)]), [
      ['GET', '/api/roadmap-board/projects/p1/models', null],
      ['PUT', '/api/roadmap-board/projects/p1/agents/qa/model', { selection: { kind: 'default' } }],
    ])
  } finally {
    globalThis.fetch = defaultFetch
  }
})

test('the agents panel offers model selection only on valid rows and displays the saved mapping', async () => {
  const t = hooks.t
  const harness = hookHarness()
  const calls = []
  const mapped = { ...AGENT_ROWS[0], model: { kind: 'default' }, status: 'ready' }
  globalThis.fetch = async (url, init = {}) => {
    calls.push([init.method ?? 'GET', url, init.body && JSON.parse(init.body)])
    const data = url.endsWith('/models') ? { models: MODELS }
      : init.method === 'PUT' ? { agent: mapped } : { agents: [mapped, AGENT_ROWS[1]] }
    return { ok: true, status: 200, statusText: 'OK', json: async () => data }
  }
  try {
    const props = { projectId: 'p1', t, initial: { open: true, agents: AGENT_ROWS, models: MODELS } }
    const render = () => harness.render(() => expandTree(face.testHooks().agentsPanel(props)))
    const selects = () => render().filter(node => node.type === 'select')
    assert.equal(selects().length, 1)
    assert.equal(selects()[0].props.value, '')
    selects()[0].props.onChange({ target: { value: '' } })
    assert.deepEqual(calls, [])
    selects()[0].props.onChange({ target: { value: 'default' } })
    assert.equal(selects()[0].props.disabled, true)
    assert.equal(textOf(render().find(node => node.props?.role === 'status')), 'Saving model…')
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, [
      ['PUT', '/api/roadmap-board/projects/p1/agents/reviewer/model', { selection: { kind: 'default' } }],
      ['GET', '/api/roadmap-board/projects/p1/agents', undefined],
      ['GET', '/api/roadmap-board/projects/p1/models', undefined],
    ])
    assert.equal(selects()[0].props.value, 'default')
    assert.equal(selects()[0].props.disabled, false)
    assert.equal(textOf(render().find(node => node.props?.role === 'status')), '')
  } finally {
    globalThis.fetch = defaultFetch
  }
})

test('the links preview lists every path with its state, and Create is enabled only without conflicts', () => {
  const t = hooks.t
  const links = [
    { path: '.claude/agents', target: '../.agent/agents', state: 'missing' },
    { path: '.codex/agents', target: '../.agent/targets/codex/agents', state: 'linked' },
  ]
  const view = face.testHooks().agentLinks({ projectId: 'p1', t, initial: links })
  assert.match(textOf(view), /\.claude\/agents → \.\.\/\.agent\/agents/)
  assert.match(textOf(view), /will be created/)
  const create = walk(view).find(node => node.type === 'button' && textOf(node) === 'Create links')
  assert.equal(create.props.disabled, false)
  const blocked = face.testHooks().agentLinks({ projectId: 'p1', t, initial: [...links, { path: '.agents/skills', target: '../.agent/skills', state: 'conflict', detail: 'taken' }] })
  assert.match(textOf(blocked), /conflict: taken/)
  assert.equal(walk(blocked).find(node => node.type === 'button' && textOf(node) === 'Create links').props.disabled, true)
})

test('the open agents section offers the link action; the collapsed one does not', () => {
  const t = hooks.t
  const harness = hookHarness()
  const label = (tree) => tree.some(node => node.type === 'button' && textOf(node) === 'Link for Codex and Claude Code')
  assert.equal(label(harness.render(() => expandTree(face.testHooks().agentsPanel({ projectId: 'p1', t })))), false)
  const open = hookHarness()
  assert.equal(label(open.render(() => expandTree(face.testHooks().agentsPanel({ projectId: 'p1', t, initial: { open: true, agents: [] } })))), true)
})

test('the link action previews, then a link-conflict shows the conflicting path and blocks Create', async () => {
  const t = hooks.t
  const harness = hookHarness()
  const calls = []
  const missing = [{ path: '.claude/agents', target: '../.agent/agents', state: 'missing' }]
  const conflicted = [{ path: '.claude/agents', target: '../.agent/agents', state: 'conflict', detail: '.claude/agents already exists and is not this link' }]
  globalThis.fetch = async (url, init = {}) => {
    calls.push(`${init.method ?? 'GET'} ${url}`)
    if (init.method === 'POST') return { ok: false, status: 409, statusText: 'Conflict', json: async () => ({ code: 'link-conflict', message: 'Nothing was changed', links: conflicted }) }
    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ links: missing }) }
  }
  try {
    const render = () => harness.render(() => expandTree(face.testHooks().agentLinks({ projectId: 'p1', t })))
    const button = (tree, text) => tree.find(node => node.type === 'button' && textOf(node) === text)
    assert.equal(button(render(), 'Create links'), undefined, 'no Create before a preview')
    button(render(), 'Link for Codex and Claude Code').props.onClick()
    for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve))
    assert.match(textOf(render()), /will be created/)
    button(render(), 'Create links').props.onClick()
    for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve))
    const tree = render()
    assert.deepEqual(calls, ['GET /api/roadmap-board/projects/p1/agent-links', 'POST /api/roadmap-board/projects/p1/agent-links'])
    assert.match(textOf(tree), /A link path is taken; nothing was changed\./)
    assert.match(textOf(tree), /conflict: \.claude\/agents already exists/)
    assert.equal(button(tree, 'Create links').props.disabled, true)
  } finally {
    globalThis.fetch = defaultFetch
  }
})

for (const staleFailure of [false, true]) {
  test(`a superseded agent/catalog refresh cannot replace the saved mapping (${staleFailure ? 'failure' : 'success'})`, async () => {
    const harness = hookHarness()
    const mapped = { ...AGENT_ROWS[0], model: { kind: 'default' }, status: 'ready' }
    const older = new Map()
    const ok = data => ({ ok: true, status: 200, json: async () => data })
    let saved = false
    globalThis.fetch = async (url, init) => {
      if (init?.method === 'PUT') {
        saved = true
        return ok({ agent: mapped })
      }
      const kind = url.endsWith('/models') ? 'models' : 'agents'
      if (!saved) return new Promise(resolve => older.set(kind, resolve))
      return ok(kind === 'models' ? { models: MODELS } : { agents: [mapped] })
    }
    try {
      const props = { projectId: 'p1', t, initial: { open: true, agents: [AGENT_ROWS[0]], models: MODELS } }
      const render = () => harness.render(() => expandTree(face.testHooks().agentsPanel(props)))
      const select = () => render().find(node => node.type === 'select')
      render()
      harness.flush()
      assert.equal(textOf(render().find(node => node.props?.role === 'status')), 'Loading model choices…')
      select().props.onChange({ target: { value: 'default' } })
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(select().props.value, 'default')
      for (const [kind, resolve] of older) {
        resolve(staleFailure ? { ok: false, status: 503, json: async () => ({ code: 'models-unavailable', message: 'old failure' }) }
          : ok(kind === 'models' ? { models: { ...MODELS, choices: [] } } : { agents: [AGENT_ROWS[0]] }))
      }
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(select().props.value, 'default')
      assert.equal(select().props.disabled, false)
      assert.equal(walk(select()).filter(node => node.type === 'option').length, 3)
      assert.doesNotMatch(textOf(render()), /old failure/)
    } finally {
      globalThis.fetch = defaultFetch
    }
  })
}

/**
 * Project agents moved into Roadmap settings (M14 review): the Settings popover
 * carries a Manage row that opens the agents dialog. Returns the tree to read next.
 */
function openAgentSettings(tree, render = null) {
  // The form is a function component, so its id is only visible to an expanded
  // tree; the popover wrapper is a plain element and marks "already open".
  if (walk(tree).some(node => node.props?.role === 'dialog' && node.props?.['aria-label'] === 'Roadmap settings')) return tree
  walk(tree).find(node => node.type === 'button' && node.props?.['aria-label'] === 'Roadmap settings').props.onClick()
  return typeof render === 'function' ? render() : tree
}
function manageAgents(tree, render = null) {
  walk(tree).find(node => node.type === 'button' && node.props?.['data-settings-agents'] !== undefined).props.onClick()
  return typeof render === 'function' ? render() : tree
}
test('the Kanban board opens project subagent configuration from Roadmap settings and returns to the board', () => {
  const harness = hookHarness()
  const tr = hooks.t
  const view = { ...VIEW, project: { ...VIEW.project, projectId: 'p2' } }
  const store = { snapshot: { projectId: 'p2', view, connected: true, streamError: null, loadError: null } }
  const render = () => expandTree(harness.render(() => face.testHooks().kanbanBoard({ store, projects: [], t: tr })))
  const dialogIn = tree => tree.find(node => node.type === 'dialog')
  const first = render()
  assert.equal(dialogIn(first), undefined)
  // Project agents are a project setting now: open Settings, then its Manage row.
  const settings = walk(first).find(node => node.type === 'button' && node.props?.['aria-label'] === 'Roadmap settings')
  let focusRestored = false
  settings.props.ref.current = { focus: () => { focusRestored = true } }
  const opened = openAgentSettings(first, render)
  const manage = walk(opened).find(node => node.type === 'button' && node.props?.['data-settings-agents'] !== undefined)
  assert.ok(manage, 'Settings offers a Manage action for project agents')
  manageAgents(opened, render)
  const dialog = dialogIn(render())
  assert.equal(dialog.props['aria-labelledby'], 'rb-kb-agents-title')
  assert.equal(walk(dialog).find(node => node.props?.id === 'rb-kb-agents-title') !== undefined, true)
  const panel = walk(dialog).find(node => typeof node.type === 'function' && node.props?.projectId === 'p2')
  assert.equal(panel?.props.projectId, 'p2')
  assert.match(textOf(dialog), /Loading agents/)
  const closeButton = walk(dialog).find(node => node.type === 'button' && node.props['aria-label'] === 'Close')
  let closed = false
  let shown = false
  dialog.props.ref({
    open: false, showModal: () => { shown = true },
    close: () => { closed = true; dialog.props.onClose?.() },
  })
  assert.equal(shown, true)
  closeButton.props.onClick()
  assert.equal(closed, true)
  assert.equal(focusRestored, true, 'focus returns to Roadmap settings, the control that opened it')
  assert.equal(dialogIn(render()), undefined)
})
test('an open Kanban subagent panel is never rendered for a different project', () => {
  const harness = hookHarness()
  const store = { snapshot: { projectId: 'p1', view: null, connected: true, streamError: null, loadError: null } }
  const render = () => expandTree(harness.render(() => face.testHooks().kanbanBoard({ store, projects: [], t })))
  manageAgents(openAgentSettings(render(), render), render)
  assert.ok(render().find(node => node.type === 'dialog'))
  store.snapshot = { ...store.snapshot, projectId: 'p2' }
  assert.equal(render().find(node => node.type === 'dialog'), undefined)
})

test('keys typed in the Kanban subagent dialog do not reach DSH global shortcuts', () => {
  const harness = hookHarness()
  const store = { snapshot: { projectId: 'p1', view: null, connected: true, streamError: null, loadError: null } }
  const render = () => expandTree(harness.render(() => face.testHooks().kanbanBoard({ store, projects: [], t })))
  openAgentSettings(render())
  manageAgents(render())
  const dialog = render().find(node => node.type === 'dialog')
  assert.equal(dialog.props.role, 'dialog')
  assert.equal(dialog.props['aria-modal'], 'true')
  let stopped = false
  dialog.props.onKeyDown({ key: 'k', stopPropagation: () => { stopped = true } })
  assert.equal(stopped, true)
  const panel = walk(dialog).find(node => typeof node.type === 'function' && node.props?.projectId === 'p1')
  assert.equal(panel.props.embedded, true)
})

test('Escape and close keep the Kanban subagent dialog open while an agent form is unsaved', () => {
  const harness = hookHarness()
  const store = { snapshot: { projectId: 'p1', view: null, connected: true, streamError: null, loadError: null } }
  const render = () => expandTree(harness.render(() => face.testHooks().kanbanBoard({ store, projects: [], t })))
  openAgentSettings(render())
  manageAgents(render())
  let dialog = render().find(node => node.type === 'dialog')
  let closed = false
  dialog.props.ref({ open: true, showModal() {}, close: () => { closed = true } })
  const panel = walk(dialog).find(node => typeof node.type === 'function' && node.props?.projectId === 'p1')
  panel.props.onDraftChange(true)

  let prevented = false
  dialog.props.onCancel({ preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  dialog = render().find(node => node.type === 'dialog')
  assert.match(textOf(dialog), /Save or cancel the open agent form before closing\./)
  walk(dialog).find(node => node.type === 'button' && node.props['aria-label'] === 'Close').props.onClick()
  assert.equal(closed, false)

  panel.props.onDraftChange(false)
  dialog = render().find(node => node.type === 'dialog')
  assert.doesNotMatch(textOf(dialog), /Save or cancel/)
  let allowed = true
  dialog.props.onCancel({ preventDefault: () => { allowed = false } })
  assert.equal(allowed, true)
  walk(dialog).find(node => node.type === 'button' && node.props['aria-label'] === 'Close').props.onClick()
  assert.equal(closed, true)
})

test('the embedded agents panel is always open and has no collapse toggle', () => {
  const tree = walk(face.testHooks().agentsPanel({ projectId: 'p1', t, embedded: true, onDraftChange() {}, initial: { agents: [] } }))
  assert.equal(tree.some(node => node.type === 'button' && node.props['aria-expanded'] !== undefined), false)
  assert.ok(tree.some(node => node.type === 'button' && textOf(node) === 'New agent'))
})

test('a forced close of the Kanban subagent dialog reopens it while an agent form is unsaved', () => {
  const harness = hookHarness()
  const store = { snapshot: { projectId: 'p1', view: null, connected: true, streamError: null, loadError: null } }
  const render = () => expandTree(harness.render(() => face.testHooks().kanbanBoard({ store, projects: [], t })))
  openAgentSettings(render())
  manageAgents(render())
  let dialog = render().find(node => node.type === 'dialog')
  let reopened = 0
  const element = { open: false, isConnected: true, showModal: () => { reopened += 1; element.open = true }, close() {} }
  dialog.props.ref(element)
  assert.equal(reopened, 1)
  walk(dialog).find(node => typeof node.type === 'function' && node.props?.projectId === 'p1').props.onDraftChange(true)
  // The browser refused to cancel a second Escape and closed the dialog anyway.
  element.open = false
  dialog.props.onClose()
  assert.equal(reopened, 2)
  dialog = render().find(node => node.type === 'dialog')
  assert.ok(dialog)
  assert.match(textOf(dialog), /Save or cancel the open agent form before closing\./)
})

test('Create links shows the Host warning about a hand-written Codex copy', async () => {
  const t = hooks.t
  const harness = hookHarness()
  const missing = [{ path: '.codex/agents', target: '../.agent/targets/codex/agents', state: 'missing' }]
  globalThis.fetch = async (url, init = {}) => init.method === 'POST'
    ? { ok: true, status: 200, statusText: 'OK', json: async () => ({ links: [{ ...missing[0], state: 'linked' }], warning: 'Codex copy not updated for hand-written files: reviewer.toml.' }) }
    : { ok: true, status: 200, statusText: 'OK', json: async () => ({ links: missing }) }
  try {
    const render = () => harness.render(() => expandTree(face.testHooks().agentLinks({ projectId: 'p1', t, initial: missing })))
    render().find(node => node.type === 'button' && textOf(node) === 'Create links').props.onClick()
    for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve))
    const text = textOf(render())
    assert.match(text, /linked/)
    assert.match(text, /hand-written files: reviewer\.toml/)
  } finally {
    globalThis.fetch = defaultFetch
  }
})

/* ── embedded task chat (spec 2026-11-30-embedded-task-chat) ─────────────── */

/** A scripted `ctx.sessions`: every retain answers a reference whose `ready` the test settles. */
function fakeSessions({ throwFor = [] } = {}) {
  const retained = []
  const released = []
  const pending = []
  return {
    retained,
    released,
    retain(target, options) {
      if (throwFor.includes(target)) throw new Error(`unknown session ${target}`)
      retained.push({ target, source: options?.source, signal: options?.signal })
      let settle
      const ready = new Promise((resolve, reject) => { settle = { resolve, reject } })
      ready.catch(() => {})
      const reference = { sessionId: target, binding: {}, ready, release() { released.push(target) } }
      pending.push({ target, settle, reference })
      return reference
    },
    /** Settle the oldest still-pending retain of `target`. */
    resolve(target) {
      const at = pending.findIndex(entry => entry.target === target)
      assert.notEqual(at, -1, `no pending retain of ${target}`)
      const [entry] = pending.splice(at, 1)
      entry.settle.resolve({})
    },
    reject(target, error = new Error('open failed')) {
      const at = pending.findIndex(entry => entry.target === target)
      assert.notEqual(at, -1, `no pending retain of ${target}`)
      const [entry] = pending.splice(at, 1)
      entry.settle.reject(error)
    },
  }
}
const tick = async (rounds = 5) => {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve))
}

test('chat: both board entries declare a uniquely named session-scoped child slot and fill it', () => {
  const slots = applyWith({ layout: { selectPanel() {} } })
  const main = slots.find(slot => slot.name === 'main')
  const tab = slots.find(slot => slot.name === 'sidebar.right.pane.tab')
  assert.deepEqual(main.children, { 'roadmap.task.conversation': { kind: 'single', scope: 'session' } })
  assert.deepEqual(tab.children, { 'roadmap.task.conversation.sidebar': { kind: 'single', scope: 'session' } })
  for (const name of ['roadmap.task.conversation', 'roadmap.task.conversation.sidebar']) {
    const child = slots.find(slot => slot.name === name)
    assert.ok(child, `${name} has a registered body`)
    assert.equal(child.component, hooks.taskConversation)
  }
})

test('chat: the Client package depends on the session controller; the service stays lazily resolved', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-api-session-controller'))
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'))
  // Cordis has no optional inject: a required `sessions` would hold the whole board.
  assert.equal(face.inject.includes('sessions'), false)
})

test('chat: the target retains the selected session and releases it on switch and close', async () => {
  const sessions = fakeSessions()
  const states = []
  const target = hooks.chatTarget(() => sessions, state => states.push(state))
  target.open('sess-a')
  assert.deepEqual(sessions.retained.map(entry => [entry.target, entry.source]), [['sess-a', 'roadmap-task-chat']])
  assert.equal(target.state.status, 'loading')
  assert.equal(target.state.reference.sessionId, 'sess-a')
  target.open('sess-b')
  assert.deepEqual(sessions.released, ['sess-a'], 'the old reference is released on switch')
  assert.equal(sessions.retained[0].signal?.aborted, true, 'the old waiter is cancelled')
  target.close()
  assert.deepEqual(sessions.released, ['sess-a', 'sess-b'], 'close releases (it never stops the agent)')
  assert.equal(target.state.status, 'idle')
  assert.equal(target.state.reference, null)
  target.close()
  assert.deepEqual(sessions.released, ['sess-a', 'sess-b'], 'release happens once')
})

test('chat: a late ready of an earlier selection is discarded', async () => {
  const sessions = fakeSessions()
  const target = hooks.chatTarget(() => sessions, () => {})
  target.open('sess-a')
  target.open('sess-b')
  target.open('sess-c')
  sessions.resolve('sess-a')
  await tick()
  assert.equal(target.state.sessionId, 'sess-c')
  assert.equal(target.state.status, 'loading', 'A settling does not mark C ready')
  sessions.reject('sess-b')
  await tick()
  assert.equal(target.state.status, 'loading', 'nor does a late B failure')
  assert.equal(target.state.reference.sessionId, 'sess-c')
  sessions.resolve('sess-c')
  await tick()
  assert.equal(target.state.status, 'ready')
  assert.equal(target.state.reference.sessionId, 'sess-c')
})

test('chat: unavailable service, a throwing retain and a failed open are explicit errors', async () => {
  const none = hooks.chatTarget(() => undefined, () => {})
  none.open('sess-a')
  assert.deepEqual([none.state.status, none.state.code, none.state.reference], ['error', 'unavailable', null])
  const throwing = hooks.chatTarget(() => { throw new Error('cannot get property "sessions" without inject') }, () => {})
  throwing.open('sess-a')
  assert.equal(throwing.state.code, 'unavailable')

  const sessions = fakeSessions({ throwFor: ['gone'] })
  const target = hooks.chatTarget(() => sessions, () => {})
  target.open('gone')
  assert.deepEqual([target.state.status, target.state.reference], ['error', null])
  assert.equal(target.state.sessionId, 'gone')
  target.open('sess-a')
  sessions.reject('sess-a')
  await tick()
  assert.deepEqual([target.state.status, target.state.reference], ['error', null])
  assert.deepEqual(sessions.released, [], 'release waits until the provider has unmounted')
  target.releaseFailed()
  assert.deepEqual(sessions.released, ['sess-a'], 'a failed open releases its reference')
  target.releaseFailed()
  assert.deepEqual(sessions.released, ['sess-a'], 'once')
  target.retry()
  assert.equal(sessions.retained.at(-1).target, 'sess-a', 'Retry retains the same selection again')
  assert.equal(target.state.status, 'loading')
})

/** A task with linked chat sessions, as the BoardView carries it. */
const chatTask = (ids, extra = {}) => ({
  id: 'M2.1', title: 'Wire chat', description: '', doneWhen: null, depends: [], status: 'in_progress',
  claim: { sessionId: ids[0] ?? 'x', worktree: '/w', branch: 'task/x', at: 1 }, lastSummary: null, timeline: [],
  chatSessionIds: ids, ...extra,
})
const cardOf = (task) => ({ task, column: 'running', flags: { blocked: false, waiting: [] }, swatch: 'rb-kb-m0', milestoneId: 'M2', milestoneTitle: 'Second' })

test('chat: a card with linked sessions offers Chat, named with its task id; none without', () => {
  const t = hooks.t
  const chats = []
  const opened = []
  const card = hooks.kanbanCard({ card: cardOf(chatTask(['sess-a'])), t, onOpen: id => opened.push(id), onChat: id => chats.push(id) })
  const chat = walk(card).find(node => node.type === 'button' && node.props['data-kanban-chat'] === 'M2.1')
  assert.ok(chat, 'Chat action')
  assert.match(chat.props['aria-label'], /M2\.1/)
  let stopped = 0
  chat.props.onClick({ stopPropagation: () => { stopped += 1 } })
  assert.deepEqual(chats, ['M2.1'])
  assert.deepEqual(opened, [], 'Chat does not also open the drawer')
  assert.equal(stopped, 1)
  for (const ids of [[], undefined]) {
    const plain = hooks.kanbanCard({ card: cardOf(chatTask([], { chatSessionIds: ids })), t, onOpen() {}, onChat() { throw new Error('no chat') } })
    assert.equal(walk(plain).some(node => node.props?.['data-kanban-chat'] !== undefined), false, `no Chat for ${JSON.stringify(ids)}`)
  }
})

/** A Session-scoped renderer seat as the slot renderer injects it. */
function chatHost(sessions, extra = {}) {
  const rendered = []
  function SessionProvider(props) { return props.children }
  return {
    rendered,
    chat: {
      SessionProvider,
      renderSlot: (name, props) => { rendered.push(name); return { type: 'slot', props: { name, ...props, children: [] } } },
      slot: 'roadmap.task.conversation',
      getSessions: () => sessions,
      ...extra,
    },
  }
}

/** Render a TaskChatPane through the hook harness (effects flushed each time). */
function paneHarness(props) {
  const harness = hookHarness()
  let current = props
  const pane = {
    harness,
    /** The tree of the last commit: effects flushed by `render` run after it. */
    committed: null,
    render(next = {}) {
      current = { ...current, ...next }
      pane.committed = harness.render(() => hooks.taskChatPane(current))
      harness.flush()
      pane.committed = harness.render(() => hooks.taskChatPane(current))
      return pane.committed
    },
  }
  return pane
}

/**
 * A React-like committer for class boundaries whose instances PERSIST across
 * commits (one per class and key), as React keeps a mounted boundary: its
 * props update, `componentDidUpdate(previous)` runs after each re-render (a
 * `setState` there re-renders synchronously), and an instance missing from a
 * commit is unmounted. Function components are called; a render error inside
 * a class with `getDerivedStateFromError` is caught there, then
 * `componentDidCatch` runs.
 */
function boundaryHost() {
  const instances = new Map()
  let seen = new Set()
  const renderInstance = (instance) => {
    try {
      return mount(instance.render())
    } catch (error) {
      const type = instance.constructor
      if (typeof type.getDerivedStateFromError !== 'function') throw error
      instance.state = { ...instance.state, ...type.getDerivedStateFromError(error) }
      instance.componentDidCatch?.(error, {})
      return mount(instance.render())
    }
  }
  function mount(node) {
    if (Array.isArray(node)) return node.map(mount)
    if (node === null || typeof node !== 'object' || !('type' in node)) return node
    const { type, props } = node
    if (typeof type === 'function' && type.prototype?.isReactComponent) {
      const key = `${type.name}:${props?.key ?? ''}`
      seen.add(key)
      let instance = instances.get(key)
      const previous = instance?.props
      if (instance === undefined) {
        instance = new type(props)
        instances.set(key, instance)
      } else {
        instance.props = props
      }
      let out = renderInstance(instance)
      if (previous !== undefined) {
        const before = instance.state
        instance.componentDidUpdate?.(previous, before)
        if (instance.state !== before) out = renderInstance(instance)
      }
      return out
    }
    if (typeof type === 'function') return mount(type(props ?? {}))
    return { type, props: { ...props, children: mount(props?.children) } }
  }
  return {
    instances,
    commit(tree) {
      seen = new Set()
      const out = mount(tree)
      for (const key of [...instances.keys()]) if (!seen.has(key)) instances.delete(key)
      return out
    },
  }
}

/**
 * A TaskChatPane committed through `boundaryHost` (boundaries persist), with
 * the hook harness's effects flushed after each commit, as React runs passive
 * effects after the commit. `update()` drives one user-visible update to rest.
 */
function mountedPane(props) {
  const harness = hookHarness()
  const host = boundaryHost()
  const pane = {
    harness,
    host,
    /** The host tree of the last commit. */
    committed: null,
    commit() {
      pane.committed = host.commit(harness.render(() => hooks.taskChatPane(props)))
      return pane.committed
    },
    update() {
      for (let i = 0; i < 4; i += 1) {
        pane.commit()
        harness.flush()
      }
      return pane.commit()
    },
  }
  return pane
}

/**
 * Sessions whose provider throws for an ended reference (and for a released
 * one, as DSH's binding does); every release records whether a provider for
 * that reference was in the last commit.
 */
function crashingChat(pane) {
  const sessions = fakeSessions()
  const ended = new Set()
  const references = []
  const providerAtRelease = []
  const original = sessions.retain
  sessions.retain = (target, options) => {
    const reference = original.call(sessions, target, options)
    const release = reference.release
    reference.released = 0
    reference.release = () => {
      reference.released += 1
      providerAtRelease.push(walk(pane().committed).some(node => node.type === 'x-provider' && node.props.session === reference))
      release()
    }
    references.push(reference)
    return reference
  }
  function Provider({ session, children }) {
    if (session === null || session === undefined || session.released > 0) throw new Error('session binding read after release')
    if (ended.has(session)) throw new Error('session ended: binding gone')
    return { type: 'x-provider', props: { session, children } }
  }
  const { chat } = chatHost(sessions, { SessionProvider: Provider })
  return { sessions, chat, ended, references, providerAtRelease }
}

const held = sessions => sessions.retained.length - sessions.released.length
const providersIn = tree => walk(tree).filter(node => node.type === 'x-provider').map(node => node.props.session)
const buttonIn = (tree, label) => walk(tree).find(node => node.type === 'button' && textOf(node) === label)

test('chat pane: header, default session index 0, explicit SessionProvider target, switch releases', async () => {
  const t = hooks.t
  const sessions = fakeSessions()
  const { chat, rendered } = chatHost(sessions)
  const { render, harness } = paneHarness({ task: chatTask(['sess-new', 'sess-old']), chat, openSession: async () => ({ ok: true }), onClose() {}, t })
  let tree = render()
  assert.deepEqual(sessions.retained.map(entry => entry.target), ['sess-new'], 'index 0 is the default')
  const text = textOf(tree)
  assert.match(text, /M2\.1/)
  assert.match(text, /Wire chat/)
  assert.match(text, /In progress/)
  const nodes = walk(tree)
  const close = nodes.find(node => node.type === 'button' && node.props['aria-label'] === t('chat.close'))
  assert.ok(close, 'an icon close button with an accessible name')
  const select = nodes.find(node => node.type === 'select')
  assert.ok(select, 'two linked sessions: a selector')
  assert.equal(select.props.value, 'sess-new')
  assert.deepEqual(walk(select).filter(node => node.type === 'option').map(node => node.props.value), ['sess-new', 'sess-old'])
  const provider = nodes.find(node => node.type === chat.SessionProvider)
  assert.ok(provider, 'the transcript renders under the explicit provider')
  assert.ok('session' in provider.props, 'session is always passed explicitly')
  assert.equal(provider.props.session.sessionId, 'sess-new')
  assert.ok(rendered.includes('roadmap.task.conversation'))

  select.props.onChange({ target: { value: 'sess-old' } })
  tree = render()
  assert.deepEqual(sessions.retained.map(entry => entry.target), ['sess-new', 'sess-old'])
  assert.deepEqual(sessions.released, ['sess-new'])
  const switched = walk(tree).find(node => node.type === chat.SessionProvider)
  assert.equal(switched.props.session.sessionId, 'sess-old', 'never a merged transcript: one session at a time')
  harness.unmount()
  assert.deepEqual(sessions.released, ['sess-new', 'sess-old'], 'unmount releases')
})

test('chat pane: a single linked session shows no selector', () => {
  const t = hooks.t
  const { chat } = chatHost(fakeSessions())
  const { render } = paneHarness({ task: chatTask(['only']), chat, openSession: async () => ({ ok: true }), onClose() {}, t })
  assert.equal(walk(render()).some(node => node.type === 'select'), false)
})

test('chat pane: unavailable chat offers Retry and Open in DSH and never an un-scoped provider', async () => {
  const t = hooks.t
  const { chat, rendered } = chatHost(undefined)
  const opened = []
  const { render } = paneHarness({ task: chatTask(['sess-a']), chat, openSession: async (id) => { opened.push(id); return { ok: true } }, onClose() {}, t })
  const tree = render()
  const nodes = walk(tree)
  assert.equal(nodes.some(node => node.type === chat.SessionProvider), false)
  assert.deepEqual(rendered, [], 'nothing renders into the surrounding session')
  assert.match(textOf(tree), new RegExp(t('chat.error.unavailable').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  const retry = nodes.find(node => node.type === 'button' && textOf(node) === t('retry'))
  assert.ok(retry, 'Retry')
  const open = nodes.find(node => node.type === 'button' && textOf(node) === t('chat.openInDsh'))
  assert.ok(open, 'Open in DSH')
  await open.props.onClick()
  assert.deepEqual(opened, ['sess-a'])
})

test('chat pane: a failed open shows Retry, which retains the same session again', async () => {
  const t = hooks.t
  const sessions = fakeSessions()
  const { chat } = chatHost(sessions)
  const { render } = paneHarness({ task: chatTask(['sess-a']), chat, openSession: async () => ({ ok: true }), onClose() {}, t })
  render()
  sessions.reject('sess-a')
  await tick()
  let tree = render()
  assert.equal(walk(tree).some(node => node.type === chat.SessionProvider), false)
  walk(tree).find(node => node.type === 'button' && textOf(node) === t('retry')).props.onClick()
  tree = render()
  assert.deepEqual(sessions.retained.map(entry => entry.target), ['sess-a', 'sess-a'])
  assert.ok(walk(tree).some(node => node.type === chat.SessionProvider))
})

test('chat pane: no renderer seat (no SessionProvider) is an error, not the surrounding session', () => {
  const t = hooks.t
  const sessions = fakeSessions()
  const { chat } = chatHost(sessions, { SessionProvider: undefined, renderSlot: undefined })
  const { render } = paneHarness({ task: chatTask(['sess-a']), chat, openSession: async () => ({ ok: true }), onClose() {}, t })
  const tree = render()
  assert.deepEqual(sessions.retained, [], 'nothing is retained without a seat to render it')
  assert.match(textOf(tree), new RegExp(t('chat.error.unavailable').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
})

test('chat pane: compact form offers Back; full form offers Close', () => {
  const t = hooks.t
  const { chat } = chatHost(fakeSessions())
  const closes = []
  const compact = paneHarness({ task: chatTask(['a']), chat, compact: true, openSession: async () => ({ ok: true }), onClose: () => closes.push('back'), t }).render()
  const back = walk(compact).find(node => node.type === 'button' && textOf(node).includes(t('chat.back')))
  assert.ok(back)
  back.props.onClick()
  assert.deepEqual(closes, ['back'])
})

test('chat: the conversation body renders the embedded factory with a fixed chat view', () => {
  const calls = []
  const element = hooks.taskConversation({
    sessionId: 'sess-a',
    useSession: select => select({ blank: false, awaitingFirstTurn: false, running: false, promptAttempted: true, openState: 'open' }),
    useConversation: select => select({ activeTargets: new Set() }),
    useSessions: select => select({ byId: { 'sess-a': { blank: false } } }),
    renderFactorySlot: (name, props, options) => { calls.push({ name, props, options }); return 'factory' },
  })
  assert.equal(element, 'factory')
  assert.equal(calls[0].name, 'conversation.content')
  assert.deepEqual(calls[0].props, { variant: 'embedded', phase: 'active', hero: false })
  const views = calls[0].options.slots.views
  const asked = []
  views({ renderSlot: (name, props) => { asked.push([name, props]); return null } })
  assert.deepEqual(asked, [['conversation.session', { view: 'chat' }]])
  // A blank, opened session shows the native hero.
  hooks.taskConversation({
    sessionId: 'b',
    useSession: select => select({ blank: true, awaitingFirstTurn: true, running: false, promptAttempted: false, openState: 'open' }),
    useConversation: select => select({ activeTargets: new Set() }),
    useSessions: select => select({ byId: {} }),
    renderFactorySlot: (name, props) => { calls.push({ name, props }); return null },
  })
  assert.deepEqual(calls[1].props, { variant: 'embedded', phase: 'hero', hero: true })
})

/** Render one KanbanBoard through the hook harness (children stay elements). */
function chatBoardHarness(props) {
  const harness = hookHarness()
  const render = () => {
    harness.render(() => hooks.kanbanBoard(props))
    harness.flush()
    return harness.render(() => hooks.kanbanBoard(props))
  }
  return { render, harness }
}
const CHAT_VIEW = {
  ...CLAIMANT_VIEW,
  milestones: [{
    id: 'M2', title: 'Second', progress: { done: 0, total: 2 },
    tasks: [chatTask(['sess-new', 'sess-old']), { ...chatTask([]), id: 'M2.2', title: 'No chat', claim: null, status: 'todo' }],
  }],
}

test('chat on the board: Chat opens a side pane, keeps selection, and Close (narrow layout) restores scroll and leaves focus with the drawer', () => withMedia(true, () => {
  const t = hooks.t
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, CHAT_VIEW)
  const { chat } = chatHost(fakeSessions())
  const { render, harness } = chatBoardHarness({ store, projects: [], onSelectProject() {}, t, chat, openSession: async () => ({ ok: true }) })
  try {
  let tree = render()
  const columns = walk(tree).filter(node => node.type?.name === 'KanbanColumn')
  assert.ok(columns.every(column => typeof column.props.onChat === 'function'), 'cards get the Chat action')
  // Select a task (drawer), then scroll and open chat from M2.1's Chat button.
  columns[0].props.onOpen('M2.2')
  tree = render()
  const root = tree
  const focused = []
  const chatButton = { focus: () => focused.push('chat-button'), isConnected: true, getAttribute: () => 'M2.1' }
  const scroller = { scrollLeft: 120, scrollTop: 0 }
  root.props.ref.current = {
    scrollTop: 40, scrollLeft: 0, parentElement: null,
    querySelector: () => null,
    querySelectorAll: selector => (selector === '[data-kanban-chat]' ? [chatButton] : []),
    focus: () => focused.push('root'),
  }
  walk(tree).find(node => node.props?.className === 'rb-kb-board').props.ref.current = scroller
  globalThis.document.activeElement = chatButton
  columns[0].props.onChat('M2.1')
  tree = render()
  assert.match(tree.props.className, /rb-kb-chatopen/)
  const pane = walk(tree).find(node => node.type === hooks.taskChatPane)
  assert.ok(pane, 'the chat pane renders next to the board')
  assert.equal(pane.props.task.id, 'M2.1')
  assert.equal(pane.props.compact, false)
  assert.equal(walk(tree).some(node => node.type?.name === 'KanbanDrawer'), false, 'the pane takes the drawer’s place while open')
  // The board moved meanwhile; closing restores it.
  root.props.ref.current.scrollTop = 0
  scroller.scrollLeft = 0
  globalThis.document.activeElement = null
  pane.props.onClose()
  tree = render()
  assert.equal(walk(tree).some(node => node.type === hooks.taskChatPane), false)
  assert.doesNotMatch(tree.props.className, /rb-kb-chatopen/)
  const drawer = walk(tree).find(node => node.type?.name === 'KanbanDrawer')
  assert.equal(drawer?.props.card.task.id, 'M2.2', 'task selection is restored')
  assert.deepEqual(focused, [], 'the reopened drawer keeps focus; it is not pulled to the Chat button')
  assert.equal(root.props.ref.current.scrollTop, 40)
  assert.equal(scroller.scrollLeft, 120)
  } finally {
    harness.unmount()
    delete globalThis.document.activeElement
    hooks.clear()
  }
}))

test('chat on the compact board: the pane replaces the board in its own region', () => {
  const t = hooks.t
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, CHAT_VIEW)
  const { chat } = chatHost(fakeSessions())
  const { render, harness } = chatBoardHarness({ store, projects: [], compact: true, onOpenFull() {}, t, chat, openSession: async () => ({ ok: true }) })
  try {
    let tree = render()
    walk(tree).find(node => node.type?.name === 'KanbanColumn').props.onChat('M2.1')
    tree = render()
    assert.match(tree.props.className, /rb-kb-chatopen/)
    const pane = walk(tree).find(node => node.type === hooks.taskChatPane)
    assert.equal(pane.props.compact, true)
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

/* ── embedded task chat: review fixes ──────────────────────────────────────── */

/** Capture console.warn while `fn` runs. */
async function withWarnings(fn) {
  const warnings = []
  const original = console.warn
  console.warn = (...args) => warnings.push(args)
  try {
    await fn(warnings)
  } finally {
    console.warn = original
  }
  return warnings
}

test('chat pane: a rejected open unmounts the provider before it releases the reference', async () => {
  const t = hooks.t
  const sessions = fakeSessions()
  const { chat } = chatHost(sessions)
  const pane = paneHarness({ task: chatTask(['sess-a']), chat, openSession: async () => ({ ok: true }), onClose() {}, t })
  const mountedAtRelease = []
  const original = sessions.retain
  sessions.retain = (target, options) => {
    const reference = original.call(sessions, target, options)
    const release = reference.release
    reference.release = () => {
      mountedAtRelease.push(walk(pane.committed).some(node => node.type === chat.SessionProvider))
      release()
    }
    return reference
  }
  assert.ok(walk(pane.render()).some(node => node.type === chat.SessionProvider), 'loading: the provider is mounted')
  await withWarnings(async () => {
    sessions.reject('sess-a')
    await tick()
    pane.render()
  })
  assert.deepEqual(sessions.released, ['sess-a'], 'the failed reference is released')
  assert.deepEqual(mountedAtRelease, [false], 'never released while the provider still renders it')
  assert.equal(walk(pane.committed).some(node => node.type === chat.SessionProvider), false)
})

const CRASHED = t => new RegExp(t('chat.error.crashed').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))

test('chat pane: a throw inside the provider subtree shows the pane error UI, not a crash', async () => {
  const t = hooks.t
  let pane
  const { sessions, chat, ended, references, providerAtRelease } = crashingChat(() => pane)
  const opened = []
  pane = mountedPane({ task: chatTask(['sess-a']), chat, openSession: async (id) => { opened.push(id); return { ok: true } }, onClose() {}, t })
  let tree
  const warnings = await withWarnings(() => {
    pane.update()
    ended.add(references[0])
    tree = pane.update()
  })
  const text = textOf(tree)
  assert.match(text, /M2\.1/, 'the pane header (and so the board around it) still renders')
  assert.match(text, CRASHED(t))
  assert.doesNotMatch(text, /binding gone/, 'raw internal text is not shown')
  assert.ok(warnings.some(args => args.some(arg => arg instanceof Error && /binding gone/.test(arg.message))), 'the raw error is logged')
  assert.equal(walk(tree).some(node => node.props?.title !== undefined && /binding gone/.test(String(node.props.title))), false)
  assert.ok(buttonIn(tree, t('retry')), 'Retry')
  await buttonIn(tree, t('chat.openInDsh')).props.onClick()
  assert.deepEqual(opened, ['sess-a'])
  assert.deepEqual(providerAtRelease, [false], 'the crashed reference is released once, after its provider is gone')
  assert.equal(held(sessions), 0, 'a crash holds no reference')
})

test('chat pane: Retry after a crash renders the conversation under one new reference', async () => {
  const t = hooks.t
  let pane
  const { sessions, chat, ended, references, providerAtRelease } = crashingChat(() => pane)
  pane = mountedPane({ task: chatTask(['sess-a']), chat, openSession: async () => ({ ok: true }), onClose() {}, t })
  await withWarnings(() => {
    assert.deepEqual(providersIn(pane.update()), [references[0]])
    for (let press = 1; press <= 3; press += 1) {
      ended.add(references.at(-1))
      let tree = pane.update()
      assert.match(textOf(tree), CRASHED(t), `crash ${press}: the pane error state`)
      buttonIn(tree, t('retry')).props.onClick()
      tree = pane.update()
      assert.equal(references.length, press + 1, `Retry ${press}: exactly one new retain`)
      assert.deepEqual(providersIn(tree), [references[press]], `Retry ${press}: the conversation renders under the new reference, no stuck fallback`)
      assert.doesNotMatch(textOf(tree), CRASHED(t))
      assert.deepEqual(references.map(reference => reference.released), [...Array(press).fill(1), 0], `Retry ${press}: every old reference released exactly once`)
      assert.equal(held(sessions), 1, `Retry ${press}: held references do not accumulate`)
    }
  })
  assert.ok(providerAtRelease.every(mounted => mounted === false), 'never released while its provider renders')
  pane.harness.unmount()
  assert.equal(held(sessions), 0)
})

test('chat pane: a stale crash from a previous selection does not affect the current one', async () => {
  const t = hooks.t
  let pane
  const { sessions, chat, references } = crashingChat(() => pane)
  pane = mountedPane({ task: chatTask(['sess-a', 'sess-b']), chat, openSession: async () => ({ ok: true }), onClose() {}, t })
  let tree = pane.update()
  const boundaryOfA = [...pane.host.instances.values()].find(instance => instance instanceof hooks.chatBoundary)
  assert.ok(boundaryOfA, 'a mounted boundary around A')
  walk(tree).find(node => node.type === 'select').props.onChange({ target: { value: 'sess-b' } })
  tree = pane.update()
  assert.deepEqual(providersIn(tree), [references[1]])
  await withWarnings(() => {
    boundaryOfA.componentDidCatch(new Error('late crash of A'), {})
    tree = pane.update()
  })
  assert.deepEqual(providersIn(tree), [references[1]], 'B still renders')
  assert.doesNotMatch(textOf(tree), CRASHED(t))
  assert.deepEqual(references.map(reference => reference.released), [1, 0], 'B stays retained')
  assert.equal(held(sessions), 1)
})

test('chat target: crashed(reference) moves the current open to the crashed error state; a stale one is ignored', async () => {
  const sessions = fakeSessions()
  const target = hooks.chatTarget(() => sessions, () => {})
  target.open('sess-a')
  const a = target.state.reference
  target.open('sess-b')
  const b = target.state.reference
  target.crashed(a)
  assert.equal(target.state.status, 'loading', 'a crash of a reference no longer current is ignored')
  assert.equal(target.state.reference, b)
  await withWarnings(() => target.crashed(b))
  assert.deepEqual({ ...target.state }, { sessionId: 'sess-b', status: 'error', reference: null, code: 'crashed' })
  assert.deepEqual(sessions.released, ['sess-a'], 'not released before the provider has unmounted')
  sessions.resolve('sess-b')
  await tick()
  assert.equal(target.state.status, 'error', 'a late ready does not revive the crashed open')
  target.releaseFailed()
  assert.deepEqual(sessions.released, ['sess-a', 'sess-b'])
})

test('chat target: the loading state carries no message field', () => {
  const target = hooks.chatTarget(() => fakeSessions(), () => {})
  target.open('sess-a')
  assert.equal('message' in target.state, false)
})

test('chat pane: a failed open shows localized text only and logs the raw error', async () => {
  const t = hooks.t
  const sessions = fakeSessions()
  const { chat } = chatHost(sessions)
  const pane = paneHarness({ task: chatTask(['sess-a']), chat, openSession: async () => ({ ok: true }), onClose() {}, t })
  pane.render()
  const raw = new Error('internal: binding 0xdead not found')
  const warnings = await withWarnings(async () => {
    sessions.reject('sess-a', raw)
    await tick()
  })
  const tree = pane.render()
  assert.equal(walk(tree).some(node => /0xdead/.test(String(node.props?.title ?? ''))), false, 'no raw text in a title')
  assert.doesNotMatch(textOf(tree), /0xdead/)
  assert.ok(warnings.some(args => args.includes(raw)), 'the raw error goes to console.warn')
})

test('chat pane: a rapid A→B switch discards the late A result; only B renders and stays retained', async () => {
  const t = hooks.t
  const sessions = fakeSessions()
  const { chat } = chatHost(sessions)
  const pane = paneHarness({ task: chatTask(['sess-a', 'sess-b']), chat, openSession: async () => ({ ok: true }), onClose() {}, t })
  let tree = pane.render()
  walk(tree).find(node => node.type === 'select').props.onChange({ target: { value: 'sess-b' } })
  tree = pane.render()
  sessions.resolve('sess-a')
  await tick()
  tree = pane.render()
  let providers = walk(tree).filter(node => node.type === chat.SessionProvider)
  assert.deepEqual(providers.map(node => node.props.session.sessionId), ['sess-b'], 'a late A ready does not bring A back')
  sessions.resolve('sess-b')
  await tick()
  tree = pane.render()
  providers = walk(tree).filter(node => node.type === chat.SessionProvider)
  assert.deepEqual(providers.map(node => node.props.session.sessionId), ['sess-b'])
  assert.deepEqual(sessions.retained.map(entry => entry.target), ['sess-a', 'sess-b'])
  assert.deepEqual(sessions.released, ['sess-a'], 'only B stays retained')
  pane.harness.unmount()
  assert.deepEqual(sessions.released, ['sess-a', 'sess-b'])
})

/** A fake keydown target: `inside` lists the selectors `closest` matches. */
const keyTarget = (tagName, inside) => ({ tagName, closest: selector => (inside.includes(selector) ? {} : null) })
const escape = target => ({ key: 'Escape', target, preventDefault() {} })

test('chat keys: Escape on the pane header controls closes the pane; Escape in the conversation is left alone', () => {
  const t = hooks.t
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, CHAT_VIEW)
  const { chat } = chatHost(fakeSessions())
  const { render, harness } = chatBoardHarness({ store, projects: [], compact: true, onOpenFull() {}, t, chat, openSession: async () => ({ ok: true }) })
  const isOpen = tree => walk(tree).some(node => node.type === hooks.taskChatPane)
  const openChat = () => {
    walk(render()).find(node => node.type?.name === 'KanbanColumn').props.onChat('M2.1')
    return render()
  }
  try {
    let tree = openChat()
    tree.props.onKeyDown(escape(keyTarget('TEXTAREA', ['.rb-kb-chat', '.rb-kb-chatbody'])))
    tree = render()
    assert.ok(isOpen(tree), 'Escape inside the native composer stays with the conversation')
    tree.props.onKeyDown(escape(keyTarget('DIV', ['.rb-kb-chat', '.rb-kb-chatbody'])))
    assert.ok(isOpen(render()), 'nor anywhere else in the conversation body')
    for (const [tag, label] of [['BUTTON', 'Close/Back'], ['SELECT', 'session selector']]) {
      tree = openChat()
      tree.props.onKeyDown(escape(keyTarget(tag, ['.rb-kb-chat'])))
      assert.equal(isOpen(render()), false, `Escape on ${label} closes the pane`)
    }
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('chat on the board: the pane closes when its task leaves the roadmap and does not come back', () => {
  const t = hooks.t
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, CHAT_VIEW)
  const { chat } = chatHost(fakeSessions())
  const { render, harness } = chatBoardHarness({ store, projects: [], onSelectProject() {}, t, chat, openSession: async () => ({ ok: true }) })
  try {
    walk(render()).find(node => node.type?.name === 'KanbanColumn').props.onChat('M2.1')
    assert.ok(walk(render()).some(node => node.type === hooks.taskChatPane))
    const without = { ...CHAT_VIEW, milestones: [{ ...CHAT_VIEW.milestones[0], tasks: CHAT_VIEW.milestones[0].tasks.filter(task => task.id !== 'M2.1') }] }
    hooks.seedView(store, without)
    render()
    let tree = render()
    assert.equal(walk(tree).some(node => node.type === hooks.taskChatPane), false, 'chatGone closes the pane')
    assert.doesNotMatch(tree.props.className, /rb-kb-chatopen/)
    hooks.seedView(store, CHAT_VIEW)
    tree = render()
    assert.equal(walk(tree).some(node => node.type === hooks.taskChatPane), false, 'a returning task does not reopen it')
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

/** A board with chat open on M2.1 and fake DOM for scroll and focus. */
function chatBoardWithDom(t, { drawer = null, compact = false } = {}) {
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, CHAT_VIEW)
  const { chat } = chatHost(fakeSessions())
  const layout = compact ? { compact: true, onOpenFull() {} } : { onSelectProject() {} }
  const { render, harness } = chatBoardHarness({ store, projects: [], ...layout, t, chat, openSession: async () => ({ ok: true }) })
  let tree = render()
  if (drawer !== null) {
    walk(tree).find(node => node.type?.name === 'KanbanColumn').props.onOpen(drawer)
    tree = render()
  }
  const focused = []
  const chatButton = { focus: () => focused.push('M2.1-chat'), isConnected: true, getAttribute: () => 'M2.1' }
  const scroller = { scrollLeft: 120, scrollTop: 0 }
  tree.props.ref.current = {
    scrollTop: 40, scrollLeft: 0, parentElement: null,
    querySelector: () => null,
    querySelectorAll: selector => (selector === '[data-kanban-chat]' ? [chatButton] : []),
    focus: () => focused.push('root'),
  }
  walk(tree).find(node => node.props?.className === 'rb-kb-board').props.ref.current = scroller
  globalThis.document.activeElement = chatButton
  walk(tree).find(node => node.type?.name === 'KanbanColumn').props.onChat('M2.1')
  return { render, harness, focused, scroller, root: tree.props.ref.current }
}

/** Run `fn` with `matchMedia` answering `matches` for every query (the narrow-layout check). */
function withMedia(matches, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'matchMedia')
  const original = globalThis.matchMedia
  globalThis.matchMedia = query => ({ matches, media: query })
  try {
    return fn()
  } finally {
    if (had) globalThis.matchMedia = original
    else delete globalThis.matchMedia
  }
}

test('chat on the board: clicking another card closes the chat and opens that card’s drawer (narrow layout)', () => withMedia(true, () => {
  const t = hooks.t
  const { render, harness, focused, scroller, root } = chatBoardWithDom(t)
  try {
    let tree = render()
    assert.ok(walk(tree).some(node => node.type === hooks.taskChatPane))
    root.scrollTop = 0
    scroller.scrollLeft = 0
    globalThis.document.activeElement = { isConnected: true, focus: () => focused.push('card') }
    walk(tree).find(node => node.type?.name === 'KanbanColumn').props.onOpen('M2.2')
    tree = render()
    assert.equal(walk(tree).some(node => node.type === hooks.taskChatPane), false, 'the chat closes')
    const drawer = walk(tree).find(node => node.type?.name === 'KanbanDrawer')
    assert.equal(drawer?.props.card.task.id, 'M2.2', 'the clicked card’s drawer opens')
    assert.equal(root.scrollTop, 40, 'board scroll is restored as on a normal close')
    assert.equal(scroller.scrollLeft, 120)
    assert.deepEqual(focused, [], 'focus is not pulled back to the Chat button away from the drawer')
  } finally {
    harness.unmount()
    delete globalThis.document.activeElement
    hooks.clear()
  }
}))

test('chat on the board: opening a second chat keeps the first open’s scroll and focus snapshot (narrow layout)', () => withMedia(true, () => {
  const t = hooks.t
  const { render, harness, focused, scroller, root } = chatBoardWithDom(t)
  try {
    let tree = render()
    // The pane narrowed the board; the user scrolls and opens another chat from there.
    root.scrollTop = 0
    scroller.scrollLeft = 0
    globalThis.document.activeElement = { isConnected: true, focus: () => focused.push('second-opener') }
    walk(tree).find(node => node.type?.name === 'KanbanColumn').props.onChat('M2.2')
    tree = render()
    assert.equal(walk(tree).find(node => node.type === hooks.taskChatPane)?.props.task.id, 'M2.2')
    walk(tree).find(node => node.type === hooks.taskChatPane).props.onClose()
    render()
    assert.equal(root.scrollTop, 40, 'the original scroll comes back')
    assert.equal(scroller.scrollLeft, 120)
    assert.deepEqual(focused, ['M2.1-chat'], 'focus returns to where the first chat was opened')
  } finally {
    harness.unmount()
    delete globalThis.document.activeElement
    hooks.clear()
  }
}))

test('chat on the board: closing chat with a drawer selected leaves focus with the drawer, not the Chat button', () => {
  const t = hooks.t
  const { render, harness, focused } = chatBoardWithDom(t, { drawer: 'M2.2' })
  try {
    let tree = render()
    globalThis.document.activeElement = null
    walk(tree).find(node => node.type === hooks.taskChatPane).props.onClose()
    tree = render()
    assert.equal(walk(tree).find(node => node.type?.name === 'KanbanDrawer')?.props.card.task.id, 'M2.2', 'the drawer is back')
    assert.deepEqual(focused, [], 'the drawer’s own focus is not overridden')
  } finally {
    harness.unmount()
    delete globalThis.document.activeElement
    hooks.clear()
  }
})

test('chat on the board: closing chat without a drawer still returns focus to the Chat button', () => {
  const t = hooks.t
  const { render, harness, focused } = chatBoardWithDom(t)
  try {
    const tree = render()
    globalThis.document.activeElement = null
    walk(tree).find(node => node.type === hooks.taskChatPane).props.onClose()
    render()
    assert.deepEqual(focused, ['M2.1-chat'])
  } finally {
    harness.unmount()
    delete globalThis.document.activeElement
    hooks.clear()
  }
})

test('chat on the wide full board: closing chat keeps the scroll the user made beside the pane', () => {
  const t = hooks.t
  const { render, harness, scroller, root } = chatBoardWithDom(t)
  try {
    const tree = render()
    root.scrollTop = 10
    scroller.scrollLeft = 5
    walk(tree).find(node => node.type === hooks.taskChatPane).props.onClose()
    render()
    assert.equal(root.scrollTop, 10, 'the visible board was not hidden, so its scroll is the user’s')
    assert.equal(scroller.scrollLeft, 5)
  } finally {
    harness.unmount()
    delete globalThis.document.activeElement
    hooks.clear()
  }
})

test('chat on a narrow full board: the pane hid the board, so closing chat restores its scroll', () => withMedia(true, () => {
  const t = hooks.t
  const { render, harness, scroller, root } = chatBoardWithDom(t)
  try {
    const tree = render()
    root.scrollTop = 0
    scroller.scrollLeft = 0
    walk(tree).find(node => node.type === hooks.taskChatPane).props.onClose()
    render()
    assert.equal(root.scrollTop, 40)
    assert.equal(scroller.scrollLeft, 120)
  } finally {
    harness.unmount()
    delete globalThis.document.activeElement
    hooks.clear()
  }
}))

test('chat on the compact board: the pane hid the board, so Back restores its scroll', () => {
  const t = hooks.t
  const { render, harness, scroller, root } = chatBoardWithDom(t, { compact: true })
  try {
    const tree = render()
    root.scrollTop = 0
    scroller.scrollLeft = 0
    walk(tree).find(node => node.type === hooks.taskChatPane).props.onClose()
    render()
    assert.equal(root.scrollTop, 40)
    assert.equal(scroller.scrollLeft, 120)
  } finally {
    harness.unmount()
    delete globalThis.document.activeElement
    hooks.clear()
  }
})

test('chat pane: an Open in DSH error clears when the selected session changes', async () => {
  const t = hooks.t
  const { chat } = chatHost(undefined)
  const pane = paneHarness({ task: chatTask(['sess-a', 'sess-b']), chat, openSession: async () => ({ ok: false, code: 'gone' }), onClose() {}, t })
  const failed = t('chat.openFailed', { code: 'gone' })
  await walk(pane.render()).find(node => node.type === 'button' && textOf(node) === t('chat.openInDsh')).props.onClick()
  let tree = pane.render()
  assert.ok(textOf(tree).includes(failed), 'the error shows for sess-a')
  walk(tree).find(node => node.type === 'select').props.onChange({ target: { value: 'sess-b' } })
  tree = pane.render()
  assert.equal(textOf(tree).includes(failed), false, 'sess-b does not inherit sess-a’s Open in DSH error')
})

test('chat pane: switching away and back does not bring an old Open in DSH error back', async () => {
  const t = hooks.t
  const { chat } = chatHost(undefined)
  const pane = paneHarness({ task: chatTask(['sess-a', 'sess-b']), chat, openSession: async () => ({ ok: false, code: 'gone' }), onClose() {}, t })
  const failed = t('chat.openFailed', { code: 'gone' })
  await walk(pane.render()).find(node => node.type === 'button' && textOf(node) === t('chat.openInDsh')).props.onClick()
  assert.ok(textOf(pane.render()).includes(failed))
  walk(pane.render()).find(node => node.type === 'select').props.onChange({ target: { value: 'sess-b' } })
  pane.render()
  walk(pane.render()).find(node => node.type === 'select').props.onChange({ target: { value: 'sess-a' } })
  assert.equal(textOf(pane.render()).includes(failed), false)
})

test('chat pane: an Open in DSH error clears on Retry', async () => {
  const t = hooks.t
  const { chat } = chatHost(undefined)
  const pane = paneHarness({ task: chatTask(['sess-a']), chat, openSession: async () => ({ ok: false, code: 'gone' }), onClose() {}, t })
  const failed = t('chat.openFailed', { code: 'gone' })
  await walk(pane.render()).find(node => node.type === 'button' && textOf(node) === t('chat.openInDsh')).props.onClick()
  let tree = pane.render()
  assert.ok(textOf(tree).includes(failed))
  walk(tree).find(node => node.type === 'button' && textOf(node) === t('retry')).props.onClick()
  tree = pane.render()
  assert.equal(textOf(tree).includes(failed), false, 'a new attempt starts without the old error')
})

test('chat pane: a late Open in DSH failure for an earlier session does not show on the current one', async () => {
  const t = hooks.t
  const { chat } = chatHost(undefined)
  let finish
  const pane = paneHarness({ task: chatTask(['sess-a', 'sess-b']), chat, openSession: () => new Promise(resolve => { finish = resolve }), onClose() {}, t })
  const click = walk(pane.render()).find(node => node.type === 'button' && textOf(node) === t('chat.openInDsh')).props.onClick()
  walk(pane.render()).find(node => node.type === 'select').props.onChange({ target: { value: 'sess-b' } })
  pane.render()
  finish({ ok: false, code: 'gone' })
  await click
  assert.equal(textOf(pane.render()).includes(t('chat.openFailed', { code: 'gone' })), false)
})

test('chat: the Chat action has its own outline glyph', () => {
  const t = hooks.t
  const card = cardOf(chatTask(['sess-a'], { status: 'blocked' }))
  card.flags = { ...card.flags, blocked: true }
  const tree = hooks.kanbanCard({ card, t, onOpen() {}, onChat() {} })
  const chat = walk(tree).find(node => node.type === 'button' && node.props['data-kanban-chat'] === 'M2.1')
  const chatGlyph = walk(chat).find(node => typeof node.type === 'function' && node.type.name === 'Glyph')
  assert.ok(chatGlyph, 'the Chat action shows a glyph')
  assert.equal(chatGlyph.props.name, 'chat')
  assert.ok(hooks.glyphs[chatGlyph.props.name]?.length > 0, 'a glyph from the same outline family')
})

test('chat pane: a throwing Open in DSH shows a localized code, never the raw error text', async () => {
  const t = hooks.t
  const { chat } = chatHost(undefined)
  const pane = paneHarness({ task: chatTask(['sess-a']), chat, openSession: async () => { throw new Error('internal: socket 0xbeef closed') }, onClose() {}, t })
  const open = walk(pane.render()).find(node => node.type === 'button' && textOf(node) === t('chat.openInDsh'))
  const warnings = await withWarnings(() => open.props.onClick())
  const text = textOf(pane.render())
  assert.doesNotMatch(text, /0xbeef/)
  assert.match(text, new RegExp(t('chat.openFailed', { code: 'open-failed' }).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.ok(warnings.some(args => args.some(arg => arg instanceof Error && /0xbeef/.test(arg.message))))
})

/* ── chat-first human input (spec 2026-11-30-embedded-task-chat, increment 2) ── */

const inputTask = (ids, extra = {}) => chatTask(ids, { status: 'blocked', blockerReason: 'Postgres or SQLite?', needsHumanInput: true, ...extra })
const blockedCardOf = (task) => ({ ...cardOf(task), flags: { blocked: true, waiting: [] } })
const inputBadges = (tree) => walk(tree).filter(node => node.props?.['data-kanban-input'] !== undefined)

test('human input: copy exists in English copy', () => {
  assert.equal(hooks.copy['input.badge'], 'Needs your input')
  for (const key of ['input.badge', 'input.open', 'input.noChat', 'input.noChatHere', 'kanban.cardLabelInput']) {
    assert.equal(typeof hooks.copy[key], 'string', key)
  }
})

test('human input: a marked card shows a text badge that opens that task’s chat', () => {
  const t = hooks.t
  const chats = []
  const opened = []
  const tree = hooks.kanbanCard({ card: blockedCardOf(inputTask(['sess-new', 'sess-old'])), t, onOpen: id => opened.push(id), onChat: id => chats.push(id) })
  const [badge] = inputBadges(tree)
  assert.ok(badge, 'the badge renders')
  assert.equal(badge.type, 'button')
  assert.equal(badge.props['data-kanban-input'], 'M2.1')
  assert.match(textOf(badge), /Needs your input/, 'text, not colour only')
  assert.match(badge.props['aria-label'], /M2\.1/)
  assert.match(badge.props.className, /\brb-btn\b/, 'shares the visible focus ring of board buttons')
  let stopped = 0
  badge.props.onClick({ stopPropagation: () => { stopped += 1 } })
  assert.deepEqual(chats, ['M2.1'], 'opens the chat (default session) of this task')
  assert.deepEqual(opened, [], 'does not also open the drawer')
  assert.equal(stopped, 1)
})

test('human input: a plain technical blocker has no badge; neither does a stale marker on a non-blocked task', () => {
  const t = hooks.t
  for (const task of [
    chatTask(['s'], { status: 'blocked', blockerReason: 'Needs your input: CI is down' }),
    chatTask(['s'], { status: 'blocked', needsHumanInput: false }),
    chatTask(['s'], { status: 'in_progress', needsHumanInput: true }),
  ]) {
    const tree = hooks.kanbanCard({ card: blockedCardOf(task), t, onOpen() {}, onChat() {} })
    assert.equal(inputBadges(tree).length, 0, JSON.stringify(task))
    assert.doesNotMatch(textOf(tree), /Needs your input$|Needs your input[^:]/)
  }
})

test('human input: without a linked chat the badge still shows, explains there is no chat, and never opens one', () => {
  const t = hooks.t
  const chats = []
  const opened = []
  const tree = hooks.kanbanCard({ card: blockedCardOf(inputTask([], { chatSessionIds: [] })), t, onOpen: id => opened.push(id), onChat: id => chats.push(id) })
  const [badge] = inputBadges(tree)
  assert.ok(badge, 'badge renders without a chat')
  assert.notEqual(badge.type, 'button', 'not an action that could create a chat')
  assert.match(textOf(badge), /Needs your input/)
  assert.match(textOf(badge), new RegExp(t('input.noChat')))
  // The card itself still opens the drawer (the existing path).
  tree.props.onClick()
  assert.deepEqual(opened, ['M2.1'])
  assert.deepEqual(chats, [])
})

/** A board model with one human-input task (chat), one without a chat, and a plain blocker. */
function inputModel() {
  const view = {
    ...CHAT_VIEW,
    milestones: [{
      id: 'M2', title: 'Second', progress: { done: 0, total: 3 },
      tasks: [
        inputTask(['sess-new', 'sess-old']),
        inputTask([], { id: 'M2.2', title: 'No chat', chatSessionIds: [] }),
        chatTask(['sess-c'], { id: 'M2.3', title: 'CI', status: 'blocked', blockerReason: 'runner down' }),
      ],
    }],
  }
  return hooks.kanbanModel(view, {})
}

test('human input: the attention strip names marked tasks with a badge that opens their chat', () => {
  const t = hooks.t
  const chats = []
  const opened = []
  const tree = hooks.kanbanAttention({ model: inputModel(), onOpen: id => opened.push(id), onChat: id => chats.push(id), t })
  const badges = inputBadges(tree)
  assert.deepEqual(badges.map(node => node.props['data-kanban-input']), ['M2.1', 'M2.2'], 'only marked tasks')
  const [withChat, withoutChat] = badges
  assert.equal(withChat.type, 'button')
  assert.match(textOf(withChat), /Needs your input/)
  assert.match(withChat.props['aria-label'], /M2\.1/)
  withChat.props.onClick()
  assert.deepEqual(chats, ['M2.1'])
  assert.notEqual(withoutChat.type, 'button')
  assert.match(textOf(withoutChat), new RegExp(t('input.noChat')))
  // Every attention task, the plain blocker and the chat-less one included, keeps its drawer button.
  for (const id of ['M2.1', 'M2.2', 'M2.3']) {
    const button = buttonsOf(tree).find(node => node.props['data-kanban-input'] === undefined && textOf(node) === id)
    assert.ok(button, `drawer button for ${id}`)
  }
  buttonsOf(tree).find(node => textOf(node) === 'M2.2').props.onClick()
  assert.deepEqual(opened, ['M2.2'])
})

test('human input: the drawer’s attention row shows the badge; a plain blocker row stays reason-only', () => {
  const t = hooks.t
  const chats = []
  const marked = inputTask(['sess-new'])
  const tree = hooks.attentionContent({ t, index: new Map([[marked.id, marked]]), onChat: id => chats.push(id) })
  assert.match(textOf(tree), /Postgres or SQLite\?/)
  const [badge] = inputBadges(tree)
  assert.equal(badge?.type, 'button')
  assert.match(textOf(badge), /Needs your input/)
  badge.props.onClick()
  assert.deepEqual(chats, ['M2.1'])
  const plain = chatTask(['s'], { status: 'blocked', blockerReason: 'runner down' })
  const plainTree = hooks.attentionContent({ t, index: new Map([[plain.id, plain]]), onChat() {} })
  assert.equal(inputBadges(plainTree).length, 0)
  assert.equal(buttonsOf(plainTree).length, 0)
})

test('human input: the card’s accessible label names the input state only when the task needs input', () => {
  const phrase = 'needs your input'
  const marked = hooks.kanbanCard({ card: blockedCardOf(inputTask(['s'])), t: hooks.t, onOpen() {}, onChat() {} })
  assert.match(marked.props['aria-label'], new RegExp(`^M2\\.1: .*${phrase}`))
  for (const task of [
    chatTask(['s'], { status: 'blocked', blockerReason: 'runner down' }),
    chatTask(['s'], { status: 'in_progress', needsHumanInput: true }),
  ]) {
    const plain = hooks.kanbanCard({ card: blockedCardOf(task), t: hooks.t, onOpen() {}, onChat() {} })
    assert.doesNotMatch(plain.props['aria-label'], new RegExp(phrase), JSON.stringify(task))
  }
})

test('human input: inside the task drawer the no-chat note does not tell the user to open the task', () => {
  const marked = inputTask([], { chatSessionIds: [] })
  const inDrawer = hooks.attentionContent({ t: hooks.t, index: new Map([[marked.id, marked]]), onChat() {}, inTask: true })
  const [badge] = inputBadges(inDrawer)
  assert.match(textOf(badge), new RegExp(hooks.t('input.noChatHere')))
  assert.doesNotMatch(textOf(badge), new RegExp(hooks.t('input.noChat')))
  const elsewhere = hooks.attentionContent({ t: hooks.t, index: new Map([[marked.id, marked]]), onChat() {} })
  assert.match(textOf(inputBadges(elsewhere)[0]), new RegExp(hooks.t('input.noChat')))
  assert.doesNotMatch(hooks.copy['input.noChatHere'], /open the task/)
  // The drawer renders its attention row in the in-task mode.
  assert.match(clientSource, /h\(AttentionContent, \{ index: own,[^)]*inTask: true \}\)/)
})

test('human input on the board: the strip badge opens the chat pane for that task', () => {
  const t = hooks.t
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, { ...CHAT_VIEW, milestones: [{ ...CHAT_VIEW.milestones[0], tasks: [inputTask(['sess-new', 'sess-old']), CHAT_VIEW.milestones[0].tasks[1]] }] })
  const { chat } = chatHost(fakeSessions())
  for (const compact of [false, true]) {
    const { render, harness } = chatBoardHarness({ store, projects: [], compact, onOpenFull() {}, onSelectProject() {}, t, chat, openSession: async () => ({ ok: true }) })
    try {
      let tree = render()
      const strip = walk(tree).find(node => node.type?.name === 'KanbanAttention')
      assert.equal(typeof strip?.props.onChat, 'function', 'the strip can open chats')
      const column = walk(tree).find(node => node.type?.name === 'KanbanColumn')
      assert.equal(typeof column.props.onChat, 'function', 'cards can open chats')
      strip.props.onChat('M2.1')
      tree = render()
      const pane = walk(tree).find(node => node.type === hooks.taskChatPane)
      assert.equal(pane?.props.task.id, 'M2.1')
      assert.equal(pane.props.compact, compact)
    } finally {
      harness.unmount()
    }
  }
  hooks.clear()
})

test('human input on the board: the drawer forwards onChat to its attention row', () => {
  const t = hooks.t
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, { ...CHAT_VIEW, milestones: [{ ...CHAT_VIEW.milestones[0], tasks: [inputTask(['sess-new']), CHAT_VIEW.milestones[0].tasks[1]] }] })
  const { chat } = chatHost(fakeSessions())
  const { render, harness } = chatBoardHarness({ store, projects: [], onSelectProject() {}, t, chat, openSession: async () => ({ ok: true }) })
  try {
    let tree = render()
    walk(tree).find(node => node.type?.name === 'KanbanColumn').props.onOpen('M2.1')
    tree = render()
    const drawer = walk(tree).find(node => node.type?.name === 'KanbanDrawer')
    assert.equal(typeof drawer?.props.onChat, 'function')
    drawer.props.onChat('M2.1')
    tree = render()
    assert.equal(walk(tree).find(node => node.type === hooks.taskChatPane)?.props.task.id, 'M2.1')
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

/* ── compact board toolbar: Search, Filter, Reload, Open full board ────────── */

const TOOLBAR_VIEW = {
  ...CLAIMANT_VIEW,
  milestones: [
    CLAIMANT_VIEW.milestones[0],
    {
      id: 'M2', title: 'Second', progress: { done: 0, total: 1 },
      tasks: [{ id: 'M2.1', title: 'Docs', description: '', doneWhen: null, depends: [], status: 'todo', claim: null, lastSummary: null, timeline: [] }],
    },
  ],
}

/** A KanbanBoard on TOOLBAR_VIEW through the hook harness. */
function toolbarBoard(extra = {}) {
  const t = hooks.t
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, TOOLBAR_VIEW)
  return chatBoardHarness({ store, projects: [], onSelectProject() {}, t, ...extra })
}
const toolsOf = tree => walk(walk(tree).find(node => node.props?.className === 'rb-kb-tools'))
  .filter(node => node.type === 'button')
const toolNamed = (tree, pattern) => toolsOf(tree).find(node => pattern.test(String(node.props['aria-label'])))
const searchInput = tree => walk(tree).find(node => node.type === 'input' && node.props.type === 'search')
const glyphOf = node => walk(node).find(child => child.type?.name === 'Glyph')
const isGone = (tree, className) => !walk(tree).some(node => node.props?.className === className)

test('toolbar: Pilot is the one labelled action and every other tool is icon-only', () => {
  // Pilot sits at the left with its count badge; the icon tools stay right.
  // The full board adds the split options; both keep Settings and Master tools.
  for (const [compact, names] of [[true, ['Search tasks', 'Filters', 'Reload', 'Roadmap settings', 'Master agent', 'Open full board']], [false, ['Search tasks', 'Filters', 'Reload', 'Roadmap settings', 'Master agent']]]) {
    const { render, harness } = toolbarBoard(compact ? { compact, onOpenFull() {} } : {})
    try {
      const tree = render()
      const buttons = toolsOf(tree)
      assert.deepEqual(buttons.map(node => node.props['aria-label']), names)
      for (const button of buttons) {
        assert.equal(button.props.title, button.props['aria-label'], 'a tooltip matching the name, not the only label')
        assert.equal(button.props.type, 'button')
        assert.match(button.props.className, /rb-kb-(tool|pilotbtn)\b/)
        const glyph = glyphOf(button)
        assert.ok(glyph, `${button.props['aria-label']} is an icon button`)
        assert.ok(walk(glyph.type(glyph.props)).filter(node => node.type === 'path').length > 0, `${glyph.props.name} glyph exists`)
        assert.equal(textOf(button).trim(), '', 'no visible text label')
      }
      const names2glyph = Object.fromEntries(buttons.map(node => [node.props['aria-label'], glyphOf(node).props.name]))
      assert.equal(new Set(Object.values(names2glyph)).size, buttons.length, 'every action has its own glyph')

      const header = walk(tree).find(node => node.type?.name === 'KanbanHeader')
      const expandedLead = expand(header.props.lead)
      const trigger = walk(expandedLead).find(node => node.props?.['data-pilot-tool'] !== undefined)
      assert.equal(trigger.props['aria-label'], 'Pilot')
      assert.equal(trigger.props.title, 'Pilot')
      assert.match(textOf(trigger), /Pilot/)
      const flagGlyph = walk(trigger).find(node => node.type === 'svg')
      assert.ok(flagGlyph, 'the trigger has a flag glyph')
      assert.notEqual(flagGlyph.props.children[0].props.d, 'M20.5 9A8.5 8.5 0 0 0 5.6 6.1L3 8.5', 'not the Reload arrows')
      const options = walk(expandedLead).find(node => node.props?.['aria-label'] === 'Pilot options')
      if (compact) assert.equal(options, undefined, 'the compact board jumps to the full one')
      else assert.ok(walk(options).find(node => node.type === 'svg'), 'the split options have a chevron')
    } finally {
      harness.unmount()
      hooks.clear()
    }
  }
})

test('toolbar Search: the toggle reveals and focuses the input; Escape clears, then collapses back to the button', () => {
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    let search = toolNamed(tree, /^Search tasks$/)
    assert.equal(search.props['aria-expanded'], false)
    assert.equal(search.props['aria-keyshortcuts'], '/')
    assert.equal(search.props['aria-controls'], undefined, 'collapsed: no dangling id')
    assert.equal(searchInput(tree), undefined, 'collapsed: no input')
    const buttonFocus = []
    search.props.ref.current = { focus: () => buttonFocus.push('search') }
    search.props.onClick()
    tree = render()
    search = toolNamed(tree, /^Search tasks$/)
    assert.equal(search.props['aria-expanded'], true)
    let input = searchInput(tree)
    assert.ok(input, 'the input is revealed')
    assert.equal(input.props['aria-label'], 'Search tasks')
    assert.equal(input.props.placeholder, hooks.copy['kanban.searchPlaceholder'])
    const region = walk(tree).find(node => node.props?.id === search.props['aria-controls'])
    assert.ok(region && walk(region).includes(input), 'aria-controls names the search field')
    const focused = []
    input.props.ref.current = { focus: () => focused.push('input') }
    tree = render()
    assert.deepEqual(focused, ['input'], 'opening focuses the input')
    // Escape with text clears and keeps the field.
    searchInput(tree).props.onChange({ target: { value: 'docs' } })
    tree = render()
    let prevented = 0
    searchInput(tree).props.onKeyDown({ key: 'Escape', preventDefault: () => { prevented += 1 } })
    tree = render()
    input = searchInput(tree)
    assert.equal(input.props.value, '')
    assert.ok(input, 'still open after clearing')
    // Escape on the empty field collapses and returns focus to Search.
    input.props.onKeyDown({ key: 'Escape', preventDefault: () => { prevented += 1 } })
    tree = render()
    assert.equal(prevented, 2)
    assert.equal(searchInput(tree), undefined)
    assert.equal(toolNamed(tree, /^Search tasks$/).props['aria-expanded'], false)
    assert.deepEqual(buttonFocus, ['search'])
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('toolbar Search: an active query keeps the field visible; / opens and focuses it', () => {
  const { render, harness } = toolbarBoard({ compact: true, onOpenFull() {} })
  try {
    let tree = render()
    let prevented = 0
    tree.props.onKeyDown({ key: '/', target: { tagName: 'DIV' }, preventDefault: () => { prevented += 1 } })
    tree = render()
    assert.equal(prevented, 1)
    assert.equal(toolNamed(tree, /^Search tasks$/).props['aria-expanded'], true)
    const focused = []
    searchInput(tree).props.ref.current = { focus: () => focused.push('input') }
    tree = render()
    assert.deepEqual(focused, ['input'], '/ focuses the revealed field')
    searchInput(tree).props.onChange({ target: { value: 'M2' } })
    tree = render()
    // The toggle never hides an active query.
    toolNamed(tree, /^Search tasks$/).props.onClick()
    tree = render()
    assert.ok(searchInput(tree), 'an active filter is never hidden')
    assert.equal(searchInput(tree).props.value, 'M2')
    assert.equal(toolNamed(tree, /^Search tasks$/).props['aria-expanded'], true)
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('toolbar Filter: a popover holds the milestone chips; Escape and outside click close it', () => {
  const listeners = new Map()
  globalThis.document.addEventListener = (type, fn) => listeners.set(type, fn)
  globalThis.document.removeEventListener = (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type) }
  const { render, harness } = toolbarBoard({ compact: true, onOpenFull() {} })
  try {
    let tree = render()
    let filter = toolNamed(tree, /^Filters/)
    assert.equal(filter.props['aria-expanded'], false)
    assert.equal(filter.props['aria-haspopup'], 'dialog')
    assert.equal(walk(tree).some(node => node.props?.role === 'dialog'), false, 'closed: no popover')
    const focus = []
    filter.props.ref.current = { focus: () => focus.push('filter'), contains: () => false }
    filter.props.onClick()
    tree = render()
    filter = toolNamed(tree, /^Filters/)
    assert.equal(filter.props['aria-expanded'], true)
    const popover = walk(tree).find(node => node.props?.role === 'dialog')
    assert.equal(popover.props.id, filter.props['aria-controls'])
    assert.equal(popover.props['aria-label'], 'Filters')
    const chips = walk(popover).filter(node => node.type === 'button' && /rb-kb-chip/.test(node.props.className ?? ''))
    assert.deepEqual(chips.map(node => node.props['aria-pressed']), [true, true])
    assert.equal(chips[0].props['aria-label'], 'M1 Foundation, 0 of 1 done')
    assert.ok(walk(popover).some(node => node.props?.role === 'group' && node.props['aria-label'] === 'Filter by milestone'))
    // Escape closes and returns focus to Filter.
    let prevented = 0
    popover.props.onKeyDown({ key: 'Escape', preventDefault: () => { prevented += 1 }, stopPropagation() {} })
    tree = render()
    assert.equal(prevented, 1)
    assert.equal(walk(tree).some(node => node.props?.role === 'dialog'), false)
    assert.deepEqual(focus, ['filter'])
    // Outside click closes; a click inside keeps it open.
    toolNamed(tree, /^Filters/).props.onClick()
    tree = render()
    const open = walk(tree).find(node => node.props?.role === 'dialog')
    const inside = { inside: true }
    open.props.ref.current = { contains: target => target === inside }
    assert.equal(typeof listeners.get('pointerdown'), 'function')
    listeners.get('pointerdown')({ target: inside })
    tree = render()
    assert.ok(walk(tree).some(node => node.props?.role === 'dialog'), 'inside click keeps it open')
    listeners.get('pointerdown')({ target: { outside: true } })
    tree = render()
    assert.equal(walk(tree).some(node => node.props?.role === 'dialog'), false, 'outside click closes')
    assert.equal(listeners.has('pointerdown'), false, 'the listener goes with the popover')
  } finally {
    harness.unmount()
    delete globalThis.document.addEventListener
    delete globalThis.document.removeEventListener
    hooks.clear()
  }
})

test('toolbar Filter: active filters show a count badge and name; status and Clear filters stay on the board', () => {
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    toolNamed(tree, /^Filters/).props.onClick()
    tree = render()
    // Hiding M1 through its chip filters the board.
    walk(walk(tree).find(node => node.props?.role === 'dialog')).find(node => node.type === 'button' && /rb-kb-chip\b/.test(node.props?.className ?? '')).props.onClick()
    tree = render()
    let filter = toolNamed(tree, /^Filters/)
    assert.equal(filter.props['aria-label'], 'Filters, 1 active')
    assert.equal(filter.props.title, 'Filters, 1 active')
    assert.equal(textOf(walk(filter).find(node => node.props?.className === 'rb-kb-badge')), '1', 'a visible count, not colour alone')
    assert.match(filter.props.className, /rb-kb-tool-active/)
    toolNamed(tree, /^Search tasks$/).props.onClick()
    tree = render()
    searchInput(tree).props.onChange({ target: { value: 'docs' } })
    tree = render()
    filter = toolNamed(tree, /^Filters/)
    assert.equal(filter.props['aria-label'], 'Filters, 2 active')
    // Close the popover: the filter state stays visible on the board.
    walk(tree).find(node => node.props?.role === 'dialog').props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
    tree = render()
    assert.equal(walk(tree).some(node => node.props?.role === 'dialog'), false)
    const status = walk(tree).find(node => node.props?.role === 'status' && /Showing/.test(textOf(node)))
    assert.equal(textOf(status), 'Showing 1 of 2 tasks')
    const clear = walk(tree).filter(node => node.type === 'button' && textOf(node) === 'Clear filters')
    assert.ok(clear.length >= 1, 'Clear filters is on the board, outside the popover')
    clear[0].props.onClick()
    tree = render()
    assert.equal(toolNamed(tree, /^Filters/).props['aria-label'], 'Filters')
    assert.equal(walk(tree).some(node => node.props?.className === 'rb-kb-badge'), false)
    assert.equal(walk(tree).some(node => node.props?.role === 'status' && /Showing/.test(textOf(node))), false)
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('toolbar Filter: no matching task shows a no-results line with Clear filters, not an empty board', () => {
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    assert.equal(isGone(tree, 'rb-kb-board'), false)
    toolNamed(tree, /^Search tasks$/).props.onClick()
    tree = render()
    searchInput(tree).props.onChange({ target: { value: 'zzz-nothing' } })
    tree = render()
    assert.ok(isGone(tree, 'rb-kb-board'), 'no empty columns')
    const empty = walk(tree).find(node => /rb-kb-noresults/.test(node.props?.className ?? ''))
    assert.ok(empty, 'a no-results line')
    assert.match(textOf(empty), /No tasks match these filters\./)
    const clear = walk(empty).find(node => node.type === 'button' && textOf(node) === 'Clear filters')
    clear.props.onClick()
    tree = render()
    assert.equal(isGone(tree, 'rb-kb-board'), false, 'the board is back')
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('toolbar Reload: busy marks it aria-disabled, sets aria-busy and the reloading name, and spins the glyph', async () => {
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    let reload = toolNamed(tree, /^Reload/)
    assert.equal(reload.props.disabled, false)
    assert.equal(reload.props['aria-busy'], false)
    reload.props.onClick()
    tree = render()
    reload = toolNamed(tree, /^Reload/)
    assert.equal(reload.props['aria-label'], 'Reloading…')
    assert.equal(reload.props.title, 'Reloading…')
    assert.equal(reload.props['aria-disabled'], 'true')
    assert.equal(reload.props['aria-busy'], true)
    assert.match(walk(reload).find(node => /rb-kb-spin/.test(node.props?.className ?? ''))?.props.className ?? '', /rb-kb-spin/)
    for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve))
    tree = render()
    reload = toolNamed(tree, /^Reload/)
    assert.equal(reload.props['aria-label'], 'Reload')
    assert.equal(reload.props['aria-busy'], false)
    assert.equal(walk(reload).some(node => /rb-kb-spin/.test(node.props?.className ?? '')), false)
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('toolbar Open full board: opens the project, and a refusal is reported as before', () => {
  const opened = []
  let refuse = false
  const { render, harness } = toolbarBoard({ compact: true, onOpenFull: (id) => { if (refuse) throw new Error('not registered'); opened.push(id) } })
  try {
    let tree = render()
    toolNamed(tree, /^Open full board$/).props.onClick()
    assert.deepEqual(opened, ['p1'])
    refuse = true
    tree = render()
    assert.doesNotThrow(() => toolNamed(tree, /^Open full board$/).props.onClick())
    tree = render()
    const line = walk(tree).find(node => node.type?.name === 'ErrorLine' && node.props.error !== null)
    assert.equal(line?.props.error.code, 'open-board-failed')
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

/* ── toolbar review fixes: drawer reserve, popover focus, chat '/', reload focus ── */

/** A key event whose preventDefault is visible to later listeners, as in the DOM. */
function keyEvent(key, target = { tagName: 'DIV' }) {
  const event = {
    key, target, defaultPrevented: false, propagationStopped: false,
    preventDefault() { event.defaultPrevented = true },
    stopPropagation() { event.propagationStopped = true },
  }
  return event
}
const popoverOf = tree => walk(tree).find(node => node.props?.role === 'dialog')
const drawerOf = tree => walk(tree).find(node => node.type?.name === 'KanbanDrawer')
const chipsOf = tree => walk(popoverOf(tree)).filter(node => node.type === 'button' && /rb-kb-chip\b/.test(node.props?.className ?? ''))
/** Swap in a document whose listeners a test can fire; returns them and a restore. */
function documentListeners() {
  const listeners = new Map()
  globalThis.document.addEventListener = (type, fn) => listeners.set(type, fn)
  globalThis.document.removeEventListener = (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type) }
  return {
    listeners,
    restore() {
      delete globalThis.document.addEventListener
      delete globalThis.document.removeEventListener
    },
  }
}
/** Open the task drawer for M2.1 on the board. */
function openDrawer(tree) {
  walk(tree).find(node => node.type?.name === 'KanbanColumn').props.onOpen('M2.1')
}

test('toolbar on the full board: an open drawer reserves the header, so Search and Filter stay usable', () => {
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    assert.doesNotMatch(tree.props.className, /rb-kb-draweropen/, 'no drawer, no reserve')
    openDrawer(tree)
    tree = render()
    assert.ok(drawerOf(tree), 'the drawer is open')
    assert.match(tree.props.className, /\brb-kb-draweropen\b/, 'the root says a drawer is open')
    // The full board's header gives the drawer its width (the drawer is min(480px,100%) wide).
    const rule = clientSource.match(/\.rb-kb-draweropen:not\(\.rb-kb-compact\)>\.rb-kb-head\{([^}]*)\}/)?.[1] ?? ''
    assert.match(rule, /padding-right:calc\(16px \+ min\(480px,100%\)\)/)
    // Search and Filter still work with the drawer open.
    toolNamed(tree, /^Search tasks$/).props.onClick()
    tree = render()
    assert.ok(searchInput(tree), 'Search reveals its field beside the drawer')
    toolNamed(tree, /^Filters/).props.onClick()
    tree = render()
    assert.ok(popoverOf(tree), 'Filter opens its popover beside the drawer')
    assert.ok(drawerOf(tree), 'the drawer stays open')
  } finally {
    harness.unmount()
    hooks.clear()
  }
  // The compact board's drawer covers the whole sidebar by design: no reserve there.
  const compact = toolbarBoard({ compact: true, onOpenFull() {} })
  try {
    let tree = compact.render()
    openDrawer(tree)
    tree = compact.render()
    assert.doesNotMatch(tree.props.className, /rb-kb-draweropen/)
  } finally {
    compact.harness.unmount()
    hooks.clear()
  }
})

test('toolbar Filter: Clear filters inside the popover moves focus to its first chip, and Escape still closes it', () => {
  const doc = documentListeners()
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    tree.props.ref.current = { isConnected: true, querySelector: () => null, querySelectorAll: () => [] }
    openDrawer(tree)
    tree = render()
    const focus = []
    toolNamed(tree, /^Filters/).props.ref.current = { focus: () => focus.push('filter'), contains: () => false }
    toolNamed(tree, /^Filters/).props.onClick()
    tree = render()
    const firstChip = { focus: () => focus.push('chip') }
    popoverOf(tree).props.ref.current = { contains: () => false, querySelector: selector => (/rb-kb-chip/.test(selector) ? firstChip : null) }
    chipsOf(tree)[0].props.onClick()
    tree = render()
    const clear = walk(popoverOf(tree)).find(node => node.type === 'button' && textOf(node) === 'Clear filters')
    assert.ok(clear, 'Clear filters sits in the popover while a filter is active')
    clear.props.onClick()
    tree = render()
    assert.equal(toolNamed(tree, /^Filters/).props['aria-label'], 'Filters', 'filters are cleared')
    assert.ok(popoverOf(tree), 'the popover stays open')
    assert.deepEqual(focus, ['chip'], 'focus moves to a chip that stays, not to <body>')
    // Escape (from the chip, inside the popover) closes the popover, not the drawer.
    const escape = keyEvent('Escape', { tagName: 'BUTTON' })
    popoverOf(tree).props.onKeyDown(escape)
    doc.listeners.get('keydown')?.(escape)
    tree = render()
    assert.equal(popoverOf(tree), undefined, 'Escape closes the popover')
    assert.deepEqual(focus, ['chip', 'filter'], 'and returns focus to Filter')
    assert.ok(drawerOf(tree), 'the drawer stays open')
  } finally {
    harness.unmount()
    doc.restore()
    hooks.clear()
  }
})

test('toolbar Filter: Clear filters in the board status row moves focus to the Filter button, not <body>', () => {
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    const focus = []
    toolNamed(tree, /^Filters/).props.ref.current = { focus: () => focus.push('filter'), contains: () => false }
    toolNamed(tree, /^Search tasks$/).props.onClick()
    tree = render()
    searchInput(tree).props.onChange({ target: { value: 'docs' } })
    tree = render()
    focus.length = 0
    const row = walk(tree).find(node => node.props?.className === 'rb-kb-filters')
    const status = walk(row).find(node => node.props?.role === 'status' && /Showing/.test(textOf(node)))
    assert.ok(status, 'the board status row is shown')
    const clear = walk(row).find(node => node.type === 'button' && textOf(node) === 'Clear filters')
    assert.ok(clear, 'Clear filters sits in the board status row')
    assert.equal(popoverOf(tree), undefined, 'not the popover button')
    clear.props.onClick()
    tree = render()
    assert.equal(toolNamed(tree, /^Filters/).props['aria-label'], 'Filters', 'filters are cleared')
    assert.deepEqual(focus, ['filter'], 'focus moves to the Filter button, not <body>')
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('toolbar Filter: Clear filters in the no-results line moves focus to the Filter button, not <body>', () => {
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    const focus = []
    toolNamed(tree, /^Filters/).props.ref.current = { focus: () => focus.push('filter'), contains: () => false }
    toolNamed(tree, /^Search tasks$/).props.onClick()
    tree = render()
    searchInput(tree).props.onChange({ target: { value: 'zzz-nothing' } })
    tree = render()
    focus.length = 0
    const empty = walk(tree).find(node => /rb-kb-noresults/.test(node.props?.className ?? ''))
    assert.ok(empty, 'the no-results line is shown')
    walk(empty).find(node => node.type === 'button' && textOf(node) === 'Clear filters').props.onClick()
    tree = render()
    assert.equal(toolNamed(tree, /^Filters/).props['aria-label'], 'Filters', 'filters are cleared')
    assert.equal(isGone(tree, 'rb-kb-board'), false, 'the board is back')
    assert.deepEqual(focus, ['filter'], 'focus moves to the Filter button, not <body>')
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('toolbar Filter: focus leaving the popover and its button closes it without moving focus; chip clicks keep it open', () => {
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    const focus = []
    const chipNode = { chip: true }
    const card = { card: true }
    toolNamed(tree, /^Filters/).props.ref.current = { focus: () => focus.push('filter'), contains: target => target === 'filter-button' }
    toolNamed(tree, /^Filters/).props.onClick()
    tree = render()
    popoverOf(tree).props.ref.current = { contains: target => target === chipNode, querySelector: () => null }
    // Tab from Filter into the popover: open.
    toolNamed(tree, /^Filters/).props.onBlur({ relatedTarget: chipNode })
    tree = render()
    assert.ok(popoverOf(tree), 'moving into the popover keeps it open')
    // A chip click keeps it open (and a click that focuses nothing is not a departure).
    chipsOf(tree)[0].props.onClick()
    popoverOf(tree).props.onBlur({ relatedTarget: null })
    tree = render()
    assert.ok(popoverOf(tree), 'chip clicks keep it open')
    popoverOf(tree).props.onBlur({ relatedTarget: 'filter-button' })
    tree = render()
    assert.ok(popoverOf(tree), 'Shift+Tab back to Filter keeps it open')
    // Tab past the last chip onto a card: closed, focus stays on the card.
    popoverOf(tree).props.onBlur({ relatedTarget: card })
    tree = render()
    assert.equal(popoverOf(tree), undefined, 'leaving closes the popover')
    assert.equal(toolNamed(tree, /^Filters/).props['aria-expanded'], false)
    assert.deepEqual(focus, [], 'focus is not moved')
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('toolbar Filter: focus falling back to an ancestor (the board root) keeps the popover open; a sibling card closes it', () => {
  // Real browsers: a click on non-focusable popover padding (and, in Safari/Firefox on macOS, on a chip
  // button) focuses the nearest focusable ancestor — the board root, tabIndex -1 — not null.
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    const focus = []
    const filterNode = { filter: true, contains: target => target === filterNode }
    toolNamed(tree, /^Filters/).props.ref.current = { focus: () => focus.push('filter'), contains: target => target === filterNode }
    toolNamed(tree, /^Filters/).props.onClick()
    tree = render()
    const popoverNode = { contains: () => false, querySelector: () => null }
    popoverOf(tree).props.ref.current = popoverNode
    const boardRoot = { contains: target => target === popoverNode || target === filterNode }
    const card = { contains: () => false }
    popoverOf(tree).props.onBlur({ relatedTarget: boardRoot })
    tree = render()
    assert.ok(popoverOf(tree), 'a padding click (focus to the board root) keeps the popover open')
    chipsOf(tree)[0].props.onClick()
    popoverOf(tree).props.onBlur({ relatedTarget: boardRoot })
    tree = render()
    assert.ok(popoverOf(tree), 'a chip click that focuses the board root (Safari) keeps it open')
    assert.equal(chipsOf(tree)[0].props['aria-pressed'], false, 'and the chip toggled')
    toolNamed(tree, /^Filters/).props.onBlur({ relatedTarget: boardRoot })
    tree = render()
    assert.ok(popoverOf(tree), 'focus leaving Filter for the board root keeps it open')
    popoverOf(tree).props.onBlur({ relatedTarget: filterNode })
    tree = render()
    assert.ok(popoverOf(tree), 'focus to the Filter button keeps it open')
    popoverOf(tree).props.onBlur({ relatedTarget: card })
    tree = render()
    assert.equal(popoverOf(tree), undefined, 'Tab onto a sibling card closes it')
    assert.deepEqual(focus, [], 'focus is not moved')
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

/** The toolbar board with the M2.1 chat pane open (and the M2.1 drawer selected underneath). */
function toolbarChat() {
  const board = toolbarBoard({ chat: chatHost(fakeSessions()).chat, openSession: async () => ({ ok: true }) })
  let tree = board.render()
  tree.props.ref.current = { isConnected: true, scrollTop: 0, scrollLeft: 0, parentElement: null, querySelector: () => null, querySelectorAll: () => [], focus() {} }
  openDrawer(tree)
  tree = board.render()
  walk(tree).find(node => node.type?.name === 'KanbanColumn').props.onChat('M2.1')
  tree = board.render()
  assert.match(tree.props.className, /\brb-kb-chatopen\b/, 'the chat pane is open')
  return { ...board, tree }
}

test('toolbar Search: / on the wide full board with chat open reveals the still-visible search', () => {
  const doc = documentListeners()
  const { render, harness } = toolbarChat()
  try {
    const event = keyEvent('/', { tagName: 'DIV', closest: () => null })
    doc.listeners.get('keydown')(event)
    const tree = render()
    assert.equal(event.defaultPrevented, true)
    assert.equal(toolNamed(tree, /^Search tasks$/).props['aria-expanded'], true, 'the search beside the pane opens')
    assert.ok(walk(tree).some(node => node.type === hooks.taskChatPane), 'the chat stays open')
  } finally {
    harness.unmount()
    doc.restore()
    hooks.clear()
  }
})

test('toolbar Search: / on the compact board with chat open (board hidden) does not open search', () => {
  const t = hooks.t
  const { render, harness } = chatBoardWithDom(t, { compact: true })
  try {
    let tree = render()
    const event = keyEvent('/', { tagName: 'DIV', closest: () => null })
    tree.props.onKeyDown(event)
    tree = render()
    assert.equal(event.defaultPrevented, false)
    assert.equal(toolNamed(tree, /^Search tasks$/).props['aria-expanded'], false)
  } finally {
    harness.unmount()
    delete globalThis.document.activeElement
    hooks.clear()
  }
})

test('toolbar Search: / with the chat pane hiding a narrow board never opens its search, wherever focus is', () => withMedia(true, () => {
  const doc = documentListeners()
  const { render, harness } = toolbarChat()
  try {
    for (const target of [{ tagName: 'DIV', closest: () => null }, { tagName: 'BODY', closest: () => null }]) {
      const event = keyEvent('/', target)
      doc.listeners.get('keydown')(event)
      const tree = render()
      assert.equal(event.defaultPrevented, false, `${target.tagName}: the key is left alone`)
      assert.equal(toolNamed(tree, /^Search tasks$/).props['aria-expanded'], false, `${target.tagName}: search stays hidden`)
    }
  } finally {
    harness.unmount()
    doc.restore()
    hooks.clear()
  }
}))

test('toolbar: the drawer header reserve is off while chat is open and returns when it closes with the drawer selected', () => {
  const { render, harness, tree: open } = toolbarChat()
  try {
    assert.doesNotMatch(open.props.className, /rb-kb-draweropen/, 'no reserve while the chat pane is open')
    walk(open).find(node => node.type === hooks.taskChatPane).props.onClose()
    const tree = render()
    assert.doesNotMatch(tree.props.className, /rb-kb-chatopen/)
    assert.ok(drawerOf(tree), 'the drawer is still selected')
    assert.match(tree.props.className, /\brb-kb-draweropen\b/, 'the reserve returns')
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('toolbar Reload: a busy (aria-disabled) button gets no hover style', () => {
  for (const name of ['rb-btn', 'rb-btn-primary', 'rb-btn-link']) {
    const rules = [...clientSource.matchAll(new RegExp(`\\.${name}:(?:hover|active)([^{,]*)\\{`, 'g'))]
    assert.ok(rules.length > 0, `${name} has a hover rule`)
    for (const [rule, rest] of rules) assert.match(rest, /:not\(\[aria-disabled=true\]\)/, `${rule} excludes aria-disabled`)
  }
})

test('toolbar Search: / inside the chat pane does not open the hidden board search', () => {
  const { render, harness } = toolbarBoard({ compact: true, onOpenFull() {} })
  try {
    let tree = render()
    const inChat = { tagName: 'BUTTON', closest: selector => (selector === '.rb-kb-chat' ? {} : null) }
    const event = keyEvent('/', inChat)
    tree.props.onKeyDown(event)
    tree = render()
    assert.equal(event.defaultPrevented, false, 'the key is left alone')
    assert.equal(toolNamed(tree, /^Search tasks$/).props['aria-expanded'], false)
    assert.equal(searchInput(tree), undefined)
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('toolbar Filter: any active filter shows the board status and Clear filters, even when every task matches', () => {
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    toolNamed(tree, /^Search tasks$/).props.onClick()
    tree = render()
    searchInput(tree).props.onChange({ target: { value: 'M' } })
    tree = render()
    assert.equal(toolNamed(tree, /^Filters/).props['aria-label'], 'Filters, 1 active')
    const status = walk(tree).find(node => node.props?.role === 'status' && /Showing/.test(textOf(node)))
    assert.equal(textOf(status), 'Showing 2 of 2 tasks', 'the badge never shows without a board-level status')
    assert.ok(walk(tree).some(node => node.type === 'button' && textOf(node) === 'Clear filters'))
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('toolbar Search: aria-controls names the field only while it is rendered', () => {
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    assert.equal(toolNamed(tree, /^Search tasks$/).props['aria-controls'], undefined, 'collapsed: no dangling id')
    toolNamed(tree, /^Search tasks$/).props.onClick()
    tree = render()
    const id = toolNamed(tree, /^Search tasks$/).props['aria-controls']
    assert.equal(typeof id, 'string')
    assert.ok(walk(tree).some(node => node.props?.id === id))
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('toolbar Filter: pointer and key events inside the popover never close the open drawer', () => {
  const doc = documentListeners()
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    tree.props.ref.current = { isConnected: true, querySelector: () => null, querySelectorAll: () => [] }
    openDrawer(tree)
    tree = render()
    toolNamed(tree, /^Filters/).props.ref.current = { focus() {}, contains: () => false }
    toolNamed(tree, /^Filters/).props.onClick()
    tree = render()
    const inside = { inside: true }
    popoverOf(tree).props.ref.current = { contains: target => target === inside, querySelector: () => null }
    doc.listeners.get('pointerdown')({ target: inside })
    chipsOf(tree)[1].props.onClick()
    tree = render()
    assert.ok(popoverOf(tree), 'a chip press keeps the popover open')
    assert.ok(drawerOf(tree), 'and leaves the drawer open')
    assert.equal(chipsOf(tree)[1].props['aria-pressed'], false, 'the chip toggled')
    // Escape in the popover: the full board's document listener sees it handled.
    const escape = keyEvent('Escape', { tagName: 'BUTTON' })
    popoverOf(tree).props.onKeyDown(escape)
    doc.listeners.get('keydown')(escape)
    tree = render()
    assert.equal(popoverOf(tree), undefined)
    assert.ok(drawerOf(tree), 'Escape in the popover does not close the drawer')
    // A second Escape, from the board, closes the drawer as before.
    doc.listeners.get('keydown')(keyEvent('Escape', { tagName: 'DIV' }))
    tree = render()
    assert.equal(drawerOf(tree), undefined, 'the drawer still answers its own Escape')
  } finally {
    harness.unmount()
    doc.restore()
    hooks.clear()
  }
})

test('toolbar Search: Escape in the field with a drawer open clears, then folds to Search; the drawer stays', () => {
  const doc = documentListeners()
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    tree.props.ref.current = { isConnected: true, querySelector: () => null, querySelectorAll: () => [] }
    openDrawer(tree)
    tree = render()
    const focus = []
    toolNamed(tree, /^Search tasks$/).props.ref.current = { focus: () => focus.push('search') }
    toolNamed(tree, /^Search tasks$/).props.onClick()
    tree = render()
    searchInput(tree).props.onChange({ target: { value: 'docs' } })
    tree = render()
    const input = { tagName: 'INPUT', type: 'search' }
    for (const expected of ['docs-cleared', 'folded']) {
      const escape = keyEvent('Escape', input)
      searchInput(tree).props.onKeyDown(escape)
      doc.listeners.get('keydown')(escape)
      tree = render()
      assert.ok(drawerOf(tree), `${expected}: the drawer stays open`)
    }
    assert.equal(searchInput(tree), undefined, 'the empty field folded away')
    assert.deepEqual(focus, ['search'], 'focus returns to Search, which the drawer no longer covers')
    assert.match(tree.props.className, /\brb-kb-draweropen\b/)
  } finally {
    harness.unmount()
    doc.restore()
    hooks.clear()
  }
})

test('toolbar Search: / from the full board document listener reveals and focuses the field', () => {
  const doc = documentListeners()
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    tree.props.ref.current = { isConnected: true, querySelector: () => null, querySelectorAll: () => [] }
    const event = keyEvent('/', { tagName: 'DIV', closest: () => null })
    doc.listeners.get('keydown')(event)
    tree = render()
    assert.equal(event.defaultPrevented, true)
    assert.equal(toolNamed(tree, /^Search tasks$/).props['aria-expanded'], true)
    const focused = []
    searchInput(tree).props.ref.current = { focus: () => focused.push('input') }
    tree = render()
    assert.deepEqual(focused, ['input'])
  } finally {
    harness.unmount()
    doc.restore()
    hooks.clear()
  }
})

test('toolbar Reload: busy keeps it focusable (aria-disabled) so Reloading… is announced; a busy click does not reload twice', async () => {
  const before = requests.filter(request => /\/reload$/.test(request.url)).length
  const { render, harness } = toolbarBoard()
  try {
    let tree = render()
    let reload = toolNamed(tree, /^Reload/)
    assert.equal(reload.props.disabled, false)
    reload.props.onClick()
    tree = render()
    reload = toolNamed(tree, /^Reload/)
    assert.equal(reload.props['aria-label'], 'Reloading…')
    assert.equal(reload.props['aria-busy'], true)
    assert.equal(reload.props['aria-disabled'], 'true', 'busy is announced as unavailable')
    assert.equal(reload.props.disabled, false, 'never disabled while it may hold focus')
    reload.props.onClick()
    for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve))
    assert.equal(requests.filter(request => /\/reload$/.test(request.url)).length - before, 1, 'one reload, not two')
    tree = render()
    reload = toolNamed(tree, /^Reload/)
    assert.equal(reload.props['aria-label'], 'Reload')
    assert.equal(reload.props['aria-disabled'], undefined)
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

const PROJECT = { projectId: 'p1', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md', baseCommit: 'abc', verifyCommand: 'npm test' }
const REVIEW_TASK = {
  id: 'M1.1', title: 'CI', status: 'review', target: { branch: 'task/m1-1-ci', worktree: '/w/repo-worktrees/m1-1' },
  integration: null, mergeable: false,
}

test('the merge plan names the branch, base, check, worktree and branch to delete', () => {
  const t = hooks.t
  const text = textOf(face.testHooks().integrationConfirmation({ task: REVIEW_TASK, project: PROJECT, mode: 'approve', busy: false, t, onConfirm() {}, onCancel() {} }))
  assert.match(text, /Rebase task\/m1-1-ci onto main, then merge it with a merge commit\./)
  assert.match(text, /npm test/)
  assert.match(text, /Remove worktree \/w\/repo-worktrees\/m1-1\./)
  assert.match(text, /Delete branch task\/m1-1-ci\./)
  assert.match(text, /Approve and merge/)
  const noCheck = textOf(face.testHooks().integrationConfirmation({ task: { ...REVIEW_TASK, target: { branch: 'b', worktree: null } }, project: { ...PROJECT, verifyCommand: '' }, mode: 'merge', busy: false, t, onConfirm() {}, onCancel() {} }))
  assert.match(noCheck, /No check command is set/)
  assert.doesNotMatch(noCheck, /Remove worktree/)
})

test('the integration status shows progress, then the outcome', () => {
  const t = hooks.t
  assert.match(textOf(hooks.integrationStatus({ task: REVIEW_TASK, integrating: { taskId: 'M1.1', step: 'rebase' }, t })), /Merging: rebasing…/)
  const conflict = { ...REVIEW_TASK, integration: { outcome: 'conflict', text: 'Rebasing stopped.', detail: 'conflict: a.txt', at: 1 } }
  const text = textOf(hooks.integrationStatus({ task: conflict, integrating: null, t }))
  assert.match(text, /Conflict — not merged/)
  assert.match(text, /conflict: a\.txt/)
  const merged = { ...REVIEW_TASK, status: 'done', integration: { outcome: 'merged', text: 'Merged.', commit: 'abcdef1234', detail: 'Removed worktree /w.', at: 2 } }
  assert.match(textOf(hooks.integrationStatus({ task: merged, integrating: null, t })), /Merged as abcdef1/)
  assert.equal(hooks.integrationStatus({ task: { ...REVIEW_TASK }, integrating: null, t }), null)
})

test('merge posts to /tasks/:id/merge', async () => {
  requests.length = 0
  face.testHooks().reset('s1')
  const store = face.testHooks().store('s1')
  store.projectId = 'p1'
  await face.testHooks().requests.task('M1.1', 'merge', {}, 's1').catch(() => {})
  const last = requests.at(-1)
  assert.deepEqual([last.method, last.url, JSON.parse(last.body)], ['POST', '/api/roadmap-board/tasks/M1.1/merge', { projectId: 'p1' }])
})

// Keep state across direct renders of one component without mounting the Web GUI.
function componentHarness() {
  const values = []
  let cursor
  const localFace = registered.factory(() => ({
    ...stubReact,
    useState(initial) {
      const index = cursor++
      if (!(index in values)) values[index] = typeof initial === 'function' ? initial() : initial
      return [values[index], next => { values[index] = typeof next === 'function' ? next(values[index]) : next }]
    },
  }))
  return { hooks: localFace.testHooks(), render: (type, props) => { cursor = 0; return type(props) } }
}

test('approve of a task branch waits for confirmation; cancel sends nothing', () => {
  const { hooks, render } = componentHarness()
  const approvals = []
  const card = deepCardComponent(hooks, { ...REVIEW_TASK, integrationToken: 'shown-token' }, { project: PROJECT, approve: async (id, body) => { approvals.push([id, body]) } }, 'ReviewBox')
  const draw = () => render(card.type, card.props)
  buttonNamed(draw(), 'Approve').props.onClick()
  assert.deepEqual(approvals, [])
  buttonNamed(deep(draw()), 'Cancel').props.onClick()
  assert.deepEqual(approvals, [])
  buttonNamed(draw(), 'Approve').props.onClick()
  buttonNamed(deep(draw()), 'Approve and merge').props.onClick()
  assert.deepEqual(approvals, [['M1.1', { confirmation: 'shown-token' }]])
})

function deepCardComponent(hooks, task, handlers, name) {
  return walk(hooks.taskCard({ task, handlers, now: 1, t: hooks.t })).find(node => node.type?.name === name)
}

test('done mergeable tasks require confirmation before Merge', () => {
  const { hooks, render } = componentHarness()
  const merges = []
  const handlers = { project: PROJECT, merge: async id => { merges.push(id) } }
  const done = { ...REVIEW_TASK, status: 'done', mergeable: true }
  assert.equal(deepCardComponent(hooks, { ...done, mergeable: false }, handlers, 'MergeBox'), undefined)
  const card = deepCardComponent(hooks, done, handlers, 'MergeBox')
  const draw = () => render(card.type, card.props)
  buttonNamed(draw(), 'Merge').props.onClick()
  assert.deepEqual(merges, [])
  buttonNamed(deep(draw()), 'Merge').props.onClick()
  assert.deepEqual(merges, ['M1.1'])
})

test('settings send an empty check command when cleared', () => {
  const { hooks, render } = componentHarness()
  const patches = []
  const props = { view: { project: PROJECT }, t: hooks.t, onClose() {}, onSave: async patch => { patches.push(patch) } }
  const draw = () => render(hooks.settingsForm, props)
  const input = walk(draw()).find(node => node.props?.name === 'verifyCommand')
  assert.equal(input.props.value, 'npm test')
  input.props.onChange({ target: { value: '  ' } })
  walk(draw()).find(node => node.type === 'form').props.onSubmit()
  assert.deepEqual(patches, [{ verifyCommand: '' }])
})

test('late integration HTTP response cannot overwrite the final SSE view', async () => {
  await withHost(entry => entry.url.includes('/tasks/') ? { deferred: true } : { view: viewFor('p1') }, async host => {
    const h = face.testHooks()
    h.reset('s-merge-race')
    h.attach('s-merge-race')
    const store = h.store('s-merge-race')
    await h.requests.view('p1', 's-merge-race')
    const pending = h.requests.task('M1.1', 'approve', {}, 's-merge-race')
    await flush()
    store.onFrame({ data: JSON.stringify({ ...viewFor('p1', { title: 'Final' }), v: 1, integrating: null }) })
    host.release(0, { ok: true, view: { ...viewFor('p1', { title: 'Stale' }), integrating: { taskId: 'M1.1', step: 'preflight' } } })
    await pending
    assert.equal(store.snapshot.view.title, 'Final')
    assert.equal(store.snapshot.view.integrating, null)
    h.reset('s-merge-race')
  })
})

test('the compact sidebar Kanban does not offer subagent configuration', () => {
  const harness = hookHarness()
  const store = { snapshot: { projectId: 'p1', view: null, connected: true, streamError: null, loadError: null } }
  const tree = expandTree(harness.render(() => face.testHooks().kanbanBoard({ store, projects: [], t, compact: true, onOpenFull() {} })))
  assert.equal(tree.some(node => node.type === 'button' && node.props?.['aria-label'] === 'Subagent configuration'), false)
  assert.ok(tree.some(node => node.type === 'button' && node.props?.['aria-label'] === 'Reload'))
})

/* ── chat pane: Approve & Merge (spec: embedded task chat, Interaction) ── */

const REVIEW_CHAT = (extra = {}) => chatTask(['sess-a'], {
  status: 'review', target: { branch: 'task/x', worktree: '/w/x' }, integrationToken: 'tok-1', integration: null, ...extra,
})
const CHAT_PROJECT = { projectId: 'p1', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md', baseCommit: 'abc', verifyCommand: 'npm test' }
/** A mounted pane with a ready conversation and an approve spy. */
async function approvePane(extra = {}) {
  const t = extra.t ?? hooks.t
  const sessions = fakeSessions()
  const Provider = ({ session, children }) => ({ type: 'x-provider', props: { session, children } })
  const { chat } = chatHost(sessions, { SessionProvider: Provider })
  const approvals = []
  let answer = async () => ({ integrating: { taskId: 'M2.1', step: 'preflight' } })
  const closes = []
  const props = {
    task: REVIEW_CHAT(), chat, openSession: async () => ({ ok: true }), onClose: () => closes.push('close'), t,
    project: CHAT_PROJECT, integrating: null,
    onApprove: (id, body) => { approvals.push([id, body]); return answer() },
    ...extra,
  }
  const pane = mountedPane(props)
  pane.update()
  sessions.resolve('sess-a')
  await tick()
  pane.update()
  return { pane, props, sessions, chat, approvals, closes, t, answerWith: (fn) => { answer = fn } }
}
const approveButtonOf = tree => walk(tree).find(node => node.type === 'button' && node.props?.['data-chat-approve'] !== undefined)
const confirmOf = tree => walk(tree).find(node => node.props?.role === 'group' && node.props?.className?.includes('rb-integrate-confirm'))
const conversationOf = tree => walk(tree).filter(node => node.type === 'x-provider')
const providersOf = tree => conversationOf(tree).map(node => node.props.session)

test('chat approve: only a review task offers it; Approve & Merge with its own branch, Approve without; named with the task id', async () => {
  const { pane, props } = await approvePane()
  let button = approveButtonOf(pane.committed)
  assert.ok(button, 'a review task offers approval in the pane header')
  assert.equal(textOf(button), 'Approve & Merge')
  assert.match(button.props['aria-label'], /M2\.1/)
  assert.ok(walk(pane.committed).find(node => node.type === 'header')?.props && walk(walk(pane.committed).find(node => node.type === 'header')).includes(button), 'it sits in the header')
  props.task = REVIEW_CHAT({ target: { branch: 'main', worktree: null } })
  button = approveButtonOf(pane.update())
  assert.equal(textOf(button), 'Approve', 'a task on the base branch has nothing to merge')
  assert.equal(button.props['aria-label'], 'Approve M2.1')
  props.task = REVIEW_CHAT({ target: { branch: '', worktree: null } })
  assert.equal(textOf(approveButtonOf(pane.update())), 'Approve')
  for (const status of ['in_progress', 'todo', 'blocked', 'done']) {
    props.task = REVIEW_CHAT({ status })
    assert.equal(approveButtonOf(pane.update()), undefined, `no approval for ${status}`)
  }
})

test('chat approve: the confirmation opens in the pane before the conversation; Cancel sends nothing and restores focus', async () => {
  const { pane, approvals, chat } = await approvePane()
  const button = approveButtonOf(pane.committed)
  const focus = []
  button.props.ref.current = { focus: () => focus.push('approve') }
  button.props.onClick()
  let tree = pane.update()
  const confirm = confirmOf(tree)
  assert.ok(confirm, 'a labelled group')
  assert.equal(confirm.props['aria-label'], 'Approve merges the branch')
  assert.match(textOf(confirm), /Rebase task\/x onto main/)
  assert.match(textOf(confirm), /npm test/)
  assert.match(textOf(confirm), /Remove worktree \/w\/x\./)
  const order = walk(tree).filter(node => node === confirm || node.props?.className === 'rb-kb-chatbody' || node.type === 'header')
  assert.deepEqual(order.map(node => node.type === 'header' ? 'header' : node === confirm ? 'confirm' : 'body'), ['header', 'confirm', 'body'])
  assert.equal(approveButtonOf(tree), undefined, 'the confirmation replaces the button while open')
  assert.equal(conversationOf(tree, chat).length > 0, true, 'the conversation stays on screen')
  buttonIn(tree, 'Cancel').props.onClick()
  tree = pane.update()
  assert.equal(confirmOf(tree), undefined)
  assert.deepEqual(approvals, [])
  assert.deepEqual(focus, ['approve'], 'focus returns to Approve & Merge')
})

test('chat approve: Escape inside the confirmation cancels it, not the pane, and the board leaves it alone', async () => {
  const { pane, approvals, closes } = await approvePane()
  const focus = []
  approveButtonOf(pane.committed).props.ref.current = { focus: () => focus.push('approve') }
  approveButtonOf(pane.committed).props.onClick()
  let tree = pane.update()
  const holder = walk(tree).find(node => typeof node.props?.onKeyDown === 'function' && walk(node).includes(confirmOf(tree)))
  assert.ok(holder, 'the confirmation handles its own keys')
  const event = keyEvent('Escape', keyTarget('BUTTON', ['.rb-kb-chat']))
  holder.props.onKeyDown(event)
  assert.equal(event.defaultPrevented, true, 'later listeners (the board) see it handled')
  assert.equal(event.propagationStopped, true)
  assert.equal(hooks.kanbanKeyAction(event, { selected: 'M2.1' }), null, 'the board does not close the pane for it')
  tree = pane.update()
  assert.equal(confirmOf(tree), undefined)
  assert.deepEqual(closes, [])
  assert.deepEqual(approvals, [])
  assert.deepEqual(focus, ['approve'])
  // Other keys are left to the browser.
  approveButtonOf(tree).props.onClick()
  tree = pane.update()
  const other = keyEvent('Tab', keyTarget('BUTTON', ['.rb-kb-chat']))
  walk(tree).find(node => typeof node.props?.onKeyDown === 'function' && walk(node).includes(confirmOf(tree))).props.onKeyDown(other)
  assert.equal(other.defaultPrevented, false)
  assert.ok(confirmOf(pane.update()))
})

test('chat approve: Confirm sends the shown token through the approve handler once; no double submit while in flight', async () => {
  const { pane, approvals, answerWith } = await approvePane()
  let settle
  answerWith(() => new Promise(resolve => { settle = resolve }))
  const focus = []
  approveButtonOf(pane.committed).props.ref.current = { focus: () => focus.push('approve') }
  approveButtonOf(pane.committed).props.onClick()
  let tree = pane.update()
  buttonIn(tree, 'Approve and merge').props.onClick()
  tree = pane.update()
  assert.deepEqual(approvals, [['M2.1', { confirmation: 'tok-1' }]])
  assert.equal(confirmOf(tree), undefined)
  const busy = approveButtonOf(tree)
  assert.equal(busy.props['aria-disabled'], 'true', 'in flight: unavailable but still focusable')
  assert.equal(busy.props.disabled, false)
  assert.equal(textOf(busy), 'Approving…')
  assert.deepEqual(focus, ['approve'], 'focus lands back on the button, not <body>')
  busy.props.onClick()
  tree = pane.update()
  assert.equal(confirmOf(tree), undefined, 'a click while in flight does nothing')
  assert.equal(approvals.length, 1)
  settle({ integrating: { taskId: 'M2.1', step: 'preflight' } })
  await tick()
  tree = pane.update()
  assert.equal(approveButtonOf(tree).props['aria-disabled'], undefined)
})

test('chat approve: a task without its own branch approves at once, as the drawer does', async () => {
  const { pane, approvals, answerWith } = await approvePane({ task: REVIEW_CHAT({ target: { branch: 'main', worktree: null } }) })
  answerWith(async () => ({}))
  approveButtonOf(pane.committed).props.onClick()
  const tree = pane.update()
  assert.equal(confirmOf(tree), undefined)
  assert.deepEqual(approvals, [['M2.1', {}]])
})

test('chat approve: unavailable while any integration runs; the running step and outcomes show in the pane', async () => {
  const { pane, props, approvals } = await approvePane()
  props.integrating = { taskId: 'M9.9', step: 'rebase' }
  let tree = pane.update()
  let button = approveButtonOf(tree)
  assert.equal(button.props['aria-disabled'], 'true', 'another task is merging')
  button.props.onClick()
  tree = pane.update()
  assert.equal(confirmOf(tree), undefined)
  assert.deepEqual(approvals, [])
  props.integrating = { taskId: 'M2.1', step: 'rebase' }
  tree = pane.update()
  const running = walk(tree).find(node => node.props?.role === 'status' && /Merging: rebasing…/.test(textOf(node)))
  assert.ok(running, 'the running step is announced in the pane')
  props.integrating = null
  props.task = REVIEW_CHAT({ integration: { outcome: 'conflict', text: 'Rebasing stopped.', detail: 'conflict: a.txt', at: 1 } })
  tree = pane.update()
  const alert = walk(tree).find(node => node.props?.role === 'alert' && /Conflict — not merged/.test(textOf(node)))
  assert.ok(alert, 'the outcome is an alert in the pane')
  assert.match(textOf(alert), /conflict: a\.txt/)
  assert.equal(approveButtonOf(tree).props['aria-disabled'], undefined, 'still in review: it can be tried again')
  props.task = REVIEW_CHAT({ status: 'done', integration: { outcome: 'merged', text: 'Merged.', commit: 'abcdef1234', at: 2 } })
  tree = pane.update()
  assert.ok(walk(tree).find(node => node.props?.role === 'status' && /Merged as abcdef1/.test(textOf(node))))
  assert.equal(approveButtonOf(tree), undefined, 'done: no approval')
})

test('chat approve: a failed request is reported in the pane and the conversation stays mounted throughout', async () => {
  const { pane, props, sessions, chat, answerWith } = await approvePane()
  const before = providersOf(pane.committed, chat)
  assert.equal(before.length, 1)
  const reference = before[0]
  // The server's real code for a stale or missing consent token (src/service.mjs, src/api.mjs).
  answerWith(async () => { throw Object.assign(new Error('The confirmation is missing or outdated.'), { code: 'integration-confirmation-required' }) })
  approveButtonOf(pane.committed).props.onClick()
  buttonIn(pane.update(), 'Approve and merge').props.onClick()
  await tick()
  let tree = pane.update()
  const error = walk(tree).find(node => node.props?.role === 'alert' && node.props?.className?.includes('rb-notice-error'))
  assert.ok(error, 'the failure is shown in the pane')
  assert.equal(textOf(error), 'The merge details changed. Review the confirmation again.', 'localized, not the unknown-error fallback')
  assert.deepEqual(providersOf(tree, chat), [reference], 'the same retained reference')
  props.integrating = { taskId: 'M2.1', step: 'check' }
  pane.update()
  props.integrating = null
  props.task = REVIEW_CHAT({ integration: { outcome: 'check-failed', text: 'Check failed.', detail: 'exit 1', at: 3 } })
  tree = pane.update()
  assert.deepEqual(providersOf(tree, chat), [reference])
  props.task = REVIEW_CHAT({ status: 'in_progress' })
  tree = pane.update()
  assert.equal(approveButtonOf(tree), undefined, 'feedback sent elsewhere: the button disappears live')
  assert.deepEqual(providersOf(tree, chat), [reference])
  assert.deepEqual(sessions.retained.map(entry => entry.target), ['sess-a'], 'never a new retain')
  assert.deepEqual(sessions.released, [])
})

test('chat approve: the stale-confirmation code has English copy', () => {
  const key = 'error.integration-confirmation-required'
  assert.equal(hooks.copy[key], 'The merge details changed. Review the confirmation again.')
})

test('chat approve: after a failed merge outcome the pane points to Approve without merging in the task details', async () => {
  const opened = []
  for (const outcome of ['conflict', 'check-failed', 'blocked']) {
    const { pane } = await approvePane({
      task: REVIEW_CHAT({ integration: { outcome, text: 'Not merged.', at: 1 } }),
      onOpenTask: (id) => opened.push(id),
    })
    const tree = pane.committed
    assert.match(textOf(tree), /Approve without merging is in the task details\./, outcome)
    assert.equal(walk(tree).some(node => node.type === 'button' && textOf(node) === 'Approve without merging'), false, 'not offered in the pane itself')
    buttonIn(tree, 'Open task details').props.onClick()
  }
  assert.deepEqual(opened, ['M2.1', 'M2.1', 'M2.1'])
  // No hint without a failed outcome, after a merge, or while a run is going.
  const plain = await approvePane({ onOpenTask() {} })
  assert.doesNotMatch(textOf(plain.pane.committed), /task details/)
  plain.props.integrating = { taskId: 'M2.1', step: 'rebase' }
  plain.props.task = REVIEW_CHAT({ integration: { outcome: 'conflict', text: 'x', at: 1 } })
  assert.doesNotMatch(textOf(plain.pane.update()), /task details/)
})

test('chat approve on the board: Open task details closes the chat and opens the task drawer', () => {
  const t = hooks.t
  hooks.clear()
  const store = hooks.pickedStore('p1')
  const view = { ...CHAT_VIEW, milestones: [{ ...CHAT_VIEW.milestones[0], tasks: [REVIEW_CHAT({ integration: { outcome: 'conflict', text: 'x', at: 1 } }), CHAT_VIEW.milestones[0].tasks[1]] }] }
  hooks.seedView(store, view)
  const { chat } = chatHost(fakeSessions())
  const { render, harness } = chatBoardHarness({ store, projects: [], onSelectProject() {}, t, chat, openSession: async () => ({ ok: true }) })
  try {
    walk(render()).find(node => node.type?.name === 'KanbanColumn').props.onChat('M2.1')
    const pane = walk(render()).find(node => node.type === hooks.taskChatPane)
    pane.props.onOpenTask('M2.1')
    const tree = render()
    assert.equal(walk(tree).some(node => node.type === hooks.taskChatPane), false, 'the chat closes')
    assert.equal(walk(tree).find(node => node.type?.name === 'KanbanDrawer')?.props.card.task.id, 'M2.1', 'the drawer opens on the task')
  } finally {
    harness.unmount()
    hooks.clear()
  }
})

test('chat approve: while in flight the accessible name follows the visible Approving… label', async () => {
  const { pane, answerWith } = await approvePane()
  answerWith(() => new Promise(() => {}))
  approveButtonOf(pane.committed).props.onClick()
  buttonIn(pane.update(), 'Approve and merge').props.onClick()
  const busy = approveButtonOf(pane.update())
  assert.equal(textOf(busy), 'Approving…')
  assert.equal(busy.props['aria-label'], 'Approving… M2.1', 'the name contains the visible text and the task id')
})

test('chat approve: focus on Approve or Cancel moves to the pane close button when the task leaves review', async () => {
  const saved = globalThis.document.activeElement
  try {
    for (const where of ['approve', 'cancel']) {
      const { pane, props } = await approvePane()
      const focused = []
      const closeButton = walk(pane.committed).find(node => node.type === 'button' && node.props?.['aria-label'] === 'Close chat')
      closeButton.props.ref.current = { focus: () => focused.push('close') }
      const button = approveButtonOf(pane.committed)
      const approveNode = { focus: () => focused.push('approve') }
      button.props.ref.current = approveNode
      if (where === 'approve') {
        globalThis.document.activeElement = approveNode
      } else {
        button.props.onClick()
        const tree = pane.update()
        const holder = walk(tree).find(node => node.props?.className === 'rb-kb-chatapprove')
        const cancelNode = { focus() {} }
        holder.props.ref.current = { contains: node => node === cancelNode }
        globalThis.document.activeElement = cancelNode
      }
      props.task = REVIEW_CHAT({ status: 'in_progress' })
      pane.update()
      assert.deepEqual(focused, ['close'], `${where}: focus goes to the close button, not <body>`)
    }
    // Focus elsewhere is left alone.
    const { pane, props } = await approvePane()
    const focused = []
    walk(pane.committed).find(node => node.type === 'button' && node.props?.['aria-label'] === 'Close chat').props.ref.current = { focus: () => focused.push('close') }
    approveButtonOf(pane.committed).props.ref.current = { focus() {} }
    globalThis.document.activeElement = { focus() {} }
    props.task = REVIEW_CHAT({ status: 'done' })
    pane.update()
    assert.deepEqual(focused, [])
  } finally {
    if (saved === undefined) delete globalThis.document.activeElement
    else globalThis.document.activeElement = saved
  }
})

test('chat approve: an old request error clears when the task leaves review or a new run or outcome arrives', async () => {
  const failing = async () => { throw Object.assign(new Error('x'), { code: 'integration-running' }) }
  const errorIn = tree => walk(tree).find(node => node.props?.role === 'alert' && node.props?.className?.includes('rb-notice-error'))
  const fail = async (ctx) => {
    ctx.answerWith(failing)
    approveButtonOf(ctx.pane.committed).props.onClick()
    buttonIn(ctx.pane.update(), 'Approve and merge').props.onClick()
    await tick()
    assert.ok(errorIn(ctx.pane.update()), 'the error shows first')
  }
  // A new run of this task.
  let ctx = await approvePane()
  await fail(ctx)
  ctx.props.integrating = { taskId: 'M2.1', step: 'preflight' }
  assert.equal(errorIn(ctx.pane.update()), undefined, 'a new run clears it')
  // A new outcome.
  ctx = await approvePane()
  await fail(ctx)
  ctx.props.task = REVIEW_CHAT({ integration: { outcome: 'conflict', text: 'x', at: 5 } })
  assert.equal(errorIn(ctx.pane.update()), undefined, 'a new outcome clears it')
  // Leaving review.
  ctx = await approvePane()
  await fail(ctx)
  ctx.props.task = REVIEW_CHAT({ status: 'in_progress' })
  assert.equal(errorIn(ctx.pane.update()), undefined, 'leaving review clears it')
  // An unrelated re-render keeps it.
  ctx = await approvePane()
  await fail(ctx)
  ctx.props.task = REVIEW_CHAT({ title: 'Renamed' })
  assert.ok(errorIn(ctx.pane.update()), 'an unrelated update keeps it')
})

test('chat approve: a confirmation open when the task leaves review closes with it', async () => {
  const { pane, props } = await approvePane()
  approveButtonOf(pane.committed).props.onClick()
  assert.ok(confirmOf(pane.update()))
  props.task = REVIEW_CHAT({ status: 'done' })
  const tree = pane.update()
  assert.equal(confirmOf(tree), undefined)
  assert.equal(approveButtonOf(tree), undefined)
  props.task = REVIEW_CHAT()
  assert.equal(confirmOf(pane.update()), undefined, 'it does not pop back')
})

test('chat approve: the pane offers no feedback box or revision UI', async () => {
  const { pane } = await approvePane()
  approveButtonOf(pane.committed).props.onClick()
  const tree = pane.update()
  assert.equal(walk(tree).some(node => node.type === 'textarea'), false)
  assert.doesNotMatch(textOf(tree), /Send feedback|Revisions?/)
})

test('chat approve on the board: the pane gets the drawer’s approve handler, project and integration', () => {
  const t = hooks.t
  hooks.clear()
  const store = hooks.pickedStore('p1')
  const view = { ...CHAT_VIEW, integrating: { taskId: 'M9.9', step: 'merge' }, milestones: [{ ...CHAT_VIEW.milestones[0], tasks: [REVIEW_CHAT(), CHAT_VIEW.milestones[0].tasks[1]] }] }
  hooks.seedView(store, view)
  const { chat } = chatHost(fakeSessions())
  for (const compact of [false, true]) {
    const { render, harness } = chatBoardHarness({ store, projects: [], compact, onOpenFull() {}, t, chat, openSession: async () => ({ ok: true }) })
    try {
      walk(render()).find(node => node.type?.name === 'KanbanColumn').props.onChat('M2.1')
      const pane = walk(render()).find(node => node.type === hooks.taskChatPane)
      assert.equal(typeof pane.props.onApprove, 'function')
      assert.deepEqual(pane.props.project, view.project)
      assert.deepEqual(pane.props.integrating, view.integrating)
    } finally {
      harness.unmount()
    }
  }
  hooks.clear()
})

test('chat approve: copy exists in English copy', () => {
  for (const key of ['chat.approveMerge', 'chat.approveMergeLabel', 'chat.approveLabel']) {
    assert.equal(typeof hooks.copy[key], 'string', key)
  }
})

/* ── the chat-pane reserve leaves the Subagent configuration dialog alone ── */

/**
 * The board-root child rules (`<root compound>><child compound>{…}`) from the
 * shipped CSS, with a tiny matcher for class, tag and `:not(...)` compounds.
 */
function childRules(css) {
  const rules = []
  for (const match of css.matchAll(/([^{}]*\.rb-kb-chatopen[^{}>]*)>([^{}\s,]+)\{([^}]*)\}/g)) {
    rules.push({ parent: match[1].replace(/^.*(@media[^{]*\{)/, '').trim(), child: match[2].trim(), body: match[3], media: /@media[^{]*\{$/.test(css.slice(0, match.index).trimEnd().split('}').at(-1) + '{') })
  }
  return rules
}
function compoundMatches(compound, element) {
  const nots = [...compound.matchAll(/:not\(([^)]*)\)/g)].map(m => m[1])
  const rest = compound.replace(/:not\([^)]*\)/g, '')
  const simple = (part) => {
    const classes = [...part.matchAll(/\.([\w-]+)/g)].map(m => m[1])
    const tag = part.replace(/\.[\w-]+/g, '')
    return (tag === '' || tag === element.tag) && classes.every(name => element.classes.includes(name))
  }
  return simple(rest) && nots.every(part => !simple(part))
}
const elementOf = node => ({ tag: String(node.type), classes: String(node.props?.className ?? '').split(/\s+/).filter(Boolean) })

test('chat reserve CSS: the full-board pane rules skip the Subagent configuration dialog', () => {
  const rules = childRules(CSS).filter(rule => /margin-right|visibility:hidden/.test(rule.body))
  assert.ok(rules.length >= 2, 'the reserve and the narrow cover rules are found')
  const root = { tag: 'div', classes: ['rb-kb', 'rb-kb-chatopen'] }
  const dialog = { tag: 'dialog', classes: ['rb-kb-agents-dialog'] }
  const board = { tag: 'div', classes: ['rb-kb-board'] }
  for (const rule of rules) {
    const parentSelector = rule.parent.split(/[\s{]/).filter(Boolean).at(-1)
    assert.ok(compoundMatches(parentSelector, root), `${rule.parent} matches the open board`)
    assert.ok(compoundMatches(rule.child, board), `${rule.child} still reserves for the board`)
    assert.equal(compoundMatches(rule.child, dialog), false, `${rule.child}{${rule.body}} must not reach the dialog`)
  }
})

test('chat reserve: with the chat open, the opened agents dialog gets neither the reserve nor the narrow hiding', () => {
  const t = hooks.t
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, CHAT_VIEW)
  const { chat } = chatHost(fakeSessions())
  const { render, harness } = chatBoardHarness({ store, projects: [], onSelectProject() {}, t, chat, openSession: async () => ({ ok: true }) })
  try {
    walk(render()).find(node => node.type?.name === 'KanbanColumn').props.onChat('M2.1')
    let tree = render()
    tree = openAgentSettings(tree, render)
    // The Manage row lives inside the SettingsForm component: expand to click it.
    manageAgents(expandTree(render()), () => expandTree(render()))
    tree = render()
    assert.match(tree.props.className, /\brb-kb-chatopen\b/)
    const children = [tree.props.children].flat(Infinity).filter(node => node !== null && typeof node === 'object' && 'type' in node)
    const dialog = children.find(node => node.type === 'dialog')
    assert.ok(dialog, 'the dialog is a direct child of the board root')
    const root = elementOf(tree)
    const hits = childRules(CSS).filter(rule => /margin-right|visibility:hidden|display:none/.test(rule.body)
      && compoundMatches(rule.parent.split(/[\s{]/).filter(Boolean).at(-1), root) && compoundMatches(rule.child, elementOf(dialog)))
    assert.deepEqual(hits.map(rule => `${rule.parent}>${rule.child}{${rule.body}}`), [])
  } finally {
    harness.unmount()
    hooks.clear()
  }
})
