/** Agent file format (spec 2026-11-28-agent-directory §2). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fieldsError, hashOf, nameError, normalizeBody, parseAgentFile, serializeAgent } from '../../src/agents.mjs'

const FILE = `---
name: reviewer
description: Reviews a diff for bugs. Never edits code.
tools: Read, Grep
---

You are a code reviewer.
Report findings only.
`

test('nameError accepts kebab-case names up to 64 characters', () => {
  assert.equal(nameError('reviewer'), null)
  assert.equal(nameError('qa-2'), null)
  assert.equal(nameError('a'.repeat(64)), null)
  for (const bad of ['', 'Reviewer', '-qa', 'qa-', 'q--a', 'q a', 'q_a', '../x', 'a'.repeat(65), undefined]) {
    assert.notEqual(nameError(bad), null, String(bad))
  }
})

test('parseAgentFile reads name, description, body and keeps other frontmatter lines', () => {
  assert.deepEqual(parseAgentFile('reviewer.md', FILE), {
    name: 'reviewer',
    description: 'Reviews a diff for bugs. Never edits code.',
    body: 'You are a code reviewer.\nReport findings only.',
    extra: ['tools: Read, Grep'],
    hash: hashOf(FILE),
    error: null,
  })
})

test('parseAgentFile reads single- and double-quoted scalars', () => {
  const text = `---\nname: 'qa'\ndescription: "Checks \\"Done when\\" items: as a user"\n---\nBody\n`
  const agent = parseAgentFile('qa.md', text)
  assert.equal(agent.error, null)
  assert.equal(agent.name, 'qa')
  assert.equal(agent.description, 'Checks "Done when" items: as a user')
})

test('parseAgentFile reports an invalid file without throwing', () => {
  const cases = [
    ['no frontmatter', 'reviewer.md', 'Just text\n', /frontmatter/],
    ['unclosed frontmatter', 'reviewer.md', '---\nname: reviewer\n', /frontmatter/],
    ['missing name', 'reviewer.md', '---\ndescription: x\n---\nBody\n', /name is missing/],
    ['other name', 'reviewer.md', '---\nname: qa\ndescription: x\n---\nBody\n', /does not match the file name/],
    ['block description', 'reviewer.md', '---\nname: reviewer\ndescription: >\n  folded\n---\nBody\n', /single-line/],
    ['missing description', 'reviewer.md', '---\nname: reviewer\n---\nBody\n', /description/],
    ['empty body', 'reviewer.md', '---\nname: reviewer\ndescription: x\n---\n\n', /instructions are required/],
    ['bad file name', 'Bad Name.md', '---\nname: Bad Name\ndescription: x\n---\nBody\n', /name may contain only/],
  ]
  for (const [label, file, text, pattern] of cases) {
    const agent = parseAgentFile(file, text)
    assert.match(String(agent.error), pattern, label)
    assert.equal(agent.hash, hashOf(text), label)
  }
})

test('fieldsError enforces the limits', () => {
  const ok = { name: 'qa', description: 'Checks.', body: 'Do it.' }
  assert.equal(fieldsError(ok), null)
  assert.match(fieldsError({ ...ok, description: 'x'.repeat(1025) }), /1024/)
  assert.match(fieldsError({ ...ok, description: 'two\nlines' }), /one line/)
  assert.match(fieldsError({ ...ok, body: 'x'.repeat(16 * 1024 + 1) }), /16384 bytes/)
  assert.match(fieldsError({ ...ok, body: 'bad \uD800 surrogate' }), /Unicode/)
  assert.match(fieldsError({ ...ok, body: '  ' }), /instructions are required/)
})

test('serializeAgent round-trips through parseAgentFile and keeps extra lines', () => {
  const input = { name: 'reviewer', description: 'Says "no": politely — ünïcode', body: 'Line 1\n\nLine 3', extra: ['tools: Read', 'model: sonnet'] }
  const text = serializeAgent(input)
  assert.ok(text.startsWith('---\nname: reviewer\n'))
  assert.ok(text.endsWith('Line 3\n'))
  const parsed = parseAgentFile('reviewer.md', text)
  assert.equal(parsed.error, null)
  assert.deepEqual({ name: parsed.name, description: parsed.description, body: parsed.body, extra: parsed.extra }, input)
})

test('normalizeBody drops leading blank lines and trailing whitespace only', () => {
  assert.equal(normalizeBody('\n\n  indented\nend  \n\n'), '  indented\nend')
})
