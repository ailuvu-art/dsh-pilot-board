/**
 * The board's agent directory (docs/superpowers/specs/2026-11-28-agent-directory-design.md §3–§4).
 * Agent files live in `.agent/agents` of the project's main working tree
 * (`rootOf`); model mappings live in the agents storage domain (`mappings`).
 * Mutations of one project run on one promise chain.
 *
 * @typedef {import('./directory.mjs').AgentFile} AgentFile
 * @typedef {import('./models-port.mjs').Route} Route
 * @typedef {import('./models-port.mjs').Catalog} Catalog
 * @typedef {{ kind: 'default' } | ({ kind: 'route' } & Route)} Selection
 */
import * as files from './directory.mjs'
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
  if (input.reasoningEffort !== undefined && !nonBlank(input.reasoningEffort)) {
    throw fail('invalid-model', '"reasoningEffort" must be a non-empty string when given.')
  }
  return { kind: 'route', ...routeOf(input) }
}

/**
 * @param {object} options
 * @param {(projectId: string) => string|null|Promise<string|null>} options.rootOf main working tree; throws unknown-project
 * @param {ReturnType<typeof import('../../core/store.mjs').agentTables> | null} [options.mappings]
 * @param {import('./models-port.mjs').ModelsPort | null} [options.models]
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
    const route = selection.kind === 'default' ? models.defaultSelection() : routeOf(selection)
    if (route === null) return { status: 'model-unavailable', reason: 'DSH has no default model' }
    const missing = outsideCatalog(source.catalog, route)
    if (missing !== null) return { status: 'model-unavailable', route, reason: missing }
    const refused = await models.check(route)
    if (refused !== null) return { status: 'model-unavailable', route, reason: refused }
    return { status: 'ready', route }
  }

  /** @param {any} row @returns {Selection|null} */
  const selectionOf = row => (row === undefined ? null : row.kind === 'default' ? { kind: 'default' } : { kind: 'route', ...routeOf(row) })

  /** @param {AgentFile} agent @param {Selection|null} model */
  const view = (agent, model) => ({ name: agent.name, description: agent.description, body: agent.body, hash: agent.hash, error: agent.error, model })

  /** @param {AgentFile} agent @param {any} row stored mapping @param {{ catalog: Catalog|null, reason: string|null }} source */
  async function present(agent, row, source) {
    const selection = selectionOf(row)
    const base = view(agent, selection)
    if (agent.error !== null) return { ...base, status: 'invalid' }
    if (selection === null) return { ...base, status: 'not-assigned' }
    return { ...base, ...(await check(selection, source)) }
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
      const { catalog, reason } = await catalogSource()
      if (catalog === null) throw fail('models-unavailable', reason)
      return catalog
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
        const name = text(input.name).trim()
        const dir = await root(projectId)
        const agent = await files.writeAgent(dir, {
          name,
          description: text(input.description).trim(),
          body: files.normalizeBody(text(input.body)),
          hash: null,
        }, mappings === null ? undefined : async () => {
          // An out-of-band deletion can leave a mapping for this name behind.
          if (await mappings.getMapping(String(projectId), name) !== undefined) await mappings.deleteMapping(String(projectId), name)
        })
        return withCodexCopy(dir, await present(agent, undefined, NO_CATALOG))
      })
    },

    /** @param {string} projectId @param {string} name @param {{ description?: unknown, body?: unknown, hash?: unknown }} input */
    update(projectId, name, input = {}) {
      return serialize(String(projectId), async () => {
        if (typeof input.hash !== 'string' || input.hash === '') throw fail('invalid-agent', '"hash" of the file you edited is required.')
        /** @type {Selection|null} */
        let selection = null
        /** @type {Awaited<ReturnType<typeof check>>|{status: 'not-assigned'}} */
        let status = { status: 'not-assigned' }
        const dir = await root(projectId)
        const agent = await files.writeAgent(dir, {
          name: String(name),
          description: text(input.description).trim(),
          body: files.normalizeBody(text(input.body)),
          hash: input.hash,
        }, mappings === null ? undefined : async () => {
          selection = selectionOf(await mappings.getMapping(String(projectId), String(name)))
          if (selection !== null) status = await check(selection, await catalogSource())
        })
        return withCodexCopy(dir, { ...view(agent, selection), ...status })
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
        return withCodexCopy(dir, { removed: current.name })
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
        const result = await check(selection, source)
        if (selection.kind === 'route' && result.status !== 'ready') throw fail('model-unavailable', `${result.reason}; pick another model.`)
        const row = { projectId: String(projectId), agent: agent.name, kind: selection.kind, ...(selection.kind === 'route' ? routeOf(selection) : {}), updatedAt: now() }
        await mappings.putMapping(row)
        return { ...view(agent, selection), ...result }
      })
    },

    /** Ready agents for the main agent. @param {string} projectId @returns {Promise<import('../delegate/model.mjs').Roster>} */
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
      if (files.nameError(name) !== null) throw fail('agent-not-found', `No project agent named "${String(name)}" in .agent/agents.`)
      const dir = await root(projectId)
      const agent = await files.readAgent(dir, name)
      if (agent === null) throw fail('agent-not-found', `No project agent named "${String(name)}" in .agent/agents.`)
      if (agent.error !== null) throw fail('agent-invalid', `.agent/agents/${agent.name}.md is invalid: ${agent.error}`)
      const row = mappings === null ? undefined : await mappings.getMapping(String(projectId), agent.name)
      const current = await present(agent, row, await catalogSource())
      if (current.status === 'not-assigned') throw fail('model-not-assigned', `Agent ${agent.name} has no model yet; a human maps it on the board.`)
      if (current.status !== 'ready' || current.route === undefined) throw fail('model-unavailable', `Agent ${agent.name} cannot run: ${current.reason}.`)
      return { agent, route: current.route }
    },
  }
  return api
}
