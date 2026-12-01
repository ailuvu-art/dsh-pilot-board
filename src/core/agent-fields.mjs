/**
 * Field rules of a project agent file (`.agent/agents/<name>.md`), shared by the
 * agents feature (which saves the file) and the master feature (which drafts
 * proposals for it). Pure: no I/O.
 */
export const NAME_MAX = 64
export const DESCRIPTION_MAX = 1024
export const BODY_MAX_BYTES = 16 * 1024

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const CONTROL = /[\u0000-\u001f\u007f]/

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
