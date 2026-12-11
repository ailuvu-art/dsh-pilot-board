/**
 * M18.1: the plan gate opens the latest committed spec and plan in DSH Preview.
 *
 * The button replaces the plain-text disclosure only when the Preview plugin is
 * registered and the server named a committed file; otherwise the disclosure
 * keeps rendering the submitted text.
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

const PILOT = {
  id: 'run-1', projectId: 'p', milestoneId: 'M1', milestoneTitle: 'Ship it', taskIds: ['M1.1'],
  sessionId: 'sess-pilot', phase: 'awaiting_approval', revisions: [{ number: 1, spec: 'Spec text', plan: 'Plan text' }],
}

function gate({ preview, documents = { spec: 'docs/superpowers/specs/2026-02-01-design.md', plan: 'docs/superpowers/plans/2026-02-01.md' } } = {}) {
  return hooks.pilotPlanGate({ pilot: { ...PILOT, documents }, busy: false, onAction: {}, t, preview })
}

test('available Preview buttons replace each disclosure and open the pilot Session address', () => {
  const opened = []
  const preview = { available: () => true, open: (sessionId, path) => { opened.push([sessionId, path]) } }
  const rendered = gate({ preview })
  const nodes = expand(rendered)
  const buttons = nodes.filter(node => node.props?.['data-pilot-preview'] !== undefined)
  assert.deepEqual(buttons.map(node => node.props['data-pilot-preview']), ['spec', 'plan'])
  assert.doesNotMatch(textOf(rendered), /Show spec/)
  assert.doesNotMatch(textOf(rendered), /Show plan/)

  buttons.find(node => node.props['data-pilot-preview'] === 'spec').props.onClick()
  buttons.find(node => node.props['data-pilot-preview'] === 'plan').props.onClick()
  assert.deepEqual(opened, [
    ['sess-pilot', 'docs/superpowers/specs/2026-02-01-design.md'],
    ['sess-pilot', 'docs/superpowers/plans/2026-02-01.md'],
  ])
})

test('without the Preview plugin the plain-text disclosures stay', () => {
  const preview = { available: () => false, open: () => { throw new Error('must not open') } }
  const rendered = gate({ preview })
  const nodes = expand(rendered)
  assert.equal(nodes.some(node => node.props?.['data-pilot-preview'] !== undefined), false)
  assert.match(textOf(rendered), /Show spec \(1 line\)/)
  assert.match(textOf(rendered), /Show plan \(1 line\)/)
})

test('a document the pilot did not commit keeps its own disclosure', () => {
  const opened = []
  const preview = { available: () => true, open: (sessionId, path) => { opened.push([sessionId, path]) } }
  const rendered = gate({ preview, documents: { spec: null, plan: 'docs/superpowers/plans/2026-02-01.md' } })
  const nodes = expand(rendered)
  const buttons = nodes.filter(node => node.props?.['data-pilot-preview'] !== undefined)
  assert.deepEqual(buttons.map(node => node.props['data-pilot-preview']), ['plan'])
  assert.match(textOf(rendered), /Show spec \(1 line\)/)
  assert.doesNotMatch(textOf(rendered), /Show plan/)
})

test('the file address names the pilot Session and encodes every path segment', () => {
  assert.equal(
    hooks.pilotPreviewAddress('session-a', 'docs/superpowers/specs/a b#c.md'),
    'dsh-resource://file/session/session-a/docs/superpowers/specs/a%20b%23c.md',
  )
  assert.equal(
    hooks.pilotPreviewAddress('session-a', 'C:/docs/plan.md'),
    'dsh-resource://file/session/session-a/C:/docs/plan.md',
  )
})

test('the bound port checks the text tab type and opens it by kind', () => {
  let opened = null
  const ctx = {
    sidebarRightTabs: { get: kind => (kind === 'text' ? { kind } : undefined) },
    get: name => (name === 'sidebarRight'
      ? { mounted: { getSnapshot: () => 'session-a' }, openResource: (address, options) => { opened = { address, options } } }
      : undefined),
  }
  const port = hooks.bindPilotPreview(ctx)
  assert.equal(port.available(), true)
  assert.equal(port.open('session-a', 'docs/superpowers/plans/p.md'), true)
  assert.deepEqual(opened, {
    address: 'dsh-resource://file/session/session-a/docs/superpowers/plans/p.md',
    options: { kind: 'text' },
  })

  assert.equal(hooks.bindPilotPreview({ sidebarRightTabs: { get: () => undefined }, get: () => undefined }).available(), false)

  // A main panel fills the column, so there is no Session surface to open into.
  const mainPanel = {
    sidebarRightTabs: { get: () => ({ kind: 'text' }) },
    get: () => ({ mounted: { getSnapshot: () => undefined }, openResource: () => { throw new Error('must not open') } }),
  }
  assert.equal(hooks.bindPilotPreview(mainPanel).available(), false)
  assert.equal(hooks.bindPilotPreview(mainPanel).open('session-a', 'docs/x.md'), false)
})
