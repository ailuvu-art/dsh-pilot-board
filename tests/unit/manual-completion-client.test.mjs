/**
 * Unit tests for the manual board actions (spec 2026-12-02-mark-task-done-design):
 * "Mark as done" appears only for an unclaimed To Do task, asks once, and sends
 * exactly one human request; the toolbar Add creates a milestone or a task.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const source = readFileSync(resolve(root, 'client.js'), 'utf8')

/* ── React stub with persistent hook state ───────────────────────────────── */

function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && typeof child !== 'boolean')
  return { type, props: { ...(props ?? {}), children: flat } }
}
const stubReact = { createElement, Fragment: Symbol('Fragment') }
let currentHooks = null
for (const name of ['useState', 'useRef', 'useEffect', 'useCallback', 'useMemo', 'useLayoutEffect']) {
  stubReact[name] = (...args) => currentHooks[name](...args)
}

/** Hooks whose state and refs persist across renders of one component. */
function hookHarness() {
  const slots = []
  let cursor = 0
  const impl = {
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
    useEffect(fn, deps) {
      const at = cursor++
      const before = slots[at]
      if (before !== undefined && sameDeps(before.deps, deps)) return
      slots[at] = { deps }
      pending.push(fn)
    },
    useLayoutEffect() {},
    useCallback: fn => fn,
    useMemo: fn => fn(),
  }
  const pending = []
  const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((dep, index) => Object.is(dep, b[index]))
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
    /** Run the effects queued by the last render (their state updates show on the next render). */
    flush() {
      const run = pending.splice(0)
      for (const effect of run) effect()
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
const keyT = (key, params) => (params === undefined ? key : `${key}${JSON.stringify(params)}`)

function expand(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) expand(child, out); return out }
  if (node === null || typeof node !== 'object' || !('type' in node)) return out
  if (typeof node.type === 'function') return expand(node.type(node.props ?? {}), out)
  out.push(node)
  expand(node.props?.children, out)
  return out
}
const textOf = (node) => {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node !== 'object') return ''
  if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}))
  return textOf(node.props?.children)
}
/** Like `expand`, but keeps function components as nodes (they are still rendered). */
function expandKeep(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) expandKeep(child, out); return out }
  if (node === null || typeof node !== 'object' || !('type' in node)) return out
  if (typeof node.type === 'function') {
    out.push(node)
    return expandKeep(node.type(node.props ?? {}), out)
  }
  out.push(node)
  expandKeep(node.props?.children, out)
  return out
}
const buttonNamed = (tree, name) => expand(tree).find(node => node.type === 'button' && textOf(node).trim() === name)
const buttonLabelled = (tree, label) => expand(tree).find(node => node.type === 'button' && node.props?.['aria-label'] === label)

const TASK = (extra = {}) => ({
  id: 'M1.1', title: 'CI setup', description: '', doneWhen: 'green', depends: [], status: 'todo', claim: null,
  chatSessionIds: [], lastSummary: null, blockerReason: null, needsHumanInput: false, timeline: [], target: null, integration: null,
  ...extra,
})

const VIEW = (source = 'db', milestones = [
  { id: 'M1', title: 'One', dropped: null, tasks: [] },
  { id: 'M2', title: 'Two', dropped: null, tasks: [] },
]) => ({
  v: 1, viewRevision: 1, updatedAt: 1, title: 'Fixture', errors: [], removedTasks: [],
  project: { projectId: 'p', repoName: 'r', baseBranch: 'main', roadmapPath: 'ROADMAP.md', roadmapSource: source, roadmapVersion: 1, configVersion: 1, baseCommit: null },
  milestones,
})

/* ── Mark as done ─────────────────────────────────────────────────────────── */

test('Mark as done is offered only for an unclaimed To Do task', () => {
  assert.deepEqual(hooks.actionsForTask(TASK()), ['mark-done'])
  assert.deepEqual(hooks.actionsForTask(TASK({ claim: { sessionId: 's1', at: 1 } })), [])
  assert.deepEqual(hooks.actionsForTask(TASK({ status: 'review' })), ['release'])
  assert.deepEqual(hooks.actionsForTask(TASK({ status: 'done' })), ['reopen'])
})

test('Mark as done asks once, cancels without a request, and confirms exactly one', () => {
  const calls = []
  const harness = hookHarness()
  const render = () => harness.render(() => hooks.taskActions({ task: TASK(), run: (kind, id) => calls.push({ kind, id }), t: keyT }))
  let tree = render()
  buttonNamed(tree, '⋯').props.onClick()
  tree = render()
  buttonNamed(tree, 'task.markDone').props.onClick()
  tree = render()
  assert.ok(expand(tree).some(node => node.props?.['data-confirm'] === 'mark-done'), 'the menu asks before writing')
  assert.deepEqual(calls, [], 'opening and confirming is not yet a write')

  // The trigger never traps the user in the confirmation: asking again closes it.
  buttonNamed(tree, '⋯').props.onClick()
  tree = render()
  assert.equal(expand(tree).some(node => node.props?.['data-confirm'] === 'mark-done'), false, 'the trigger closes the confirmation')
  assert.deepEqual(calls, [])
  buttonNamed(tree, 'task.markDone').props.onClick()
  tree = render()

  buttonNamed(tree, 'task.cancel').props.onClick()
  tree = render()
  assert.equal(expand(tree).some(node => node.props?.['data-confirm'] === 'mark-done'), false)
  assert.deepEqual(calls, [])

  buttonNamed(tree, '⋯').props.onClick()
  tree = render()
  buttonNamed(tree, 'task.markDone').props.onClick()
  tree = render()
  buttonNamed(tree, 'task.markDoneYes').props.onClick()
  assert.deepEqual(calls, [{ kind: 'mark-done', id: 'M1.1' }])
})

/* ── Toolbar Add ──────────────────────────────────────────────────────────── */

test('Add picks a milestone before a new task when several exist', () => {
  const opened = []
  const harness = hookHarness()
  const render = () => harness.render(() => hooks.quickCreate({
    store: {}, projectId: 'p', view: VIEW(), t: keyT, onOpenForm: (request) => opened.push(request),
  }))
  let tree = render()
  buttonLabelled(tree, 'quickCreate.open').props.onClick()
  tree = render()
  buttonNamed(tree, 'quickCreate.task').props.onClick()
  tree = render()
  assert.ok(textOf(tree).includes('quickCreate.pickMilestone'))
  const choice = buttonNamed(tree, 'M2 · Two')
  assert.ok(choice, 'each active milestone is a choice')
  choice.props.onClick()
  assert.deepEqual(opened, [{ form: 'task-new', milestoneId: 'M2' }])
})

test('Add opens the milestone form, and disables New task without milestones', () => {
  const opened = []
  const harness = hookHarness()
  const render = (view) => harness.render(() => hooks.quickCreate({ store: {}, projectId: 'p', view, t: keyT, onOpenForm: (request) => opened.push(request) }))
  let tree = render(VIEW('db', [{ id: 'M1', title: 'One', dropped: null, tasks: [] }]))
  buttonLabelled(tree, 'quickCreate.open').props.onClick()
  tree = render(VIEW('db', [{ id: 'M1', title: 'One', dropped: null, tasks: [] }]))
  buttonNamed(tree, 'quickCreate.milestone').props.onClick()
  assert.deepEqual(opened, [{ form: 'milestone-new', milestoneId: undefined }])

  const empty = VIEW('db', [])
  const harness2 = hookHarness()
  const render2 = () => harness2.render(() => hooks.quickCreate({ store: {}, projectId: 'p', view: empty, t: keyT, onOpenForm: () => {} }))
  tree = render2()
  buttonLabelled(tree, 'quickCreate.open').props.onClick()
  tree = render2()
  assert.equal(buttonNamed(tree, 'quickCreate.task').props.disabled, true)
  assert.ok(textOf(tree).includes('quickCreate.noMilestones'))
})

test('Add on a git-sourced board explains the switch before a form can open', () => {
  const opened = []
  const harness = hookHarness()
  const view = VIEW('git', [{ id: 'M1', title: 'One', dropped: null, tasks: [] }])
  const render = () => harness.render(() => hooks.quickCreate({ store: {}, projectId: 'p', view, t: keyT, onOpenForm: (request) => opened.push(request) }))
  let tree = render()
  buttonLabelled(tree, 'quickCreate.open').props.onClick()
  tree = render()
  assert.ok(textOf(tree).includes('quickCreate.gitHint'))
  buttonNamed(tree, 'quickCreate.milestone').props.onClick()
  assert.deepEqual(opened, [{ form: 'milestone-new', milestoneId: undefined }])
})

test('Add on a git-sourced board still names the milestone a new task will join', () => {
  const opened = []
  const harness = hookHarness()
  const view = VIEW('git', [{ id: 'M1', title: 'One', dropped: null, tasks: [] }])
  const render = () => harness.render(() => hooks.quickCreate({ store: {}, projectId: 'p', view, t: keyT, onOpenForm: (request) => opened.push(request) }))
  let tree = render()
  buttonLabelled(tree, 'quickCreate.open').props.onClick()
  tree = render()
  buttonNamed(tree, 'quickCreate.task').props.onClick()
  assert.deepEqual(opened, [{ form: 'task-new', milestoneId: 'M1' }])
})

test('every copy key the new actions use exists', () => {
  for (const key of ['task.markDone', 'task.markDoneConfirm', 'task.markDoneYes', 'task.cancel', 'event.mark-done',
    'quickCreate.open', 'quickCreate.milestone', 'quickCreate.task', 'quickCreate.pickMilestone', 'quickCreate.noMilestones', 'quickCreate.gitHint']) {
    assert.ok(Object.hasOwn(hooks.copy, key), `missing copy ${key}`)
  }
})

test('the blank board request still opens the dialog, once, through the shared counter', () => {
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ roadmap: null }) })
  const harness = hookHarness()
  // Expand inside the harness: the nested components call hooks too.
  const render = (fallback) => harness.render(() => expandKeep(hooks.roadmapCreateTools({ store: {}, projectId: 'p', view: VIEW(), t: keyT, fallbackRequest: fallback })))
  // Effects queue state updates, so settle through a few renders.
  const settle = (fallback) => {
    let tree = []
    for (let i = 0; i < 6; i += 1) {
      tree = render(fallback)
      harness.flush()
    }
    return tree
  }
  const panelOf = (tree) => tree.find(node => node.type === hooks.roadmapStore.panel)
  assert.equal(panelOf(settle(null)), undefined, 'nothing is open before a request')

  // A blank-board request becomes a counted request, so the dialog opens.
  const fallback = { nonce: 1, form: 'milestone-new' }
  assert.deepEqual(panelOf(settle(fallback))?.props.initialForm, { nonce: 1, form: 'milestone-new' })

  // The same request on unrelated re-renders is not applied twice.
  assert.deepEqual(panelOf(settle(fallback))?.props.initialForm, { nonce: 1, form: 'milestone-new' })

  // The next blank-board request reopens the dialog with a fresh nonce.
  assert.equal(panelOf(settle({ nonce: 2, form: 'milestone-new' }))?.props.initialForm.nonce, 2)
})

test('a task form whose milestone is absent after a switch says so instead of posting to a missing id', async () => {
  const doc = (milestones) => ({ projectId: 'p', version: 3, title: 'Fixture', preamble: '', importedFrom: null, updatedAt: 3, milestones })
  const milestone = (id) => ({ id, title: id, description: '', dropped: null, tasks: [] })
  const dbView = { ...VIEW(), project: { ...VIEW().project, roadmapSource: 'db', roadmapVersion: 3 } }
  const run = async (initialForm, milestones) => {
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ roadmap: doc(milestones) }) })
    const harness = hookHarness()
    let tree = []
    let text = ''
    for (let i = 0; i < 6; i += 1) {
      // Expand and read inside the render: the sync section calls hooks too.
      const painted = harness.render(() => {
        const out = expandKeep(hooks.roadmapStore.panel({ store: {}, projectId: 'p', view: dbView, t: keyT, initialForm }))
        return { tree: out, text: textOf(out) }
      })
      tree = painted.tree
      text = painted.text
      harness.flush()
      await new Promise(done => setImmediate(done))
    }
    return { tree, text }
  }
  const forms = (tree) => tree.filter(node => node.type === 'form').map(node => node.props['data-roadmap-form'])
  assert.deepEqual(forms((await run({ form: 'task-new', milestoneId: 'M1' }, [milestone('M1')])).tree), ['task-new'])
  const missing = await run({ form: 'task-new', milestoneId: 'M2' }, [milestone('M1')])
  assert.deepEqual(forms(missing.tree), [], 'no form opens for a milestone this document does not have')
  assert.ok(missing.text.includes('roadmapStore.taskMilestoneGone'), 'the human is told why and can pick again')
})

test('a switch is not mistaken for a missing milestone while the stored document is still shown', async () => {
  const docOf = (version, ids) => ({ projectId: 'p', version, title: 'Fixture', preamble: '', importedFrom: null, updatedAt: version, milestones: ids.map(id => ({ id, title: id, description: '', dropped: null, tasks: [] })) })
  const gitView = { ...VIEW('git'), project: { ...VIEW().project, roadmapSource: 'git', roadmapVersion: null } }
  const dbView = (version) => ({ ...VIEW(), project: { ...VIEW().project, roadmapSource: 'db', roadmapVersion: version } })
  // The git-mode read answers the stored v3 document; after the switch the imported v4 answers.
  const answers = [docOf(3, ['M2']), docOf(4, ['M1'])]
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ roadmap: answers.shift() ?? docOf(4, ['M1']) }) })
  const harness = hookHarness()
  const render = (view) => harness.render(() => expandKeep(hooks.roadmapStore.panel({ store: {}, projectId: 'p', view, t: keyT, initialForm: { form: 'task-new', milestoneId: 'M1' } })))
  const notices = []
  const steps = async (view, rounds) => {
    let tree = []
    for (let i = 0; i < rounds; i += 1) {
      // Expand and read inside the render: the sync section calls hooks too.
      const painted = harness.render(() => {
        const out = expandKeep(hooks.roadmapStore.panel({ store: {}, projectId: 'p', view, t: keyT, initialForm: { form: 'task-new', milestoneId: 'M1' } }))
        return { tree: out, text: textOf(out) }
      })
      tree = painted.tree
      notices.push(painted.text.includes('roadmapStore.taskMilestoneGone'))
      harness.flush()
      await new Promise(done => setImmediate(done))
    }
    return tree
  }
  await steps(gitView, 3)
  const tree = await steps(dbView(4), 8)
  assert.ok(tree.some(node => node.type === 'form' && node.props['data-roadmap-form'] === 'task-new'), 'the form opens for the imported milestone')
  assert.equal(notices.some(Boolean), false, 'no false "milestone gone" while the switch settles')
})
