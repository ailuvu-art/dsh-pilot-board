/**
 * The board's live view over SSE (SPEC §10): one service subscription per
 * project, shared by every open stream, ended by `close()` on unload.
 */

/** Keep-alive interval inside an open SSE response. */
export const PING_MS = 15_000

const SSE_TYPE = 'text/event-stream; charset=utf-8'

/** @param {{ subscribe: Function, view: Function }} service */
export function createStreamHub(service) {
  /** @type {Map<string, { listeners: Set<(view: object) => void>, unsubscribe?: () => void }>} */
  const channels = new Map()
  /** @type {Set<{ end: () => void }>} */
  const open = new Set()

  /** One service subscription shared by every stream watching `projectId`. */
  const channelFor = (projectId) => {
    let channel = channels.get(projectId)
    if (channel !== undefined) return channel
    /** @type {Set<(view: object) => void>} */
    const listeners = new Set()
    const unsubscribe = service.subscribe(projectId, (view) => {
      for (const listener of [...listeners]) {
        try {
          listener(view)
        } catch {
          // A dropped socket unregisters through its own close handler.
        }
      }
    })
    channel = { listeners, unsubscribe }
    channels.set(projectId, channel)
    return channel
  }

  /** Drop the service subscription once the last listener on a project leaves. */
  const releaseChannel = (projectId, channel) => {
    if (channels.get(projectId) !== channel || channel.listeners.size > 0) return
    channels.delete(projectId)
    try {
      channel.unsubscribe?.()
    } catch {
      // Unsubscribe is best-effort during teardown.
    }
  }

  /**
   * Open one SSE response; the service subscription is shared per project.
   *
   * Cleanup (unsubscribe, entry removal, ping, peer-abort listener) is
   * registered before any fallible work, and a failure while setting the stream
   * up rolls it back. When `signal` (the admitted Peer's lifetime on DSH >= 0.2.3)
   * aborts on logout, the response ends immediately. The first thing set up is
   * the current view, so a service failure still gets an ordinary JSON error response.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} projectId
   * @param {import('./admission.mjs').PeerSignal} [signal]
   * @returns {{ responded: boolean, error?: unknown }}
   */
  const openStream = (req, res, projectId, signal) => {
    if (signal?.aborted === true) {
      res.statusCode = 401
      res.setHeader?.('cache-control', 'no-store')
      res.end()
      return { responded: true }
    }
    const channel = channelFor(projectId)
    const sink = (view) => {
      res.write(`data: ${JSON.stringify(view)}\n\n`)
    }
    let ping
    let closed = false
    const onAbort = () => {
      entry.end()
    }
    const close = () => {
      if (closed) return
      closed = true
      if (ping !== undefined) clearInterval(ping)
      ping = undefined
      signal?.removeEventListener?.('abort', onAbort)
      channel.listeners.delete(sink)
      open.delete(entry)
      releaseChannel(projectId, channel)
    }
    const entry = {
      end() {
        close()
        try {
          res.end()
        } catch {
          // The socket is already gone.
        }
      },
    }
    channel.listeners.add(sink)
    open.add(entry)
    res.on?.('close', close)
    res.on?.('error', close)
    signal?.addEventListener?.('abort', onAbort, { once: true })
    let initial
    try {
      // The initial frame is the last known view: resolve it before any byte is sent.
      initial = service.view(projectId)
      res.writeHead(200, {
        'content-type': SSE_TYPE,
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.flushHeaders?.()
      sink(initial)
      ping = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch {
          close()
        }
      }, PING_MS)
      ping.unref?.()
    } catch (error) {
      close()
      // Decide before ending: the response may still be writable as JSON.
      const responded = res.headersSent === true
      if (responded) {
        try {
          res.end()
        } catch {
          // The socket is already gone.
        }
      }
      return { responded, error }
    }
    if (signal?.aborted === true) entry.end()
    return { responded: true }
  }

  return {
    open: openStream,
    /** End every open SSE response and drop every service subscription. */
    close() {
      for (const entry of [...open]) {
        try {
          entry.end()
        } catch {
          // The socket is already gone.
        }
      }
      open.clear()
      for (const [projectId, channel] of [...channels]) {
        channel.listeners.clear()
        try {
          channel.unsubscribe?.()
        } catch {
          // Unsubscribe is best-effort during unload.
        }
        channels.delete(projectId)
      }
    },
    /** Number of open SSE responses (tests and diagnostics). */
    count: () => open.size,
  }
}
