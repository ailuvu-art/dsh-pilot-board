import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildClient } from '../../scripts/build.mjs'

// M16.1: the Done column grouped by milestone (docs/features/done-groups.md).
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
const statelessUseState = value => [typeof value === 'function' ? value() : value, () => {}]
let currentUseState = statelessUseState
/** Keeps useState slots across renders of one component. */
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

/** Every host element under `node`; function components are expanded with `render`. */
function walk(node, out = [], render = (type, props) => type(props)) {
  if (Array.isArray(node)) { for (const child of node) walk(child, out, render); return out }
  if (node === null || typeof node !== 'object' || !('type' in node)) return out
  if (typeof node.type === 'function') return walk(render(node.type, node.props ?? {}), out, render)
  out.push(node)
  walk(node.props?.children, out, render)
  return out
}

const done = (id, at, title = `Task ${id}`) => ({ id, status: 'done', title, depends: [], timeline: at === undefined ? [] : [{ at, kind: 'approved' }] })
const view = { milestones: [
  { id: 'M1', title: 'Parser', tasks: [done('M1.10', 100), done('M1.2', 50), { id: 'M1.3', status: 'todo', title: 'Open', depends: [] }] },
  { id: 'M2', title: 'Board', tasks: [done('M2.1', 300, 'Kanban columns')] },
  { id: 'M3', title: 'Ties', tasks: [done('M3.1', 100)] },
  { id: 'M4', title: 'Unstamped', tasks: [done('M4.1')] },
] }

test('the model groups done tasks by milestone and leaves the flat column and totals alone', () => {
  const model = hooks.kanbanModel(view)
  assert.deepEqual(model.doneGroups.map(group => [group.id, group.title, group.count]),
    [['M2', 'Board', 1], ['M3', 'Ties', 1], ['M1', 'Parser', 2], ['M4', 'Unstamped', 1]])
  assert.equal(model.columns.done.length, 5)
  assert.equal(model.totals.done, 5)
  assert.ok(model.doneGroups.every(group => /^rb-kb-m\d$/.test(group.swatch)))
})

test('newest-completed milestone first; a tie goes to the later milestone; no stamp counts as 0', () => {
  const groups = hooks.kanbanModel(view).doneGroups
  assert.deepEqual(groups.map(group => [group.id, group.latestAt]), [['M2', 300], ['M3', 100], ['M1', 100], ['M4', 0]])
})

test('tasks inside a group are in natural id order', () => {
  const m1 = hooks.kanbanModel(view).doneGroups.find(group => group.id === 'M1')
  assert.deepEqual(m1.cards.map(card => card.task.id), ['M1.2', 'M1.10'])
})

test('a search keeps only matching groups and lists their matches; a hidden chip drops its group', () => {
  const searched = hooks.kanbanModel(view, { query: 'kanban' }).doneGroups
  assert.deepEqual(searched.map(group => [group.id, group.matches]), [['M2', ['M2.1']]])
  assert.deepEqual(hooks.kanbanModel(view).doneGroups.flatMap(group => group.matches), [], 'no query, no matches')
  const hidden = hooks.kanbanModel(view, { hidden: ['M2'] }).doneGroups
  assert.deepEqual(hidden.map(group => group.id), ['M3', 'M1', 'M4'])
})

test('doneGroupsOf works on the flat card list alone', () => {
  assert.deepEqual(hooks.doneGroupsOf([]), [])
  assert.deepEqual(hooks.doneGroupsOf(undefined), [])
})

test('useDoneColumn: collapsed by default, opened by a search with done matches, closable per query', () => {
  const render = stateful()
  let column = render(() => hooks.useDoneColumn('', 5))
  assert.equal(column.collapsed, true, 'collapsed by default')
  column = render(() => hooks.useDoneColumn('kan', 1))
  assert.equal(column.collapsed, false, 'a search with done matches opens it')
  column.toggle()
  column = render(() => hooks.useDoneColumn('kan', 1))
  assert.equal(column.collapsed, true, 'closed for this query')
  column = render(() => hooks.useDoneColumn('kanb', 1))
  assert.equal(column.collapsed, false, 'a new query opens it again')
  column = render(() => hooks.useDoneColumn('zzz', 0))
  assert.equal(column.collapsed, true, 'a search without done matches keeps the stored state')
  column = render(() => hooks.useDoneColumn('', 5))
  assert.equal(column.collapsed, true, 'clearing the query restores the stored state')
  column.toggle()
  column = render(() => hooks.useDoneColumn('', 5))
  assert.equal(column.collapsed, false, 'the toggle opens it without a search')
})

const groupProps = (group, extra = {}) => ({ group, projectId: 'proj', selectedId: null, cardProps: { onOpen: () => {} }, t, ...extra })
const header = tree => walk(tree).find(element => element.props.className === 'rb-kb-done-head')

test('a group header names the milestone and count, and its collapse survives a reload', () => {
  storage.clear()
  const group = hooks.kanbanModel(view).doneGroups.find(item => item.id === 'M1')
  const render = stateful()
  let tree = render(() => hooks.doneGroup(groupProps(group)))
  let head = header(tree)
  assert.equal(head.props['aria-expanded'], true, 'expanded by default')
  assert.match(head.props['aria-label'], /M1/)
  assert.match(head.props['aria-label'], /Parser/)
  assert.match(head.props['aria-label'], /2/)
  const list = walk(tree).find(element => element.type === 'ul')
  assert.equal(head.props['aria-controls'], list.props.id)
  assert.deepEqual(walk(tree).filter(element => element.type === 'article').map(element => element.props['data-kanban-task']), ['M1.2', 'M1.10'])
  head.props.onClick()
  tree = render(() => hooks.doneGroup(groupProps(group)))
  assert.equal(header(tree).props['aria-expanded'], false)
  assert.equal(walk(tree).some(element => element.type === 'ul'), false, 'a collapsed group hides its tasks')
  assert.equal(storage.get('dsh-roadmap-board.done-group.proj.M1'), '1')
  // A reload: a fresh component reads the stored choice.
  const reloaded = stateful()(() => hooks.doneGroup(groupProps(group)))
  assert.equal(header(reloaded).props['aria-expanded'], false)
  // Other projects and milestones keep their own choice.
  const other = stateful()(() => hooks.doneGroup(groupProps(group, { projectId: 'other' })))
  assert.equal(header(other).props['aria-expanded'], true)
})

test('a search opens a collapsed group, highlights its match, and never rewrites the stored choice', () => {
  storage.clear()
  storage.set('dsh-roadmap-board.done-group.proj.M2', '1')
  const group = hooks.kanbanModel(view, { query: 'kanban' }).doneGroups[0]
  const render = stateful()
  let tree = render(() => hooks.doneGroup(groupProps(group)))
  assert.equal(header(tree).props['aria-expanded'], true, 'opened for its match')
  const row = walk(tree).find(element => element.type === 'li')
  assert.equal(row.props.className, 'rb-kb-done-match')
  header(tree).props.onClick()
  tree = render(() => hooks.doneGroup(groupProps(group)))
  assert.equal(header(tree).props['aria-expanded'], false, 'closed for this match set')
  assert.equal(storage.get('dsh-roadmap-board.done-group.proj.M2'), '1', 'storage untouched during search')
  const plain = hooks.kanbanModel(view).doneGroups.find(item => item.id === 'M2')
  const after = stateful()(() => hooks.doneGroup(groupProps(plain)))
  assert.equal(header(after).props['aria-expanded'], false, 'the stored collapse returns without the search')
})

test('the Done column renders one group per milestone and still counts tasks', () => {
  storage.clear()
  const model = hooks.kanbanModel(view)
  const tree = hooks.kanbanColumnView({
    id: 'done', cards: model.columns.done, doneGroups: model.doneGroups, projectId: 'proj',
    collapsed: false, onToggle: () => {}, selectedId: null, onOpen: () => {}, t,
  })
  const elements = walk(tree)
  assert.deepEqual(elements.filter(element => element.props['data-done-group'] !== undefined).map(element => element.props['data-done-group']), ['M2', 'M3', 'M1', 'M4'])
  const count = elements.find(element => element.props.className === 'rb-kb-colhead')
  const counts = walk(count).filter(element => element.props.className === 'rb-kb-count')
  assert.equal(counts[0].props.children[0], '5')
  assert.equal(elements.filter(element => element.type === 'article').length, 5)
  // Without doneGroups (an older caller) the column groups its own cards.
  const fallback = walk(hooks.kanbanColumnView({ id: 'done', cards: model.columns.done, collapsed: false, onToggle: () => {}, selectedId: null, onOpen: () => {}, t }))
  assert.equal(fallback.filter(element => element.props['data-done-group'] !== undefined).length, 4)
  // Other columns keep the flat list.
  const ready = walk(hooks.kanbanColumnView({ id: 'ready', cards: [], selectedId: null, onOpen: () => {}, t }))
  assert.equal(ready.some(element => element.props['data-done-group'] !== undefined), false)
})

test('the full and compact boards never share a group list id', () => {
  const group = hooks.kanbanModel(view).doneGroups[0]
  const a = walk(stateful()(() => hooks.doneGroup(groupProps(group)))).find(element => element.type === 'ul')
  const b = walk(stateful()(() => hooks.doneGroup(groupProps(group)))).find(element => element.type === 'ul')
  assert.notEqual(a.props.id, b.props.id)
})

test('the search highlight keeps theme text readable: a light tint over the theme background, not a solid warn fill', () => {
  const rule = source.match(/\.rb-kb-done-match>\.rb-kb-card\{([^}]*)\}/)
  assert.ok(rule, 'the match rule exists')
  assert.doesNotMatch(rule[1], /warn-secondary/, 'warn-secondary is a solid bright fill in both themes')
  assert.match(rule[1], /color-mix\(in srgb,var\(--dsw-alias-state-warn-primary\) \d{1,2}%,var\(--dsw-alias-bg-base\)\)/)
  assert.match(rule[1], /border-color:var\(--dsw-alias-state-warn-primary\)/, 'the match is also marked by shape, not tint alone')
  assert.match(rule[1], /border-left-color:var\(--rb-mc\)/, 'the milestone swatch edge stays')
  assert.doesNotMatch(rule[1], /box-shadow/, 'the selected-card ring (aria-current) must stay visible')
})

test('a single-task group says "1 done task"', () => {
  const group = hooks.kanbanModel(view).doneGroups.find(item => item.id === 'M2')
  const head = header(stateful()(() => hooks.doneGroup(groupProps(group))))
  assert.equal(head.props['aria-label'], 'M2 Board, 1 done task')
  const many = hooks.kanbanModel(view).doneGroups.find(item => item.id === 'M1')
  assert.equal(header(stateful()(() => hooks.doneGroup(groupProps(many)))).props['aria-label'], 'M1 Parser, 2 done tasks')
})
