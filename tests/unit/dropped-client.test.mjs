/**
 * Unit tests for M10.1 dropped milestones on the board client (client.js):
 * a dropped milestone leaves the Kanban columns, chips and overall progress,
 * and is listed in a collapsed Dropped group under the board.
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

test('DroppedGroup is collapsed by default and lists date and reason when opened', () => {
  const t = (key, vars) => `${key}${vars ? JSON.stringify(vars) : ''}`
  const tree = hooks.droppedGroup({ milestones: hooks.droppedMilestones(view), t })
  assert.match(JSON.stringify(tree), /dropped\.title/)
  const button = tree.props.children[0]
  assert.equal(button.props['aria-expanded'], false)
  assert.equal(button.props.children.at(-1), 'dropped.title{"count":1}')
  assert.doesNotMatch(JSON.stringify(tree), /scope/)
  assert.equal(tree.props['data-roadmap-dropped'], '')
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
