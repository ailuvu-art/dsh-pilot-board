/**
 * DSH adapters for project agents (docs/superpowers/specs/2026-11-28-agent-directory-design.md §4–§5):
 * the live model catalog and route checks. Services are read per call, so a
 * provider that appears after activation is used.
 *
 * @typedef {{ provider: string, model: string, reasoningEffort?: string }} Route
 * @typedef {{ provider: string, providerName: string, model: string, modelName: string, efforts: { id: string, name: string }[], defaultEffort?: string }} Choice
 * @typedef {{ available(): boolean, catalog(): Promise<Catalog>, defaultSelection(): Route|null, check(route: Route, signal?: AbortSignal): Promise<string|null> }} ModelsPort
 * @typedef {{ default: Route|null, choices: Choice[], failures: { provider: string, message: string }[] }} Catalog
 */

const nonBlank = value => typeof value === 'string' && value.trim() !== ''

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

/** @param {{ get?: (name: string) => any }} ctx @returns {ModelsPort} */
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
        await runtime.resolveCallConfig(route, signal)
        return null
      } catch (error) {
        return String(error?.message ?? error)
      }
    },
  }
}
