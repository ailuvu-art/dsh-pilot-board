/**
 * Start a local DSH subagent under the exact live parent (spec
 * 2026-11-28-agent-directory §5). DSH's `subagents` service is read per call, so
 * a provider that appears after activation is used.
 *
 * @typedef {import('./model.mjs').Route} Route
 */

const nonBlank = value => typeof value === 'string' && value.trim() !== ''

/**
 * @param {{ get?: (name: string) => any }} ctx Cordis context
 */
export function createSpawner(ctx) {
  const subagents = () => ctx.get?.('subagents')
  return {
    available() {
      const runtime = subagents()
      return typeof runtime?.startActivation === 'function' && runtime?.getProvider?.('spawn') !== undefined
    },
    /**
     * @param {{ parent: any, cwd: string, label: string, route: Route, prompt: string, signal: AbortSignal }} spec
     * @returns {Promise<{ childId: string, name: string }>}
     */
    async start({ parent, cwd, label, route, prompt, signal }) {
      const runtime = subagents()
      const maxDepth = runtime.resolveMaxDepth?.()
      // DSH spreads these options after the inherited parent route, so a key
      // present with an undefined value would erase the parent's provider or
      // model and fail the child with MODEL_UNAVAILABLE.
      const routeOptions = {
        ...(nonBlank(route?.provider) ? { provider: route.provider } : {}),
        ...(nonBlank(route?.model) ? { model: route.model } : {}),
        ...(nonBlank(route?.reasoningEffort) ? { reasoningEffort: route.reasoningEffort } : {}),
      }
      const started = await runtime.startActivation({
        provider: 'spawn',
        label,
        parent,
        cwd,
        prompt: [{ type: 'text', text: prompt }],
        agentOptions: routeOptions,
        ...(maxDepth === undefined ? {} : { maxDepth }),
        signal,
        delivery: 'parent',
      })
      return { childId: String(started.childId), name: String(started.name) }
    },
  }
}
