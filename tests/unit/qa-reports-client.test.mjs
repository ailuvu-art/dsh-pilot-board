/**
 * Unit tests for the M5.1 QA reports UI (client/650-qa-reports.js): the
 * controller, report and evidence rendering, superseded evidence, and the task
 * card section. The bundle loads through a stub module loader and a stub
 * `react` whose hooks return their initial value, as in kanban.test.mjs.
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

/** Render nested function components too (hooks are stubs), so `walk` sees their elements. */
const deep = (node, depth = 0) => {
  if (Array.isArray(node)) return node.map(child => deep(child, depth))
  if (node === null || typeof node !== 'object' || !('type' in node) || depth > 40) return node
  if (typeof node.type === 'function') return deep(node.type(node.props ?? {}), depth + 1)
  return { ...node, props: { ...node.props, children: deep(node.props?.children, depth + 1) } }
}
const buttonsOf = (tree) => walk(tree).filter(node => node.type === 'button')
const jsonResponse = (statusOrBody, maybeBody) => maybeBody !== undefined
  ? { ok: statusOrBody >= 200 && statusOrBody < 300, status: statusOrBody, json: async () => maybeBody }
  : { ok: true, status: 200, json: async () => statusOrBody }

const QA_A = '77777777-7777-4777-8777-777777777777'
const QA_B = '88888888-8888-4888-8888-888888888888'
const EV_LOG = '99999999-9999-4999-8999-999999999991'
const EV_PNG = '99999999-9999-4999-8999-999999999992'
const EV_WHY = '99999999-9999-4999-8999-999999999993'
const EV_B = '99999999-9999-4999-8999-999999999994'
const SHA_A = 'aaaaaaa1'.padEnd(40, '0')
const SHA_B = 'bbbbbbb2'.padEnd(40, '0')
const ref = (id, title, kind = 'text') => ({ id, title, kind, mediaType: kind === 'image' ? 'image/png' : 'text/plain', length: 10 })
const reportA = (patch = {}) => ({
  id: QA_A, projectId: 'p', taskId: 'M1.1', commit: SHA_A, build: 'build A', branch: 'task/m1-1', summary: 'First pass.', author: 'session-qa-123456789', at: 1_700_000_000_000,
  verdict: 'fail', latest: false, supersededBy: { id: QA_B, commit: SHA_B, build: null, at: 1_700_000_000_500 },
  results: [
    { criterion: 'login works', result: 'pass', note: null, evidence: [ref(EV_LOG, 'npm test log')] },
    { criterion: 'errors are shown', result: 'fail', note: 'No message on a wrong password.', evidence: [ref(EV_PNG, 'Error state capture', 'image')] },
    { criterion: 'works offline', result: 'not-checked', note: null, evidence: [ref(EV_WHY, 'Why not checked')] },
  ],
  ...patch,
})
const reportB = (patch = {}) => ({
  id: QA_B, projectId: 'p', taskId: 'M1.1', commit: SHA_B, build: null, branch: 'task/m1-1', summary: null, author: 'session-qa-123456789', at: 1_700_000_000_500,
  verdict: 'pass', latest: true, supersededBy: null,
  results: [{ criterion: 'login works', result: 'pass', note: null, evidence: [ref(EV_B, 'npm test log')] }],
  ...patch,
})
const evidenceRow = (id, report, patch = {}) => ({
  id, projectId: 'p', taskId: 'M1.1', reportId: report.id, title: 'npm test log', kind: 'text', mediaType: 'text/plain', content: '# pass 12', length: 9, at: report.at,
  report: { id: report.id, taskId: 'M1.1', commit: report.commit, build: report.build, at: report.at, latest: report.latest, supersededBy: report.supersededBy },
  ...patch,
})

test('the QA controller lists reports and loads each evidence item once', async () => {
  const oldFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push([url, init.method])
    if (url.includes('/qa-evidence/')) return jsonResponse(evidenceRow(url.split('/').at(-1), reportA()))
    return jsonResponse({ reports: [reportB(), reportA(), { ...reportB(), id: 'x', taskId: 'M1.2' }] })
  }
  try {
    let state
    const controls = hooks.qaReportStore('p', value => { state = value })
    await controls.refresh()
    await controls.loadEvidence(EV_LOG)
    await controls.loadEvidence(EV_LOG)
    const base = '/api/roadmap-board/projects/p'
    assert.deepEqual(calls, [[`${base}/qa-reports`, 'GET'], [`${base}/qa-evidence/${EV_LOG}`, 'GET']])
    assert.equal(state.evidence.get(EV_LOG).content, '# pass 12')
    assert.deepEqual(hooks.qaReportsOf(state.list, 'M1.1').map(row => row.id), [QA_B, QA_A], 'newest first, one task')
    controls.dispose()
  } finally { globalThis.fetch = oldFetch }
})

test('a report shows its verdict, standing, commit and build, and each result with its evidence', () => {
  const t = hooks.t
  const state = { ...hooks.emptyQaReports('p'), list: [reportB(), reportA()] }
  const old = deep(hooks.qaReport({ report: reportA(), state, controls: {}, reports: state.list, t }))
  const text = textOf(old)
  assert.ok(text.includes(QA_A) && text.includes(SHA_A), 'report ID and full commit')
  assert.match(text, /Failed.*Superseded by bbbbbbb.*Commit aaaaaaa.*Build build A/s)
  assert.match(text, /Pass.*login works.*Fail.*errors are shown.*No message.*Not checked.*works offline/s)
  const open = buttonsOf(old).map(node => textOf(node))
  assert.deepEqual(open, [
    'Open evidence: npm test log',
    'Open evidence: Error state capture',
    'Open evidence: Why not checked',
  ], 'every result opens its evidence')
  const latest = textOf(deep(hooks.qaReport({ report: reportB(), state, controls: {}, reports: state.list, t })))
  assert.match(latest, /Passed.*Latest/s)
  assert.equal(/Superseded/.test(latest), false)
  const section = hooks.qaSection({ reports: state.list, open: false, onToggle() {}, state, controls: {}, t })
  assert.match(textOf(section), /QA reports \(2\)/)
})

test('opened evidence names its own report and commit, and an older report says it is superseded', () => {
  const t = hooks.t
  const list = [reportB(), reportA()]
  const item = ref(EV_LOG, 'npm test log')
  const stateWith = entry => ({ ...hooks.emptyQaReports('p'), list, evidence: new Map([[item.id, entry]]) })
  const old = deep(hooks.qaEvidenceItem({ item, open: true, onToggle() {}, state: stateWith(evidenceRow(EV_LOG, reportA())), reports: list, t }))
  const oldText = textOf(old)
  assert.match(oldText, new RegExp(`Evidence from report ${QA_A} · commit ${SHA_A} · build build A`))
  assert.match(oldText, /Superseded — this is not the latest report\. The latest is on bbbbbbb\./)
  assert.ok(walk(old).some(node => node.type === 'pre' && textOf(node) === '# pass 12'), 'text evidence is plain text')
  assert.ok(buttonsOf(old).some(node => textOf(node) === 'Close evidence: npm test log'))

  // Fetched while A was latest, opened after B arrived: the list decides, so it is not shown as current.
  const staleFetch = evidenceRow(EV_LOG, reportA({ latest: true, supersededBy: null }))
  assert.match(textOf(deep(hooks.qaEvidenceItem({ item, open: true, onToggle() {}, state: stateWith(staleFetch), reports: list, t }))), /Superseded/)

  // The evidence read already knows B while the list still shows A as latest: superseded, naming B's commit.
  const listLag = [reportA({ latest: true, supersededBy: null })]
  const lagText = textOf(deep(hooks.qaEvidenceItem({ item, open: true, onToggle() {}, state: { ...hooks.emptyQaReports('p'), list: listLag, evidence: new Map([[item.id, evidenceRow(EV_LOG, reportA())]]) }, reports: listLag, t })))
  assert.match(lagText, /The latest is on bbbbbbb\./)

  const current = textOf(deep(hooks.qaEvidenceItem({ item: ref(EV_B, 'npm test log'), open: true, onToggle() {}, state: { ...hooks.emptyQaReports('p'), list, evidence: new Map([[EV_B, evidenceRow(EV_B, reportB())]]) }, reports: list, t })))
  assert.match(current, new RegExp(`Evidence from report ${QA_B} · commit ${SHA_B}`))
  assert.match(current, /From the latest report\./)
  assert.equal(/Superseded/.test(current), false)

  const png = ref(EV_PNG, 'Error state capture', 'image')
  const image = deep(hooks.qaEvidenceItem({ item: png, open: true, onToggle() {}, state: { ...hooks.emptyQaReports('p'), list, evidence: new Map([[EV_PNG, evidenceRow(EV_PNG, reportA(), { kind: 'image', mediaType: 'image/png', content: 'iVBORw0K' })]]) }, reports: list, t }))
  const img = walk(image).find(node => node.type === 'img')
  assert.equal(img.props.src, 'data:image/png;base64,iVBORw0K')
  assert.equal(img.props.alt, 'Error state capture (capture from commit aaaaaaa)')
  const svg = deep(hooks.qaEvidenceItem({ item: png, open: true, onToggle() {}, state: { ...hooks.emptyQaReports('p'), list, evidence: new Map([[EV_PNG, evidenceRow(EV_PNG, reportA(), { kind: 'image', mediaType: 'image/svg+xml', content: 'PHN2Zz4=' })]]) }, reports: list, t }))
  assert.equal(walk(svg).some(node => node.type === 'img'), false, 'never an SVG image')

  const loading = textOf(deep(hooks.qaEvidenceItem({ item, open: true, onToggle() {}, state: { ...hooks.emptyQaReports('p'), list }, reports: list, t })))
  assert.match(loading, /Loading evidence…/)
})

test('a task card lists only its own QA reports', () => {
  const t = hooks.t
  const qa = { state: { ...hooks.emptyQaReports('p'), list: [reportB(), reportA(), { ...reportB(), id: 'other', taskId: 'M1.2' }] }, controls: {} }
  const task = { id: 'M1.1', title: 'Login', description: '', doneWhen: 'login works', depends: [], status: 'in_progress', claim: null, lastSummary: null, timeline: [] }
  const card = hooks.taskCard({ task, handlers: { qaReports: qa }, now: 1, t })
  const section = walk(card).find(node => node.type?.name === 'QaSection')
  assert.deepEqual(section.props.reports.map(row => row.id), [QA_B, QA_A])
  const none = hooks.taskCard({ task: { ...task, id: 'M1.3' }, handlers: { qaReports: qa }, now: 1, t })
  assert.equal(walk(none).some(node => node.type?.name === 'QaSection'), false)
})

const SAMPLE_PASS_REPORT = reportB({ build: '0.4.0' })

test('createTaskQaStore queries taskId and records branchHead, and QaMergeBanner flags stale vs matching HEAD', async (t) => {
  const oldFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = oldFetch })
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), init?.method ?? 'GET'])
    return jsonResponse(200, {
      reports: [SAMPLE_PASS_REPORT],
      branchHead: 'c'.repeat(40), // differs from SAMPLE_PASS_REPORT.commit ('bbbbbbb2...')
    })
  }
  let latest = null
  const store = hooks.taskQaStore('p1', 'M1.1', state => { latest = state })
  await store.refresh()
  assert.deepEqual(calls, [['/api/roadmap-board/projects/p1/qa-reports?taskId=M1.1', 'GET']])
  assert.equal(latest.branchHead, 'c'.repeat(40))

  const staleBanner = textOf(hooks.qaMergeBanner({ qa: { state: latest, controls: store }, t: hooks.t }))
  assert.match(staleBanner, /Passed/)
  assert.match(staleBanner, /1\/1 criteria passed/)
  assert.match(staleBanner, /bbbbbbb/)
  assert.match(staleBanner, /ccccccc/)

  const matching = { ...latest, branchHead: SAMPLE_PASS_REPORT.commit }
  const freshBanner = textOf(hooks.qaMergeBanner({ qa: { state: matching, controls: store }, t: hooks.t }))
  assert.match(freshBanner, /matches branch HEAD/i)

  const noBranch = { ...latest, branchHead: null }
  const noBranchBanner = textOf(hooks.qaMergeBanner({ qa: { state: noBranch, controls: store }, t: hooks.t }))
  assert.doesNotMatch(noBranchBanner, /branch HEAD is now/i)
  store.dispose()
})

test('QaMergeBanner covers loading, empty, error+retry, and renders inside IntegrationConfirmation', async (t) => {
  const oldFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = oldFetch })
  let retries = 0
  const controls = { refresh: () => { retries += 1 } }

  const loadingText = textOf(hooks.qaMergeBanner({
    qa: { state: { projectId: 'p1', taskId: 'M1.1', list: [], branchHead: null, loaded: false, loading: true, loadError: null }, controls },
    t: hooks.t,
  }))
  assert.match(loadingText, /Checking QA reports…/)

  const emptyText = textOf(hooks.qaMergeBanner({
    qa: { state: { projectId: 'p1', taskId: 'M1.1', list: [], branchHead: null, loaded: true, loading: false, loadError: null }, controls },
    t: hooks.t,
  }))
  assert.match(emptyText, /No QA report filed for this task yet\./)

  const errBanner = deep(hooks.qaMergeBanner({
    qa: { state: { projectId: 'p1', taskId: 'M1.1', list: [], branchHead: null, loaded: false, loading: false, loadError: { code: 'network', message: 'down' } }, controls },
    t: hooks.t,
  }))
  const retryBtn = buttonsOf(errBanner).find(node => /Retry QA check/.test(textOf(node)))
  assert.ok(retryBtn, 'renders Retry QA check button on error')
  retryBtn.props.onClick()
  assert.equal(retries, 1)

  const confirm = hooks.integrationConfirmation({
    task: { id: 'M1.1', target: { branch: 'task/m1-1', worktree: '/wt' } },
    project: { projectId: 'p1', baseBranch: 'main', verifyCommand: 'npm test' },
    mode: 'approve',
    busy: false,
    qa: { state: { projectId: 'p1', taskId: 'M1.1', list: [SAMPLE_PASS_REPORT], branchHead: SAMPLE_PASS_REPORT.commit, loaded: true, loading: false, loadError: null }, controls },
    t: hooks.t,
    onConfirm() {},
    onCancel() {},
  })
  assert.match(textOf(confirm), /Passed/)
  assert.match(textOf(confirm), /matches branch HEAD/i)
})

test('a second refresh keeps the loaded QA report visible instead of the loading caption', async (t) => {
  const oldFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = oldFetch })
  globalThis.fetch = async () => jsonResponse(200, { reports: [SAMPLE_PASS_REPORT], branchHead: SAMPLE_PASS_REPORT.commit })
  const published = []
  const store = hooks.taskQaStore('p1', 'M1.1', state => { published.push(state) })
  const bannerOf = state => textOf(hooks.qaMergeBanner({ qa: { state, controls: store }, t: hooks.t }))
  await store.refresh()
  assert.match(bannerOf(published[0]), /Checking QA reports…/, 'the first load shows the loading caption')
  const firstLoadCount = published.length
  await store.refresh()
  const second = published.slice(firstLoadCount)
  assert.ok(second.length > 0, 'the second refresh publishes')
  for (const state of second) {
    const text = bannerOf(state)
    assert.doesNotMatch(text, /Checking QA reports…/, 'no loading flicker while a report is loaded')
    assert.match(text, /Passed/)
  }
  store.dispose()
})

test('TaskChatPane passes its qa prop into the open IntegrationConfirmation so the QA banner renders', () => {
  const slots = []
  let cursor = 0
  let tracking = false
  const localFace = registered.factory((specifier) => {
    if (specifier !== 'react') throw new Error(`unexpected module request: ${specifier}`)
    return {
      ...stubReact,
      useState(initial) {
        if (!tracking) return stubReact.useState(initial)
        const at = cursor++
        if (!(at in slots)) slots[at] = { value: typeof initial === 'function' ? initial() : initial }
        const slot = slots[at]
        return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
      },
      useRef(initial) {
        if (!tracking) return stubReact.useRef(initial)
        const at = cursor++
        if (!(at in slots)) slots[at] = { current: initial }
        return slots[at]
      },
    }
  })
  const h = localFace.testHooks()
  const task = { id: 'M1.1', title: 'Login', status: 'review', target: { branch: 'task/m1-1', worktree: '/wt' }, integrationToken: 'tok', chatSessionIds: [] }
  const qa = { state: { projectId: 'p1', taskId: 'M1.1', list: [SAMPLE_PASS_REPORT], branchHead: SAMPLE_PASS_REPORT.commit, loaded: true, loading: false, loadError: null }, controls: { refresh() {} } }
  const props = { task, project: { projectId: 'p1', baseBranch: 'main', verifyCommand: 'npm test' }, onApprove: async () => ({}), onClose() {}, qa, t: h.t }
  const render = () => {
    cursor = 0
    tracking = true
    let pane
    try { pane = h.taskChatPane(props) } finally { tracking = false }
    return deep(pane)
  }
  const approve = walk(render()).find(node => node.type === 'button' && node.props?.['data-chat-approve'] === 'M1.1')
  assert.ok(approve, 'the review pane offers Approve & Merge')
  approve.props.onClick()
  const tree = render()
  const banner = walk(tree).find(node => node.props?.['data-qa'] === 'banner-report')
  assert.ok(banner, 'the confirmation renders the QA merge banner')
  assert.match(textOf(banner), /Passed/)
  assert.match(textOf(tree), /matches branch HEAD/i)
  h.clear?.()
})

/** Hooks that keep state between renders and run an effect when its deps change, like React after commit. */
function effectHarness() {
  const slots = []
  let cursor = 0
  let tracking = false
  const localFace = registered.factory((specifier) => {
    if (specifier !== 'react') throw new Error(`unexpected module request: ${specifier}`)
    return {
      ...stubReact,
      useState(initial) {
        if (!tracking) return stubReact.useState(initial)
        const at = cursor++
        if (!(at in slots)) slots[at] = { value: typeof initial === 'function' ? initial() : initial }
        const slot = slots[at]
        return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
      },
      useRef(initial) {
        if (!tracking) return stubReact.useRef(initial)
        const at = cursor++
        if (!(at in slots)) slots[at] = { current: initial }
        return slots[at]
      },
      useEffect(effect, deps) {
        if (!tracking) return
        const at = cursor++
        const previous = slots[at]
        const changed = previous === undefined || deps === undefined || deps.length !== previous.deps.length || deps.some((dep, index) => !Object.is(dep, previous.deps[index]))
        slots[at] = { deps }
        if (changed) effect()
      },
    }
  })
  const render = (draw) => {
    cursor = 0
    tracking = true
    try { return deep(draw()) } finally { tracking = false }
  }
  return { hooks: localFace.testHooks(), render }
}

/** A task-scoped store that has already loaded once, and the fetch log it reads through. */
async function loadedTaskQa(t) {
  const oldFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = oldFetch })
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    return jsonResponse(200, { reports: [SAMPLE_PASS_REPORT], branchHead: SAMPLE_PASS_REPORT.commit })
  }
  let latest = null
  const store = hooks.taskQaStore('p1', 'M1.1', state => { latest = state })
  await store.refresh()
  t.after(() => store.dispose())
  const taskCalls = () => calls.filter(url => url.endsWith('/projects/p1/qa-reports?taskId=M1.1')).length
  return { qa: { state: latest, controls: store }, taskCalls }
}

const settle = () => new Promise(resolveSoon => setTimeout(resolveSoon, 0))
const QA_REVIEW_TASK = { id: 'M1.1', title: 'Login', status: 'review', lastSummary: 'Done.', target: { branch: 'task/m1-1', worktree: '/wt' }, integrationToken: 'tok', chatSessionIds: [], timeline: [] }
const QA_PROJECT = { projectId: 'p1', baseBranch: 'main', verifyCommand: 'npm test' }

test('opening the drawer Approve & Merge confirmation refetches the task QA reports exactly once', async (t) => {
  const { qa, taskCalls } = await loadedTaskQa(t)
  assert.equal(taskCalls(), 1)
  const { hooks: h, render } = effectHarness()
  const card = walk(h.taskCard({ task: QA_REVIEW_TASK, handlers: { project: QA_PROJECT, approve: async () => ({}), feedback: async () => ({}) }, qa, now: 1, t: h.t }))
    .find(node => node.type?.name === 'ReviewBox')
  assert.ok(card, 'the review task card renders a ReviewBox')
  const draw = () => render(() => card.type(card.props))
  const first = draw()
  await settle()
  assert.equal(taskCalls(), 1, 'rendering the review box alone fetches nothing')
  buttonsOf(first).find(node => /Approve/.test(textOf(node))).props.onClick()
  const confirmTree = draw()
  assert.ok(walk(confirmTree).some(node => node.props?.['data-qa'] === 'banner-report'), 'previous QA data stays visible while refreshing')
  await settle()
  assert.equal(taskCalls(), 2, 'opening the confirmation issues one fresh qa-reports?taskId GET')
  draw()
  await settle()
  assert.equal(taskCalls(), 2, 'a re-render of the open confirmation does not refetch')
})

test('opening the Approve & Merge confirmation in the task chat refetches the task QA reports exactly once', async (t) => {
  const { qa, taskCalls } = await loadedTaskQa(t)
  const { hooks: h, render } = effectHarness()
  const props = { task: QA_REVIEW_TASK, project: QA_PROJECT, onApprove: async () => ({}), onClose() {}, qa, t: h.t }
  const draw = () => render(() => h.taskChatPane(props))
  const approve = walk(draw()).find(node => node.type === 'button' && node.props?.['data-chat-approve'] === 'M1.1')
  await settle()
  assert.equal(taskCalls(), 1)
  approve.props.onClick()
  draw()
  await settle()
  assert.equal(taskCalls(), 2, 'opening the confirmation issues one fresh qa-reports?taskId GET')
  draw()
  await settle()
  assert.equal(taskCalls(), 2)
  h.clear?.()
})
