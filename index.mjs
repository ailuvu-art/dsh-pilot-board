/** Host entry for dsh-roadmap-board (SPEC.md). Plain ESM, no build step. */
import { createRequire } from 'node:module'
import { resolveConfig, DEFAULT_CONFIG } from './src/config.mjs'

const require = createRequire(import.meta.url)

export const name = 'roadmap-board'
export const inject = ['storageDomain']
export { resolveConfig, DEFAULT_CONFIG }

export let Config
try {
  const s = require('@deepseek-ai/schemastery')
  const z = s.default ?? s
  Config = z.object({
    baseBranch: z.string().default('main'),
    roadmapPath: z.string().default('ROADMAP.md'),
    pollIntervalMs: z.number().min(250).default(5000),
    gitTimeoutMs: z.number().min(250).default(5000),
    maxEventsPerProject: z.number().min(10).default(5000),
    toolResultMaxChars: z.number().min(500).default(6000),
    autoReleaseOnError: z.boolean().default(true),
  })
} catch {
  Config = undefined
}

/**
 * Activate on the Host. Optional services are read via ctx.get: tools only where a
 * model runs, webServer/connection/sessionController only in the web composition.
 */
export async function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  const host = installHost(ctx, config)
  await host.ready
  // Cordis treats a non-function apply result as an effect disposer and rejects
  // any other value ("Invalid effect"); resolve to undefined. Tests use installHost.
}

export function installHost(ctx, config, domainSpecs) {
  const log = (m) => ctx.logger?.warn?.(m)
  const host = { config, service: null, api: null, ready: null, disposed: false }
  /** @type {null | { close?: () => Promise<void> }} */
  let store = null
  let service = null
  // Registered before any await so an unload during activation still closes
  // the storage domain, and awaits the close so a quick reload can re-open it.
  ctx.effect(() => async () => {
    host.disposed = true
    service?.close()
    await host.ready?.catch(() => {})
    service?.close()
    await store?.close?.()
  }, 'roadmap-board: service')
  host.ready = (async () => {
    const [{ createRoadmapService }, { createTools }, lifecycle] = await Promise.all([
      import('./src/service.mjs'), import('./src/tools.mjs'), import('./src/lifecycle.mjs'),
    ])
    store = await openTable(ctx, domainSpecs)
    if (host.disposed) return
    const sessions = ctx.get('sessions')
    service = createRoadmapService({
      table: store.table,
      archives: store.archives,
      config,
      // Live sessions only: reopen hands a plan back to a session that can act now.
      sessionExists: (id) => sessions?.get?.(id) !== undefined,
      deliverFeedback: lifecycle.createFeedbackDelivery(ctx, log),
      logger: { info: m => ctx.logger?.info?.(m), warn: log },
    })
    host.service = service
    lifecycle.wireLifecycle(ctx, { service, config, log })

    const tools = ctx.get('tools')
    const workingDirectory = ctx.get('workingDirectory')
    if (tools !== undefined) {
      const cwdOf = (exec) => workingDirectory?.get(exec.agent.session) ?? process.cwd()
      for (const def of createTools({ service, config, cwdOf })) {
        ctx.effect(() => tools.register(def), `roadmap-board: tool ${def.name}`)
      }
    }

    const webServer = ctx.get('webServer')
    const connection = ctx.get('connection')
    if (webServer !== undefined && connection !== undefined) {
      const { createApiHandler, BASE_PATH } = await import('./src/api.mjs')
      if (host.disposed) return
      const handler = createApiHandler({
        service,
        rejection: (req) => connection.requestRejection?.(req),
        cwdOfSession: (sessionId) => cwdOfSession(ctx, sessionId),
      })
      host.api = handler
      ctx.effect(() => {
        const off = webServer.register({ kind: 'prefix', path: BASE_PATH, handler })
        return () => { handler.close?.(); off() }
      }, 'roadmap-board: HTTP API')
    }
  })()
  host.ready.catch((error) => log(`roadmap-board: activation failed: ${String(error?.stack ?? error)}`))
  return host
}

/** Working directory of a session by id, live or cold (docs/DSH-API.md §9). */
export async function cwdOfSession(ctx, sessionId) {
  const wd = ctx.get('workingDirectory')
  if (wd === undefined) return undefined
  const live = ctx.get('sessions')?.get?.(sessionId)
  if (live !== undefined) return wd.get(live)
  const query = ctx.get('sessionQuery')
  if (query?.inspectSession === undefined) return undefined
  try {
    return await query.inspectSession(sessionId, session => wd.get(session))
  } catch (error) {
    if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return undefined
    throw error
  }
}

/**
 * Memory only when no storage facility is mounted (tests). A facility that fails
 * (already-open, invalid-record) fails activation instead of silently starting
 * an empty, volatile ledger. Only the *active* domain opens here: the archive
 * domain opens lazily on the first compaction, so a normal load never reads it.
 */
async function openTable(ctx, domainSpecs) {
  const { memoryTable, fromDomain } = await import('./src/store.mjs')
  const facility = ctx.get('storageDomain')
  if (facility === undefined) {
    const table = memoryTable()
    return { table, archives: memoryTable() }
  }
  const { roadmapDomainSpec, roadmapArchiveDomainSpec } = domainSpecs ?? await import('./src/domain.mjs')
  return fromDomain(await facility.open(roadmapDomainSpec()), {
    spec: roadmapArchiveDomainSpec,
    open: spec => facility.open(spec),
  })
}
