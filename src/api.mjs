/**
 * The browser transport: authenticated HTTP + SSE (SPEC §10). Composition root.
 *
 * Every request passes `rejection(req, peer)` (see `src/core/admission.mjs`:
 * the legacy `ctx.connection.requestRejection`, or the Peer the DSH >= 0.2.3
 * web server admitted) before a route is read. Routes are not
 * written here: the core registers its own (`src/core/routes.mjs`) and every
 * feature in `src/features/index.mjs` registers its `routes(router, deps)`.
 * The board's live view arrives on one SSE stream per project, shared by every
 * open tab and ended by `close()` on unload or when the Peer's signal aborts.
 */

import { RoadmapError } from './core/errors.mjs'
import { BASE_PATH, BOARD_ACTOR, JSON_TYPE, MAX_BODY_BYTES, badRequest, createRouter, isObject, readBody } from './core/http.mjs'
import { routes as coreRoutes } from './core/routes.mjs'
import { PING_MS, createStreamHub } from './core/sse.mjs'
import { FEATURES } from './features/index.mjs'

export { BASE_PATH, BOARD_ACTOR, MAX_BODY_BYTES, PING_MS }

/**
 * Everything a route module may use. Optional services are null when the Host
 * does not provide them; a route answers its feature's `*-unavailable` error.
 * @typedef {{
 *   service: import('./core/service.mjs').RoadmapService,
 *   rejection?: import('./core/admission.mjs').RequestGuard,
 *   cwdOfSession?: (sessionId: string) => string | undefined | Promise<string | undefined>,
 *   starter?: { start: (input: { projectId: string, taskId: string, mode: string, sessionId?: string }) => Promise<object> } | null,
 *   startAvailable?: () => boolean,
 *   feedback?: ReturnType<typeof import('./features/milestone-feedback/service.mjs').createFeedbackService> | null,
 *   feedbackSessions?: ReturnType<typeof import('./features/milestone-feedback/sessions.mjs').createFeedbackSessions> | null,
 *   agents?: ReturnType<typeof import('./features/agents/service.mjs').createAgentService> | null,
 *   integrator?: ReturnType<typeof import('./features/integration/service.mjs').createIntegrator> | null,
 *   pilotStarter?: ReturnType<typeof import('./features/pilot/starter.mjs').createPilotStarter> | null,
 *   pilotMerger?: ReturnType<typeof import('./features/pilot/merge.mjs').createPilotMerger> | null,
 * }} ApiDeps
 */

/**
 * Build the router with the core routes and every feature's routes.
 * @param {ApiDeps & { streams: ReturnType<typeof createStreamHub> }} deps
 */
export function createApiRouter(deps) {
  const router = createRouter()
  coreRoutes(router, deps)
  for (const feature of FEATURES) feature.routes?.(router, deps)
  return router
}

/**
 * Mount the routes.
 * @param {ApiDeps} options
 * @returns {((req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, peer?: import('./core/admission.mjs').AdmittedPeer) => Promise<void>) & { close: () => void, openStreams: () => number }}
 */
export function createApiHandler(options = {}) {
  const { service, rejection } = options
  if (service === undefined || service === null) throw new TypeError('createApiHandler needs a service')
  const streams = createStreamHub(service)
  const router = createApiRouter({ ...options, streams })

  const rejected = (req, res, peer) => {
    const status = rejection?.(req, peer)
    if (status === undefined || status === null) return false
    res.statusCode = status
    res.setHeader('cache-control', 'no-store')
    res.end()
    return true
  }

  const sendJson = (res, status, body, allow) => {
    res.statusCode = status
    res.setHeader('content-type', JSON_TYPE)
    res.setHeader('cache-control', 'no-store')
    if (allow !== undefined) res.setHeader('allow', allow)
    res.end(JSON.stringify(body))
  }

  const handler = async (req, res, peer) => {
    if (rejected(req, res, peer)) return
    const method = (req.method ?? 'GET').toUpperCase()
    let rest = ''
    const methodNotAllowed = (allow) => sendJson(res, 405, { code: 'method-not-allowed', message: `Method ${method} is not allowed on ${rest}.` }, allow)
    try {
      let url
      try {
        url = new URL(String(req.url ?? '/'), 'http://localhost')
      } catch {
        throw badRequest('Request URL is not valid.')
      }
      const path = url.pathname
      rest = path === BASE_PATH || path.startsWith(`${BASE_PATH}/`) ? path.slice(BASE_PATH.length) : path
      if (rest === '' || rest === '/') {
        throw new RoadmapError('not-found', `No route ${method} ${rest}.`, 404)
      }
      // Routes match without a trailing slash; a 405 names the path as requested.
      const route = rest.replace(/\/+$/, '') || '/'
      const found = router.match(method, route)
      if (found === null) return sendJson(res, 404, { code: 'not-found', message: `No route ${method} ${route}.` })
      if ('allow' in found) return methodNotAllowed(found.allow)
      await found.route.handler({
        method, rest: route, url, req, res, peer, params: found.params,
        body: () => readBody(req),
        send: (status, body) => sendJson(res, status, body),
        methodNotAllowed,
      })
    } catch (error) {
      if (res.headersSent) {
        // An SSE stream (or a partially written response) owns the socket now.
        try {
          res.end()
        } catch {
          // The socket is already gone.
        }
        return
      }
      if (error instanceof RoadmapError) {
        return sendJson(res, error.status, { ...(isObject(error.details) ? error.details : {}), code: error.code, message: error.message })
      }
      return sendJson(res, 500, { code: 'internal', message: 'Internal server error.' })
    }
  }

  /** End every open SSE response and drop every service subscription. */
  handler.close = () => streams.close()
  /** Number of open SSE responses (tests and diagnostics). */
  handler.openStreams = () => streams.count()

  return handler
}
