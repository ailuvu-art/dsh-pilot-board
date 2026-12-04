import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildClient } from '../../scripts/build.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const source = buildClient(root)

function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && typeof child !== 'boolean')
  return { type, props: { ...(props ?? {}), children: flat } }
}
const stubReact = {
  createElement, Fragment: Symbol('Fragment'),
  Component: class { constructor(props) { this.props = props } },
  useCallback: fn => fn, useEffect: () => undefined, useLayoutEffect: () => undefined, useMemo: fn => fn(),
  useRef: value => ({ current: value }), useState: (...args) => currentUseState(...args),
  useReducer: (_r, value) => [value, () => {}], useSyncExternalStore: (_s, get) => get(), useId: () => ':r0:', useContext: () => ({}),
}
/** Stateless by default; `stateful()` keeps useState slots across renders of one component. */
const statelessUseState = value => [typeof value === 'function' ? value() : value, () => {}]
let currentUseState = statelessUseState
function stateful() {
  const slots = []
  let cursor = 0
  const useState = initial => {
    const at = cursor++
    if (!(at in slots)) slots[at] = { value: typeof initial === 'function' ? initial() : initial }
    const slot = slots[at]
    return [slot.value, next => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
  }
  return render => {
    cursor = 0
    currentUseState = useState
    try { return render() } finally { currentUseState = statelessUseState }
  }
}
const storage = new Map()
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) }
let registered
globalThis.window = { __ModuleLoader__: { load: (entry) => { registered = entry } } }
new Function(source)()
const face = registered.factory((specifier) => {
  if (specifier === 'react') return stubReact
  throw new Error(`unexpected module request: ${specifier}`)
})
const hooks = face.testHooks()
const t = hooks.t

/** Every host element under `node`, function components expanded. */
function walk(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out }
  if (node === null || typeof node !== 'object' || !('type' in node)) return out
  if (typeof node.type === 'function') return walk(node.type(node.props ?? {}), out)
  out.push(node)
  walk(node.props?.children, out)
  return out
}
const textOf = node => walk(node).flatMap(element => element.props.children.filter(child => typeof child === 'string' || typeof child === 'number')).join('')

const task = (id, status, title) => ({ id, status, title, depends: [] })
const view = { milestones: [
  { id: 'M1', title: 'Pilot milestone', tasks: [task('M1.1', 'done', 'First'), task('M1.2', 'todo', 'Second'), task('M1.3', 'todo', 'Third')] },
  { id: 'M2', title: 'Ordinary milestone', tasks: [task('M2.1', 'in_progress', 'Other')] },
] }
const pilot = (patch = {}) => ({ id: 'p1', projectId: 'proj', milestoneId: 'M1', phase: 'implementing', branch: 'pilot/m1', sessionId: 's1', taskProgress: {}, ...patch })
const laneIds = model => Object.values(model.columns).flat().map(card => card.task.id)

test('an active pilot is one Running card and its tasks leave every lane', () => {
  const model = hooks.kanbanModel(view, { pilotRuns: [pilot()] })
  assert.deepEqual(laneIds(model), ['M2.1'])
  assert.equal(model.pilotCards.length, 1)
  const [card] = model.pilotCards
  assert.deepEqual([card.id, card.title, card.done, card.total, card.cleanupOnly], ['M1', 'Pilot milestone', 1, 3, false])
  assert.deepEqual(card.rows.map(row => row.task.id), ['M1.1', 'M1.2', 'M1.3'])
  assert.equal(card.current.task.id, 'M1.2')
  assert.equal(model.totals.running, 2, 'the card counts as one beside M2.1')
  assert.equal(model.totals.done, 0)
  assert.deepEqual(model.progress, { done: 1, total: 4 })
  assert.equal(model.cards.get('M1.2').milestoneId, 'M1', 'the drawer still finds piloted tasks')
})

test('unmerged pilot marks count as done and are listed as provisional', () => {
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot({ taskProgress: { 'M1.2': { done: true } } })] }).pilotCards
  assert.equal(card.done, 2)
  assert.deepEqual(card.provisional, ['M1.2'])
  assert.equal(card.current.task.id, 'M1.3')
  const [review] = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase: 'qa' })] }).pilotCards
  assert.equal(review.current, null, 'Now: shows only while implementing')
})

test('search shows the card with its matches; a hidden chip hides it', () => {
  const searched = hooks.kanbanModel(view, { pilotRuns: [pilot()], query: 'third' })
  assert.deepEqual(searched.pilotCards[0].matches, ['M1.3'])
  assert.equal(searched.pilotCards[0].rows.length, 3, 'all rows stay; matches are highlighted')
  assert.deepEqual(hooks.kanbanModel(view, { pilotRuns: [pilot()], query: 'other' }).pilotCards, [])
  assert.deepEqual(hooks.kanbanModel(view, { pilotRuns: [pilot()], hidden: ['M1'] }).pilotCards, [])
})

test('done and aborted pilots return tasks to the lanes; kept cleanup keeps a cleanup-only card', () => {
  for (const phase of ['done', 'aborted']) {
    const model = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase })] })
    assert.deepEqual(model.pilotCards, [])
    assert.deepEqual(laneIds(model).sort(), ['M1.1', 'M1.2', 'M1.3', 'M2.1'])
  }
  const cleanup = { worktree: { state: 'kept', path: '/wt', message: 'dirty' }, branch: { state: 'removed', name: 'pilot/m1' }, session: { state: 'removed', id: 's1' }, at: 1, dismissedAt: null }
  const kept = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase: 'done', cleanup })] })
  assert.equal(kept.pilotCards.length, 1)
  assert.equal(kept.pilotCards[0].cleanupOnly, true)
  assert.deepEqual(kept.pilotCards[0].rows, [])
  assert.deepEqual(laneIds(kept).sort(), ['M1.1', 'M1.2', 'M1.3', 'M2.1'])
  const dismissed = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase: 'done', cleanup: { ...cleanup, dismissedAt: 2 } })] })
  assert.deepEqual(dismissed.pilotCards, [])
})

test('the newest active run per milestone wins over an older terminal one', () => {
  const model = hooks.kanbanModel(view, { pilotRuns: [pilot({ id: 'new' }), pilot({ id: 'old', phase: 'aborted' })] })
  assert.equal(model.pilotCards[0].pilot.id, 'new')
})

test('status block per phase', () => {
  const status = patch => hooks.pilotCardStatus(pilot(patch), t)
  assert.equal(status({}), null)
  for (const phase of ['spec', 'planning', 'local_review', 'qa', 'merging']) assert.equal(status({ phase }), null, phase)
  assert.deepEqual([status({ phase: 'asking', pendingQuestion: { question: 'Scope?' } }).kind, status({ phase: 'asking' }).action], ['input', 'answer'])
  assert.equal(status({ phase: 'awaiting_approval', revisions: [{ number: 2 }] }).action, 'review-plan')
  assert.equal(status({ phase: 'awaiting_review' }).action, 'review-merge')
  const blocked = status({ phase: 'blocked', blockerReason: 'npm test fails' })
  assert.deepEqual([blocked.kind, blocked.why, blocked.action, blocked.secondary], ['blocked', 'npm test fails', 'open', 'resume'])
  for (const outcome of ['conflict', 'check-failed', 'blocked']) {
    const failed = status({ lastMerge: { outcome, text: 'Rebase stopped' } })
    assert.deepEqual([failed.kind, failed.why], ['blocked', 'Rebase stopped'], outcome)
  }
  assert.equal(status({ lastMerge: { outcome: 'merged', text: 'ok' } }), null)
  assert.deepEqual([status({ phase: 'paused' }).kind, status({ phase: 'paused' }).action], ['stopped', 'resume'])
  assert.equal(status({ phase: 'qa', goalDisarmed: true }).kind, 'stopped')
  const cleanup = { worktree: { state: 'kept', path: '/wt', message: 'dirty tree' }, branch: { state: 'kept', name: 'b', message: 'checked out' }, session: { state: 'removed', id: 's1' }, at: 1, dismissedAt: null }
  const kept = status({ phase: 'done', cleanup })
  assert.deepEqual([kept.kind, kept.action, kept.secondary], ['cleanup', 'retry', 'dismiss'])
  assert.match(kept.why, /dirty tree/)
  assert.match(kept.why, /checked out/)
  assert.equal(status({ phase: 'done', cleanup: { ...cleanup, dismissedAt: 3 } }), null)
})

const actionsLog = []
const actions = Object.fromEntries(['open', 'resume', 'retry', 'dismiss', 'chat'].map(name => [name, p => actionsLog.push([name, p.id])]))
actions.openTask = id => actionsLog.push(['openTask', id])
actions.busy = null

test('the card header shows id, title, step, progress and current task; the list starts collapsed', () => {
  storage.clear()
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot()] }).pilotCards
  const element = hooks.pilotRunningCard({ card, actions, t })
  const nodes = walk(element)
  assert.equal(element.props['data-pilot-card'], 'M1')
  const head = nodes.find(node => node.type === 'button' && 'aria-expanded' in node.props)
  assert.equal(head.props['aria-expanded'], false)
  assert.match(textOf(element), /M1Pilot milestone/)
  assert.match(textOf(element), /1 \/ 3 done/)
  assert.match(textOf(element), /Now: M1\.2 Second/)
  assert.equal(nodes.some(node => node.type === 'ul'), false)
  head.props.onClick()
  assert.equal(storage.get('dsh-roadmap-board.pilot-card.proj.M1'), '1')
})

test('a remembered open card lists its rows; a row opens the task drawer', () => {
  storage.set('dsh-roadmap-board.pilot-card.proj.M1', '1')
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot({ taskProgress: { 'M1.2': { done: true } } })] }).pilotCards
  const nodes = walk(hooks.pilotRunningCard({ card, actions, t }))
  const rows = nodes.filter(node => node.props['data-kanban-task'])
  assert.deepEqual(rows.map(row => row.props['data-kanban-task']), ['M1.1', 'M1.2', 'M1.3'])
  assert.match(textOf(rows[1]), /Done \(unmerged\)/)
  actionsLog.length = 0
  rows[2].props.onClick()
  assert.deepEqual(actionsLog, [['openTask', 'M1.3']])
  storage.clear()
})

test('search opens the card and highlights matching rows', () => {
  storage.clear()
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot()], query: 'third' }).pilotCards
  const nodes = walk(hooks.pilotRunningCard({ card, actions, t }))
  const items = nodes.filter(node => node.type === 'li')
  assert.equal(items.length, 3)
  assert.deepEqual(items.map(item => item.props.className ?? ''), ['', '', 'rb-pilot-card-match'])
})

test('the status block buttons call the matching actions', () => {
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase: 'blocked', blockerReason: 'No git' })] }).pilotCards
  const nodes = walk(hooks.pilotRunningCard({ card, actions, t }))
  const block = nodes.find(node => String(node.props.className ?? '').includes('rb-pilot-card-status-blocked'))
  assert.equal(block.props.role, 'alert')
  actionsLog.length = 0
  for (const button of nodes.filter(node => node.props['data-pilot-card-action'])) button.props.onClick()
  assert.deepEqual(actionsLog, [['open', 'p1'], ['resume', 'p1'], ['chat', 'p1'], ['open', 'p1']])
})

test('a cleanup-only card has no task list or toggle, and offers Retry and Dismiss', () => {
  const cleanup = { worktree: { state: 'kept', path: '/wt', message: 'dirty' }, branch: { state: 'removed', name: 'b' }, session: { state: 'removed', id: 's1' }, at: 1, dismissedAt: null }
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase: 'done', cleanup })] }).pilotCards
  const nodes = walk(hooks.pilotRunningCard({ card, actions, t }))
  assert.equal(nodes.some(node => 'aria-expanded' in node.props), false)
  assert.deepEqual(nodes.filter(node => node.props['data-pilot-card-action']).map(node => node.props['data-pilot-card-action']), ['retry', 'dismiss'])
  assert.match(textOf(nodes[0]), /Kept worktree: dirty/)
})

test('Running lists the pilot cards first and counts them', () => {
  const model = hooks.kanbanModel(view, { pilotRuns: [pilot()] })
  const column = hooks.kanbanColumnView({ id: 'running', cards: model.columns.running, pilotCards: model.pilotCards, pilotActions: actions, collapsed: false, t, onOpen: () => {} })
  assert.equal(column.props['aria-label'], 'Running, 2 tasks')
  const items = walk(column).filter(node => node.type === 'li')
  assert.ok(walk(items[0]).some(node => node.props['data-pilot-card'] === 'M1'))
})

test('a merge notice fires once, after the cleanup is recorded, and never for kept items', () => {
  const seen = new Set()
  assert.deepEqual(hooks.pilotMergeNotices(seen, [pilot()], t), [])
  assert.deepEqual(hooks.pilotMergeNotices(seen, [pilot({ phase: 'done', lastMerge: { outcome: 'merged', text: 'Merged pilot/m1 into main as abc1234.' } })], t), [], 'no cleanup yet')
  const cleanup = { worktree: { state: 'removed', path: '/wt' }, branch: { state: 'removed', name: 'b' }, session: { state: 'removed', id: 's1' }, at: 1, dismissedAt: null }
  const done = pilot({ phase: 'done', lastMerge: { outcome: 'merged', text: 'Merged pilot/m1 into main as abc1234.' }, cleanup })
  assert.deepEqual(hooks.pilotMergeNotices(seen, [done], t), ['M1: Merged pilot/m1 into main as abc1234. · worktree removed, branch deleted, session archived'])
  assert.deepEqual(hooks.pilotMergeNotices(seen, [done], t), [], 'once only')
  const other = new Set(['p1'])
  assert.deepEqual(hooks.pilotMergeNotices(other, [pilot({ phase: 'done', cleanup: { ...cleanup, worktree: { state: 'kept', path: '/wt', message: 'x' } } })], t), [])
  assert.deepEqual(hooks.pilotMergeNotices(new Set(), [done], t), [], 'a pilot never seen active gives no notice')
})

test('during a search the header still closes and reopens the card, without saving the choice', () => {
  storage.clear()
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot()], query: 'third' }).pilotCards
  const render = stateful()
  const head = () => walk(render(() => hooks.pilotRunningCard({ card, actions, t }))).find(node => 'aria-expanded' in node.props)
  assert.equal(head().props['aria-expanded'], true, 'a match opens the card')
  head().props.onClick()
  assert.equal(head().props['aria-expanded'], false, 'the header closes it while the match stays')
  head().props.onClick()
  assert.equal(head().props['aria-expanded'], true)
  assert.equal(storage.has('dsh-roadmap-board.pilot-card.proj.M1'), false, 'a search toggle is not the remembered choice')
})

test('busy status buttons stay focusable and inert', () => {
  const cleanup = { worktree: { state: 'kept', path: '/wt', message: 'dirty' }, branch: { state: 'removed', name: 'b' }, session: { state: 'removed', id: 's1' }, at: 1, dismissedAt: null }
  const [card] = hooks.kanbanModel(view, { pilotRuns: [pilot({ phase: 'done', cleanup })] }).pilotCards
  const nodes = walk(hooks.pilotRunningCard({ card, actions: { ...actions, busy: 'retry:p1' }, t }))
  const buttons = nodes.filter(node => node.props['data-pilot-card-action'])
  assert.deepEqual(buttons.map(button => [button.props.disabled, button.props['aria-disabled']]), [[undefined, 'true'], [undefined, 'true']])
  actionsLog.length = 0
  for (const button of buttons) button.props.onClick()
  assert.deepEqual(actionsLog, [])
})

test('a disarmed goal shows no Resume while the board merges', () => {
  assert.equal(hooks.pilotCardStatus(pilot({ phase: 'merging', goalDisarmed: true }), t), null)
  assert.equal(hooks.pilotCardStatus(pilot({ phase: 'implementing', goalDisarmed: true }), t).action, 'resume')
})
