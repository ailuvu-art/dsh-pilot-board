/**
 * The `roadmap_*` agent tools (SPEC §6; CONTRACTS.md `src/tools.mjs`). Composition root.
 *
 * Core tools come from `src/core/tools.mjs`; each feature in
 * `src/features/index.mjs` adds its own through `tools(kit)`. The project-agent
 * roster is passed to the core tools as a port, so `roadmap_status` and
 * `roadmap_claim` can repeat it to a claimant (M7.3).
 */

import { createToolKit } from './core/tool-kit.mjs'
import { tools as coreTools } from './core/tools.mjs'
import { FEATURES } from './features/index.mjs'
import { renderRoster } from './features/delegate/model.mjs'

export { clampText, renderError } from './core/tool-kit.mjs'
export { renderClaim, renderStatus, renderWrite } from './core/tools.mjs'

/**
 * Create the tool definitions: the core tools, then each feature's in registry order.
 * @param {{ service: import('./core/service.mjs').RoadmapService, config: ReturnType<import('./core/config.mjs').resolveConfig>,
 *           cwdOf: (exec: any, strict?: boolean) => string|undefined,
 *           agents?: { roster: (projectId: string) => Promise<import('./features/delegate/model.mjs').Roster> } | null }} options
 * @returns {import('./core/tool-kit.mjs').ToolDefinition[]}
 */
export function createTools({ service, config, cwdOf, agents = null }) {
  const kit = createToolKit({
    service,
    config,
    cwdOf,
    rosterText: agents === null ? null : async (projectId) => renderRoster(await agents.roster(projectId)),
  })
  const definitions = [...coreTools(kit), ...FEATURES.flatMap(feature => feature.tools?.(kit) ?? [])]
  const names = new Set()
  for (const definition of definitions) {
    if (names.has(definition.name)) throw new Error(`roadmap-board: duplicate tool ${definition.name}`)
    names.add(definition.name)
  }
  return definitions
}
