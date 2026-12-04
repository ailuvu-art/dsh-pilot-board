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

const task = (id, status, title) => ({ id, status, title, depends: [] })
const view = { milestones: [
  { id: 'M1', title: 'Pilot milestone', tasks: [task('M1.1', 'done', 'First'), task('M1.2', 'todo', 'Second')] },
  { id: 'M2', title: 'Ordinary milestone', tasks: [task('M2.1', 'todo', 'Third')] },
] }
const pilotRuns = [{ milestoneId: 'M1', phase: 'awaiting_approval' }]
const laneIds = model => Object.values(model.columns).flat().map(card => card.task.id)

test('active milestone tasks leave the lanes but stay in the task index and drawer map', () => {
  const model = hooks.kanbanModel(view, { pilotRuns })
  const [group] = model.pilotGroups
  assert.equal(model.pilotGroups.length, 1)
  assert.deepEqual([group.id, group.title, group.phase, group.done, group.total], ['M1', 'Pilot milestone', 'awaiting_approval', 1, 2])
  assert.deepEqual(group.cards.map(card => card.task.id), ['M1.1', 'M1.2'])
  assert.deepEqual(laneIds(model), ['M2.1'])
  assert.equal(Object.values(model.totals).reduce((a, b) => a + b, 0), 1)
  assert.equal(model.shown, 3)
  assert.equal(model.total, 3)
  const grouped = model.cards.get('M1.2')
  assert.equal(grouped.task, view.milestones[0].tasks[1])
  assert.equal(grouped.milestoneId, 'M1')
})

test('filters apply to groups without changing milestone progress', () => {
  const model = hooks.kanbanModel(view, { pilotRuns, query: 'second' })
  assert.deepEqual(model.pilotGroups[0].cards.map(card => card.task.id), ['M1.2'])
  assert.equal(model.pilotGroups[0].total, 2)
  assert.equal(model.shown, 1)
  assert.deepEqual(hooks.kanbanModel(view, { pilotRuns, hidden: ['M1'] }).pilotGroups, [])
})

test('group progress counts the pilot marks that the roadmap has not merged yet', () => {
  const model = hooks.kanbanModel(view, { pilotRuns: [{ milestoneId: 'M1', phase: 'qa', taskProgress: { 'M1.2': { done: true } } }] })
  const [group] = model.pilotGroups
  assert.equal(group.done, 2)
  assert.deepEqual(group.provisional.map(card => card.task.id), ['M1.2'])
  assert.equal(group.cards.find(card => card.task.id === 'M1.2').task.status, 'todo')
})

test('terminal pilots restore lane placement', () => {
  for (const phase of ['done', 'aborted']) {
    const model = hooks.kanbanModel(view, { pilotRuns: [{ milestoneId: 'M1', phase }] })
    assert.deepEqual(model.pilotGroups, [])
    assert.deepEqual(laneIds(model).sort(), ['M1.1', 'M1.2', 'M2.1'])
  }
})

test('group starts expanded; row renders ID then title then status and opens details', () => {
  const groups = hooks.kanbanModel(view, { pilotRuns }).pilotGroups
  const opened = []
  const section = hooks.pilotMilestoneGroups({ groups, t, onOpen: id => opened.push(id) })
  const details = section.props.children[1]
  assert.equal(details.type, 'details')
  assert.equal(details.props.open, true)
  const row = details.props.children[1].props.children[0].props.children[0]
  assert.equal(row.type, 'button')
  assert.equal(row.props['data-kanban-task'], 'M1.1')
  assert.deepEqual(row.props.children.slice(0, 2).map(child => child.props.children[0]), ['M1.1', 'First'])
  assert.equal(row.props.children[2].props.status, 'done')
  row.props.onClick()
  assert.deepEqual(opened, ['M1.1'])
})
