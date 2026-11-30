    /* ── revisions (M3.3) ─────────────────────────────────────────────────── */

    /** Revision types in board order; also the copy keys `revision.type.*`. */
    const REVISION_TYPES = ['spec', 'plan']
    /** Above this many line pairs the comparison shows a notice instead of a diff. */
    const MAX_DIFF_CELLS = 4_000_000

    const emptyRevisions = (projectId = null) => ({
      projectId, list: [], loaded: false, pendingDecision: null, loadError: null, contents: new Map(), drafts: new Map(), pending: null, errors: new Map(), decided: new Map(),
      // M4.1: artifact sources by artifact ID; feedback drafts, targets, errors and confirmations by revision ID.
      artifacts: new Map(), feedbackDrafts: new Map(), feedbackTargets: new Map(), pendingFeedback: null, feedbackErrors: new Map(), feedbackSent: new Map(),
    })

    /**
     * The lifetime of one project's revision list on the board: the summaries
     * (GET /projects/:id/revisions), each revision's content on demand, the
     * reason drafts, and one decision at a time. A decision carries the
     * decision version its row showed, so a stale row is refused (409) and the
     * list is re-read instead of overwriting a newer decision. Artifacts and
     * feedback (M4.1) belong to the revision row that lists them.
     */
    function createRevisions(projectId, onChange, timeoutMs = 10_000) {
      const state = emptyRevisions(projectId)
      const base = `/projects/${encodeURIComponent(projectId)}/revisions`
      const artifactBase = `/projects/${encodeURIComponent(projectId)}/artifacts`
      const loading = new Map()
      const artifactLoads = new Map()
      let feedbackMutation = null
      let active = true
      let listing = null
      // A refresh asked for while a read is in flight: that read may predate the change.
      let dirty = false
      let mutation = null
      const publish = () => {
        if (active) {
          onChange({
            ...state, contents: new Map(state.contents), drafts: new Map(state.drafts), errors: new Map(state.errors), decided: new Map(state.decided),
            artifacts: new Map(state.artifacts), feedbackDrafts: new Map(state.feedbackDrafts), feedbackTargets: new Map(state.feedbackTargets),
            feedbackErrors: new Map(state.feedbackErrors), feedbackSent: new Map(state.feedbackSent),
          })
        }
      }

      function stopListing() {
        const old = listing
        listing = null
        old?.cancel()
      }

      function refresh() {
        if (!active || state.pending !== null || state.pendingFeedback !== null) return Promise.resolve()
        if (listing !== null) {
          dirty = true
          return listing.done
        }
        dirty = false
        const read = boundedAttentionRequest(base, timeoutMs)
        listing = read
        read.done = read.result.then((payload) => {
          if (listing !== read) return
          if (!Array.isArray(payload?.revisions)) throw new BoardError('request', 'Invalid revision list.')
          state.list = payload.revisions
          state.loaded = true
          state.loadError = null
          publish()
        }).catch((error) => {
          if (listing !== read) return
          state.loadError = error
          publish()
        }).finally(() => {
          if (listing !== read) return
          listing = null
          if (dirty) return refresh()
        })
        return read.done
      }

      /** Read one revision's content once; a failure can be retried by asking again. */
      function load(id) {
        if (!active) return Promise.resolve()
        const known = state.contents.get(id)
        if (typeof known?.content === 'string') return Promise.resolve()
        if (loading.has(id)) return loading.get(id).done
        const read = boundedAttentionRequest(`${base}/${encodeURIComponent(id)}`, timeoutMs)
        loading.set(id, read)
        state.contents.set(id, { loading: true })
        publish()
        read.done = read.result.then((row) => {
          if (!active) return
          if (row?.id !== id || typeof row.content !== 'string') throw new BoardError('request', 'Invalid revision.')
          state.contents.set(id, { content: row.content })
        }).catch((error) => {
          if (active) state.contents.set(id, { error })
        }).finally(() => {
          loading.delete(id)
          publish()
        })
        return read.done
      }

      function draft(id, text) {
        if (!active || state.pending === id) return
        state.drafts.set(id, String(text))
        publish()
      }

      /** Approve or request changes on one exact revision, as its row showed it. */
      async function decide(id, decision) {
        if (!active || state.pending !== null) return
        const row = state.list.find(item => item.id === id)
        const version = row?.decision?.version
        if (!Number.isSafeInteger(version)) return
        const reason = state.drafts.get(id) ?? ''
        if (decision !== 'approve' && (decision !== 'request-changes' || reason.trim() === '')) return
        stopListing()
        state.pending = id
        state.pendingDecision = decision
        state.errors.delete(id)
        state.decided.delete(id)
        publish()
        try {
          mutation = boundedAttentionRequest(`${base}/${encodeURIComponent(id)}/decision`, timeoutMs, {
            method: 'POST',
            body: reason.trim() === '' ? { decision, expectedVersion: version } : { decision, reason, expectedVersion: version },
          })
          const result = await mutation.result
          if (!active) return
          if (result?.revisionId !== id) throw new BoardError('request', 'Invalid decision.')
          state.list = state.list.map(item => item.id === id ? { ...item, decision: result } : item)
          state.decided.set(id, decision)
          if (state.drafts.get(id) === reason) state.drafts.delete(id)
        } catch (error) {
          if (active) state.errors.set(id, error)
        } finally {
          mutation = null
          state.pending = null
          state.pendingDecision = null
          publish()
          // Also after an error: a stale row needs the newer decision; a lost answer may have saved.
          await refresh()
        }
      }

      /** Read one artifact's source once (M4.1); a failure can be retried by asking again. */
      function loadArtifact(id) {
        if (!active) return Promise.resolve()
        const known = state.artifacts.get(id)
        if (typeof known?.content === 'string') return Promise.resolve()
        if (artifactLoads.has(id)) return artifactLoads.get(id).done
        const read = boundedAttentionRequest(`${artifactBase}/${encodeURIComponent(id)}`, timeoutMs)
        artifactLoads.set(id, read)
        state.artifacts.set(id, { loading: true })
        publish()
        read.done = read.result.then((row) => {
          if (!active) return
          if (row?.id !== id || typeof row.content !== 'string') throw new BoardError('request', 'Invalid artifact.')
          state.artifacts.set(id, { content: row.content })
        }).catch((error) => {
          if (active) state.artifacts.set(id, { error })
        }).finally(() => {
          artifactLoads.delete(id)
          publish()
        })
        return read.done
      }

      function draftFeedback(id, text) {
        if (!active || state.pendingFeedback === id) return
        state.feedbackDrafts.set(id, String(text))
        state.feedbackSent.delete(id)
        publish()
      }

      /** Point the feedback draft of a revision at one of its artifacts, or ('') at the revision itself. */
      function targetFeedback(id, artifactId) {
        if (!active || state.pendingFeedback === id) return
        if (artifactId === '' || artifactId === null || artifactId === undefined) state.feedbackTargets.delete(id)
        else state.feedbackTargets.set(id, String(artifactId))
        publish()
      }

      /** Save the feedback draft on exactly this revision (M4.1). */
      async function sendFeedback(id) {
        if (!active || state.pendingFeedback !== null) return
        const row = state.list.find(item => item.id === id)
        if (row === undefined) return
        const text = state.feedbackDrafts.get(id) ?? ''
        if (text.trim() === '') return
        // The target is picked from this row's own artifacts; the Host refuses any other.
        const artifactId = state.feedbackTargets.get(id) ?? ''
        stopListing()
        state.pendingFeedback = id
        state.feedbackErrors.delete(id)
        state.feedbackSent.delete(id)
        publish()
        try {
          feedbackMutation = boundedAttentionRequest(`${base}/${encodeURIComponent(id)}/feedback`, timeoutMs, {
            method: 'POST',
            body: artifactId === '' ? { text } : { text, artifactId },
          })
          const result = await feedbackMutation.result
          if (!active) return
          const entry = result?.feedback
          if (entry?.revisionId !== id || typeof entry.id !== 'string') throw new BoardError('request', 'Invalid feedback.')
          state.list = state.list.map(item => item.id === id
            ? { ...item, feedback: [...(Array.isArray(item.feedback) ? item.feedback : []).filter(other => other?.id !== entry.id), entry] }
            : item)
          state.feedbackSent.set(id, true)
          if (state.feedbackDrafts.get(id) === text) state.feedbackDrafts.delete(id)
        } catch (error) {
          if (active) state.feedbackErrors.set(id, error)
        } finally {
          feedbackMutation = null
          state.pendingFeedback = null
          publish()
          // Also after an error: a lost answer may have saved.
          await refresh()
        }
      }

      return { refresh, load, draft, decide, loadArtifact, draftFeedback, targetFeedback, sendFeedback, dispose: () => {
        active = false
        stopListing()
        mutation?.cancel()
        feedbackMutation?.cancel()
        for (const read of loading.values()) read.cancel()
        loading.clear()
        for (const read of artifactLoads.values()) read.cancel()
        artifactLoads.clear()
      } }
    }

    /** The card handler for a project's revisions, or undefined while the list belongs to another project. */
    function revisionsHandle(projectId, view, revisions) {
      return projectId !== null && view?.project?.projectId === projectId && revisions?.state?.projectId === projectId
        ? { state: revisions.state, controls: revisions.controls } : undefined
    }

    /** One task's revisions, grouped by type in board order (the list arrives sorted by version). */
    function revisionGroups(list, taskId) {
      const rows = (Array.isArray(list) ? list : []).filter(row => row?.taskId === taskId && REVISION_TYPES.includes(row.type))
      return REVISION_TYPES.map(type => ({ type, rows: rows.filter(row => row.type === type) })).filter(group => group.rows.length > 0)
    }

    /** `approve`, `request-changes`, or `undecided` for a summary row. */
    function decisionState(row) {
      const current = row?.decision?.current?.decision
      return current === 'approve' || current === 'request-changes' ? current : 'undecided'
    }

    /**
     * A line diff of two texts (LCS over the lines between the common prefix
     * and suffix). `null` when the middle is too large to compare.
     * @param {string} before @param {string} after
     * @returns {{ kind: 'same'|'add'|'del', text: string }[] | null}
     */
    function lineDiff(before, after) {
      const a = String(before).split('\n')
      const b = String(after).split('\n')
      let start = 0
      while (start < a.length && start < b.length && a[start] === b[start]) start += 1
      let endA = a.length
      let endB = b.length
      while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA -= 1
        endB -= 1
      }
      const n = endA - start
      const m = endB - start
      if (n * m > MAX_DIFF_CELLS) return null
      const width = m + 1
      const table = new Uint32Array((n + 1) * width)
      for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
          table[i * width + j] = a[start + i] === b[start + j]
            ? table[(i + 1) * width + j + 1] + 1
            : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
        }
      }
      const ops = a.slice(0, start).map(text => ({ kind: 'same', text }))
      let i = 0
      let j = 0
      while (i < n && j < m) {
        if (a[start + i] === b[start + j]) {
          ops.push({ kind: 'same', text: a[start + i] })
          i += 1
          j += 1
        } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
          ops.push({ kind: 'del', text: a[start + i] })
          i += 1
        } else {
          ops.push({ kind: 'add', text: b[start + j] })
          j += 1
        }
      }
      for (; i < n; i += 1) ops.push({ kind: 'del', text: a[start + i] })
      for (; j < m; j += 1) ops.push({ kind: 'add', text: b[start + j] })
      for (const text of a.slice(endA)) ops.push({ kind: 'same', text })
      return ops
    }

    /** POST a task action and adopt the returned view (the stream confirms it). */
    function taskRequest(store, taskId, action, body, projectId) {
      return mutate(store, projectId, `/tasks/${encodeURIComponent(taskId)}/${action}`, {
        body: { projectId, ...body },
      })
    }

    /**
     * POST /tasks/:id/start. The answer is `{ sessionId, worktree?, branch?,
     * kickoff }`, not a BoardView, so the store keeps its view (the stream
     * brings the claim). Reports work like `taskRequest`.
     * @param {any} store
     * @param {string} taskId
     * @param {{ mode: 'new' | 'current', sessionId?: string }} body
     * @param {string | null} projectId
     */
    async function startRequest(store, taskId, body, projectId) {
      if (store === null || projectId === null || projectId === '') throw new BoardError('missing-project', 'No project selected.')
      report(store, true)
      try {
        return await request(`/tasks/${encodeURIComponent(taskId)}/start`, { method: 'POST', body: { projectId, ...body } })
      } finally {
        report(store, false)
      }
    }

    /**
     * `{ start: true }` from GET /capabilities, kept for the page load. Only a
     * yes is cached: a no or a failure is asked again on the next mount.
     */
    let CAPABILITIES = null

    /** @param {{ refresh?: boolean }} [options] @returns {Promise<{ start: boolean }>} */
    async function loadCapabilities({ refresh = false } = {}) {
      if (CAPABILITIES !== null && !refresh) return CAPABILITIES
      let start = false
      try {
        const payload = await request('/capabilities')
        start = payload?.start === true
      } catch {
        start = false
      }
      CAPABILITIES = start ? { start: true } : null
      return { start }
    }

    const START_OPEN_ATTEMPTS = 5
    const START_OPEN_DELAY_MS = 400
    const sleep = (ms) => new Promise(resolve => globalThis.setTimeout(resolve, ms))

    /**
     * Open a session the Host just created: the client may not list it yet, so
     * `{ ok: false }` is retried up to five attempts, 400 ms apart. Never rejects.
     * Once `isCancelled()` is true no further attempt is made, and the answer is
     * `{ ok: false, code: 'cancelled' }`, which callers do not report.
     * @param {(sessionId: string) => Promise<{ ok: boolean, code?: string }>} openSession
     * @param {string} sessionId
     * @param {{ wait?: (ms: number) => Promise<unknown>, isCancelled?: () => boolean }} [options]
     */
    async function openWithRetry(openSession, sessionId, { wait = sleep, isCancelled = () => false } = {}) {
      let result = { ok: false, code: 'open-failed' }
      for (let attempt = 1; attempt <= START_OPEN_ATTEMPTS; attempt += 1) {
        if (isCancelled()) return { ok: false, code: 'cancelled' }
        try {
          result = await openSession(sessionId)
        } catch (error) {
          result = { ok: false, code: String(error?.message ?? 'open-failed') }
        }
        if (result?.ok !== false || attempt === START_OPEN_ATTEMPTS) return result
        await wait(START_OPEN_DELAY_MS)
      }
      return result
    }

    /** POST /reload: re-read the base branch now. */
    function reloadProject(store, projectId) {
      return mutate(store, projectId, '/reload', { body: { projectId } })
    }

    /** PUT /projects/:projectId/settings. */
    function saveSettings(store, projectId, settings) {
      return mutate(store, projectId, `/projects/${encodeURIComponent(projectId)}/settings`, {
        method: 'PUT',
        body: settings,
      })
    }

    /** GET /projects. */
    async function loadProjects() {
      const payload = await request('/projects')
      return (Array.isArray(payload?.projects) ? payload.projects : []).filter(project => (
        project !== null && typeof project === 'object' && typeof project.projectId === 'string'
      ))
    }

    /** What a surface with no Session and no picked project reads. */
    const NO_STORE = Object.freeze({
      key: 'none', sessionId: null, projectId: null, view: null,
      loadError: new BoardError('missing-session', 'This tab needs a Session to resolve its project.'),
      streamError: null, connected: false, reconnectDelayMs: null, attached: false,
    })

    /** The React seat over one store; attaches for the component's lifetime. */
    function useBoard(store) {
      const state = useSyncExternalStore(
        (listener) => store === null ? () => {} : subscribeTo(store, listener),
        () => store?.snapshot ?? NO_STORE,
        () => store?.snapshot ?? NO_STORE,
      )
      useEffect(() => {
        if (store === null) return undefined
        attach(store)
        return () => detach(store)
      }, [store])
      return state
    }

