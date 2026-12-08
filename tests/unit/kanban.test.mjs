/**
 * Unit tests for the M9.1 Kanban board (client.js): the column rules from
 * docs/superpowers/specs/2026-11-29-kanban-board-design.md, the filters
 * (search, milestone chips, collapsed Done), the card flags, the drawer's
 * reuse of the existing task controls, and the English copy.
 *
 * The bundle loads through a stub module loader and a stub `react` whose
 * hooks return their initial value, as in client.test.mjs.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const source = readFileSync(resolve(root, 'client.js'), 'utf8')

function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && typeof child !== 'boolean')
  return { type, props: { ...(props ?? {}), children: flat } }
}
const stubReact = {
  createElement,
  Fragment: Symbol('Fragment'),
  useCallback: fn => fn,
  useEffect: () => undefined,
  useMemo: fn => fn(),
  useRef: value => ({ current: value }),
  useState: value => [typeof value === 'function' ? value() : value, () => {}],
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
}

let registered
globalThis.window = { __ModuleLoader__: { load: (entry) => { registered = entry } } }
new Function(source)()
const face = registered.factory((specifier) => {
  if (specifier === 'react') return stubReact
  throw new Error(`unexpected module request: ${specifier}`)
})
const hooks = face.testHooks()
const t = hooks.t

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
function textOf(node, depth = 0) {
  if (node === null || node === undefined || depth > 40) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(child => textOf(child, depth)).join('')
  if (typeof node !== 'object') return ''
  if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}), depth + 1)
  return textOf(node.props?.children, depth + 1)
}
/** Every element in a tree, function components expanded. */
function expand(node, out = [], depth = 0) {
  if (node === null || node === undefined || typeof node !== 'object' || depth > 60) return out
  if (Array.isArray(node)) {
    for (const child of node) expand(child, out, depth)
    return out
  }
  out.push(node)
  if (typeof node.type === 'function') return expand(node.type(node.props ?? {}), out, depth + 1)
  return expand(node.props?.children, out, depth + 1)
}

const task = (id, status, extra = {}) => ({
  id, title: `Task ${id}`, description: '', doneWhen: null, depends: [], status, claim: null, lastSummary: null, timeline: [], ...extra,
})
const claim = (sessionId) => ({ sessionId, worktree: '/w', branch: 'task/x', at: 1 })

/** Every column populated, two milestones. */
const VIEW = {
  v: 1,
  project: { projectId: 'p1', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md', baseCommit: 'abcdef1234' },
  title: 'Demo',
  errors: [],
  milestones: [
    {
      id: 'M1', title: 'Foundation', progress: { done: 2, total: 5 },
      tasks: [
        task('M1.1', 'done'),
        task('M1.2', 'done', { depends: ['M1.1'] }),
        task('M1.3', 'todo', { depends: ['M1.2'] }), // ready
        task('M1.4', 'todo', { depends: ['M1.3', 'M2.1'] }), // locked
        task('M1.5', 'review', { claim: claim('session-aa11'), lastSummary: 'all green' }),
      ],
    },
    {
      id: 'M2', title: 'Second', progress: { done: 0, total: 3 },
      tasks: [
        task('M2.1', 'in_progress', { claim: claim('session-bb22') }),
        task('M2.2', 'blocked', { claim: claim('session-cc33') }),
        task('M2.3', 'todo', { depends: ['M9.9'] }), // unknown dependency → locked
      ],
    },
  ],
  removedTasks: [task('M0.1', 'in_progress', { claim: claim('session-old') })],
  updatedAt: 5,
}

/* ── column rules ─────────────────────────────────────────────────────────── */

test('the five columns are in design order', () => {
  assert.deepEqual(hooks.kanbanColumns(), ['locked', 'ready', 'running', 'review', 'done'])
})

test('column rules: todo splits by dependencies and claim; running holds in_progress and blocked', () => {
  const index = hooks.taskIndex(VIEW)
  const col = (id) => hooks.kanbanColumn(index.get(id), index)
  assert.equal(col('M1.1'), 'done')
  assert.equal(col('M1.3'), 'ready', 'todo, no claim, every dependency done')
  assert.equal(col('M1.4'), 'locked', 'todo with a dependency not done')
  assert.equal(col('M2.3'), 'locked', 'an unknown dependency is not done')
  assert.equal(col('M2.1'), 'running')
  assert.equal(col('M2.2'), 'running', 'blocked is in Running (with a flag)')
  assert.equal(col('M1.5'), 'review')
})

test('column rules: edge cases', () => {
  const index = new Map([['A', { id: 'A', status: 'done' }], ['B', { id: 'B', status: 'review' }]])
  assert.equal(hooks.kanbanColumn({ id: 'x', status: 'todo', depends: [], claim: null }, index), 'ready', 'no dependencies')
  assert.equal(hooks.kanbanColumn({ id: 'x', status: 'todo' }, index), 'ready', 'missing depends/claim fields')
  assert.equal(hooks.kanbanColumn({ id: 'x', status: 'todo', depends: ['A'] }, index), 'ready')
  assert.equal(hooks.kanbanColumn({ id: 'x', status: 'todo', depends: ['A', 'B'] }, index), 'locked', 'a dependency in review is not done')
  assert.equal(hooks.kanbanColumn({ id: 'x', status: 'todo', depends: [], claim: claim('s') }, index), 'locked', 'a claimed todo cannot be started')
  assert.equal(hooks.kanbanColumn({ id: 'x', status: 'weird' }, index), 'locked', 'an unknown status is not dropped')
  assert.equal(hooks.kanbanColumn({ id: 'x', status: 'todo', depends: ['A'] }, undefined), 'locked', 'no index: nothing is known done')
})

test('the model places every roadmap task once and leaves removed tasks out', () => {
  const model = hooks.kanbanModel(VIEW)
  const ids = (column) => model.columns[column].map(card => card.task.id)
  assert.deepEqual(ids('locked'), ['M1.4', 'M2.3'])
  assert.deepEqual(ids('ready'), ['M1.3'])
  assert.deepEqual(ids('running'), ['M2.1', 'M2.2'])
  assert.deepEqual(ids('review'), ['M1.5'])
  assert.deepEqual(ids('done'), ['M1.1', 'M1.2'])
  assert.deepEqual(model.totals, { locked: 2, ready: 1, running: 2, review: 1, done: 2 })
  assert.equal(model.total, 8)
  assert.equal(model.shown, 8)
  assert.equal(model.cards.has('M0.1'), false, 'removed tasks are not on the board')
})

test('milestone colours come from a fixed palette by milestone order', () => {
  const model = hooks.kanbanModel(VIEW)
  assert.deepEqual(model.chips.map(chip => [chip.id, chip.swatch, chip.done, chip.total]), [['M1', 'rb-kb-m0', 2, 5], ['M2', 'rb-kb-m1', 0, 3]])
  assert.equal(model.cards.get('M2.1').swatch, 'rb-kb-m1')
  const many = { ...VIEW, milestones: Array.from({ length: 10 }, (_, i) => ({ id: `M${i}`, title: '', tasks: [] })) }
  assert.deepEqual(hooks.kanbanModel(many).chips.map(chip => chip.swatch).slice(7), ['rb-kb-m7', 'rb-kb-m0', 'rb-kb-m1'])
})

/* ── flags ────────────────────────────────────────────────────────────────── */

test('flags: blocked and waiting-for on locked cards', () => {
  const model = hooks.kanbanModel(VIEW)
  assert.deepEqual(model.cards.get('M2.1').flags, { blocked: false, waiting: [], droppedDeps: [] })
  assert.equal(model.cards.get('M2.2').flags.blocked, true)
  assert.deepEqual(model.cards.get('M1.4').flags.waiting, ['M1.3', 'M2.1'])
  assert.deepEqual(model.cards.get('M2.3').flags.waiting, ['M9.9'])
  assert.deepEqual(model.cards.get('M1.3').flags.waiting, [], 'only locked cards wait')
})

/* ── filters ──────────────────────────────────────────────────────────────── */

test('search matches id or title, case-insensitively, and keeps totals unfiltered', () => {
  const byId = hooks.kanbanModel(VIEW, { query: '  m2.  ' })
  assert.deepEqual(KANBANS(byId), ['M2.3', 'M2.1', 'M2.2'])
  assert.equal(byId.shown, 3)
  assert.equal(byId.total, 8)
  assert.deepEqual(byId.totals, { locked: 2, ready: 1, running: 2, review: 1, done: 2 })
  const titled = { ...VIEW, milestones: [{ ...VIEW.milestones[0], tasks: [task('M1.1', 'todo', { title: 'Export CSV' })] }] }
  assert.deepEqual(KANBANS(hooks.kanbanModel(titled, { query: 'csv' })), ['M1.1'])
  assert.deepEqual(KANBANS(hooks.kanbanModel(titled, { query: 'pdf' })), [])
})

test('milestone chips hide that milestone; hidden chips stay listed', () => {
  const model = hooks.kanbanModel(VIEW, { hidden: ['M1'] })
  assert.deepEqual(KANBANS(model), ['M2.3', 'M2.1', 'M2.2'])
  assert.deepEqual(model.chips.map(chip => [chip.id, chip.hidden]), [['M1', true], ['M2', false]])
  const both = hooks.kanbanModel(VIEW, { hidden: ['M1'], query: 'M2.2' })
  assert.deepEqual(KANBANS(both), ['M2.2'])
})

/** Every shown card id, column by column. */
function KANBANS(model) {
  return hooks.kanbanColumns().flatMap(column => model.columns[column].map(card => card.task.id))
}

/* ── components ───────────────────────────────────────────────────────────── */

test('Done is collapsed to a rail with its count; open, it lists its cards and can collapse', () => {
  const model = hooks.kanbanModel(VIEW)
  const props = { id: 'done', cards: model.columns.done, t, busy: false, startingId: null, selectedId: null, onOpen: () => {}, onToggle: () => {} }
  const collapsed = hooks.kanbanColumnView({ ...props, collapsed: true })
  const rail = walk(collapsed).find(node => node.type === 'button')
  assert.equal(rail.props['aria-expanded'], false)
  assert.equal(rail.props['aria-label'], 'Show the Done column (2)')
  assert.equal(walk(collapsed).some(node => node.type === hooks.kanbanCard), false, 'no cards while collapsed')
  const open = hooks.kanbanColumnView({ ...props, collapsed: false })
  // M16: open, Done lists its cards under milestone groups (tests/unit/done-groups-client.test.mjs).
  const groups = walk(open).find(node => Array.isArray(node.props?.groups))
  assert.equal(groups.props.groups.flatMap(group => group.cards).length, 2)
  assert.ok(walk(open).some(node => node.type === 'button' && node.props['aria-label'] === 'Collapse the Done column'))
  assert.match(textOf(open), /Done2Approved/)
})

test('an empty column says so', () => {
  const view = hooks.kanbanColumnView({ id: 'review', cards: [], collapsed: false, t, onOpen: () => {} })
  assert.match(textOf(view), /No tasks/)
  assert.equal(view.props['aria-label'], 'Review, 0 tasks')
})

test('a card shows milestone colour, id, clamped title, claimant and its flags', () => {
  const card = hooks.kanbanModel(VIEW).cards.get('M2.2')
  const opened = []
  const element = hooks.kanbanCard({ card, selected: true, busy: false, startingId: null, onOpen: id => opened.push(id), t })
  assert.match(element.props.className, /rb-kb-card rb-kb-m1/)
  assert.equal(element.props.tabIndex, 0)
  assert.equal(element.props['aria-current'], 'true')
  assert.equal(element.props['aria-label'], 'M2.2: Task M2.2 (Running)')
  const nodes = walk(element)
  assert.ok(nodes.some(node => node.props.className === 'rb-kb-tag' && textOf(node) === 'M2.2'))
  assert.ok(nodes.some(node => node.props.className === 'rb-kb-cardtitle' && textOf(node) === 'Task M2.2'))
  assert.ok(nodes.some(node => node.props.className === 'rb-kb-avatar' && node.props.title === 'Claimed by session-cc33'))
  assert.ok(nodes.some(node => /flag-blocked/.test(node.props.className ?? '') && textOf(node) === 'Blocked'))
  // Status is shape + text too: every flag carries an SVG glyph.
  for (const flag of nodes.filter(node => /rb-kb-flag /.test(node.props.className ?? ''))) {
    assert.ok(expand(flag).some(node => node.type === 'svg'), 'flag glyph')
  }
  element.props.onClick()
  element.props.onKeyDown({ key: 'Enter', target: 'self', currentTarget: 'self', preventDefault() {} })
  element.props.onKeyDown({ key: 'Enter', target: 'child', currentTarget: 'self', preventDefault() {} })
  assert.deepEqual(opened, ['M2.2', 'M2.2'], 'click and Enter on the card open it; Enter inside a child does not')
})

test('a locked card says what it waits for; ready offers Start; review offers Review', () => {
  const model = hooks.kanbanModel(VIEW)
  const locked = hooks.kanbanCard({ card: model.cards.get('M1.4'), t, onOpen: () => {} })
  assert.match(textOf(locked), /Waiting for M1\.3, M2\.1/)
  const many = hooks.kanbanModel({ ...VIEW, milestones: [{ id: 'M1', title: '', tasks: [task('A', 'todo', { depends: ['x', 'y', 'z'] })] }] })
  assert.match(textOf(hooks.kanbanCard({ card: many.cards.get('A'), t, onOpen: () => {} })), /Waiting for x, y \+1/)

  const started = []
  const ready = hooks.kanbanCard({ card: model.cards.get('M1.3'), t, onOpen: () => started.push('open'), onStart: id => started.push(id) })
  const start = walk(ready).find(node => node.type === 'button')
  assert.match(textOf(start), /Start/)
  let stopped = false
  start.props.onClick({ stopPropagation: () => { stopped = true } })
  assert.deepEqual(started, ['M1.3'], 'Start does not also open the drawer')
  assert.equal(stopped, true)
  // Without the start capability there is no Start button.
  assert.equal(walk(hooks.kanbanCard({ card: model.cards.get('M1.3'), t, onOpen: () => {} })).some(node => node.type === 'button'), false)

  const opened = []
  const review = hooks.kanbanCard({ card: model.cards.get('M1.5'), t, onOpen: id => opened.push(id) })
  const button = walk(review).find(node => node.type === 'button')
  assert.equal(textOf(button), 'Review')
  button.props.onClick({ stopPropagation() {} })
  assert.deepEqual(opened, ['M1.5'])
  const done = hooks.kanbanCard({ card: model.cards.get('M1.1'), t, onOpen: () => {} })
  assert.match(done.props.className, /rb-kb-card-done/)
})

test('the attention strip lists blockers, each opening its task', () => {
  const model = hooks.kanbanModel(VIEW)
  const opened = []
  const strip = hooks.kanbanAttention({ model, onOpen: id => opened.push(id), t })
  assert.match(textOf(strip), /Needs your attention1 blocked/)
  const buttons = walk(strip).filter(node => node.type === 'button')
  assert.deepEqual(buttons.map(node => textOf(node)), ['M2.2'])
  buttons[0].props.onClick()
  assert.deepEqual(opened, ['M2.2'])
  const calm = { ...VIEW, milestones: [VIEW.milestones[0]] }
  assert.equal(hooks.kanbanAttention({ model: hooks.kanbanModel(calm), onOpen() {}, t }), null)
})

test('the drawer reuses the blocker notice, task card (review, criteria, deps, timeline, actions) and a close button', () => {
  const view = { ...VIEW }
  const model = hooks.kanbanModel(view)
  const card = model.cards.get('M1.5')
  const closed = []
  const drawer = hooks.kanbanDrawer({
    card, model, view, projectId: 'p1', now: 10, busy: false, t,
    handlers: { approve: () => Promise.resolve(), feedback: () => Promise.resolve(), run() {} },
    feedback: null, notice: null, actionError: null, onClose: () => closed.push(true), onFeedbackLinked() {},
  })
  assert.equal(drawer.type, 'aside')
  assert.equal(drawer.props.role, 'dialog')
  assert.equal(drawer.props['aria-label'], 'Task M1.5: Task M1.5')
  const nodes = walk(drawer)
  const attentionNode = nodes.find(node => node.type?.name === 'AttentionContent')
  assert.deepEqual([...attentionNode.props.index.keys()], ['M1.5'], 'scoped to this task only')
  const taskCard = nodes.find(node => node.type?.name === 'TaskCard')
  assert.equal(taskCard.props.expanded, true)
  assert.equal(taskCard.props.task.id, 'M1.5')
  const text = textOf(drawer)
  assert.match(text, /Summary from the agent/, 'ReviewBox')
  assert.match(text, /Approve/)
  assert.match(text, /Hide timeline/, 'timeline shown open in the drawer')
  const close = nodes.find(node => node.type === 'button' && node.props['aria-label'] === 'Close task details')
  close.props.onClick()
  assert.deepEqual(closed, [true])
})

test('the drawer of a done task offers Give feedback and, once asked, the milestone feedback form', () => {
  const model = hooks.kanbanModel(VIEW)
  const props = {
    card: model.cards.get('M1.1'), model, view: VIEW, projectId: 'p1', now: 10, busy: false, t,
    handlers: { openFeedback() {}, run() {} },
    notice: null, actionError: null, onClose() {}, onFeedbackLinked() {},
  }
  assert.match(textOf(hooks.kanbanDrawer({ ...props, feedback: null })), /Give feedback/)
  const asked = hooks.kanbanDrawer({ ...props, feedback: { taskId: 'M1.1', milestoneId: 'M1', nonce: 3 } })
  const inbox = walk(asked).find(node => node.type?.name === 'FeedbackInbox')
  assert.ok(inbox, 'the inbox renders in the drawer')
  assert.deepEqual(inbox.props.capture, { nonce: 3, sourceTaskId: 'M1.1' })
  assert.equal(inbox.props.milestone.id, 'M1')
})

test('the board renders header, chips, five columns (Done collapsed) for a seeded project store', () => {
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, VIEW)
  const board = hooks.kanbanBoard({ store, projects: [{ projectId: 'p1', repoName: 'repo' }], onSelectProject() {}, t })
  const nodes = expand(board)
  const columns = nodes.filter(node => node.type === 'section' && typeof node.props['data-kanban-column'] === 'string')
  assert.deepEqual(columns.map(node => node.props['data-kanban-column']), ['locked', 'ready', 'running', 'review', 'done'])
  assert.match(columns[4].props.className, /rb-kb-collapsed/)
  // Search and Filter are icon buttons; the field and the chip popover open on demand (see client.test.mjs).
  const search = nodes.find(node => node.type === 'button' && node.props['aria-label'] === 'Search tasks')
  assert.equal(search.props['aria-keyshortcuts'], '/')
  assert.equal(search.props['aria-expanded'], false)
  const filter = nodes.find(node => node.type === 'button' && node.props['aria-label'] === 'Filters')
  assert.equal(filter.props['aria-haspopup'], 'dialog')
  assert.equal(filter.props['aria-expanded'], false)
  assert.equal(nodes.some(node => node.type === 'input' && node.props.type === 'search'), false, 'collapsed until asked')
  assert.ok(nodes.some(node => node.type === 'button' && node.props['aria-label'] === 'Reload'))
  assert.equal(nodes.some(node => node.props?.['aria-label'] === 'Open full board'), false, 'the full board has no Open full board')
  const text = textOf(board)
  assert.match(text, /2\/8 done · 25%/)
  assert.ok(nodes.some(node => node.props?.role === 'img' && node.props['aria-label'] === 'Tasks by column: Locked 2, Ready 1, Running 2, Review 1, Done 2'))
  assert.equal(nodes.some(node => node.type === 'aside'), false, 'no drawer until a card is opened')
  hooks.clear()
})

test('compact chips show visible counts and jump using only the board scroller', () => {
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, VIEW)
  let opened
  const board = hooks.kanbanBoard({ store, projects: [], compact: true, onOpenFull: id => { opened = id }, t })
  const nodes = expand(board)
  const chips = nodes.filter(node => node.props['data-kanban-jump'] !== undefined)
  assert.deepEqual(chips.map(node => textOf(node)), ['Locked2', 'Ready1', 'Running2', 'Review1', 'Done2'])
  const scroller = nodes.find(node => node.props.className === 'rb-kb-board')
  const calls = []
  const review = {
    getBoundingClientRect: () => ({ left: 940 }),
    focus: options => calls.push(['focus', options]),
  }
  scroller.props.ref.current = {
    querySelector(selector) { assert.equal(selector, '[data-kanban-column="review"]'); return review },
    getBoundingClientRect: () => ({ left: 10 }),
    scrollLeft: 200, clientLeft: 0,
    scrollBy: options => calls.push(['scroll', options]),
  }
  chips[3].props.onClick()
  assert.deepEqual(calls, [['focus', { preventScroll: true }], ['scroll', { left: 930 }]])
  nodes.find(node => node.type === 'button' && node.props['aria-label'] === 'Open full board').props.onClick()
  assert.equal(opened, 'p1')
  hooks.clear()
})

test('compact Open full board: a refused selectPanel is reported, never thrown', () => {
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, VIEW)
  const board = hooks.kanbanBoard({ store, projects: [], compact: true, t,
    onOpenFull: () => { throw new Error('layout.selectPanel: main panel "dsh-roadmap-board" is not registered') } })
  const open = expand(board).find(node => node.type === 'button' && node.props['aria-label'] === 'Open full board')
  assert.doesNotThrow(() => open.props.onClick())
  assert.equal(hooks.copy['error.open-board-failed'], 'Could not open the full board.')
  hooks.clear()
})

test('compact shortcuts live on the compact root; the full board keeps none there', () => {
  hooks.clear()
  const store = hooks.pickedStore('p1')
  hooks.seedView(store, VIEW)
  const compactRoot = expand(hooks.kanbanBoard({ store, projects: [], compact: true, onOpenFull: () => {}, t }))
    .find(node => node.props?.['data-roadmap-kanban'] !== undefined)
  assert.match(compactRoot.props.className, /rb-kb-compact/)
  assert.equal(typeof compactRoot.props.onKeyDown, 'function')
  // The field is collapsed until asked; '/' is claimed here (revealing and focusing it is tested with real hooks in client.test.mjs).
  const search = expand(compactRoot).find(node => node.type === 'button' && node.props['aria-label'] === 'Search tasks')
  assert.equal(search.props['aria-keyshortcuts'], '/')
  let prevented = 0
  compactRoot.props.onKeyDown({ key: '/', target: { tagName: 'DIV' }, preventDefault: () => { prevented += 1 } })
  assert.equal(prevented, 1)
  const fullRoot = expand(hooks.kanbanBoard({ store, projects: [], t }))
    .find(node => node.props?.['data-roadmap-kanban'] !== undefined)
  assert.equal(fullRoot.props.onKeyDown, undefined, 'the full board listens on the document instead')
  hooks.clear()
})

test('the panel picks the remembered project while known, else the first', () => {
  const list = [{ projectId: 'a' }, { projectId: 'b' }]
  assert.equal(hooks.pickProject(list, 'b'), 'b')
  assert.equal(hooks.pickProject(list, 'gone'), 'a')
  assert.equal(hooks.pickProject([], 'b'), null)
  // Before GET /projects answers, the panel says it is loading.
  assert.match(textOf(hooks.kanbanPanel({ t })), /Loading the board/)
})

test('the panel icon is an SVG at the size the sidebar asks for', () => {
  const icon = hooks.kanbanIcon({ size: 20 })
  assert.equal(icon.type, 'svg')
  assert.equal(icon.props.width, 20)
  assert.equal(icon.props.stroke, 'currentColor')
  assert.equal(icon.props['aria-hidden'], 'true')
})

test('keys: Escape closes the drawer, leaves a field first, and never fires mid-composition; / focuses search', () => {
  const key = (k, extra = {}) => ({ key: k, target: { tagName: 'DIV' }, ...extra })
  const field = { tagName: 'textarea' }
  assert.equal(hooks.kanbanKeyAction(key('Escape'), { selected: 'M1.1' }), 'close')
  assert.equal(hooks.kanbanKeyAction(key('Escape'), { selected: null }), null, 'nothing to close')
  assert.equal(hooks.kanbanKeyAction(key('Escape', { target: field }), { selected: 'M1.1' }), 'blur', 'typed text is kept')
  assert.equal(hooks.kanbanKeyAction(key('Escape', { target: { isContentEditable: true } }), { selected: 'M1.1' }), 'blur')
  assert.equal(hooks.kanbanKeyAction(key('Escape', { isComposing: true }), { selected: 'M1.1' }), null, 'IME composition')
  assert.equal(hooks.kanbanKeyAction(key('Escape', { keyCode: 229 }), { selected: 'M1.1' }), null)
  assert.equal(hooks.kanbanKeyAction(key('Escape', { defaultPrevented: true }), { selected: 'M1.1' }), null, 'a field handled it (search clears)')
  assert.equal(hooks.kanbanKeyAction(key('/'), {}), 'search')
  assert.equal(hooks.kanbanKeyAction(key('/', { target: { tagName: 'INPUT' } }), {}), null, 'typing a slash')
  assert.equal(hooks.kanbanKeyAction(key('/', { metaKey: true }), {}), null)
  assert.equal(hooks.kanbanKeyAction(key('/', { ctrlKey: true }), {}), null)
  assert.equal(hooks.kanbanKeyAction(key('a'), { selected: 'M1.1' }), null)
})

test('the attention strip ignores removed tasks even when blocked', () => {
  const model = hooks.kanbanModel({ ...VIEW, milestones: [VIEW.milestones[0]], removedTasks: [task('M0.1', 'blocked')] })
  const strip = hooks.kanbanAttention({ model, onOpen() {}, t })
  assert.equal(strip, null, 'a removed task is not on the Kanban attention strip')
})

const loadClient = () => ({ hooks })
const SAMPLE_VIEW = VIEW

test('CompactRoadmap renders KanbanBoard directly with no Project tools toggle', () => {
  const { hooks } = loadClient()
  const tree = hooks.compactRoadmap({ sessionId: 's1', openSession: async () => ({ ok: true }), onOpenFull: () => {}, chat: null, t: hooks.t })
  const text = textOf(tree)
  assert.doesNotMatch(text, /Project tools|Back to board/)
  assert.ok(walk(tree).some(node => node.type === hooks.kanbanBoard))
})

test('KanbanModel carries only blocker and dependency flags (no questions or revisions flags)', () => {
  const { hooks } = loadClient()
  const model = hooks.kanbanModel(SAMPLE_VIEW)
  for (const card of model.cards.values()) {
    assert.equal('questions' in card.flags, false)
    assert.equal('revisions' in card.flags, false)
  }
})

test('KanbanBoard neither polls /questions on a 5s interval nor refreshes projects on view.updatedAt', () => {
  const slots = []
  let cursor = 0
  let queue = []
  const changed = (before, deps) => before === undefined || deps === undefined || deps.length !== before.length || deps.some((dep, i) => !Object.is(dep, before[i]))
  const intervals = []
  const oldSetInterval = globalThis.setInterval
  const oldClearInterval = globalThis.clearInterval
  globalThis.setInterval = (_fn, ms) => { intervals.push(ms); return ms }
  globalThis.clearInterval = () => {}
  const localFace = registered.factory((specifier) => {
    if (specifier !== 'react') throw new Error(`unexpected module request: ${specifier}`)
    return {
      ...stubReact,
      useState(initial) {
        const at = cursor++
        if (!(at in slots)) slots[at] = { value: typeof initial === 'function' ? initial() : initial }
        return [slots[at].value, (next) => { slots[at].value = typeof next === 'function' ? next(slots[at].value) : next }]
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
  })
  const h = localFace.testHooks()
  const flushEffects = () => {
    const run = queue
    queue = []
    for (const fn of run) fn()
  }
  const oldFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ start: false, reports: [], projects: [] }) })
  let projectRefreshes = 0
  try {
    const store = h.pickedStore('p1')
    h.seedView(store, { ...VIEW, updatedAt: 10 })
    cursor = 0
    h.kanbanBoard({ store, projects: [{ projectId: 'p1', repoName: 'repo' }], onSelectProject() {}, onRefreshProjects: () => { projectRefreshes += 1 }, t: h.t })
    flushEffects()
    assert.equal(intervals.includes(5_000), false, 'no 5s attention polling timer')
    assert.equal(projectRefreshes, 1, 'initial mount refreshes once')
    h.seedView(store, { ...VIEW, updatedAt: 20 })
    cursor = 0
    h.kanbanBoard({ store, projects: [{ projectId: 'p1', repoName: 'repo' }], onSelectProject() {}, onRefreshProjects: () => { projectRefreshes += 1 }, t: h.t })
    flushEffects()
    assert.equal(projectRefreshes, 1, 'SSE view.updatedAt change must not re-fetch projects')
  } finally {
    for (const slot of slots) slot?.cleanup?.()
    h.clear()
    globalThis.setInterval = oldSetInterval
    globalThis.clearInterval = oldClearInterval
    globalThis.fetch = oldFetch
  }
})

test('KanbanBoard fires 0 HTTP requests across 3 consecutive SSE activity frames when idle, and loads QA lazily per task', async () => {
  const slots = []
  let cursor = 0
  let queue = []
  const changed = (before, deps) => before === undefined || deps === undefined || deps.length !== before.length || deps.some((dep, i) => !Object.is(dep, before[i]))
  const localFace = registered.factory((specifier) => {
    if (specifier !== 'react') throw new Error(`unexpected module request: ${specifier}`)
    return {
      ...stubReact,
      useState(initial) {
        const at = cursor++
        if (!(at in slots)) slots[at] = { value: typeof initial === 'function' ? initial() : initial }
        return [slots[at].value, (next) => { slots[at].value = typeof next === 'function' ? next(slots[at].value) : next }]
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
  })
  const h = localFace.testHooks()
  const flushEffects = () => {
    while (queue.length > 0) {
      const run = queue
      queue = []
      for (const fn of run) fn()
    }
  }
  const calls = []
  const oldFetch = globalThis.fetch
  const oldSetInterval = globalThis.setInterval
  const oldClearInterval = globalThis.clearInterval
  globalThis.setInterval = () => 1
  globalThis.clearInterval = () => {}
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), init?.method ?? 'GET'])
    return { ok: true, status: 200, json: async () => ({ start: false, reports: [], branchHead: null, counts: {}, projects: [] }) }
  }
  try {
    const store = h.pickedStore('p1')
    h.seedView(store, { ...VIEW, updatedAt: 1 })
    const render = () => {
      cursor = 0
      const tree = expand(h.kanbanBoard({ store, projects: [{ projectId: 'p1', repoName: 'repo' }], onSelectProject() {}, onRefreshProjects() {}, t: h.t }))
      flushEffects()
      return tree
    }
    render()
    await new Promise(resolve => setImmediate(resolve))
    // Initial mount must not fire /qa-reports or /feedback when no drawer or popover is open.
    assert.equal(calls.some(([url]) => url.includes('/qa-reports')), false, '0 /qa-reports on idle mount')
    assert.equal(calls.some(([url]) => url.includes('/feedback')), false, '0 /feedback on idle mount')
    calls.length = 0

    // Push 3 consecutive SSE BoardView frames with changing activity.
    for (const [step, state] of [[2, 'working'], [3, 'idle'], [4, 'working']]) {
      const nextView = {
        ...VIEW,
        updatedAt: step,
        milestones: VIEW.milestones.map(ms => ms.id !== 'M2' ? ms : {
          ...ms,
          tasks: ms.tasks.map(tk => tk.id !== 'M2.1' ? tk : {
            ...tk,
            activity: { sessionId: 'session-bb22', name: 'lead', state, children: [] },
          }),
        }),
      }
      h.seedView(store, nextView)
      render()
    }
    await new Promise(resolve => setImmediate(resolve))
    // `/sync` is the one read an activity-only frame may trigger (the toolbar badge);
    // nothing task-scoped (QA reports, feedback) is re-fetched.
    assert.deepEqual(calls.filter(([url]) => !url.endsWith('/sync')), [], '0 task-scoped HTTP requests across 3 SSE activity frames')

    // Opening a task drawer fetches task-scoped QA reports once, and further activity frames do not re-fetch.
    const tree = render()
    tree.find(node => node.props?.['data-kanban-task'] === 'M1.5').props.onClick()
    render()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls.filter(([url]) => !url.endsWith('/sync')), [['/api/roadmap-board/projects/p1/qa-reports?taskId=M1.5', 'GET']])
    calls.length = 0

    h.seedView(store, {
      ...VIEW,
      updatedAt: 5,
      milestones: VIEW.milestones.map(ms => ms.id !== 'M1' ? ms : {
        ...ms,
        tasks: ms.tasks.map(tk => tk.id !== 'M1.5' ? tk : {
          ...tk,
          activity: { sessionId: 'session-aa11', name: 'lead', state: 'working', children: [] },
        }),
      }),
    })
    render()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls.filter(([url]) => !url.endsWith('/sync')), [], '0 /qa-reports re-fetches when only activity changes on open task')
  } finally {
    for (const slot of slots) slot?.cleanup?.()
    h.clear()
    globalThis.setInterval = oldSetInterval
    globalThis.clearInterval = oldClearInterval
    globalThis.fetch = oldFetch
  }
})

test('KanbanBoard toolbar renders Settings popover and Filter popover per-milestone Inbox drawer triggers', async () => {
  const instances = new Map()
  let active = null
  let queue = []
  const changed = (before, deps) => before === undefined || deps === undefined || deps.length !== before.length || deps.some((dep, i) => !Object.is(dep, before[i]))
  const localFace = registered.factory((specifier) => {
    if (specifier !== 'react') throw new Error(`unexpected module request: ${specifier}`)
    return {
      ...stubReact,
      useState(initial) {
        const { slots } = active
        const at = active.cursor++
        if (!(at in slots)) slots[at] = { value: typeof initial === 'function' ? initial() : initial }
        const slot = slots[at]
        return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
      },
      useRef(initial) {
        const { slots } = active
        const at = active.cursor++
        if (!(at in slots)) slots[at] = { current: initial }
        return slots[at]
      },
      useCallback(fn, deps) {
        const { slots } = active
        const at = active.cursor++
        if (!(at in slots) || changed(slots[at].deps, deps)) slots[at] = { fn, deps }
        return slots[at].fn
      },
      useEffect(fn, deps) {
        const { slots } = active
        const at = active.cursor++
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
  })
  const h = localFace.testHooks()
  function renderTree(node, path = 'root', out = [], depth = 0) {
    if (node === null || node === undefined || typeof node !== 'object' || depth > 60) return out
    if (Array.isArray(node)) {
      node.forEach((child, idx) => renderTree(child, `${path}.${idx}`, out, depth))
      return out
    }
    out.push(node)
    if (typeof node.type === 'function') {
      const id = `${path}:${node.type.name || 'fn'}:${node.props?.key ?? ''}`
      if (!instances.has(id)) instances.set(id, { slots: [], cursor: 0 })
      const prev = active
      active = instances.get(id)
      active.cursor = 0
      let rendered
      try { rendered = node.type(node.props ?? {}) } finally { active = prev }
      return renderTree(rendered, id, out, depth + 1)
    }
    return renderTree(node.props?.children, `${path}>${String(node.type)}`, out, depth + 1)
  }
  const flushEffects = () => {
    while (queue.length > 0) {
      const run = queue
      queue = []
      for (const fn of run) fn()
    }
  }
  const calls = []
  const oldFetch = globalThis.fetch
  const oldSetInterval = globalThis.setInterval
  const oldClearInterval = globalThis.clearInterval
  globalThis.setInterval = () => 1
  globalThis.clearInterval = () => {}
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), init?.method ?? 'GET', init?.body ? JSON.parse(init.body) : null])
    if (String(url).endsWith('/feedback')) {
      return { ok: true, status: 200, json: async () => ({ counts: { M1: { pending: 2, linked: 0, closed: 0, prepared: 0 }, M2: { pending: 0, linked: 0, closed: 0, prepared: 0 } } }) }
    }
    if (String(url).includes('/milestones/') && String(url).endsWith('/feedback')) {
      return { ok: true, status: 200, json: async () => ({ feedback: [] }) }
    }
    if (String(url).endsWith('/settings')) {
      return { ok: true, status: 200, json: async () => ({ ...VIEW, project: { ...VIEW.project, verifyCommand: 'npm test' } }) }
    }
    return { ok: true, status: 200, json: async () => ({ start: false, reports: [], branchHead: null, projects: [] }) }
  }
  let projectRefreshes = 0
  try {
    const store = h.pickedStore('p1')
    h.seedView(store, VIEW)
    const render = () => {
      const rootNode = { type: h.kanbanBoard, props: { store, projects: [{ projectId: 'p1', repoName: 'repo' }], onSelectProject() {}, onRefreshProjects() { projectRefreshes += 1 }, t: h.t } }
      const tree = renderTree(rootNode)
      flushEffects()
      return tree
    }

    // 1. Settings button in toolbar toggles SettingsForm popover and saves settings.
    let tree = render()
    const settingsBtn = tree.find(node => node.type === 'button' && node.props?.['aria-label'] === 'Roadmap settings')
    assert.ok(settingsBtn, 'toolbar renders Roadmap settings button')
    assert.equal(settingsBtn.props['aria-expanded'], false)
    settingsBtn.props.onClick()
    tree = render()
    const settingsPop = tree.find(node => node.props?.role === 'dialog' && node.props?.['aria-label'] === 'Roadmap settings')
    assert.ok(settingsPop, 'Settings popover opens')
    const verifyInput = tree.find(node => node.props?.name === 'verifyCommand')
    assert.ok(verifyInput, 'SettingsForm verifyCommand input is inside Settings popover')
    verifyInput.props.onChange({ target: { value: 'npm test' } })
    tree = render()
    const form = tree.find(node => node.type === 'form')
    form.props.onSubmit({ preventDefault() {} })
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(calls.some(([url, method, body]) => url === '/api/roadmap-board/projects/p1/settings' && method === 'PUT' && body?.verifyCommand === 'npm test'))

    // 2. Filter popover loads feedback counts and renders per-milestone Inbox buttons opening FeedbackInbox drawer.
    tree = render()
    const filterBtn = tree.find(node => node.type === 'button' && node.props?.['aria-label'] === 'Filters')
    filterBtn.props.onClick()
    tree = render()
    await new Promise(resolve => setImmediate(resolve))
    tree = render()
    const filterPop = tree.find(node => node.props?.role === 'dialog' && node.props?.['aria-label'] === 'Filters')
    assert.ok(filterPop, 'Filter popover opens')
    const m1InboxBtn = walk(filterPop).find(node => node.type === 'button' && node.props?.['data-kanban-inbox'] === 'M1')
    const m2InboxBtn = walk(filterPop).find(node => node.type === 'button' && node.props?.['data-kanban-inbox'] === 'M2')
    assert.ok(m1InboxBtn && m2InboxBtn, 'Filter popover includes per-milestone Inbox triggers')
    assert.equal(textOf(m1InboxBtn), 'Inbox (2)')
    assert.equal(textOf(m2InboxBtn), 'Inbox (0)')
    // WCAG 2.5.3: the accessible name contains the visible label, count included.
    assert.equal(m1InboxBtn.props['aria-label'], 'Inbox (2) — open M1 feedback inbox')
    assert.equal(m2InboxBtn.props['aria-label'], 'Inbox (0) — open M2 feedback inbox')

    m1InboxBtn.props.onClick()
    tree = render()
    assert.equal(tree.some(node => node.props?.role === 'dialog' && node.props?.['aria-label'] === 'Filters'), false, 'Filter popover closes when opening milestone inbox')
    const inboxDrawer = tree.find(node => node.type === 'aside' && node.props?.['aria-label'] === 'Feedback inbox — M1')
    assert.ok(inboxDrawer, 'Milestone FeedbackInbox drawer opens on KanbanBoard')

    // 3. The toolbar Reload refreshes the project list as well as the board.
    const refreshesBefore = projectRefreshes
    const reloadBtn = tree.find(node => node.type === 'button' && node.props?.['aria-label'] === 'Reload')
    assert.ok(reloadBtn, 'toolbar renders Reload')
    reloadBtn.props.onClick()
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(calls.some(([url, method]) => url === '/api/roadmap-board/reload' && method === 'POST'), 'Reload re-reads the board')
    assert.equal(projectRefreshes - refreshesBefore, 1, 'Reload refreshes the project list once')
  } finally {
    for (const inst of instances.values()) for (const slot of inst.slots) slot?.cleanup?.()
    h.clear()
    globalThis.setInterval = oldSetInterval
    globalThis.clearInterval = oldClearInterval
    globalThis.fetch = oldFetch
  }
})

/* ── copy and colours ─────────────────────────────────────────────────────── */

test('every kanban string exists in English copy', () => {
  const keys = Object.keys(hooks.copy).filter(key => key.startsWith('kanban.'))
  assert.ok(keys.length >= 25)
  for (const key of keys) {
    assert.equal(typeof hooks.copy[key], 'string', key)
    assert.notEqual(hooks.copy[key].trim(), '', key)
  }
  for (const key of source.matchAll(/t\('(kanban\.[\w.]+)'/g)) assert.ok(key[1] in hooks.copy, `${key[1]} in copy`)
  for (const column of hooks.kanbanColumns()) {
    assert.ok(`kanban.column.${column}` in hooks.copy && `kanban.hint.${column}` in hooks.copy, column)
  }
})

test('kanban colours are theme tokens only', () => {
  const css = source.match(/const CSS = `([\s\S]*?)`\n/)?.[1] ?? ''
  const rules = css.split('\n').filter(line => line.startsWith('.rb-kb'))
  assert.ok(rules.length > 30)
  for (const rule of rules) {
    assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(rule), false, rule)
    for (const token of rule.match(/--dsw-[a-z0-9-]+/g) ?? []) assert.match(token, /^--dsw-(?:alias-[a-z0-9-]+|radius-(?:xs|sm|md|lg|xl))$/)
  }
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.rb-kb \*/)
})
