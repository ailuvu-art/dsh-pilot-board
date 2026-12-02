/**
 * The board's agent directory (spec 2026-11-28-agent-directory §3–§4; M12.4
 * docs/features/roadmap-store.md §2.4, §7.3). Agent definitions live in the
 * agents storage domain (`definitions`, one document per project, versioned);
 * `.agent/agents/*.md` of the main working tree is an explicit import/export
 * target for Codex and Claude Code (M7.4). Model mappings live in `mappings`.
 *
 * Every write runs on the project's write slot (`serialize`, the kernel's when
 * the composition root passes it). Methods named `*Unlocked` are for callers
 * that already hold that slot (Master Confirm); they never take it again.
 *
 * @typedef {import('./directory.mjs').AgentFile} AgentFile
 * @typedef {import('./directory-doc.mjs').AgentEntry} AgentEntry
 * @typedef {import('./directory-doc.mjs').AgentDirectoryDoc} AgentDirectoryDoc
 * @typedef {import('./models-port.mjs').Route} Route
 * @typedef {import('./models-port.mjs').Catalog} Catalog
 * @typedef {{ kind: 'default' } | ({ kind: 'route' } & Route)} Selection
 */
import { agentTables, memoryTable } from '../../core/store.mjs'
import * as files from './directory.mjs'
import { derivedDirectory, directoryError, nextDirectory, syncStatusOf } from './directory-doc.mjs'
import { fail } from './errors.mjs'
import { createAgentSync } from './sync.mjs'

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

/** @param {unknown} value @returns {number} */
function baseVersionOf(value) {
  if (!Number.isInteger(value) || /** @type {number} */ (value) < 0) {
    throw fail('invalid-agent', '"baseVersion" (the agent directory version you read; 0 before the first write) is required.')
  }
  return /** @type {number} */ (value)
}

/** A private per-project promise chain (unit tests that pass no `serialize`). */
function privateChain() {
  /** @type {Map<string, Promise<unknown>>} */
  const chains = new Map()
  /** @template T @param {string} projectId @param {() => Promise<T>} fn @returns {Promise<T>} */
  return (projectId, fn) => {
    const previous = chains.get(projectId) ?? Promise.resolve()
    const run = previous.then(fn, fn)
    const tail = run.then(() => {}, () => {})
    chains.set(projectId, tail)
    void tail.then(() => {
      if (chains.get(projectId) === tail) chains.delete(projectId)
    })
    return run
  }
}

/**
 * @param {object} options
 * @param {(projectId: string) => string|null|Promise<string|null>} options.rootOf main working tree (null: bare repository); throws unknown-project
 * @param {ReturnType<typeof agentTables> | null} [options.mappings] mappings, delegations and definitions; null keeps definitions in memory and has no mappings
 * @param {import('./models-port.mjs').ModelsPort | null} [options.models]
 * @param {() => number} [options.now]
 * @param {<T>(projectId: string, fn: () => Promise<T>) => Promise<T>} [options.serialize] the project write slot (the kernel's)
 * @param {(projectId: string) => unknown} [options.revision] bump the in-memory agents revision
 * @param {(projectId: string) => unknown} [options.republish] republish the shown board view
 * @param {(doc: any) => any} [options.parseDirectory] the storage schema's parse, run before every put
 */
export function createAgentService({ rootOf, mappings = null, models = null, now = Date.now, serialize, revision, republish, parseDirectory }) {
  if (typeof rootOf !== 'function') throw new TypeError('dsh-roadmap-board: createAgentService needs rootOf(projectId)')
  const lock = typeof serialize === 'function' ? serialize : privateChain()
  const store = mappings ?? agentTables({ mappings: memoryTable(), delegations: memoryTable() })

  /** @param {string} projectId @returns {Promise<string|null>} */
  async function rootOrNull(projectId) {
    const dir = await rootOf(String(projectId))
    return typeof dir === 'string' && dir !== '' ? dir : null
  }

  /** @param {string} projectId @returns {Promise<string>} */
  async function root(projectId) {
    const dir = await rootOrNull(projectId)
    if (dir === null) throw fail('no-working-tree', 'This repository has no main working tree; .agent/agents import, export and links need one.')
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

  /** @param {AgentEntry} entry @param {Selection|null} model @param {number} version */
  const view = (entry, model, version) => ({
    name: entry.name, description: entry.description, body: entry.body, extra: entry.extra, fileHash: entry.fileHash, error: null, model, version,
  })

  /** @param {AgentEntry} entry @param {any} row stored mapping @param {{ catalog: Catalog|null, reason: string|null }} source @param {number} version */
  async function present(entry, row, source, version) {
    const selection = selectionOf(row)
    const base = view(entry, selection, version)
    if (selection === null) return { ...base, status: 'not-assigned' }
    return { ...base, ...(await check(selection, source)) }
  }

  /** An on-disk file that cannot be imported, as a list row. @param {{ name: string, error: string }} file @param {number} version */
  const invalidRow = (file, version) => ({
    name: file.name, description: '', body: '', extra: [], fileHash: null, error: file.error, model: null, version, status: 'invalid',
  })

  /**
   * The stored document, or the derived projection of `.agent/agents` at
   * version 0 before the first write, plus the files on disk. Never writes.
   * @param {string} projectId
   * @returns {Promise<{ doc: AgentDirectoryDoc, stored: boolean, disk: AgentFile[]|null }>}
   */
  async function read(projectId) {
    const id = String(projectId)
    const dir = await rootOrNull(id)
    const disk = dir === null ? null : await files.listAgents(dir)
    const stored = await store.getDirectory(id)
    return { doc: stored ?? derivedDirectory(id, disk ?? []), stored: stored !== undefined, disk }
  }

  /** @param {AgentDirectoryDoc} doc @param {AgentFile[]|null} disk */
  const invalidOf = (doc, disk) => (disk ?? [])
    .filter(file => file.error !== null && !doc.agents.some(entry => entry.name === file.name))
    .map(file => ({ name: file.name, error: String(file.error) }))

  /** Agent views (document agents, then invalid files) with their model status. @param {string} projectId @param {AgentDirectoryDoc} doc @param {AgentFile[]|null} disk */
  async function presentAll(projectId, doc, disk) {
    const rows = await store.listMappings(String(projectId))
    const byName = new Map(rows.map(row => [row.agent, row]))
    const source = doc.agents.some(entry => byName.has(entry.name)) ? await catalogSource() : NO_CATALOG
    const agents = await Promise.all(doc.agents.map(entry => present(entry, byName.get(entry.name), source, doc.version)))
    const invalid = invalidOf(doc, disk)
    return [...agents, ...invalid.map(file => invalidRow(file, doc.version))].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  /** @param {string} projectId */
  async function directory(projectId) {
    const { doc, disk } = await read(projectId)
    return {
      version: doc.version,
      agents: await presentAll(projectId, doc, disk),
      invalid: invalidOf(doc, disk),
      syncStatus: syncStatusOf(doc.agents, disk),
    }
  }

  /** Throw `agent-conflict` with the latest state unless `base` is the stored version. @param {string} projectId @param {AgentDirectoryDoc} doc @param {AgentFile[]|null} disk @param {number} base */
  async function assertVersion(projectId, doc, disk, base) {
    if (base === doc.version) return
    throw fail('agent-conflict', `The agent directory changed (version ${doc.version}); review it and try again.`, { version: doc.version, agents: await presentAll(projectId, doc, disk) })
  }

  /** Schema-check, then store the next document, and tell open boards. @param {AgentDirectoryDoc} next */
  async function write(next) {
    const problem = directoryError(next.agents)
    if (problem !== null) throw fail('agent-invalid', `The agent directory cannot be stored: ${problem}.`)
    let doc = next
    try {
      if (typeof parseDirectory === 'function') doc = parseDirectory(next)
    } catch (error) {
      throw fail('agent-invalid', `The agent directory does not fit its storage schema: ${String(error?.message ?? error).slice(0, 500)}`)
    }
    await store.putDirectory(doc)
    changed(doc.projectId)
    return doc
  }

  /** Bump the agents revision and republish, so every open board re-reads its lists. @param {string} projectId */
  function changed(projectId) {
    revision?.(projectId)
    republish?.(projectId)
  }

  /** @param {{ name?: unknown, description?: unknown, body?: unknown }} input @param {string} name */
  function fieldsOf(input, name) {
    const fields = { name, description: text(input.description).trim(), body: files.normalizeBody(text(input.body)) }
    const invalid = files.fieldsError(fields)
    if (invalid !== null) throw fail('invalid-agent', invalid)
    return fields
  }

  const sync = createAgentSync({ store, files, root, read, write, presentAll, invalidOf, assertVersion, baseVersionOf, now, changed })

  /** @param {string} projectId @param {{ name?: unknown, description?: unknown, body?: unknown, baseVersion?: unknown }} input */
  async function createUnlocked(projectId, input = {}) {
    const id = String(projectId)
    const fields = fieldsOf(input, text(input.name).trim())
    const base = baseVersionOf(input.baseVersion)
    const { doc, disk } = await read(id)
    await assertVersion(id, doc, disk, base)
    if (doc.agents.some(entry => entry.name === fields.name)) {
      throw fail('agent-conflict', `Agent ${fields.name} already exists; open it to edit.`, { version: doc.version, agents: await presentAll(id, doc, disk) })
    }
    // An earlier removal that crashed after the document write can leave a mapping behind.
    if (await store.getMapping(id, fields.name) !== undefined) await store.deleteMapping(id, fields.name)
    const at = now()
    const next = await write(nextDirectory(doc, [...doc.agents, { ...fields, extra: [], fileHash: null, updatedAt: at }], at))
    return present(next.agents.find(entry => entry.name === fields.name), undefined, NO_CATALOG, next.version)
  }

  /** @param {string} projectId @param {string} name @param {{ description?: unknown, body?: unknown, baseVersion?: unknown }} input */
  async function updateUnlocked(projectId, name, input = {}) {
    const id = String(projectId)
    const fields = fieldsOf(input, String(name))
    const base = baseVersionOf(input.baseVersion)
    const { doc, disk } = await read(id)
    await assertVersion(id, doc, disk, base)
    const current = doc.agents.find(entry => entry.name === fields.name)
    if (current === undefined) throw fail('agent-not-found', `No agent ${fields.name}; it was removed.`)
    const at = now()
    const next = await write(nextDirectory(doc, doc.agents.map(entry => (entry === current ? { ...current, ...fields, updatedAt: at } : entry)), at))
    const row = await store.getMapping(id, fields.name)
    const saved = next.agents.find(entry => entry.name === fields.name)
    return present(saved, row, row === undefined ? NO_CATALOG : await catalogSource(), next.version)
  }

  /** Removes the definition, then its mapping (a failed delete leaves an ignored orphan). @param {string} projectId @param {string} name @param {{ baseVersion?: unknown }} input */
  async function removeUnlocked(projectId, name, input = {}) {
    const id = String(projectId)
    const base = baseVersionOf(input.baseVersion)
    const { doc, disk } = await read(id)
    await assertVersion(id, doc, disk, base)
    const current = doc.agents.find(entry => entry.name === String(name))
    if (current === undefined) throw fail('agent-not-found', `No agent ${String(name)}.`)
    const next = await write(nextDirectory(doc, doc.agents.filter(entry => entry !== current), now()))
    // The document is the commit point: a failed delete leaves an ignored orphan the next create or import sweeps.
    try {
      if (mappings !== null) await store.deleteMapping(id, current.name)
    } catch (error) {
      return { removed: current.name, version: next.version, warning: `The model mapping of ${current.name} was not removed: ${String(error?.message ?? error)}` }
    }
    return { removed: current.name, version: next.version }
  }

  /** Map an agent to a model (`selection: null` clears it). Writes only the mapping. @param {string} projectId @param {string} name @param {{ selection?: unknown }} input */
  async function setModelUnlocked(projectId, name, input = {}) {
    const id = String(projectId)
    if (mappings === null) throw fail('agents-unavailable', 'Agent model mappings are not available on this Host.')
    const { doc, disk } = await read(id)
    const entry = doc.agents.find(agent => agent.name === String(name))
    if (entry === undefined) {
      const broken = (disk ?? []).find(file => file.name === String(name) && file.error !== null)
      if (broken !== undefined) throw fail('agent-invalid', `.agent/agents/${broken.name}.md is invalid: ${broken.error}`)
      throw fail('agent-not-found', `No agent ${String(name)}.`)
    }
    const selection = parseSelection(input.selection)
    if (selection === null) {
      await store.deleteMapping(id, entry.name)
      changed(id)
      return present(entry, undefined, NO_CATALOG, doc.version)
    }
    const result = await check(selection, await catalogSource())
    if (selection.kind === 'route' && result.status !== 'ready') throw fail('model-unavailable', `${result.reason}; pick another model.`)
    await store.putMapping({ projectId: id, agent: entry.name, kind: selection.kind, ...(selection.kind === 'route' ? routeOf(selection) : {}), updatedAt: now() })
    changed(id)
    return { ...view(entry, selection, doc.version), ...result }
  }

  const api = {
    /** Agent views: document agents and on-disk invalid files, sorted by name. Never writes. @param {string} projectId */
    async list(projectId) {
      return (await directory(projectId)).agents
    },

    /** `{ version, agents, invalid, syncStatus }`; never writes and never takes the lock. */
    directory,

    /** The live catalog for the dropdown. @param {string} projectId @returns {Promise<Catalog>} */
    async models(projectId) {
      await rootOf(String(projectId))
      const { catalog, reason } = await catalogSource()
      if (catalog === null) throw fail('models-unavailable', reason)
      return catalog
    },

    /** @param {string} projectId */
    async links(projectId) {
      return files.planLinks(await root(projectId))
    },

    /** Export the document, then create the links (M7.4). @param {string} projectId */
    applyLinks: projectId => lock(String(projectId), () => sync.applyLinksUnlocked(String(projectId))),

    /** Write `.agent/agents/*.md` and the Codex copy from the document. @param {string} projectId @param {{ force?: unknown }} [input] */
    exportFiles: (projectId, input = {}) => lock(String(projectId), () => sync.exportUnlocked(String(projectId), input)),

    /** Read `.agent/agents/*.md` into the document. @param {string} projectId @param {{ baseVersion?: unknown, mode?: unknown }} [input] */
    importFiles: (projectId, input = {}) => lock(String(projectId), () => sync.importUnlocked(String(projectId), input)),

    create: (projectId, input) => lock(String(projectId), () => createUnlocked(projectId, input)),
    update: (projectId, name, input) => lock(String(projectId), () => updateUnlocked(projectId, name, input)),
    remove: (projectId, name, input) => lock(String(projectId), () => removeUnlocked(projectId, name, input)),
    setModel: (projectId, name, input) => lock(String(projectId), () => setModelUnlocked(projectId, name, input)),
    createUnlocked,
    updateUnlocked,
    removeUnlocked,
    setModelUnlocked,

    /** Ready agents for the main agent. @param {string} projectId @returns {Promise<{ name: string, description: string, route: Route }[]>} */
    async roster(projectId) {
      return (await api.list(projectId))
        .filter(agent => agent.status === 'ready' && agent.route !== undefined)
        .map(agent => ({ name: agent.name, description: agent.description, route: agent.route }))
    },

    /**
     * The stored agent and its route, checked now. Refuses rather than falling back.
     * @param {string} projectId @param {string} name
     */
    async resolveForDelegation(projectId, name) {
      const missing = () => fail('agent-not-found', `No project agent named "${String(name)}".`)
      if (files.nameError(name) !== null) throw missing()
      const { doc, disk } = await read(projectId)
      const entry = doc.agents.find(agent => agent.name === name)
      if (entry === undefined) {
        const broken = (disk ?? []).find(file => file.name === name && file.error !== null)
        if (broken !== undefined) throw fail('agent-invalid', `.agent/agents/${broken.name}.md is invalid: ${broken.error}`)
        throw missing()
      }
      const current = await present(entry, await store.getMapping(String(projectId), entry.name), await catalogSource(), doc.version)
      if (current.status === 'not-assigned') throw fail('model-not-assigned', `Agent ${entry.name} has no model yet; a human maps it on the board.`)
      if (current.status !== 'ready' || current.route === undefined) throw fail('model-unavailable', `Agent ${entry.name} cannot run: ${current.reason}.`)
      return { agent: { name: entry.name, description: entry.description, body: entry.body }, route: current.route }
    },
  }
  return api
}
