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
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import { fail } from '../../core/errors.mjs'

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
  const isFence = line => line.trimEnd() === '---'
  if (!isFence(lines[0])) return null
  const end = lines.findIndex((line, index) => index > 0 && isFence(line))
  if (end === -1) return null
  return { head: lines.slice(1, end), body: lines.slice(end + 1).join('\n') }
}

/** A double- or single-quoted YAML scalar, optionally followed by a comment; null when it is not one. */
function quotedValue(value) {
  const double = /^("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/.exec(value)
  if (double !== null) {
    try {
      const parsed = JSON.parse(double[1])
      return typeof parsed === 'string' ? parsed : null
    } catch {
      return null
    }
  }
  const single = /^'((?:[^']|'')*)'\s*(?:#.*)?$/.exec(value)
  return single === null ? null : single[1].replace(/''/g, "'")
}

/**
 * The value of `key:` from its first line and its indented continuation lines.
 * A plain scalar folds like YAML (lines joined by one space). Block and
 * multi-line quoted scalars are not supported: `value` is null and `shown` is
 * the folded text, so an editor can still show what the file said.
 * @param {string} first text after `key:` @param {string[]} more continuation lines
 * @returns {{ value: string|null, shown: string }}
 */
function scalarValue(first, more) {
  const head = first.trim()
  const rest = more.map(line => line.trim()).filter(line => line !== '')
  const folded = [head, ...rest].filter(part => part !== '').join(' ')
  if (head.startsWith('|') || head.startsWith('>')) return { value: null, shown: rest.join(' ') }
  if (head.startsWith('"') || head.startsWith("'")) {
    const value = rest.length === 0 ? quotedValue(head) : null
    return { value, shown: value ?? folded }
  }
  const value = [head, ...rest].map(part => part.replace(/(?:^|\s+)#.*$/, '').trim()).filter(part => part !== '').join(' ')
  return { value, shown: value }
}

/**
 * Parse one agent file. Never throws: a broken file comes back with `error`,
 * and still with the instructions and other frontmatter lines it could read,
 * so a human's fix through the board loses nothing.
 * @param {string} fileName e.g. `reviewer.md` @param {string} text @returns {AgentFile}
 */
export function parseAgentFile(fileName, text) {
  const source = String(text)
  const file = String(fileName)
  const expected = file.endsWith('.md') ? file.slice(0, -3) : file
  const invalid = (error, fields = {}) => ({ name: expected, description: '', body: '', extra: [], ...fields, hash: hashOf(source), error })
  const parts = splitFrontmatter(source)
  if (parts === null) {
    return invalid('missing frontmatter: the file must start with a "---" line and close it with another "---" line', { body: normalizeBody(source.replace(/^\uFEFF/, '')) })
  }
  /** @type {Record<'name'|'description', { value: string|null, shown: string }>} */
  const found = {}
  /** @type {string[]} */
  const extra = []
  const head = parts.head
  for (let index = 0; index < head.length; index += 1) {
    const match = /^(name|description):(.*)$/.exec(head[index])
    if (match === null) {
      extra.push(head[index])
      continue
    }
    // Indented lines after the key continue its value, and so do blank lines
    // between them (a blank line not followed by an indented one stays in extra).
    const more = []
    for (let next = index + 1; next < head.length; next += 1) {
      if (head[next].trim() === '') continue
      if (!/^[ \t]/.test(head[next])) break
      more.push(...head.slice(index + 1, next + 1))
      index = next
    }
    found[match[1]] = scalarValue(match[2], more)
  }
  const fields = { description: found.description?.value ?? found.description?.shown ?? '', body: normalizeBody(parts.body), extra }
  for (const key of ['name', 'description']) {
    if (found[key] !== undefined && found[key].value === null) return invalid(`${key} must be a single-line value`, fields)
  }
  const name = found.name?.value ?? undefined
  if (name === undefined || name === '') return invalid('name is missing', fields)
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

/** Text of a regular file, or null when missing, not a regular file, or above the size limit. */
export async function readRegular(file, maxBytes = FILE_MAX_BYTES) {
  const info = await lstatOrNull(file)
  if (info === null || !info.isFile() || info.size > maxBytes) return null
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
  // Not read at all: the board cannot show it, so it offers no edit or remove (hash null).
  if (info.size > FILE_MAX_BYTES) return broken(`file is larger than ${FILE_MAX_BYTES} bytes; edit it by hand`)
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
 * @param {(() => Promise<unknown>)} [beforeWrite] after input and conflict validation, before writing
 * @returns {Promise<AgentFile>}
 */
export async function writeAgent(root, { name, description, body, hash }, beforeWrite) {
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
  if (beforeWrite !== undefined) {
    await beforeWrite()
    const latest = await readEntry(dir, fileName)
    if (latest?.hash !== current?.hash) {
      throw fail('agent-conflict', `Agent ${name} changed on disk before saving; review it and try again.`, { agent: latest })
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

/* ── Generated Codex copy ─────────────────────────────────────────────────── */

export const CODEX_AGENTS_DIR = Object.freeze(['.agent', 'targets', 'codex', 'agents'])
export const GENERATED_HEADER = '# Generated by dsh-roadmap-board from .agent/agents/'

// Escape sequences can expand source characters to six bytes each. Allow for
// the duplicated name in the header and the fixed TOML/comment scaffolding.
const CODEX_FILE_MAX_BYTES = 6 * (BODY_MAX_BYTES + DESCRIPTION_MAX + 2 * NAME_MAX) + 1024

/** A TOML basic string. DEL is the control character left raw by JSON.stringify. */
export const tomlString = value => JSON.stringify(String(value)).replace(/\u007f/g, '\\u007F')

/** Codex's custom agent file for one validated agent. @param {{ name: string, description: string, body: string }} agent */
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
 * Refresh changed generated files, preserving hand-written files and links.
 * Remove generated TOML for agents whose Markdown is gone or invalid.
 * @param {string} root
 * @returns {Promise<{ written: string[], removed: string[], skipped: string[] }>}
 */
export async function syncCodexAgents(root) {
  const agents = (await listAgents(root)).filter(agent => agent.error === null)
  const dir = await projectDir(root, CODEX_AGENTS_DIR, { create: true })
  const wanted = new Map(agents.map(agent => [`${agent.name}.toml`, renderCodexAgent(agent)]))
  const written = []
  const removed = []
  const skipped = []
  for (const [fileName, text] of wanted) {
    const file = path.join(dir, fileName)
    const current = await readRegular(file, CODEX_FILE_MAX_BYTES)
    if (current === null ? await lstatOrNull(file) !== null : !current.startsWith(GENERATED_HEADER)) {
      skipped.push(fileName)
      continue
    }
    if (current === text) continue
    await atomicWrite(dir, fileName, text)
    written.push(fileName)
  }
  for (const fileName of (await fs.readdir(dir)).sort()) {
    if (!fileName.endsWith('.toml') || wanted.has(fileName)) continue
    const file = path.join(dir, fileName)
    const current = await readRegular(file, CODEX_FILE_MAX_BYTES)
    if (current?.startsWith(GENERATED_HEADER)) {
      await fs.unlink(file)
      removed.push(fileName)
    }
  }
  return { written, removed, skipped }
}

/* ── links for Codex and Claude Code (spec §7) ───────────────────────────── */

export const SKILLS_DIR = Object.freeze(['.agent', 'skills'])
export const AGENT_LINKS = Object.freeze([
  Object.freeze({ path: '.claude/agents', target: '../.agent/agents' }),
  Object.freeze({ path: '.codex/agents', target: '../.agent/targets/codex/agents' }),
  Object.freeze({ path: '.agents/skills', target: '../.agent/skills' }),
  Object.freeze({ path: '.claude/skills', target: '../.agent/skills' }),
])
const SYMLINK_HINT = 'if this checkout stores links as plain files (git config core.symlinks false), enable symlinks and check the path out again'

// Preflight all canonical target directories before creating any of them.
// Stop at the first missing segment; do not traverse files or symlinks.
const LINK_TARGET_DIRS = [AGENTS_DIR, CODEX_AGENTS_DIR, SKILLS_DIR, SKILLS_DIR]

/** @param {string} base @param {readonly string[]} parts */
async function targetConflict(base, parts) {
  let dir = base
  for (const part of parts) {
    dir = path.join(dir, part)
    const info = await lstatOrNull(dir)
    if (info === null) return null
    if (!info.isDirectory()) return `${path.relative(base, dir)} is not a real directory`
  }
  return null
}

/** @typedef {{ path: string, target: string, state: 'missing'|'linked'|'conflict', detail?: string }} LinkState */

/** @param {string} root @returns {Promise<LinkState[]>} */
export async function planLinks(root) {
  const base = await fs.realpath(root)
  const out = []
  for (const [index, link] of AGENT_LINKS.entries()) {
    const full = path.join(base, link.path)
    const parent = await lstatOrNull(path.dirname(full))
    if (parent !== null && !parent.isDirectory()) {
      out.push({ ...link, state: 'conflict', detail: `${path.dirname(link.path)} is not a real directory` })
      continue
    }
    const info = await lstatOrNull(full)
    if (info !== null && !(info.isSymbolicLink() && (await fs.readlink(full)) === link.target)) {
      out.push({ ...link, state: 'conflict', detail: info.isFile() ? `${link.path} is a file; ${SYMLINK_HINT}` : `${link.path} already exists and is not this link` })
      continue
    }
    const detail = await targetConflict(base, LINK_TARGET_DIRS[index])
    if (detail !== null) out.push({ ...link, state: 'conflict', detail })
    else out.push({ ...link, state: info === null ? 'missing' : 'linked' })
  }
  return out
}

/**
 * Create the missing links. Any conflict stops the action before anything is
 * changed; existing paths are never replaced.
 * @param {string} root
 */
export async function applyLinks(root) {
  const preview = await planLinks(root)
  const conflicts = preview.filter(link => link.state === 'conflict')
  if (conflicts.length > 0) {
    throw fail('link-conflict', `Nothing was changed: ${conflicts.map(link => `${link.path} (${link.detail})`).join('; ')}.`, { links: preview })
  }
  await projectDir(root, AGENTS_DIR, { create: true })
  await projectDir(root, SKILLS_DIR, { create: true })
  await syncCodexAgents(root)
  const base = await fs.realpath(root)
  for (const link of preview) {
    if (link.state !== 'missing') continue
    const full = path.join(base, link.path)
    try {
      await projectDir(base, [path.dirname(link.path)], { create: true })
    } catch (error) {
      if (error?.code !== 'agent-invalid') throw error
      throw fail('link-conflict', `${path.dirname(link.path)} changed while linking; review it and try again.`, { links: await planLinks(root) })
    }
    // Node has no symlinkat: a local process swapping the parent for a link
    // between the check above and symlink() is an accepted residual race.
    try {
      await fs.symlink(link.target, full)
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      throw fail('link-conflict', `${link.path} appeared while linking; review it and try again.`, { links: await planLinks(root) })
    }
  }
  return planLinks(root)
}
