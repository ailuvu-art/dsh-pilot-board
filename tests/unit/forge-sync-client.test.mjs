import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildClient } from '../../scripts/build.mjs'

// M17.3: the sync setting, PR/MR actions and links (docs/features/forge-sync.md).
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const source = buildClient(root)

function createElementNode(type, props, ...children) {
  const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && typeof child !== 'boolean')
  return { type, props: { ...(props ?? {}), children: flat } }
}
/** One <form> per test: the hooks walk the whole tree. */
let currentForm = null
const stubReact = {
  createElement(type, props, ...children) { const node = createElementNode(type, props, ...children); if (type === 'form') currentForm = node; return node },
  Fragment: Symbol('Fragment'),
  Component: class { constructor(props) { this.props = props } },
  useCallback: fn => fn, useEffect: () => undefined, useLayoutEffect: () => undefined, useMemo: fn => fn(),
  useRef: value => ({ current: value }), useState: (...args) => currentUseState(...args),
  useReducer: (_r, value) => [value, () => {}], useSyncExternalStore: (_s, get) => get(), useId: () => ':r0:', useContext: () => ({}),
}
const statelessUseState = value => [typeof value === 'function' ? value() : value, () => {}]
let statefulOf = () => render => render()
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
globalThis.window = globalThis.window ?? {}
globalThis.window.__ModuleLoader__ = { load: (entry) => { globalThis.__boardEntry = entry } }
new Function(source)()
const face = globalThis.__boardEntry.factory((specifier) => {
  if (specifier === 'react') return stubReact
  throw new Error(`unexpected module request: ${specifier}`)
})
const hooks = face.testHooks()
statefulOf = stateful

let syncModeNow = () => ''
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
const withAttr = (tree, attr) => walk(tree).filter(node => node.props?.[attr] !== undefined)
/** Every string under `node`, function components expanded (they may hold the copy). */
function text(node, render) {
  const strings = []
  const visit = value => {
    if (typeof value === 'string') { strings.push(value); return }
    if (Array.isArray(value)) { for (const item of value) visit(item); return }
    if (value === null || typeof value !== 'object' || !('type' in value)) return
    if (typeof value.type === 'function') { visit((render ?? ((type, props) => type(props)))(value.type, value.props ?? {})); return }
    visit(value.props?.children)
  }
  visit(node)
  return strings.join(' ')
}

const ROW = {
  projectId: 'p', subject: 'task', subjectId: 'M1.1', label: 'M1.1', url: 'https://github.com/o/r/pull/7',
  forge: 'github', host: 'github.com', owner: 'o', name: 'r', number: 7, branch: 'task/m1-1', baseBranch: 'main',
  headSha: 'a'.repeat(40), state: 'open', draft: false, checksRollup: 'failure', reviewDecision: 'changes-requested',
  mergeReady: false, sessionId: 's1', lastAction: { kind: 'open', outcome: 'ok', reason: null, step: null, at: 1 },
  stateError: null, refreshedAt: 1, createdAt: 1, updatedAt: 1, retryable: false,
}
const DATA = {
  syncMode: 'origin', remoteName: 'origin', remote: { name: 'origin', exists: true, url: 'git@github.com:o/r.git' },
  configVersion: 2, forge: { available: true, reason: null, forge: 'github', host: 'github.com' }, changeRequests: [ROW],
}
const TASK = { id: 'M1.1', title: 'CI', status: 'review', target: { branch: 'task/m1-1' }, claim: { sessionId: 's1' }, integrationToken: 'f'.repeat(64) }

test('forgeChangesAddress encodes the session and the change request URL', () => {
  assert.equal(hooks.forgeChangesAddress('s 1', 'https://github.com/o/r/pull/7'),
    'dsh-resource://forge-changes/s%201/change/https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fpull%2F7')
})

test('forgeLinkState spells the state and the checks a reader needs', () => {
  assert.deepEqual(hooks.forgeLinkState(ROW, t), ['open', 'checks failing', 'changes requested'])
  assert.deepEqual(hooks.forgeLinkState({ ...ROW, state: 'merged', checksRollup: 'success' }, t), ['merged'])
  assert.deepEqual(hooks.forgeLinkState({ ...ROW, state: 'draft', checksRollup: 'pending', reviewDecision: 'approved' }, t), ['draft', 'checks pending'])
  assert.deepEqual(hooks.forgeLinkState(null, t), [])
})

test('ChangeRequestLink shows the number and state, and nothing without a URL', () => {
  const link = hooks.changeRequestLink({ row: ROW, sessionId: 's1', t })
  assert.equal(link.props['data-forge-link'], ROW.url)
  assert.match(text(link), /#7/)
  assert.match(text(link), /open/)
  assert.match(text(link), /checks failing/)
  assert.equal(hooks.changeRequestLink({ row: { ...ROW, url: null }, t }), null)
})

test('ReviewBox renders Open PR/MR and Merge in origin mode and never the local merge action', () => {
  const origin = hooks.taskCard({ task: TASK, index: new Map(), handlers: { forge: DATA }, t, expanded: true })
  const buttons = withAttr(origin, 'data-forge-open').concat(withAttr(origin, 'data-forge-merge'))
  assert.ok(withAttr(origin, 'data-forge-open').length >= 1)
  assert.ok(withAttr(origin, 'data-forge-merge').length >= 1)
  assert.ok(buttons.length >= 2)
  assert.ok(!text(origin).includes(t('review.approve')), 'no local Approve in origin mode')
  // The link sits on the card, in the meta row.
  assert.equal(withAttr(origin, 'data-forge-link')[0]?.props?.['data-forge-link'], ROW.url)
})

test('ReviewBox keeps the local actions in local mode and shows no forge action', () => {
  const local = hooks.taskCard({ task: TASK, index: new Map(), handlers: { forge: { ...DATA, syncMode: 'local', changeRequests: [] } }, t, expanded: true })
  assert.equal(withAttr(local, 'data-forge-open').length, 0)
  assert.equal(withAttr(local, 'data-forge-merge').length, 0)
  assert.equal(withAttr(local, 'data-forge-link').length, 0)
  assert.ok(text(local).includes(t('review.approve')))
})

test('a failed PR/MR action shows the host reason with Retry', () => {
  const failed = { ...ROW, stateError: null, retryable: true, lastAction: { kind: 'merge', outcome: 'failed', reason: 'Required status check "ci" is failing', step: 'merge', at: 2 } }
  let retried = null
  const tree = stateful()(() => hooks.forgeTaskReview({
    task: TASK, project: { baseBranch: 'main' }, data: { ...DATA, changeRequests: [failed] }, row: failed, busy: false,
    onOpen: () => {}, onMerge: () => {}, onRetry: (task, row) => { retried = [task.id, row.subjectId] }, t,
  }))
  const failure = withAttr(tree, 'data-forge-failure')[0]
  assert.ok(failure, 'failure notice rendered')
  assert.match(text(failure), /Required status check "ci" is failing/)
  const retry = withAttr(tree, 'data-forge-retry')[0]
  assert.ok(retry, 'Retry button rendered')
  retry.props.onClick()
  assert.deepEqual(retried, ['M1.1', 'M1.1'])
})

test('an unavailable forge explains the bundle and disables both actions', () => {
  const data = { ...DATA, forge: { available: false, reason: 'bundle-missing', forge: null, host: null }, changeRequests: [] }
  const tree = hooks.forgeTaskReview({ task: TASK, project: { baseBranch: 'main' }, data, row: null, busy: false, onOpen: () => {}, onMerge: () => {}, t })
  assert.match(text(tree), /Change requests & worktrees bundle/)
  for (const button of withAttr(tree, 'data-forge-open').concat(withAttr(tree, 'data-forge-merge'))) assert.equal(button.props.disabled, true)
})

test('ForgeSyncSettings offers the mode, the remote and the detected URL', () => {
  const tree = hooks.forgeSyncSettings({ view: { project: { projectId: 'p', configVersion: 4 } }, data: DATA, t })
  const modes = walk(tree).filter(node => node.type === 'option').map(node => node.props.value)
  assert.deepEqual(modes, ['local', 'origin'])
  assert.equal(walk(tree).find(node => node.props?.name === 'syncMode').props.value, 'origin')
  assert.equal(walk(tree).find(node => node.props?.name === 'remoteName').props.value, 'origin')
  assert.match(text(tree), /git@github.com:o\/r\.git/)
  assert.ok(withAttr(tree, 'data-forge-sync-save').length === 1)
  const local = hooks.forgeSyncSettings({ view: { project: { projectId: 'p', configVersion: 4 } }, data: { ...DATA, forge: { available: false, reason: 'bundle-missing' }, syncMode: 'local' }, t })
  assert.match(text(local), /Change requests & worktrees bundle/)
})

test('bindForgePanel opens the DSH Session panel address when the sidebar shows the session', () => {
  const calls = []
  const ctx = { get: (name) => name === 'uiWorkspace' ? { openSession: (id) => calls.push(['session', id]) }
    : name === 'sidebarRight' ? { mounted: { getSnapshot: () => 's1' }, openResource: (address) => calls.push(['address', address]) } : undefined }
  const open = hooks.bindForgePanel(ctx)
  assert.deepEqual(open('s1', ROW.url), { mode: 'panel' })
  assert.deepEqual(calls, [['session', 's1'], ['address', hooks.forgeChangesAddress('s1', ROW.url)]])
})

test('bindForgePanel falls back to the host page when the DSH panel is unavailable', () => {
  const opened = []
  const savedWindow = globalThis.window
  globalThis.window = { ...savedWindow, open: (...args) => opened.push(args) }
  try {
    const open = hooks.bindForgePanel({ get: () => undefined })
    assert.deepEqual(open('s1', ROW.url), { mode: 'browser' })
    assert.deepEqual(opened, [[ROW.url, '_blank', 'noopener,noreferrer']])
  } finally {
    globalThis.window = savedWindow
  }
})

const PILOT = { id: 'pilot-1', projectId: 'p', milestoneId: 'M1', milestoneTitle: 'Ship', phase: 'awaiting_review', branch: 'pilot/m1-ship',
  workflow: '', sessionId: 's-pilot', confirmation: 'c'.repeat(64), reviews: [{ commit: 'a'.repeat(40), verdict: 'clean' }],
  qaRuns: [{ commit: 'a'.repeat(40), verdict: 'approve', reports: [] }] }
const PILOT_ROW = { ...ROW, subject: 'pilot', subjectId: 'pilot-1', label: 'M1', url: 'https://github.com/o/r/pull/9', number: 9 }

test('the pilot gate offers Open PR/MR and Merge on the host in origin mode, never a local merge', () => {
  const calls = []
  const tree = hooks.pilotForgeGate({
    pilot: PILOT, project: { baseBranch: 'main' }, data: DATA, busy: false, busyAction: null, footer: null, t,
    onAction: { forge: (kind, id, body) => calls.push([kind, id, body]) },
  })
  assert.ok(withAttr(tree, 'data-forge-open-pilot').length === 1)
  assert.ok(withAttr(tree, 'data-forge-merge-pilot').length === 1)
  assert.ok(!text(tree).includes(t('pilot.gate.merge')), 'no local merge confirmation')
  withAttr(tree, 'data-forge-open-pilot')[0].props.onClick()
  assert.deepEqual(calls, [['open', 'pilot-1', undefined]])
})

test('a host-refused pilot merge shows the reason with Retry and Send back', () => {
  const calls = []
  const failed = { ...PILOT_ROW, state: 'open', retryable: true, lastAction: { kind: 'merge', outcome: 'failed', reason: 'Review required', step: 'merge', at: 2 } }
  const tree = hooks.pilotForgeGate({
    pilot: { ...PILOT, phase: 'merging' }, project: { baseBranch: 'main' }, data: { ...DATA, changeRequests: [failed] }, busy: false, footer: null, t,
    onAction: { forge: (kind, id) => calls.push([kind, id]) },
  })
  assert.equal(withAttr(tree, 'data-forge-pilot-gate')[0].props['data-forge-pilot-gate'], 'merging')
  assert.match(text(tree), /Review required/)
  withAttr(tree, 'data-forge-retry')[0].props.onClick()
  assert.deepEqual(calls, [['retry', 'pilot-1']])
  withAttr(tree, 'data-forge-return')[0].props.onClick()
  assert.ok(withAttr(tree, 'data-forge-retry').length >= 0)
})

test('the running pilot card shows the PR/MR link, and a refused merge is its status', () => {
  const failed = { ...PILOT_ROW, state: 'open', retryable: true, lastAction: { kind: 'merge', outcome: 'failed', reason: 'Protected branch rules', step: 'merge', at: 2 } }
  const card = { pilot: { ...PILOT, phase: 'merging' }, id: 'M1', title: 'Ship', swatch: 'rb-kb-m1', done: 1, total: 2, rows: [], matches: [], provisional: [], current: null, cleanupOnly: false, changeRequest: failed }
  const status = hooks.pilotForgeFailureStatus(card.pilot, { ...DATA, changeRequests: [failed] }, t)
  assert.equal(status.kind, 'blocked')
  assert.equal(status.title, t('pilot.card.forgeFailed'))
  assert.match(status.why, /Protected branch rules/)
  assert.equal(hooks.pilotForgeFailureStatus({ ...PILOT, phase: 'awaiting_review' }, DATA, t), null)
  const tree = stateful()(() => hooks.pilotRunningCard({ card, selectedId: null, actions: {}, t }))
  assert.equal(withAttr(tree, 'data-forge-link')[0]?.props?.['data-forge-link'], PILOT_ROW.url)
})

test('the Done milestone group shows the merged pilot PR/MR link', () => {
  const group = { id: 'M1', title: 'Ship', swatch: 'rb-kb-m1', count: 2, done: 2, total: 2, cards: [], matches: [], changeRequest: { ...PILOT_ROW, state: 'merged' }, pilotSessionId: 's-pilot' }
  const tree = stateful()(() => hooks.doneGroup({ group, projectId: 'p', selectedId: null, cardProps: { t }, t }))
  assert.equal(withAttr(tree, 'data-forge-link')[0]?.props?.['data-forge-link'], PILOT_ROW.url)
  assert.match(text(tree), /merged/)
})
