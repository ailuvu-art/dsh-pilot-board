/**
 * Unit tests for the `.roadmap/` project sync UI (client/675-project-sync.js):
 * the five status badges, Sync to Project (commit vs files only), Pull from
 * Project applying the returned BoardView, diverged resolution requiring an
 * explicit choice with `force: true`, and legacy ROADMAP.md migration.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const source = readFileSync(resolve(root, 'client.js'), 'utf8')

/* ── stub react with swappable hooks (client.test.mjs pattern) ────────────── */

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
const ps = hooks.projectSync

/* ── scripted transport ───────────────────────────────────────────────────── */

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
const reset = () => { hooks.clear(); calls.length = 0; replies = new Map() }

/* ── tree helpers ─────────────────────────────────────────────────────────── */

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
const buttonNamed = (tree, label) => expand(tree).find(node => node.type === 'button' && textOf(node) === label)
const buttonStarting = (tree, prefix) => expand(tree).find(node => node.type === 'button' && textOf(node).startsWith(prefix))

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const PROJECT = (extra = {}) => ({
  projectId: 'p', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md',
  roadmapSource: 'db', roadmapVersion: 1, configVersion: 1, baseCommit: null, bundleSyncedAt: null, ...extra,
})
const VIEW = (version, extra = {}) => ({
  v: 1, viewRevision: version, updatedAt: version, title: 'Fixture', errors: [], removedTasks: [], milestones: [],
  project: PROJECT(), ...extra,
})
const SYNC = (status, extra = {}) => ({
  status,
  localHash: 'local-hash',
  gitHash: status === 'uninitialized' ? null : 'git-hash',
  baseCommit: 'abcdef1234',
  syncedAt: status === 'uninitialized' ? null : 1000,
  hasLegacyMarkdown: false,
  ...extra,
})
function sectionProps(overrides = {}) {
  const store = hooks.store('s-sync')
  const view = VIEW(1)
  hooks.seedView(store, view)
  return { store, projectId: 'p', view, syncState: SYNC('synced'), reloadSync: () => {}, t: keyT, ...overrides }
}

/* ── the five states ──────────────────────────────────────────────────────── */

test('renders each of the five .roadmap/ sync statuses', () => {
  reset()
  for (const status of ['synced', 'ahead', 'behind', 'diverged', 'uninitialized']) {
    const props = sectionProps({ syncState: SYNC(status) })
    const tree = new hookHarness().render(() => ps.section(props))
    assert.equal(expand(tree).find(node => node.props?.['data-project-sync'] !== undefined)?.props['data-project-sync'], status)
    assert.match(textOf(tree), new RegExp(`projectSync\\.status\\.${status}`))
  }
})

/* ── push ─────────────────────────────────────────────────────────────────── */

test('ahead: Sync to Project commits to the base branch by default', async () => {
  reset()
  const props = sectionProps({ syncState: SYNC('ahead') })
  const painted = VIEW(7)
  painted.project.bundleSyncedAt = 99
  reply('POST /projects/p/sync/push', { body: { status: 'synced', commit: 'abc1234def', treeSha: 'tree', noop: false, filesWritten: 4, warnings: [], view: painted } })
  const harness = hookHarness()
  let tree = harness.render(() => ps.section(props))
  assert.ok(buttonNamed(tree, 'projectSync.writeOnly'), 'the files-only option is offered next to the commit action')
  buttonNamed(tree, 'projectSync.sync').props.onClick()
  await settle(); await settle()
  const push = calls.filter(call => call.path === '/projects/p/sync/push').at(-1)
  assert.deepEqual(push.body, { commitToBase: true })
  assert.equal(props.store.view.viewRevision, 7, 'the answer view is applied to the store')
  tree = harness.render(() => ps.section(props))
  assert.match(textOf(tree), /projectSync\.pushed/)
})

test('Sync to Project can write files only', async () => {
  reset()
  const props = sectionProps({ syncState: SYNC('ahead') })
  reply('POST /projects/p/sync/push', { body: { status: 'ahead', commit: null, treeSha: null, noop: false, filesWritten: 6, warnings: [], view: VIEW(2) } })
  const harness = hookHarness()
  let tree = harness.render(() => ps.section(props))
  const checkbox = expand(tree).find(node => node.type === 'input' && node.props.type === 'checkbox')
  assert.equal(checkbox.props.checked, true, 'commit to the base branch is on by default')
  checkbox.props.onChange({ target: { checked: false } })
  tree = harness.render(() => ps.section(props))
  buttonNamed(tree, 'projectSync.sync').props.onClick()
  await settle(); await settle()
  assert.deepEqual(calls.filter(call => call.path === '/projects/p/sync/push').at(-1).body, { commitToBase: false })
})

test('a push answer with warnings shows them instead of reporting a clean commit', async () => {
  reset()
  const props = sectionProps({ syncState: SYNC('ahead') })
  const warning = 'Committed abc1234, but updating the main checkout failed: boom'
  reply('POST /projects/p/sync/push', {
    body: { status: 'synced', commit: 'abc1234', treeSha: 'tree', noop: false, filesWritten: 4, warnings: [warning], view: VIEW(2) },
  })
  const harness = hookHarness()
  let tree = harness.render(() => ps.section(props))
  buttonNamed(tree, 'projectSync.sync').props.onClick()
  await settle(); await settle()
  tree = harness.render(() => ps.section(props))
  assert.match(textOf(tree), /projectSync\.pushWarning/)
  assert.match(textOf(tree), /updating the main checkout failed/)
})

test('a migrate answer with warnings shows them too', async () => {
  reset()
  const view = VIEW(1)
  view.project = PROJECT({ roadmapSource: 'git' })
  const props = sectionProps({ view, syncState: SYNC('uninitialized', { hasLegacyMarkdown: true }) })
  const warning = 'Committed abc1234, but updating the main checkout failed: boom'
  reply('POST /projects/p/sync/migrate', {
    body: { status: 'synced', commit: 'abc1234', removedLegacyMarkdown: false, warnings: [warning], view: VIEW(2) },
  })
  const harness = hookHarness()
  let tree = harness.render(() => ps.section(props))
  buttonNamed(tree, 'projectSync.migrate').props.onClick()
  await settle(); await settle()
  tree = harness.render(() => ps.section(props))
  assert.match(textOf(tree), /projectSync\.pushWarning/)
  assert.match(textOf(tree), /updating the main checkout failed/)
})

test('a synced target hides Approve without merging and shows the fetch hint before any attempt', () => {
  reset()
  const task = {
    id: 'M1.1', title: 'Remote work', description: '', doneWhen: null, depends: [], status: 'review',
    claim: null, chatSessionIds: [], lastSummary: 'Ready', blockerReason: null, needsHumanInput: false,
    timeline: [], target: { branch: 'task/remote', worktree: null, synced: true },
    integration: null, mergeable: false,
  }
  const tree = hooks.taskCard({
    task, handlers: { project: PROJECT(), approve: async () => {} }, now: 2, t: keyT,
  })
  assert.equal(buttonNamed(tree, 'integrate.approveWithoutMerge'), undefined)
  assert.ok(Object.hasOwn(hooks.copy, 'integrate.syncedBranchHint'), 'the approval copy fragment owns the hint')
  assert.match(textOf(tree), /integrate\.syncedBranchHint/)
  assert.match(textOf(tree), /task\/remote/)
})

test('TaskChatPane shows the synced-branch hint instead of chat.approveElsewhere until a local merge attempt fails', () => {
  reset()
  const task = {
    id: 'M1.1', title: 'Remote work', description: '', doneWhen: null, depends: [], status: 'review',
    claim: null, chatSessionIds: [], lastSummary: 'Ready', blockerReason: null, needsHumanInput: false,
    timeline: [], target: { branch: 'task/remote', worktree: null, synced: true },
    integration: null, mergeable: false,
  }
  const props = {
    task, chat: { getSessions: () => [] }, openSession: () => {}, onClose: () => {},
    t: keyT, project: PROJECT(), onApprove: async () => {}, onOpenTask: () => {},
  }
  const harness = hookHarness()
  let tree = harness.render(() => hooks.taskChatPane(props))
  assert.match(textOf(tree), /integrate\.syncedBranchHint/)
  assert.match(textOf(tree), /task\/remote/)
  assert.doesNotMatch(textOf(tree), /chat\.approveElsewhere/,
    'an unfetched synced branch must not offer the task-details approval')

  const failed = { ...task, integration: { outcome: 'conflict', commit: null, text: 'Rebase conflict', detail: null, at: 1700 } }
  tree = harness.render(() => hooks.taskChatPane({ ...props, task: failed }))
  assert.doesNotMatch(textOf(tree), /integrate\.syncedBranchHint/)
  assert.match(textOf(tree), /chat\.approveElsewhere/,
    'after a local merge attempt, the details drawer owns Approve without merging')
})

/* ── pull ─────────────────────────────────────────────────────────────────── */

test('behind: Pull from Project confirms, then applies the returned BoardView', async () => {
  reset()
  const props = sectionProps({ syncState: SYNC('behind') })
  const painted = VIEW(9)
  painted.project.bundleSyncedAt = 120
  reply('POST /projects/p/sync/pull', { body: { ...painted, sync: SYNC('synced') } })
  const harness = hookHarness()
  let tree = harness.render(() => ps.section(props))
  buttonNamed(tree, 'projectSync.pull').props.onClick()
  tree = harness.render(() => ps.section(props))
  const confirm = buttonNamed(tree, 'projectSync.pullConfirmYes')
  assert.ok(confirm, 'a pull asks before replacing the board')
  assert.equal(calls.filter(call => call.path === '/projects/p/sync/pull').length, 0, 'nothing is sent before the confirmation')
  confirm.props.onClick()
  await settle(); await settle()
  assert.deepEqual(calls.filter(call => call.path === '/projects/p/sync/pull').at(-1).body, { force: false })
  assert.equal(props.store.view.viewRevision, 9)
})

/* ── diverged ─────────────────────────────────────────────────────────────── */

test('diverged: an explicit overwrite choice sends force: true in both directions', async () => {
  reset()
  const props = sectionProps({ syncState: SYNC('diverged') })
  reply('POST /projects/p/sync/push', { body: { status: 'synced', commit: 'abc1234', treeSha: 'tree', noop: false, filesWritten: 3, warnings: [], view: VIEW(8) } })
  reply('POST /projects/p/sync/pull', { body: { ...VIEW(10), sync: SYNC('synced') } })
  const harness = hookHarness()
  let tree = harness.render(() => ps.section(props))
  assert.equal(buttonNamed(tree, 'projectSync.sync'), undefined, 'no blind push while diverged')
  assert.equal(buttonNamed(tree, 'projectSync.pull'), undefined, 'no blind pull while diverged')
  assert.ok(buttonNamed(tree, 'projectSync.overwriteGit'))
  assert.ok(buttonNamed(tree, 'projectSync.overwriteBoard'))

  // Board wins: confirm, then push with force.
  buttonNamed(tree, 'projectSync.overwriteGit').props.onClick()
  tree = harness.render(() => ps.section(props))
  assert.match(textOf(tree), /projectSync\.overwriteGitConfirm/)
  assert.equal(calls.length, 0, 'the choice alone changes nothing')
  buttonNamed(tree, 'projectSync.confirm').props.onClick()
  await settle(); await settle()
  assert.deepEqual(calls.filter(call => call.path === '/projects/p/sync/push').at(-1).body, { commitToBase: true, force: true })
  assert.equal(props.store.view.viewRevision, 8)

  // Git wins: the other choice pulls with force and replaces the board.
  tree = harness.render(() => ps.section(props))
  buttonNamed(tree, 'projectSync.overwriteBoard').props.onClick()
  tree = harness.render(() => ps.section(props))
  assert.match(textOf(tree), /projectSync\.overwriteBoardConfirm/)
  buttonNamed(tree, 'projectSync.confirm').props.onClick()
  await settle(); await settle()
  assert.deepEqual(calls.filter(call => call.path === '/projects/p/sync/pull').at(-1).body, { force: true })
  assert.equal(props.store.view.viewRevision, 10)
})

test('a refused push adopts the diverged status and shows the overwrite choices at once', async () => {
  reset()
  const props = sectionProps({ syncState: SYNC('synced') })
  let reloads = 0
  props.reloadSync = () => { reloads += 1 }
  reply('POST /projects/p/sync/push', { status: 409, body: { code: 'sync-diverged', message: 'both sides changed', status: 'diverged' } })
  const harness = hookHarness()
  let tree = harness.render(() => ps.section(props))
  buttonNamed(tree, 'projectSync.sync').props.onClick()
  await settle(); await settle()
  tree = harness.render(() => ps.section(props))
  assert.equal(expand(tree).find(node => node.props?.['data-project-sync'] !== undefined)?.props['data-project-sync'], 'diverged')
  assert.ok(buttonNamed(tree, 'projectSync.overwriteGit'), 'the board side can be chosen after the refusal')
  assert.ok(buttonNamed(tree, 'projectSync.overwriteBoard'), 'the git side can be chosen after the refusal')
  assert.equal(buttonNamed(tree, 'projectSync.sync'), undefined, 'no blind push while diverged')
  assert.equal(buttonNamed(tree, 'projectSync.pull'), undefined, 'no blind pull while diverged')
  assert.equal(reloads, 1, 'the refused action refetches the status')
  assert.ok(Object.hasOwn(hooks.copy, 'error.sync-diverged'), 'the refusal has English copy')
  assert.match(textOf(tree), /error\./, 'the refusal message stays visible')
})

test('diverged overwrite commits even when files-only was chosen before', async () => {
  reset()
  const props = sectionProps({ syncState: SYNC('ahead') })
  const harness = hookHarness()
  let tree = harness.render(() => ps.section(props))
  // The human unchecks "Commit to main" while the board is ahead.
  expand(tree).find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: false } })
  props.syncState = SYNC('diverged')
  tree = harness.render(() => ps.section(props))
  buttonNamed(tree, 'projectSync.overwriteGit').props.onClick()
  tree = harness.render(() => ps.section(props))
  assert.match(textOf(tree), /projectSync\.overwriteGitConfirm/)
  assert.match(hooks.copy['projectSync.overwriteGitConfirm'], /and commit it/, 'the confirmation promises a commit')
  reply('POST /projects/p/sync/push', { body: { status: 'synced', commit: 'abc1234', treeSha: 'tree', noop: false, filesWritten: 1, warnings: [], view: VIEW(2) } })
  buttonNamed(tree, 'projectSync.confirm').props.onClick()
  await settle(); await settle()
  assert.deepEqual(calls.filter(call => call.path === '/projects/p/sync/push').at(-1).body, { commitToBase: true, force: true })
})

/* ── legacy migration ─────────────────────────────────────────────────────── */

test('a legacy git project migrates ROADMAP.md and deletes it by default', async () => {
  reset()
  const view = VIEW(null)
  view.project = PROJECT({ roadmapSource: 'git', roadmapVersion: null })
  const props = sectionProps({ view, syncState: SYNC('uninitialized', { hasLegacyMarkdown: true }) })
  const migrated = VIEW(3)
  migrated.project = PROJECT({ roadmapSource: 'db', roadmapVersion: 2 })
  reply('POST /projects/p/sync/migrate', { body: { status: 'synced', commit: 'abc1234', removedLegacyMarkdown: true, view: migrated } })
  const harness = hookHarness()
  let tree = harness.render(() => ps.section(props))
  const checkbox = expand(tree).find(node => node.type === 'input' && node.props.type === 'checkbox')
  assert.equal(checkbox.props.checked, true, 'deleting the legacy file is on by default')
  buttonNamed(tree, 'projectSync.migrate').props.onClick()
  await settle(); await settle()
  assert.deepEqual(calls.filter(call => call.path === '/projects/p/sync/migrate').at(-1).body, { commitToBase: true, removeLegacyMarkdown: true })
  assert.equal(props.store.view.project.roadmapSource, 'db', 'the migrated view is applied')

  // The old ROADMAP.md write/export/switch controls are gone from the section.
  tree = harness.render(() => ps.section(props))
  for (const prefix of ['roadmapStore.switchToGit', 'roadmapStore.exportFile', 'roadmapStore.export', 'roadmapStore.switchToDb', 'roadmapStore.rollback']) {
    assert.equal(buttonStarting(tree, prefix), undefined, `${prefix} must not be rendered`)
  }
})

/* ── refresh on SSE-driven view changes ───────────────────────────────────── */

test('the toolbar button carries the sync status and a dot only when it needs attention', async () => {
  reset()
  reply('GET /projects/p/sync', { body: SYNC('ahead') })
  const store = hooks.store('s-tool')
  let view = VIEW(1)
  hooks.seedView(store, view)
  const harness = hookHarness()
  const render = () => harness.render(() => hooks.roadmapStore.tool({ store, projectId: 'p', view, t: keyT }))
  render(); harness.flush(); await settle()
  let tree = render()
  const button = expand(tree).find(node => node.type === 'button' && node.props?.['data-roadmap-store-open'] !== undefined)
  assert.equal(button.props['data-sync-status'], 'ahead')
  assert.ok(expand(tree).some(node => node.props?.['data-sync-attention'] === 'ahead'), 'an ahead status shows a toolbar dot')

  reply('GET /projects/p/sync', { body: SYNC('synced') })
  view = { ...view, updatedAt: 2 }
  render(); harness.flush(); await settle()
  tree = render()
  const synced = expand(tree).find(node => node.type === 'button' && node.props?.['data-roadmap-store-open'] !== undefined)
  assert.equal(synced.props['data-sync-status'], 'synced')
  assert.equal(expand(tree).some(node => node.props?.['data-sync-attention'] !== undefined), false, 'a synced board has no alert dot')
})

test('useProjectSync refetches when the project or a sync-relevant view field changes', async () => {
  reset()
  reply('GET /projects/p/sync', { body: SYNC('ahead') })
  const harness = hookHarness()
  let view = VIEW(1)
  const render = () => harness.render(() => ps.use('p', view))
  render(); harness.flush(); await settle()
  assert.equal(calls.filter(call => call.path === '/projects/p/sync').length, 1)
  assert.equal(render().state.status, 'ahead')
  render(); harness.flush(); await settle()
  assert.equal(calls.filter(call => call.path === '/projects/p/sync').length, 1, 'no refetch without a relevant change')

  view = { ...view, updatedAt: 2 }
  render(); harness.flush(); await settle()
  assert.equal(calls.filter(call => call.path === '/projects/p/sync').length, 2)

  view = { ...view, project: { ...view.project, roadmapVersion: 3 } }
  render(); harness.flush(); await settle()
  assert.equal(calls.filter(call => call.path === '/projects/p/sync').length, 3)

  view = { ...view, project: { ...view.project, bundleSyncedAt: 55 } }
  render(); harness.flush(); await settle()
  assert.equal(calls.filter(call => call.path === '/projects/p/sync').length, 4)
})

test('switching project clears the previous status while the new read is in flight', async () => {
  reset()
  reply('GET /projects/p/sync', { body: SYNC('ahead') })
  reply('GET /projects/q/sync', { body: SYNC('behind') })
  const harness = hookHarness()
  const view = VIEW(1)
  const use = projectId => harness.render(() => ps.use(projectId, view))
  use('p'); harness.flush(); await settle()
  assert.equal(use('p').state.status, 'ahead')
  use('q'); harness.flush()
  assert.equal(use('q').state, null, 'the previous project status is not shown')
  await settle()
  assert.equal(use('q').state.status, 'behind')
})

/* ── copy ─────────────────────────────────────────────────────────────────── */

test('every projectSync copy key the fragment uses exists', () => {
  const fragment = readFileSync(resolve(root, 'client/675-project-sync.js'), 'utf8')
  const used = [...fragment.matchAll(/t\('((?:projectSync|error)\.[^']+)'/g)].map(match => match[1])
  for (const status of ['synced', 'ahead', 'behind', 'diverged', 'uninitialized', 'unknown']) used.push(`projectSync.status.${status}`)
  for (const status of ['synced', 'ahead', 'behind', 'diverged', 'uninitialized', 'unknown']) used.push(`projectSync.hint.${status}`)
  for (const key of new Set(used)) assert.ok(Object.hasOwn(hooks.copy, key), key)
  for (const code of ['sync-diverged', 'bundle-invalid', 'bundle-missing', 'qa-evidence-not-synced']) {
    assert.ok(Object.hasOwn(hooks.copy, `error.${code}`), `error.${code}`)
  }
})
