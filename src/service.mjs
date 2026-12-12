/**
 * The RoadmapService the host and the tests use. Composition root.
 *
 * The kernel (`src/core/service.mjs`) owns projects, the ledger, views and the
 * task lifecycle; every feature with `extendService(kernel, deps)` in
 * `src/features/index.mjs` adds its own methods. `options` is passed to each
 * feature as its deps, so a feature reads only the tables it owns.
 */

import { createRoadmapService as createKernelService } from './core/service.mjs'
import { FEATURES } from './features/index.mjs'

export * from './core/service.mjs'

/**
 * @param {Parameters<typeof createKernelService>[0] & Record<string, unknown>} options
 * @returns {import('./core/service.mjs').RoadmapService}
 */
export function createRoadmapService(options = {}) {
  const pilotPorts = options.pilotPorts ?? {}
  const projectSyncPorts = options.projectSyncPorts ?? {}
  // Shared between origin-sync (which fills `pushMain`) and project-sync (which
  // calls it inside its own write slot); the composition root owns the wiring.
  const originSyncPorts = options.originSyncPorts ?? {}
  // M17.2: DSH forge ports (`forge`, `forgeSession`, `session`, `run`); empty until the host builds them.
  const forgeSyncPorts = options.forgeSyncPorts ?? {}
  const featureDeps = { ...options, pilotPorts, projectSyncPorts, originSyncPorts, forgeSyncPorts }
  const extensions = FEATURES
    .filter(feature => typeof feature.extendService === 'function')
    .map(feature => kernel => feature.extendService(kernel, featureDeps))
  const api = createKernelService({ ...featureDeps, extensions: [...extensions, ...(options.extensions ?? [])] })
  // Forge orchestration reads the completed facade lazily when an action runs.
  forgeSyncPorts.facade = api
  return api
}
