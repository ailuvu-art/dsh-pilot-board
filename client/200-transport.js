    /* ── transport ────────────────────────────────────────────────────────── */

    /** A request failure carrying the Host's stable `code` when it sent one. */
    class BoardError extends Error {
      /** @param {string} code @param {string} message @param {number} [status] @param {object | null} [details] the error body (e.g. `feedback` on feedback-conflict) */
      constructor(code, message, status, details = null) {
        super(message)
        this.name = 'BoardError'
        this.code = code
        this.status = status
        this.details = details
      }
    }

    /** @param {unknown} error */
    const errorCode = (error) => (error !== null && typeof error === 'object' && typeof error.code === 'string'
      ? error.code
      : (typeof error === 'string' && error !== '' ? error : 'error'))

    /**
     * JSON request against `/api/roadmap-board`; the browser cookie authenticates
     * it (no auth header, as in dsh-working-note). Mutations always send
     * `content-type: application/json` and a JSON object body — the API's
     * `readBody` requires an object and rejects an empty or non-JSON body.
     */
    async function request(path, { method = 'GET', body, signal = undefined } = {}) {
      const init = { method, credentials: 'same-origin', headers: { accept: 'application/json' } }
      if (signal !== undefined) init.signal = signal
      if (method !== 'GET' || body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify(body ?? {})
      }
      let response
      try {
        response = await fetch(`${BASE}${path}`, init)
      } catch (error) {
        throw new BoardError('network', String(error?.message ?? error))
      }
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new BoardError(
          typeof payload?.code === 'string' ? payload.code : 'request',
          typeof payload?.message === 'string' && payload.message !== '' ? payload.message : response.statusText,
          response.status,
          payload !== null && typeof payload === 'object' ? payload : null,
        )
      }
      return payload
    }

    /** Cancel or time out the entire response (including JSON), not just the headers. */
    function boundedAttentionRequest(path, timeoutMs, options = {}) {
      const controller = new AbortController()
      let cancel
      const stopped = new Promise((_, reject) => {
        cancel = () => {
          reject(new BoardError('network', 'Attention request stopped.'))
          controller.abort()
        }
      })
      const timer = setTimeout(cancel, timeoutMs)
      const result = Promise.race([stopped, request(path, { ...options, signal: controller.signal })])
        .finally(() => clearTimeout(timer))
      return { result, cancel }
    }

