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
