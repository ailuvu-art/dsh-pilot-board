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

  /**
   * The Markdown is already saved; report Codex copy issues as warnings.
   * @template T @param {string} dir @param {T} answer @returns {Promise<T & { warning?: string }>}
   */
  async function withCodexCopy(dir, answer) {
    try {
      const { skipped } = await files.syncCodexAgents(dir)
      if (skipped.length === 0) return answer
      return { ...answer, warning: `Codex copy not updated for hand-written or unsupported files in ${files.CODEX_AGENTS_DIR.join('/')}: ${skipped.join(', ')}.` }
    } catch (error) {
      return { ...answer, warning: `Codex copy not updated: ${String(error?.message ?? error)}` }
    }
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

    /** @param {string} projectId */
    async links(projectId) {
      return files.planLinks(await root(projectId))
    },

    /**
     * Create the links; files.applyLinks regenerates the Codex copy, and the
     * second (no-op) sync here reports any skipped hand-written files.
     * @param {string} projectId
     */
    applyLinks(projectId) {
      return serialize(String(projectId), async () => {
        const dir = await root(projectId)
        return withCodexCopy(dir, { links: await files.applyLinks(dir) })
      })
    },

    /** @param {string} projectId @param {{ name?: unknown, description?: unknown, body?: unknown }} input */
    create(projectId, input = {}) {
      return serialize(String(projectId), async () => {
        const dir = await root(projectId)
        const saved = await files.writeAgent(dir, {
          name: text(input.name).trim(),
          description: text(input.description).trim(),
          body: files.normalizeBody(text(input.body)),
          hash: null,
        })
        return withCodexCopy(dir, present(saved))
      })
    },

    /** @param {string} projectId @param {string} name @param {{ description?: unknown, body?: unknown, hash?: unknown }} input */
    update(projectId, name, input = {}) {
      return serialize(String(projectId), async () => {
        if (typeof input.hash !== 'string' || input.hash === '') throw fail('invalid-agent', '"hash" of the file you edited is required.')
        const dir = await root(projectId)
        const saved = await files.writeAgent(dir, {
          name: String(name),
          description: text(input.description).trim(),
          body: files.normalizeBody(text(input.body)),
          hash: input.hash,
        })
        return withCodexCopy(dir, present(saved))
      })
    },

    /** @param {string} projectId @param {string} name @param {{ hash?: unknown }} input */
    remove(projectId, name, input = {}) {
      return serialize(String(projectId), async () => {
        const dir = await root(projectId)
        await files.removeAgent(dir, String(name), input.hash)
        return withCodexCopy(dir, { removed: String(name) })
      })
    },
  }
}
