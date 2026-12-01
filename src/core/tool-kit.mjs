/**
 * Shared building blocks of the `roadmap_*` agent tools (SPEC §6; CONTRACTS.md `src/tools.mjs`).
 *
 * Tools are thin: every rule (claims, dependencies, review) lives in the
 * service and the ledger, so a tool can only translate arguments and render the
 * result. Results are plain text bounded to `config.toolResultMaxChars`, never
 * raw JSON, and a `RoadmapError` becomes text — the model must be able to read
 * *why* a call failed and try something else, which a thrown error in a tool
 * result does not guarantee.
 *
 * Core and every feature build their tools from one `ToolKit` (`createToolKit`).
 *
 * @typedef {{ name: string, description: string, parameters: object, output: object,
 *             presentCall: (args: any) => string, execute: (args: any, exec: any) => Promise<string> }} ToolDefinition
 * @typedef {{ sessionId: string, cwd: string }} ToolCaller
 * @typedef {object} ToolKit
 * @property {import('./service.mjs').RoadmapService} service
 * @property {(exec: any, body: (caller: ToolCaller) => Promise<string>, strict?: boolean) => Promise<string>} run
 *   session + cwd from the execution, errors as text, output bounded
 * @property {(value: unknown, name: string) => string} requireString
 * @property {object} output the plain-text output schema every tool shares
 * @property {(text: string, projectId: string) => Promise<string>} appendRoster
 *   append the project-agent roster to a tool result (M7.3), bounded
 */

import { RoadmapError } from './errors.mjs'

/** Longest description excerpt shown in a tool result. */
const DESCRIPTION_LIMIT = 1200

/** Longest single feedback / summary excerpt shown in a tool result. */
const EXCERPT_LIMIT = 400

/**
 * Bound one result, cutting on a character boundary and saying so.
 * @param {string} text @param {number} max
 * @returns {string}
 */
export function clampText(text, max) {
  const value = String(text ?? '')
  if (!Number.isFinite(max) || max <= 0 || value.length <= max) return value
  // The notice length depends on the digits of the cut count; two passes are
  // enough for any size a tool result can have.
  let cut = value.length - max
  let notice = `\n… (truncated, ${cut} more characters)`
  cut = value.length - Math.max(0, max - notice.length)
  notice = `\n… (truncated, ${cut} more characters)`
  return `${value.slice(0, Math.max(0, max - notice.length))}${notice}`.slice(0, max)
}

/**
 * Collapse to one line and bound the length, for list rows and previews.
 * @param {string} text @param {number} [limit]
 */
function oneLine(text, limit = EXCERPT_LIMIT) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat
}

/**
 * Indent a Markdown block so it reads as a quotation inside the result.
 * @param {string} text @param {number} [limit]
 */
function quote(text, limit = DESCRIPTION_LIMIT) {
  const body = String(text ?? '').trim()
  if (body === '') return ''
  const bounded = body.length > limit ? `${body.slice(0, limit - 1)}…` : body
  return bounded.split('\n').map((line) => `  ${line}`).join('\n')
}

export { oneLine, quote, DESCRIPTION_LIMIT, EXCERPT_LIMIT }

/**
 * The text a model sees when a call fails. Codes are SPEC §6's stable set; the
 * message already says what to do next, so keep the shape short and uniform.
 * @param {unknown} error
 * @returns {string}
 */
export function renderError(error) {
  if (error instanceof RoadmapError) return `Error ${error.code}: ${error.message}`
  const code = typeof error?.code === 'string' && error.code !== '' && error.code !== 'ERR_ASSERTION' ? error.code : 'internal'
  return `Error ${code}: ${String(error?.message ?? error)}`
}

/**
 * The kit every tool module builds on.
 * @param {{ service: import('./service.mjs').RoadmapService, config: ReturnType<import('./config.mjs').resolveConfig>,
 *           cwdOf: (exec: any, strict?: boolean) => string|undefined,
 *           rosterText?: ((projectId: string) => Promise<string>) | null }} options
 * @returns {ToolKit}
 */
export function createToolKit({ service, config, cwdOf, rosterText = null }) {
  if (service === undefined || service === null) throw new TypeError('dsh-roadmap-board: createTools needs a service')
  if (typeof cwdOf !== 'function') throw new TypeError('dsh-roadmap-board: createTools needs cwdOf(exec)')

  const max = config.toolResultMaxChars

  /**
   * Shared wrapper: session + cwd from the execution, errors as text, output
   * bounded (CONTRACTS).
   * @param {(context: { sessionId: string, cwd: string }) => Promise<string>} body
   */
  const run = async (exec, body, strict = false) => {
    try {
      const sessionId = exec?.agent?.session?.header?.id ?? exec?.agent?.session?.id ?? (strict ? undefined : exec?.agent?.id)
      if (typeof sessionId !== 'string' || sessionId === '') {
        return clampText('Error invalid-transition: this tool needs a session id.', max)
      }
      let cwd
      try {
        cwd = cwdOf(exec, strict)
      } catch (error) {
        return clampText(renderError(error), max)
      }
      if (typeof cwd !== 'string' || cwd === '') {
        return clampText('Error not-a-project: the session has no working directory.', max)
      }
      return clampText(await body({ sessionId, cwd }), max)
    } catch (error) {
      return clampText(renderError(error), max)
    }
  }

  /** @param {unknown} value @param {string} name */
  const requireString = (value, name) => {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new RoadmapError('invalid-transition', `${name} is required and must be non-empty.`)
    }
    return value.trim()
  }

  const output = {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
  }

  /**
   * Append the project-agent roster when the composition root wired one. The
   * board text gives way first, so the roster stays whole (M7.3).
   * @param {string} text @param {string} projectId
   */
  const appendRoster = async (text, projectId) => {
    if (typeof rosterText !== 'function') return clampText(text, max)
    let roster
    try {
      roster = String(await rosterText(projectId) ?? '')
    } catch (error) {
      roster = `Project agents could not be read (${String(error?.code ?? error?.message ?? error)}); do the work yourself or ask the human.`
    }
    if (roster === '') return clampText(text, max)
    // The roster is the useful part: give it the room first, then the board text.
    // `clampText` treats a non-positive limit as "no limit", so omit a zero room.
    const room = Math.max(0, max - 2)
    const shown = clampText(roster, room)
    const bodyRoom = room - shown.length
    if (bodyRoom <= 0) return shown
    return `${clampText(text, bodyRoom)}\n\n${shown}`
  }

  return { service, run, requireString, output, appendRoster }
}
