import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildClient } from '../../scripts/build.mjs'

let entry
const react = {
  createElement: (type, props, ...children) => ({ type, props, children: children.flat(Infinity) }),
  useState: value => [value, () => {}],
  useMemo: fn => fn(),
  Component: class {},
}
new Function('window', buildClient())({ __ModuleLoader__: { load: module => { entry = module } } })
const { pilotRevisionDiff, pilotPlanGate, t } = entry.factory(() => react).testHooks()

function nodesOf(node) {
  if (node == null || typeof node !== 'object') return []
  return [node, ...node.children.flatMap(nodesOf)]
}

test('interior matches remain context and distant changes get accurate separate ranges', () => {
  const body = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  const diff = pilotRevisionDiff(['old', ...body, 'last'].join('\n'), ['new', 'extra', ...body, 'updated'].join('\n'))
  assert.deepEqual(diff.map(h => h.header), ['@@ -1,3 +1,4 @@', '@@ -7,3 +8,3 @@'])
  assert.deepEqual(diff.flatMap(h => h.lines).filter(line => line.kind !== 'context'), [
    { kind: 'del', text: 'old' }, { kind: 'add', text: 'new' }, { kind: 'add', text: 'extra' },
    { kind: 'del', text: 'last' }, { kind: 'add', text: 'updated' },
  ])
})

test('identical text emits no hunks and an empty file has zero old lines', () => {
  assert.deepEqual(pilotRevisionDiff('one\none', 'one\none'), [])
  assert.deepEqual(pilotRevisionDiff('', 'added'), [
    { header: '@@ -0,0 +1,1 @@', lines: [{ kind: 'add', text: 'added' }] },
  ])
})

test('plan gate shows spec and plan diffs without opening either document', () => {
  const revisions = [
    { number: 1, spec: 'old requirement', plan: 'old step' },
    { number: 2, spec: 'new requirement', plan: 'new step' },
  ]
  const nodes = nodesOf(pilotPlanGate({ pilot: { id: 'p', revisions }, busy: false, onAction: {}, t }))
  assert.equal(nodes.filter(node => node.props?.className === 'rb-pilot-hunk').length, 2)
  const rows = nodes.filter(node => node.props?.className?.startsWith('rb-pilot-line '))
  assert.deepEqual(rows.map(node => node.children.map(child => child.children[0])), [
    ['−', 'old requirement'], ['+', 'new requirement'], ['−', 'old step'], ['+', 'new step'],
  ])
  assert.equal(nodes.some(node => node.type === 'pre'), false)
})

test('reordered and repeated lines stay exact instead of being reported as a set difference', () => {
  const [hunk] = pilotRevisionDiff('a\nb\na\nc', 'a\na\nb\nc')
  assert.deepEqual(hunk.lines, [
    { kind: 'context', text: 'a' },
    { kind: 'del', text: 'b' },
    { kind: 'context', text: 'a' },
    { kind: 'add', text: 'b' },
    { kind: 'context', text: 'c' },
  ])
  const [reordered] = pilotRevisionDiff('one\ntwo\nthree', 'three\ntwo\none')
  assert.equal(reordered.lines.filter(line => line.kind === 'context').map(line => line.text).join(','), 'three')
  assert.deepEqual(reordered.lines.filter(line => line.kind !== 'context').map(line => line.text), ['one', 'two', 'two', 'one'])
})
