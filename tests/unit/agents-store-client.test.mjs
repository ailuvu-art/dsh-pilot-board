/** M12.4 client: agents edit at the stored directory version, sync with .agent/agents, follow agentsRevision; settings send baseConfigVersion. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const clientSource = readFileSync(new URL('../../client.js', import.meta.url), 'utf8')

function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && typeof child !== 'boolean')
  return { type, props: { ...(props ?? {}), children: flat } }
}
const names = ['useCallback', 'useEffect', 'useMemo', 'useRef', 'useState', 'useSyncExternalStore', 'useLayoutEffect', 'useId', 'useTransition', 'useDeferredValue', 'useContext', 'useReducer']
const STUB = {
  useCallback: fn => fn, useEffect: () => undefined, useLayoutEffect: () => undefined, useMemo: fn => fn(),
  useRef: value => ({ current: value }), useState: value => [typeof value === 'function' ? value() : value, () => {}],
  useReducer: (_r, value) => [value, () => {}], useSyncExternalStore: (_s, get) => get(), useId: () => ':r0:',
  useTransition: () => [false, fn => fn()], useDeferredValue: value => value, useContext: () => ({}),
}
let current = STUB
const React = { Fragment: Symbol('Fragment'), createElement, Component: class {} }
for (const name of names) React[name] = (...args) => current[name](...args)

let registered
globalThis.window = { __ModuleLoader__: { load: entry => { registered = entry } } }
new Function(clientSource)()
const face = registered.factory(specifier => (specifier === 'react' ? React : (() => { throw new Error(`unexpected module ${specifier}`) })()))
const hooks = face.testHooks()
const t = hooks.t

/** State, refs, callbacks and effects that persist across renders; effects run on `flush`. */
function harness() {
  const slots = []
  let cursor = 0
  let queue = []
  const changed = (before, deps) => before === undefined || deps === undefined || deps.length !== before.length || deps.some((dep, i) => !Object.is(dep, before[i]))
  const impl = {
    ...STUB,
    useState(initial) {
      const at = cursor++
      if (!(at in slots)) slots[at] = { value: typeof initial === 'function' ? initial() : initial }
      const slot = slots[at]
      return [slot.value, next => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
    },
    useRef(initial) {
      const at = cursor++
      if (!(at in slots)) slots[at] = { current: initial }
      return slots[at]
    },
    useCallback(fn, deps) {
      const at = cursor++
      if (!(at in slots) || changed(slots[at].deps, deps)) slots[at] = { fn, deps }
      return slots[at].fn
    },
    useEffect(fn, deps) {
      const at = cursor++
      const before = slots[at]
      if (before !== undefined && !changed(before.deps, deps)) return
      slots[at] = { deps }
      queue.push(fn)
    },
  }
  return {
    render(fn) {
      current = impl
      cursor = 0
      try { return fn() } finally { current = STUB }
    },
    flush() {
      const run = queue
      queue = []
      for (const effect of run) effect()
    },
  }
}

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
const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve)) }
const button = (tree, label) => tree.find(node => node.type === 'button' && textOf(node) === label)

const ROW = { name: 'reviewer', description: 'Reviews.', body: 'x', extra: [], fileHash: null, version: 4, error: null, model: null, status: 'not-assigned' }
const DIRECTORY = { version: 4, agents: [ROW], invalid: [], syncStatus: 'unsynced' }

/** fetch double: answers by method + path suffix, records [method, path, body]. */
function fakeFetch(answers) {
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const path = String(url).replace('/api/roadmap-board', '')
    calls.push([method, path, init.body === undefined ? undefined : JSON.parse(init.body)])
    const key = Object.keys(answers).find(k => `${method} ${path}`.endsWith(k))
    const [status, body] = key === undefined ? [200, {}] : answers[key]
    return { ok: status < 400, status, statusText: String(status), json: async () => body }
  }
  return calls
}

test('the panel sends the stored version it read with edits and removes', async () => {
  const h = harness()
  const calls = fakeFetch({ 'GET /projects/p1/agents': [200, DIRECTORY], '/remove': [200, { removed: 'reviewer', version: 5 }] })
  const props = { projectId: 'p1', t, initial: { open: true } }
  const render = () => h.render(() => expand(hooks.agentsPanel(props)))
  render()
  h.flush()
  await settle()
  const tree = render()
  assert.match(textOf(tree), /\.agent\/agents differs from the board/)
  button(tree, 'Remove').props.onClick()
  button(render(), 'Remove the agent').props.onClick()
  await settle()
  assert.deepEqual(calls.find(([method]) => method === 'POST'), ['POST', '/projects/p1/agents/reviewer/remove', { baseVersion: 4 }])
})

test('an export refused for outside edits names the files and offers Overwrite, which sends force', async () => {
  const h = harness()
  const calls = fakeFetch({
    'GET /projects/p1/agents': [200, DIRECTORY],
    'POST /projects/p1/agents/export': [409, { code: 'agent-file-conflict', message: 'Nothing was exported', files: [{ name: 'reviewer', path: '.agent/agents/reviewer.md' }] }],
  })
  const render = () => h.render(() => expand(hooks.agentsPanel({ projectId: 'p1', t, initial: { open: true, agents: [ROW], version: 4, syncStatus: 'unsynced' } })))
  button(render(), 'Export to .agent/agents').props.onClick(false)
  await settle()
  const tree = render()
  assert.match(textOf(tree), /Edited outside the board: \.agent\/agents\/reviewer\.md/)
  button(tree, 'Overwrite and export').props.onClick()
  await settle()
  assert.deepEqual(calls.filter(([method]) => method === 'POST').map(call => call[2]), [{}, { force: true }])
})

test('import sends baseVersion and merge, then reports the counts', async () => {
  const h = harness()
  const calls = fakeFetch({
    'GET /projects/p1/agents': [200, { ...DIRECTORY, version: 5, syncStatus: 'synced' }],
    'POST /projects/p1/agents/import': [200, { ...DIRECTORY, version: 5, counts: { added: 1, updated: 2, removed: 0, kept: 3 } }],
  })
  const render = () => h.render(() => expand(hooks.agentsPanel({ projectId: 'p1', t, initial: { open: true, agents: [ROW], version: 4 } })))
  button(render(), 'Import from .agent/agents').props.onClick()
  await settle()
  assert.deepEqual(calls[0], ['POST', '/projects/p1/agents/import', { baseVersion: 4, mode: 'merge' }])
  assert.match(textOf(render()), /Imported: 1 added, 2 updated, 3 kept\./)
})

test('a new agentsRevision on the board re-reads the agents', async () => {
  const h = harness()
  const calls = fakeFetch({ 'GET /projects/p1/agents': [200, DIRECTORY] })
  const render = revision => h.render(() => expand(hooks.agentsPanel({ projectId: 'p1', t, agentsRevision: revision, initial: { open: true, agents: [ROW], version: 4 } })))
  render(1)
  h.flush()
  await settle()
  const before = calls.filter(([, path]) => path === '/projects/p1/agents').length
  render(1)
  h.flush()
  await settle()
  assert.equal(calls.filter(([, path]) => path === '/projects/p1/agents').length, before, 'same revision: no reload')
  render(2)
  h.flush()
  await settle()
  assert.equal(calls.filter(([, path]) => path === '/projects/p1/agents').length, before + 1)
})

test('the settings form sends the config version it was opened at and resets on a conflict', async () => {
  const h = harness()
  const view = { project: { baseBranch: 'main', roadmapPath: 'ROADMAP.md', verifyCommand: '', configVersion: 3 } }
  const saved = []
  let answer = Promise.resolve()
  const props = { view, busy: false, t, onClose() {}, onError() {}, onSave: patch => { saved.push(patch); return answer } }
  const render = () => h.render(() => expand(hooks.settingsForm(props)))
  const input = (tree, name) => tree.find(node => node.type === 'input' && node.props.name === name)
  input(render(), 'verifyCommand').props.onChange({ target: { value: 'npm test' } })
  const submit = () => render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  submit()
  assert.deepEqual(saved[0], { verifyCommand: 'npm test', baseConfigVersion: 3 })

  answer = Promise.reject(Object.assign(new Error('changed'), { code: 'config-version-conflict', details: { configVersion: 4 } }))
  answer.catch(() => {})
  view.project = { ...view.project, verifyCommand: 'npm run check', configVersion: 4 }
  input(render(), 'verifyCommand').props.onChange({ target: { value: 'mine' } })
  submit()
  await settle()
  assert.equal(input(render(), 'verifyCommand').props.value, 'npm run check', 'the form shows the current settings')
  input(render(), 'verifyCommand').props.onChange({ target: { value: 'mine' } })
  answer = Promise.resolve()
  submit()
  assert.equal(saved.at(-1).baseConfigVersion, 4)
})

test('an open edit form keeps the version it was opened at when a stream refresh loads a newer one', async () => {
  const h = harness()
  const answers = { 'GET /projects/p1/agents': [200, DIRECTORY] }
  const calls = fakeFetch(answers)
  const draft = { name: 'reviewer', description: 'Reviews.', body: 'x', isNew: false, version: 4 }
  const render = revision => h.render(() => expand(hooks.agentsPanel({ projectId: 'p1', t, agentsRevision: revision, initial: { open: true, agents: [ROW], version: 4, draft } })))
  render(1)
  h.flush()
  await settle()
  // Another tab saves: the stream moves agentsRevision and the panel reloads at version 5.
  answers['GET /projects/p1/agents'] = [200, { ...DIRECTORY, version: 5, agents: [{ ...ROW, body: 'from another tab', version: 5 }] }]
  render(2)
  h.flush()
  await settle()
  render(2).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  await settle()
  assert.deepEqual(calls.filter(([method]) => method !== 'GET').map(([method, path, body]) => [method, path, body.baseVersion]), [['PUT', '/projects/p1/agents/reviewer', 4]])
})

test('a remove confirmation keeps the version it was opened at', async () => {
  const h = harness()
  const answers = { 'GET /projects/p1/agents': [200, DIRECTORY] }
  const calls = fakeFetch(answers)
  const render = revision => h.render(() => expand(hooks.agentsPanel({ projectId: 'p1', t, agentsRevision: revision, initial: { open: true, agents: [ROW], version: 4 } })))
  render(1)
  h.flush()
  await settle()
  button(render(1), 'Remove').props.onClick()
  answers['GET /projects/p1/agents'] = [200, { ...DIRECTORY, version: 5 }]
  render(2)
  h.flush()
  await settle()
  button(render(2), 'Remove the agent').props.onClick()
  await settle()
  assert.deepEqual(calls.filter(([method]) => method !== 'GET').map(([method, path, body]) => [method, path, body.baseVersion]), [['POST', '/projects/p1/agents/reviewer/remove', 4]])
})
