/**
 * Unit tests for M14.5, the milestone pilot on the board client (client.js):
 * the branch the start dialog promises, which milestones may be piloted, the
 * strip of a running pilot, the three gate cards, the Superpowers setup, and
 * the copy that labels them.
 *
 * The bundle loads through a stub module loader and a stub `react`, as
 * `master-client.test.mjs` does; a real React commit is left to GUI QA.
 */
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
class StubComponent {
  constructor(props) { this.props = props; this.state = {} }
}
StubComponent.prototype.isReactComponent = {}
const STUB_HOOKS = {
  useCallback: fn => fn,
  useEffect: () => undefined,
  useLayoutEffect: () => undefined,
  useMemo: fn => fn(),
  useRef: value => ({ current: value }),
  useState: value => [typeof value === 'function' ? value() : value, () => {}],
  useReducer: (_reducer, value) => [value, () => {}],
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  useId: () => ':r0:',
  useContext: () => ({}),
}
const stubReact = { createElement, Fragment: Symbol('Fragment'), Component: StubComponent }
for (const name of Object.keys(STUB_HOOKS)) stubReact[name] = (...args) => STUB_HOOKS[name](...args)

let registered
globalThis.window = { __ModuleLoader__: { load: (entry) => { registered = entry } } }
new Function(source)()
const face = registered.factory((specifier) => {
  if (specifier === 'react') return stubReact
  throw new Error(`unexpected module request: ${specifier}`)
})
const hooks = face.testHooks()
const t = hooks.t

function expand(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) expand(child, out); return out }
  if (node === null || typeof node !== 'object' || !('type' in node)) return out
  if (typeof node.type === 'function') return expand(node.type(node.props ?? {}), out)
  out.push(node)
  expand(node.props?.children, out)
  return out
}
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node !== 'object') return ''
  if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}))
  return textOf(node.props?.children)
}

const PROJECT = { projectId: 'p', baseBranch: 'main', verifyCommand: 'npm test', configVersion: 3 }
const VIEW = {
  project: PROJECT,
  milestones: [
    { id: 'M1', title: 'Ship it!', description: '', progress: { done: 0, total: 2 }, dropped: null, tasks: [
      { id: 'M1.1', title: 'One', status: 'todo', depends: [] },
      { id: 'M1.2', title: 'Two', status: 'todo', depends: ['M1.1'] },
    ] },
    { id: 'M2', title: 'Old', description: '', progress: { done: 1, total: 1 }, dropped: null, tasks: [{ id: 'M2.1', title: 'Done', status: 'done', depends: [] }] },
    { id: 'M3', title: 'Gone', description: '', progress: { done: 0, total: 1 }, dropped: { date: '2026-12-01', reason: 'no' }, tasks: [{ id: 'M3.1', title: 'X', status: 'dropped', depends: [] }] },
  ],
  errors: [],
  removedTasks: [],
  updatedAt: 1,
}

const PILOT = {
  id: 'run-1', projectId: 'p', milestoneId: 'M1', milestoneTitle: 'Ship it!', taskIds: ['M1.1', 'M1.2'],
  sessionId: 'sess-pilot', goalId: 'goal-1', branch: 'pilot/m1-ship-it', worktree: '/wt/m1', phase: 'implementing',
  goalDisarmed: false, lastMerge: null, taskProgress: { 'M1.1': { done: true } }, revisions: [], reviews: [], qaRuns: [], pendingQuestion: null,
  roundsStarted: 3, maxGoalRounds: 200, confirmation: 'abc123',
}

test('the start dialog promises the branch the Host derives and only offers pilotable milestones', () => {
  assert.equal(hooks.pilotBranchName('M14', 'Milestone pilot!'), 'pilot/m14-milestone-pilot')
  const [m1, m2, m3] = VIEW.milestones
  assert.equal(hooks.pilotableMilestone(m1, []), true)
  assert.equal(hooks.pilotableMilestone(m2, []), false, 'all tasks done')
  assert.equal(hooks.pilotableMilestone(m3, []), false, 'dropped')
  assert.equal(hooks.pilotableMilestone(m1, [PILOT]), false, 'already piloted')

  const dialog = hooks.pilotStartDialog({ view: VIEW, projectId: 'p', pilots: [], busy: false, onStart: () => {}, onClose: () => {}, t })
  const nodes = expand(dialog)
  assert.deepEqual(nodes.filter(node => node.type === 'option').map(option => option.props.value), ['M1'])
  const text = textOf(dialog)
  assert.match(text, /pilot\/m1-ship-it/)
  assert.match(text, /2 open tasks/)
  assert.ok(nodes.some(node => node.props && node.props['data-pilot-start-confirm'] === 'M1'))

  const empty = textOf(hooks.pilotStartDialog({ view: { ...VIEW, milestones: [m2] }, projectId: 'p', pilots: [], busy: false, t }))
  assert.match(empty, /No milestone can be piloted/)
})

test('the strip shows the step, task progress, rounds, and its controls', () => {
  const nodes = expand(hooks.pilotStrip({ pilot: PILOT, busy: false, onAction: {}, t }))
  const text = textOf(hooks.pilotStrip({ pilot: PILOT, busy: false, onAction: {}, t }))
  // The milestone id and title head the drawer now, not the strip.
  assert.doesNotMatch(text, /Ship it!/)
  assert.match(text, /Implementing/)
  assert.match(text, /1 of 2 tasks done/)
  assert.match(text, /3 of 200 rounds/)
  const step = nodes.find(node => node.props && node.props['data-pilot-step'] !== undefined)
  assert.equal(step.props['data-pilot-step'], 'implementing')

  assert.match(textOf(hooks.pilotStrip({ pilot: { ...PILOT, goalDisarmed: true }, busy: false, onAction: {}, t })), /not continuing on its own/)
  assert.match(textOf(hooks.pilotStrip({ pilot: { ...PILOT, lastMerge: { outcome: 'conflict' } }, busy: false, onAction: {}, t })), /returned the pilot to implementation/)
  assert.match(textOf(hooks.pilotStrip({ pilot: { ...PILOT, phase: 'done' }, busy: false, onAction: {}, t })), /Merged/)
})

test('a question gate carries the pilot text and an answer box', () => {
  const pilot = { ...PILOT, phase: 'asking', pendingQuestion: { id: 'q1', question: 'Which target?' } }
  const nodes = expand(hooks.pilotQuestionGate({ pilot, busy: false, onAction: {}, t }))
  assert.match(textOf(hooks.pilotQuestionGate({ pilot, busy: false, onAction: {}, t })), /Which target\?/)
  assert.ok(nodes.some(node => node.type === 'textarea'))
  assert.equal(textOf(hooks.pilotGate({ pilot, busy: false, onAction: {}, t })).includes('Which target?'), true)
})

test('the plan gate shows the revision, the change diff and both decisions', () => {
  const pilot = { ...PILOT, phase: 'awaiting_approval', revisions: [
    { number: 1, spec: 'Spec one', plan: 'Plan one' },
    { number: 2, spec: 'Spec one', plan: 'Plan two' },
  ] }
  const expanded = hooks.pilotPlanGate({ pilot, busy: false, onAction: {}, t })
  const nodes = expand(expanded)
  assert.ok(nodes.some(node => node.props && node.props['data-pilot-approve'] === 'run-1'), 'Approve names this pilot')
  assert.ok(nodes.some(node => node.props && node.props['data-pilot-changes'] === 'run-1'), 'Request changes is present')
  assert.match(textOf(expanded), /Revision 2/)
  // Documents are collapsed now: the gate offers a disclosure per document.
  assert.match(textOf(expanded), /Show spec \(1 line\)/)
  assert.match(textOf(expanded), /Show plan \(1 line\)/)
  const [hunk] = hooks.pilotRevisionDiff('a\nb', 'a\nc')
  assert.deepEqual(hunk.lines, [{ kind: 'context', text: 'a' }, { kind: 'del', text: 'b' }, { kind: 'add', text: 'c' }])
  assert.equal(hunk.header, '@@ -1,2 +1,2 @@')
})

test('the review gate shows the review, the blind QA and names the merge it asks to consent to', () => {
  const pilot = { ...PILOT, phase: 'awaiting_review', reviews: [{ commit: 'abcdef1234', verdict: 'clean', summary: 'ok', deferredMinors: ['nits'], at: 1 }],
    qaRuns: [{ commit: 'abcdef1234', verdict: 'approve', reportIds: ['r1', 'r2'], at: 2 }] }
  const plain = hooks.pilotReviewGate({ pilot, project: PROJECT, busy: false, onAction: {}, t })
  const text = textOf(plain)
  assert.match(text, /Code review: clean at abcdef1/)
  assert.match(text, /Blind QA: approve at abcdef1/)
  // The details sit behind a disclosure now.
  assert.match(text, /Review details \(2 QA reports\)/)
  assert.ok(!text.includes('Rebase and merge'), 'the merge sentence waits for the confirmation')
  assert.ok(expand(plain).some(node => node.props && node.props['data-pilot-confirm'] === 'run-1'))
})

test('the drawer skills summary links to Roadmap settings without mutation controls', () => {
  const installed = { status: 'installed', missing: [], enabled: false, installQueued: false, source: { repo: 'https://github.com/obra/superpowers.git', tag: 'v4.3.1' } }
  let opened = false
  const summary = hooks.pilotSkillsPanel({ projectId: 'p', skills: installed, onAction: {}, onOpenSettings: () => { opened = true }, t })
  const nodes = expand(summary)
  assert.ok(!nodes.some(node => node.type === 'input'))
  assert.match(textOf(summary), /Disabled/)
  nodes.find(node => node.type === 'button').props.onClick()
  assert.equal(opened, true)
})

test('the toolbar badge and attention rows name every gate and open that pilot', () => {
  let picked = null
  const toolbar = hooks.pilotToolbar({
    compact: false, pilotOpen: false, pilotAttention: 2, pilotButtonRef: { current: null },
    showPilot: id => { picked = id }, closePilot: () => {}, onOpenFull: () => {}, projectId: 'p', t,
  })
  assert.match(textOf(toolbar), /Pilot/)
  assert.match(textOf(toolbar), /2/)
  assert.match(expand(toolbar).find(node => node.props?.['data-pilot-tool'] !== undefined).props['aria-label'], /2 need your decision/)

  const asking = { id: 'run-1', milestoneId: 'M1', milestoneTitle: 'Ship it!', phase: 'asking' }
  const review = { id: 'run-2', milestoneId: 'M2', milestoneTitle: 'Later', phase: 'awaiting_review' }
  const strip = hooks.pilotAttention({ pilots: [asking, review], onOpen: id => { picked = id }, t })
  assert.match(textOf(strip), /2 need your decision/)
  assert.match(textOf(strip), /Waiting for your answer/)
  assert.match(textOf(strip), /review the result and merge/)
  const actions = expand(strip).filter(node => node.type === 'button')
  assert.deepEqual(actions.map(node => textOf(node)), ['Answer', 'Open gate'])
  actions[1].props.onClick()
  assert.equal(picked, 'run-2')
})

test('a disarmed pilot offers Resume, never Pause beside it', () => {
  const controls = pilot => expand(hooks.pilotRunActions({
    pilot, busyAction: null, onAction: { run: () => {}, openChat: () => {} }, t,
  })).filter(node => node.type === 'button').map(node => node.props['data-pilot-action']).filter(Boolean)
  assert.deepEqual(controls({ ...PILOT, phase: 'implementing', goalDisarmed: true }), ['resume'])
  assert.deepEqual(controls({ ...PILOT, phase: 'implementing', goalDisarmed: false }), ['pause'])
  assert.deepEqual(controls({ ...PILOT, phase: 'paused', goalDisarmed: true }), ['resume'])
  assert.deepEqual(controls({ ...PILOT, phase: 'awaiting_approval' }), [])
})

test('opening and cancelling confirmation never installs; confirming uses the chosen scope and version', async () => {
  const built = []
  globalThis.fetch = async (url, init) => {
    built.push([url, JSON.parse(init.body)])
    return { ok: true, status: 200, json: async () => ({}) }
  }
  const skills = { missing: ['writing-plans'], installQueued: false,
    source: { repo: 'https://github.com/obra/superpowers.git', tag: 'v4.3.1' } }
  const nodes = expand(hooks.pilotSkillsSettings?.({ projectId: 'p', skills, configVersion: 3, t }))
  const open = nodes.find(node => node.props['data-pilot-skills-install-open'] !== undefined)
  assert.ok(open, 'settings has a non-mutating Install trigger')
  const dialog = nodes.find(node => node.type === 'dialog')
  const modal = { open: false, showModal() { this.open = true }, close() { this.open = false } }
  dialog.props.ref.current = modal
  open.props.onClick()
  assert.equal(modal.open, true)
  assert.match(textOf(dialog), /writing-plans/)
  assert.match(textOf(dialog), /v4\.3\.1/)
  nodes.find(node => node.props['data-pilot-skills-install-cancel'] !== undefined).props.onClick()
  assert.equal(modal.open, false)
  assert.deepEqual(built, [])
  open.props.onClick()
  const form = nodes.find(node => node.type === 'form')
  await form.props.onSubmit({ preventDefault() {}, currentTarget: { elements: { scope: { value: 'project' } } } })
  assert.deepEqual(built, [['/api/roadmap-board/pilot/skills/install', { projectId: 'p', scope: 'project', baseConfigVersion: 3 }]])
})

test('the pilot copy is present for every step and error code', () => {
  for (const step of ['spec', 'asking', 'planning', 'awaiting_approval', 'implementing', 'local_review', 'qa', 'awaiting_review', 'merging', 'paused', 'blocked', 'done', 'aborted']) {
    assert.notEqual(t(`pilot.phase.${step}`), `pilot.phase.${step}`, step)
  }
  for (const code of ['pilot-goal-unavailable', 'pilot-not-startable', 'milestone-piloted', 'pilot-wrong-phase', 'pilot-gate-unmet', 'pilot-not-owner', 'pilot-stale-revision', 'pilot-skills-install-failed', 'unknown-pilot', 'pilot-start-failed']) {
    assert.notEqual(t(`error.${code}`), `error.${code}`, code)
  }
  assert.match(t('pilot.gate.confirm', { branch: 'b', base: 'main', worktree: 'w', count: 2 }), /Rebase and merge b into main, remove worktree w, and mark 2 tasks done\./)
})

test('the pilot requests build the documented HTTP calls', async () => {
  const built = []
  globalThis.fetch = async (url, init = {}) => {
    built.push({ method: init.method ?? 'GET', path: String(url), body: init.body === undefined ? undefined : JSON.parse(init.body) })
    return { ok: true, status: 200, json: async () => ({}) }
  }
  await hooks.pilotRequests.start('p', 'M1')
  await hooks.pilotRequests.decide('run-1', { gate: 'review', decision: 'approve', confirmation: 'tok' })
  await hooks.pilotRequests.setSkills('p', true, 3)
  await hooks.pilotRequests.installSkills('p', 'project', 3)
  await hooks.pilotRequests.get('p', 'M1')
  assert.deepEqual(built.map(call => `${call.method} ${call.path}`), [
    'POST /api/roadmap-board/pilot/start',
    'POST /api/roadmap-board/pilot/runs/run-1/decide',
    'PUT /api/roadmap-board/pilot/skills/enabled',
    'POST /api/roadmap-board/pilot/skills/install',
    'GET /api/roadmap-board/pilot/projects/p/milestones/M1',
  ])
  assert.deepEqual(built[0].body, { projectId: 'p', milestoneId: 'M1' })
  assert.deepEqual(built[1].body, { gate: 'review', decision: 'approve', confirmation: 'tok' })
  assert.deepEqual(built[3].body, { projectId: 'p', scope: 'project', baseConfigVersion: 3 })
})

test('attention rows say what is asked, as in the mockup', () => {
  const why = pilot => hooks.pilotAttentionWhy(pilot, t)
  assert.equal(why({ phase: 'awaiting_approval', revisions: [{ number: 1 }, { number: 2 }] }), 'review the spec and plan (revision 2)')
  assert.equal(why({ phase: 'asking', pendingQuestion: { question: 'Which repo  should\nM13 target?' } }), 'question: Which repo should M13 target?')
  assert.match(why({ phase: 'asking', pendingQuestion: { question: 'x'.repeat(120) } }), /^question: x{79}…$/)
  assert.equal(why({ phase: 'awaiting_review' }), 'review the result and merge')
  assert.equal(why({ phase: 'blocked' }), 'Blocked')
  const row = hooks.pilotAttention({ pilots: [{ id: 'r', milestoneId: 'M14', milestoneTitle: 'Milestone pilot', phase: 'awaiting_approval', revisions: [{ number: 2 }] }], onOpen: () => {}, t })
  assert.match(textOf(row), /M14Milestone pilot· review the spec and plan \(revision 2\)Open gate/)
})

test('the drawer roster line says none, how many are ready, or defers to settings', () => {
  let opened = false
  const line = roster => hooks.pilotAgentsLine({ roster, onOpenSettings: () => { opened = true }, t })
  assert.match(textOf(line({ ready: 0 })), /Project agents · none ready · the pilot runs solo/)
  assert.ok(expand(line({ ready: 0 })).some(node => /rb-pilot-dot-warn/.test(node.props?.className ?? '')))
  assert.match(textOf(line({ ready: 3 })), /Project agents · 3 ready/)
  assert.ok(expand(line({ ready: 3 })).some(node => /rb-pilot-dot-ok/.test(node.props?.className ?? '')))
  assert.match(textOf(line(null)), /managed in Roadmap settings/)
  assert.ok(!expand(line(null)).some(node => /rb-pilot-dot/.test(node.props?.className ?? '')), 'no status dot when the roster is unknown')
  expand(line(null)).find(node => node.type === 'button').props.onClick()
  assert.equal(opened, true)
})

test('the drawer is headed by the pilot id and title, and the diff by its revision', () => {
  const pilot = { ...PILOT, phase: 'awaiting_approval', revisions: [
    { number: 1, spec: 'S', plan: 'a\nold' }, { number: 2, spec: 'S', plan: 'a\nnew' },
  ] }
  const section = hooks.pilotSection({
    view: VIEW, projectId: 'p', t, pilotData: { pilots: [pilot], roster: { ready: 0 }, skills: null, error: null, skillsError: null, loading: false, refresh() {} },
    selectedPilotId: pilot.id, onClose() {}, onSelectPilot() {}, openStart: false,
  })
  const nodes = expand(section)
  const head = nodes.find(node => node.type === 'header' && /rb-pilot-panelhead/.test(node.props.className))
  assert.equal(textOf(head).startsWith('M1Ship it!'), true)
  assert.match(textOf(section), /Changes since revision 1/)
  assert.match(textOf(section), /none ready/)
})

test('Roadmap settings shows the pilot round cap read-only', () => {
  const settings = hooks.pilotSkillsSettings({ projectId: 'p', skills: { missing: [], enabled: true }, configVersion: 3, roundCap: 200, t })
  const row = expand(settings).find(node => node.props?.['data-pilot-round-cap'] === '200')
  assert.ok(row, 'round cap row')
  assert.match(textOf(row), /Pilot round cap.*Automatic continuations before the goal stops.*200/)
  assert.ok(!expand(row).some(node => ['input', 'button', 'select'].includes(node.type)), 'not editable')
  assert.equal(expand(hooks.pilotSkillsSettings({ projectId: 'p', skills: null, configVersion: 3, t })).some(node => node.props?.['data-pilot-round-cap'] !== undefined), false)
})

test('focus stays on a poll but moves when the focused gate action unmounts', () => {
  const keep = hooks.pilotKeepFocus
  const previous = { id: 'run-1', withFooter: true }
  assert.equal(keep(previous, { id: 'run-1', withFooter: true, focusLost: false }), true)
  // A footer that unmounts on a poll must not pull focus away from the step.
  assert.equal(keep(previous, { id: 'run-1', withFooter: false, focusLost: false }), true)
  // A footer that first appears moves focus once, then stays.
  assert.equal(keep({ id: 'run-1', withFooter: false }, { id: 'run-1', withFooter: true, focusLost: false }), false)
  // The focused button is gone (focus fell back to the body): hand focus to the new step's control.
  assert.equal(keep(previous, { id: 'run-1', withFooter: true, focusLost: true }), false)
  assert.equal(keep(previous, { id: 'run-1', withFooter: false, focusLost: true }), false)
  // Another pilot selected, or no pilot at all, always refocuses.
  assert.equal(keep(previous, { id: 'run-2', withFooter: true, focusLost: false }), false)
  assert.equal(keep(null, { id: 'run-1', withFooter: true, focusLost: false }), false)
})

test('a poll never steals focus from a field outside the non-modal panel', () => {
  const focusLost = hooks.pilotFocusLost
  const outside = { id: 'composer' }
  const doc = { body: { id: 'body' }, documentElement: { id: 'html' } }
  assert.equal(focusLost(outside, doc), false)
  assert.equal(focusLost(doc.body, doc), true)
  assert.equal(focusLost(doc.documentElement, doc), true)
  assert.equal(focusLost(null, doc), true)
  // The user types in the chat composer while a poll moves the gate into the footer.
  assert.equal(hooks.pilotKeepFocus({ id: 'run-1', withFooter: true }, { id: 'run-1', withFooter: true, focusLost: focusLost(outside, doc) }), true)
})

test('the dialog names the same branch the Host derives for any title length', () => {
  const title = 'Milestone pilot extra long descriptive title for branch naming parity'
  // The Host caps the slug at 80 characters (src/features/pilot/model.mjs).
  const host = `pilot/m1-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-|-$/g, '')}`
  assert.equal(hooks.pilotBranchName('M1', title), host)
})
