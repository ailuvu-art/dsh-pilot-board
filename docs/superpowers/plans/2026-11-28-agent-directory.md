# Agent directory and role-based delegation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a human keep project agents in `.agent/agents`, map each to a DSH model on the board, and let a task's main agent delegate work to them through `roadmap_delegate`; confirm the same files work in Codex and Claude Code.

**Architecture:** `src/agents.mjs` owns the files under `.agent/` (parse, validate, atomic write, Codex TOML, links). `src/agent-service.mjs` combines files with model mappings stored in a new lazily opened storage domain, and with a models port over DSH's catalog. `src/agent-runtime.mjs` adapts DSH services (model catalog, `llm`, `subagents`). `roadmap_delegate` lives with the other tools in `src/tools.mjs`, with prompt and roster text in `src/delegate.mjs`. The board UI gets one collapsible **Project agents** section.

**Tech Stack:** Plain ESM (`.mjs`), Node's `node:test`, React through the DSH module loader (`client.js`, no build step), DSH storage domains (zod schemas).

**Spec:** `docs/superpowers/specs/2026-11-28-agent-directory-design.md`.

## Global Constraints

- No new dependencies; `package.json` stays unchanged. No build step.
- Agent name: 1–64 characters, `a-z`, `0-9` and single `-`, not at either end; equal to the file name without `.md`.
- Description (purpose): 1–1024 characters, one line, no control characters. Instructions (body): non-empty, at most 16 KB (16384 bytes). Assignment: at most 8 KB (8192 bytes).
- The board reads and writes only `.agent/` and the four link paths of §7, in the project's **main working tree**. It never commits, and never deletes anything outside those paths.
- Model mappings live in storage domain `dsh_roadmap_board_agents_v1`, tables `mappings` and `delegations`, opened on first use. A normal board load must not open it.
- No silent model fallback: an unassigned or unavailable model refuses the delegation.
- Every UI string goes into four places with identical key sets and placeholders: `enDict()` and `viDict()` in `client.js`, `locale/en.json`, `locale/vi.json`. Colours only through `--dsw-alias-*` tokens; never insert Host text as HTML.
- Errors are `fail(code, message, details?)` with the code registered in `STATUS_BY_CODE` (`src/errors.mjs`).
- Verify with `npm run check` and `npm test` from the worktree root.

## Process

One roadmap task = one branch and worktree, created by the board's **Start** (AGENTS.md). Each roadmap task ends with the AGENTS.md gate: code review → QA loop → `roadmap_submit`. Plan tasks map to roadmap tasks like this:

| Roadmap task | Plan tasks |
|---|---|
| M7.1 Manage project agents | 1–4 |
| M7.2 Map agents to available models | 5–7 |
| M7.3 Main agent delegates work | 8–10 (Task 10 needs M1.2 merged into `main`) |
| M7.4 Confirm `.agent` agents in Codex and Claude Code | 11–12 |

## File Structure

| File | Responsibility | Tasks |
|---|---|---|
| `src/agents.mjs` (new) | Agent file format, safe directories, atomic writes, Codex TOML, links | 1, 2, 11, 12 |
| `src/agent-service.mjs` (new) | Per-project agent directory: files + mappings + model status, serialised mutations | 3, 6, 8, 11, 12 |
| `src/agent-runtime.mjs` (new) | DSH adapters: models port, subagent spawner | 6, 8 |
| `src/delegate.mjs` (new) | Delegation prompt, roster text, delegation registry, ad hoc marking | 8, 9, 10 |
| `src/errors.mjs` | New error codes | 3, 6, 8, 12 |
| `src/git.mjs` | `mainWorktreeRoot(commonDir)` | 3 |
| `src/service.mjs` | `projectRoot(projectId)` | 3 |
| `src/store.mjs`, `src/domain.mjs` | Generic lazy domain; agents domain and tables | 5 |
| `src/api.mjs` | Agents, models and links routes | 3, 6, 12 |
| `src/tools.mjs` | `roadmap_delegate`; roster in status/claim results | 8, 9 |
| `src/start.mjs` | Roster in the kickoff | 9 |
| `index.mjs` | Wiring | 3, 6, 8, 9, 10 |
| `client.js`, `locale/*.json` | Project agents section | 4, 7, 10, 12 |
| `README.md`, `SPEC.md`, `CONTRACTS.md` | Docs | 4, 7, 9, 12 |
| `tests/unit/agents.test.mjs`, `tests/host/agents-fs.test.mjs`, `tests/unit/agent-service.test.mjs`, `tests/unit/agent-runtime.test.mjs`, `tests/unit/delegate.test.mjs` (new) | Tests | 1–12 |

---

# M7.1 — Manage project agents in `.agent/agents`

### Task 1: Agent file format

**Files:**
- Create: `src/agents.mjs`
- Test: `tests/unit/agents.test.mjs`

**Interfaces:**
- Produces: `nameError(name): string|null`, `fieldsError({ name, description, body }): string|null`, `normalizeBody(text): string`, `hashOf(text): string` (sha256 hex), `parseAgentFile(fileName, text): AgentFile`, `serializeAgent({ name, description, body, extra? }): string`, constants `AGENTS_DIR = ['.agent', 'agents']`, `FILE_MAX_BYTES = 65536`.
- `AgentFile = { name: string, description: string, body: string, extra: string[], hash: string|null, error: string|null }`. `extra` are the frontmatter lines other than `name:` and `description:`, kept verbatim.

- [ ] **Step 1: Write the failing test**

Create `tests/unit/agents.test.mjs`:

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/agents.test.mjs`
Expected: FAIL with `Cannot find module '…/src/agents.mjs'`.

- [ ] **Step 3: Write minimal implementation**

Create `src/agents.mjs`:

```js
/**
 * Project agent definitions in `.agent/agents/<name>.md`
 * (docs/superpowers/specs/2026-11-28-agent-directory-design.md §2).
 *
 * A file is YAML frontmatter plus a Markdown body (the agent's instructions).
 * Only the top-level `name` and `description` scalars are read; every other
 * frontmatter line is kept verbatim on save and otherwise ignored. Block
 * scalars (`|`, `>`) are not supported for those two fields.
 *
 * @typedef {{ name: string, description: string, body: string, extra: string[], hash: string|null, error: string|null }} AgentFile
 */
import { createHash } from 'node:crypto'

export const AGENTS_DIR = Object.freeze(['.agent', 'agents'])
export const NAME_MAX = 64
export const DESCRIPTION_MAX = 1024
export const BODY_MAX_BYTES = 16 * 1024
/** A file larger than this is listed as invalid without being parsed. */
export const FILE_MAX_BYTES = 64 * 1024

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const CONTROL = /[\u0000-\u001f\u007f]/

/** @param {string} text @returns {string} sha256 hex of the UTF-8 text */
export const hashOf = text => createHash('sha256').update(String(text), 'utf8').digest('hex')

/** Leading blank lines and trailing whitespace are not part of the instructions. */
export const normalizeBody = text => String(text ?? '').replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, '')

/** @param {unknown} name @returns {string|null} why the name is not allowed */
export function nameError(name) {
  if (typeof name !== 'string' || name === '') return 'name is required'
  if (name.length > NAME_MAX) return `name is longer than ${NAME_MAX} characters`
  if (!NAME_PATTERN.test(name)) return 'name may contain only a-z, 0-9 and single "-", not at either end'
  return null
}

/** @param {{ name: unknown, description: unknown, body: unknown }} fields @returns {string|null} */
export function fieldsError({ name, description, body }) {
  const named = nameError(name)
  if (named !== null) return named
  if (typeof description !== 'string' || description.trim() === '') return 'description (the purpose) is required'
  if (description.length > DESCRIPTION_MAX) return `description is longer than ${DESCRIPTION_MAX} characters`
  if (CONTROL.test(description)) return 'description must be one line without control characters'
  if (!description.isWellFormed()) return 'description is not valid Unicode'
  if (typeof body !== 'string' || body.trim() === '') return 'instructions are required'
  if (Buffer.byteLength(body, 'utf8') > BODY_MAX_BYTES) return `instructions are longer than ${BODY_MAX_BYTES} bytes`
  if (!body.isWellFormed()) return 'instructions are not valid Unicode'
  if (body.includes('\u0000')) return 'instructions must not contain NUL characters'
  return null
}

/** @param {string} text @returns {{ head: string[], body: string } | null} */
function splitFrontmatter(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (lines[0] !== '---') return null
  const end = lines.indexOf('---', 1)
  if (end === -1) return null
  return { head: lines.slice(1, end), body: lines.slice(end + 1).join('\n') }
}

/** The value after `key:` as a one-line YAML scalar, or null when it is not one. */
function scalarValue(raw) {
  const value = raw.trim()
  if (value === '' || value.startsWith('|') || value.startsWith('>')) return null
  if (value.startsWith('"')) {
    try {
      const parsed = JSON.parse(value)
      return typeof parsed === 'string' ? parsed : null
    } catch {
      return null
    }
  }
  if (value.startsWith("'")) {
    if (value.length < 2 || !value.endsWith("'")) return null
    return value.slice(1, -1).replace(/''/g, "'")
  }
  return value.replace(/\s+#.*$/, '').trim()
}

/**
 * Parse one agent file. Never throws: a broken file comes back with `error`.
 * @param {string} fileName e.g. `reviewer.md` @param {string} text @returns {AgentFile}
 */
export function parseAgentFile(fileName, text) {
  const source = String(text)
  const file = String(fileName)
  const expected = file.endsWith('.md') ? file.slice(0, -3) : file
  const invalid = (error, fields = {}) => ({ name: expected, description: '', body: '', extra: [], ...fields, hash: hashOf(source), error })
  const parts = splitFrontmatter(source)
  if (parts === null) return invalid('missing frontmatter: the file must start with a "---" line and close it with another "---" line')
  /** @type {string|undefined} */
  let name
  /** @type {string|undefined} */
  let description
  /** @type {string[]} */
  const extra = []
  for (const line of parts.head) {
    const match = /^(name|description):(.*)$/.exec(line)
    if (match === null) {
      extra.push(line)
      continue
    }
    const value = scalarValue(match[2])
    if (value === null) return invalid(`${match[1]} must be a single-line value`)
    if (match[1] === 'name') name = value
    else description = value
  }
  const fields = { description: description ?? '', body: normalizeBody(parts.body), extra }
  if (name === undefined) return invalid('name is missing', fields)
  if (name !== expected) return invalid(`name "${name}" does not match the file name "${expected}.md"`, fields)
  return { name, ...fields, hash: hashOf(source), error: fieldsError({ name, description: fields.description, body: fields.body }) }
}

/**
 * The file text for an agent. `description` is written as a JSON string, which
 * is a valid YAML double-quoted scalar (it has no control characters).
 * @param {{ name: string, description: string, body: string, extra?: string[] }} agent
 */
export function serializeAgent({ name, description, body, extra = [] }) {
  return ['---', `name: ${name}`, `description: ${JSON.stringify(description)}`, ...extra, '---', '', normalizeBody(body), ''].join('\n')
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/unit/agents.test.mjs`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add src/agents.mjs tests/unit/agents.test.mjs
git commit -m "feat(agents): parse and serialize .agent/agents files"
```

### Task 2: Agent files on disk

**Files:**
- Modify: `src/agents.mjs` (append)
- Modify: `src/errors.mjs`
- Test: `tests/host/agents-fs.test.mjs`

**Interfaces:**
- Consumes: Task 1.
- Produces: `listAgents(root): Promise<AgentFile[]>` (sorted by name, `[]` without the directory), `readAgent(root, name): Promise<AgentFile|null>`, `writeAgent(root, { name, description, body, hash }): Promise<AgentFile>` (`hash === null` creates), `removeAgent(root, name, hash): Promise<void>`, and the helpers later tasks reuse: `projectDir(root, parts, { create }): Promise<string|null>`, `atomicWrite(dir, fileName, text): Promise<void>`, `readRegular(file): Promise<string|null>`.
- Errors: `invalid-agent` 400, `agent-not-found` 404, `agent-invalid` 422, `agent-conflict` 409 (details `{ agent: AgentFile }`), `agents-unavailable` 503.

- [ ] **Step 1: Register the error codes**

In `src/errors.mjs`, add these entries at the end of `STATUS_BY_CODE` (after `'roadmap-missing': 503,`):

```js
  'invalid-agent': 400,
  'agent-not-found': 404,
  'agent-invalid': 422,
  'agent-conflict': 409,
  'agents-unavailable': 503,
```

- [ ] **Step 2: Write the failing test**

Create `tests/host/agents-fs.test.mjs`:

```js
/** Agent files on a real file system (spec 2026-11-28-agent-directory §2–§3). */
import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'

import { FILE_MAX_BYTES, hashOf, listAgents, readAgent, removeAgent, writeAgent } from '../../src/agents.mjs'
import { RoadmapError } from '../../src/errors.mjs'

const roots = []
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function project() {
  const dir = await mkdtemp(path.join(tmpdir(), 'rb-agents-'))
  roots.push(dir)
  return dir
}
const REVIEWER = { name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.' }
const code = expected => error => error instanceof RoadmapError && error.code === expected

test('writeAgent creates .agent/agents/<name>.md and listAgents reads it back', async () => {
  const root = await project()
  const created = await writeAgent(root, { ...REVIEWER, hash: null })
  assert.equal(created.error, null)
  const text = await readFile(path.join(root, '.agent/agents/reviewer.md'), 'utf8')
  assert.equal(created.hash, hashOf(text))
  assert.deepEqual((await listAgents(root)).map(a => [a.name, a.description, a.body]), [['reviewer', 'Reviews diffs.', 'Find bugs.']])
  assert.deepEqual(await readdir(path.join(root, '.agent/agents')), ['reviewer.md'], 'no temporary file is left')
})

test('listAgents is empty without .agent/agents and sorts by name', async () => {
  const root = await project()
  assert.deepEqual(await listAgents(root), [])
  await writeAgent(root, { ...REVIEWER, name: 'qa', hash: null })
  await writeAgent(root, { ...REVIEWER, hash: null })
  assert.deepEqual((await listAgents(root)).map(a => a.name), ['qa', 'reviewer'])
})

test('writeAgent refuses to create an agent that exists', async () => {
  const root = await project()
  await writeAgent(root, { ...REVIEWER, hash: null })
  await assert.rejects(writeAgent(root, { ...REVIEWER, hash: null }), error => code('agent-conflict')(error) && error.details.agent.name === 'reviewer')
})

test('an update needs the hash of the file on disk', async () => {
  const root = await project()
  const created = await writeAgent(root, { ...REVIEWER, hash: null })
  const updated = await writeAgent(root, { ...REVIEWER, description: 'Reviews diffs and tests.', hash: created.hash })
  assert.equal(updated.description, 'Reviews diffs and tests.')
  const file = path.join(root, '.agent/agents/reviewer.md')
  await writeFile(file, '---\nname: reviewer\ndescription: Edited outside.\n---\nOutside body\n')
  await assert.rejects(
    writeAgent(root, { ...REVIEWER, hash: updated.hash }),
    error => code('agent-conflict')(error) && error.details.agent.description === 'Edited outside.',
  )
  assert.match(await readFile(file, 'utf8'), /Edited outside/, 'the outside edit is kept')
  await assert.rejects(writeAgent(root, { ...REVIEWER, name: 'qa', hash: 'abc' }), code('agent-not-found'))
})

test('an update keeps frontmatter fields the board does not manage', async () => {
  const root = await project()
  await mkdir(path.join(root, '.agent/agents'), { recursive: true })
  const file = path.join(root, '.agent/agents/reviewer.md')
  await writeFile(file, '---\nname: reviewer\ndescription: Old.\ntools: Read, Grep\nmodel: sonnet\n---\nOld body\n')
  const current = await readAgent(root, 'reviewer')
  await writeAgent(root, { ...REVIEWER, hash: current.hash })
  const text = await readFile(file, 'utf8')
  assert.match(text, /^tools: Read, Grep$/m)
  assert.match(text, /^model: sonnet$/m)
  assert.match(text, /Find bugs\./)
})

test('removeAgent deletes the file only with the current hash', async () => {
  const root = await project()
  const created = await writeAgent(root, { ...REVIEWER, hash: null })
  await assert.rejects(removeAgent(root, 'reviewer', 'stale'), code('agent-conflict'))
  await removeAgent(root, 'reviewer', created.hash)
  assert.deepEqual(await listAgents(root), [])
  await assert.rejects(removeAgent(root, 'reviewer', created.hash), code('agent-not-found'))
})

test('invalid input is rejected before anything is written', async () => {
  const root = await project()
  await assert.rejects(writeAgent(root, { ...REVIEWER, name: 'Bad', hash: null }), code('invalid-agent'))
  await assert.rejects(writeAgent(root, { ...REVIEWER, body: ' ', hash: null }), code('invalid-agent'))
  await assert.rejects(lstat(path.join(root, '.agent')), { code: 'ENOENT' })
})

test('a linked .agent directory is refused', async () => {
  const root = await project()
  const outside = await project()
  await symlink(outside, path.join(root, '.agent'))
  await assert.rejects(writeAgent(root, { ...REVIEWER, hash: null }), code('agent-invalid'))
  assert.deepEqual(await readdir(outside), [], 'nothing is written through the link')
})

test('a linked or oversized agent file is listed as invalid', async () => {
  const root = await project()
  const dir = path.join(root, '.agent/agents')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(root, 'target.md'), '---\nname: linked\ndescription: x\n---\nBody\n')
  await symlink(path.join(root, 'target.md'), path.join(dir, 'linked.md'))
  await writeFile(path.join(dir, 'big.md'), 'x'.repeat(FILE_MAX_BYTES + 1))
  const listed = await listAgents(root)
  assert.deepEqual(listed.map(a => a.name), ['big', 'linked'])
  assert.match(listed[0].error, /larger than/)
  assert.match(listed[1].error, /regular file/)
  assert.equal(listed[1].hash, null)
})

test('readAgent returns null for a missing agent and rejects an invalid name', async () => {
  const root = await project()
  assert.equal(await readAgent(root, 'reviewer'), null)
  await assert.rejects(readAgent(root, '../etc'), code('invalid-agent'))
})
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node --test tests/host/agents-fs.test.mjs`
Expected: FAIL with `does not provide an export named 'listAgents'`.

- [ ] **Step 4: Write minimal implementation**

In `src/agents.mjs`, extend the imports at the top:

```js
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import { fail } from './errors.mjs'
```

Then append:

```js
/* ── on disk ─────────────────────────────────────────────────────────────── */

const isMissing = error => error?.code === 'ENOENT'
/** @param {string} file */
const lstatOrNull = file => fs.lstat(file).catch(error => (isMissing(error) ? null : Promise.reject(error)))

/**
 * A directory under the project root, each segment a real directory (never a
 * link, so nothing is read or written outside the project).
 * @param {string} root main working tree @param {readonly string[]} parts
 * @param {{ create: boolean }} options create missing segments
 * @returns {Promise<string|null>} the directory, or null when missing and not created
 */
export async function projectDir(root, parts, { create }) {
  const base = await fs.realpath(root)
  let dir = base
  for (const part of parts) {
    dir = path.join(dir, part)
    let info = await lstatOrNull(dir)
    if (info === null) {
      if (!create) return null
      await fs.mkdir(dir).catch(error => (error?.code === 'EEXIST' ? undefined : Promise.reject(error)))
      info = await fs.lstat(dir)
    }
    if (!info.isDirectory()) throw fail('agent-invalid', `${path.relative(base, dir)} must be a real directory, not a file or a link.`)
  }
  return dir
}

/** Text of a regular file up to FILE_MAX_BYTES, or null when missing, not a regular file, or too large. */
export async function readRegular(file) {
  const info = await lstatOrNull(file)
  if (info === null || !info.isFile() || info.size > FILE_MAX_BYTES) return null
  return fs.readFile(file, 'utf8')
}

/** Write through a temporary file in the same directory, then rename over the target. */
export async function atomicWrite(dir, fileName, text) {
  const temp = path.join(dir, `.${fileName}.${randomBytes(6).toString('hex')}.tmp`)
  await fs.writeFile(temp, text, { flag: 'wx' })
  try {
    await fs.rename(temp, path.join(dir, fileName))
  } catch (error) {
    await fs.rm(temp, { force: true })
    throw error
  }
}

/** One directory entry as an AgentFile; null when the entry does not exist. */
async function readEntry(dir, fileName) {
  const file = path.join(dir, fileName)
  const info = await lstatOrNull(file)
  if (info === null) return null
  const name = fileName.slice(0, -3)
  const broken = error => ({ name, description: '', body: '', extra: [], hash: null, error })
  if (!info.isFile()) return broken('must be a regular file, not a link or a directory')
  if (info.size > FILE_MAX_BYTES) return { ...broken(`file is larger than ${FILE_MAX_BYTES} bytes`), hash: hashOf(await fs.readFile(file, 'utf8')) }
  return parseAgentFile(fileName, await fs.readFile(file, 'utf8'))
}

/** @param {string} root @returns {Promise<AgentFile[]>} every `*.md` in `.agent/agents`, sorted by name */
export async function listAgents(root) {
  const dir = await projectDir(root, AGENTS_DIR, { create: false })
  if (dir === null) return []
  const out = []
  for (const entry of await fs.readdir(dir)) {
    if (!entry.endsWith('.md') || entry.startsWith('.')) continue
    const agent = await readEntry(dir, entry)
    if (agent !== null) out.push(agent)
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** @param {string} root @param {string} name @returns {Promise<AgentFile|null>} */
export async function readAgent(root, name) {
  const named = nameError(name)
  if (named !== null) throw fail('invalid-agent', named)
  const dir = await projectDir(root, AGENTS_DIR, { create: false })
  return dir === null ? null : readEntry(dir, `${name}.md`)
}

/**
 * Create (`hash === null`) or update an agent. An update needs the hash of
 * the file as the editor saw it; any other content on disk is a conflict.
 * @param {string} root
 * @param {{ name: string, description: string, body: string, hash: string|null|undefined }} input
 * @returns {Promise<AgentFile>}
 */
export async function writeAgent(root, { name, description, body, hash }) {
  const invalid = fieldsError({ name, description, body })
  if (invalid !== null) throw fail('invalid-agent', invalid)
  const dir = await projectDir(root, AGENTS_DIR, { create: true })
  const fileName = `${name}.md`
  const current = await readEntry(dir, fileName)
  if (hash === null || hash === undefined) {
    if (current !== null) throw fail('agent-conflict', `Agent ${name} already exists; open it to edit.`, { agent: current })
  } else {
    if (current === null) throw fail('agent-not-found', `No agent ${name}; it was removed.`)
    if (current.hash !== hash) {
      throw fail('agent-conflict', `Agent ${name} changed on disk after it was opened; review the current file and save again.`, { agent: current })
    }
  }
  const text = serializeAgent({ name, description, body, extra: current?.extra ?? [] })
  await atomicWrite(dir, fileName, text)
  return parseAgentFile(fileName, text)
}

/** Delete an agent file; `hash` must match the file on disk. */
export async function removeAgent(root, name, hash) {
  const named = nameError(name)
  if (named !== null) throw fail('invalid-agent', named)
  if (typeof hash !== 'string' || hash === '') throw fail('invalid-agent', '"hash" of the file you saw is required to remove it.')
  const dir = await projectDir(root, AGENTS_DIR, { create: false })
  const current = dir === null ? null : await readEntry(dir, `${name}.md`)
  if (current === null) throw fail('agent-not-found', `No agent ${name}.`)
  if (current.hash !== hash) throw fail('agent-conflict', `Agent ${name} changed on disk; review it before removing.`, { agent: current })
  await fs.unlink(path.join(dir, `${name}.md`))
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test tests/unit/agents.test.mjs tests/host/agents-fs.test.mjs`
Expected: PASS, 17 tests.

- [ ] **Step 6: Commit**

```bash
git add src/agents.mjs src/errors.mjs tests/host/agents-fs.test.mjs
git commit -m "feat(agents): read and write agent files safely in the main working tree"
```

### Task 3: Agent service and HTTP routes

**Files:**
- Create: `src/agent-service.mjs`
- Modify: `src/git.mjs` (add `mainWorktreeRoot`, use it in `worktreeTarget`)
- Modify: `src/service.mjs` (add `projectRoot`)
- Modify: `src/api.mjs` (agents routes)
- Modify: `index.mjs` (wiring)
- Test: `tests/unit/agent-service.test.mjs`, `tests/host/api.test.mjs`, `tests/host/boot.test.mjs`

**Interfaces:**
- Consumes: Task 2.
- Produces: `createAgentService({ rootOf })` with `list(projectId): Promise<AgentView[]>`, `create(projectId, { name, description, body }): Promise<AgentView>`, `update(projectId, name, { description, body, hash }): Promise<AgentView>`, `remove(projectId, name, { hash }): Promise<{ removed: string }>`. `AgentView = { name, description, body, hash, error, model: null, status: 'not-assigned'|'invalid' }` (Task 6 widens `model` and `status`).
- `git.mainWorktreeRoot(commonDir): string|null`; `RoadmapService.projectRoot(projectId): string|null`.
- HTTP: `GET|POST /projects/:projectId/agents`, `PUT /projects/:projectId/agents/:name`, `POST /projects/:projectId/agents/:name/remove`.

- [ ] **Step 1: Write the failing service test**

Create `tests/unit/agent-service.test.mjs`:

```js
/** Agent directory service (spec 2026-11-28-agent-directory §3). */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'

import { createAgentService } from '../../src/agent-service.mjs'
import { RoadmapError, fail } from '../../src/errors.mjs'

const roots = []
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function setup(options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-agent-service-'))
  roots.push(root)
  const rootOf = (projectId) => {
    if (projectId !== 'p1') throw fail('unknown-project', `unknown project: ${projectId}`)
    return root
  }
  return { root, agents: createAgentService({ rootOf, ...options }) }
}
const code = expected => error => error instanceof RoadmapError && error.code === expected
const REVIEWER = { name: 'reviewer', description: '  Reviews diffs.  ', body: '\nFind bugs.\n' }

test('create, list, update and remove an agent', async () => {
  const { agents } = await setup()
  const created = await agents.create('p1', REVIEWER)
  assert.deepEqual({ ...created, hash: typeof created.hash }, {
    name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.', hash: 'string', error: null, model: null, status: 'not-assigned',
  })
  assert.deepEqual((await agents.list('p1')).map(a => a.name), ['reviewer'])
  const updated = await agents.update('p1', 'reviewer', { description: 'Reviews diffs and tests.', body: 'Find bugs.', hash: created.hash })
  assert.equal(updated.description, 'Reviews diffs and tests.')
  assert.deepEqual(await agents.remove('p1', 'reviewer', { hash: updated.hash }), { removed: 'reviewer' })
  assert.deepEqual(await agents.list('p1'), [])
})

test('update and remove need the hash; unknown projects and bare repositories are refused', async () => {
  const { agents } = await setup()
  await agents.create('p1', REVIEWER)
  await assert.rejects(agents.update('p1', 'reviewer', { description: 'x', body: 'y' }), code('invalid-agent'))
  await assert.rejects(agents.remove('p1', 'reviewer', {}), code('invalid-agent'))
  await assert.rejects(agents.list('nope'), code('unknown-project'))
  const bare = createAgentService({ rootOf: () => null })
  await assert.rejects(bare.list('p1'), code('not-a-project'))
})

test('two creates of the same name: one wins, the other is a conflict', async () => {
  const { agents } = await setup()
  const results = await Promise.allSettled([agents.create('p1', REVIEWER), agents.create('p1', REVIEWER)])
  assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'agent-conflict')
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/agent-service.test.mjs`
Expected: FAIL with `Cannot find module '…/src/agent-service.mjs'`.

- [ ] **Step 3: Write the service**

Create `src/agent-service.mjs`:

```js
/**
 * The board's agent directory (docs/superpowers/specs/2026-11-28-agent-directory-design.md §3–§4).
 * Agent files live in `.agent/agents` of the project's main working tree
 * (`rootOf`). Mutations of one project run on one promise chain.
 *
 * @typedef {import('./agents.mjs').AgentFile} AgentFile
 */
import * as files from './agents.mjs'
import { fail } from './errors.mjs'

const text = value => (typeof value === 'string' ? value : '')

/**
 * @param {object} options
 * @param {(projectId: string) => string|null|Promise<string|null>} options.rootOf main working tree; throws unknown-project
 */
export function createAgentService({ rootOf }) {
  if (typeof rootOf !== 'function') throw new TypeError('dsh-roadmap-board: createAgentService needs rootOf(projectId)')

  /** @type {Map<string, Promise<unknown>>} one mutation chain per project */
  const chains = new Map()

  /** @template T @param {string} projectId @param {() => Promise<T>} fn @returns {Promise<T>} */
  function serialize(projectId, fn) {
    const previous = chains.get(projectId) ?? Promise.resolve()
    const run = previous.then(fn, fn)
    const tail = run.then(() => {}, () => {})
    chains.set(projectId, tail)
    void tail.then(() => {
      if (chains.get(projectId) === tail) chains.delete(projectId)
    })
    return run
  }

  /** @param {string} projectId @returns {Promise<string>} */
  async function root(projectId) {
    const dir = await rootOf(String(projectId))
    if (typeof dir !== 'string' || dir === '') {
      throw fail('not-a-project', 'This repository has no main working tree; project agents live in .agent/agents of the main working tree.')
    }
    return dir
  }

  /** @param {AgentFile} agent */
  const present = agent => ({
    name: agent.name,
    description: agent.description,
    body: agent.body,
    hash: agent.hash,
    error: agent.error,
    model: null,
    status: agent.error === null ? 'not-assigned' : 'invalid',
  })

  return {
    /** @param {string} projectId */
    async list(projectId) {
      return (await files.listAgents(await root(projectId))).map(present)
    },

    /** @param {string} projectId @param {{ name?: unknown, description?: unknown, body?: unknown }} input */
    create(projectId, input = {}) {
      return serialize(String(projectId), async () => present(await files.writeAgent(await root(projectId), {
        name: text(input.name).trim(),
        description: text(input.description).trim(),
        body: files.normalizeBody(text(input.body)),
        hash: null,
      })))
    },

    /** @param {string} projectId @param {string} name @param {{ description?: unknown, body?: unknown, hash?: unknown }} input */
    update(projectId, name, input = {}) {
      return serialize(String(projectId), async () => {
        if (typeof input.hash !== 'string' || input.hash === '') throw fail('invalid-agent', '"hash" of the file you edited is required.')
        return present(await files.writeAgent(await root(projectId), {
          name: String(name),
          description: text(input.description).trim(),
          body: files.normalizeBody(text(input.body)),
          hash: input.hash,
        }))
      })
    },

    /** @param {string} projectId @param {string} name @param {{ hash?: unknown }} input */
    remove(projectId, name, input = {}) {
      return serialize(String(projectId), async () => {
        await files.removeAgent(await root(projectId), String(name), input.hash)
        return { removed: String(name) }
      })
    },
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/unit/agent-service.test.mjs`
Expected: PASS, 3 tests.

- [ ] **Step 5: Add `mainWorktreeRoot` and `projectRoot`**

If `mainWorktreeRoot` already exists in `src/git.mjs` (M8.1), keep it and only add `projectRoot` to the service.

In `src/git.mjs`, add above `worktreeTarget`:

```js
/**
 * The main working tree of a repository: the parent of its `.git` directory.
 * @param {string} commonDir realpath of the shared git directory
 * @returns {string|null} null for a bare repository
 */
export function mainWorktreeRoot(commonDir) {
  return path.basename(commonDir) === '.git' ? path.dirname(commonDir) : null
}
```

and in `worktreeTarget` replace

```js
  const root = path.basename(commonDir) === '.git' ? path.dirname(commonDir) : commonDir
```

with

```js
  const root = mainWorktreeRoot(commonDir) ?? commonDir
```

In `src/service.mjs`, add to the returned `api` object, right after `readView(projectId) { … },`:

```js
    /**
     * The project's main working tree, where `.agent/` lives (M7.1), or null
     * for a bare repository. Throws unknown-project.
     * @param {string} projectId @returns {string|null}
     */
    projectRoot(projectId) {
      return gitModule.mainWorktreeRoot(requireRecord(projectId).commonDir)
    },
```

- [ ] **Step 6: Write the failing API tests**

In `tests/host/api.test.mjs`:

1. Add imports:

```js
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentService } from '../../src/agent-service.mjs'
```

2. Change `startServer` to accept and pass `agents`:

```js
async function startServer({ rejection, cwdOfSession = () => '/work/proj-a', starter, startAvailable, feedback, agents } = {}) {
  const service = fakeService()
  const handler = createApiHandler({ service, rejection, cwdOfSession, starter, startAvailable, feedback, agents })
```

3. Append these tests at the end of the file:

```js
function agentsFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'rb-api-agents-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return createAgentService({ rootOf: projectId => (projectId === 'proj-a' ? root : (() => { throw fail('unknown-project', `unknown project: ${projectId}`) })()) })
}
const AGENTS_PATH = '/projects/proj-a/agents'

test('agents: create, list, update and remove through HTTP', async (t) => {
  const { origin } = await server({ agents: agentsFixture(t) })
  const created = await request(origin, 'POST', AGENTS_PATH, { name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.' })
  assert.equal(created.status, 201)
  assert.equal(created.body.agent.status, 'not-assigned')
  const listed = await request(origin, 'GET', AGENTS_PATH)
  assert.deepEqual(listed.body.agents.map(a => a.name), ['reviewer'])
  const updated = await request(origin, 'PUT', `${AGENTS_PATH}/reviewer`, { description: 'Reviews.', body: 'Find bugs.', hash: created.body.agent.hash })
  assert.equal(updated.status, 200)
  assert.equal(updated.body.agent.description, 'Reviews.')
  const stale = await request(origin, 'PUT', `${AGENTS_PATH}/reviewer`, { description: 'Again.', body: 'x', hash: created.body.agent.hash })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.code, 'agent-conflict')
  assert.equal(stale.body.agent.description, 'Reviews.', 'a conflict carries the file as it is now')
  const removed = await request(origin, 'POST', `${AGENTS_PATH}/reviewer/remove`, { hash: updated.body.agent.hash })
  assert.deepEqual([removed.status, removed.body], [200, { removed: 'reviewer' }])
})

test('agents: errors and methods', async (t) => {
  const { origin } = await server({ agents: agentsFixture(t) })
  assert.equal((await request(origin, 'POST', AGENTS_PATH, { name: 'Bad Name', description: 'x', body: 'y' })).body.code, 'invalid-agent')
  assert.equal((await request(origin, 'GET', '/projects/nope/agents')).body.code, 'unknown-project')
  const wrong = await request(origin, 'DELETE', AGENTS_PATH)
  assert.equal(wrong.status, 405)
  assert.equal(wrong.headers.get('allow'), 'GET, POST')
  const none = await server({})
  const unavailable = await request(none.origin, 'GET', AGENTS_PATH)
  assert.deepEqual([unavailable.status, unavailable.body.code], [503, 'agents-unavailable'])
})
```

Also add `['GET', '/projects/proj-a/agents'],` to the `attempts` list of the test `every route answers 401 or 403 from rejection before it is read`.

- [ ] **Step 7: Run to verify the API tests fail**

Run: `node --test tests/host/api.test.mjs`
Expected: FAIL; the new tests get 404 `not-found`.

- [ ] **Step 8: Add the routes**

In `src/api.mjs`:

1. Add `agents` to the JSDoc options and the destructuring:

```js
 *   agents?: ReturnType<typeof import('./agent-service.mjs').createAgentService> | null,
```

```js
export function createApiHandler({ service, rejection, cwdOfSession, starter, startAvailable, feedback, agents } = {}) {
```

2. In `dispatch`, insert before `if (rest === '/capabilities') {`:

```js
    const agentsRoute = /^\/projects\/([^/]+)\/agents(?:\/([^/]+)(?:\/(remove))?)?$/.exec(rest)
    if (agentsRoute !== null) {
      const [, rawProject, rawName, action] = agentsRoute
      const allow = rawName === undefined ? 'GET, POST' : action === undefined ? 'PUT' : 'POST'
      if (!allow.split(', ').includes(method)) return methodNotAllowed(allow)
      if (agents === undefined || agents === null) throw fail('agents-unavailable', 'Project agents are not available on this Host.')
      const projectId = pathParam(rawProject)
      if (rawName === undefined) {
        if (method === 'GET') return sendJson(res, 200, { agents: await agents.list(projectId) })
        return sendJson(res, 201, { agent: await agents.create(projectId, await readBody(req)) })
      }
      const name = pathParam(rawName)
      if (action === undefined) return sendJson(res, 200, { agent: await agents.update(projectId, name, await readBody(req)) })
      return sendJson(res, 200, await agents.remove(projectId, name, await readBody(req)))
    }
```

- [ ] **Step 9: Wire the service in `index.mjs`**

1. Add `import('./src/agent-service.mjs')` to the `Promise.all` in `installHost` and destructure `{ createAgentService }`:

```js
    const [{ createRoadmapService }, { createTools }, lifecycle, { createStarter }, gitModule, { createFeedbackService }, { createAgentService }] = await Promise.all([
      import('./src/service.mjs'), import('./src/tools.mjs'), import('./src/lifecycle.mjs'),
      import('./src/start.mjs'), import('./src/git.mjs'), import('./src/feedback.mjs'), import('./src/agent-service.mjs'),
    ])
```

2. Add `agents: null` to the `host` object literal, and after `host.feedback = feedback`:

```js
    // Project agents in `.agent/agents` of the main working tree (M7.1).
    const agents = createAgentService({ rootOf: projectId => service.projectRoot(projectId) })
    host.agents = agents
```

3. Pass `agents` to `createApiHandler({ … feedback, agents })`.

- [ ] **Step 10: Add a boot test for the main working tree**

Append to `tests/host/boot.test.mjs`:

```js
test('host boot: agents created from a worktree land in .agent/agents of the main working tree', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const f = fakeCtx({ s1: r.wt })
  await apply(f.ctx, {})
  const srv = http.createServer(f.routes[0].handler).listen(0)
  await new Promise(res => srv.on('listening', res))
  t.after(() => srv.close())
  const base = `http://127.0.0.1:${srv.address().port}/api/roadmap-board`
  const view = await (await fetch(`${base}/view?sessionId=s1`)).json()
  const res = await fetch(`${base}/projects/${encodeURIComponent(view.project.projectId)}/agents`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.' }),
  })
  assert.equal(res.status, 201)
  assert.ok(fs.existsSync(path.join(r.main, '.agent/agents/reviewer.md')))
  assert.equal(fs.existsSync(path.join(r.wt, '.agent')), false)
  await f.dispose()
})
```

- [ ] **Step 11: Run the full suite**

Run: `npm run check && npm test`
Expected: PASS, no failures.

- [ ] **Step 12: Commit**

```bash
git add src/agent-service.mjs src/git.mjs src/service.mjs src/api.mjs index.mjs tests/unit/agent-service.test.mjs tests/host/api.test.mjs tests/host/boot.test.mjs
git commit -m "feat(agents): agent directory service and HTTP routes"
```

### Task 4: Project agents section on the board

**Files:**
- Modify: `client.js`, `locale/en.json`, `locale/vi.json`
- Modify: `README.md`, `SPEC.md`, `CONTRACTS.md`
- Test: `tests/unit/client.test.mjs`

**Interfaces:**
- Consumes: Task 3 routes.
- Produces (client, used by Tasks 7 and 12): `loadAgents(projectId)`, `saveAgent(projectId, draft)`, `removeAgentRequest(projectId, name, hash)`, components `AgentsPanel({ projectId, t, initial? })`, `AgentDirRow`, `AgentForm`, `AgentError`; `BoardError.payload` (the Host's JSON body on failure). Test hooks: `agentsPanel`, `agentForm`, `agentRequests`.

- [ ] **Step 1: Write the failing client tests**

Append to `tests/unit/client.test.mjs`:

```js
/* ── project agents (spec 2026-11-28-agent-directory §3) ─────────────────── */

const AGENT_ROWS = [
  { name: 'reviewer', description: 'Reviews diffs.', body: 'x', hash: 'h1', error: null, model: null, status: 'not-assigned' },
  { name: 'bad-file', description: '', body: '', hash: 'h2', error: 'name is missing', model: null, status: 'invalid' },
]

test('the agents section is collapsed by default and lists agents with their status when open', () => {
  const t = translate(locales.en)
  const hooks = face.testHooks()
  const collapsed = textOf(hooks.agentsPanel({ projectId: 'p1', t }))
  assert.match(collapsed, /Project agents/)
  assert.doesNotMatch(collapsed, /New agent/)
  const open = textOf(hooks.agentsPanel({ projectId: 'p1', t, initial: { open: true, agents: AGENT_ROWS } }))
  assert.match(open, /New agent/)
  assert.match(open, /reviewer/)
  assert.match(open, /Reviews diffs\./)
  assert.match(open, /no model — cannot be delegated to/)
  assert.match(open, /Invalid file: name is missing/)
})

test('the agents section renders in Vietnamese', () => {
  const t = translate(locales.vi)
  const open = textOf(face.testHooks().agentsPanel({ projectId: 'p1', t, initial: { open: true, agents: AGENT_ROWS } }))
  assert.match(open, /Tác tử của dự án/)
  assert.match(open, /chưa gán model/)
})

test('the agent form locks the name of an existing agent', () => {
  const t = translate(locales.en)
  const form = face.testHooks().agentForm({ draft: { name: 'reviewer', description: 'Reviews.', body: 'x', hash: 'h1' }, busy: false, t, onCancel() {}, onSave() {} })
  const name = walk(form).find(node => node.type === 'input' && node.props.name === 'name')
  assert.equal(name.props.disabled, true)
  assert.match(textOf(form), /Edit reviewer/)
  const blank = face.testHooks().agentForm({ draft: { name: '', description: '', body: '', hash: null }, busy: false, t, onCancel() {}, onSave() {} })
  assert.equal(walk(blank).find(node => node.type === 'input' && node.props.name === 'name').props.disabled, false)
})

test('agent requests use the documented routes and bodies', async () => {
  requests.length = 0
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, method: init.method ?? 'GET', body: init.body })
    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ agents: [], agent: { name: 'qa' }, removed: 'qa' }) }
  }
  try {
    const r = face.testHooks().agentRequests
    await r.list('p 1')
    await r.save('p 1', { name: 'qa', description: 'd', body: 'b', hash: null })
    await r.save('p 1', { name: 'qa', description: 'd', body: 'b', hash: 'h' })
    await r.remove('p 1', 'qa', 'h')
    assert.deepEqual(requests.map(entry => [entry.method, entry.url, entry.body === undefined ? null : JSON.parse(entry.body)]), [
      ['GET', '/api/roadmap-board/projects/p%201/agents', null],
      ['POST', '/api/roadmap-board/projects/p%201/agents', { name: 'qa', description: 'd', body: 'b' }],
      ['PUT', '/api/roadmap-board/projects/p%201/agents/qa', { description: 'd', body: 'b', hash: 'h' }],
      ['POST', '/api/roadmap-board/projects/p%201/agents/qa/remove', { hash: 'h' }],
    ])
  } finally {
    globalThis.fetch = defaultFetch
  }
})

test('a failed request keeps the Host payload, so a conflict can show the current file', async () => {
  globalThis.fetch = async () => ({
    ok: false, status: 409, statusText: 'Conflict',
    json: async () => ({ code: 'agent-conflict', message: 'changed', agent: { name: 'qa', description: 'Now.', body: 'b', hash: 'h2' } }),
  })
  try {
    await assert.rejects(face.testHooks().agentRequests.save('p1', { name: 'qa', description: 'd', body: 'b', hash: 'h' }),
      error => error.code === 'agent-conflict' && error.payload.agent.hash === 'h2')
  } finally {
    globalThis.fetch = defaultFetch
  }
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/unit/client.test.mjs`
Expected: FAIL with `hooks.agentsPanel is not a function`.

- [ ] **Step 3: Keep the Host payload on request failures**

In `client.js`, change `BoardError`:

```js
    class BoardError extends Error {
      /** @param {string} code @param {string} message @param {number} [status] @param {any} [payload] the Host's JSON body */
      constructor(code, message, status, payload) {
        super(message)
        this.name = 'BoardError'
        this.code = code
        this.status = status
        this.payload = payload
      }
    }
```

and in `request`, pass the payload:

```js
        throw new BoardError(
          typeof payload?.code === 'string' ? payload.code : 'request',
          typeof payload?.message === 'string' && payload.message !== '' ? payload.message : response.statusText,
          response.status,
          payload,
        )
```

- [ ] **Step 4: Add the requests and components**

In `client.js`, insert this block right before `/* ── registration ──` (after `RoadmapBoard`):

```js
    /* ── project agents (spec 2026-11-28-agent-directory §3) ─────────────── */

    const agentsPath = (projectId, suffix = '') => `/projects/${encodeURIComponent(projectId)}/agents${suffix}`

    /** GET /projects/:id/agents. */
    async function loadAgents(projectId) {
      const payload = await request(agentsPath(projectId))
      return Array.isArray(payload?.agents) ? payload.agents : []
    }

    /** POST a new agent (`hash === null`) or PUT an edit; answers the saved agent. */
    async function saveAgent(projectId, draft) {
      const payload = draft.hash === null
        ? await request(agentsPath(projectId), { method: 'POST', body: { name: draft.name, description: draft.description, body: draft.body } })
        : await request(agentsPath(projectId, `/${encodeURIComponent(draft.name)}`), { method: 'PUT', body: { description: draft.description, body: draft.body, hash: draft.hash } })
      return payload?.agent ?? null
    }

    /** POST /projects/:id/agents/:name/remove with the hash the human saw. */
    function removeAgentRequest(projectId, name, hash) {
      return request(agentsPath(projectId, `/${encodeURIComponent(name)}/remove`), { method: 'POST', body: { hash } })
    }

    const AGENT_STATUSES = ['ready', 'not-assigned', 'model-unavailable', 'invalid']

    /** A failure from the agents API: the copy for its code, then the Host's reason. */
    function AgentError({ error, t }) {
      if (error === null || error === undefined) return null
      const code = errorCode(error)
      const key = `error.${code}`
      const copy = hasCopy(t, key) ? t(key) : t('error.unknown', { code })
      const message = String(error.message ?? '')
      return h('p', { className: 'rb-notice rb-notice-error', role: 'alert' }, message === '' ? copy : `${copy} ${message}`)
    }

    /** New or edit form; the name is fixed once the agent exists. */
    function AgentForm({ draft, busy, t, onCancel, onSave }) {
      const [name, setName] = useState(() => draft.name)
      const [description, setDescription] = useState(() => draft.description)
      const [body, setBody] = useState(() => draft.body)
      const isNew = draft.hash === null
      const title = isNew ? t('agents.form.newTitle') : t('agents.form.editTitle', { name: draft.name })
      const submit = (event) => {
        event?.preventDefault?.()
        onSave({ name: name.trim(), description, body, hash: draft.hash })
      }
      return h('form', { className: 'rb-card rb-agent-form', onSubmit: submit, 'aria-label': title },
        h('h4', { className: 'rb-section-title' }, title),
        h('label', { className: 'rb-label' }, t('agents.form.name'),
          h('input', {
            className: 'rb-input rb-mono', name: 'name', value: name, disabled: busy === true || !isNew,
            autoComplete: 'off', spellCheck: false, maxLength: 64,
            onChange: (event) => setName(String(event.target.value ?? '')),
          })),
        h('label', { className: 'rb-label' }, t('agents.form.description'),
          h('input', {
            className: 'rb-input', name: 'description', value: description, disabled: busy === true, maxLength: 1024,
            onChange: (event) => setDescription(String(event.target.value ?? '')),
          })),
        h('label', { className: 'rb-label' }, t('agents.form.body'),
          h('textarea', {
            className: 'rb-input', name: 'body', rows: 8, value: body, disabled: busy === true,
            onChange: (event) => setBody(String(event.target.value ?? '')),
          })),
        h('div', { className: 'rb-row' },
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy === true, onClick: onCancel }, t('agents.form.cancel')),
          h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: busy === true }, t('agents.form.save'))))
    }

    /** One agent: name, status, purpose (or why the file is invalid), actions; `modelControl` comes with Task 7. */
    function AgentDirRow({ agent, t, busy, confirming, onEdit, onAskRemove, onCancelRemove, onRemove, modelControl = null }) {
      const status = AGENT_STATUSES.includes(agent.status) ? agent.status : 'invalid'
      const locked = busy === true || agent.hash === null
      return h('li', { className: 'rb-agent-dir-row' },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-mono' }, String(agent.name)),
          h('span', { className: `rb-agent-status rb-agent-status-${status}` }, t(`agents.status.${status}`)),
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: onEdit }, t('agents.edit')),
          confirming
            ? [
                h('button', { key: 'yes', type: 'button', className: 'rb-btn rb-btn-danger', disabled: busy === true, onClick: onRemove }, t('agents.removeConfirm')),
                h('button', { key: 'no', type: 'button', className: 'rb-btn', disabled: busy === true, onClick: onCancelRemove }, t('agents.removeCancel')),
              ]
            : h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: onAskRemove }, t('agents.remove'))),
        agent.error === null || agent.error === undefined
          ? h('p', { className: 'rb-caption' }, String(agent.description))
          : h('p', { className: 'rb-notice rb-notice-error' }, t('agents.invalid', { reason: String(agent.error) })),
        typeof agent.reason === 'string' && agent.reason !== '' ? h('p', { className: 'rb-caption' }, t('agents.reason', { reason: agent.reason })) : null,
        modelControl)
    }

    const NEW_DRAFT = Object.freeze({ name: '', description: '', body: '', hash: null })

    /**
     * The project-level agents section. Collapsed by default; opening it loads
     * the agents. `initial` seeds state (tests and snapshots).
     * @param {{ projectId: string|null, t: Function, initial?: { open?: boolean, agents?: any[], draft?: any } }} props
     */
    function AgentsPanel({ projectId, t, initial }) {
      const [open, setOpen] = useState(() => initial?.open === true)
      const [agents, setAgents] = useState(() => initial?.agents ?? null)
      const [draft, setDraft] = useState(() => initial?.draft ?? null)
      const [confirming, setConfirming] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)

      const refresh = useCallback(() => {
        if (typeof projectId !== 'string' || projectId === '') return Promise.resolve()
        return loadAgents(projectId).then(setAgents, setError)
      }, [projectId])
      useEffect(() => {
        if (open) void refresh()
      }, [open, refresh])

      /** One request at a time; a stale save reloads the form with the file as it is now (spec §3). */
      const run = (work) => {
        setBusy(true)
        setError(null)
        return Promise.resolve().then(work).then(
          (value) => {
            setBusy(false)
            return value
          },
          (failure) => {
            setBusy(false)
            setError(failure)
            const current = failure?.payload?.agent
            if (failure?.code === 'agent-conflict' && current !== null && typeof current === 'object' && draft !== null && draft.hash !== null) {
              setDraft({ name: current.name, description: current.description, body: current.body, hash: current.hash })
            }
            throw failure
          },
        )
      }
      const save = (next) => run(() => saveAgent(projectId, next)).then(() => {
        setDraft(null)
        return refresh()
      }).catch(() => {})
      const remove = (agent) => run(() => removeAgentRequest(projectId, agent.name, agent.hash)).then(() => {
        setConfirming(null)
        return refresh()
      }).catch(() => {})

      const list = Array.isArray(agents) ? agents : []
      const rows = list.map(agent => h(AgentDirRow, {
        key: agent.name, agent, t, busy, confirming: confirming === agent.name,
        onEdit: () => setDraft({ name: agent.name, description: agent.description, body: agent.body, hash: agent.hash }),
        onAskRemove: () => setConfirming(agent.name),
        onCancelRemove: () => setConfirming(null),
        onRemove: () => remove(agent),
      }))
      return h('section', { className: 'rb-card rb-agents', 'aria-label': t('agents.title') },
        h('div', { className: 'rb-row' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': open, onClick: () => setOpen(value => !value) },
            h('h3', { className: 'rb-section-title' }, t('agents.title'))),
          agents === null ? null : h('span', { className: 'rb-caption' }, t('agents.count', { count: list.length })),
          h('span', { className: 'rb-grow' }),
          open ? h('button', { type: 'button', className: 'rb-btn', disabled: busy || draft !== null, onClick: () => setDraft({ ...NEW_DRAFT }) }, t('agents.new')) : null),
        open ? h('p', { className: 'rb-caption' }, t('agents.hint')) : null,
        open ? h(AgentError, { error, t }) : null,
        open && draft !== null
          ? h(AgentForm, { key: draft.hash ?? 'new', draft, busy, t, onCancel: () => { setDraft(null); setError(null) }, onSave: save })
          : null,
        !open ? null
          : agents === null ? h('p', { className: 'rb-notice', role: 'status' }, t('agents.loading'))
            : list.length === 0 ? h('p', { className: 'rb-notice' }, t('agents.empty'))
              : h('ul', { className: 'rb-agent-dir', 'aria-label': t('agents.title') }, rows))
    }
```

- [ ] **Step 5: Render the section and expose the test hooks**

In `RoadmapBoard`, in the `body` array, insert after `h(ErrorsBlock, { key: 'errors', errors: view.errors, t }),`:

```js
          projectId === null ? null : h(AgentsPanel, { key: 'agents', projectId, t }),
```

In `testHooks()`, add to the returned object:

```js
        /** The project agents section; `initial` seeds open/agents/draft. */
        agentsPanel: (props) => AgentsPanel(props),
        agentForm: (props) => AgentForm(props),
        agentRequests: {
          list: (projectId) => loadAgents(projectId),
          save: (projectId, draft) => saveAgent(projectId, draft),
          remove: (projectId, name, hash) => removeAgentRequest(projectId, name, hash),
        },
```

- [ ] **Step 6: Add the styles**

In the `CSS` template, after the `.rb-notice-error{…}` line, add:

```css
.rb-agents{display:flex;flex-direction:column;gap:6px}
.rb-agent-dir{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.rb-agent-dir-row{display:flex;flex-direction:column;gap:2px;padding:6px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.rb-agent-form{display:flex;flex-direction:column;gap:6px}
.rb-agent-status{font-size:11px;color:var(--dsw-alias-label-secondary)}
.rb-agent-status-ready{color:var(--dsw-alias-state-success-primary)}
.rb-agent-status-not-assigned,.rb-agent-status-model-unavailable{color:var(--dsw-alias-state-warn-primary)}
.rb-agent-status-invalid{color:var(--dsw-alias-state-error-primary)}
.rb-btn-danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.rb-btn-danger:hover{background:var(--dsw-alias-interactive-bg-hover-danger)}
```

- [ ] **Step 7: Add the copy in all four places**

Add these keys to `enDict()` and `locale/en.json`:

```json
  "agents.title": "Project agents",
  "agents.count": "{count} agents",
  "agents.hint": "Agents live in .agent/agents of the main working tree. In each task, the main agent delegates work to them.",
  "agents.loading": "Loading agents…",
  "agents.empty": "No agents yet. Add one with New agent.",
  "agents.new": "New agent",
  "agents.edit": "Edit",
  "agents.remove": "Remove",
  "agents.removeConfirm": "Remove the file",
  "agents.removeCancel": "Keep",
  "agents.invalid": "Invalid file: {reason}",
  "agents.reason": "Reason: {reason}",
  "agents.status.ready": "ready",
  "agents.status.not-assigned": "no model — cannot be delegated to",
  "agents.status.model-unavailable": "model unavailable",
  "agents.status.invalid": "invalid",
  "agents.form.newTitle": "New agent",
  "agents.form.editTitle": "Edit {name}",
  "agents.form.name": "Name (a-z, 0-9, -)",
  "agents.form.description": "Purpose — when the main agent should use it",
  "agents.form.body": "Instructions",
  "agents.form.save": "Save",
  "agents.form.cancel": "Cancel",
  "error.invalid-agent": "The agent is not valid.",
  "error.agent-invalid": "The agent file is invalid.",
  "error.agent-not-found": "The agent no longer exists.",
  "error.agent-conflict": "The file changed on disk or already exists; the form now shows the current file.",
  "error.agents-unavailable": "Project agents are not available on this Host."
```

Add the same keys to `viDict()` and `locale/vi.json`:

```json
  "agents.title": "Tác tử của dự án",
  "agents.count": "{count} tác tử",
  "agents.hint": "Tác tử nằm trong .agent/agents của working tree chính. Trong mỗi task, agent chính giao việc cho chúng.",
  "agents.loading": "Đang tải tác tử…",
  "agents.empty": "Chưa có tác tử nào. Thêm bằng nút Tác tử mới.",
  "agents.new": "Tác tử mới",
  "agents.edit": "Sửa",
  "agents.remove": "Xoá",
  "agents.removeConfirm": "Xoá file",
  "agents.removeCancel": "Giữ lại",
  "agents.invalid": "File không hợp lệ: {reason}",
  "agents.reason": "Lý do: {reason}",
  "agents.status.ready": "sẵn sàng",
  "agents.status.not-assigned": "chưa gán model — chưa nhận việc được",
  "agents.status.model-unavailable": "model không khả dụng",
  "agents.status.invalid": "không hợp lệ",
  "agents.form.newTitle": "Tác tử mới",
  "agents.form.editTitle": "Sửa {name}",
  "agents.form.name": "Tên (a-z, 0-9, -)",
  "agents.form.description": "Mục đích — khi nào agent chính nên dùng",
  "agents.form.body": "Hướng dẫn",
  "agents.form.save": "Lưu",
  "agents.form.cancel": "Huỷ",
  "error.invalid-agent": "Tác tử không hợp lệ.",
  "error.agent-invalid": "File tác tử không hợp lệ.",
  "error.agent-not-found": "Tác tử không còn tồn tại.",
  "error.agent-conflict": "File đã đổi trên đĩa hoặc đã tồn tại; form đang hiển thị file hiện tại.",
  "error.agents-unavailable": "Host này chưa hỗ trợ tác tử của dự án."
```

In the JS dictionaries the keys are object properties with single-quoted strings, in the same style as the existing entries.

- [ ] **Step 8: Run the client tests**

Run: `node --test tests/unit/client.test.mjs`
Expected: PASS. If an existing test pins the number of rendered elements or the full board text, update its expectation to include the collapsed **Project agents** section; do not remove the section.

- [ ] **Step 9: Document**

- `README.md`: add a section `## Project agents` after `## Start a task`: agents live in `.agent/agents/<name>.md` (frontmatter `name`, `description`; body = instructions) in the main working tree; the board's **Project agents** section creates, edits and removes them; the board never commits.
- `SPEC.md` §10: add `### 10.3 Project agents` with the three routes of Task 3, their bodies and answers, and the codes `invalid-agent` 400, `agent-not-found` 404, `agent-invalid` 422, `agent-conflict` 409 (body carries `agent`), `agents-unavailable` 503.
- `CONTRACTS.md`: add `## src/agents.mjs + src/agent-service.mjs (lead)` listing the exports of Tasks 1–3.

- [ ] **Step 10: Run the full suite and commit**

Run: `npm run check && npm test`
Expected: PASS.

```bash
git add client.js locale/en.json locale/vi.json README.md SPEC.md CONTRACTS.md tests/unit/client.test.mjs
git commit -m "feat(client): project agents section"
```

**M7.1 gate:** code review of the branch, then QA against M7.1's Done-when in the live GUI (create, edit, remove; an invalid file listed and left unchanged; a save after an outside edit rejected with `agent-conflict`). Evidence: captures and file contents before and after.

---

# M7.2 — Map agents to available models

### Task 5: Agents storage domain

**Files:**
- Modify: `src/store.mjs`, `src/domain.mjs`, `index.mjs`
- Test: `tests/unit/store.test.mjs`

**Interfaces:**
- Produces: `lazyDomain(opener, code, what): { call(fn), isOpen(), close() }`; `AGENTS_DOMAIN_SPEC = { name: 'dsh_roadmap_board_agents_v1', version: 1 }`; `agentTables({ mappings, delegations })` and `lazyAgentTables(opener)`, both with `getMapping(projectId, agent)`, `listMappings(projectId)`, `putMapping(row)`, `deleteMapping(projectId, agent)`, `listDelegations()`, `putDelegation(row)`; `roadmapAgentsDomainSpec()`; `fromDomain(domain, archives, feedbackDomain, agentsDomain)` returns `agents`.
- `MappingRow = { projectId, agent, kind: 'default'|'route', provider?, model?, reasoningEffort?, updatedAt }`.
- `DelegationRow = { projectId, taskId, agent, parentSessionId, childSessionId, childName, provider, model, reasoningEffort?, at }`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/store.test.mjs` (add `agentTables`, `lazyAgentTables` to its import from `../../src/store.mjs`):

```js
test('agent tables: mappings per project and agent; delegations by child session', async () => {
  const tables = agentTables({ mappings: memoryTable(), delegations: memoryTable() })
  await tables.putMapping({ projectId: 'p1', agent: 'qa', kind: 'default', updatedAt: 1 })
  await tables.putMapping({ projectId: 'p2', agent: 'qa', kind: 'route', provider: 'omni', model: 'codex', updatedAt: 2 })
  assert.equal((await tables.getMapping('p1', 'qa')).kind, 'default')
  assert.equal((await tables.getMapping('p2', 'qa')).model, 'codex')
  assert.deepEqual((await tables.listMappings('p1')).map(row => row.agent), ['qa'])
  await tables.deleteMapping('p1', 'qa')
  assert.equal(await tables.getMapping('p1', 'qa'), undefined)
  await tables.putDelegation({ projectId: 'p1', taskId: 'M1.1', agent: 'qa', parentSessionId: 's1', childSessionId: 'c1', childName: 'agent-1', provider: 'omni', model: 'codex', at: 3 })
  assert.deepEqual((await tables.listDelegations()).map(row => row.childSessionId), ['c1'])
})

test('agent storage opens lazily and reports failures as agents-unavailable', async () => {
  let opens = 0
  const kv = { mappings: memoryTable(), delegations: memoryTable() }
  const lazy = lazyAgentTables({ spec: () => ({}), open: async () => { opens += 1; return { table: name => kv[name], close: async () => {} } } })
  assert.equal(lazy.isOpen(), false)
  assert.equal(await lazy.getMapping('p1', 'qa'), undefined)
  assert.equal(opens, 1)
  const failing = lazyAgentTables({ spec: () => ({}), open: async () => { throw new Error('disk') } })
  await assert.rejects(failing.listMappings('p1'), error => error.code === 'agents-unavailable' && error.status === 503)
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/unit/store.test.mjs`
Expected: FAIL with `does not provide an export named 'agentTables'`.

- [ ] **Step 3: Generalise the lazy domain and add the agent tables**

In `src/store.mjs`:

1. Replace the whole `lazyFeedbackTable` function with:

```js
/**
 * A storage domain opened on first use. Every storage failure (open or call)
 * surfaces as a retryable `code` (503), never a generic 500. A failed open is
 * not cached; a handle that reports `closed` or `unknown-state` is closed and
 * dropped, so the next call reopens the domain. After `close()` every call
 * fails with `code` and the domain is never reopened.
 * @param {ArchiveOpener} opener @param {string} code @param {string} what e.g. "Feedback storage"
 */
export function lazyDomain(opener, code, what) {
  /** @type {Promise<any> | null} */
  let pending = null
  let opened = null
  let disposed = false
  const ensure = () => {
    if (disposed) return Promise.reject(new Error(`${what.toLowerCase()} is closed`))
    pending ??= Promise.resolve()
      .then(() => opener.open(opener.spec()))
      .then((handle) => {
        opened = handle
        return handle
      }, (error) => {
        pending = null
        throw error
      })
    return pending
  }
  const unavailable = error => fail(code, `${what} is unavailable; retry. (${String(error?.code ?? error?.message ?? error)})`)
  /** @template T @param {(handle: any) => Promise<T>} fn @returns {Promise<T>} */
  async function call(fn) {
    let handle
    const current = ensure()
    try {
      handle = await current
    } catch (error) {
      throw unavailable(error)
    }
    try {
      return await fn(handle)
    } catch (error) {
      if (DEAD_HANDLE_CODES.has(error?.code) && pending === current && opened !== null) {
        const dead = opened
        pending = null
        opened = null
        await Promise.resolve().then(() => dead.close?.()).catch(() => {})
      }
      throw unavailable(error)
    }
  }
  return {
    call,
    isOpen: () => opened !== null,
    close: async () => {
      disposed = true
      await pending?.catch(() => {})
      const handle = opened
      opened = null
      pending = null
      await handle?.close?.()
    },
  }
}

/** The feedback table over a lazily opened feedback domain (M6.1). @param {ArchiveOpener} opener */
export function lazyFeedbackTable(opener) {
  const domain = lazyDomain(opener, 'feedback-unavailable', 'Feedback storage')
  const rows = handle => feedbackTable(handle.table('feedback'))
  return {
    list: projectId => domain.call(handle => rows(handle).list(projectId)),
    get: (projectId, id) => domain.call(handle => rows(handle).get(projectId, id)),
    put: row => domain.call(handle => rows(handle).put(row)),
    isOpen: domain.isOpen,
    close: domain.close,
  }
}
```

2. After `FEEDBACK_DOMAIN_SPEC`, add:

```js
/** Agent model mappings and the delegation registry (M7.2, M7.3). */
export const AGENTS_DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board_agents_v1', version: 1 })

/** Physical key of a JSON tuple, valid on every backend (see {@link archiveKey}). */
const tupleKey = (prefix, tuple) => `${prefix}_${Buffer.from(JSON.stringify(tuple), 'utf8').toString('base64url')}`

/**
 * The agent service's tables over two key/value tables.
 * @param {{ mappings: any, delegations: any }} kv
 */
export function agentTables({ mappings, delegations }) {
  return {
    getMapping: async (projectId, agent) => {
      const row = mappings.get(tupleKey('am', [projectId, agent]))
      return row?.projectId === projectId && row.agent === agent ? row : undefined
    },
    listMappings: async projectId => Array.from(mappings.entries(), ([, row]) => row).filter(row => row?.projectId === projectId),
    putMapping: async row => { await mappings.put(tupleKey('am', [row.projectId, row.agent]), row) },
    deleteMapping: async (projectId, agent) => { await mappings.delete(tupleKey('am', [projectId, agent])) },
    listDelegations: async () => Array.from(delegations.entries(), ([, row]) => row).filter(row => typeof row?.childSessionId === 'string'),
    putDelegation: async row => { await delegations.put(tupleKey('dg', [row.projectId, row.childSessionId]), row) },
  }
}

/** The agent tables over a lazily opened agents domain. @param {ArchiveOpener} opener */
export function lazyAgentTables(opener) {
  const domain = lazyDomain(opener, 'agents-unavailable', 'Agent storage')
  const tables = handle => agentTables({ mappings: handle.table('mappings'), delegations: handle.table('delegations') })
  /** @param {string} method */
  const via = method => (...args) => domain.call(handle => tables(handle)[method](...args))
  return {
    getMapping: via('getMapping'),
    listMappings: via('listMappings'),
    putMapping: via('putMapping'),
    deleteMapping: via('deleteMapping'),
    listDelegations: via('listDelegations'),
    putDelegation: via('putDelegation'),
    isOpen: domain.isOpen,
    close: domain.close,
  }
}
```

3. In `fromDomain`, add a fourth parameter and close it:

```js
 * @param {ArchiveOpener} [agentsDomain] how to open the agents domain; omit for none
 */
export function fromDomain(domain, archives, feedbackDomain, agentsDomain) {
  const active = domain.table('projects')
  const feedback = feedbackDomain === undefined ? undefined : lazyFeedbackTable(feedbackDomain)
  const agents = agentsDomain === undefined ? undefined : lazyAgentTables(agentsDomain)
```

return `agents` next to `feedback`, and in `close` add `await agents?.close()` before `await feedback?.close()`.

4. Update the module header comment to list the `dsh_roadmap_board_agents_v1` domain (tables `mappings`, `delegations`).

- [ ] **Step 4: Define the domain schema**

In `src/domain.mjs`, import `AGENTS_DOMAIN_SPEC` from `./store.mjs` and append:

```js
/**
 * The agents domain (M7.2): model mappings per project agent, and the
 * registry of subagents the board started (M7.3). Opened on first use.
 */
export function roadmapAgentsDomainSpec() {
  const storageDomain = require('@deepseek-ai/dsh-storage-domain')
  const z = zodModule()
  const mapping = z.object({
    projectId: z.string(),
    agent: z.string(),
    kind: z.enum(['default', 'route']),
    provider: z.string().optional(),
    model: z.string().optional(),
    reasoningEffort: z.string().optional(),
    updatedAt: z.number().int(),
  })
  const delegation = z.object({
    projectId: z.string(),
    taskId: z.string(),
    agent: z.string(),
    parentSessionId: z.string(),
    childSessionId: z.string(),
    childName: z.string(),
    provider: z.string(),
    model: z.string(),
    reasoningEffort: z.string().optional(),
    at: z.number().int(),
  })
  return storageDomain.defineDomain({
    name: AGENTS_DOMAIN_SPEC.name,
    version: AGENTS_DOMAIN_SPEC.version,
    layout: 'per-record',
    tables: { mappings: storageDomain.domainTable(mapping), delegations: storageDomain.domainTable(delegation) },
  })
}
```

- [ ] **Step 5: Open it from `index.mjs`**

In `openTable`, import `agentTables` too, and:

```js
  if (facility === undefined) {
    const table = memoryTable()
    return {
      table,
      archives: memoryTable(),
      feedback: feedbackTable(memoryTable()),
      agents: agentTables({ mappings: memoryTable(), delegations: memoryTable() }),
    }
  }
```

and pass a fourth opener to `fromDomain`:

```js
  }, {
    spec: specs.roadmapFeedbackDomainSpec,
    open,
  }, {
    spec: specs.roadmapAgentsDomainSpec,
    open,
  })
```

- [ ] **Step 6: Run the suite**

Run: `npm run check && npm test`
Expected: PASS, including the existing feedback storage tests and the boot test that a normal load opens only the active domain.

- [ ] **Step 7: Commit**

```bash
git add src/store.mjs src/domain.mjs index.mjs tests/unit/store.test.mjs
git commit -m "feat(store): lazily opened agents domain for model mappings and delegations"
```

### Task 6: Model catalog, mappings and status

**Files:**
- Create: `src/agent-runtime.mjs`
- Modify: `src/agent-service.mjs`, `src/errors.mjs`, `src/api.mjs`, `index.mjs`
- Test: `tests/unit/agent-runtime.test.mjs`, `tests/unit/agent-service.test.mjs`, `tests/host/api.test.mjs`, `tests/host/boot.test.mjs`

**Interfaces:**
- Consumes: Task 5 tables, Task 3 service.
- Produces:
  - `normalizeCatalog(raw): Catalog`, `createModelsPort(ctx): ModelsPort`.
  - `Catalog = { default: Route|null, choices: { provider, providerName, model, modelName, efforts: { id, name }[], defaultEffort? }[], failures: { provider, message }[] }`; `Route = { provider, model, reasoningEffort? }`.
  - `ModelsPort = { available(): boolean, catalog(): Promise<Catalog>, defaultSelection(): Route|null, check(route, signal?): Promise<string|null> }` (`null` = the route resolves).
  - Agent service: `createAgentService({ rootOf, mappings, models, now })`, new `models(projectId)`, `setModel(projectId, name, { selection })`; `AgentView` gains `model: Selection|null`, `status: 'ready'|'not-assigned'|'model-unavailable'|'invalid'`, `route?: Route`, `reason?: string`. `Selection = { kind: 'default' } | { kind: 'route', provider, model, reasoningEffort? }`.
  - `routeOf(selection): Route`, `routeText(route): string` exported from `src/agent-service.mjs`.
  - HTTP: `GET /projects/:projectId/models` → `{ models: Catalog }`; `PUT /projects/:projectId/agents/:name/model` body `{ selection }` → `{ agent }`.
  - Errors: `invalid-model` 400, `model-unavailable` 409, `model-not-assigned` 409, `models-unavailable` 503.

- [ ] **Step 1: Write the failing runtime test**

Create `tests/unit/agent-runtime.test.mjs`:

```js
/** DSH adapters for project agents (spec 2026-11-28-agent-directory §4–§5). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createModelsPort, normalizeCatalog } from '../../src/agent-runtime.mjs'

const RAW = {
  default: { provider: 'omni', model: 'codex' },
  routableProviders: ['omni'],
  groups: [{ id: 'omni', name: 'Omni', models: [
    { id: 'codex', name: 'Codex' },
    { id: 'claude', name: 'Claude', reasoning: { efforts: [{ id: 'high', name: 'High' }, { id: 'low', name: 'Low' }], defaultEffort: 'high' } },
  ] }],
  failures: [{ id: 'other', name: 'Other', message: 'no key' }],
}

test('normalizeCatalog flattens DSH provider groups into choices', () => {
  assert.deepEqual(normalizeCatalog(RAW), {
    default: { provider: 'omni', model: 'codex' },
    choices: [
      { provider: 'omni', providerName: 'Omni', model: 'codex', modelName: 'Codex', efforts: [] },
      { provider: 'omni', providerName: 'Omni', model: 'claude', modelName: 'Claude', efforts: [{ id: 'high', name: 'High' }, { id: 'low', name: 'Low' }], defaultEffort: 'high' },
    ],
    failures: [{ provider: 'other', message: 'no key' }],
  })
  assert.deepEqual(normalizeCatalog(undefined), { default: null, choices: [], failures: [] })
})

test('the models port reads the catalog, the default model, and checks routes through llm', async () => {
  const calls = []
  const services = {
    sessionController: { modelCatalog: async () => RAW },
    agentDefaultModel: { currentSelection: () => ({ provider: 'omni', model: 'claude', reasoningEffort: 'low' }) },
    llm: { resolveCallConfig: async (route) => { calls.push(route); if (route.model === 'gone') throw new Error('model gone was retired') } },
  }
  const port = createModelsPort({ get: name => services[name] })
  assert.equal(port.available(), true)
  assert.equal((await port.catalog()).choices.length, 2)
  assert.deepEqual(port.defaultSelection(), { provider: 'omni', model: 'claude', reasoningEffort: 'low' })
  assert.equal(await port.check({ provider: 'omni', model: 'codex' }), null)
  assert.equal(await port.check({ provider: 'omni', model: 'gone' }), 'model gone was retired')
  assert.deepEqual(calls, [{ provider: 'omni', model: 'codex' }, { provider: 'omni', model: 'gone' }])
  assert.equal(createModelsPort({ get: () => undefined }).available(), false)
  assert.equal(createModelsPort({ get: () => undefined }).defaultSelection(), null)
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test tests/unit/agent-runtime.test.mjs`
Expected: FAIL with `Cannot find module '…/src/agent-runtime.mjs'`.

- [ ] **Step 3: Write `src/agent-runtime.mjs`**

```js
/**
 * DSH adapters for project agents (docs/superpowers/specs/2026-11-28-agent-directory-design.md §4–§5):
 * the live model catalog and route checks. Services are read per call, so a
 * provider that appears after activation is used.
 *
 * @typedef {{ provider: string, model: string, reasoningEffort?: string }} Route
 * @typedef {{ provider: string, providerName: string, model: string, modelName: string, efforts: { id: string, name: string }[], defaultEffort?: string }} Choice
 * @typedef {{ default: Route|null, choices: Choice[], failures: { provider: string, message: string }[] }} Catalog
 */

const nonBlank = value => typeof value === 'string' && value !== ''

/** @param {any} value @returns {Route|null} */
function routeFrom(value) {
  if (!nonBlank(value?.provider) || !nonBlank(value?.model)) return null
  return { provider: value.provider, model: value.model, ...(nonBlank(value.reasoningEffort) ? { reasoningEffort: value.reasoningEffort } : {}) }
}

/** DSH's `ModelCatalog` (session-controller) as flat choices. @param {any} raw @returns {Catalog} */
export function normalizeCatalog(raw) {
  /** @type {Choice[]} */
  const choices = []
  for (const group of Array.isArray(raw?.groups) ? raw.groups : []) {
    for (const model of Array.isArray(group?.models) ? group.models : []) {
      if (!nonBlank(group?.id) || !nonBlank(model?.id)) continue
      const efforts = Array.isArray(model.reasoning?.efforts)
        ? model.reasoning.efforts.filter(effort => nonBlank(effort?.id)).map(effort => ({ id: effort.id, name: nonBlank(effort.name) ? effort.name : effort.id }))
        : []
      choices.push({
        provider: group.id,
        providerName: nonBlank(group.name) ? group.name : group.id,
        model: model.id,
        modelName: nonBlank(model.name) ? model.name : model.id,
        efforts,
        ...(nonBlank(model.reasoning?.defaultEffort) ? { defaultEffort: model.reasoning.defaultEffort } : {}),
      })
    }
  }
  return {
    default: routeFrom(raw?.default),
    choices,
    failures: (Array.isArray(raw?.failures) ? raw.failures : []).map(failure => ({ provider: String(failure?.id ?? ''), message: String(failure?.message ?? '') })),
  }
}

/** @param {{ get?: (name: string) => any }} ctx */
export function createModelsPort(ctx) {
  const controller = () => ctx.get?.('sessionController')
  const llm = () => ctx.get?.('llm')
  return {
    available: () => typeof controller()?.modelCatalog === 'function' && typeof llm()?.resolveCallConfig === 'function',
    /** @returns {Promise<Catalog>} */
    async catalog() {
      return normalizeCatalog(await controller().modelCatalog())
    },
    /** DSH's default model now, or null. @returns {Route|null} */
    defaultSelection() {
      try {
        return routeFrom(ctx.get?.('agentDefaultModel')?.currentSelection?.())
      } catch {
        return null
      }
    },
    /** Resolve a route through its live adapter. @param {Route} route @param {AbortSignal} [signal] @returns {Promise<string|null>} why it does not resolve */
    async check(route, signal) {
      const runtime = llm()
      if (typeof runtime?.resolveCallConfig !== 'function') return 'the DSH LLM service is not available'
      try {
        await runtime.resolveCallConfig(routeFrom(route), signal)
        return null
      } catch (error) {
        return String(error?.message ?? error)
      }
    },
  }
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test tests/unit/agent-runtime.test.mjs`
Expected: PASS, 2 tests.

- [ ] **Step 5: Write the failing service tests**

In `tests/unit/agent-service.test.mjs`, add `import { agentTables, memoryTable } from '../../src/store.mjs'` and append:

```js
const CATALOG = {
  default: { provider: 'omni', model: 'codex' },
  choices: [
    { provider: 'omni', providerName: 'Omni', model: 'codex', modelName: 'Codex', efforts: [] },
    { provider: 'omni', providerName: 'Omni', model: 'claude', modelName: 'Claude', efforts: [{ id: 'high', name: 'High' }, { id: 'low', name: 'Low' }], defaultEffort: 'high' },
  ],
  failures: [],
}
function fakeModels({ catalog = CATALOG, defaultRoute = { provider: 'omni', model: 'codex' }, refuse = new Map(), available = true } = {}) {
  const state = { catalog, defaultRoute, refuse, available }
  return {
    state,
    available: () => state.available,
    catalog: async () => state.catalog,
    defaultSelection: () => state.defaultRoute,
    check: async route => state.refuse.get(`${route.provider}/${route.model}`) ?? null,
  }
}
async function mapped(models = fakeModels()) {
  const mappings = agentTables({ mappings: memoryTable(), delegations: memoryTable() })
  const { agents } = await setup({ mappings, models, now: () => 42 })
  await agents.create('p1', REVIEWER)
  return { agents, mappings, models }
}

test('a new agent is not assigned; a route mapping makes it ready and is stored', async () => {
  const { agents, mappings } = await mapped()
  assert.equal((await agents.list('p1'))[0].status, 'not-assigned')
  const ready = await agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'low' } })
  assert.deepEqual([ready.status, ready.model, ready.route], ['ready', { kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'low' }, { provider: 'omni', model: 'claude', reasoningEffort: 'low' }])
  assert.deepEqual(await mappings.getMapping('p1', 'reviewer'), { projectId: 'p1', agent: 'reviewer', kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'low', updatedAt: 42 })
  assert.equal((await agents.list('p1'))[0].status, 'ready')
})

test('"DSH default" follows the default model', async () => {
  const { agents, models } = await mapped()
  const ready = await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  assert.deepEqual([ready.status, ready.route], ['ready', { provider: 'omni', model: 'codex' }])
  models.state.defaultRoute = null
  const [row] = await agents.list('p1')
  assert.deepEqual([row.status, row.reason], ['model-unavailable', 'DSH has no default model'])
})

test('a route outside the catalog or with an unknown effort is refused and nothing is stored', async () => {
  const { agents, mappings } = await mapped()
  await assert.rejects(agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'gone' } }), code('model-unavailable'))
  await assert.rejects(agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'max' } }), code('model-unavailable'))
  assert.equal(await mappings.getMapping('p1', 'reviewer'), undefined)
})

test('a stored route that stops resolving shows model unavailable with the reason', async () => {
  const { agents, models } = await mapped()
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'codex' } })
  models.state.refuse.set('omni/codex', 'quota exhausted')
  const [row] = await agents.list('p1')
  assert.deepEqual([row.status, row.reason], ['model-unavailable', 'quota exhausted'])
  models.state.catalog = { ...CATALOG, choices: CATALOG.choices.slice(1) }
  assert.match((await agents.list('p1'))[0].reason, /not in the live model catalog/)
})

test('selection null clears the mapping; bad selections and agents are refused', async () => {
  const { agents } = await mapped()
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  assert.equal((await agents.setModel('p1', 'reviewer', { selection: null })).status, 'not-assigned')
  for (const selection of [undefined, 'default', { kind: 'other' }, { kind: 'route', provider: 'omni' }, { kind: 'route', provider: 'omni', model: 'codex', reasoningEffort: '' }]) {
    await assert.rejects(agents.setModel('p1', 'reviewer', { selection }), code('invalid-model'), JSON.stringify(selection))
  }
  await assert.rejects(agents.setModel('p1', 'nobody', { selection: { kind: 'default' } }), code('agent-not-found'))
})

test('removing an agent removes its mapping', async () => {
  const { agents } = await mapped()
  const ready = await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  await agents.remove('p1', 'reviewer', { hash: ready.hash })
  const again = await agents.create('p1', REVIEWER)
  assert.equal(again.status, 'not-assigned')
})

test('without the DSH catalog, mapped agents are unavailable and models() is refused', async () => {
  const { agents } = await mapped(fakeModels({ available: false }))
  await assert.rejects(agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'codex' } }), code('model-unavailable'))
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'default' } })
  const [row] = await agents.list('p1')
  assert.equal(row.status, 'model-unavailable')
  assert.match(row.reason, /not available on this Host/)
  await assert.rejects(agents.models('p1'), code('models-unavailable'))
})

test('models() answers the normalised catalog', async () => {
  const { agents } = await mapped()
  assert.deepEqual(await agents.models('p1'), CATALOG)
})
```

- [ ] **Step 6: Run to verify they fail**

Run: `node --test tests/unit/agent-service.test.mjs`
Expected: FAIL with `agents.setModel is not a function`.

- [ ] **Step 7: Register the error codes**

Append to `STATUS_BY_CODE` in `src/errors.mjs`:

```js
  'invalid-model': 400,
  'model-unavailable': 409,
  'model-not-assigned': 409,
  'models-unavailable': 503,
```

- [ ] **Step 8: Extend the agent service**

Replace `src/agent-service.mjs` with:

```js
/**
 * The board's agent directory (docs/superpowers/specs/2026-11-28-agent-directory-design.md §3–§4).
 * Agent files live in `.agent/agents` of the project's main working tree
 * (`rootOf`); model mappings live in the agents storage domain (`mappings`).
 * Mutations of one project run on one promise chain.
 *
 * @typedef {import('./agents.mjs').AgentFile} AgentFile
 * @typedef {import('./agent-runtime.mjs').Route} Route
 * @typedef {import('./agent-runtime.mjs').Catalog} Catalog
 * @typedef {{ kind: 'default' } | ({ kind: 'route' } & Route)} Selection
 */
import * as files from './agents.mjs'
import { fail } from './errors.mjs'

const text = value => (typeof value === 'string' ? value : '')
const nonBlank = value => typeof value === 'string' && value.trim() !== ''

/** @param {{ provider: string, model: string, reasoningEffort?: string }} selection @returns {Route} */
export function routeOf(selection) {
  return { provider: selection.provider, model: selection.model, ...(nonBlank(selection.reasoningEffort) ? { reasoningEffort: selection.reasoningEffort } : {}) }
}

/** @param {Route} route */
export const routeText = route => `${route.provider}/${route.model}${route.reasoningEffort === undefined ? '' : ` (${route.reasoningEffort})`}`

/** @param {unknown} value @returns {Selection|null} */
function parseSelection(value) {
  if (value === null) return null
  const shape = '"selection" must be null, { kind: "default" } or { kind: "route", provider, model, reasoningEffort? }.'
  if (value === undefined || typeof value !== 'object' || Array.isArray(value)) throw fail('invalid-model', shape)
  const input = /** @type {any} */ (value)
  if (input.kind === 'default') return { kind: 'default' }
  if (input.kind !== 'route') throw fail('invalid-model', shape)
  if (!nonBlank(input.provider) || !nonBlank(input.model)) throw fail('invalid-model', 'A route needs "provider" and "model".')
  if (input.reasoningEffort !== undefined && input.reasoningEffort !== null && !nonBlank(input.reasoningEffort)) {
    throw fail('invalid-model', '"reasoningEffort" must be a non-empty string when given.')
  }
  return { kind: 'route', ...routeOf(input) }
}

/**
 * @param {object} options
 * @param {(projectId: string) => string|null|Promise<string|null>} options.rootOf main working tree; throws unknown-project
 * @param {ReturnType<typeof import('./store.mjs').agentTables> | null} [options.mappings]
 * @param {import('./agent-runtime.mjs').ModelsPort | ReturnType<typeof import('./agent-runtime.mjs').createModelsPort> | null} [options.models]
 * @param {() => number} [options.now]
 */
export function createAgentService({ rootOf, mappings = null, models = null, now = Date.now }) {
  if (typeof rootOf !== 'function') throw new TypeError('dsh-roadmap-board: createAgentService needs rootOf(projectId)')

  /** @type {Map<string, Promise<unknown>>} one mutation chain per project */
  const chains = new Map()

  /** @template T @param {string} projectId @param {() => Promise<T>} fn @returns {Promise<T>} */
  function serialize(projectId, fn) {
    const previous = chains.get(projectId) ?? Promise.resolve()
    const run = previous.then(fn, fn)
    const tail = run.then(() => {}, () => {})
    chains.set(projectId, tail)
    void tail.then(() => {
      if (chains.get(projectId) === tail) chains.delete(projectId)
    })
    return run
  }

  /** @param {string} projectId @returns {Promise<string>} */
  async function root(projectId) {
    const dir = await rootOf(String(projectId))
    if (typeof dir !== 'string' || dir === '') {
      throw fail('not-a-project', 'This repository has no main working tree; project agents live in .agent/agents of the main working tree.')
    }
    return dir
  }

  const modelsReady = () => models !== null && models.available?.() === true
  const NO_CATALOG = { catalog: null, reason: 'the DSH model catalog is not available on this Host' }

  /** @returns {Promise<{ catalog: Catalog|null, reason: string|null }>} */
  async function catalogSource() {
    if (!modelsReady()) return NO_CATALOG
    try {
      return { catalog: await models.catalog(), reason: null }
    } catch (error) {
      return { catalog: null, reason: `the DSH model catalog could not be read: ${String(error?.message ?? error)}` }
    }
  }

  /** @param {Catalog} catalog @param {Route} route @returns {string|null} */
  function outsideCatalog(catalog, route) {
    const choice = catalog.choices.find(entry => entry.provider === route.provider && entry.model === route.model)
    if (choice === undefined) return `${route.provider}/${route.model} is not in the live model catalog`
    if (route.reasoningEffort !== undefined && !choice.efforts.some(effort => effort.id === route.reasoningEffort)) {
      return `${route.provider}/${route.model} does not offer reasoning effort "${route.reasoningEffort}"`
    }
    return null
  }

  /**
   * Whether a selection can run now: catalog membership (routes), then the
   * live adapter. Never falls back to another model.
   * @param {Selection} selection @param {{ catalog: Catalog|null, reason: string|null }} source
   * @returns {Promise<{ status: 'ready'|'model-unavailable', route?: Route, reason?: string }>}
   */
  async function check(selection, source) {
    if (source.catalog === null) return { status: 'model-unavailable', reason: String(source.reason) }
    const fallback = selection.kind === 'default' ? models.defaultSelection() : null
    if (selection.kind === 'default' && fallback === null) return { status: 'model-unavailable', reason: 'DSH has no default model' }
    const route = selection.kind === 'default' ? routeOf(fallback) : routeOf(selection)
    const missing = selection.kind === 'route' ? outsideCatalog(source.catalog, route) : null
    if (missing !== null) return { status: 'model-unavailable', route, reason: missing }
    const refused = await models.check(route)
    if (refused !== null) return { status: 'model-unavailable', route, reason: refused }
    return { status: 'ready', route }
  }

  /** @param {any} row @returns {Selection|null} */
  const selectionOf = row => (row === undefined ? null : row.kind === 'default' ? { kind: 'default' } : { kind: 'route', ...routeOf(row) })

  /** @param {AgentFile} agent @param {any} row stored mapping @param {{ catalog: Catalog|null, reason: string|null }} source */
  async function present(agent, row, source) {
    const base = { name: agent.name, description: agent.description, body: agent.body, hash: agent.hash, error: agent.error, model: selectionOf(row) }
    if (agent.error !== null) return { ...base, status: 'invalid' }
    if (row === undefined) return { ...base, status: 'not-assigned' }
    return { ...base, ...(await check(selectionOf(row), source)) }
  }

  /** @param {string} projectId @param {AgentFile} agent */
  async function presentOne(projectId, agent) {
    const row = mappings === null || agent.error !== null ? undefined : await mappings.getMapping(String(projectId), agent.name)
    return present(agent, row, row === undefined ? NO_CATALOG : await catalogSource())
  }

  const api = {
    /** @param {string} projectId */
    async list(projectId) {
      const agents = await files.listAgents(await root(projectId))
      const rows = mappings === null ? [] : await mappings.listMappings(String(projectId))
      const byName = new Map(rows.map(row => [row.agent, row]))
      const source = agents.some(agent => agent.error === null && byName.has(agent.name)) ? await catalogSource() : NO_CATALOG
      return Promise.all(agents.map(agent => present(agent, agent.error === null ? byName.get(agent.name) : undefined, source)))
    },

    /** The live catalog for the dropdown. @param {string} projectId @returns {Promise<Catalog>} */
    async models(projectId) {
      await root(projectId)
      if (!modelsReady()) throw fail('models-unavailable', 'The DSH model catalog is not available on this Host.')
      return models.catalog()
    },

    /** @param {string} projectId @param {{ name?: unknown, description?: unknown, body?: unknown }} input */
    create(projectId, input = {}) {
      return serialize(String(projectId), async () => presentOne(projectId, await files.writeAgent(await root(projectId), {
        name: text(input.name).trim(),
        description: text(input.description).trim(),
        body: files.normalizeBody(text(input.body)),
        hash: null,
      })))
    },

    /** @param {string} projectId @param {string} name @param {{ description?: unknown, body?: unknown, hash?: unknown }} input */
    update(projectId, name, input = {}) {
      return serialize(String(projectId), async () => {
        if (typeof input.hash !== 'string' || input.hash === '') throw fail('invalid-agent', '"hash" of the file you edited is required.')
        return presentOne(projectId, await files.writeAgent(await root(projectId), {
          name: String(name),
          description: text(input.description).trim(),
          body: files.normalizeBody(text(input.body)),
          hash: input.hash,
        }))
      })
    },

    /** Removes the mapping first, then the file (a failed unlink leaves an unassigned agent, never an orphan mapping). */
    remove(projectId, name, input = {}) {
      return serialize(String(projectId), async () => {
        const dir = await root(projectId)
        const current = await files.readAgent(dir, String(name))
        if (current === null) throw fail('agent-not-found', `No agent ${String(name)}.`)
        if (typeof input.hash !== 'string' || input.hash === '') throw fail('invalid-agent', '"hash" of the file you saw is required to remove it.')
        if (current.hash !== input.hash) throw fail('agent-conflict', `Agent ${current.name} changed on disk; review it before removing.`, { agent: current })
        if (mappings !== null) await mappings.deleteMapping(String(projectId), current.name)
        await files.removeAgent(dir, current.name, input.hash)
        return { removed: current.name }
      })
    },

    /** Map an agent to a model (`selection: null` clears it). @param {string} projectId @param {string} name @param {{ selection?: unknown }} input */
    setModel(projectId, name, input = {}) {
      return serialize(String(projectId), async () => {
        if (mappings === null) throw fail('agents-unavailable', 'Agent model mappings are not available on this Host.')
        const agent = await files.readAgent(await root(projectId), String(name))
        if (agent === null) throw fail('agent-not-found', `No agent ${String(name)}.`)
        if (agent.error !== null) throw fail('agent-invalid', `.agent/agents/${agent.name}.md is invalid: ${agent.error}`)
        const selection = parseSelection(input.selection)
        if (selection === null) {
          await mappings.deleteMapping(String(projectId), agent.name)
          return present(agent, undefined, NO_CATALOG)
        }
        const source = await catalogSource()
        if (selection.kind === 'route') {
          const result = await check(selection, source)
          if (result.status !== 'ready') throw fail('model-unavailable', `${result.reason}; pick another model.`)
        }
        const row = { projectId: String(projectId), agent: agent.name, kind: selection.kind, ...(selection.kind === 'route' ? routeOf(selection) : {}), updatedAt: now() }
        await mappings.putMapping(row)
        return present(agent, row, source)
      })
    },
  }
  return api
}
```

- [ ] **Step 9: Run the service tests**

Run: `node --test tests/unit/agent-service.test.mjs`
Expected: PASS, 11 tests (3 from Task 3, 8 new).

- [ ] **Step 10: Add the HTTP routes**

In `src/api.mjs`, change the agents route to accept `model`, and add `/models`:

```js
    const modelsRoute = /^\/projects\/([^/]+)\/models$/.exec(rest)
    if (modelsRoute !== null) {
      if (method !== 'GET') return methodNotAllowed('GET')
      if (agents === undefined || agents === null) throw fail('agents-unavailable', 'Project agents are not available on this Host.')
      return sendJson(res, 200, { models: await agents.models(pathParam(modelsRoute[1])) })
    }
    const agentsRoute = /^\/projects\/([^/]+)\/agents(?:\/([^/]+)(?:\/(remove|model))?)?$/.exec(rest)
    if (agentsRoute !== null) {
      const [, rawProject, rawName, action] = agentsRoute
      const allow = rawName === undefined ? 'GET, POST' : action === undefined || action === 'model' ? 'PUT' : 'POST'
      if (!allow.split(', ').includes(method)) return methodNotAllowed(allow)
      if (agents === undefined || agents === null) throw fail('agents-unavailable', 'Project agents are not available on this Host.')
      const projectId = pathParam(rawProject)
      if (rawName === undefined) {
        if (method === 'GET') return sendJson(res, 200, { agents: await agents.list(projectId) })
        return sendJson(res, 201, { agent: await agents.create(projectId, await readBody(req)) })
      }
      const name = pathParam(rawName)
      if (action === undefined) return sendJson(res, 200, { agent: await agents.update(projectId, name, await readBody(req)) })
      if (action === 'model') return sendJson(res, 200, { agent: await agents.setModel(projectId, name, await readBody(req)) })
      return sendJson(res, 200, await agents.remove(projectId, name, await readBody(req)))
    }
```

Append to `tests/host/api.test.mjs`:

```js
test('models: catalog and model mapping through HTTP', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rb-api-models-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const catalog = { default: { provider: 'omni', model: 'codex' }, choices: [{ provider: 'omni', providerName: 'Omni', model: 'codex', modelName: 'Codex', efforts: [] }], failures: [] }
  const models = { available: () => true, catalog: async () => catalog, defaultSelection: () => catalog.default, check: async () => null }
  const mappings = agentTables({ mappings: memoryTable(), delegations: memoryTable() })
  const agents = createAgentService({ rootOf: () => root, mappings, models })
  const { origin } = await server({ agents })
  assert.deepEqual((await request(origin, 'GET', '/projects/proj-a/models')).body, { models: catalog })
  await request(origin, 'POST', AGENTS_PATH, { name: 'qa', description: 'Checks.', body: 'Check.' })
  const mapped = await request(origin, 'PUT', `${AGENTS_PATH}/qa/model`, { selection: { kind: 'route', provider: 'omni', model: 'codex' } })
  assert.deepEqual([mapped.status, mapped.body.agent.status], [200, 'ready'])
  const refused = await request(origin, 'PUT', `${AGENTS_PATH}/qa/model`, { selection: { kind: 'route', provider: 'omni', model: 'gone' } })
  assert.deepEqual([refused.status, refused.body.code], [409, 'model-unavailable'])
})
```

(add `agentTables` to the existing import from `../../src/store.mjs`).

- [ ] **Step 11: Wire the models port**

In `index.mjs`:

1. Add `import('./src/agent-runtime.mjs')` to the `Promise.all` and destructure `{ createModelsPort }`.
2. Create the service with mappings and models:

```js
    const agents = createAgentService({
      rootOf: projectId => service.projectRoot(projectId),
      mappings: store.agents ?? null,
      models: createModelsPort(ctx),
    })
```

Append to `tests/host/boot.test.mjs` (first extend `fakeFacility`'s `table` with `delete: async (key) => records.get(name).delete(key),` and import `AGENTS_DOMAIN_SPEC`):

```js
test('host boot: model mappings persist in the lazily opened agents domain', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const medium = new Map()
  const specs = {
    roadmapDomainSpec: () => fakeSpec(`${DOMAIN_SPEC.name}`, ['projects']),
    roadmapArchiveDomainSpec: () => fakeSpec(`${ARCHIVE_DOMAIN_SPEC.name}`, ['archives']),
    roadmapFeedbackDomainSpec: () => fakeSpec(`${FEEDBACK_DOMAIN_SPEC.name}`, ['feedback']),
    roadmapAgentsDomainSpec: () => fakeSpec(`${AGENTS_DOMAIN_SPEC.name}`, ['mappings', 'delegations']),
  }
  const catalog = { default: { provider: 'omni', model: 'codex' }, groups: [{ id: 'omni', name: 'Omni', models: [{ id: 'codex', name: 'Codex' }] }], failures: [] }
  async function start() {
    const facility = fakeFacility(medium)
    const f = fakeCtx({ s1: r.main })
    const get = f.ctx.get
    const extra = {
      storageDomain: facility,
      sessionController: { modelCatalog: async () => catalog },
      agentDefaultModel: { currentSelection: () => catalog.default },
      llm: { resolveCallConfig: async () => ({}) },
    }
    f.ctx.get = name => (name in extra ? extra[name] : get(name))
    const host = installHost(f.ctx, resolveConfig(), specs)
    await host.ready
    const srv = http.createServer(f.routes[0].handler).listen(0)
    await new Promise(res => srv.on('listening', res))
    t.after(() => srv.close())
    const base = `http://127.0.0.1:${srv.address().port}/api/roadmap-board`
    const send = async (method, p, body) => {
      const res = await fetch(`${base}${p}`, body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: res.status, body: await res.json() }
    }
    return { facility, f, host, send }
  }
  const first = await start()
  const projectId = await first.host.service.projectForCwd(r.main)
  assert.deepEqual(first.facility.opens, [`${DOMAIN_SPEC.name}`], 'a normal load does not open the agents domain')
  const agentsPath = `/projects/${encodeURIComponent(projectId)}/agents`
  await first.send('POST', agentsPath, { name: 'qa', description: 'Checks.', body: 'Check.' })
  const mapped = await first.send('PUT', `${agentsPath}/qa/model`, { selection: { kind: 'route', provider: 'omni', model: 'codex' } })
  assert.equal(mapped.body.agent.status, 'ready')
  assert.ok(first.facility.opens.includes(`${AGENTS_DOMAIN_SPEC.name}`))
  await first.f.dispose()
  const second = await start()
  const listed = await second.send('GET', agentsPath)
  assert.deepEqual(listed.body.agents.map(a => [a.name, a.status, a.model]), [['qa', 'ready', { kind: 'route', provider: 'omni', model: 'codex' }]])
  await second.f.dispose()
})
```

- [ ] **Step 12: Run the full suite and commit**

Run: `npm run check && npm test`
Expected: PASS.

```bash
git add src/agent-runtime.mjs src/agent-service.mjs src/errors.mjs src/api.mjs index.mjs tests/unit/agent-runtime.test.mjs tests/unit/agent-service.test.mjs tests/host/api.test.mjs tests/host/boot.test.mjs
git commit -m "feat(agents): map agents to live DSH models with availability status"
```

### Task 7: Model dropdown on the board

**Files:**
- Modify: `client.js`, `locale/en.json`, `locale/vi.json`, `README.md`, `SPEC.md`
- Test: `tests/unit/client.test.mjs`

**Interfaces:**
- Consumes: Task 6 routes; Task 4 components.
- Produces (client): `loadModels(projectId)`, `setAgentModel(projectId, name, selection)`, `selectionValue(selection)`, `selectionFromValue(value)`, `modelOptions(models, current, t)`, component `AgentModelSelect`. Test hooks: `agentModelSelect`, `modelOptions`, `selectionValue`, `selectionFromValue`, `agentRequests.models`, `agentRequests.setModel`.

- [ ] **Step 1: Write the failing client tests**

Append to `tests/unit/client.test.mjs`:

```js
const MODELS = {
  default: { provider: 'omni', model: 'codex' },
  choices: [
    { provider: 'omni', providerName: 'Omni', model: 'codex', modelName: 'Codex', efforts: [] },
    { provider: 'omni', providerName: 'Omni', model: 'claude', modelName: 'Claude', efforts: [{ id: 'high', name: 'High' }] },
  ],
  failures: [],
}

test('model options: not assigned, DSH default, then every model and effort', () => {
  const t = translate(locales.en)
  const hooks = face.testHooks()
  const options = hooks.modelOptions(MODELS, null, t)
  assert.deepEqual(options.map(option => option.label), ['Not assigned', 'DSH default (omni/codex)', 'Omni · Codex', 'Omni · Claude · High'])
  const gone = { kind: 'route', provider: 'omni', model: 'retired' }
  assert.equal(hooks.modelOptions(MODELS, gone, t).at(-1).label, 'omni/retired (not available)')
  for (const selection of [null, { kind: 'default' }, { kind: 'route', provider: 'omni', model: 'claude', reasoningEffort: 'high' }, { kind: 'route', provider: 'a/b', model: 'c"d' }]) {
    assert.deepEqual(hooks.selectionFromValue(hooks.selectionValue(selection)), selection)
  }
})

test('the model select shows the current mapping and is disabled without a catalog', () => {
  const t = translate(locales.en)
  const agent = { name: 'qa', model: { kind: 'default' }, status: 'ready' }
  const select = walk(face.testHooks().agentModelSelect({ agent, models: MODELS, busy: false, t, onChange() {} })).find(node => node.type === 'select')
  assert.equal(select.props.value, 'default')
  assert.equal(select.props.disabled, false)
  const none = walk(face.testHooks().agentModelSelect({ agent, models: null, busy: false, t, onChange() {} })).find(node => node.type === 'select')
  assert.equal(none.props.disabled, true)
})

test('model requests use the documented routes', async () => {
  requests.length = 0
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, method: init.method ?? 'GET', body: init.body })
    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ models: MODELS, agent: { name: 'qa' } }) }
  }
  try {
    const r = face.testHooks().agentRequests
    assert.deepEqual(await r.models('p1'), MODELS)
    await r.setModel('p1', 'qa', { kind: 'default' })
    assert.deepEqual(requests.map(entry => [entry.method, entry.url, entry.body === undefined ? null : JSON.parse(entry.body)]), [
      ['GET', '/api/roadmap-board/projects/p1/models', null],
      ['PUT', '/api/roadmap-board/projects/p1/agents/qa/model', { selection: { kind: 'default' } }],
    ])
  } finally {
    globalThis.fetch = defaultFetch
  }
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/unit/client.test.mjs`
Expected: FAIL with `hooks.modelOptions is not a function`.

- [ ] **Step 3: Add requests, helpers and the select**

In `client.js`, in the project agents block, after `removeAgentRequest`, add:

```js
    /** GET /projects/:id/models: the live DSH catalog. */
    async function loadModels(projectId) {
      const payload = await request(`/projects/${encodeURIComponent(projectId)}/models`)
      return payload?.models ?? null
    }

    /** PUT /projects/:id/agents/:name/model. */
    async function setAgentModel(projectId, name, selection) {
      const payload = await request(agentsPath(projectId, `/${encodeURIComponent(name)}/model`), { method: 'PUT', body: { selection } })
      return payload?.agent ?? null
    }

    const routeLabel = route => `${route.provider}/${route.model}${route.reasoningEffort === undefined ? '' : ` · ${route.reasoningEffort}`}`

    /** A selection as a <select> value: '' (none), 'default', or a JSON route. */
    function selectionValue(selection) {
      if (selection === null || selection === undefined) return ''
      if (selection.kind === 'default') return 'default'
      return `route:${JSON.stringify([selection.provider, selection.model, selection.reasoningEffort ?? null])}`
    }

    /** The inverse of {@link selectionValue}. */
    function selectionFromValue(value) {
      if (value === '') return null
      if (value === 'default') return { kind: 'default' }
      const [provider, model, effort] = JSON.parse(value.slice('route:'.length))
      return { kind: 'route', provider, model, ...(effort === null ? {} : { reasoningEffort: effort }) }
    }

    /** Dropdown options; a current route missing from the catalog stays visible as "not available". */
    function modelOptions(models, current, t) {
      const fallback = models?.default ?? null
      const options = [
        { value: '', label: t('agents.model.none') },
        { value: 'default', label: fallback === null ? t('agents.model.defaultMissing') : t('agents.model.default', { model: routeLabel(fallback) }) },
      ]
      for (const choice of Array.isArray(models?.choices) ? models.choices : []) {
        const efforts = Array.isArray(choice.efforts) && choice.efforts.length > 0 ? choice.efforts : [null]
        for (const effort of efforts) {
          const selection = { kind: 'route', provider: choice.provider, model: choice.model, ...(effort === null ? {} : { reasoningEffort: effort.id }) }
          options.push({ value: selectionValue(selection), label: `${choice.providerName} · ${choice.modelName}${effort === null ? '' : ` · ${effort.name}`}` })
        }
      }
      const value = selectionValue(current)
      if (value !== '' && value !== 'default' && !options.some(option => option.value === value)) {
        options.push({ value, label: t('agents.model.unlisted', { model: routeLabel(current) }) })
      }
      return options
    }

    /** The model of one agent. */
    function AgentModelSelect({ agent, models, busy, t, onChange }) {
      return h('label', { className: 'rb-label rb-agent-model' }, t('agents.model.label', { name: String(agent.name) }),
        h('select', {
          className: 'rb-select', value: selectionValue(agent.model), disabled: busy === true || models === null || models === undefined,
          onChange: (event) => onChange(selectionFromValue(String(event.target.value ?? ''))),
        }, modelOptions(models, agent.model, t).map(option => h('option', { key: option.value, value: option.value }, option.label))))
    }
```

- [ ] **Step 4: Use it in `AgentsPanel`**

In `AgentsPanel`:

1. Add state and loading next to the agents:

```js
      const [models, setModels] = useState(() => initial?.models ?? null)
```

and change `refresh` to load both:

```js
      const refresh = useCallback(() => {
        if (typeof projectId !== 'string' || projectId === '') return Promise.resolve()
        return Promise.all([
          loadAgents(projectId).then(setAgents, setError),
          loadModels(projectId).then(setModels, () => setModels(null)),
        ])
      }, [projectId])
```

2. Add the change handler after `remove`:

```js
      const changeModel = (agent, selection) => run(() => setAgentModel(projectId, agent.name, selection)).then(() => refresh()).catch(() => {})
```

3. Pass the control to every valid row (`rows` mapping):

```js
        modelControl: agent.error === null || agent.error === undefined
          ? h(AgentModelSelect, { agent, models, busy, t, onChange: selection => changeModel(agent, selection) })
          : null,
```

4. Extend the test hooks:

```js
        agentModelSelect: (props) => AgentModelSelect(props),
        modelOptions: (models, current, t) => modelOptions(models, current, t),
        selectionValue: (selection) => selectionValue(selection),
        selectionFromValue: (value) => selectionFromValue(value),
```

and inside `agentRequests`:

```js
          models: (projectId) => loadModels(projectId),
          setModel: (projectId, name, selection) => setAgentModel(projectId, name, selection),
```

- [ ] **Step 5: Add the copy in all four places**

English (`enDict()`, `locale/en.json`):

```json
  "agents.model.label": "Model for {name}",
  "agents.model.none": "Not assigned",
  "agents.model.default": "DSH default ({model})",
  "agents.model.defaultMissing": "DSH default (none set)",
  "agents.model.unlisted": "{model} (not available)",
  "error.invalid-model": "The model choice is not valid.",
  "error.model-unavailable": "That model is not available now; pick another.",
  "error.model-not-assigned": "The agent has no model yet.",
  "error.models-unavailable": "The DSH model list is not available."
```

Vietnamese (`viDict()`, `locale/vi.json`):

```json
  "agents.model.label": "Model cho {name}",
  "agents.model.none": "Chưa gán",
  "agents.model.default": "Mặc định của DSH ({model})",
  "agents.model.defaultMissing": "Mặc định của DSH (chưa đặt)",
  "agents.model.unlisted": "{model} (không khả dụng)",
  "error.invalid-model": "Lựa chọn model không hợp lệ.",
  "error.model-unavailable": "Model này hiện không khả dụng; hãy chọn model khác.",
  "error.model-not-assigned": "Tác tử chưa được gán model.",
  "error.models-unavailable": "Không đọc được danh sách model của DSH."
```

- [ ] **Step 6: Document**

- `README.md` → `## Project agents`: each agent is mapped to a model in the section's dropdown, from DSH's live catalog or **DSH default**; the mapping is stored by the board (domain `dsh_roadmap_board_agents_v1`), not in the repository; an agent without a model, or whose model no longer resolves, cannot be delegated to.
- `SPEC.md` §10.3: add `GET /projects/:projectId/models` and `PUT /projects/:projectId/agents/:name/model` with `{ selection }`, and codes `invalid-model` 400, `model-unavailable` 409, `models-unavailable` 503. §9: list the agents domain and its two tables.

- [ ] **Step 7: Run the full suite and commit**

Run: `npm run check && npm test`
Expected: PASS.

```bash
git add client.js locale/en.json locale/vi.json README.md SPEC.md tests/unit/client.test.mjs
git commit -m "feat(client): map project agents to models"
```

**M7.2 gate:** code review, then QA against M7.2's Done-when in the live GUI and through a Host restart (dropdown equals the live catalog plus "DSH default"; mapping survives restart; new agent "not assigned"; a mapping whose route no longer resolves shows "model unavailable" with its reason). Evidence: service test results and GUI captures.

---

# M7.3 — Main agent delegates work to mapped agents

### Task 8: `roadmap_delegate`

**Files:**
- Create: `src/delegate.mjs`
- Modify: `src/agent-runtime.mjs` (spawner), `src/agent-service.mjs` (`roster`, `resolveForDelegation`), `src/tools.mjs`, `src/errors.mjs`, `index.mjs`
- Test: `tests/unit/delegate.test.mjs`, `tests/unit/agent-runtime.test.mjs`, `tests/unit/agent-service.test.mjs`

**Interfaces:**
- Consumes: Tasks 5–6.
- Produces:
  - `src/delegate.mjs`: `ASSIGNMENT_MAX_BYTES = 8192`, `delegationPrompt({ agent, task, assignment }): string`, `renderRoster(roster): string`, `createDelegationRegistry(table): { record(row), agentOf(childSessionId): string|undefined, load(): Promise<void> }`.
  - `Roster = { name, description, route: Route }[]`.
  - `createSpawner(ctx): { available(): boolean, start({ parent, cwd, label, route, prompt, signal }): Promise<{ childId: string, name: string }> }`.
  - Agent service: `roster(projectId): Promise<Roster>`, `resolveForDelegation(projectId, name): Promise<{ agent: AgentFile, route: Route }>`.
  - `createTools({ service, config, cwdOf, agents?, spawner?, registry? })` adds `roadmap_delegate` when `agents` and `spawner` are given.
  - Errors: `not-claimant` 403, `delegate-unavailable` 503, `invalid-delegation` 400.

- [ ] **Step 1: Register the error codes**

Append to `STATUS_BY_CODE`:

```js
  'not-claimant': 403,
  'delegate-unavailable': 503,
  'invalid-delegation': 400,
```

- [ ] **Step 2: Write the failing tests for prompt, roster and registry**

Create `tests/unit/delegate.test.mjs`:

```js
/** Delegation to project agents (spec 2026-11-28-agent-directory §5). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resolveConfig } from '../../src/config.mjs'
import { createDelegationRegistry, delegationPrompt, renderRoster } from '../../src/delegate.mjs'
import { fail } from '../../src/errors.mjs'
import { agentTables, memoryTable } from '../../src/store.mjs'
import { createTools } from '../../src/tools.mjs'

const AGENT = { name: 'reviewer', description: 'Reviews diffs.', body: 'You review code.', extra: [], hash: 'h', error: null }
const ROUTE = { provider: 'omni', model: 'codex' }

test('delegationPrompt puts instructions first, then the task, then the assignment', () => {
  const prompt = delegationPrompt({ agent: AGENT, task: { id: 'M1.1', title: 'CI setup' }, assignment: 'Review src/ci.mjs.' })
  assert.ok(prompt.startsWith('You review code.\n'))
  assert.ok(prompt.indexOf('roadmap task M1.1: CI setup') > prompt.indexOf('You review code.'))
  assert.ok(prompt.endsWith('Review src/ci.mjs.'))
  assert.match(prompt, /Do not claim, submit, block or release roadmap tasks/)
})

test('renderRoster lists ready agents with their model, or says there are none', () => {
  assert.equal(renderRoster([{ name: 'reviewer', description: 'Reviews diffs.', route: { provider: 'omni', model: 'claude', reasoningEffort: 'high' } }]),
    'Project agents — delegate with roadmap_delegate; keep coordinating, review gating and roadmap_submit yourself:\n- reviewer — Reviews diffs. (omni/claude (high))')
  assert.match(renderRoster([]), /^No project agent is ready for delegation/)
})

test('the registry records delegations and loads them lazily on the first lookup', async () => {
  const tables = agentTables({ mappings: memoryTable(), delegations: memoryTable() })
  await tables.putDelegation({ projectId: 'p1', taskId: 'M1.1', agent: 'qa', parentSessionId: 's1', childSessionId: 'old', childName: 'agent-1', ...ROUTE, at: 1 })
  let lists = 0
  const registry = createDelegationRegistry({ ...tables, listDelegations: async () => { lists += 1; return tables.listDelegations() } })
  assert.equal(lists, 0, 'creating the registry reads nothing')
  assert.equal(registry.agentOf('old'), undefined, 'the first lookup starts the load')
  await registry.load()
  assert.equal(registry.agentOf('old'), 'qa')
  await registry.record({ projectId: 'p1', taskId: 'M1.1', agent: 'reviewer', parentSessionId: 's1', childSessionId: 'new', childName: 'agent-2', ...ROUTE, at: 2 })
  assert.equal(registry.agentOf('new'), 'reviewer')
  assert.equal(lists, 1)
})

/* ── the tool ────────────────────────────────────────────────────────────── */

const TASK = { id: 'M1.1', title: 'CI setup', status: 'in_progress', claim: { sessionId: 's1', worktree: '/wt', branch: 'task/m1-1' } }
const VIEW = { project: { projectId: 'p1' }, milestones: [{ id: 'M1', tasks: [TASK] }], removedTasks: [] }

function harness({ own = ['M1.1', 'M1.1'], resolve, spawnerAvailable = true, record } = {}) {
  const calls = { status: 0, note: [], start: [], record: [] }
  const owned = [...own]
  const service = {
    status: async () => {
      calls.status += 1
      return { view: VIEW, ownTaskId: owned.length > 1 ? owned.shift() : owned[0], claimable: [], milestoneId: null }
    },
    note: async (op) => { calls.note.push(op) },
  }
  const agents = {
    resolveForDelegation: resolve ?? (async (projectId, name) => {
      if (name !== 'reviewer') throw fail('agent-not-found', `No project agent named "${name}" in .agent/agents.`)
      return { agent: AGENT, route: ROUTE }
    }),
    roster: async () => [{ name: 'reviewer', description: 'Reviews diffs.', route: ROUTE }],
  }
  const spawner = {
    available: () => spawnerAvailable,
    start: async (spec) => { calls.start.push(spec); return { childId: 'child-1', name: 'agent-1' } },
  }
  const registry = { record: record ?? (async (row) => { calls.record.push(row) }), agentOf: () => undefined }
  const tools = createTools({ service, config: resolveConfig(), cwdOf: () => '/wt', agents, spawner, registry })
  const tool = tools.find(entry => entry.name === 'roadmap_delegate')
  const parent = { session: { header: { id: 's1' } } }
  const signal = new AbortController().signal
  return { tool, calls, parent, run: args => tool.execute(args, { agent: parent, signal }), signal }
}

test('roadmap_delegate starts the mapped agent under the caller in the task worktree and records it', async () => {
  const h = harness()
  const text = await h.run({ agent: 'reviewer', assignment: 'Review src/ci.mjs.' })
  assert.match(text, /^Started reviewer as subagent agent-1 on omni\/codex in \/wt\./)
  assert.equal(h.calls.start.length, 1)
  const [spec] = h.calls.start
  assert.equal(spec.parent, h.parent)
  assert.deepEqual([spec.cwd, spec.label, spec.route, spec.signal], ['/wt', 'reviewer', ROUTE, h.signal])
  assert.match(spec.prompt, /Review src\/ci\.mjs\./)
  assert.deepEqual(h.calls.record.map(row => [row.taskId, row.agent, row.childSessionId, row.childName, row.provider, row.model]), [['M1.1', 'reviewer', 'child-1', 'agent-1', 'omni', 'codex']])
  assert.deepEqual(h.calls.note.map(op => [op.sessionId, op.taskId, op.text]), [['s1', 'M1.1', 'Delegated to reviewer on omni/codex as agent-1.']])
})

test('roadmap_delegate refuses without a claim, or when the claim ends before activation', async () => {
  const none = harness({ own: [null] })
  assert.match(await none.run({ agent: 'reviewer', assignment: 'x' }), /^Error not-claimant:/)
  const ended = harness({ own: ['M1.1', null] })
  assert.match(await ended.run({ agent: 'reviewer', assignment: 'x' }), /^Error not-claimant: The claim on M1\.1 ended/)
  assert.equal(ended.calls.start.length, 0)
})

test('roadmap_delegate refusals list the ready agents', async () => {
  const h = harness()
  const text = await h.run({ agent: 'nobody', assignment: 'x' })
  assert.match(text, /^Error agent-not-found:/)
  assert.match(text, /- reviewer — Reviews diffs\. \(omni\/codex\)/)
  const unassigned = harness({ resolve: async () => { throw fail('model-not-assigned', 'Agent qa has no model yet; a human maps it on the board.') } })
  assert.match(await unassigned.run({ agent: 'qa', assignment: 'x' }), /^Error model-not-assigned:[\s\S]*- reviewer/)
  assert.equal(unassigned.calls.start.length, 0)
})

test('roadmap_delegate validates its arguments and the spawner', async () => {
  const h = harness()
  assert.match(await h.run({ assignment: 'x' }), /^Error invalid-delegation:/)
  assert.match(await h.run({ agent: 'reviewer' }), /^Error invalid-delegation:/)
  assert.match(await h.run({ agent: 'reviewer', assignment: 'x'.repeat(8 * 1024 + 1) }), /^Error invalid-delegation:.*8192 bytes/)
  const off = harness({ spawnerAvailable: false })
  assert.match(await off.run({ agent: 'reviewer', assignment: 'x' }), /^Error delegate-unavailable:/)
  assert.equal(off.calls.status, 0)
})

test('a failed record still reports the started subagent, with a warning', async () => {
  const h = harness({ record: async () => { throw new Error('disk full') } })
  const text = await h.run({ agent: 'reviewer', assignment: 'x' })
  assert.match(text, /^Started reviewer as subagent agent-1/)
  assert.match(text, /Warning: the delegation could not be recorded/)
})

test('roadmap_delegate is only registered with agents and a spawner', () => {
  const names = createTools({ service: {}, config: resolveConfig(), cwdOf: () => '/wt' }).map(tool => tool.name)
  assert.equal(names.includes('roadmap_delegate'), false)
})
```

- [ ] **Step 3: Run to verify they fail**

Run: `node --test tests/unit/delegate.test.mjs`
Expected: FAIL with `Cannot find module '…/src/delegate.mjs'`.

- [ ] **Step 4: Write `src/delegate.mjs`**

```js
/**
 * Delegation to project agents (docs/superpowers/specs/2026-11-28-agent-directory-design.md §5):
 * the child prompt, the roster the main agent reads, and the registry of
 * subagents the board started (to tell them apart from ad hoc ones).
 *
 * @typedef {import('./agent-runtime.mjs').Route} Route
 * @typedef {{ name: string, description: string, route: Route }[]} Roster
 */
import { routeText } from './agent-service.mjs'

export const ASSIGNMENT_MAX_BYTES = 8 * 1024
const ROSTER_DESCRIPTION_LIMIT = 200

/**
 * The subagent's first message: its instructions, then the task, then the assignment.
 * @param {{ agent: { name: string, body: string }, task: { id: string, title: string }, assignment: string }} input
 */
export function delegationPrompt({ agent, task, assignment }) {
  return [
    agent.body,
    '',
    '---',
    `You are the "${agent.name}" agent working on roadmap task ${task.id}: ${task.title}.`,
    'The main agent of the task assigned you the work below. Do only this work, then reply with your result.',
    'Do not claim, submit, block or release roadmap tasks; the main agent owns the task.',
    '',
    'Assignment:',
    assignment,
  ].join('\n')
}

/** @param {Roster} roster */
export function renderRoster(roster) {
  if (!Array.isArray(roster) || roster.length === 0) {
    return 'No project agent is ready for delegation; do the work yourself, or ask the human to add agents and map their models on the board.'
  }
  const line = (entry) => {
    const flat = String(entry.description).replace(/\s+/g, ' ').trim()
    const description = flat.length > ROSTER_DESCRIPTION_LIMIT ? `${flat.slice(0, ROSTER_DESCRIPTION_LIMIT - 1)}…` : flat
    return `- ${entry.name} — ${description} (${routeText(entry.route)})`
  }
  return ['Project agents — delegate with roadmap_delegate; keep coordinating, review gating and roadmap_submit yourself:', ...roster.map(line)].join('\n')
}

/**
 * Subagents started through roadmap_delegate, by child session. Loaded on the
 * first lookup, so a board load that shows no subagent never opens storage.
 * @param {{ listDelegations: () => Promise<any[]>, putDelegation: (row: any) => Promise<void> }} table
 */
export function createDelegationRegistry(table) {
  /** @type {Map<string, any>} */
  const byChild = new Map()
  /** @type {Promise<void> | null} */
  let loading = null
  let loaded = false
  const load = () => {
    loading ??= table.listDelegations().then((rows) => {
      for (const row of rows) if (!byChild.has(row.childSessionId)) byChild.set(row.childSessionId, row)
      loaded = true
    }, (error) => {
      loading = null
      throw error
    })
    return loading
  }
  return {
    /** Persist, then remember. */
    async record(row) {
      await table.putDelegation(row)
      byChild.set(row.childSessionId, row)
    },
    /** @param {string} childSessionId @returns {string|undefined} the agent name, once loaded */
    agentOf(childSessionId) {
      if (!loaded) load().catch(() => {})
      return byChild.get(childSessionId)?.agent
    },
    load,
  }
}
```

- [ ] **Step 5: Add the tool to `src/tools.mjs`**

1. Imports:

```js
import { RoadmapError, fail } from './errors.mjs'
import { ASSIGNMENT_MAX_BYTES, delegationPrompt, renderRoster } from './delegate.mjs'
import { routeText } from './agent-service.mjs'
```

2. Change the signature and JSDoc of `createTools`:

```js
 * @param {any} [options.agents] agent service (roster, resolveForDelegation)
 * @param {{ available: () => boolean, start: (spec: any) => Promise<{ childId: string, name: string }> } | null} [options.spawner]
 * @param {{ record: (row: any) => Promise<void> } | null} [options.registry]
 * @returns {ToolDefinition[]}
 */
export function createTools({ service, config, cwdOf, agents = null, spawner = null, registry = null }) {
```

3. Inside `createTools`, after `const output = {…}`, add:

```js
  /** Codes whose refusal lists the ready agents, so the model can pick another. */
  const ROSTER_CODES = new Set(['agent-not-found', 'agent-invalid', 'model-not-assigned', 'model-unavailable'])

  /** The roster as text; never throws. @param {string} projectId */
  const rosterText = async (projectId) => {
    if (agents === null || typeof agents.roster !== 'function') return ''
    try {
      return renderRoster(await agents.roster(projectId))
    } catch (error) {
      return `Project agents could not be read (${renderError(error)}); do the work yourself or ask the human.`
    }
  }

  const delegateTool = {
    name: 'roadmap_delegate',
    description:
      'Delegate one part of your claimed task to a project agent. The agent runs as your subagent in the task worktree, '
      + 'on the model a human mapped to it on the board, and its result comes back to you. '
      + 'Pick the agent from the roster in roadmap_status and write a self-contained assignment. '
      + 'You keep the claim: coordinate, gate code review and QA, and call roadmap_submit yourself.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['agent', 'assignment'],
      properties: {
        agent: { type: 'string', description: 'Project agent name from the roster, such as "reviewer".' },
        assignment: { type: 'string', description: 'What this agent must do and return; it sees nothing else of your conversation. At most 8 KB.' },
      },
    },
    output,
    presentCall: (args) => `Delegate to ${String(args?.agent ?? '')}`,
    async execute(args, exec) {
      return run(exec, async ({ sessionId, cwd }) => {
        const name = typeof args?.agent === 'string' ? args.agent.trim() : ''
        const assignment = typeof args?.assignment === 'string' ? args.assignment.trim() : ''
        if (name === '') throw fail('invalid-delegation', '"agent" is required: a name from the roster in roadmap_status.')
        if (assignment === '') throw fail('invalid-delegation', '"assignment" is required.')
        if (Buffer.byteLength(assignment, 'utf8') > ASSIGNMENT_MAX_BYTES) {
          throw fail('invalid-delegation', `"assignment" is longer than ${ASSIGNMENT_MAX_BYTES} bytes; split the work.`)
        }
        if (spawner?.available?.() !== true) throw fail('delegate-unavailable', 'DSH subagents (the spawn provider) are not available on this Host.')

        const first = await service.status({ sessionId, cwd })
        const taskId = first.ownTaskId
        if (taskId === null) throw fail('not-claimant', 'This session holds no active task claim. Only the main agent of a claimed task delegates.')
        const projectId = first.view.project.projectId
        const task = findTask(first.view, taskId)
        let resolved
        try {
          resolved = await agents.resolveForDelegation(projectId, name)
        } catch (error) {
          if (error instanceof RoadmapError && ROSTER_CODES.has(error.code)) {
            throw new RoadmapError(error.code, `${error.message}\n\n${await rosterText(projectId)}`, error.status)
          }
          throw error
        }
        const worktree = typeof task?.claim?.worktree === 'string' && task.claim.worktree !== '' ? task.claim.worktree : cwd

        // The claim is checked again right before activation (spec §5).
        const again = await service.status({ sessionId, cwd })
        if (again.ownTaskId !== taskId) throw fail('not-claimant', `The claim on ${taskId} ended; nothing was started.`)

        const started = await spawner.start({
          parent: exec.agent,
          cwd: worktree,
          label: resolved.agent.name,
          route: resolved.route,
          prompt: delegationPrompt({ agent: resolved.agent, task: { id: taskId, title: task?.title ?? taskId }, assignment }),
          signal: exec.signal,
        })
        const route = resolved.route
        let recorded = true
        try {
          await registry?.record({
            projectId, taskId, agent: resolved.agent.name, parentSessionId: sessionId,
            childSessionId: started.childId, childName: started.name, ...route, at: Date.now(),
          })
          await service.note({ sessionId, cwd, taskId, text: `Delegated to ${resolved.agent.name} on ${routeText(route)} as ${started.name}.` })
        } catch {
          recorded = false
        }
        return [
          `Started ${resolved.agent.name} as subagent ${started.name} on ${routeText(route)} in ${worktree}.`,
          'Its result comes back to you when it finishes. Keep coordinating, reviewing and submitting the task yourself.',
          ...(recorded ? [] : ['Warning: the delegation could not be recorded on the board timeline.']),
        ].join('\n')
      })
    },
  }
```

4. Change the final `return [ … ]` of `createTools` so the array ends with:

```js
    ...(agents !== null && spawner !== null ? [delegateTool] : []),
  ]
```

(The existing six tool objects stay as they are; only the closing of the array changes.)

- [ ] **Step 6: Add `roster` and `resolveForDelegation` to the agent service**

In `src/agent-service.mjs`, add to `api` (after `setModel`):

```js
    /** Ready agents for the main agent. @param {string} projectId @returns {Promise<import('./delegate.mjs').Roster>} */
    async roster(projectId) {
      return (await api.list(projectId))
        .filter(agent => agent.status === 'ready' && agent.route !== undefined)
        .map(agent => ({ name: agent.name, description: agent.description, route: agent.route }))
    },

    /**
     * The agent and its route, checked now. Refuses rather than falling back.
     * @param {string} projectId @param {string} name
     */
    async resolveForDelegation(projectId, name) {
      const agent = files.nameError(name) === null ? await files.readAgent(await root(projectId), name) : null
      if (agent === null) throw fail('agent-not-found', `No project agent named "${String(name)}" in .agent/agents.`)
      if (agent.error !== null) throw fail('agent-invalid', `.agent/agents/${agent.name}.md is invalid: ${agent.error}`)
      const view = await presentOne(projectId, agent)
      if (view.status === 'not-assigned') throw fail('model-not-assigned', `Agent ${agent.name} has no model yet; a human maps it on the board.`)
      if (view.status !== 'ready' || view.route === undefined) throw fail('model-unavailable', `Agent ${agent.name} cannot run: ${view.reason}.`)
      return { agent, route: view.route }
    },
```

Append to `tests/unit/agent-service.test.mjs`:

```js
test('roster lists ready agents; resolveForDelegation refuses unknown, unassigned and unavailable agents', async () => {
  const { agents, models } = await mapped()
  await agents.create('p1', { name: 'qa', description: 'Checks.', body: 'Check.' })
  await agents.setModel('p1', 'reviewer', { selection: { kind: 'route', provider: 'omni', model: 'codex' } })
  assert.deepEqual(await agents.roster('p1'), [{ name: 'reviewer', description: 'Reviews diffs.', route: { provider: 'omni', model: 'codex' } }])
  assert.deepEqual((await agents.resolveForDelegation('p1', 'reviewer')).route, { provider: 'omni', model: 'codex' })
  await assert.rejects(agents.resolveForDelegation('p1', 'nobody'), code('agent-not-found'))
  await assert.rejects(agents.resolveForDelegation('p1', '../x'), code('agent-not-found'))
  await assert.rejects(agents.resolveForDelegation('p1', 'qa'), code('model-not-assigned'))
  models.state.refuse.set('omni/codex', 'quota exhausted')
  await assert.rejects(agents.resolveForDelegation('p1', 'reviewer'), error => code('model-unavailable')(error) && /quota exhausted/.test(error.message))
})
```

- [ ] **Step 7: Add the spawner**

Append to `src/agent-runtime.mjs`:

```js
/**
 * Start a local DSH subagent under the exact live parent (spec §5).
 * @param {{ get?: (name: string) => any }} ctx
 */
export function createSpawner(ctx) {
  const subagents = () => ctx.get?.('subagents')
  return {
    available: () => typeof subagents()?.startActivation === 'function' && subagents()?.getProvider?.('spawn') !== undefined,
    /**
     * @param {{ parent: any, cwd: string, label: string, route: Route, prompt: string, signal: AbortSignal }} spec
     * @returns {Promise<{ childId: string, name: string }>}
     */
    async start({ parent, cwd, label, route, prompt, signal }) {
      const runtime = subagents()
      const maxDepth = runtime.resolveMaxDepth?.()
      const started = await runtime.startActivation({
        provider: 'spawn',
        label,
        parent,
        cwd,
        prompt: [{ type: 'text', text: prompt }],
        agentOptions: { provider: route.provider, model: route.model, ...(nonBlank(route.reasoningEffort) ? { reasoningEffort: route.reasoningEffort } : {}) },
        ...(maxDepth === undefined ? {} : { maxDepth }),
        signal,
        delivery: 'parent',
      })
      return { childId: String(started.childId), name: String(started.name) }
    },
  }
}
```

Append to `tests/unit/agent-runtime.test.mjs` (import `createSpawner`):

```js
test('the spawner starts a spawn-provider child with the mapped route and parent delivery', async () => {
  const specs = []
  const subagents = {
    getProvider: name => (name === 'spawn' ? {} : undefined),
    resolveMaxDepth: () => 1,
    startActivation: async (spec) => { specs.push(spec); return { childId: 'c1', name: 'agent-1' } },
  }
  const spawner = createSpawner({ get: name => (name === 'subagents' ? subagents : undefined) })
  assert.equal(spawner.available(), true)
  const parent = { id: 'parent' }
  const signal = new AbortController().signal
  assert.deepEqual(await spawner.start({ parent, cwd: '/wt', label: 'reviewer', route: { provider: 'omni', model: 'claude', reasoningEffort: 'high' }, prompt: 'Do it.', signal }), { childId: 'c1', name: 'agent-1' })
  assert.deepEqual(specs, [{
    provider: 'spawn', label: 'reviewer', parent, cwd: '/wt',
    prompt: [{ type: 'text', text: 'Do it.' }],
    agentOptions: { provider: 'omni', model: 'claude', reasoningEffort: 'high' },
    maxDepth: 1, signal, delivery: 'parent',
  }])
  assert.equal(createSpawner({ get: () => ({ startActivation() {}, getProvider: () => undefined }) }).available(), false)
})
```

- [ ] **Step 8: Wire it in `index.mjs`**

1. Import `createSpawner` from `./src/agent-runtime.mjs` and `createDelegationRegistry` from `./src/delegate.mjs` (add `import('./src/delegate.mjs')` to the `Promise.all`).
2. After the agent service:

```js
    // Subagents the board starts (M7.3); loaded on first lookup.
    const registry = store.agents ? createDelegationRegistry(store.agents) : null
    host.registry = registry
```

3. In the `whenAvailable(ctx, ['tools'], …)` callback:

```js
      for (const def of createTools({ service, config, cwdOf, agents, spawner: createSpawner(ctx), registry })) {
```

- [ ] **Step 9: Run the full suite and commit**

Run: `npm run check && npm test`
Expected: PASS. If `tests/host/boot.test.mjs` pins the tool list, add `roadmap_delegate` to it.

```bash
git add src/delegate.mjs src/agent-runtime.mjs src/agent-service.mjs src/tools.mjs src/errors.mjs index.mjs tests/unit/delegate.test.mjs tests/unit/agent-runtime.test.mjs tests/unit/agent-service.test.mjs tests/host/boot.test.mjs
git commit -m "feat(tools): roadmap_delegate starts mapped project agents as subagents"
```

### Task 9: Roster in the kickoff, `roadmap_status` and `roadmap_claim`

**Files:**
- Modify: `src/start.mjs`, `src/tools.mjs`, `index.mjs`
- Modify: `README.md`, `SPEC.md`, `CONTRACTS.md`
- Test: `tests/unit/start.test.mjs`, `tests/unit/delegate.test.mjs`

**Interfaces:**
- Consumes: Task 8 `renderRoster`, agent service `roster`.
- Produces: `kickoffMessage(task, feedback, agentsText?)`; `createStarter({ …, roster? })` with `roster(projectId): Promise<Roster>`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/start.test.mjs` (import `kickoffMessage` if not imported yet):

```js
test('the kickoff carries the agent roster before the AGENTS.md rule', () => {
  const task = { id: 'M1.1', title: 'CI', description: 'd', doneWhen: 'w' }
  const text = kickoffMessage(task, [], 'Project agents — delegate with roadmap_delegate; …\n- reviewer — Reviews diffs. (omni/codex)')
  const lines = text.split('\n')
  assert.ok(lines.indexOf('- reviewer — Reviews diffs. (omni/codex)') < lines.findIndex(line => line.startsWith('Follow AGENTS.md')))
  assert.equal(kickoffMessage(task, []).includes('Project agents'), false, 'no roster without a roster source')
})
```

Append to `tests/unit/delegate.test.mjs`:

```js
test('roadmap_status and roadmap_claim append the roster while the session holds a claim', async () => {
  const h = harness()
  const tools = createTools({
    service: {
      status: async () => ({ view: { ...VIEW, title: 'Demo', errors: [], milestones: [{ id: 'M1', title: 'F', progress: { done: 0, total: 1 }, tasks: [{ ...TASK, depends: [], description: null, doneWhen: null, timeline: [] }] }] }, ownTaskId: 'M1.1', claimable: [], milestoneId: null }),
    },
    config: resolveConfig(),
    cwdOf: () => '/wt',
    agents: { roster: async () => [{ name: 'reviewer', description: 'Reviews diffs.', route: ROUTE }] },
    spawner: null,
  })
  const status = tools.find(tool => tool.name === 'roadmap_status')
  const text = await status.execute({}, { agent: h.parent, signal: h.signal })
  assert.match(text, /Project agents — delegate with roadmap_delegate[\s\S]*- reviewer — Reviews diffs\. \(omni\/codex\)$/)
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/unit/start.test.mjs tests/unit/delegate.test.mjs`
Expected: FAIL; the roster lines are missing.

- [ ] **Step 3: Kickoff with the roster**

In `src/start.mjs`:

1. Import `renderRoster` from `./delegate.mjs`.
2. Replace `kickoffMessage` with:

```js
/**
 * The kickoff sent to the session after a successful claim. Earlier review
 * feedback (from `service.claim`) is listed so a re-claimed task is not blind
 * to it, as `roadmap_claim` does. `agentsText` is the project agent roster
 * (M7.3), placed before the closing rule.
 * @param {{ id: string, title: string, description?: string|null, doneWhen?: string|null }} task
 * @param {string[]} [feedback]
 * @param {string|null} [agentsText]
 */
export function kickoffMessage(task, feedback = [], agentsText = null) {
  const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : '—')
  const items = Array.isArray(feedback) ? feedback : []
  return [
    `Work on roadmap task ${task.id}: ${task.title} (claimed for this session).`,
    `Description: ${text(task.description)}`,
    `Done when: ${text(task.doneWhen)}`,
    ...(items.length > 0
      ? [`Earlier review feedback on this task (${items.length}) — address all of it:`, ...items.map(feedbackItem)]
      : []),
    ...(typeof agentsText === 'string' && agentsText !== '' ? [agentsText] : []),
    'Follow AGENTS.md: code → code review → QA loop; call roadmap_submit only after QA approves. Record each gate with roadmap_note.',
  ].join('\n')
}
```

3. `createStarter({ service, git, sessions, gitOptions = {}, roster })`; pass `projectId` to `deliver` in both branches (`deliver(sessionId, task, feedback, projectId)` and `deliver(newSession, task, feedback, projectId)`), and replace `deliver` with:

```js
  /** The roster as kickoff text; a failure is said, never fatal to the kickoff. @param {string} projectId */
  async function agentsTextFor(projectId) {
    if (typeof roster !== 'function') return null
    try {
      return renderRoster(await roster(projectId))
    } catch (error) {
      return `Project agents could not be read (${String(error?.code ?? error?.message ?? error)}); do the work yourself or ask the human.`
    }
  }

  /** @param {string} id @param {any} task @param {unknown} feedback earlier review feedback from the claim @param {string} projectId */
  async function deliver(id, task, feedback, projectId) {
    try {
      const message = kickoffMessage(task, Array.isArray(feedback) ? feedback : [], await agentsTextFor(projectId))
      const result = await sessions.deliver(id, message)
      return result?.ok === true ? { ok: true } : { ok: false, code: String(result?.code ?? 'unknown') }
    } catch (error) {
      return { ok: false, code: String(error?.code ?? error?.message ?? 'delivery-error') }
    }
  }
```

4. In `index.mjs`, pass `roster: projectId => agents.roster(projectId)` to `createStarter`.

- [ ] **Step 4: Roster in `roadmap_status` and `roadmap_claim`**

In `src/tools.mjs`:

`roadmap_status` `execute` body becomes:

```js
          const result = await service.status({ sessionId, cwd, milestoneId: args?.milestone_id })
          if (result.ownTaskId === null) return renderStatus(result)
          const roster = await rosterText(result.view.project.projectId)
          if (roster === '') return renderStatus(result)
          // Keep the roster whole: the board text gives way first.
          return `${clampText(renderStatus(result), Math.max(500, max - roster.length - 2))}\n\n${roster}`
```

`roadmap_claim` `execute` body becomes:

```js
          const result = await service.claim({ sessionId, cwd, taskId: requireString(args?.task_id, 'task_id') })
          const roster = await rosterText(result.view.project.projectId)
          return roster === '' ? renderClaim(result) : `${clampText(renderClaim(result), Math.max(500, max - roster.length - 2))}\n\n${roster}`
```

- [ ] **Step 5: Run the tests**

Run: `npm run check && npm test`
Expected: PASS.

- [ ] **Step 6: Document**

- `README.md` → `## Agent tools`: add `roadmap_delegate(agent, assignment)`; `## Project agents`: the main agent of a task receives the roster in its kickoff and in `roadmap_status`/`roadmap_claim`, delegates with `roadmap_delegate`, and keeps the claim; only delegations through `roadmap_delegate` use the mapped model — DSH's own `subagent`, `subagent_fork` and `workflow` stay available and choose their own route.
- `SPEC.md` §6: add `roadmap_delegate` with its arguments, errors (`not-claimant`, `invalid-delegation`, `agent-not-found`, `agent-invalid`, `model-not-assigned`, `model-unavailable`, `delegate-unavailable`), the recheck before activation, and the timeline note.
- `CONTRACTS.md`: add `src/delegate.mjs` and `src/agent-runtime.mjs` exports.

- [ ] **Step 7: Commit**

```bash
git add src/start.mjs src/tools.mjs index.mjs README.md SPEC.md CONTRACTS.md tests/unit/start.test.mjs tests/unit/delegate.test.mjs
git commit -m "feat: give the main agent the agent roster in kickoff, status and claim"
```

### Task 10: Delegated and ad hoc labels on the activity tree

**Precondition:** M1.2's activity tree is on `main` (`src/activity.mjs`, `withActivity`, and `AgentRow` in `client.js`). Check with `git ls-tree main src/activity.mjs`. If it is absent, **stop**: record a `roadmap_note`, call `roadmap_block` with "M7.3 card labels need M1.2 (`task/m1-2-agent-activity-on-task-cards`) merged into main", and wait for the human. Do not merge it yourself.

**Files:**
- Modify: `src/delegate.mjs`, `index.mjs`, `client.js`, `locale/en.json`, `locale/vi.json`
- Test: `tests/unit/delegate.test.mjs`, `tests/unit/client.test.mjs`

**Interfaces:**
- Consumes: M1.2 `Activity = { sessionId, name, provider?, model?, effort?, preset?, state, children: Activity[] }`, Task 8 registry.
- Produces: `markDelegated(activity, agentOf): Activity` — every non-root node gets `delegated: boolean` and, when delegated, `agent`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/delegate.test.mjs` (import `markDelegated`):

```js
test('markDelegated marks children started through roadmap_delegate; the root is untouched', () => {
  const tree = { sessionId: 's1', name: 'main', state: 'working', children: [
    { sessionId: 'c1', name: 'reviewer', state: 'working', children: [] },
    { sessionId: 'c2', name: 'explore', state: 'idle', children: [{ sessionId: 'c3', name: 'deep', state: 'idle', children: [] }] },
  ] }
  const marked = markDelegated(tree, id => (id === 'c1' ? 'reviewer' : undefined))
  assert.equal('delegated' in marked, false)
  assert.deepEqual(marked.children.map(child => [child.sessionId, child.delegated, child.agent]), [['c1', true, 'reviewer'], ['c2', false, undefined]])
  assert.equal(marked.children[1].children[0].delegated, false)
  assert.equal(markDelegated(null, () => undefined), null)
})
```

Append to `tests/unit/client.test.mjs` a test that renders a claimed task whose `activity` has one child with `delegated: false` and one with `delegated: true`, through the same helper the M1.2 activity tests use, and asserts the text contains `ad hoc` exactly once (English) and `tự phát` (Vietnamese).

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/unit/delegate.test.mjs tests/unit/client.test.mjs`
Expected: FAIL; `markDelegated` is not exported and no `ad hoc` text renders.

- [ ] **Step 3: Implement `markDelegated`**

Append to `src/delegate.mjs`:

```js
/**
 * Label an activity tree: below the root, a node started through
 * roadmap_delegate gets `delegated: true` and its agent name; any other
 * subagent gets `delegated: false` (shown as "ad hoc").
 * @param {any} activity M1.2 activity tree, or null
 * @param {(childSessionId: string) => string|undefined} agentOf
 */
export function markDelegated(activity, agentOf) {
  if (activity === null || typeof activity !== 'object') return activity
  const visit = (node, isRoot) => {
    const agent = isRoot ? undefined : agentOf(String(node?.sessionId ?? ''))
    return {
      ...node,
      ...(isRoot ? {} : { delegated: agent !== undefined }),
      ...(agent === undefined ? {} : { agent }),
      children: Array.isArray(node?.children) ? node.children.map(child => visit(child, false)) : [],
    }
  }
  return visit(activity, true)
}
```

- [ ] **Step 4: Wire it into the activity decoration**

In `index.mjs`, where M1.2 wraps the service with `withActivity(service, tracker)`, pass a tracker whose `activityOf` is marked:

```js
      const labelled = registry === null ? tracker : {
        ...tracker,
        activityOf: (sessionId) => markDelegated(tracker.activityOf(sessionId), child => registry.agentOf(child)),
      }
```

and use `withActivity(service, labelled)` instead of `withActivity(service, tracker)`. Import `markDelegated` with the other `./src/delegate.mjs` exports.

- [ ] **Step 5: Show the label**

In `client.js`, in M1.2's `AgentRow`, render right after the name element:

```js
        node.delegated === false
          ? h('span', { className: 'rb-caption rb-agent-adhoc', title: t('activity.adHocHint') }, t('activity.adHoc'))
          : null,
```

Add to the CSS: `.rb-agent-adhoc{color:var(--dsw-alias-state-warn-primary)}`.

Copy (all four places):

```json
  "activity.adHoc": "ad hoc",
  "activity.adHocHint": "Started without roadmap_delegate; its model is not the board's mapping."
```

```json
  "activity.adHoc": "tự phát",
  "activity.adHocHint": "Được tạo không qua roadmap_delegate; model không theo mapping của board."
```

- [ ] **Step 6: Run the full suite and commit**

Run: `npm run check && npm test`
Expected: PASS.

```bash
git add src/delegate.mjs index.mjs client.js locale/en.json locale/vi.json tests/unit/delegate.test.mjs tests/unit/client.test.mjs
git commit -m "feat: label delegated and ad hoc subagents on task cards"
```

**M7.3 gate:** code review, then QA against M7.3's Done-when in the live GUI: Start a task (main agent on the DSH default model), the main agent delegates to two different mapped agents, each child runs in the task worktree on its mapped model, the card shows both with agent name and model; refusals for an unassigned, unavailable and unknown agent and for a session without a claim; the claim stays with the main agent. Evidence: GUI recording plus integration results with session IDs and model routes.

---

# M7.4 — Confirm `.agent` agents work in Codex and Claude Code

### Task 11: Generated Codex TOML

**Files:**
- Modify: `src/agents.mjs`, `src/agent-service.mjs`
- Test: `tests/unit/agents.test.mjs`, `tests/host/agents-fs.test.mjs`, `tests/unit/agent-service.test.mjs`

**Interfaces:**
- Produces: `CODEX_AGENTS_DIR = ['.agent', 'targets', 'codex', 'agents']`, `GENERATED_HEADER`, `tomlString(value)`, `renderCodexAgent(agent)`, `syncCodexAgents(root): Promise<{ written: string[], removed: string[], skipped: string[] }>`. Agent service create/update/remove sync the Codex copy; a sync failure adds `warning` to the answer instead of failing the save.

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/agents.test.mjs` (import `renderCodexAgent`, `tomlString`, `GENERATED_HEADER`):

```js
test('renderCodexAgent writes name, description and developer_instructions as TOML basic strings', () => {
  const agent = { name: 'reviewer', description: 'Says "hi" \\ there', body: 'Line 1\n\tLine 2 \u007f end' }
  const text = renderCodexAgent(agent)
  const lines = text.trimEnd().split('\n')
  assert.ok(lines[0].startsWith(GENERATED_HEADER))
  const values = Object.fromEntries(lines.slice(1).map(line => {
    const [, key, value] = /^(\w+) = (".*")$/.exec(line)
    return [key, JSON.parse(value.replace(/\\u007F/g, '\\u007f'))]
  }))
  assert.deepEqual(values, { name: agent.name, description: agent.description, developer_instructions: agent.body })
  assert.equal(/[\u0000-\u0008\u000a-\u001f\u007f]/.test(lines.slice(1).join('')), false, 'no raw control characters')
  assert.equal(tomlString('\u007f'), '"\\u007F"')
})
```

Append to `tests/host/agents-fs.test.mjs` (import `syncCodexAgents`, `GENERATED_HEADER`):

```js
test('syncCodexAgents writes generated TOML for valid agents and removes stale generated files only', async () => {
  const root = await project()
  await writeAgent(root, { ...REVIEWER, hash: null })
  const dir = path.join(root, '.agent/targets/codex/agents')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'gone.toml'), `${GENERATED_HEADER}gone.md\nname = "gone"\n`)
  await writeFile(path.join(dir, 'mine.toml'), 'name = "mine"\n')
  assert.deepEqual(await syncCodexAgents(root), { written: ['reviewer.toml'], removed: ['gone.toml'], skipped: [] })
  assert.match(await readFile(path.join(dir, 'reviewer.toml'), 'utf8'), /^developer_instructions = "Find bugs\."$/m)
  assert.deepEqual((await readdir(dir)).sort(), ['mine.toml', 'reviewer.toml'])
  assert.deepEqual(await syncCodexAgents(root), { written: [], removed: [], skipped: [] }, 'unchanged files are not rewritten')
  await writeFile(path.join(dir, 'reviewer.toml'), 'name = "hand written"\n')
  assert.deepEqual((await syncCodexAgents(root)).skipped, ['reviewer.toml'], 'a hand-written file is never overwritten')
})
```

Append to `tests/unit/agent-service.test.mjs` (import `readFile` from `node:fs/promises`):

```js
test('create, update and remove keep the Codex copy in step', async () => {
  const { root, agents } = await setup()
  const created = await agents.create('p1', REVIEWER)
  const file = path.join(root, '.agent/targets/codex/agents/reviewer.toml')
  assert.match(await readFile(file, 'utf8'), /^description = "Reviews diffs\."$/m)
  const updated = await agents.update('p1', 'reviewer', { description: 'Reviews.', body: 'Find bugs.', hash: created.hash })
  assert.match(await readFile(file, 'utf8'), /^description = "Reviews\."$/m)
  await agents.remove('p1', 'reviewer', { hash: updated.hash })
  await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' })
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/unit/agents.test.mjs tests/host/agents-fs.test.mjs tests/unit/agent-service.test.mjs`
Expected: FAIL; `renderCodexAgent` is not exported.

- [ ] **Step 3: Implement the Codex copy**

Append to `src/agents.mjs`:

```js
/* ── Codex copy (spec §7) ────────────────────────────────────────────────── */

export const CODEX_AGENTS_DIR = Object.freeze(['.agent', 'targets', 'codex', 'agents'])
export const GENERATED_HEADER = '# Generated by dsh-roadmap-board from .agent/agents/'

/**
 * A TOML basic string. JSON escapes are TOML escapes; DEL is the one raw
 * character TOML forbids that JSON leaves alone. Lone surrogates never get
 * here (fieldsError rejects them).
 * @param {string} value
 */
export const tomlString = value => JSON.stringify(String(value)).replace(/\u007f/g, '\\u007F')

/** Codex's custom agent file for one agent. @param {{ name: string, description: string, body: string }} agent */
export function renderCodexAgent({ name, description, body }) {
  return [
    `${GENERATED_HEADER}${name}.md. Edit that file or the board, not this one.`,
    `name = ${tomlString(name)}`,
    `description = ${tomlString(description)}`,
    `developer_instructions = ${tomlString(body)}`,
    '',
  ].join('\n')
}

/**
 * Bring `.agent/targets/codex/agents` in line with the valid agents: write
 * changed TOML, remove generated TOML whose source is gone or invalid. A TOML
 * file without the generated header is hand-written and never touched.
 * @param {string} root
 */
export async function syncCodexAgents(root) {
  const agents = (await listAgents(root)).filter(agent => agent.error === null)
  const dir = await projectDir(root, CODEX_AGENTS_DIR, { create: true })
  const wanted = new Map(agents.map(agent => [`${agent.name}.toml`, renderCodexAgent(agent)]))
  const written = []
  const removed = []
  const skipped = []
  for (const [fileName, text] of wanted) {
    const current = await readRegular(path.join(dir, fileName))
    const present = await lstatOrNull(path.join(dir, fileName))
    if (present !== null && (current === null || !current.startsWith(GENERATED_HEADER))) {
      skipped.push(fileName)
      continue
    }
    if (current === text) continue
    await atomicWrite(dir, fileName, text)
    written.push(fileName)
  }
  for (const fileName of (await fs.readdir(dir)).sort()) {
    if (!fileName.endsWith('.toml') || wanted.has(fileName)) continue
    const current = await readRegular(path.join(dir, fileName))
    if (current?.startsWith(GENERATED_HEADER)) {
      await fs.unlink(path.join(dir, fileName))
      removed.push(fileName)
    }
  }
  return { written, removed, skipped }
}
```

- [ ] **Step 4: Sync from the agent service**

In `src/agent-service.mjs`, add inside `createAgentService` (after `root`):

```js
  /**
   * Refresh the Codex copy after a change. The source file is already saved,
   * so a failure is a warning on the answer, not an error.
   * @template T @param {string} projectId @param {T} answer @returns {Promise<T & { warning?: string }>}
   */
  async function withCodexCopy(projectId, answer) {
    try {
      const { skipped } = await files.syncCodexAgents(await root(projectId))
      return skipped.length === 0 ? answer : { ...answer, warning: `Codex copy not updated for hand-written ${skipped.join(', ')} in .agent/targets/codex/agents.` }
    } catch (error) {
      return { ...answer, warning: `Codex copy not updated: ${String(error?.message ?? error)}` }
    }
  }
```

and wrap the three answers: in `create` and `update`, `return withCodexCopy(projectId, await presentOne(…))`; in `remove`, `return withCodexCopy(projectId, { removed: current.name })`.

- [ ] **Step 5: Run the full suite and commit**

Run: `npm run check && npm test`
Expected: PASS. Existing `deepEqual` assertions on a create/remove answer still hold, because `warning` is only added on failure.

```bash
git add src/agents.mjs src/agent-service.mjs tests/unit/agents.test.mjs tests/host/agents-fs.test.mjs tests/unit/agent-service.test.mjs
git commit -m "feat(agents): generate Codex agent TOML from .agent/agents"
```

### Task 12: Link action for Codex and Claude Code

**Files:**
- Modify: `src/agents.mjs`, `src/agent-service.mjs`, `src/api.mjs`, `src/errors.mjs`, `client.js`, `locale/en.json`, `locale/vi.json`, `README.md`, `SPEC.md`
- Test: `tests/host/agents-fs.test.mjs`, `tests/host/api.test.mjs`, `tests/unit/client.test.mjs`

**Interfaces:**
- Produces: `AGENT_LINKS` (the four links of spec §2), `planLinks(root): Promise<LinkState[]>`, `applyLinks(root): Promise<LinkState[]>`; `LinkState = { path, target, state: 'missing'|'linked'|'conflict', detail? }`. Agent service `links(projectId)`, `applyLinks(projectId)`. HTTP `GET|POST /projects/:projectId/agent-links` → `{ links }`. Error `link-conflict` 409 with `links`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/host/agents-fs.test.mjs` (import `applyLinks`, `planLinks`, `AGENT_LINKS`; and `readlink` from `node:fs/promises`):

```js
test('applyLinks creates the four relative links with real parent directories', async () => {
  const root = await project()
  await writeAgent(root, { ...REVIEWER, hash: null })
  assert.deepEqual((await planLinks(root)).map(link => link.state), ['missing', 'missing', 'missing', 'missing'])
  const links = await applyLinks(root)
  assert.deepEqual(links.map(link => link.state), ['linked', 'linked', 'linked', 'linked'])
  for (const link of AGENT_LINKS) {
    assert.equal(await readlink(path.join(root, link.path)), link.target)
    assert.ok((await lstat(path.dirname(path.join(root, link.path)))).isDirectory())
  }
  assert.match(await readFile(path.join(root, '.claude/agents/reviewer.md'), 'utf8'), /Find bugs/)
  assert.match(await readFile(path.join(root, '.codex/agents/reviewer.toml'), 'utf8'), /developer_instructions/)
  assert.ok((await lstat(path.join(root, '.agent/skills'))).isDirectory())
  assert.deepEqual((await applyLinks(root)).map(link => link.state), ['linked', 'linked', 'linked', 'linked'], 'idempotent')
})

test('an existing path stops the link action and nothing is changed', async () => {
  const root = await project()
  await mkdir(path.join(root, '.claude/agents'), { recursive: true })
  await writeFile(path.join(root, '.claude/agents/mine.md'), 'mine')
  await mkdir(path.join(root, '.agents'))
  await writeFile(path.join(root, '.agents/skills'), '../.agent/skills')
  await assert.rejects(applyLinks(root), error => error.code === 'link-conflict'
    && error.details.links.filter(link => link.state === 'conflict').map(link => link.path).join(',') === '.claude/agents,.agents/skills'
    && /core\.symlinks/.test(error.message))
  await assert.rejects(lstat(path.join(root, '.codex')), { code: 'ENOENT' })
  assert.equal(await readFile(path.join(root, '.claude/agents/mine.md'), 'utf8'), 'mine')
})
```

Append to `tests/host/api.test.mjs`:

```js
test('agent links: preview and apply through HTTP', async (t) => {
  const { origin } = await server({ agents: agentsFixture(t) })
  const preview = await request(origin, 'GET', '/projects/proj-a/agent-links')
  assert.deepEqual(preview.body.links.map(link => link.state), ['missing', 'missing', 'missing', 'missing'])
  const applied = await request(origin, 'POST', '/projects/proj-a/agent-links', {})
  assert.deepEqual([applied.status, applied.body.links.map(link => link.state)], [200, ['linked', 'linked', 'linked', 'linked']])
})
```

Append to `tests/unit/client.test.mjs`:

```js
test('the links preview lists every path with its state, and Create is enabled only without conflicts', () => {
  const t = translate(locales.en)
  const links = [
    { path: '.claude/agents', target: '../.agent/agents', state: 'missing' },
    { path: '.codex/agents', target: '../.agent/targets/codex/agents', state: 'linked' },
  ]
  const view = face.testHooks().agentLinks({ projectId: 'p1', t, initial: links })
  assert.match(textOf(view), /\.claude\/agents → \.\.\/\.agent\/agents/)
  assert.match(textOf(view), /will be created/)
  const create = walk(view).find(node => node.type === 'button' && textOf(node) === 'Create links')
  assert.equal(create.props.disabled, false)
  const blocked = face.testHooks().agentLinks({ projectId: 'p1', t, initial: [...links, { path: '.agents/skills', target: '../.agent/skills', state: 'conflict', detail: 'taken' }] })
  assert.match(textOf(blocked), /conflict: taken/)
  assert.equal(walk(blocked).find(node => node.type === 'button' && textOf(node) === 'Create links').props.disabled, true)
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test`
Expected: FAIL; `applyLinks` is not exported, the route answers 404, `agentLinks` is not a hook.

- [ ] **Step 3: Implement the links**

Add `'link-conflict': 409,` to `STATUS_BY_CODE`. Append to `src/agents.mjs`:

```js
/* ── links for Codex and Claude Code (spec §7) ───────────────────────────── */

export const SKILLS_DIR = Object.freeze(['.agent', 'skills'])
export const AGENT_LINKS = Object.freeze([
  Object.freeze({ path: '.claude/agents', target: '../.agent/agents' }),
  Object.freeze({ path: '.codex/agents', target: '../.agent/targets/codex/agents' }),
  Object.freeze({ path: '.agents/skills', target: '../.agent/skills' }),
  Object.freeze({ path: '.claude/skills', target: '../.agent/skills' }),
])
const SYMLINK_HINT = 'if this checkout stores links as plain files (git config core.symlinks false), enable symlinks and check the path out again'

/** @param {string} root @returns {Promise<{ path: string, target: string, state: 'missing'|'linked'|'conflict', detail?: string }[]>} */
export async function planLinks(root) {
  const base = await fs.realpath(root)
  const out = []
  for (const link of AGENT_LINKS) {
    const full = path.join(base, link.path)
    const parent = await lstatOrNull(path.dirname(full))
    if (parent !== null && !parent.isDirectory()) {
      out.push({ ...link, state: 'conflict', detail: `${path.dirname(link.path)} is not a real directory` })
      continue
    }
    const info = await lstatOrNull(full)
    if (info === null) out.push({ ...link, state: 'missing' })
    else if (info.isSymbolicLink() && (await fs.readlink(full)) === link.target) out.push({ ...link, state: 'linked' })
    else out.push({ ...link, state: 'conflict', detail: info.isFile() ? `${link.path} is a file; ${SYMLINK_HINT}` : `${link.path} already exists and is not this link` })
  }
  return out
}

/**
 * Create the missing links. Any conflict stops the action before anything is
 * changed; existing paths are never replaced.
 * @param {string} root
 */
export async function applyLinks(root) {
  const plan = await planLinks(root)
  const conflicts = plan.filter(link => link.state === 'conflict')
  if (conflicts.length > 0) {
    throw fail('link-conflict', `Nothing was changed: ${conflicts.map(link => `${link.path} (${link.detail})`).join('; ')}.`, { links: plan })
  }
  await projectDir(root, AGENTS_DIR, { create: true })
  await projectDir(root, SKILLS_DIR, { create: true })
  await syncCodexAgents(root)
  const base = await fs.realpath(root)
  for (const link of plan) {
    if (link.state !== 'missing') continue
    const full = path.join(base, link.path)
    await fs.mkdir(path.dirname(full)).catch(error => (error?.code === 'EEXIST' ? undefined : Promise.reject(error)))
    try {
      await fs.symlink(link.target, full)
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      throw fail('link-conflict', `${link.path} appeared while linking; review it and try again.`, { links: await planLinks(root) })
    }
  }
  return planLinks(root)
}
```

In `src/agent-service.mjs`, add to `api`:

```js
    /** @param {string} projectId */
    async links(projectId) {
      return files.planLinks(await root(projectId))
    },

    /** @param {string} projectId */
    applyLinks(projectId) {
      return serialize(String(projectId), async () => files.applyLinks(await root(projectId)))
    },
```

In `src/api.mjs`, before the `modelsRoute` block:

```js
    const linksRoute = /^\/projects\/([^/]+)\/agent-links$/.exec(rest)
    if (linksRoute !== null) {
      if (method !== 'GET' && method !== 'POST') return methodNotAllowed('GET, POST')
      if (agents === undefined || agents === null) throw fail('agents-unavailable', 'Project agents are not available on this Host.')
      const projectId = pathParam(linksRoute[1])
      if (method === 'GET') return sendJson(res, 200, { links: await agents.links(projectId) })
      await readBody(req)
      return sendJson(res, 200, { links: await agents.applyLinks(projectId) })
    }
```

- [ ] **Step 4: Add the board control**

In `client.js`, in the project agents block, add:

```js
    /** GET /projects/:id/agent-links: what the link action would do. */
    async function loadLinks(projectId) {
      const payload = await request(`/projects/${encodeURIComponent(projectId)}/agent-links`)
      return Array.isArray(payload?.links) ? payload.links : []
    }

    /** POST /projects/:id/agent-links: create the missing links. */
    async function applyLinksRequest(projectId) {
      const payload = await request(`/projects/${encodeURIComponent(projectId)}/agent-links`, { method: 'POST', body: {} })
      return Array.isArray(payload?.links) ? payload.links : []
    }

    const LINK_STATES = ['missing', 'linked', 'conflict']

    /** Preview, then create, the links that let Codex and Claude Code read `.agent/`. */
    function AgentLinks({ projectId, t, initial }) {
      const [links, setLinks] = useState(() => initial ?? null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const act = (work) => {
        setBusy(true)
        setError(null)
        return Promise.resolve().then(work).then((value) => {
          setBusy(false)
          setLinks(value)
        }, (failure) => {
          setBusy(false)
          setError(failure)
          if (Array.isArray(failure?.payload?.links)) setLinks(failure.payload.links)
        })
      }
      const list = Array.isArray(links) ? links : []
      const canApply = list.some(link => link.state === 'missing') && !list.some(link => link.state === 'conflict')
      return h('div', { className: 'rb-agent-links' },
        h('div', { className: 'rb-row rb-wrap' },
          h('h4', { className: 'rb-section-title' }, t('agents.links.title')),
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => act(() => loadLinks(projectId)) }, t('agents.links.preview')),
          links === null ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy || !canApply, onClick: () => act(() => applyLinksRequest(projectId)) }, t('agents.links.apply'))),
        h(AgentError, { error, t }),
        links === null ? null : h('ul', { className: 'rb-agent-dir' }, list.map(link => {
          const state = LINK_STATES.includes(link.state) ? link.state : 'conflict'
          return h('li', { key: link.path, className: 'rb-row rb-wrap' },
            h('span', { className: 'rb-mono' }, `${link.path} → ${link.target}`),
            h('span', { className: `rb-agent-status rb-agent-link-${state}` }, t(`agents.links.state.${state}`, { detail: String(link.detail ?? '') })))
        })))
    }
```

In `AgentsPanel`, render `open ? h(AgentLinks, { projectId, t }) : null` as the last child of the section. Add the hook `agentLinks: (props) => AgentLinks(props),` to `testHooks()`.

CSS: `.rb-agent-link-linked{color:var(--dsw-alias-state-success-primary)}` and `.rb-agent-link-conflict{color:var(--dsw-alias-state-error-primary)}`.

Copy, English:

```json
  "agents.links.title": "Codex and Claude Code",
  "agents.links.preview": "Link for Codex and Claude Code",
  "agents.links.apply": "Create links",
  "agents.links.state.missing": "will be created",
  "agents.links.state.linked": "linked",
  "agents.links.state.conflict": "conflict: {detail}",
  "error.link-conflict": "A link path is taken; nothing was changed."
```

Vietnamese:

```json
  "agents.links.title": "Codex và Claude Code",
  "agents.links.preview": "Liên kết cho Codex và Claude Code",
  "agents.links.apply": "Tạo liên kết",
  "agents.links.state.missing": "sẽ được tạo",
  "agents.links.state.linked": "đã liên kết",
  "agents.links.state.conflict": "xung đột: {detail}",
  "error.link-conflict": "Đường dẫn liên kết đã bị chiếm; không thay đổi gì."
```

The placeholder test compares en/vi key by key, so `{detail}` appears in both `agents.links.state.conflict` strings and nowhere else in the new keys.

- [ ] **Step 5: Document**

- `README.md` → `## Project agents`: **Link for Codex and Claude Code** previews and creates `.claude/agents`, `.codex/agents`, `.agents/skills`, `.claude/skills` as relative links into `.agent/`; Claude Code reads `.agent/agents/*.md` directly; Codex reads the TOML the board generates in `.agent/targets/codex/agents` (never edit it by hand); skills are linked as whole directories; MCP and hooks are not linked; commit the links to share them; on a checkout with `core.symlinks=false` the links are plain files and the action reports a conflict.
- `SPEC.md` §10.3: `GET|POST /projects/:projectId/agent-links` and `link-conflict` 409 (body carries `links`).

- [ ] **Step 6: Run the full suite and commit**

Run: `npm run check && npm test`
Expected: PASS.

```bash
git add src/agents.mjs src/agent-service.mjs src/api.mjs src/errors.mjs client.js locale/en.json locale/vi.json README.md SPEC.md tests/host/agents-fs.test.mjs tests/host/api.test.mjs tests/unit/client.test.mjs
git commit -m "feat(agents): link .agent for Codex and Claude Code"
```

**M7.4 gate:** code review, then QA against M7.4's Done-when. QA builds a disposable fixture repository under `/tmp`: one agent and one skill (`.agent/skills/<name>/SKILL.md`) created through the board, links created through the board, all committed, then a **fresh clone**. Without real credentials (the spike's method, 2026-11-28):

- **Claude Code 2.1.252:** from the clone's root, run `claude -p "noop" --output-format stream-json --verbose --max-turns 1` with no API key; the first `system/init` event must list the agent and the skill before the run stops on missing credentials.
- **Codex CLI 0.159.2:** from the clone's root, `codex debug prompt-input "noop"` must list the skill. For the agent, run `codex exec --ephemeral --json --sandbox read-only` with a custom model provider pointing at a loopback mock server (`-c` overrides) that answers HTTP 400; the captured request body must contain the agent's name. No real model is called.
- A conflicting existing path (for example a real `.claude/agents` directory) must stop the link action with `link-conflict` and leave it unchanged.

Evidence: the discovery output of both CLIs, the mock request excerpt, and the link action results.
