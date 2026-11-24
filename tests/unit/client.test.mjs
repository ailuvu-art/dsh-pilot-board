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

globalThis.EventSource = class {
  constructor(url) {
    this.url = url
    this.onopen = null
    this.onmessage = null
    this.onerror = null
    this.closed = false
    streams.push(this)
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
      phases: [{ id: 'P1', title: 'Foundation', description: '', progress: { done: 0, total: 0 }, plans: [] }],
      removedPlans: [],
      updatedAt: 1,
    }),
  }
}
globalThis.fetch = defaultFetch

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

/** Apply against a minimal context and return the registrations. */
function applyWith(ctx) {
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
  return slots
}

const CLAIMANT_VIEW = {
  v: 1,
  project: { projectId: 'p1', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md', baseCommit: 'abcdef12' },
  title: 'Demo',
  errors: [],
  phases: [{
    id: 'P1', title: 'Foundation', progress: { done: 0, total: 1 },
    plans: [{
      id: 'P1.1', title: 'CI setup', description: '', doneWhen: null, depends: [],
      status: 'review',
      claim: { sessionId: 'sess-claimant-1', worktree: '/repo', branch: 'main', at: 1 },
      lastSummary: 'done', timeline: [],
    }],
  }],
  removedPlans: [],
  updatedAt: 2,
}

test('the claimant link is resolved lazily and called with the Session id', async () => {
  const opened = []
  const slots = applyWith({
    get: (name) => {
      if (name === 'uiWorkspace') return { openSession: (target) => { opened.push(target) } }
      throw new Error(`cannot get property "${name}" without inject`)
    },
  })
  face.testHooks().renderSnapshot(CLAIMANT_VIEW, (key) => key)
  // The board hands PlanCard a bound handler; call it as the button does. A
  // plan in review is also the interesting case: Release sits beside it.
  const body = slots[0].component({ sessionId: 's1' })
  const row = findComponent(body, 'PhaseRow')
  assert.ok(row !== undefined, 'the phase row renders')
  const card = findComponent(row.type({ ...row.props, open: true }), 'PlanCard')
  assert.ok(card !== undefined, 'the plan card renders when the phase is open')
  assert.equal(typeof card.props.handlers?.openSession, 'function', 'the claimant link is bound')
  const result = await card.props.handlers.openSession('sess-claimant-1')
  assert.deepEqual(result, { ok: true })
  // SessionTarget = SessionId | SubagentAddress, so the id string is the target.
  assert.deepEqual(opened, ['sess-claimant-1'], 'openSession receives the id string')
})


test('without uiWorkspace at apply time the board still registers; a later one is used', async () => {
  let workspace
  const slots = applyWith({ get: (name) => (name === 'uiWorkspace' ? workspace : undefined) })
  assert.equal(slots.length, 2, 'both slots register without the optional service')
  face.testHooks().renderSnapshot(CLAIMANT_VIEW, (key) => key)
  assert.doesNotThrow(() => slots[0].component({ sessionId: 's1' }))
  const card = () => {
    const row = findComponent(slots[0].component({ sessionId: 's1' }), 'PhaseRow')
    return findComponent(row.type({ ...row.props, open: true }), 'PlanCard')
  }
  // No service yet: the link answers, and the board says why it did not open.
  assert.deepEqual(await card().props.handlers.openSession('sess-claimant-1'), { ok: false, code: 'no-workspace' })
  // The service arrives after activation: the lazy lookup picks it up.
  const opened = []
  workspace = { openSession: (target) => { opened.push(target) } }
  assert.deepEqual(await card().props.handlers.openSession('sess-claimant-1'), { ok: true })
  assert.deepEqual(opened, ['sess-claimant-1'])
  face.testHooks().reset()
})

test('a refused navigation is reported as a code, never thrown', async () => {
  const slots = applyWith({
    // openSession -> sessions.retain throws for an id this client does not know.
    get: (name) => (name === 'uiWorkspace'
      ? { openSession: () => { throw new Error('sessions.retain: unknown session s-x') } }
      : undefined),
  })
  face.testHooks().renderSnapshot(CLAIMANT_VIEW, (key) => key)
  const row = findComponent(slots[0].component({ sessionId: 's1' }), 'PhaseRow')
  const card = findComponent(row.type({ ...row.props, open: true }), 'PlanCard')
  const result = await card.props.handlers.openSession('s-x')
  assert.equal(result.ok, false)
  assert.match(result.code, /unknown session s-x/)
  face.testHooks().reset()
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
  assert.doesNotThrow(() => slots[0].component({ sessionId: 's1' }))
})

test('a locale that already has the namespace does not fail activation', () => {
  const ctx = {
    effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    locale: {
      register() {
        throw new Error('locale namespace "roadmapBoard" already has locale "en"')
      },
      bind: () => (key) => key,
    },
    sidebarRightTabs: { register: () => () => {} },
    slots: { inject: (name, callback) => { callback(); return () => {} }, register: () => () => {} },
  }
  assert.doesNotThrow(() => face.apply(ctx))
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
  await hooksNow.requests.plan('P1.1', 'approve', {})
  await hooksNow.requests.plan('P1.1', 'feedback', { text: 'please fix' })
  await hooksNow.requests.plan('P1.1', 'release', {})
  await hooksNow.requests.settings('p1', { baseBranch: 'trunk' })
  const mutations = requests.filter(entry => entry.method !== 'GET')
  assert.deepEqual(mutations.map(entry => `${entry.method} ${entry.url.replace(/^\/api\/roadmap-board/, '')}`), [
    'POST /reload',
    'POST /plans/P1.1/approve',
    'POST /plans/P1.1/feedback',
    'POST /plans/P1.1/release',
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
  globalThis.fetch = failingFetch((url) => url.includes('/plans/'), {
    ok: false, status: 409, statusText: 'Conflict',
    json: async () => ({ code: 'invalid-transition', message: 'Plan P1.1 cannot be approved from todo.' }),
  })
  try {
    const outcome = await settled(hooksNow.requests.plan('P1.1', 'approve', {}))
    assert.equal(outcome.ok, false)
    assert.equal(outcome.error.code, 'invalid-transition', 'the Host code is kept')
    assert.equal(outcome.error.message, 'Plan P1.1 cannot be approved from todo.')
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
    { code: 'duplicate-id', message: 'P1.2 is defined twice', line: 12 },
    { code: 'orphan-state', message: 'P9.9 has state but no roadmap entry' },
  ],
  phases: [
    {
      id: 'P1', title: 'Foundation', description: '**Goal:** get the basics in place.',
      progress: { done: 1, total: 2 },
      plans: [
        {
          id: 'P1.1', title: 'CI setup',
          description: '# Pipeline\nRun on every PR.\n- Depends: —',
          doneWhen: 'pipeline green on PR', depends: [],
          status: 'done',
          claim: { sessionId: 'sess-aaaaaaaaaaaaaaaaaaaaaaaa', worktree: '/repo/.worktrees/ci', branch: 'feat/ci', at: 1_000 },
          lastSummary: 'Added the workflow.',
          timeline: [
            { seq: 1, planId: 'P1.1', kind: 'claim', actor: 'agent', sessionId: 'sess-a', worktree: '/repo/.worktrees/ci', branch: 'feat/ci', at: 1_000 },
            { seq: 2, planId: 'P1.1', kind: 'submit', actor: 'agent', sessionId: 'sess-a', text: 'Added the workflow.', at: 2_000 },
            { seq: 3, planId: 'P1.1', kind: 'approve', actor: 'human', at: 3_000 },
          ],
        },
        {
          id: 'P1.2', title: 'Database schema', description: '', doneWhen: null, depends: ['P1.1'],
          status: 'review',
          claim: { sessionId: 'sess-bbbbbbbbbbbbbbbbbbbb', worktree: '/repo/.worktrees/db', branch: 'feat/db', at: 4_000 },
          lastSummary: 'Migration plus seed data.\nWaiting for a look.',
          timeline: [
            { seq: 4, planId: 'P1.2', kind: 'claim', actor: 'agent', sessionId: 'sess-b', at: 4_000 },
            { seq: 5, planId: 'P1.2', kind: 'block', actor: 'agent', sessionId: 'sess-b', text: 'Needs the CI cache', at: 5_000 },
            { seq: 6, planId: 'P1.2', kind: 'unblock', actor: 'agent', sessionId: 'sess-b', at: 6_000 },
            { seq: 7, planId: 'P1.2', kind: 'feedback', actor: 'human', text: 'Please add index', at: 7_000 },
            { seq: 8, planId: 'P1.2', kind: 'submit', actor: 'agent', sessionId: 'sess-b', text: 'Migration plus seed data.', at: 8_000 },
          ],
        },
      ],
    },
    {
      id: 'P2', title: 'Core features', description: '', progress: { done: 0, total: 1 },
      plans: [
        {
          id: 'P2.1', title: 'Login', description: 'Not started.', doneWhen: null, depends: ['P1.2', 'P1.1', 'P0.9'],
          status: 'todo', claim: null, lastSummary: null, timeline: [],
        },
      ],
    },
  ],
  removedPlans: [
    {
      id: 'P9.9', title: 'Old idea', description: '', doneWhen: null, depends: [],
      status: 'blocked',
      claim: { sessionId: 'sess-c', worktree: '/repo', branch: 'HEAD@abc1234', at: 9_000 },
      lastSummary: null,
      timeline: [{ seq: 9, planId: 'P9.9', kind: 'block', actor: 'system', text: 'auto-released', at: 9_500 }],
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

  const index = hooks.planIndex(VIEW)
  assert.deepEqual([...index.keys()], ['P1.1', 'P1.2', 'P2.1', 'P9.9'])
  assert.equal(index.get('P1.1').phaseId, 'P1')
  assert.equal(index.get('P9.9').removed, true)

  // Newest first, one phase optional.
  assert.deepEqual(hooks.projectTimeline(index, '').map(row => row.event.seq), [9, 8, 7, 6, 5, 4, 3, 2, 1])
  assert.deepEqual(hooks.projectTimeline(index, 'P2').map(row => row.event.seq), [])
  assert.deepEqual(hooks.projectTimeline(index, 'P1').map(row => row.event.seq), [8, 7, 6, 5, 4, 3, 2, 1])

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

  // PlanView timelines arrive oldest first; the card shows newest first.
  assert.deepEqual(hooks.timelineOfPlan(VIEW.phases[0].plans[0]).map(event => event.seq), [3, 2, 1])
})

test('the board renders a full BoardView without throwing, in every locale', () => {
  for (const locale of ['en', 'vi']) {
    const count = hooks.renderSnapshot(VIEW, translate(locales[locale]))
    assert.ok(count > 40, `${locale}: rendered ${count} elements`)
  }
  assert.equal(hooks.snapshot().view.title, 'Demo project')
})

test('the board renders every degraded frame shape', () => {
  const shapes = [
    ['null view', null],
    ['empty roadmap', { ...VIEW, title: null, phases: [], removedPlans: [], errors: [] }],
    ['no project block', { ...VIEW, project: undefined }],
    ['plan without claim or timeline', {
      ...VIEW,
      phases: [{ id: 'P1', title: 'Only', description: '', progress: undefined, plans: [{ id: 'P1.1', title: 'Bare', status: 'todo' }] }],
      removedPlans: undefined,
      errors: undefined,
    }],
    ['unknown status, kind, and actor', {
      ...VIEW,
      phases: [{
        ...VIEW.phases[0],
        plans: [{ ...VIEW.phases[0].plans[0], status: 'mystery', timeline: [{ seq: 1, kind: 'mystery', actor: 'mystery', at: 1 }] }],
      }],
    }],
    ['phase with no plans', { ...VIEW, phases: [{ id: 'P3', title: 'Later', progress: { done: 0, total: 0 } }], removedPlans: [] }],
    ['malformed lists', { ...VIEW, phases: [null, { id: 'P4' }], removedPlans: [null, { title: 'no id' }], errors: [null] }],
  ]
  for (const [label, view] of shapes) {
    assert.doesNotThrow(() => hooks.renderSnapshot(view, t), label)
  }
})

test('an unresolved project renders the session error, not a crash', () => {
  hooks.reset()
  hooks.mount('')
  const state = hooks.snapshot()
  assert.equal(state.view, null)
  assert.equal(state.loadError?.code, 'missing-session')
  assert.doesNotThrow(() => hooks.renderSnapshot(null, t))
})
