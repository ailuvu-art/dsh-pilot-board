    /* ── live store ───────────────────────────────────────────────────────── */

    /**
     * Stores: ONE per Session, kept for the page's lifetime.
     *
     * A keep-mounted tab's body is retained while its Session is not on screen,
     * so two Sessions can hold a board at once; a module-wide store would make
     * them overwrite each other's view, project and errors. `dsh-working-note`
     * solved this with a per-Session store plus an attach refcount; this is the
     * same shape:
     *  - \`mount\`/\`unmount\` are refcounted \`attach\`/\`detach\` (body AND title
     *    each attach, so the title alone can resolve a Session);
     *  - only an attached store talks to the Host — a detached one refuses to
     *    open or reconnect a stream;
     *  - every state transition that starts or abandons work bumps
     *    \`generation\`; a response (REST or SSE) is applied only when its
     *    generation AND projectId are still current.
     *
     * \`useSyncExternalStore\` needs a referentially stable snapshot between
     * publishes: \`snapshot\` is swapped only in \`publish\`.
     */
    /** Key → store. Keys are strings ('s:<id>' / 'picked:<id>'), so a Map (a WeakMap only takes objects). */
    const STORES = new Map()
    /** Long enough that a Host dying after every frame still backs off. */
    const HEALTHY_MS = 10_000

    /** One store per Session key (\`s:…\`), plus \`picked:…\` for a project chosen without a Session. */
    function createStore(key, sessionId) {
      const store = {
        key,
        sessionId,
        attached: 0,
        streamRevision: 0,
        detachTimer: null,
        mode: sessionId === null ? 'project' : 'session',
        projectId: null,
        view: null,
        loadError: null,
        streamError: null,
        connected: false,
        reconnectDelayMs: null,
        source: null,
        onFrame: null,
        retryTimer: null,
        attempt: 0,
        resync: false,
        healthyTimer: null,
        onHealthy: null,
        generation: 0,
        snapshot: null,
        listeners: new Set(),
      }
      store.snapshot = derive(store)
      return store
    }

    function derive(store) {
      return Object.freeze({
        key: store.key,
        sessionId: store.sessionId,
        projectId: store.projectId,
        view: store.view,
        loadError: store.loadError,
        streamError: store.streamError,
        connected: store.connected,
        reconnectDelayMs: store.reconnectDelayMs,
        attached: store.attached > 0,
      })
    }

    function publish(store) {
      store.snapshot = derive(store)
      for (const listener of [...store.listeners]) {
        try {
          listener()
        } catch {
          // One broken listener must not starve the others.
        }
      }
    }

    function subscribeTo(store, listener) {
      store.listeners.add(listener)
      return () => {
        store.listeners.delete(listener)
      }
    }

    /** The store rendered for a Session (created on first use). */
    function storeFor(sessionId) {
      const key = `s:${sessionId}`
      let store = STORES.get(key)
      if (store === undefined) {
        store = createStore(key, sessionId)
        STORES.set(key, store)
      }
      return store
    }

    /** The store rendered for a project picked without its Session. */
    function storeForProject(projectId) {
      const key = `picked:${projectId}`
      let store = STORES.get(key)
      if (store === undefined) {
        store = createStore(key, null)
        // The picked project is the store's identity; attach() resolves it.
        store.projectId = projectId
        store.snapshot = derive(store)
        STORES.set(key, store)
      }
      return store
    }

    /** True while both lookups still name what the request was about. */
    function current(store, generation, projectId) {
      return store.attached > 0 && store.generation === generation && store.projectId === projectId
    }

    function liveSource(store) {
      report(store, false)
    }

    function closeStream(store, { keepBackoff = false } = {}) {
      if (store.retryTimer !== null) scheduleFor(store).clearTimeout(store.retryTimer)
      store.retryTimer = null
      closeHealthTimer(store)
      store.source?.close()
      store.source = null
      store.onFrame = null
      if (!keepBackoff) {
        store.attempt = 0
        store.resync = false
        store.reconnectDelayMs = null
      }
      if (store.connected) {
        store.connected = false
        publish(store)
      }
    }

    function closeHealthTimer(store) {
      if (store.healthyTimer !== null) scheduleFor(store).clearTimeout(store.healthyTimer)
      store.healthyTimer = null
      store.onHealthy = null
    }

    /**
     * Register a work handler. A module-level store cannot bail before React
     * installed this instance's ctx, and a handler that throws would break the
     * test harness; so: set when apply() runs, no-op until then.
     */
    let workHandler = null
    /** A surface's in-flight state, driven by the promise a request returns. */
    const report = (store, busy) => {
      try {
        workHandler?.(store, busy)
      } catch {
        // Reporting never affects the page.
      }
    }

    /** Attach a surface to its store; the first attachment resolves and streams. */
    function attach(store) {
      if (store.detachTimer !== null) {
        clearTimeout(store.detachTimer)
        store.detachTimer = null
      }
      store.attached += 1
      publish(store)
      if (store.attached === 1) {
        if (store.mode === 'session' && store.sessionId !== null && store.view === null && store.loadError === null) {
          void resolveSession(store, store.sessionId)
          return
        }
        // A picked project with no view yet: read it once over REST, then stream.
        if (store.mode === 'project' && store.projectId !== null && store.view === null) {
          void selectProject(store, store.projectId)
          return
        }
        // Nothing to resolve, or a kept view: the stream tells whether the Host
        // still knows the project. An empty answer forces a REST re-read.
        if (store.projectId !== null && !liveSource(store)) openStream(store, { resync: true })
        return
      }
      // A retained sibling tab of the same Session was live: share its stream
      // so every attached surface sees the same frames.
      const source = store.source
      if (source !== null && liveSource(store) && store.onFrame !== null) source.onmessage = store.onFrame
    }

    /**
     * Detach a surface. The last detach bumps the generation (pending responses
     * are refused from here on), stops the stream, and drops a Session-derived
     * project so a remount re-resolves. An explicitly picked project has no
     * Session to resolve from and survives on its store key.
     */
    function detach(store) {
      if (store.attached === 0) return
      store.attached -= 1
      if (store.attached > 0) {
        publish(store)
        return
      }
      store.generation += 1
      closeStream(store)
      if (store.mode === 'session') {
        store.projectId = null
        store.view = null
        store.loadError = null
        store.streamError = null
      }
      publish(store)
    }

    /** After a transport outage every store re-reads once the transport answers. */
    function recoverAll() {
      for (const store of STORES.values()) {
        if (store.attached === 0) continue
        if (store.sessionId !== null) void resolveSession(store, store.sessionId)
        else if (store.projectId !== null) void selectProject(store, store.projectId)
      }
    }

    /**
     * Resolve a Session's project (GET /view?sessionId=) and stream it. `mode`
     * is the resolution the store keeps: a retry repeats THIS, not whatever the
     * store currently holds.
     */
    async function resolveSession(store, sessionId, { mode = 'session', projectId = null } = {}) {
      const generation = ++store.generation
      store.mode = mode
      store.projectId = mode === 'project' ? projectId : null
      closeStream(store)
      if (mode !== 'project') {
        store.view = null
        store.streamError = null
      }
      store.loadError = null
      publish(store)
      const query = mode === 'project' ? `projectId=${encodeURIComponent(projectId)}` : `sessionId=${encodeURIComponent(sessionId)}`
      report(store, true)
      let state
      try {
        state = await request(`/view?${query}`)
      } catch (error) {
        report(store, false)
        if (store.generation !== generation) return
        store.loadError = failure(error)
        publish(store)
        return
      }
      if (!current(store, generation, mode === 'project' ? projectId : null)) return
      applyView(store, state)
      openStream(store)
    }

    /** A project picked from the header, on a project-keyed store. */
    function selectProject(store, projectId) {
      return resolveSession(store, null, { mode: 'project', projectId })
    }

    /** Re-read whatever resolution the store uses (retry, transport recovery). */
    function retry(store) {
      if (store.attached === 0) return
      if (store.mode === 'project' && store.projectId !== null) {
        return selectProject(store, store.projectId)
      }
      if (store.sessionId !== null) return resolveSession(store, store.sessionId)
      return Promise.resolve()
    }

    /**
     * Apply a BoardView to a store. `expected` is the project the request was
     * about; omit it only for a first resolve, which adopts the view's own id
     * (a fresh Session store has no project to compare against yet).
     */
    function applyView(store, state, expected) {
      if (state === null || typeof state !== 'object') return false
      const projectId = state.project?.projectId
      if (expected !== undefined && projectId !== undefined && projectId !== expected) return false
      if (typeof projectId === 'string' && projectId !== '') store.projectId = projectId
      store.view = state
      store.loadError = null
      store.streamError = null
      publish(store)
      return true
    }

    /** A failed request as the store keeps it. */
    const failure = (error) => (error instanceof Error && typeof error.code === 'string' ? error : new BoardError('network', String(error)))

    /**
     * Open the project's SSE stream. Its first frame is the current view. The
     * backoff resets only after the stream stayed healthy for {@link HEALTHY_MS},
     * not on a frame, so a Host that accepts and immediately drops keeps backing off.
     */
    function openStream(store, { resync = false } = {}) {
      closeStream(store, { keepBackoff: true })
      if (store.attached === 0 || store.projectId === null || typeof EventSource === 'undefined') return
      const generation = store.generation
      const projectId = store.projectId
      let source
      try {
        source = new EventSource(`${BASE}/stream?projectId=${encodeURIComponent(projectId)}`)
      } catch (error) {
        store.streamError = new BoardError('network', String(error?.message ?? error))
        publish(store)
        scheduleReconnect(store)
        return
      }
      store.source = source
      let needView = resync === true
      // A resync request is spent by this connection.
      store.resync = false
      const onFrame = (event) => {
        if (store.generation !== generation || store.projectId !== projectId || store.attached === 0) return
        let payload
        try {
          payload = JSON.parse(String(event?.data))
        } catch {
          return
        }
        if (payload === null || typeof payload !== 'object' || payload.v !== 1) return
        if (store.connected !== true) {
          store.connected = true
          publish(store)
        }
        // A complete view arrived: no resync read is needed for this connection.
        if (needView === true && payload.updatedAt !== undefined) needView = false
        if (store.source === source && applyView(store, payload)) store.streamRevision += 1
        closeHealthTimer(store)
        let healthy = false
        store.onHealthy = () => {
          // Once this connection reset the backoff, later frames must not re-arm it.
          if (healthy || store.source !== source) return
          healthy = true
          store.attempt = 0
          store.reconnectDelayMs = null
        }
        store.healthyTimer = scheduleFor(store).setTimeout(store.onHealthy, HEALTHY_MS)
      }
      store.onFrame = onFrame
      source.onmessage = onFrame
      source.onopen = () => {
        if (store.generation !== generation || store.projectId !== projectId) return
        if (!store.connected) {
          store.connected = true
          publish(store)
        }
        if (needView) {
          needView = false
          // Resuming after an outage: one REST read covers a Host that restarted.
          void resyncView(store, generation, projectId)
        }
      }
      source.onerror = () => {
        if (store.generation !== generation || store.projectId !== projectId) return
        // EventSource retries on its own schedule and hides the count; close it
        // and own the backoff so the delay is visible.
        source.close()
        closeHealthTimer(store)
        if (store.source === source) {
          store.source = null
          store.onFrame = null
        }
        store.connected = false
        store.streamError = store.streamError ?? new BoardError('network', 'The live stream was interrupted.')
        publish(store)
        scheduleReconnect(store)
      }
    }

    /** One REST read on a resumed stream; a failure means the project is gone. */
    async function resyncView(store, generation, projectId) {
      report(store, true)
      let state
      try {
        state = await request(`/view?projectId=${encodeURIComponent(projectId)}`)
      } catch (error) {
        report(store, false)
        if (!current(store, generation, projectId)) return
        store.loadError = failure(error)
        store.view = null
        publish(store)
        return
      }
      if (!current(store, generation, projectId)) return
      applyView(store, state)
    }

    function scheduleReconnect(store) {
      if (store.attached === 0 || store.projectId === null) return
      if (store.retryTimer !== null) scheduleFor(store).clearTimeout(store.retryTimer)
      const delay = backoffDelay(store.attempt)
      store.attempt += 1
      store.reconnectDelayMs = delay
      publish(store)
      store.retryTimer = scheduleFor(store).setTimeout(() => {
        store.retryTimer = null
        if (store.attached === 0) return
        if (store.view === null) {
          // Nothing usable on screen: the resolution is the cheapest way back.
          void retry(store)
          return
        }
        openStream(store, { resync: store.resync })
      }, delay)
    }

    /**
     * One mutation on one project. The store is captured BEFORE the request:
     * the answer applies only when the generation and project are still the
     * ones the action was taken on, so a slow answer never lands on another
     * project the user switched to meanwhile.
     */
    async function mutate(store, projectId, path, { method = 'POST', body } = {}) {
      if (store === null || projectId === null || projectId === '') throw new BoardError('missing-project', 'No project selected.')
      const generation = store.generation
      const streamRevision = store.streamRevision
      report(store, true)
      let state
      try {
        state = await request(path, { method, body })
      } finally {
        report(store, false)
      }
      if (current(store, generation, projectId)) {
        if (store.streamRevision === streamRevision || (state?.viewRevision > (store.view?.viewRevision ?? Infinity))) applyView(store, state, projectId)
        return store.view
      }
      return state
    }

    const emptyAttention = () => ({ questions: [], drafts: new Map(), pending: new Set(), errors: new Map(), loadError: null })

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

    /** The lifetime of one mounted project attention section. */
    const canCheckDelivery = reply => reply?.status === 'in_progress' || reply?.status === 'uncertain'

    function createAttention(projectId, onChange, timeoutMs = 10_000) {
      const state = emptyAttention()
      const unconfirmed = new Map()
      let active = true
      let listing = null
      let mutation = null
      let submitting = false
      const publish = () => {
        if (active) onChange({ ...state, drafts: new Map(state.drafts), pending: new Set(state.pending), errors: new Map(state.errors) })
      }

      function stopListing() {
        const old = listing
        listing = null
        old?.cancel()
      }

      function refresh() {
        if (!active || submitting) return
        if (listing !== null) return listing.done
        const read = boundedAttentionRequest(`/questions?projectId=${encodeURIComponent(projectId)}`, timeoutMs)
        listing = read
        read.done = read.result.then((payload) => {
          if (listing !== read) return
          if (!Array.isArray(payload.questions)) throw new BoardError('request', 'Invalid question list.')
          state.questions = payload.questions
          for (const { id, reply } of state.questions) {
            const before = unconfirmed.get(id)
            if (!before || !reply || (before.action === 'retry' && reply.status === 'failed'
              && reply.reason === before.reason)) continue
            unconfirmed.delete(id)
            if (before.action === 'reply' && reply.text !== before.text) {
              state.errors.set(id, new BoardError('reply-conflict', 'A different reply was already saved.'))
              continue
            }
            state.errors.delete(id)
            if (before.action === 'reply' && state.drafts.get(id) === before.text) state.drafts.delete(id)
          }
          state.loadError = null
          publish()
        }).catch((error) => {
          if (listing !== read) return
          state.loadError = error
          publish()
        }).finally(() => {
          if (listing === read) listing = null
        })
        return read.done
      }

      function draft(id, text) {
        if (!active || state.pending.has(id)) return
        state.drafts.set(id, text)
        publish()
      }

      async function submit(id, action) {
        if (!active || submitting) return
        const text = state.drafts.get(id) ?? ''
        const allowed = () => {
          const question = state.questions.find(item => item.id === id)
          return action === 'reply' ? question?.reply === null && text.trim() !== ''
            : action === 'retry' ? question?.reply?.status === 'failed'
              : action === 'reconcile' && canCheckDelivery(question?.reply)
        }
        if (!allowed()) return
        submitting = true
        stopListing()
        const before = state.questions.find(item => item.id === id).reply
        unconfirmed.delete(id)
        state.pending.add(id)
        state.errors.delete(id)
        publish()
        try {
          mutation = boundedAttentionRequest(`/questions/${encodeURIComponent(id)}/${action}`, timeoutMs, {
            method: 'POST', body: action === 'reply' ? { projectId, text } : { projectId },
          })
          const result = await mutation.result
          if (!active) return
          if (result.id !== id || !result.reply) throw new BoardError('request', 'Invalid question reply.')
          state.questions = state.questions.map(item => item.id === id ? result : item)
          if (action === 'reply') {
            if (result.reply.text !== text) throw new BoardError('reply-conflict', 'A different reply was already saved.')
            state.drafts.delete(id)
          }
        } catch (error) {
          if (active) {
            state.errors.set(id, error)
            unconfirmed.set(id, action === 'reply' ? { action, text } : { action, reason: before?.reason })
          }
        } finally {
          mutation = null
          submitting = false
          state.pending.delete(id)
          publish()
          // Also refresh on errors: a response may have been lost after saving.
          await refresh()
        }
      }

      return { refresh, draft, submit, dispose: () => {
        active = false
        stopListing()
        mutation?.cancel()
      } }
    }

