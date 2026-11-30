/**
 * Unit tests for M10.1 dropped milestones on the board client (client.js):
 * a dropped milestone leaves the chips and overall progress (its dropped tasks
 * leave the columns; in-flight ones and their claims stay), and is listed in a
 * collapsed Dropped group under the board.
 *
 * The bundle loads through a stub module loader and a stub `react` whose
 * hooks return their initial value, as in kanban.test.mjs (so a component
 * called directly renders its initial, collapsed state).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const source = readFileSync(resolve(root, 'client.js'), 'utf8')
const locales = {
  en: JSON.parse(readFileSync(resolve(root, 'locale/en.json'), 'utf8')),
  vi: JSON.parse(readFileSync(resolve(root, 'locale/vi.json'), 'utf8')),
}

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

const view = {
  v: 1, project: { projectId: 'p' }, errors: [], removedTasks: [],
  milestones: [
    { id: 'M1', title: 'Kept', progress: { done: 1, total: 2 }, dropped: null,
      tasks: [{ id: 'M1.1', title: 'a', status: 'done', depends: [] }, { id: 'M1.2', title: 'b', status: 'todo', depends: [] }] },
    { id: 'M2', title: 'Gone', progress: { done: 0, total: 1 }, dropped: { date: '2026-12-01', reason: 'scope' },
      tasks: [{ id: 'M2.1', title: 'c', status: 'dropped', depends: [] }] },
  ],
}

test('dropped milestones leave the Kanban columns, chips and progress', () => {
  const model = hooks.kanbanModel(view, {})
  assert.deepEqual(model.chips.map(chip => chip.id), ['M1'])
  assert.equal(model.cards.has('M2.1'), false)
  assert.deepEqual(hooks.droppedMilestones(view).map(m => m.id), ['M2'])
  assert.deepEqual(hooks.overallProgress(view), { done: 1, total: 2, percent: 50 })
})

test('DroppedGroup is collapsed by default: count in the button, no date or reason', () => {
  const t = (key, vars) => `${key}${vars ? JSON.stringify(vars) : ''}`
  const tree = hooks.droppedGroup({ milestones: hooks.droppedMilestones(view), t })
  assert.match(JSON.stringify(tree), /dropped\.title/)
  const button = tree.props.children[0]
  assert.equal(button.props['aria-expanded'], false)
  assert.equal(button.props.children.at(-1), 'dropped.title{"count":1}')
  assert.doesNotMatch(JSON.stringify(tree), /scope/)
  assert.equal(tree.props['data-roadmap-dropped'], '')
})

test('DroppedGroup opened lists date and reason and rotates the chevron', () => {
  // A second load of the bundle whose `useState` starts every state at true.
  const openReact = { ...stubReact, useState: () => [true, () => {}] }
  new Function(source)()
  const openHooks = registered.factory((specifier) => {
    if (specifier === 'react') return openReact
    throw new Error(`unexpected module request: ${specifier}`)
  }).testHooks()
  const t = (key, vars) => `${key}${vars ? JSON.stringify(vars) : ''}`
  const tree = openHooks.droppedGroup({ milestones: openHooks.droppedMilestones(view), t })
  const [button, list] = tree.props.children
  assert.equal(button.props['aria-expanded'], true)
  assert.match(button.props.className, /\brb-dropped-open\b/)
  assert.equal(list.props.className, 'rb-dropped-list')
  const row = list.props.children[0]
  assert.equal(row.props.key, 'M2')
  assert.equal(row.props.children.at(-1).props.children[0], 'dropped.meta{"date":"2026-12-01","reason":"scope"}')
})

const inFlight = {
  v: 1, project: { projectId: 'p' }, errors: [], removedTasks: [],
  milestones: [
    { id: 'M3', title: 'Dropped mid-flight', progress: { done: 0, total: 2 }, dropped: { date: '2026-12-01', reason: 'scope' },
      tasks: [
        { id: 'M3.1', title: 'gone', status: 'dropped', depends: [] },
        { id: 'M3.2', title: 'running', status: 'in_progress', depends: [], claim: { sessionId: 'session-a' } },
      ] },
  ],
}

test('a claim inside a dropped milestone is still the Session\'s own task', () => {
  const store = { snapshot: { projectId: 'p', view: inFlight } }
  assert.deepEqual(hooks.claimScope(store, store, 'session-a'), { allowed: true, ownTaskId: 'M3.2' })
})

test('a dropped milestone has no chip, but its in-flight task stays a card', () => {
  const model = hooks.kanbanModel({ ...inFlight, milestones: [...view.milestones, ...inFlight.milestones] }, { hidden: ['M3'] })
  assert.deepEqual(model.chips.map(chip => chip.id), ['M1'])
  assert.equal(model.cards.has('M3.1'), false)
  assert.equal(model.cards.get('M3.2')?.column, 'running')
  assert.deepEqual(model.columns.running.map(card => card.task.id), ['M3.2'])
  assert.equal(model.index.has('M3.1'), true)
})

test('a board whose only milestone is dropped still counts its in-flight card', () => {
  const model = hooks.kanbanModel(inFlight, {})
  assert.equal(model.chips.length, 0)
  assert.equal(model.total, 1)
  assert.equal(model.shown, 1)
})

test('an empty list renders nothing', () => {
  assert.equal(hooks.droppedGroup({ milestones: [], t: k => k }), null)
})

test('the dropped copy exists in en and vi', () => {
  for (const lang of ['en', 'vi']) {
    for (const key of ['dropped.title', 'dropped.meta', 'status.dropped']) {
      assert.equal(typeof locales[lang][key], 'string', `${lang} ${key}`)
    }
    assert.match(locales[lang]['dropped.title'], /\{count\}/)
    assert.match(locales[lang]['dropped.meta'], /\{date\}.*\{reason\}/)
  }
})

test('header progress counts only milestones that are not dropped', () => {
  const mixed = {
    ...view,
    milestones: [view.milestones[0], { id: 'M4', title: 'Dropped busy', progress: { done: 1, total: 2 }, dropped: { date: '2026-12-01', reason: 'scope' },
      tasks: [{ id: 'M4.1', title: 'shipped', status: 'done', depends: [] }, { id: 'M4.2', title: 'busy', status: 'in_progress', depends: [], claim: { sessionId: 's' } }] }],
  }
  const model = hooks.kanbanModel(mixed, {})
  assert.deepEqual(model.progress, { done: 1, total: 2 })
  assert.equal(model.total, 4)
})

test('a task depending on a dropped task carries a dropped-dependency warning', () => {
  const t = (key, vars) => `${key}${vars ? JSON.stringify(vars) : ''}`
  const deps = { ...view, milestones: [{ ...view.milestones[0], tasks: [...view.milestones[0].tasks,
    { id: 'M1.3', title: 'needs gone', status: 'todo', depends: ['M1.1', 'M2.1'] }] }, view.milestones[1]] }
  const model = hooks.kanbanModel(deps, {})
  const card = model.cards.get('M1.3')
  assert.deepEqual(card.flags.droppedDeps, ['M2.1'])
  assert.deepEqual(model.cards.get('M1.2').flags.droppedDeps, [])
  assert.match(JSON.stringify(hooks.kanbanCard({ card, t, onOpen: () => {} })), /dropped\.dependency\{\\"ids\\":\\"M2\.1\\"\}/)
})

test('the dropped-dependency and milestone-dropped error copy exist in en and vi', () => {
  for (const lang of ['en', 'vi']) {
    assert.match(locales[lang]['dropped.dependency'], /\{ids\}/)
    assert.equal(typeof locales[lang]['error.milestone-dropped'], 'string')
  }
})
