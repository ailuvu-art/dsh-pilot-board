/**
 * Unit tests for M12.3, the stored-roadmap editor on the board client
 * (client/670-roadmap-store.js): the requests it builds, answers applied as
 * top-level views, and a stale edit (409) that keeps the draft via
 * `error.details` and re-applies on the latest version.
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
const rs = hooks.roadmapStore

const BASE = '/api/roadmap-board'
const calls = []
let replies = new Map()
globalThis.fetch = async (url, init = {}) => {
  const method = init.method ?? 'GET'
  const path = String(url).slice(BASE.length)
  const body = init.body === undefined ? undefined : JSON.parse(init.body)
  calls.push({ method, path, body })
  const queue = replies.get(`${method} ${path}`) ?? []
  const answer = queue.length > 1 ? queue.shift() : queue[0]
  if (answer?.status >= 400) return { ok: false, status: answer.status, statusText: 'Failed', json: async () => answer.body }
  return { ok: true, status: 200, statusText: 'OK', json: async () => answer?.body ?? {} }
}
const reply = (key, ...answers) => replies.set(key, answers)
const settle = () => new Promise(done => setImmediate(done))

function expand(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) expand(child, out); return out }
  if (node === null || typeof node !== 'object' || !('type' in node)) return out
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
const keyT = (key, params) => (params === undefined ? key : `${key}${JSON.stringify(params)}`)

const DOC = (version, title = 'Setup') => ({
  projectId: 'p', version, title: 'Fixture', preamble: '', importedFrom: null, updatedAt: version,
  milestones: [{ id: 'M1', title: 'One', description: '', dropped: null, tasks: [
    { id: 'M1.1', title, description: '', doneWhen: 'green', depends: [], feedbackId: null },
    { id: 'M1.2', title: 'Two', description: '', doneWhen: null, depends: ['M1.1'], feedbackId: null },
  ] }],
})
const VIEW = (version, extra = {}) => ({
  v: 1, viewRevision: version, updatedAt: version, title: 'Fixture', errors: [], removedTasks: [], milestones: [],
  project: { projectId: 'p', repoName: 'r', baseBranch: 'main', roadmapPath: 'ROADMAP.md', roadmapSource: 'db', roadmapVersion: version, configVersion: 2, baseCommit: null },
  ...extra,
})

test('request builder: every edit names its route, method and baseVersion', () => {
  assert.deepEqual(rs.roadmapEditRequest('task-edit', { taskId: 'M1.1' }, { title: 'T', description: '', doneWhen: '', depends: 'M1.2, M1.2 M1.3' }, 4),
    { method: 'PUT', path: '/tasks/M1.1', body: { baseVersion: 4, title: 'T', description: '', doneWhen: null, depends: ['M1.2', 'M1.3'] } })
  assert.deepEqual(rs.roadmapEditRequest('milestone-order', { ids: ['M2', 'M1'] }, {}, 3), { method: 'PUT', path: '/order/milestones', body: { baseVersion: 3, milestoneIds: ['M2', 'M1'] } })
  assert.deepEqual(rs.roadmapEditRequest('task-order', { milestoneId: 'M1', ids: ['M1.2', 'M1.1'] }, {}, 3).path, '/order/milestones/M1/tasks')
  assert.deepEqual(rs.roadmapEditRequest('milestone-drop', { milestoneId: 'M1' }, { reason: 'later' }, 1).body, { baseVersion: 1, dropped: { reason: 'later' } })
  assert.deepEqual(rs.roadmapEditRequest('milestone-restore', { milestoneId: 'M1' }, {}, 1).body, { baseVersion: 1, dropped: null })
  assert.equal(rs.roadmapEditRequest('task-delete', { taskId: 'M1.2' }, {}, 1).method, 'DELETE')
  assert.deepEqual(rs.roadmapEditRequest('task-new', { milestoneId: 'M1' }, { title: 'x' }, 0).path, '/milestones/M1/tasks')
  assert.deepEqual(rs.roadmapEditRequest('meta', {}, { title: ' ', preamble: 'p' }, 2).body, { baseVersion: 2, title: null, preamble: 'p' })
  assert.deepEqual(rs.movedIds([{ id: 'a' }, { id: 'b' }, { id: 'c' }], 2, -1), ['a', 'c', 'b'])
  assert.equal(rs.movedIds([{ id: 'a' }], 0, -1), null)
})

test('conflict changes: changed fields, untouched, removed', () => {
  const original = rs.roadmapTarget(DOC(1), 'task-edit', { taskId: 'M1.1' })
  assert.deepEqual(rs.roadmapConflictChanges(original, DOC(2, 'Renamed'), 'task-edit', { taskId: 'M1.1' }), ['title'])
  assert.deepEqual(rs.roadmapConflictChanges(original, DOC(2), 'task-edit', { taskId: 'M1.1' }), [])
  assert.deepEqual(rs.roadmapConflictChanges(original, { ...DOC(2), milestones: [] }, 'task-edit', { taskId: 'M1.1' }), ['removed'])
})

test('a stale edit keeps the draft from error.details, and Apply on latest resends on the new version as a top-level view', async () => {
  hooks.clear()
  const store = hooks.store('s-rs')
  hooks.seedView(store, VIEW(1))
  store.attached = 1
  reply('GET /projects/p/roadmap', { body: { source: 'db', version: 1, roadmap: DOC(1) } })
  const harness = hookHarness()
  const render = () => harness.render(() => rs.panel({ store, projectId: 'p', view: store.view, t: keyT }))
  render(); harness.flush(); await settle()
  let tree = render()
  // Open the M1.1 editor and change its title.
  const edit = expand(tree).find(node => node.type === 'button' && textOf(node) === 'roadmapStore.task.edit')
  edit.props.onClick()
  tree = render()
  let form = expand(tree).find(node => node.type === 'form')
  assert.equal(form.props['data-roadmap-form'], 'task-edit')
  expand(form).find(node => node.props?.name === 'title').props.onChange({ target: { value: 'Mine' } })
  // Another tab renamed it meanwhile: 409 with the latest document.
  reply('PUT /projects/p/roadmap/tasks/M1.1',
    { status: 409, body: { code: 'roadmap-version-conflict', message: 'changed', version: 2, roadmap: DOC(2, 'Theirs') } },
    { body: { ...VIEW(3, { viewRevision: 9 }), roadmap: DOC(3, 'Mine'), task: { id: 'M1.1' } } })
  tree = render()
  expand(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  await settle(); await settle()
  tree = render()
  form = expand(tree).find(node => node.type === 'form')
  assert.ok(form, 'the form stays open')
  assert.equal(expand(form).find(node => node.props?.name === 'title').props.value, 'Mine', 'the draft is kept')
  const banner = expand(form).find(node => node.props?.['data-roadmap-conflict'] !== undefined)
  assert.equal(banner.props['data-roadmap-conflict'], '2')
  assert.match(textOf(banner), /roadmapStore\.conflict\.changed.*roadmapStore\.field\.title/)
  assert.equal(calls.at(-1).body.baseVersion, 1)
  // Apply on latest: same draft, baseVersion from error.details.version.
  expand(form).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  await settle(); await settle()
  assert.equal(calls.at(-1).method, 'PUT')
  assert.deepEqual(calls.at(-1).body, { baseVersion: 2, title: 'Mine', description: '', doneWhen: 'green', depends: [] })
  // The answer is a top-level BoardView: the store adopts it as the board.
  assert.equal(store.view.project.roadmapVersion, 3)
  tree = render()
  assert.equal(expand(tree).find(node => node.type === 'form'), undefined)
})

test('git mode shows the migrate action and no editor; migrating posts the .roadmap/ bundle', async () => {
  hooks.clear()
  const store = hooks.store('s-rs2')
  const view = VIEW(null)
  view.project.roadmapSource = 'git'
  hooks.seedView(store, view)
  store.attached = 1
  reply('GET /projects/p/roadmap', { body: { source: 'git', version: 0, roadmap: null } })
  reply('POST /projects/p/sync/migrate', { body: { status: 'synced', commit: 'abc1234', removedLegacyMarkdown: true, view: VIEW(1) } })
  const harness = hookHarness()
  const syncState = { status: 'uninitialized', hasLegacyMarkdown: true }
  const render = () => harness.render(() => rs.panel({ store, projectId: 'p', view: store.view, t: keyT, syncState, reloadSync: () => {} }))
  let tree = render(); harness.flush(); await settle()
  tree = render()
  assert.equal(expand(tree).some(node => node.props?.['data-roadmap-form'] !== undefined || node.type === 'ol'), false)
  // The old ROADMAP.md switch/import/export controls are gone; migration replaces them.
  for (const label of ['roadmapStore.switchToDb', 'roadmapStore.switchExisting', 'roadmapStore.switchToGit', 'roadmapStore.import', 'roadmapStore.export', 'roadmapStore.rollback.confirm']) {
    assert.equal(expand(tree).some(node => node.type === 'button' && textOf(node).startsWith(label)), false, `${label} must not be rendered`)
  }
  expand(tree).find(node => node.type === 'button' && textOf(node) === 'projectSync.migrate').props.onClick()
  await settle(); await settle()
  assert.deepEqual(calls.at(-1), { method: 'POST', path: '/projects/p/sync/migrate', body: { commitToBase: true, removeLegacyMarkdown: true } })
  assert.equal(store.view.project.roadmapSource, 'db')
})

test('diverged: the panel offers both overwrite choices and no old rollback controls', async () => {
  hooks.clear()
  const store = hooks.store('s-rs3')
  hooks.seedView(store, VIEW(1))
  store.attached = 1
  reply('GET /projects/p/roadmap', { body: { source: 'db', version: 1, roadmap: DOC(1) } })
  const harness = hookHarness()
  const syncState = { status: 'diverged', hasLegacyMarkdown: false }
  const render = () => harness.render(() => rs.panel({ store, projectId: 'p', view: store.view, t: keyT, syncState, reloadSync: () => {} }))
  render(); harness.flush(); await settle()
  let tree = render()
  assert.equal(expand(tree).some(node => node.type === 'button' && textOf(node).startsWith('roadmapStore.switchToGit')), false)
  assert.equal(expand(tree).some(node => node.type === 'button' && textOf(node).startsWith('roadmapStore.rollback')), false)
  assert.ok(expand(tree).some(node => node.type === 'button' && textOf(node) === 'projectSync.overwriteGit'))
  assert.ok(expand(tree).some(node => node.type === 'button' && textOf(node) === 'projectSync.overwriteBoard'))
  // Choosing a side and confirming with force: true is covered end to end in project-sync-client.test.mjs.
})

test('every roadmapStore copy key the fragment uses exists', () => {
  const fragment = readFileSync(resolve(root, 'client/670-roadmap-store.js'), 'utf8')
  const used = [...fragment.matchAll(/t\('(roadmapStore\.[^']+)'/g)].map(match => match[1])
  for (const key of used) assert.ok(Object.hasOwn(hooks.copy, key), key)
  for (const kind of ['meta', 'milestone-new', 'milestone-edit', 'milestone-drop', 'task-new', 'task-edit']) assert.ok(Object.hasOwn(hooks.copy, `roadmapStore.form.${kind}`))
  for (const code of ['roadmap-version-conflict', 'roadmap-source-git', 'task-has-dependents', 'task-active', 'duplicate-roadmap-id', 'invalid-roadmap-edit', 'roadmap-empty', 'config-version-conflict', 'roadmap-store-unavailable']) {
    assert.ok(Object.hasOwn(hooks.copy, `error.${code}`), code)
  }
})

test('git mode with a stored document: migration is still the only way into the database roadmap', async () => {
  hooks.clear()
  const store = hooks.store('s-rs4')
  const view = VIEW(null)
  view.project.roadmapSource = 'git'
  hooks.seedView(store, view)
  store.attached = 1
  reply('GET /projects/p/roadmap', { body: { source: 'git', version: 4, roadmap: DOC(4) } })
  reply('POST /projects/p/sync/migrate', { body: { status: 'synced', commit: 'abc1234', removedLegacyMarkdown: false, view: VIEW(5) } })
  const harness = hookHarness()
  const syncState = { status: 'uninitialized', hasLegacyMarkdown: true }
  const render = () => harness.render(() => rs.panel({ store, projectId: 'p', view: store.view, t: keyT, syncState, reloadSync: () => {} }))
  render(); harness.flush(); await settle()
  let tree = render()
  assert.equal(expand(tree).some(node => node.type === 'ol'), false, 'no editor in git mode')
  assert.ok(expand(tree).some(node => node.type === 'button' && textOf(node) === 'projectSync.migrate'), 'migrate is offered even when a stored document exists')
  assert.equal(expand(tree).some(node => node.type === 'button' && textOf(node).startsWith('roadmapStore.switchExisting')), false)
  expand(tree).find(node => node.type === 'button' && textOf(node) === 'projectSync.migrate').props.onClick()
  await settle(); await settle()
  assert.deepEqual(calls.at(-1), { method: 'POST', path: '/projects/p/sync/migrate', body: { commitToBase: true, removeLegacyMarkdown: true } })
  assert.equal(store.view.project.roadmapSource, 'db')
})

test('a new-milestone 409 does not claim the item was removed', () => {
  assert.deepEqual(rs.roadmapConflictChanges({}, DOC(2), 'milestone-new', {}), [])
})
