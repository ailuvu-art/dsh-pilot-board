/** Agent file format (spec 2026-11-28-agent-directory §2). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GENERATED_HEADER, renderCodexAgent, tomlString, fieldsError, hashOf, nameError, normalizeBody, parseAgentFile, serializeAgent } from '../../src/features/agents/directory.mjs'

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

/* ── review fixes: an invalid file keeps its content; YAML continuation lines ── */

test('an invalid file keeps its instructions and other frontmatter lines, so a fix loses nothing', () => {
  const text = '---\nname: x\nmodel: keep-me\ndescription: |\n  folded purpose\n  second line\ntools: Read\n---\nimportant body\n'
  const agent = parseAgentFile('x.md', text)
  assert.match(agent.error, /single-line/)
  assert.equal(agent.body, 'important body')
  assert.deepEqual(agent.extra, ['model: keep-me', 'tools: Read'], 'block lines belong to description, not extra')
  assert.equal(agent.description, 'folded purpose second line', 'the form shows the old purpose')
  const saved = parseAgentFile('x.md', serializeAgent({ name: 'x', description: 'fixed', body: agent.body, extra: agent.extra }))
  assert.equal(saved.error, null)
  assert.deepEqual(saved.extra, ['model: keep-me', 'tools: Read'])
})

test('a file without frontmatter shows its whole text as the instructions', () => {
  const agent = parseAgentFile('x.md', 'Just text\nmore\n')
  assert.match(agent.error, /frontmatter/)
  assert.equal(agent.body, 'Just text\nmore')
})

test('a multi-line plain description is folded like YAML and never moved to extra', () => {
  const agent = parseAgentFile('x.md', '---\nname: x\ndescription: first\n  second\ntools:\n  - Read\n---\nBody\n')
  assert.equal(agent.error, null)
  assert.equal(agent.description, 'first second')
  assert.deepEqual(agent.extra, ['tools:', '  - Read'])
})

test('quoted values may carry a trailing comment; a closing line may carry trailing spaces', () => {
  const agent = parseAgentFile('x.md', '---\nname: "x" # id\ndescription: \'Checks it\'  # why\n--- \nBody\n')
  assert.equal(agent.error, null)
  assert.equal(agent.name, 'x')
  assert.equal(agent.description, 'Checks it')
})

test('a blank line inside a value stays part of it and never reaches extra', () => {
  const plain = parseAgentFile('x.md', '---\nname: x\ndescription: a\n\n  b\nmodel: m\n---\nBody\n')
  assert.equal(plain.error, null)
  assert.equal(plain.description, 'a b')
  assert.deepEqual(plain.extra, ['model: m'])
  const block = parseAgentFile('x.md', '---\nname: x\ndescription: |\n  para1\n\n  para2\n\nmodel: m\n---\nBody\n')
  assert.match(block.error, /single-line/)
  assert.equal(block.description, 'para1 para2')
  assert.deepEqual(block.extra, ['', 'model: m'], 'a blank line not followed by an indented one stays in extra')
  const saved = parseAgentFile('x.md', serializeAgent({ name: 'x', description: 'fixed', body: block.body, extra: block.extra }))
  assert.equal(saved.error, null)
})

test('renderCodexAgent encodes the Codex fields as TOML basic strings', () => {
  const agent = { name: 'reviewer', description: 'Says "hi" \\ there', body: 'Line 1\n\tLine 2 \u007f end' }
  const [header, ...lines] = renderCodexAgent(agent).trimEnd().split('\n')
  assert.ok(header.startsWith(GENERATED_HEADER))
  assert.deepEqual(Object.fromEntries(lines.map(line => {
    const [, key, value] = /^(\w+) = (".*")$/.exec(line)
    return [key, JSON.parse(value)]
  })), { name: agent.name, description: agent.description, developer_instructions: agent.body })
  assert.equal(/[\u0000-\u001f\u007f]/.test(lines.join('')), false)
  assert.equal(tomlString('\u007f'), '"\\u007F"')
})
