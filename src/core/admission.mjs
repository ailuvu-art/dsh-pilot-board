/**
 * Request admission for the board's HTTP API (SPEC §10).
 *
 * Two Host generations:
 * - DSH <= 0.2.2: the plugin asks `ctx.connection.requestRejection(req)` before
 *   reading a route; the web server itself admits every request.
 * - DSH >= 0.2.3: `requestRejection` is gone. The web server admits a route
 *   registered with `auth: 'required'` and hands the admitted Peer to the
 *   handler as a trailing argument. Board actions (approve, merge, start
 *   sessions) are owner actions, so only a live `owner` Peer passes.
 *
 * The guard fails closed: on a Host that neither offers `requestRejection`
 * nor admits a Peer, every request answers 401.
 */

/** The route policy passed to `webServer.register` (ignored by DSH <= 0.2.2). */
export const ROUTE_AUTH = 'required'

/**
 * @typedef {{ aborted?: boolean, addEventListener?: (type: 'abort', listener: () => void, options?: { once?: boolean }) => void, removeEventListener?: (type: 'abort', listener: () => void) => void }} PeerSignal
 * @typedef {{ principal?: { kind?: string }, signal?: PeerSignal }} AdmittedPeer
 * @typedef {(req: import('node:http').IncomingMessage, peer?: AdmittedPeer) => 401 | 403 | undefined} RequestGuard
 */

/**
 * Build the per-request guard for the Host's `connection` service.
 * @param {{ requestRejection?: (req: import('node:http').IncomingMessage) => 401 | 403 | undefined } | null | undefined} connection
 * @returns {RequestGuard}
 */
export function createRequestGuard(connection) {
  return (req, peer) => {
    const legacy = connection?.requestRejection
    if (typeof legacy === 'function') return legacy.call(connection, req) ?? undefined
    if (peer === undefined || peer === null || peer.signal?.aborted === true) return 401
    if (peer.principal?.kind !== 'owner') return 403
    return undefined
  }
}
