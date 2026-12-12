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

const forgeRowForOf = (data, id) => (data?.changeRequests ?? []).find(entry => entry.subject === 'task' && entry.subjectId === id) ?? null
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
  // DSH reports a draft as an open request with `draft: true`.
  assert.deepEqual(hooks.forgeLinkState({ ...ROW, state: 'open', draft: true, checksRollup: 'pending', reviewDecision: 'approved' }, t), ['draft', 'checks pending'])
  assert.deepEqual(hooks.forgeLinkState({ ...ROW, state: 'closed', draft: true }, t), ['closed'])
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
  const changes = []
  const handlers = {
    forge: DATA, project: { baseBranch: 'main' }, integrating: null,
    openChangeRequest: (task, body) => changes.push(['open', task.id, body]),
    mergeChangeRequest: (task, body) => changes.push(['merge', task.id, body]),
    retryChangeRequest: (task, body) => changes.push(['retry', task.id, body]),
  }
  const render = stateful()
  let origin = render(() => hooks.taskCard({ task: TASK, index: new Map(), handlers, t, expanded: true }))
  assert.ok(!text(origin).includes(t('review.approve')), 'no local Approve in origin mode')
  withAttr(origin, 'data-forge-open')[0].props.onClick()
  assert.deepEqual(changes, [['open', 'M1.1', undefined]])
  // Merge asks first; the confirmation sends the current consent token.
  withAttr(origin, 'data-forge-merge')[0].props.onClick()
  // TaskCard renders the review through its helpers, so drive that helper the card uses directly.
  origin = render(() => hooks.forgeTaskReview({
    task: TASK, project: handlers.project, data: DATA, row: forgeRowForOf(DATA, TASK.id), busy: false, t,
    // The production ReviewBox forwarding: the same handlers the card receives.
    onChange: (action, body) => (action === 'open' ? handlers.openChangeRequest : action === 'merge' ? handlers.mergeChangeRequest : handlers.retryChangeRequest)(TASK, body),
  }))
  withAttr(origin, 'data-forge-merge')[0].props.onClick()
  origin = render(() => hooks.forgeTaskReview({
    task: TASK, project: handlers.project, data: DATA, row: forgeRowForOf(DATA, TASK.id), busy: false, t,
    onChange: (action, body) => (action === 'open' ? handlers.openChangeRequest : action === 'merge' ? handlers.mergeChangeRequest : handlers.retryChangeRequest)(TASK, body),
  }))
  const confirm = withAttr(origin, 'data-forge-merge-confirm')[0]
  assert.ok(confirm, 'the confirmation renders')
  confirm.props.onClick()
  assert.deepEqual(changes.at(-1), ['merge', 'M1.1', { confirmation: TASK.integrationToken }])
  assert.equal(withAttr(origin, 'data-forge-link')[0]?.props?.['data-forge-link'], ROW.url)
})

test('ReviewBox keeps the local actions in local mode and shows no forge action', () => {
  const local = hooks.taskCard({ task: TASK, index: new Map(), handlers: { forge: { ...DATA, syncMode: 'local', changeRequests: [] } }, t, expanded: true })
  assert.equal(withAttr(local, 'data-forge-open').length, 0)
  assert.equal(withAttr(local, 'data-forge-merge').length, 0)
  assert.equal(withAttr(local, 'data-forge-link').length, 0)
  assert.ok(text(local).includes(t('review.approve')))
})

test('a failed PR/MR action shows the host reason with Retry, which re-runs the retry route', () => {
  const failed = { ...ROW, url: null, state: 'none', retryable: true, lastAction: { kind: 'open', outcome: 'failed', reason: 'Authentication failed', step: 'push', at: 2 } }
  const calls = []
  const tree = stateful()(() => hooks.forgeTaskReview({
    task: TASK, project: { baseBranch: 'main' }, data: { ...DATA, changeRequests: [failed] }, row: failed, busy: false,
    onChange: action => calls.push(action), t,
  }))
  const failure = withAttr(tree, 'data-forge-failure')[0]
  assert.ok(failure, 'failure notice rendered')
  assert.match(text(failure), /Authentication failed/)
  withAttr(tree, 'data-forge-retry')[0].props.onClick()
  // Retry after a failed Open is the Host's retry route, never a merge.
  assert.deepEqual(calls, ['retry'])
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

test('the pilot gate offers Open PR/MR, Merge and Request changes in origin mode, never a local merge', () => {
  const calls = []
  const tree = hooks.pilotForgeGate({
    pilot: PILOT, project: { baseBranch: 'main' }, data: DATA, busy: false, busyAction: null, footer: null, t,
    onAction: { forge: (kind, id, body) => calls.push([kind, id, body]), run: (verb, id, body) => calls.push([verb, id, body]) },
  })
  assert.ok(withAttr(tree, 'data-forge-open-pilot').length === 1)
  assert.ok(withAttr(tree, 'data-forge-merge-pilot').length === 1)
  assert.ok(!text(tree).includes(t('pilot.gate.merge')), 'no local merge confirmation')
  assert.ok(withAttr(tree, 'data-forge-changes').length === 1, 'Request changes stays')
  withAttr(tree, 'data-forge-open-pilot')[0].props.onClick()
  assert.deepEqual(calls, [['open', 'pilot-1', undefined]])
})

test('the pilot merge confirmation names the remote, host, branch, base and worktree it merges', () => {
  const tree = hooks.forgeMergeConfirmation({
    confirmation: { row: { ...PILOT_ROW, host: 'gitlab.example.com', branch: 'pilot/m1-ship' }, remote: 'upstream', baseBranch: 'trunk', worktree: '/tmp/wt' },
    t,
  })
  const copy = text(tree)
  assert.match(copy, /upstream/)
  assert.match(copy, /trunk/)
  assert.match(copy, /gitlab\.example\.com/)
  assert.match(copy, /\/tmp\/wt/)
  assert.ok(!copy.includes('Alexandria'))
})

test('the running pilot card shows the PR/MR link, and a refused merge is its status', () => {
  const failed = { ...PILOT_ROW, state: 'open', retryable: true, lastAction: { kind: 'merge', outcome: 'failed', reason: 'Protected branch rules', step: 'merge', at: 2 } }
  const card = { pilot: { ...PILOT, phase: 'merging' }, id: 'M1', title: 'Ship', swatch: 'rb-kb-m1', done: 1, total: 2, rows: [], matches: [], provisional: [], current: null, cleanupOnly: false, changeRequest: failed }
  const status = hooks.pilotForgeFailureStatus(card.pilot, { ...DATA, changeRequests: [failed] }, t)
  assert.equal(status.kind, 'blocked')
  assert.equal(status.title, t('pilot.card.forgeFailed'))
  assert.match(status.why, /Protected branch rules/)
  assert.equal(hooks.pilotForgeFailureStatus({ ...PILOT, phase: 'awaiting_review' }, DATA, t), null)
  const tree = stateful()(() => hooks.pilotRunningCard({ card, selectedId: null, actions: {}, forge: { data: DATA, openPanel: () => {} }, t }))
  assert.equal(withAttr(tree, 'data-forge-link')[0]?.props?.['data-forge-link'], PILOT_ROW.url)
  // The link is a sibling of the toggle button, never inside it.
  const toggle = withAttr(tree, 'data-pilot-card')[0].props.children.find(node => node?.type === 'button')
  assert.equal(walk(toggle).some(node => node.props?.['data-forge-link'] !== undefined), false)
})

test('the Done milestone group shows the merged pilot PR/MR link', () => {
  const group = { id: 'M1', title: 'Ship', swatch: 'rb-kb-m1', count: 2, done: 2, total: 2, cards: [], matches: [], changeRequest: { ...PILOT_ROW, state: 'merged' }, pilotSessionId: 's-pilot' }
  const tree = stateful()(() => hooks.doneGroup({ group, projectId: 'p', selectedId: null, cardProps: { t }, t }))
  assert.equal(withAttr(tree, 'data-forge-link')[0]?.props?.['data-forge-link'], PILOT_ROW.url)
  assert.match(text(tree), /merged/)
})

test('a Kanban task card carries its PR/MR link as a sibling control in origin mode', () => {
  const model = hooks.kanbanModel({ milestones: [{ id: 'M1', title: 'Foundation', tasks: [{ ...TASK, column: 'review' }] }] }, { forge: DATA })
  const card = model.cards.get('M1.1') ?? model.columns.review[0] ?? model.columns.running[0]
  assert.ok(card, 'the task has a card')
  const tree = hooks.kanbanCard({ card, selected: false, busy: false, startingId: null, onOpen: () => {}, onStart: () => {}, onChat: () => {}, t, forge: DATA, cardForge: { openPanel: () => {} } })
  assert.equal(withAttr(tree, 'data-forge-link')[0]?.props?.['data-forge-link'], ROW.url)
  const article = walk(tree).find(node => node.type === 'article')
  assert.equal(walk(article).some(node => node.props?.['data-forge-link'] !== undefined), false, 'the link is not inside the card button')
})

test('Done groups find a cleanly finished pilot and read its session from the group', () => {
  const model = hooks.kanbanModel({ milestones: [{ id: 'M1', title: 'Ship', tasks: [{ id: 'M1.1', title: 'One', status: 'done', depends: [] }] }] }, {
    forge: { ...DATA, changeRequests: [{ ...PILOT_ROW, state: 'merged' }] },
    pilotRuns: [{ ...PILOT, phase: 'done', cleanup: { worktree: { state: 'removed' }, branch: { state: 'removed' }, session: { state: 'removed' }, dismissedAt: null } }],
  })
  const group = model.doneGroups.find(item => item.id === 'M1')
  assert.equal(group.changeRequest.state, 'merged')
  assert.equal(group.pilotSessionId, 's-pilot')
  const tree = stateful()(() => hooks.doneGroup({ group, projectId: 'p', selectedId: null, cardProps: { forge: DATA, cardForge: { openPanel: () => {} } }, t }))
  assert.equal(withAttr(tree, 'data-forge-link')[0]?.props?.['data-forge-link'], PILOT_ROW.url)
})

test('the forge action adapter adopts the row from success and from a refusal', async () => {
  const seen = []
  const forge = { adopt: row => seen.push(row), refresh: () => {} }
  const ok = await hooks.forgeAction(forge, () => Promise.resolve({ changeRequest: { ...ROW, state: 'open' } }))()
  assert.equal(ok.changeRequest.state, 'open')
  const failure = Object.assign(new Error('Authentication failed'), { details: { changeRequest: { ...ROW, retryable: true } } })
  await assert.rejects(hooks.forgeAction(forge, () => Promise.reject(failure))(), /Authentication failed/)
  assert.deepEqual(seen.map(row => [row.state, row.retryable]), [['open', false], [ROW.state, true]])
})

test('forgePilot hands perform a callback and opens the panel through the registered function port', async () => {
  const kinds = []
  const fakePerform = (work) => { kinds.push(typeof work); return work() }
  const pilots = hooks.forgePilot({ adopt: () => {}, refresh: () => {}, data: DATA }, fakePerform)
  const opened = []
  hooks.setForgePanelPort((session, url) => { opened.push([session, url]); return { mode: 'panel' } })
  try {
    pilots.openPanel('s1', ROW.url)
    assert.deepEqual(opened, [['s1', ROW.url]])
    const answer = await pilots.forge('open', 'pilot-1', undefined).catch(error => error)
    assert.deepEqual(kinds, ['function'])
    void answer
  } finally {
    hooks.setForgePanelPort(null)
  }
})

test('before the forge status lands, a review task and an awaiting pilot never show local merge controls', () => {
  const unresolved = { unresolved: true }
  // The TaskCard resolves `handlers.forge` for itself; the forge task review is what it renders.
  const task = hooks.forgeTaskReview({ task: TASK, project: { baseBranch: 'main' }, data: unresolved, row: null, busy: false, t, onChange: () => {} })
  assert.equal(withAttr(task, 'data-forge-review').length, 1, 'the forge panel shows while unresolved')
  const local = hooks.reviewBox({ task: TASK, project: { baseBranch: 'main' }, forge: unresolved, t, onApprove: () => {}, onFeedback: () => {} })
  assert.ok(!text(local).includes(t('review.approve')), 'no local Approve while unresolved')
  const gate = hooks.pilotForgeGate({ pilot: PILOT, project: { baseBranch: 'main' }, data: unresolved, busy: false, footer: null, t, onAction: { forge: () => {} } })
  assert.equal(withAttr(gate, 'data-forge-pilot-gate')[0]?.props?.['data-forge-pilot-gate'], 'review')
  assert.ok(!text(gate).includes(t('pilot.gate.merge')), 'no local pilot merge while unresolved')
})

test('Running card Send back reaches the return route and the pilot confirmation names its tested commit', async () => {
  const requested = []
  const send = hooks.forgePilot({ ready: true, data: DATA, adopt: () => {}, refresh: () => {} }, work => { requested.push('perform'); return work() })
  const failed = { ...PILOT_ROW, state: 'open', retryable: true, lastAction: { kind: 'merge', outcome: 'failed', reason: 'Review required', step: 'merge', at: 2 } }
  const card = { pilot: { ...PILOT, phase: 'merging' }, id: 'M1', title: 'Ship', swatch: 'rb-kb-m1', done: 1, total: 2, rows: [], matches: [], provisional: [], current: null, cleanupOnly: false, changeRequest: failed }
  const actions = hooks.usePilotCardActions({ pilots: [card.pilot], compact: false, projectId: 'p', onOpenFull: () => {}, showPilot: () => {}, openSession: () => {}, openTask: () => {},
    refresh: () => {}, setNotice: () => {}, setActionError: () => {}, t, forge: send })
  await actions.forge('back', card.pilot).catch(() => {})
  assert.deepEqual(requested, ['perform'])
  const tree = stateful()(() => hooks.pilotForgeGate({
    pilot: { ...PILOT, phase: 'awaiting_review' }, project: { baseBranch: 'main' }, data: { ...DATA, syncMode: 'origin' }, busy: false, footer: null, t,
    onAction: { forge: () => {} },
  }))
  withAttr(tree, 'data-forge-merge-pilot')[0].props.onClick()
  const copy = text(tree)
  assert.match(copy, new RegExp(String(PILOT.qaRuns[0].commit).slice(0, 7)))
})

test('a done task\'s PR/MR link opens its newest chat Session, else the Session on the row', () => {
  const opened = []
  const openPanel = (session, url) => opened.push([session, url])
  // The ledger lists the newest chat Session first.
  const done = { ...TASK, status: 'done', claim: null, chatSessionIds: ['s-new', 's-old'] }
  const card = { task: done, column: 'done', flags: { blocked: false, waiting: [], droppedDeps: [] }, swatch: 'rb-kb-m1', milestoneId: 'M1', milestoneTitle: 'F' }
  const tree = hooks.kanbanCard({ card, selected: false, busy: false, startingId: null, onOpen: () => {}, onStart: () => {}, onChat: () => {}, t, forge: DATA, cardForge: { openPanel } })
  withAttr(tree, 'data-forge-link')[0].props.onClick()
  assert.deepEqual(opened.at(-1), ['s-new', ROW.url])
  // No claimant and no chat: the Session recorded on the PR/MR row.
  hooks.changeRequestLink({ row: { ...ROW, sessionId: 's-row' }, sessionId: hooks.taskSessionOf({ ...done, chatSessionIds: [] }), openPanel, t }).props.onClick()
  assert.deepEqual(opened.at(-1), ['s-row', ROW.url])
})

test('Retry of a failed task Merge sends the current consent; a pilot Retry sends the pilot confirmation', () => {
  const calls = []
  const failedMerge = { ...ROW, retryable: true, lastAction: { kind: 'merge', outcome: 'failed', reason: 'Review required', step: 'merge', at: 2 } }
  const tree = stateful()(() => hooks.forgeTaskReview({
    task: TASK, project: { baseBranch: 'main' }, data: { ...DATA, changeRequests: [failedMerge] }, row: failedMerge, busy: false, t,
    onChange: (action, body) => calls.push([action, body]),
  }))
  withAttr(tree, 'data-forge-retry')[0].props.onClick()
  assert.deepEqual(calls, [['retry', { confirmation: TASK.integrationToken }]])

  const pilotCalls = []
  const failedOpen = { ...PILOT_ROW, url: null, number: null, state: 'none', retryable: true, lastAction: { kind: 'open', outcome: 'failed', reason: 'push rejected', step: 'push', at: 2 } }
  const gate = stateful()(() => hooks.pilotForgeGate({
    pilot: PILOT, project: { baseBranch: 'main' }, data: { ...DATA, changeRequests: [failedOpen] }, busy: false, footer: null, t,
    onAction: { forge: (kind, id, body) => pilotCalls.push([kind, id, body]) },
  }))
  withAttr(gate, 'data-forge-retry')[0].props.onClick()
  assert.deepEqual(pilotCalls, [['retry', 'pilot-1', { confirmation: PILOT.confirmation }]])
})

test('the task Retry request carries the consent the server requires', async () => {
  const sent = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => { sent.push([String(url), JSON.parse(init.body)]); return new Response(JSON.stringify({ changeRequest: ROW }), { status: 200, headers: { 'content-type': 'application/json' } }) }
  try {
    const actions = hooks.forgeTaskRunner({ project: { projectId: 'p' }, forge: { adopt: () => {}, refresh: () => {} }, perform: work => work() })
    await actions.retry(TASK)
  } finally {
    globalThis.fetch = original
  }
  assert.match(sent[0][0], /\/tasks\/M1\.1\/change-request\/retry$/)
  assert.deepEqual(sent[0][1], { projectId: 'p', confirmation: TASK.integrationToken })
})

test('awaiting review, a stale failed merge on the row offers no Retry; a failed Open does', () => {
  const staleMerge = { ...PILOT_ROW, retryable: true, lastAction: { kind: 'merge', outcome: 'failed', reason: 'Review required', step: 'merge', at: 2 } }
  const gate = stateful()(() => hooks.pilotForgeGate({
    pilot: PILOT, project: { baseBranch: 'main' }, data: { ...DATA, changeRequests: [staleMerge] }, busy: false, footer: null, t, onAction: { forge: () => {} },
  }))
  assert.equal(withAttr(gate, 'data-forge-retry').length, 0)
  const failedOpen = { ...staleMerge, lastAction: { ...staleMerge.lastAction, kind: 'open', step: 'push' } }
  const open = stateful()(() => hooks.pilotForgeGate({
    pilot: PILOT, project: { baseBranch: 'main' }, data: { ...DATA, changeRequests: [failedOpen] }, busy: false, footer: null, t, onAction: { forge: () => {} },
  }))
  assert.equal(withAttr(open, 'data-forge-retry').length, 1)
})
