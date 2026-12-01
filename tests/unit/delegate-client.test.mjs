/** M7.3 card label: a delegated row shows its agent and model; another subagent is "ad hoc". */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const clientSource = readFileSync(new URL('../../client.js', import.meta.url), 'utf8')

function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && typeof child !== 'boolean')
  return { type, props: { ...(props ?? {}), children: flat } }
}
const hooks = ['useCallback', 'useEffect', 'useMemo', 'useRef', 'useState', 'useSyncExternalStore', 'useLayoutEffect', 'useId', 'useTransition', 'useDeferredValue', 'useContext', 'useReducer']
const React = { Fragment: Symbol('Fragment'), createElement, Component: class {} }
for (const name of hooks) {
  React[name] = {
    useCallback: fn => fn,
    useEffect: () => undefined,
    useLayoutEffect: () => undefined,
    useMemo: fn => fn(),
    useRef: value => ({ current: value }),
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useReducer: (_reducer, value) => [value, () => {}],
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    useId: () => ':r0:',
    useTransition: () => [false, fn => fn()],
    useDeferredValue: value => value,
    useContext: () => ({}),
  }[name]
}

let registered
globalThis.window = { __ModuleLoader__: { load: entry => { registered = entry } } }
new Function(clientSource)()
const face = registered.factory(specifier => (specifier === 'react' ? React : (() => { throw new Error(`unexpected module ${specifier}`) })()))
const { agentRow, t } = face.testHooks()

/** Text of a rendered AgentRow tree. */
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node !== 'object') return ''
  if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}))
  return textOf(node.props?.children)
}

const row = (node) => textOf(agentRow({ node, depth: 1, handlers: {}, t }))
const MODEL = { provider: 'omni-gpt', model: 'codex' }

test('a delegated subagent shows its agent name and mapped model, and no ad hoc label', () => {
  const text = row({ sessionId: 'child-1', name: 'reviewer', ...MODEL, state: 'working', delegated: true, agent: 'reviewer' })
  assert.match(text, /reviewer/)
  assert.match(text, /omni-gpt\/codex/)
  assert.doesNotMatch(text, /ad hoc/)
})

test('another subagent is labelled ad hoc exactly once', () => {
  const text = row({ sessionId: 'child-2', name: 'explore', state: 'idle', delegated: false })
  assert.match(text, /ad hoc/)
  assert.equal((text.match(/ad hoc/g) ?? []).length, 1)
})

test('a row the registry cannot classify yet gets no label', () => {
  const text = row({ sessionId: 'child-3', name: 'unknown', state: 'idle' })
  assert.doesNotMatch(text, /ad hoc/)
})
