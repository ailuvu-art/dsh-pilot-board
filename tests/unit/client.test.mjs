/**
 * Unit tests: the browser half loads through the module loader, registers the
 * `roadmap-board` tab, its body/title slots and the `roadmapBoard` locale, and
 * keeps the bundle within the SPEC §8 rules (tokens only, en/vi parity).
 *
 * The bundle is a plain script for the module loader (not an ES module), and it
 * reads its English and Vietnamese dictionaries out of its own source
 * (a client cannot load JSON assets). Loading it here the same way the page
 * does makes the dictionary extraction part of the test.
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
const stubReact = { Fragment: Symbol('Fragment'), createElement }
for (const name of hookNames) {
  stubReact[name] = {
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
assert.equal(registered.id, 'dsh-roadmap-board')

const face = registered.factory((specifier) => {
  if (specifier === 'react') return stubReact
  // Any other module-table word is optional to the bundle and must be guarded.
  throw new Error(`unexpected module request: ${specifier}`)
})

/* ── helpers over the rendered element tree ───────────────────────────────── */

const CSS = read('client.js')
const locales = {
  en: JSON.parse(read('locale/en.json')),
  vi: JSON.parse(read('locale/vi.json')),
}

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
  if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}), depth + 1)
  return textOf(node.props?.children, depth + 1)
}

/** The dictionary a registered locale answers with. */
function dictFor(registrations, locale) {
  const entry = registrations.find(call => call.ns === 'roadmapBoard')
  assert.ok(entry !== undefined, 'roadmapBoard copy is registered')
  return entry.dicts[locale]
}

/** A `t` bound to one locale (the locale service's `{name}` interpolation). */
function translate(dict) {
  return (key, params) => {
    const template = dict[key]
    assert.notEqual(template, undefined, `missing copy key ${key}`)
    if (params === undefined) return template
    return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
  }
}

/* ── the face ─────────────────────────────────────────────────────────────── */

test('the face exports apply, inject, and the test hooks, at module level', () => {
  // `apply`/`inject` are what the module system acts on; `testHooks` is an inert helper.
  assert.deepEqual(Object.keys(face).sort(), ['apply', 'inject', 'testHooks'])
  assert.equal(typeof face.apply, 'function')
  assert.equal(typeof face.testHooks().renderSnapshot, 'function')
  // uiWorkspace is NOT injected: a missing service would hold activation.
  assert.deepEqual(face.inject, ['slots', 'locale', 'sidebarRightTabs'])
})

test('apply registers the tab type, both slots, and the locale', () => {
  const tabs = []
  const slots = []
  const locales = []
  const effects = []
  const opened = []
  const ctx = {
    effect(fn, label) {
      effects.push(label)
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    locale: {
      register(ns, dicts) {
        locales.push({ ns, dicts })
        return () => {}
      },
      bind(ns) {
        return (key) => `${ns}:${key}`
      },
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

  // Tab type: unique id, the road map kind, a guide entry, a translated title.
  assert.equal(tabs.length, 1)
  const tab = tabs[0]
  assert.equal(tab.id, 'dsh-roadmap-board')
  assert.equal(tab.kind, 'roadmap-board')
  assert.equal(tab.priority, 'extension')
  assert.equal(tab.keepMounted, true)
  assert.equal(tab.title(''), 'roadmapBoard:tab.title')
  assert.equal(tab.guide.length, 1)
  assert.equal(tab.guide[0].title(), 'roadmapBoard:tab.guide')
  assert.equal(tab.guide[0].description(), 'roadmapBoard:tab.guideDescription')

  // Locale: one namespace, en + vi only, the same key sets.
  assert.equal(locales.length, 1)
  assert.equal(locales[0].ns, 'roadmapBoard')
  assert.deepEqual(Object.keys(locales[0].dicts).sort(), ['en', 'vi'])
  assert.deepEqual(Object.keys(locales[0].dicts.en).sort(), Object.keys(locales[0].dicts.vi).sort())
  assert.equal(locales[0].dicts.en['tab.title'], 'Roadmap')
  assert.equal(locales[0].dicts.vi['tab.title'], 'Lộ trình')

  // Slots: the body and the live title, both keyed by the tab id.
  assert.deepEqual(slots.map(slot => slot.name), ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title'])
  for (const slot of slots) {
    assert.equal(slot.key, 'dsh-roadmap-board')
    assert.equal(slot.locale, 'roadmapBoard')
    assert.equal(typeof slot.component, 'function')
  }

  // Every registration rides an effect so an unload removes it.
  assert.ok(effects.includes('roadmap-board: tab type'))
  assert.ok(effects.includes('roadmap-board: copy'))

  // A stylesheet is injected once, token-coloured only.
  assert.equal(created.length, 1)
  assert.match(STYLE.textContent, /--dsw-alias-label-primary/)
  for (const literal of ['#', 'rgb(', 'hsl(']) {
    assert.equal(/var\(--dsw-alias-[a-z0-9-]+\)/.test(STYLE.textContent), true, `${literal}: tokens present`)
  }

  // The body renders while the first frame is pending (no Host round-trip yet).
  const body = slots[0].component({ sessionId: 's1' })
  const bodyText = textOf(body)
  assert.match(bodyText, /roadmapBoard:tab.title|roadmapBoard:loading/)
  assert.equal(streams.length, 0, 'no stream before the mount effect runs')

  // The title follows the 't' binding the locale gave apply().
  const title = slots[1].component({ sessionId: 's1' })
  assert.match(textOf(title), /roadmapBoard:tab.title/)

  // Claimant navigation is only called through the lazily resolved service.
  assert.deepEqual(opened, [])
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
    locale: { register: () => () => {}, bind: () => (key) => key },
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

/** The TaskCard of the first milestone of a CLAIMANT_VIEW board, rendered open. */
function claimantCard(slots, sessionId) {
  face.testHooks().renderSnapshot(CLAIMANT_VIEW, (key) => key, sessionId)
  const row = findComponent(slots[0].component({ sessionId }), 'MilestoneRow')
  assert.ok(row !== undefined, 'the milestone row renders')
  const card = findComponent(row.type({ ...row.props, open: true }), 'TaskCard')
  assert.ok(card !== undefined, 'the task card renders when the milestone is open')
  return card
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
  assert.equal(slots.length, 2, 'both slots register without the optional service')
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
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: {
      inject: (name, callback) => { callback(); return () => {} },
      register: (options, component) => { slots.push({ ...options, component }); return () => {} },
    },
  }
  assert.doesNotThrow(() => face.apply(ctx))
  assert.equal(slots.length, 2)
  assert.doesNotThrow(() => slots[0].component({ sessionId: 's-shell' }))
})

/* ── copy ─────────────────────────────────────────────────────────────────── */

test('locale/en.json and locale/vi.json carry identical key sets', () => {
  const enKeys = Object.keys(locales.en).sort()
  const viKeys = Object.keys(locales.vi).sort()
  assert.deepEqual(viKeys, enKeys)
  for (const key of enKeys) {
    if (key === 'meta') continue // directory metadata, checked below
    assert.equal(typeof locales.en[key], 'string', `en.${key}`)
    assert.equal(typeof locales.vi[key], 'string', `vi.${key}`)
    assert.notEqual(locales.en[key].trim(), '', `en.${key} is empty`)
    assert.notEqual(locales.vi[key].trim(), '', `vi.${key} is empty`)
  }
  // Directory metadata for the plugin manager, not a runtime key.
  for (const locale of ['en', 'vi']) {
    assert.equal(typeof locales[locale].meta?.title, 'string')
    assert.ok(String(locales[locale].meta?.title).length > 0)
  }
})

test('the en/vi placeholders match key by key', () => {
  const placeholders = (value) => [...String(value).matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
  for (const key of Object.keys(locales.en)) {
    if (key.startsWith('meta.')) continue
    assert.deepEqual(placeholders(locales.vi[key]), placeholders(locales.en[key]), key)
  }
})

test('locale files match the dictionaries the bundle ships', () => {
  // Inline dictionaries (dsh-working-note shape) vs the JSON copies: the test
  // imports the bundle's own `enDict`/`viDict` through its loader stub.
  const registeredCopy = []
  const ctx = {
    effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    locale: {
      register: (ns, dicts) => { registeredCopy.push(dicts); return () => {} },
      bind: () => (key) => key,
    },
    sidebarRightTabs: { register: () => () => {} },
    slots: { inject: (name, callback) => { callback(); return () => {} }, register: () => () => {} },
  }
  loadFresh().apply(ctx)
  assert.equal(registeredCopy.length, 1)
  for (const locale of ['en', 'vi']) {
    const fromJson = Object.fromEntries(Object.entries(locales[locale]).filter(([key]) => key !== 'meta'))
    assert.deepEqual(registeredCopy[0][locale], fromJson, locale)
  }
})

/** Load another copy of the bundle (same global stubs) and return its face. */
function loadFresh() {
  let entry
  globalThis.window = { __ModuleLoader__: { load: (value) => { entry = value } } }
  new Function(clientSource)()
  return entry.factory((specifier) => {
    if (specifier === 'react') return stubReact
    throw new Error(`unexpected module request: ${specifier}`)
  })
}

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
  // dsh-working-note shape: `const DICT = { en: enDict(), vi: viDict() }`.
  assert.match(clientSource, /const DICT = \{ en: enDict\(\)/, 'inline dictionaries')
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
    assert.equal(translate(locales.en)('error.unknown', { code: outcome.error.code }), 'Something went wrong (unsupported-media-type).')
  } finally {
    globalThis.fetch = defaultFetch
  }
  hooksNow.reset()
})

/* ── helpers and the rendered board ───────────────────────────────────────── */

const t = translate(locales.en)
const hooks = face.testHooks()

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

  // Newest first, one milestone optional.
  assert.deepEqual(hooks.projectTimeline(index, '').map(row => row.event.seq), [9, 8, 7, 6, 5, 4, 3, 2, 1])
  assert.deepEqual(hooks.projectTimeline(index, 'M2').map(row => row.event.seq), [])
  assert.deepEqual(hooks.projectTimeline(index, 'M1').map(row => row.event.seq), [8, 7, 6, 5, 4, 3, 2, 1])

  // Release / Reopen follow SPEC §5.
  assert.deepEqual(hooks.actionsAllowed('todo'), [])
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

test('the board renders a full BoardView without throwing, in every locale', () => {
  for (const locale of ['en', 'vi']) {
    const count = hooks.renderSnapshot(VIEW, translate(locales[locale]))
    assert.ok(count > 40, `${locale}: rendered ${count} elements`)
  }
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
      held.push({ entry, resolve: (response) => resolve(respond(answer)) })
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
    locale: { register: () => () => {}, bind: () => (key) => key },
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
  const row = findComponent(slots[0].component({ sessionId: 's-get' }), 'MilestoneRow')
  const card = findComponent(row.type({ ...row.props, open: true }), 'TaskCard')
  const result = await card.props.handlers.openSession('sess-claimant-1')
  assert.deepEqual(result, { ok: false, code: 'no-workspace' })
  face.testHooks().reset('s-get')
})

/* ── 5. locale collision still translates ─────────────────────────────────── */

test('a locale collision still yields bound translations', () => {
  const slots = []
  const registered = []
  const ctx = {
    effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    locale: {
      register: () => { throw new Error('locale namespace "roadmapBoard" already has locale "en"') },
      bind: (ns) => {
        registered.push(ns)
        return (key) => `bound:${key}`
      },
    },
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (name, callback) => { callback(); return () => {} },
      register: (options, component) => { slots.push({ ...options, component }); return () => {} },
    },
  }
  face.apply(ctx)
  // The collision is swallowed, but the binding is real (not a key echo).
  assert.deepEqual(registered, ['roadmapBoard'], 'bind() is called even after the collision')
  const title = slots[1].component({ sessionId: 's-locale' })
  assert.match(textOf(title), /bound:tab\.title/)
  face.testHooks().reset('s-locale')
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
 * through renderSnapshot with `capabilities`, in `dict`'s language.
 */
function startCard(taskId, {
  capabilities = { start: true }, claimSessionId, dict = locales.en, sessionId = 'render-session',
  view = startView(claimSessionId), picked = null,
} = {}) {
  const tr = translate(dict)
  const slots = applyWith({ locale: { register: () => () => {}, bind: () => tr } })
  hooks.renderSnapshot(view, tr, sessionId, null, undefined, capabilities)
  let board = slots[0].component({ sessionId })
  if (picked !== null) {
    // The header picked another store: seed it, then open the board on it.
    hooks.seedView(hooks.pickedStore(picked.projectId), picked.view)
    board = hooks.board({ sessionId, openSession: (id) => id, t: tr, initialProjectId: picked.projectId })
  }
  const row = findComponent(board, 'MilestoneRow')
  assert.ok(row !== undefined, 'the milestone row renders')
  const card = walk(row.type({ ...row.props, open: true })).find(node => node.type?.name === 'TaskCard' && node.props.task.id === taskId)
  assert.ok(card !== undefined, `the ${taskId} card renders`)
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
  const tr = translate(locales.en)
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

test('the vi board labels the controls in Vietnamese', () => {
  const tree = startCard('M1.1', { dict: locales.vi })
  assert.ok(buttonNamed(tree, 'Bắt đầu') !== undefined)
  assert.ok(buttonNamed(tree, 'Nhận tại đây') !== undefined)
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
    for (const locale of ['en', 'vi']) assert.equal(typeof locales[locale][`error.${code}`], 'string', `${locale} error.${code}`)
  }
  assert.equal(locales.en['error.start-failed'], 'Starting failed; any created worktree or session was kept.')
  assert.equal(locales.vi['error.start-failed'], 'Bắt đầu thất bại; worktree hoặc phiên đã tạo vẫn được giữ.')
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
  const tr = translate(locales.en)
  const slots = applyWith({
    locale: { register: () => () => {}, bind: () => tr },
    get: (name) => (name === 'uiWorkspace' ? { openSession: (target) => { opened.push(target) } } : undefined),
  })
  hooks.renderSnapshot(startView(), tr, 'render-session', null, undefined, { start: true })
  const row = findComponent(slots[0].component({ sessionId: 'render-session' }), 'MilestoneRow')
  const card = walk(row.type({ ...row.props, open: true })).find(node => node.type?.name === 'TaskCard' && node.props.task.id === 'M1.1')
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

const openQuestion = { id: 'q/a ?#', taskId: 'M1.1', sessionId: 's-agent', text: 'Which option?', at: 1, reply: null }
const savedQuestion = (status, acknowledgment) => ({
  ...openQuestion, reply: { text: 'Option A', status, messageId: 'message', reason: status === 'failed' ? 'Session unavailable' : null },
  ...(acknowledgment ? { acknowledgment: { text: acknowledgment, at: 2 } } : {}),
})
const jsonResponse = (body) => ({ ok: true, json: async () => body })

function attentionTree(questions, index = new Map()) {
  const t = translate(locales.en)
  const board = hooks.board({ sessionId: 's-attention-render', t })
  hooks.seedView(hooks.store('s-attention-render'), startView())
  const section = findComponent(board, 'AttentionSection')
  assert.ok(section, 'the board includes an attention section')
  return hooks.attentionContent({ t, index, state: { questions, drafts: new Map(), pending: new Set(), errors: new Map(), loadError: null }, controls: {} })
}

test('attention shows each saved delivery state, with retry only on explicit failure', () => {
  const open = attentionTree([openQuestion])
  const field = walk(open).find((node) => node.type === 'textarea')
  assert.match(field?.props['aria-label'] ?? '', /M1\.1.*Which option/)
  assert.ok(buttonNamed(open, 'Send reply'))
  for (const [status, label] of [
    ['in_progress', /Delivery in progress/], ['failed', /Delivery failed/],
    ['uncertain', /Delivery uncertain/], ['delivered', /Delivered to the agent’s inbox/],
  ]) {
    const tree = attentionTree([savedQuestion(status)])
    assert.match(textOf(tree), /Option A/)
    assert.match(textOf(walk(tree).find((node) => node.props?.role === 'status')), label)
    assert.equal(!!buttonNamed(tree, 'Retry delivery'), status === 'failed')
    assert.equal(!!buttonNamed(tree, 'Check delivery'), ['in_progress', 'uncertain'].includes(status))
    assert.equal(!!walk(tree).find((node) => node.type === 'textarea'), false)
  }
  const acknowledged = textOf(attentionTree([savedQuestion('delivered', 'I will use option A.')] ))
  assert.match(acknowledged, /Acknowledgment: I will use option A\./)
})

test('a roadmap blocker uses its latest reason and has no attention controls', () => {
  const task = { id: 'M1.2', title: 'Build', status: 'blocked', blockerReason: 'Awaiting approval', timeline: [
    { kind: 'note', text: 'Not the reason', seq: 54 },
  ] }
  const tree = attentionTree([], new Map([[task.id, task]]))
  assert.match(textOf(tree), /Blocker.*M1\.2.*Build.*Awaiting approval/)
  assert.doesNotMatch(textOf(tree), /Old reason|Not the reason/)
  assert.equal(buttonsOf(tree).length, 0)
  assert.equal(walk(tree).some((node) => node.type === 'textarea'), false)
})

test('attention scopes and encodes list, reply, check and retry and refreshes saved exchanges', async () => {
  const oldFetch = globalThis.fetch
  const calls = []
  let question = openQuestion
  globalThis.fetch = async (url, init) => {
    calls.push([url, init.method, init.body, init.credentials])
    if (url.endsWith('/reply')) return jsonResponse(question = savedQuestion('uncertain'))
    if (url.endsWith('/reconcile')) return jsonResponse(question = savedQuestion('failed'))
    if (url.endsWith('/retry')) return jsonResponse(question = savedQuestion('delivered'))
    return jsonResponse({ questions: [question] })
  }
  try {
    let state
    const controls = hooks.attention('p &/#', value => { state = value })
    await controls.refresh()
    controls.draft(openQuestion.id, 'Option A')
    await controls.submit(openQuestion.id, 'reply')
    assert.equal(state.questions[0].reply.status, 'uncertain')
    await controls.submit(openQuestion.id, 'reconcile')
    assert.equal(state.questions[0].reply.status, 'failed')
    await controls.submit(openQuestion.id, 'retry')
    assert.equal(state.questions[0].reply.status, 'delivered')
    const list = ['/api/roadmap-board/questions?projectId=p%20%26%2F%23', 'GET', undefined, 'same-origin']
    assert.deepEqual(calls, [list,
      ['/api/roadmap-board/questions/q%2Fa%20%3F%23/reply', 'POST', '{"projectId":"p &/#","text":"Option A"}', 'same-origin'], list,
      ['/api/roadmap-board/questions/q%2Fa%20%3F%23/reconcile', 'POST', '{"projectId":"p &/#"}', 'same-origin'], list,
      ['/api/roadmap-board/questions/q%2Fa%20%3F%23/retry', 'POST', '{"projectId":"p &/#"}', 'same-origin'], list,
    ])
  } finally { globalThis.fetch = oldFetch }
})

test('transport failure retains only the edited question draft and suppresses duplicate submits', async () => {
  const oldFetch = globalThis.fetch
  let rejectPost
  let posts = 0
  globalThis.fetch = async (_url, init) => {
    if (init.method === 'GET') return jsonResponse({ questions: [openQuestion] })
    posts++
    return new Promise((_resolve, reject) => { rejectPost = reject })
  }
  try {
    let state
    const controls = hooks.attention('p1', value => { state = value })
    await controls.refresh()
    controls.draft(openQuestion.id, 'Keep this')
    const post = controls.submit(openQuestion.id, 'reply')
    assert.equal(state.pending.has(openQuestion.id), true)
    await controls.submit(openQuestion.id, 'reply')
    assert.equal(posts, 1)
    rejectPost(new Error('lost connection'))
    await post
    assert.equal(state.drafts.get(openQuestion.id), 'Keep this')
    assert.equal(state.drafts.has('other'), false)
    assert.equal(state.errors.get(openQuestion.id)?.code, 'network')
    assert.equal(state.pending.has(openQuestion.id), false)
  } finally { globalThis.fetch = oldFetch }
})

test('switching projects ignores stale question-list and mutation results', async () => {
  const oldFetch = globalThis.fetch
  const pending = []
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('projectId=p2')) return jsonResponse({ questions: [{ ...openQuestion, id: 'only-p2' }] })
    if (url.endsWith('projectId=p1') && pending.length === 0) return jsonResponse({ questions: [openQuestion] })
    return new Promise(resolve => { pending.push({ resolve, method: init.method }) })
  }
  try {
    let state
    const first = hooks.attention('p1', value => { state = value })
    await first.refresh()
    first.draft(openQuestion.id, 'Old answer')
    const post = first.submit(openQuestion.id, 'reply')
    first.dispose()
    const second = hooks.attention('p2', value => { state = value })
    await second.refresh()
    pending[0].resolve(jsonResponse(savedQuestion('failed')))
    await post
    assert.deepEqual(state.questions.map(q => q.id), ['only-p2'])
    const third = hooks.attention('p3', value => { state = value })
    const list = third.refresh()
    const duplicate = third.refresh()
    assert.deepEqual(pending.map(item => item.method), ['POST', 'GET'])
    third.dispose()
    pending[1].resolve(jsonResponse({ questions: [openQuestion] }))
    await Promise.all([list, duplicate])
    assert.deepEqual(state.questions.map(q => q.id), ['only-p2'])
  } finally { globalThis.fetch = oldFetch }
})

test('an attention send cancels a stalled list before posting', async () => {
  const oldFetch = globalThis.fetch
  let lists = 0
  let stalledSignal
  let posts = 0
  globalThis.fetch = async (_url, init) => {
    if (init.method === 'POST') {
      posts++
      return jsonResponse(savedQuestion('delivered'))
    }
    if (++lists === 2) {
      stalledSignal = init.signal
      return new Promise(() => {})
    }
    return jsonResponse({ questions: [lists === 1 ? openQuestion : savedQuestion('delivered')] })
  }
  try {
    const controls = hooks.attention('p1', () => {}, 20)
    await controls.refresh()
    controls.draft(openQuestion.id, 'Option A')
    const list = controls.refresh()
    const send = controls.submit(openQuestion.id, 'reply')
    assert.equal(stalledSignal?.aborted, true)
    assert.equal(posts, 1)
    await Promise.all([send, list])
  } finally { globalThis.fetch = oldFetch }
})

test('a timed-out POST reconciles via GET without resending and a later saved result clears its alert', async () => {
  const oldFetch = globalThis.fetch
  let posts = 0
  let lists = 0
  let result = openQuestion
  globalThis.fetch = async (_url, init) => {
    if (init.method === 'POST') {
      posts++
      return new Promise(() => {})
    }
    lists++
    return jsonResponse({ questions: [result] })
  }
  try {
    let state
    const controls = hooks.attention('p1', value => { state = value }, 10)
    await controls.refresh()
    controls.draft(openQuestion.id, 'Option A')
    const response = await Promise.race([controls.submit(openQuestion.id, 'reply').then(() => 'reconciled'), new Promise(resolve => setTimeout(() => resolve('stalled'), 100))])
    assert.equal(response, 'reconciled')
    assert.equal(lists, 2)
    assert.equal(state.pending.size, 0)
    assert.ok(state.errors.has(openQuestion.id))
    assert.equal(state.drafts.get(openQuestion.id), 'Option A')
    result = savedQuestion('delivered')
    await controls.refresh()
    assert.equal(posts, 1)
    assert.equal(state.questions[0].reply.status, 'delivered')
    assert.equal(state.errors.has(openQuestion.id), false)
    assert.equal(state.drafts.has(openQuestion.id), false)
  } finally { globalThis.fetch = oldFetch }
})

test('attention can refresh again after a stalled GET', async () => {
  const oldFetch = globalThis.fetch
  let gets = 0
  globalThis.fetch = async () => ++gets === 1 ? new Promise(() => {}) : jsonResponse({ questions: [openQuestion] })
  try {
    let state
    const controls = hooks.attention('p1', value => { state = value }, 10)
    const result = await Promise.race([controls.refresh().then(() => 'bounded'), new Promise(resolve => setTimeout(() => resolve('stalled'), 100))])
    assert.equal(result, 'bounded')
    assert.ok(state.loadError)
    await controls.refresh()
    assert.equal(state.loadError, null)
    assert.equal(state.questions[0].id, openQuestion.id)
  } finally { globalThis.fetch = oldFetch }
})

test('acknowledgment updates its own persistent polite live region', () => {
  for (const acknowledgment of [undefined, 'I will use option A.']) {
    const tree = attentionTree([savedQuestion('delivered', acknowledgment)])
    const region = walk(tree).find(node => node.props?.['aria-live'] === 'polite')
    assert.ok(region, 'live region exists before the acknowledgment arrives')
    assert.equal(textOf(region), acknowledgment ? `Acknowledgment: ${acknowledgment}` : '')
    assert.doesNotMatch(textOf(region), /Delivered/)
  }
})

test('a different concurrently saved reply preserves a recoverable unsent draft even after retry', async () => {
  const oldFetch = globalThis.fetch
  let result = openQuestion
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('/reply')) {
      result = savedQuestion('failed')
      throw new Error('connection lost')
    }
    if (url.endsWith('/retry')) return jsonResponse(result = savedQuestion('delivered'))
    return jsonResponse({ questions: [result] })
  }
  try {
    let state
    const controls = hooks.attention('p1', value => { state = value })
    await controls.refresh()
    controls.draft(openQuestion.id, 'My different answer')
    await controls.submit(openQuestion.id, 'reply')
    assert.equal(state.drafts.get(openQuestion.id), 'My different answer')
    assert.equal(state.errors.get(openQuestion.id)?.code, 'reply-conflict')
    await controls.submit(openQuestion.id, 'retry')
    const tree = hooks.attentionContent({ index: new Map(), t: translate(locales.en), state, controls })
    const preserved = walk(tree).find(node => node.type === 'textarea' && node.props.readOnly)
    assert.equal(preserved?.props.value, 'My different answer')
    assert.match(textOf(tree), /Saved reply: Option A/)
    assert.equal(buttonNamed(tree, 'Send reply'), undefined)
  } finally { globalThis.fetch = oldFetch }
})

/* ── M3.3: compare and review revisions ──────────────────────────────────── */

const SPEC1 = '11111111-1111-4111-8111-111111111111'
const PLAN1 = '22222222-2222-4222-8222-222222222222'
const PLAN2 = '33333333-3333-4333-8333-333333333333'
const undecided = (id) => ({ revisionId: id, projectId: 'p', taskId: 'M1.1', version: 0, current: null, history: [] })
const decidedView = (id, entries) => ({ revisionId: id, projectId: 'p', taskId: 'M1.1', version: entries.length, current: entries.at(-1), history: entries })
const summary = (id, type, version, decision = undecided(id)) => ({
  id, projectId: 'p', taskId: 'M1.1', type, author: 'session-agent-123456789', number: version, at: 1_700_000_000_000 + version, version, length: 10, decision,
})
const revisionState = (patch = {}) => ({ ...hooks.emptyRevisions(), ...patch })
/** Render nested function components too (hooks are stubs), so `walk` sees their elements. */
const deep = (node, depth = 0) => {
  if (Array.isArray(node)) return node.map(child => deep(child, depth))
  if (node === null || typeof node !== 'object' || !('type' in node) || depth > 40) return node
  if (typeof node.type === 'function') return deep(node.type(node.props ?? {}), depth + 1)
  return { ...node, props: { ...node.props, children: deep(node.props?.children, depth + 1) } }
}

test('lineDiff marks removed, added and unchanged lines in order', () => {
  assert.deepEqual(hooks.lineDiff('a\nb\nc', 'a\nB\nc\nd'), [
    { kind: 'same', text: 'a' }, { kind: 'del', text: 'b' }, { kind: 'add', text: 'B' }, { kind: 'same', text: 'c' }, { kind: 'add', text: 'd' },
  ])
  assert.deepEqual(hooks.lineDiff('x\ny', 'x\ny'), [{ kind: 'same', text: 'x' }, { kind: 'same', text: 'y' }])
  assert.deepEqual(hooks.lineDiff('', 'new'), [{ kind: 'del', text: '' }, { kind: 'add', text: 'new' }])
  const big = Array.from({ length: 2100 }, (_, i) => `l${i}`).join('\n')
  const other = Array.from({ length: 2100 }, (_, i) => `m${i}`).join('\n')
  assert.equal(hooks.lineDiff(big, other), null, 'too many line pairs')
  assert.equal(hooks.lineDiff(`${big}\nend`, `${big}\nEND`).filter(op => op.kind !== 'same').length, 2, 'a shared prefix is not counted')
})

test('revisionGroups keeps one task, spec before plan, in listed order', () => {
  const list = [summary(PLAN1, 'plan', 1), summary(PLAN2, 'plan', 2), summary(SPEC1, 'spec', 1), { ...summary('x', 'plan', 1), taskId: 'M1.2' }, { ...summary('y', 'draft', 1) }]
  const groups = hooks.revisionGroups(list, 'M1.1')
  assert.deepEqual(groups.map(group => [group.type, group.rows.map(row => row.id)]), [['spec', [SPEC1]], ['plan', [PLAN1, PLAN2]]])
  assert.deepEqual(hooks.revisionGroups(undefined, 'M1.1'), [])
})

test('the revision controller lists, loads, and decides with the version its row showed', async () => {
  const oldFetch = globalThis.fetch
  const calls = []
  let list = [summary(SPEC1, 'spec', 1), summary(PLAN1, 'plan', 1), summary(PLAN2, 'plan', 2)]
  globalThis.fetch = async (url, init) => {
    calls.push([url, init.method, init.body])
    if (url.endsWith('/decision')) {
      const body = JSON.parse(init.body)
      const id = url.split('/').at(-2)
      const view = decidedView(id, [{ version: 1, decision: body.decision, reason: body.reason ?? null, actor: 'human', at: 5 }])
      list = list.map(row => row.id === id ? { ...row, decision: view } : row)
      return jsonResponse(view)
    }
    const id = url.split('/').at(-1)
    if (id === 'revisions') return jsonResponse({ revisions: list })
    return jsonResponse({ id, content: `# ${id}` })
  }
  try {
    let state
    const controls = hooks.revisions('p &/#', value => { state = value })
    await controls.refresh()
    assert.equal(state.list.length, 3)
    await controls.load(PLAN1)
    await controls.load(PLAN1)
    assert.equal(state.contents.get(PLAN1).content, `# ${PLAN1}`)
    await controls.decide(SPEC1, 'approve')
    // A change request without a reason sends nothing.
    await controls.decide(PLAN1, 'request-changes')
    controls.draft(PLAN1, '  ')
    await controls.decide(PLAN1, 'request-changes')
    controls.draft(PLAN1, 'Split step 2.')
    await controls.decide(PLAN1, 'request-changes')
    assert.equal(state.drafts.has(PLAN1), false, 'a saved reason clears its draft')
    assert.equal(state.decided.get(PLAN1), 'request-changes')
    const base = '/api/roadmap-board/projects/p%20%26%2F%23/revisions'
    assert.deepEqual(calls, [
      [base, 'GET', undefined],
      [`${base}/${PLAN1}`, 'GET', undefined],
      [`${base}/${SPEC1}/decision`, 'POST', '{"decision":"approve","expectedVersion":0}'],
      [base, 'GET', undefined],
      [`${base}/${PLAN1}/decision`, 'POST', '{"decision":"request-changes","reason":"Split step 2.","expectedVersion":0}'],
      [base, 'GET', undefined],
    ])
    assert.deepEqual(state.list.map(row => [row.id, row.decision.current?.decision ?? null, row.decision.current?.reason ?? null]), [
      [SPEC1, 'approve', null], [PLAN1, 'request-changes', 'Split step 2.'], [PLAN2, null, null],
    ])
    controls.dispose()
  } finally { globalThis.fetch = oldFetch }
})

test('a stale decision keeps the reason, shows the conflict, and re-reads the newer decision', async () => {
  const oldFetch = globalThis.fetch
  const newer = decidedView(PLAN2, [{ version: 1, decision: 'approve', reason: null, actor: 'human', at: 9 }])
  let reads = 0
  globalThis.fetch = async (url, init) => {
    if (init.method === 'POST') {
      return { ok: false, status: 409, statusText: 'Conflict', json: async () => ({ code: 'stale-decision', message: 'changed', currentVersion: 1 }) }
    }
    reads += 1
    return jsonResponse({ revisions: [summary(PLAN2, 'plan', 2, reads === 1 ? undecided(PLAN2) : newer)] })
  }
  try {
    let state
    const controls = hooks.revisions('p', value => { state = value })
    await controls.refresh()
    controls.draft(PLAN2, 'Old view reason')
    await controls.decide(PLAN2, 'request-changes')
    assert.equal(state.errors.get(PLAN2).code, 'stale-decision')
    assert.equal(state.drafts.get(PLAN2), 'Old view reason')
    assert.equal(state.list[0].decision.version, 1, 'the newer decision is shown')
    assert.equal(state.pending, null)
    const t = translate(locales.en)
    const tree = hooks.revisionRow({ row: state.list[0], expanded: true, onToggle() {}, state, controls, t })
    assert.match(textOf(tree), /The decision changed since you loaded it/)
    controls.dispose()
  } finally { globalThis.fetch = oldFetch }
})

test('an open revision shows its ID, content, decision history with reasons, and the decision form', () => {
  const t = translate(locales.en)
  const history = [
    { version: 1, decision: 'request-changes', reason: 'Split step 2.', actor: 'human', at: 1 },
    { version: 2, decision: 'approve', reason: null, actor: 'human', at: 2 },
  ]
  const row = summary(PLAN1, 'plan', 1, decidedView(PLAN1, history))
  const state = revisionState({ list: [row], contents: new Map([[PLAN1, { content: '# Steps\n<b>raw</b>' }]]) })
  const tree = deep(hooks.revisionRow({ row, expanded: true, onToggle() {}, state, controls: {}, t }))
  const text = textOf(tree)
  assert.match(text, /Plan v1/)
  assert.ok(text.includes(PLAN1), 'the full revision ID is shown')
  assert.match(text, /Approved/)
  assert.ok(text.indexOf('No reason given.') < text.indexOf('Split step 2.'), 'newest decision first')
  assert.ok(walk(tree).some(node => node.type === 'pre' && textOf(node) === '# Steps\n<b>raw</b>'), 'content is plain text')
  assert.equal(buttonNamed(tree, 'Approve Plan v1').props.disabled, false)
  assert.equal(buttonNamed(tree, 'Request changes to Plan v1').props.disabled, true, 'no reason, no change request')
  const withReason = hooks.revisionRow({ row, expanded: true, onToggle() {}, state: { ...state, drafts: new Map([[PLAN1, 'why']]) }, controls: {}, t })
  assert.equal(buttonNamed(withReason, 'Request changes to Plan v1').props.disabled, false)
  const busy = hooks.revisionRow({ row, expanded: true, onToggle() {}, state: { ...state, pending: SPEC1 }, controls: {}, t })
  assert.ok(buttonsOf(busy).filter(node => /Approve|Request/.test(textOf(node))).every(node => node.props.disabled === true))
  const closed = hooks.revisionRow({ row, expanded: false, onToggle() {}, state, controls: {}, t })
  assert.equal(walk(closed).some(node => node.type === 'textarea'), false)
})

test('the revision section counts revisions awaiting a decision and offers Compare for two of a type', () => {
  const t = translate(locales.en)
  const list = [summary(SPEC1, 'spec', 1, decidedView(SPEC1, [{ version: 1, decision: 'approve', reason: null, actor: 'human', at: 1 }])), summary(PLAN1, 'plan', 1), summary(PLAN2, 'plan', 2)]
  const groups = hooks.revisionGroups(list, 'M1.1')
  const state = revisionState({ list })
  const closed = hooks.revisionSection({ groups, open: false, onToggle() {}, state, controls: {}, t })
  assert.match(textOf(closed), /Spec & plan revisions \(3, 2 awaiting decision\)/)
  const open = hooks.revisionSection({ groups, open: true, onToggle() {}, state, controls: {}, t })
  const compares = walk(open).filter(node => node.type?.name === 'CompareBox')
  assert.equal(compares.length, 1, 'only the type with two revisions compares')
  assert.deepEqual(compares[0].props.rows.map(row => row.id), [PLAN1, PLAN2])
})

test('Compare defaults to the previous and latest revision and shows the line diff', () => {
  const t = translate(locales.en)
  const rows = [summary(PLAN1, 'plan', 1), summary(PLAN2, 'plan', 2)]
  const contents = new Map([[PLAN1, { content: '# Steps\n- a' }], [PLAN2, { content: '# Steps\n- a\n- b' }]])
  const picks = []
  const view = deep(hooks.compareView({ rows, open: true, fromId: null, toId: null, onPick: (...args) => picks.push(args), onToggle() {}, state: revisionState({ contents }), t }))
  const selects = walk(view).filter(node => node.type === 'select')
  assert.deepEqual(selects.map(node => node.props.value), [PLAN1, PLAN2])
  selects[0].props.onChange({ target: { value: PLAN2 } })
  assert.deepEqual(picks, [['from', PLAN2]])
  const text = textOf(view)
  assert.match(text, /1 lines added, 0 lines removed/)
  const diff = walk(view).find(node => node.type === 'ol')
  assert.equal(diff.props['aria-label'], 'Changes from Plan v1 to Plan v2')
  assert.deepEqual(walk(diff).filter(node => node.type === 'li').map(node => node.props.className.split(' ').at(-1)), ['rb-diff-same', 'rb-diff-same', 'rb-diff-add'])
  const loading = hooks.compareView({ rows, open: true, fromId: null, toId: null, onPick() {}, onToggle() {}, state: revisionState(), t })
  assert.match(textOf(loading), /Loading…/)
  const same = hooks.compareView({ rows, open: true, fromId: PLAN2, toId: PLAN2, onPick() {}, onToggle() {}, state: revisionState({ contents }), t })
  assert.match(textOf(same), /Pick two different revisions/)
})

test('a task card shows its revisions only when the board has some for it, in every locale', () => {
  for (const locale of ['en', 'vi']) {
    const t = translate(locales[locale])
    const task = { id: 'M1.1', title: 'One', status: 'in_progress', depends: [], timeline: [] }
    const state = revisionState({ list: [summary(SPEC1, 'spec', 1), summary(PLAN1, 'plan', 1)] })
    const card = hooks.taskCard({ task, index: new Map(), now: 0, handlers: { revisions: { state, controls: {} } }, t })
    const section = walk(card).find(node => node.type?.name === 'RevisionSection')
    assert.ok(section, locale)
    assert.equal(section.props.groups.length, 2)
    const view = hooks.revisionSection({ ...section.props, open: true, onToggle() {} })
    assert.match(textOf(view), locale === 'en' ? /Spec.*Plan/s : /Đặc tả.*Kế hoạch/s)
    const none = hooks.taskCard({ task: { ...task, id: 'M1.2' }, index: new Map(), now: 0, handlers: { revisions: { state, controls: {} } }, t })
    assert.equal(walk(none).some(node => node.type?.name === 'RevisionSection'), false)
  }
})

test('a refresh asked for during a list read reads once more afterwards', async () => {
  const oldFetch = globalThis.fetch
  const answers = []
  let reads = 0
  globalThis.fetch = () => { reads += 1; return new Promise(resolve => answers.push(resolve)) }
  try {
    let state
    const controls = hooks.revisions('p', value => { state = value })
    const first = controls.refresh()
    void controls.refresh()
    void controls.refresh()
    assert.equal(reads, 1)
    answers.shift()(jsonResponse({ revisions: [] }))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(reads, 2, 'the merged refresh reads again')
    answers.shift()(jsonResponse({ revisions: [summary(PLAN1, 'plan', 1)] }))
    await first
    assert.deepEqual(state.list.map(row => row.id), [PLAN1])
    assert.equal(state.projectId, 'p')
    controls.dispose()
  } finally { globalThis.fetch = oldFetch }
})

test('without decision storage a revision shows no usable decision form', () => {
  const t = translate(locales.en)
  const row = summary(PLAN1, 'plan', 1, null)
  const tree = hooks.revisionRow({ row, expanded: true, onToggle() {}, state: revisionState({ list: [row], drafts: new Map([[PLAN1, 'why']]) }), controls: {}, t })
  assert.equal(buttonNamed(tree, 'Approve Plan v1').props.disabled, true)
  assert.equal(buttonNamed(tree, 'Request changes to Plan v1').props.disabled, true)
})

test('only the pending decision button reads Saving…', () => {
  const t = translate(locales.en)
  const row = summary(PLAN1, 'plan', 1)
  const tree = hooks.revisionRow({ row, expanded: true, onToggle() {}, state: revisionState({ list: [row], pending: PLAN1, pendingDecision: 'request-changes' }), controls: {}, t })
  assert.ok(buttonNamed(tree, 'Approve Plan v1'))
  assert.ok(buttonNamed(tree, 'Saving…'))
})
