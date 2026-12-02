/**
 * HTTP building blocks shared by every route module (SPEC §10).
 *
 * - `createRouter()` — a small method + path router. Core and each feature
 *   register their own routes (`routes(router, deps)`), so adding an endpoint
 *   never edits a shared dispatch chain. A path that matches with another
 *   method answers 405 with an `allow` header listing the registered methods.
 * - Request helpers (`readBody`, `requiredString`, …) with the board's error
 *   codes, so every route validates input the same way.
 *
 * Path parameters decode lazily: read `params.x` where the old order of checks
 * wants a malformed parameter to fail. Route handlers receive one `RouteContext` and either answer through
 * `ctx.send(status, body)` or throw a `RoadmapError` (rendered by the API).
 */

import { RoadmapError } from './errors.mjs'

export const BASE_PATH = '/api/roadmap-board'
/** Hard bound on a request body (SPEC §10, CONTRACTS). */
export const MAX_BODY_BYTES = 64 * 1024

/**
 * The actor of every board action. The Host authenticates the board (an owner
 * Peer, or `requestRejection` on DSH <= 0.2.2) but identifies no individual
 * user, so board actions are
 * recorded as the ledger records them: `human`. Never read from the payload.
 */
export const BOARD_ACTOR = 'human'

export const JSON_TYPE = 'application/json; charset=utf-8'

export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** @param {string} message */
export const badRequest = message => new RoadmapError('bad-request', message, 400)

/**
 * @typedef {object} RouteContext
 * @property {string} method upper-case HTTP method
 * @property {string} rest path after {@link BASE_PATH}, without a trailing slash
 * @property {URL} url
 * @property {Record<string, string>} params decoded path parameters
 * @property {import('node:http').IncomingMessage} req
 * @property {import('node:http').ServerResponse} res
 * @property {import('./admission.mjs').AdmittedPeer} [peer]
 * @property {() => Promise<Record<string, unknown>>} body the JSON object body ({@link readBody})
 * @property {(status: number, body: unknown) => void} send answer with JSON
 * @property {(allow: string) => void} methodNotAllowed answer 405
 *
 * @typedef {(ctx: RouteContext) => unknown | Promise<unknown>} RouteHandler
 * @typedef {{ method: string, path: string, pattern: RegExp, keys: string[], handler: RouteHandler }} Route
 */

/** Compile `/projects/:projectId/settings` into a RegExp and its parameter names. @param {string} path */
function compile(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new TypeError(`route path must start with "/": ${String(path)}`)
  /** @type {string[]} */
  const keys = []
  const source = path.split('/').map((segment) => {
    if (segment.startsWith(':')) {
      keys.push(segment.slice(1))
      return '([^/]+)'
    }
    return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('/')
  return { pattern: new RegExp(`^${source}$`), keys }
}

/** Decode one path parameter; a malformed escape is the client's fault (400). @param {string} raw */
export function decodeParam(raw) {
  try {
    return decodeURIComponent(raw)
  } catch {
    throw badRequest(`Malformed percent-encoding in path parameter "${raw}".`)
  }
}

/** A method + path router; registration order decides the `allow` header order. */
export function createRouter() {
  /** @type {Route[]} */
  const routes = []
  /** Two paths overlap when every segment is equal or either one is a parameter. @param {string} a @param {string} b */
  const overlaps = (a, b) => {
    const left = a.split('/')
    const right = b.split('/')
    return left.length === right.length && left.every((segment, index) => segment === right[index] || segment.startsWith(':') || right[index].startsWith(':'))
  }

  /** @param {string} method @param {string} path @param {RouteHandler} handler */
  const add = (method, path, handler) => {
    if (typeof handler !== 'function') throw new TypeError(`route ${method} ${path} needs a handler`)
    // Two features claiming one endpoint, or a route another one shadows, is a wiring bug: fail at startup.
    const clash = routes.find(route => route.method === method && overlaps(route.path, path))
    if (clash !== undefined) throw new Error(`roadmap-board: route ${method} ${path} overlaps ${clash.method} ${clash.path}`)
    routes.push({ method, path, handler, ...compile(path) })
    return router
  }

  const router = {
    /** @param {string} path @param {RouteHandler} handler */
    get: (path, handler) => add('GET', path, handler),
    /** @param {string} path @param {RouteHandler} handler */
    post: (path, handler) => add('POST', path, handler),
    /** @param {string} path @param {RouteHandler} handler */
    put: (path, handler) => add('PUT', path, handler),
    /** @param {string} path @param {RouteHandler} handler */
    delete: (path, handler) => add('DELETE', path, handler),
    /**
     * Find the route of a request.
     * @param {string} method @param {string} rest
     * @returns {{ route: Route, params: Record<string, string> } | { allow: string } | null}
     */
    match(method, rest) {
      /** @type {string[]} */
      const allowed = []
      for (const route of routes) {
        const found = route.pattern.exec(rest)
        if (found === null) continue
        if (route.method !== method) {
          if (!allowed.includes(route.method)) allowed.push(route.method)
          continue
        }
        // Decoded on first read, so a route decides when a malformed parameter fails (400)
        // relative to its other checks (availability, body).
        /** @type {Record<string, string>} */
        const params = {}
        route.keys.forEach((name, index) => {
          let decoded
          Object.defineProperty(params, name, { enumerable: true, get: () => (decoded ??= decodeParam(found[index + 1])) })
        })
        return { route, params }
      }
      return allowed.length > 0 ? { allow: allowed.join(', ') } : null
    },
    /** Registered routes, for diagnostics and the architecture tests. */
    list: () => routes.map(({ method, path }) => ({ method, path })),
  }
  return router
}

/**
 * Read a JSON request body: JSON content type (parameters such as charset
 * allowed), at most {@link MAX_BODY_BYTES}, an object.
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<Record<string, unknown>>}
 */
export async function readBody(req) {
  const contentType = String(req.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase()
  if (contentType !== 'application/json') {
    req.resume?.()
    throw new RoadmapError(
      'unsupported-media-type',
      contentType === '' ? 'A request body needs "content-type: application/json".' : `Unsupported content type "${contentType}"; send application/json.`,
      415,
    )
  }
  const declared = Number(req.headers?.['content-length'])
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    req.resume?.()
    throw new RoadmapError('bad-request', `Request body exceeds ${MAX_BODY_BYTES} bytes.`, 413)
  }
  const chunks = []
  let size = 0
  let tooLarge = false
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) {
      tooLarge = true
      continue
    }
    chunks.push(chunk)
  }
  if (tooLarge) throw new RoadmapError('bad-request', `Request body exceeds ${MAX_BODY_BYTES} bytes.`, 413)
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') throw badRequest('Request body must be a JSON object.')
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw badRequest('Request body is not valid JSON.')
  }
  if (!isObject(parsed)) throw badRequest('Request body must be a JSON object.')
  return parsed
}

/** A required non-empty string field. @param {Record<string, unknown>} body @param {string} field @returns {string} */
export function requiredString(body, field) {
  const value = body[field]
  if (typeof value !== 'string' || value.trim() === '') {
    throw badRequest(`"${field}" must be a non-empty string.`)
  }
  return value
}

/** An optional string field: absent or null → undefined, not a string → 400. @param {Record<string, unknown>} body @param {string} field */
export function optionalString(body, field) {
  const value = body[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw badRequest(`"${field}" must be a string.`)
  return value
}

/** A required query parameter. @param {URL} url @param {string} name */
export function requiredQuery(url, name) {
  const value = url.searchParams.get(name)
  if (value === null || value.trim() === '') {
    throw badRequest(`Query parameter "${name}" is required.`)
  }
  return value
}

/**
 * Throw `code` when an optional Host service is missing. Features use it so a
 * route answers the same "not available on this Host" error everywhere.
 * @template T @param {T|null|undefined} value @param {() => Error} error @returns {T}
 */
export function required(value, error) {
  if (value === undefined || value === null) throw error()
  return value
}
