    /* ── milestone feedback inbox (SPEC §10.2) ───────────────────────────── */

    /**
     * Pending-count cache of GET /projects/:projectId/feedback, by project:
     * one storage-only request per board view, never one list per milestone.
     * @type {Map<string, Record<string, { pending: number, linked: number, closed: number, prepared: number }>>}
     */
    const FEEDBACK_COUNTS = new Map()

    /** GET /projects/:projectId/feedback → `{ [milestoneId]: counts }`, cached for the board render. */
    async function loadFeedbackCounts(projectId) {
      const payload = await request(`/projects/${encodeURIComponent(projectId)}/feedback`)
      const counts = payload?.counts !== null && typeof payload?.counts === 'object' ? payload.counts : {}
      FEEDBACK_COUNTS.set(projectId, counts)
      return counts
    }

    /**
     * Unsent inbox drafts by `projectId\nmilestoneId`, in page memory: an inbox
     * unmounts when its milestone disappears (e.g. the base branch is briefly
     * unreadable), and the next inbox of that milestone restores its forms and
     * text. `nonce` is the last Give-feedback request already opened, so a
     * remount does not replay it. A save or an explicit cancel forgets a draft.
     * @type {Map<string, { drafts: Map<string, object>, forms: Map<string, string>, filter: string, nonce: number }>}
     */
    const FEEDBACK_DRAFTS = new Map()
    /** Open inboxes per project (`{ [milestoneId]: { nonce, sourceTaskId } }`), kept across a board remount. */
    const OPEN_INBOXES = new Map()
    /** Give-feedback requests, numbered page-wide: closing an inbox never makes a new click look already handled. */
    let captureRequests = 0
    /**
     * The live inbox per draft key: a request that a closed inbox finishes
     * drops the saved draft from the inbox that restored it meanwhile.
     * @type {Map<string, { dropSent: (key: string, formId: string | undefined, sent: string) => void }>}
     */
    const LIVE_INBOXES = new Map()
    const draftKey = (projectId, milestoneId) => `${projectId}\n${milestoneId}`
    /** Whether a saved inbox holds text the user typed. */
    const hasUnsentText = saved => [...(saved?.drafts?.values() ?? [])].some(values => Object.entries(values ?? {})
      .some(([field, value]) => field !== 'sourceTaskId' && field !== 'destinationMilestoneId' && field !== 'category' && nonBlankText(value)))
    const nonBlankText = value => typeof value === 'string' && value.trim() !== ''
    /** Milestones of `projectId` with unsent feedback text, in insertion order. */
    function keptDraftMilestones(projectId) {
      const out = []
      for (const [key, saved] of FEEDBACK_DRAFTS) {
        const cut = key.indexOf('\n')
        if (key.slice(0, cut) === projectId && hasUnsentText(saved)) out.push(key.slice(cut + 1))
      }
      return out
    }

    const FEEDBACK_CATEGORIES = ['bug', 'addition', 'change']
    const nonBlank = value => typeof value === 'string' && value.trim() !== ''
    /** A pending item with a prepared follow-up task: link/close are locked until it resolves. */
    const isConverting = item => item?.status === 'pending' && item.conversion !== undefined && item.conversion !== null
    /** 503s and a silent Host are worth retrying as they are; 4xx answers are not. */
    /** A linked item whose target is its own prepared follow-up task (linked by publication, not by hand). */
    const isPublishedFollowUp = item => item?.status === 'linked' && typeof item.conversion?.taskId === 'string'
      && item.conversion.taskId === item.resolution?.targetTaskId
    const isRetryable = error => error?.code === 'network' || (typeof error?.status === 'number' && error.status >= 500)

    const emptyInbox = () => ({
      items: [], loaded: false, loadError: null, filter: 'pending', busy: null,
      errors: new Map(), drafts: new Map(), forms: new Map(), notices: new Map(),
    })

    /**
     * The lifetime of one open milestone inbox, like `createAttention`: the
     * board renders `FeedbackInboxContent` from the published state. Every
     * draft (capture text, reason, title, criteria) lives here until its
     * request succeeds, so a failure or a 409 never discards the user's text.
     * One request at a time; a listing that started before a mutation is
     * dropped. `onLinked` runs whenever an item became linked (manual link,
     * Check publication, cancel-turned-link, or a listing that reconciled a
     * draft) so the board can force a reload; `onChanged` after every
     * mutation, so the counts refresh. While `sessions()` is true, sending
     * feedback also opens an agent session (unless the capture form's
     * `openSession` is false) and a pending item offers Open a session;
     * `onSession(sessionId)` runs for every session the Host opened (M6.4).
     * @param {string} projectId @param {string} milestoneId
     * @param {(state: ReturnType<typeof emptyInbox>) => void} onChange
     * @param {{ onLinked?: () => void, onChanged?: () => void, sessions?: () => boolean, onSession?: (sessionId: string) => void }} [callbacks]
     */
    function createFeedbackInbox(projectId, milestoneId, onChange, { onLinked, onChanged, sessions = () => false, onSession } = {}) {
      const state = emptyInbox()
      const memoryKey = draftKey(projectId, milestoneId)
      const saved = FEEDBACK_DRAFTS.get(memoryKey)
      if (saved !== undefined) {
        state.drafts = new Map([...saved.drafts].map(([key, values]) => [key, { ...values }]))
        state.forms = new Map(saved.forms)
        state.filter = saved.filter === 'history' ? 'history' : 'pending'
      }
      let handledNonce = saved?.nonce ?? 0
      /** Mirror the drafts into page memory (only while this inbox is the live one). */
      const remember = () => {
        if (state.drafts.size === 0 && state.forms.size === 0 && state.filter === 'pending' && handledNonce === 0) FEEDBACK_DRAFTS.delete(memoryKey)
        else FEEDBACK_DRAFTS.set(memoryKey, { drafts: new Map([...state.drafts].map(([key, values]) => [key, { ...values }])), forms: new Map(state.forms), filter: state.filter, nonce: handledNonce })
      }
      /**
       * A request that finished after this inbox closed still forgets the
       * draft it sent: in page memory and in the live inbox that restored it,
       * unless that copy was edited since (`sent` is the draft as sent).
       */
      const forget = (key, formId, sent) => {
        const live = LIVE_INBOXES.get(memoryKey)
        if (live !== undefined && live !== self) {
          live.dropSent(key, formId, sent)
          return
        }
        const entry = FEEDBACK_DRAFTS.get(memoryKey)
        if (entry === undefined) return
        entry.drafts.delete(key)
        if (formId !== undefined) entry.forms.delete(formId)
      }
      const self = {
        dropSent(key, formId, sent) {
          if (!active || JSON.stringify(state.drafts.get(key) ?? null) !== sent) return
          state.drafts.delete(key)
          if (formId !== undefined) state.forms.delete(formId)
          publish()
        },
      }
      LIVE_INBOXES.set(memoryKey, self)
      const lastAction = new Map()
      let active = true
      let listing = null
      let listingEpoch = -1
      let epoch = 0
      const project = encodeURIComponent(projectId)
      const listPath = `/projects/${project}/milestones/${encodeURIComponent(milestoneId)}/feedback`
      const itemPath = (id, action) => `/projects/${project}/feedback/${encodeURIComponent(id)}/${action}`
      const publish = () => {
        if (active) {
          remember()
          onChange({
            ...state, items: [...state.items], errors: new Map(state.errors), drafts: new Map(state.drafts),
            forms: new Map(state.forms), notices: new Map(state.notices),
          })
        }
      }
      const call = (fn) => {
        try {
          fn?.()
        } catch {
          // A board callback never breaks the inbox.
        }
      }
      const find = id => state.items.find(item => item.id === id)
      const sessionsOn = () => {
        try {
          return sessions() === true
        } catch {
          return false
        }
      }
      /**
       * The `session` part of an answer: a notice on the item for an opened
       * session, or its error with Open a session as the retry.
       */
      const adoptSession = (itemId, session) => {
        if (typeof itemId !== 'string' || session === null || typeof session !== 'object') return
        if (typeof session.sessionId === 'string' && session.sessionId !== '') {
          state.errors.delete(itemId)
          state.notices.set(`session:${itemId}`, session.kickoff?.ok === false
            ? { key: 'sessionKickoffFailed', session: session.sessionId, code: String(session.kickoff.code ?? 'error') }
            : { key: 'sessionOpened', session: session.sessionId })
          call(() => onSession?.(session.sessionId))
        } else if (session.error !== null && typeof session.error === 'object') {
          const error = session.error
          state.errors.set(itemId, new BoardError(String(error.code ?? 'start-failed'), String(error.message ?? ''), typeof error.status === 'number' ? error.status : undefined))
          state.notices.set(`session:${itemId}`, { key: 'sessionFailed' })
          lastAction.set(itemId, { action: 'session', id: itemId })
        }
      }
      /** Swap in the latest record; report a fresh link. */
      const adopt = (record) => {
        if (record === null || typeof record !== 'object' || typeof record.id !== 'string') return false
        const before = find(record.id)
        state.items = before === undefined ? [...state.items, record] : state.items.map(item => (item.id === record.id ? record : item))
        return record.status === 'linked' && before?.status !== 'linked'
      }

      function refresh() {
        if (!active || state.busy !== null) return Promise.resolve()
        // A listing started before a mutation is dropped on arrival: list again after it.
        if (listing !== null) return listingEpoch === epoch ? listing : listing.then(() => refresh())
        const started = epoch
        listingEpoch = started
        listing = request(listPath).then((payload) => {
          if (!active || started !== epoch) return
          if (!Array.isArray(payload?.feedback)) throw new BoardError('request', 'Invalid feedback list.')
          const before = new Map(state.items.map(item => [item.id, item]))
          state.items = payload.feedback.filter(item => item !== null && typeof item === 'object' && typeof item.id === 'string')
          // Listing reconciles prepared drafts on the Host, the first listing too: a follow-up
          // task that became linked here changed the roadmap.
          const linkedNow = state.items.some(item => isPublishedFollowUp(item) && before.get(item.id)?.status !== 'linked')
          state.loaded = true
          state.loadError = null
          publish()
          if (linkedNow) call(onLinked)
          call(onChanged)
        }).catch((error) => {
          if (!active || started !== epoch) return
          state.loadError = failure(error)
          publish()
        }).finally(() => {
          listing = null
        })
        return listing
      }

      function setFilter(filter) {
        if (!active || (filter !== 'pending' && filter !== 'history')) return
        state.filter = filter
        publish()
      }

      /** Open the capture form; from a done task, with that task as the source (text typed so far is kept). */
      function openCapture(sourceTaskId = null) {
        if (!active) return
        const current = state.drafts.get('capture') ?? { text: '', category: '' }
        state.drafts.set('capture', { ...current, sourceTaskId: typeof sourceTaskId === 'string' ? sourceTaskId : '' })
        state.errors.delete('capture')
        publish()
      }

      /** A Give-feedback request (`nonce`), opened once even across remounts. True when it opened now. */
      function captureRequested(nonce, sourceTaskId) {
        if (!active || !(Number(nonce) > handledNonce)) return false
        handledNonce = Number(nonce)
        openCapture(sourceTaskId)
        return true
      }

      function cancelCapture() {
        if (!active || state.busy === 'capture') return
        state.drafts.delete('capture')
        state.errors.delete('capture')
        publish()
      }

      /** Open one item's link / close / convert form. */
      function openForm(id, kind) {
        const item = find(id)
        if (!active || item === undefined || !['link', 'close', 'convert'].includes(kind)) return
        const key = `${kind}:${id}`
        if (!state.drafts.has(key)) {
          state.drafts.set(key, kind === 'link' ? { targetTaskId: '' }
            : kind === 'close' ? { reason: '' }
              : { title: '', criteria: '', destinationMilestoneId: item.milestoneId })
        }
        state.forms.set(id, kind)
        publish()
      }

      /** Close a form and drop what it held (an explicit Cancel). */
      function closeForm(id) {
        if (!active || state.busy === id) return
        const kind = state.forms.get(id)
        if (kind !== undefined) state.drafts.delete(`${kind}:${id}`)
        state.forms.delete(id)
        publish()
      }

      function draft(key, patch) {
        if (!active || state.busy === key || state.busy === key.slice(key.indexOf(':') + 1)) return
        state.drafts.set(key, { ...(state.drafts.get(key) ?? {}), ...patch })
        publish()
      }

      /** The request one action makes, or null when its input is not ready. */
      function requestFor(action, id) {
        if (action === 'add') {
          const capture = state.drafts.get('capture')
          if (!nonBlank(capture?.text)) return null
          const body = { text: capture.text }
          if (FEEDBACK_CATEGORIES.includes(capture.category)) body.category = capture.category
          if (nonBlank(capture.sourceTaskId)) body.sourceTaskId = capture.sourceTaskId
          if (sessionsOn() && capture.openSession !== false) body.openSession = true
          return { key: 'capture', path: listPath, body }
        }
        const item = find(id)
        if (item === undefined || item.status !== 'pending') return null
        if (action === 'session') return sessionsOn() ? { key: id, path: itemPath(id, 'session'), body: {} } : null
        const version = item.version
        if (action === 'link' || action === 'close' || action === 'convert') {
          if (isConverting(item)) return null
          const values = state.drafts.get(`${action}:${id}`)
          if (action === 'link') return nonBlank(values?.targetTaskId) ? { key: id, path: itemPath(id, 'resolve'), body: { version, targetTaskId: values.targetTaskId } } : null
          if (action === 'close') return nonBlank(values?.reason) ? { key: id, path: itemPath(id, 'resolve'), body: { version, reason: values.reason } } : null
          if (!convertReady(values)) return null
          return { key: id, path: itemPath(id, 'conversion'), body: {
            version, title: values.title, criteria: values.criteria,
            destinationMilestoneId: nonBlank(values.destinationMilestoneId) ? values.destinationMilestoneId : item.milestoneId,
          } }
        }
        if (!isConverting(item)) return null
        if (action === 'regenerate') return { key: id, path: itemPath(id, 'conversion'), body: { version, regenerate: true } }
        if (action === 'cancel') return { key: id, path: itemPath(id, 'conversion'), body: { version, cancel: true } }
        if (action === 'reconcile') return { key: id, path: itemPath(id, 'reconcile'), body: {} }
        return null
      }

      /**
       * POST one action. Success adopts the answer and clears that form; a
       * failure keeps every draft, and a 409 adopts the latest record the Host
       * returned so the item shows its real state.
       * @param {'add'|'link'|'close'|'convert'|'regenerate'|'cancel'|'reconcile'|'session'} action
       * @param {string | null} [id]
       */
      async function submit(action, id = null) {
        if (!active || state.busy !== null) return
        const next = requestFor(action, id)
        if (next === null) return
        const { key, path, body } = next
        const formKey = action === 'add' ? 'capture' : `${action}:${id}`
        const sent = JSON.stringify(state.drafts.get(formKey) ?? null)
        lastAction.set(key, { action, id })
        epoch += 1
        state.busy = key
        state.errors.delete(key)
        state.notices.delete(key)
        if (action === 'session') state.notices.delete(`session:${id}`)
        publish()
        let linked = false
        let changed = false
        try {
          const result = await request(path, { method: 'POST', body })
          // A closed inbox still reports what happened: the board reloads and recounts.
          linked = adopt(result?.feedback) || result?.state === 'linked'
          changed = true
          if (result?.session !== undefined) adoptSession(result?.feedback?.id ?? id, result.session)
          if (action === 'add') {
            state.drafts.delete('capture')
            forget('capture', undefined, sent)
          }
          if (action === 'link' || action === 'close' || action === 'convert') {
            state.drafts.delete(`${action}:${id}`)
            state.forms.delete(id)
            forget(`${action}:${id}`, id, sent)
          }
          if (action === 'reconcile') state.notices.set(key, 'checked')
          // db mode (M12.3): the follow-up task was written into the stored roadmap and the item linked in place.
          if (typeof result?.task?.id === 'string') state.notices.set(`added:${result.feedback?.id ?? id}`, result.task.id)
          if (lastAction.get(key)?.action === action) lastAction.delete(key)
        } catch (error) {
          state.errors.set(key, failure(error))
          const latest = error?.details?.feedback
          if (latest !== undefined) {
            linked = adopt(latest)
            changed = true
          }
        } finally {
          state.busy = null
          publish()
        }
        if (linked) call(onLinked)
        if (changed) call(onChanged)
        // A listing dropped by this mutation never loaded the inbox: list now.
        if (active && !state.loaded) void refresh()
      }

      /** Resend the last failed action of `key` ('capture' or an item id) with the text it still holds. */
      function retry(key) {
        const last = lastAction.get(key)
        if (last === undefined) return Promise.resolve()
        return submit(last.action, last.id)
      }

      /** Copy prepared Markdown; the browser may refuse (no clipboard, no permission). */
      async function copy(id, text) {
        let ok = false
        try {
          const clipboard = globalThis.navigator?.clipboard
          if (typeof clipboard?.writeText === 'function') {
            await clipboard.writeText(String(text))
            ok = true
          }
        } catch {
          ok = false
        }
        if (!active) return
        state.notices.set(id, ok ? 'copied' : 'copyFailed')
        publish()
      }

      // A restored inbox shows its drafts before the first listing answers.
      if (saved !== undefined) publish()

      return { refresh, setFilter, openCapture, captureRequested, cancelCapture, openForm, closeForm, draft, submit, retry, copy, dispose: () => {
        active = false
        if (LIVE_INBOXES.get(memoryKey) === self) LIVE_INBOXES.delete(memoryKey)
      } }
    }

    /** A follow-up title is one nonblank line; criteria are nonblank (one or more lines). */
    function convertReady(values) {
      return nonBlank(values?.title) && !/[\r\n]/.test(values.title) && nonBlank(values?.criteria)
    }

