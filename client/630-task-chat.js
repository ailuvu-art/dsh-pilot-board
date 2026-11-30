    /* ── embedded task chat (spec 2026-11-30-embedded-task-chat) ──────────── */

    /** Reference-source label for `ctx.sessions.retain` (a free-form consumer id). */
    const CHAT_SOURCE = 'roadmap-task-chat'
    /** Session-scoped child slots: one per board entry (a slot has exactly one declarer). */
    const CHAT_SLOT_MAIN = 'roadmap.task.conversation'
    const CHAT_SLOT_SIDEBAR = 'roadmap.task.conversation.sidebar'
    const IDLE_CHAT = Object.freeze({ sessionId: null, status: 'idle', reference: null, code: null })
    /** The viewport below which the full-board chat pane covers the board (the `.rb-kb-chatopen` @media rule). */
    const CHAT_NARROW_QUERY = '(max-width:900px)'

    /** Whether an open chat pane hides the board: always in compact, on the full board only when narrow. */
    function chatHidesBoard(compact) {
      if (compact) return true
      try {
        return globalThis.matchMedia?.(CHAT_NARROW_QUERY)?.matches === true
      } catch {
        return false
      }
    }

    /** A task's linked chat sessions: index 0 is the default, then earlier ones. */
    function chatIdsOf(task) {
      return Array.isArray(task?.chatSessionIds) ? task.chatSessionIds.filter(id => typeof id === 'string' && id !== '') : []
    }

    /**
     * One pane's retained target Session. `open(id)` releases any previous
     * reference (cancelling its waiter) and retains `id`; a `ready` that
     * settles after another `open`/`close` is discarded. Releasing only drops
     * this page's reference: it never stops the agent. The service is
     * resolved per open, so a shell without `sessions` gets an explicit
     * `unavailable` error instead of a broken activation.
     * @param {() => any} getSessions the `ctx.sessions` face, or undefined
     * @param {(state: object) => void} onChange
     */
    function createChatTarget(getSessions, onChange) {
      let state = IDLE_CHAT
      let held = null
      let generation = 0
      const set = (next, notify = true) => {
        state = next
        if (notify) onChange?.(state)
      }
      const drop = () => {
        if (held === null) return
        const { reference, abort } = held
        held = null
        try { abort?.abort() } catch { /* the waiter is gone either way */ }
        try { reference.release() } catch { /* already released or disposed */ }
      }
      // The raw error is for the console only; the pane shows localized text.
      const failed = (sessionId, error, code) => {
        if (error !== null && error !== undefined) console.warn?.('[roadmap-board] task chat could not open', sessionId, error)
        set({
          sessionId, status: 'error', reference: null,
          code: code ?? (typeof error?.code === 'string' && error.code !== '' ? error.code : 'open-failed'),
        })
      }
      function open(sessionId) {
        drop()
        const mine = ++generation
        if (typeof sessionId !== 'string' || sessionId === '') {
          set(IDLE_CHAT)
          return
        }
        let sessions
        try {
          sessions = getSessions()
        } catch {
          sessions = undefined
        }
        if (typeof sessions?.retain !== 'function') {
          failed(sessionId, null, 'unavailable')
          return
        }
        const abort = typeof AbortController === 'function' ? new AbortController() : null
        let reference
        try {
          reference = sessions.retain(sessionId, abort === null ? { source: CHAT_SOURCE } : { source: CHAT_SOURCE, signal: abort.signal })
        } catch (error) {
          failed(sessionId, error)
          return
        }
        held = { reference, abort }
        set({ sessionId, status: 'loading', reference, code: null })
        Promise.resolve(reference?.ready).then(() => {
          if (mine !== generation) return
          set({ ...state, status: 'ready' })
        }, (error) => {
          if (mine !== generation) return
          // Error state first: the provider must unmount before its reference
          // is released (reading a released binding throws). The pane calls
          // `releaseFailed()` from an effect, after that commit.
          failed(sessionId, error)
        })
      }
      return {
        get state() { return state },
        open,
        retry: () => open(state.sessionId),
        /**
         * The conversation under `reference` crashed: enter the `crashed`
         * error state, which unmounts its provider; `releaseFailed()` then
         * releases it. A crash of a reference no longer current is ignored.
         */
        crashed(reference) {
          if (held === null || held.reference !== reference) return
          generation += 1
          set({ sessionId: state.sessionId, status: 'error', reference: null, code: 'crashed' })
        },
        /** Release a reference whose open failed; call after the error state has rendered. */
        releaseFailed() {
          if (state.status === 'error') drop()
        },
        /** Release the reference; `quiet` skips the notification (an unmounting pane). */
        close({ quiet = false } = {}) {
          generation += 1
          drop()
          set(IDLE_CHAT, !quiet)
        },
      }
    }

    /** The fixed Chat view an embedded conversation renders (no view switcher). */
    function FixedChatView(props) {
      return props.renderSlot('conversation.session', { view: 'chat' })
    }

    /**
     * Child-slot body under the explicit SessionProvider: the native embedded
     * conversation, its shell state and hero derived from the embedded
     * Session as DSH ui-subagent's ConversationSlotPanel does.
     */
    function TaskConversation({ sessionId, useSession, useConversation, useSessions, renderFactorySlot }) {
      const session = useSession(value => value)
      const conversation = useConversation(value => value)
      const active = (conversation?.activeTargets?.size ?? 0) > 0
        || (session?.blank !== true && session?.awaitingFirstTurn !== true)
        || session?.running === true
      const shell = active ? 'active' : session?.promptAttempted === true ? 'engaging' : 'blank'
      const summaryBlank = useSessions(state => state?.byId?.[sessionId]?.blank)
      const settling = shell === 'blank' && session?.openState === 'loading' && summaryBlank !== true
      const hero = shell === 'blank' && (session?.openState === 'open' || summaryBlank === true)
      const mode = settling ? 'settling' : hero ? 'hero' : 'active'
      // DSH's `conversation.content` factory names this prop; it is not board terminology.
      const props = { variant: 'embedded', phase: mode, hero }
      return renderFactorySlot('conversation.content', props, { slots: { views: FixedChatView } })
    }

    /**
     * Keeps a render error in the embedded conversation inside the pane. The
     * Session binding throws once its reference is released or its session
     * ends; without this the slot renderer's boundary would replace the whole
     * board. `onCrash` moves the pane to its error state, which unmounts
     * this boundary; Retry mounts a new one, so it never resets itself.
     */
    class ChatBoundary extends (typeof React.Component === 'function' ? React.Component : class {}) {
      constructor(props) {
        super(props)
        this.props = props
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error: error ?? new Error('chat render failed') }
      }

      componentDidCatch(error) {
        console.warn?.('[roadmap-board] task chat stopped rendering', error)
        this.props.onCrash?.(error)
      }

      render() {
        return this.state.error === null ? this.props.children : this.props.fallback()
      }
    }

    /**
     * The task chat pane: header (id, title, live status, session selector,
     * close or Back) and the native conversation of the selected linked
     * Session, keyed by that session. Errors never fall back to the
     * surrounding Session: without a seat, a service or an open reference,
     * the pane says so and offers Retry and Open in DSH.
     */
    function TaskChatPane({ task, chat, openSession, compact = false, onClose, t, project = null, integrating = null, onApprove, disabled = false, onOpenTask }) {
      const ids = chatIdsOf(task)
      const [picked, setPicked] = useState(null)
      const selected = picked !== null && ids.includes(picked) ? picked : (ids[0] ?? null)
      const [state, setState] = useState(IDLE_CHAT)
      const [attempt, setAttempt] = useState(0)
      // An Open in DSH failure belongs to one session and attempt; a switch or Retry clears it.
      const [openFailure, setOpenFailure] = useState(null)
      const openKey = `${attempt}:${selected ?? ''}`
      const openError = openFailure !== null && openFailure.key === openKey ? openFailure.code : null
      useEffect(() => {
        setOpenFailure(current => (current === null || current.key === openKey ? current : null))
      }, [openKey])
      const target = useRef(null)
      const firstControl = useRef(null)
      const seat = typeof chat?.SessionProvider === 'function' && typeof chat?.renderSlot === 'function' && typeof chat?.slot === 'string'
      if (target.current === null) target.current = createChatTarget(() => chat?.getSessions?.(), setState)
      useEffect(() => () => target.current?.close({ quiet: true }), [])
      useEffect(() => {
        firstControl.current?.focus?.({ preventScroll: true })
      }, [])
      useEffect(() => {
        if (!seat || selected === null) target.current.close()
        else target.current.open(selected)
      }, [selected, attempt, seat])
      // A failed open is released only after the commit that unmounted its provider.
      useEffect(() => {
        if (state.status === 'error') target.current.releaseFailed()
      }, [state])
      // Approve (& Merge): the drawer's authorized flow, from the header. Pane state only;
      // nothing here touches the retained conversation.
      const [confirming, setConfirming] = useState(null)
      const [approving, setApproving] = useState(false)
      const [approveError, setApproveError] = useState(null)
      const [approveNotice, setApproveNotice] = useState(null)
      const approveRef = useRef(null)
      const refocusApprove = useRef(false)
      const reviewable = task?.status === 'review' && typeof onApprove === 'function'
      const ownBranch = typeof task?.target?.branch === 'string' && task.target.branch !== '' && task.target.branch !== project?.baseBranch
      const running = integrating !== null && integrating !== undefined
      const approveLocked = disabled === true || approving || running
      const showConfirm = confirming !== null && reviewable
      const confirmRef = useRef(null)
      const refocusClose = useRef(false)
      const wasReviewable = useRef(reviewable)
      // Leaving review removes Approve and the confirmation; if focus was on either, it is
      // noted now, while the old nodes are still mounted, and moved to close/Back after commit.
      if (wasReviewable.current && !reviewable) {
        const active = globalThis.document?.activeElement
        if (active !== null && active !== undefined
          && ((approveRef.current !== null && active === approveRef.current)
            || (confirmRef.current !== null && (active === confirmRef.current || confirmRef.current.contains?.(active) === true)))) {
          refocusClose.current = true
        }
      }
      // A confirmation does not outlive the review it was opened for.
      useEffect(() => {
        if (confirming !== null && !reviewable) setConfirming(null)
      }, [reviewable, confirming])
      useEffect(() => {
        wasReviewable.current = reviewable
        if (refocusClose.current) {
          refocusClose.current = false
          refocusApprove.current = false
          firstControl.current?.focus?.({ preventScroll: true })
          return
        }
        if (!refocusApprove.current || showConfirm) return
        refocusApprove.current = false
        approveRef.current?.focus?.({ preventScroll: true })
      })
      // A request error belongs to the state it was made in: leaving review, a new run of
      // this task or a new outcome supersedes it.
      const runOf = integrating !== null && integrating !== undefined && integrating.taskId === task?.id ? 'run' : ''
      const errorEpoch = `${reviewable}|${runOf}|${task?.integration?.outcome ?? ''}:${task?.integration?.at ?? ''}`
      const lastEpoch = useRef(errorEpoch)
      useEffect(() => {
        if (lastEpoch.current === errorEpoch) return
        lastEpoch.current = errorEpoch
        setApproveError(null)
      }, [errorEpoch])
      const approve = (body) => {
        refocusApprove.current = true
        setConfirming(null)
        setApproveError(null)
        setApproveNotice(null)
        setApproving(true)
        let request
        try {
          request = Promise.resolve(onApprove(task.id, body))
        } catch (error) {
          request = Promise.reject(error)
        }
        request.then(
          (view) => setApproveNotice(view?.integrating?.taskId === task.id || ownBranch ? null : t('review.approved')),
          (error) => setApproveError(error ?? new Error('approve failed')),
        ).finally(() => setApproving(false))
      }
      const cancelConfirm = () => {
        refocusApprove.current = true
        setConfirming(null)
      }
      const title = String(task?.title ?? '')
      const id = String(task?.id ?? '')
      const live = seat && state.reference !== null && state.sessionId === selected && (state.status === 'loading' || state.status === 'ready')
      const failure = !seat ? { code: 'unavailable' } : state.status === 'error' && state.sessionId === selected ? state : null
      /** The explicit error UI: localized message, Retry, Open in DSH. */
      const errorBox = (code) => h('div', { className: 'rb-kb-chatstate' },
        h('p', { className: 'rb-notice rb-notice-error', role: 'alert' },
          code === 'unavailable' ? t('chat.error.unavailable') : code === 'crashed' ? t('chat.error.crashed') : t('chat.error.failed', { code })),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn', onClick: () => setAttempt(value => value + 1) }, t('retry')),
          typeof openSession !== 'function' ? null : h('button', {
            type: 'button', className: 'rb-btn',
            onClick: async () => {
              const key = openKey
              setOpenFailure(null)
              try {
                const result = await openSession(selected)
                if (result?.ok === false) setOpenFailure({ key, code: String(result.code ?? 'open-failed') })
              } catch (error) {
                console.warn?.('[roadmap-board] Open in DSH failed', selected, error)
                setOpenFailure({ key, code: 'open-failed' })
              }
            },
          }, t('chat.openInDsh'))),
        openError === null ? null : h('p', { className: 'rb-notice rb-notice-error', role: 'alert' }, t('chat.openFailed', { code: openError })))
      let body
      if (selected === null) {
        body = h('div', { className: 'rb-kb-chatstate' }, h('p', { className: 'rb-notice', role: 'status' }, t('chat.none')))
      } else if (live) {
        const reference = state.reference
        body = h(ChatBoundary, { key: `chat:${selected}`, onCrash: () => target.current.crashed(reference), fallback: () => errorBox('crashed') },
          h('div', { className: 'rb-kb-chatbody', 'data-chat-session': selected },
            h(chat.SessionProvider, { session: state.reference }, chat.renderSlot(chat.slot, {}))))
      } else if (failure !== null) {
        body = errorBox(failure.code)
      } else {
        body = h('div', { className: 'rb-kb-chatstate' }, h('p', { className: 'rb-notice', role: 'status' }, t('chat.loading')))
      }
      return h('section', {
        className: 'rb-kb-chat', role: 'region', 'aria-label': t('chat.pane', { id, title }), 'data-kanban-chat-pane': id,
      },
      h('header', { className: 'rb-kb-chathead' },
        compact ? h('button', { type: 'button', className: 'rb-btn', ref: firstControl, onClick: onClose },
          h('span', { style: { display: 'inline-flex', transform: 'scaleX(-1)' } }, h(Glyph, { name: 'chevron', size: 12 })), t('chat.back')) : null,
        h('span', { className: 'rb-kb-tag' }, id),
        h('span', { className: 'rb-kb-chattitle', title }, title),
        h(StatusBadge, { status: task?.status, t }),
        ids.length > 1 ? h('select', {
          className: 'rb-select', value: selected ?? '', 'aria-label': t('chat.session'), title: t('chat.session'),
          onChange: (event) => setPicked(String(event?.target?.value ?? '')),
        }, ids.map((sessionId, position) => h('option', { key: sessionId, value: sessionId, title: sessionId },
          t(position === 0 ? 'chat.sessionLatest' : 'chat.sessionEarlier', { id: shortSession(sessionId) })))) : null,
        !reviewable || showConfirm ? null : h('button', {
          type: 'button', className: 'rb-btn rb-btn-primary', ref: approveRef, 'data-chat-approve': id,
          // The name follows the visible label, in flight too (WCAG 2.5.3).
          'aria-label': t(approving ? 'chat.approvingLabel' : ownBranch ? 'chat.approveMergeLabel' : 'chat.approveLabel', { id }),
          // Busy stays focusable (aria-disabled) so focus and the Approving… label survive.
          disabled: false, 'aria-disabled': approveLocked ? 'true' : undefined, 'aria-busy': approving ? true : undefined,
          onClick: () => {
            if (approveLocked) return
            if (ownBranch) setConfirming({ task, project })
            else approve({})
          },
        }, approving ? t('review.approving') : t(ownBranch ? 'chat.approveMerge' : 'review.approve')),
        compact ? null : h('button', {
          type: 'button', className: 'rb-btn rb-btn-icon', ref: firstControl,
          'aria-label': t('chat.close'), title: t('chat.close'), onClick: onClose,
        }, h(Glyph, { name: 'x', size: 14 }))),
      // Fixed slots: the conversation below keeps its position and key whatever shows here.
      !showConfirm ? null : h('div', {
        className: 'rb-kb-chatapprove', ref: confirmRef,
        // Escape cancels the confirmation only; the board's pane Escape never sees it.
        onKeyDown: (event) => {
          if (event?.key !== 'Escape' || event.isComposing === true) return
          event.preventDefault?.()
          event.stopPropagation?.()
          cancelConfirm()
        },
      }, h(IntegrationConfirmation, {
        ...confirming, mode: 'approve', busy: approveLocked, t,
        onConfirm: () => {
          if (!approveLocked) approve({ confirmation: confirming.task.integrationToken })
        },
        onCancel: cancelConfirm,
      })),
      task === null || task === undefined ? null : h('div', { className: 'rb-kb-chatintegrate' },
        h(IntegrationStatus, { task, integrating: integrating ?? null, t }),
        h(ErrorLine, { error: approveError, t }),
        approveNotice === null ? null : h('p', { className: 'rb-notice rb-notice-ok', role: 'status' }, approveNotice),
        // After a failed merge the pane retries Approve & Merge only; approving without
        // merging stays in the task details, which this opens.
        reviewable && ownBranch && !running && !showConfirm && FALLBACK_OUTCOMES.includes(task.integration?.outcome)
          ? h('div', { className: 'rb-row rb-wrap' },
            h('span', { className: 'rb-caption' }, t('chat.approveElsewhere')),
            typeof onOpenTask !== 'function' ? null : h('button', { type: 'button', className: 'rb-btn', onClick: () => onOpenTask(task.id) }, t('chat.openTaskDetails')))
          : null),
      body)
    }

    /** Header: project picker, title, base, live status, progress by column, then the toolbar (children). */
    function KanbanHeader({ state, projects, model, onSelectProject, t, children }) {
      const view = state.view
      const projectId = state.projectId
      const known = projectId === null || projects.some(project => project.projectId === projectId) ? projects
        : [{ projectId, repoName: String(view?.project?.repoName ?? '') }, ...projects]
      const statusClass = state.streamError !== null ? ' rb-status-error' : (state.connected ? '' : ' rb-status-off')
      const statusText = state.streamError !== null ? t('connection.reconnecting') : (state.connected ? t('connection.live') : t('connection.offline'))
      const done = model.totals.done
      const percent = model.total === 0 ? 0 : Math.round((done / model.total) * 100)
      const summary = KANBAN_COLUMNS.map(id => `${t(`kanban.column.${id}`)} ${model.totals[id]}`).join(', ')
      const commit = shortCommit(view?.project?.baseCommit)
      return h('div', { className: 'rb-kb-top' },
        h('select', {
          className: 'rb-select rb-kb-project', value: projectId ?? '', 'aria-label': t('header.project'), title: t('header.project'),
          disabled: known.length <= 1,
          onChange: (event) => onSelectProject(String(event.target.value ?? '')),
        }, known.map(project => h('option', { key: project.projectId, value: project.projectId },
          t('header.projectOption', { repo: String(project.repoName ?? ''), id: project.projectId })))),
        h('h2', { className: 'rb-kb-title', title: String(view?.title ?? '') }, String(view?.title ?? t('header.untitled'))),
        view === null ? null : h('span', { className: 'rb-mono rb-caption', title: String(view.project?.baseCommit ?? '') },
          `${String(view.project?.baseBranch ?? '—')} @ ${commit ?? '—'}`),
        h('span', {
          className: `rb-status${statusClass}`, role: 'status',
          title: state.streamError === null ? statusText
            : `${statusText}${state.reconnectDelayMs === null ? '' : ` (${Math.round(state.reconnectDelayMs / 1000)}s)`}`,
        }, h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), statusText),
        h('span', { className: 'rb-grow' }),
        view === null ? null : h('span', { className: 'rb-kb-seg', role: 'img', 'aria-label': t('kanban.segments', { summary }), title: summary },
          [...KANBAN_COLUMNS].reverse().map(id => (model.totals[id] > 0
            ? h('span', { key: id, className: `rb-kb-c-${id}`, style: { flex: `${model.totals[id]} 1 0` } })
            : null))),
        view === null ? null : h('span', { className: 'rb-caption' }, t('kanban.progress', { done, total: model.total, percent })),
        children)
    }

    /** Ids that tie each board's toolbar buttons to what they control (several boards can be mounted). */
    let toolbarIds = 0

    /**
     * The board for one project store: header, filters, five columns, drawer.
     * Live: the store streams BoardViews; questions and revisions are re-read
     * on every view, so cards and flags follow the Host.
     */
    /** Move only the local horizontal scroller; scrollIntoView can move the shell too. */
    function jumpToColumn(scroller, id) {
      const column = scroller?.querySelector(`[data-kanban-column="${id}"]`)
      if (column === null || column === undefined) return
      column.focus({ preventScroll: true })
      scroller.scrollBy({ left: column.getBoundingClientRect().left - scroller.getBoundingClientRect().left - scroller.clientLeft })
    }

    function KanbanBoard({ store, projects, onSelectProject, onRefreshProjects, openSession, t,
      compact = false, onOpenFull, sessionStore, sessionId, focusOnMount = false, chat }) {
      const state = useBoard(store)
      const projectId = state.projectId
      const view = state.view
      const viewProject = view !== null && view?.project?.projectId === projectId ? projectId : null
      const attention = useAttention(viewProject, view)
      const revisions = useRevisions(viewProject, view), qaReports = useQaReports(viewProject, view)
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState(null)
      const [actionError, setActionError] = useState(null)
      const [now, setNow] = useState(() => Date.now())
      const [capabilities, setCapabilities] = useState(() => CAPABILITIES ?? { start: false })
      const [startingId, setStartingId] = useState(null)
      const [query, setQuery] = useState('')
      const [hidden, setHidden] = useState([])
      const [doneOpen, setDoneOpen] = useState(false)
      const [selectedId, setSelectedId] = useState(null)
      // Give feedback from the drawer: `{ taskId, milestoneId, nonce }` opens that milestone's capture form.
      const [feedback, setFeedback] = useState(null)
      const startRun = useRef({ cancelled: false })
      const rootRef = useRef(null)
      const scrollerRef = useRef(null)
      const searchRef = useRef(null)
      const returnFocus = useRef(null)
      const keys = useRef({ selected: null, close: () => {} })
      // The task whose chat pane is open; the drawer selection, filters and scroll survive it.
      const [chatId, setChatId] = useState(null)
      const chatReturn = useRef(null)
      // Toolbar: Search reveals its field, Filter opens a popover of milestone chips.
      const [searchOpen, setSearchOpen] = useState(false)
      const [filterOpen, setFilterOpen] = useState(false)
      const [toolIds] = useState(() => {
        toolbarIds += 1
        return { search: `rb-kb-search-${toolbarIds}`, filter: `rb-kb-filter-${toolbarIds}` }
      })
      const searchButtonRef = useRef(null)
      const filterButtonRef = useRef(null)
      const popoverRef = useRef(null)
      const focusSearch = useRef(false)
      /** Reveal the search field and focus it (now if it is mounted, else once it is). */
      const openSearch = () => {
        setSearchOpen(true)
        if (searchRef.current !== null && searchRef.current !== undefined) searchRef.current.focus?.()
        else focusSearch.current = true
      }
      useEffect(() => {
        if (!focusSearch.current || searchRef.current === null || searchRef.current === undefined) return
        focusSearch.current = false
        searchRef.current.focus?.()
      })
      const closeFilter = (restore) => {
        setFilterOpen(false)
        if (restore) filterButtonRef.current?.focus?.()
      }
      // An open popover closes on a pointer press anywhere outside it and its button.
      useEffect(() => {
        const doc = globalThis.document
        if (!filterOpen || typeof doc?.addEventListener !== 'function') return undefined
        const onDown = (event) => {
          const target = event?.target
          if (popoverRef.current?.contains?.(target) || filterButtonRef.current?.contains?.(target)) return
          setFilterOpen(false)
        }
        doc.addEventListener('pointerdown', onDown, true)
        return () => doc.removeEventListener?.('pointerdown', onDown, true)
      }, [filterOpen])
      const [agentsProjectId, setAgentsProjectId] = useState(null)
      const agentsButtonRef = useRef(null)
      const agentsDialogRef = useRef(null)
      const bindAgentsDialog = useCallback((dialog) => {
        agentsDialogRef.current = dialog
        if (dialog !== null && !dialog.open) dialog.showModal()
      }, [])
      const agentsOpen = projectId !== null && agentsProjectId === projectId
      const agentsDirty = useRef(false)
      const [agentsBlocked, setAgentsBlocked] = useState(false)
      const onAgentsDraft = useCallback((dirty) => {
        agentsDirty.current = dirty
        if (!dirty) setAgentsBlocked(false)
      }, [])
      useEffect(() => {
        if (agentsOpen || agentsProjectId === null) return
        // The project changed under the modal: React removed it without a close event.
        setAgentsProjectId(null)
        agentsDirty.current = false
        setAgentsBlocked(false)
        agentsButtonRef.current?.focus?.()
      }, [projectId, agentsOpen, agentsProjectId])
      /** Close unless an agent form is open; then say why and keep it. */
      const closeAgents = () => {
        if (agentsDirty.current) {
          setAgentsBlocked(true)
          return
        }
        agentsDialogRef.current?.close()
      }

      useEffect(() => () => {
        startRun.current.cancelled = true
      }, [])
      // Opened from the sidebar: the button that had focus is gone, so focus lands here, not on <body>.
      useEffect(() => {
        if (focusOnMount) rootRef.current?.focus?.({ preventScroll: true })
      }, [])
      useCapabilities(setCapabilities)
      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30_000)
        return () => clearInterval(timer)
      }, [])

      const perform = usePerform(setBusy, setActionError, setNotice)
      const open = useCallback((id) => {
        const active = globalThis.document?.activeElement
        returnFocus.current = { id, opener: active !== null && typeof active === 'object' ? active : null }
        // A card clicked while a chat is open closes the chat (scroll restores) and opens its drawer instead.
        if (chatReturn.current !== null) {
          chatReturn.current.focus = false
          setChatId(null)
        }
        setFeedback(current => (current !== null && current.taskId !== id ? null : current))
        setSelectedId(id)
      }, [])
      const close = useCallback(() => {
        setSelectedId(null)
        setFeedback(null)
      }, [])
      /** Open a task's chat, remembering what Back/close restores: scroll positions and the opener. */
      const openChat = useCallback((id) => {
        // Switching chats keeps the snapshot of the first open until the pane finally closes.
        if (chatReturn.current !== null) {
          setChatId(id)
          return
        }
        const active = globalThis.document?.activeElement
        const scrolls = []
        const remember = (element) => {
          if (element === null || typeof element !== 'object' || scrolls.some(entry => entry.element === element)) return
          scrolls.push({ element, top: Number(element.scrollTop) || 0, left: Number(element.scrollLeft) || 0 })
        }
        remember(scrollerRef.current)
        for (let element = rootRef.current, depth = 0; element !== null && element !== undefined && depth < 8; element = element.parentElement, depth += 1) {
          remember(element)
        }
        chatReturn.current = { id, opener: active !== null && typeof active === 'object' ? active : null, scrolls }
        setChatId(id)
      }, [])
      const closeChat = useCallback(() => setChatId(null), [])
      useEffect(() => {
        keys.current = chatId !== null ? { selected: chatId, close: closeChat, chat: true } : { selected: selectedId, close }
      })
      // A closed chat restores the board's scroll if the pane hid the board (compact, narrow);
      // beside a wide pane the board stayed visible, so the user's own scrolling is kept.
      // Focus then goes to its Chat button (else the opener, else the board).
      useEffect(() => {
        if (chatId !== null || chatReturn.current === null) return
        const { id, opener, scrolls, focus = true } = chatReturn.current
        chatReturn.current = null
        if (chatHidesBoard(compact)) {
          for (const { element, top, left } of scrolls) {
            try {
              element.scrollTop = top
              element.scrollLeft = left
            } catch {
              // Scroll is a convenience.
            }
          }
        }
        // A drawer shown in its place (newly opened, or selected underneath and back now) takes focus itself.
        if (!focus || selectedId !== null) return
        try {
          const root = rootRef.current
          const button = [...(root?.querySelectorAll?.('[data-kanban-chat]') ?? [])].find(element => element.getAttribute?.('data-kanban-chat') === id)
          const target = button ?? (opener?.isConnected === true && opener !== globalThis.document?.body ? opener : root)
          target?.focus?.({ preventScroll: true })
        } catch {
          // Focus is a convenience.
        }
      }, [chatId])

      // A compact tab may stay mounted while hidden. Its shortcuts are local;
      // the full board's document listener also leaves compact events alone.
      const onBoardKey = (event) => {
        // The embedded conversation owns its own keys (Escape, '/'); the pane header does not.
        if (event?.target?.closest?.('.rb-kb-chatbody')) return
        let action = kanbanKeyAction(event, { selected: keys.current.selected })
        if (action === null) return
        // '/' typed in the pane is the pane's. While the pane hides the board (compact, narrow),
        // its search is hidden too, so '/' is left alone; beside a wide pane the search stays visible.
        if (action === 'search' && (event?.target?.closest?.('.rb-kb-chat') || (keys.current.chat === true && chatHidesBoard(compact)))) return
        // The header has no text to lose: Escape on its selector closes the pane at once.
        if (action === 'blur' && event?.target?.closest?.('.rb-kb-chat')) action = 'close'
        event.preventDefault?.()
        if (action === 'close') keys.current.close()
        else if (action === 'blur') event.target?.blur?.()
        else openSearch()
      }
      useEffect(() => {
        const doc = globalThis.document
        if (compact || typeof doc?.addEventListener !== 'function') return undefined
        const onKey = (event) => {
          const root = rootRef.current
          if (root == null || root.isConnected === false || event.target?.closest?.('.rb-kb-sidebar')) return
          if (agentsDialogRef.current?.open) return
          onBoardKey(event)
        }
        doc.addEventListener('keydown', onKey)
        return () => doc.removeEventListener?.('keydown', onKey)
      }, [compact])

      // A closed drawer gives focus back to its card, else to what opened it, else to the board.
      useEffect(() => {
        if (selectedId !== null || returnFocus.current === null) return
        const { id, opener } = returnFocus.current
        returnFocus.current = null
        try {
          const root = rootRef.current
          // Never steal focus the user moved elsewhere (e.g. into search) meanwhile.
          const active = globalThis.document?.activeElement
          const drawer = root?.querySelector?.('[data-kanban-drawer]')
          if (active !== null && active !== undefined && active !== globalThis.document?.body && active.isConnected !== false
            && !(drawer?.contains?.(active) ?? false)) return
          const card = [...(root?.querySelectorAll?.('[data-kanban-task]') ?? [])].find(element => element.getAttribute('data-kanban-task') === id)
          const target = card ?? (opener?.isConnected === true && opener !== globalThis.document?.body ? opener : root)
          target?.focus?.()
        } catch {
          // Focus is a convenience.
        }
      }, [selectedId])

      const model = kanbanModel(view, {
        query, hidden,
        questions: viewProject === null ? [] : attention.state.questions,
        revisions: viewProject !== null && revisions.state.projectId === viewProject ? revisions.state.list : [],
      })
      // A task that left the roadmap closes its drawer for good (it does not pop back if it returns).
      const selectionGone = selectedId !== null && view !== null && !model.cards.has(selectedId)
      useEffect(() => {
        if (selectionGone) close()
      }, [selectionGone])
      const chatTask = chatId === null ? undefined : model.index.get(chatId)
      const chatGone = chatId !== null && view !== null && chatTask === undefined
      useEffect(() => {
        if (chatGone) closeChat()
      }, [chatGone])
      // The picker follows the projects the Host knows.
      useEffect(() => {
        if (view !== null) onRefreshProjects?.()
      }, [projectId, view?.updatedAt])
      const { handlers, begin } = taskHandlers({
        store, projectId, view, perform, t, setNotice, setActionError, openSession, capabilities,
        startingId, setStartingId, startRun, revisions, qaReports,
        openFeedback: (milestoneId, taskId) => setFeedback({ milestoneId, taskId: taskId ?? null, nonce: ++captureRequests }),
      })
      if (compact && begin !== null) {
        const scope = claimScope(sessionStore, store, sessionId)
        if (scope.allowed) {
          handlers.ownTaskId = scope.ownTaskId
          handlers.claimHere = id => { begin(id, { mode: 'current', sessionId }).catch(() => {}) }
        }
      }
      const reload = () => {
        perform(() => reloadProject(store, projectId)).catch(() => {})
      }
      // Native modal handles focus containment and Escape, even when a task drawer is open.
      // DSH's global shortcut dispatcher listens on window and does not treat a native
      // <dialog> as modal, so keys typed here must not bubble past it.
      const agentsDialog = !agentsOpen ? null : h('dialog', {
        key: `agents:${projectId}`, ref: bindAgentsDialog, className: 'rb-kb-agents-dialog',
        role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'rb-kb-agents-title',
        onKeyDown: (event) => event.stopPropagation?.(),
        onCancel: (event) => {
          if (!agentsDirty.current) return
          event.preventDefault?.()
          setAgentsBlocked(true)
        },
        onClose: () => {
          // A browser may refuse to cancel a repeated Escape; reopen rather than drop the form.
          const dialog = agentsDialogRef.current
          if (agentsDirty.current && dialog !== null && dialog !== undefined && dialog.isConnected !== false) {
            if (!dialog.open) dialog.showModal()
            setAgentsBlocked(true)
            return
          }
          setAgentsProjectId(null)
          agentsDirty.current = false
          setAgentsBlocked(false)
          agentsButtonRef.current?.focus?.()
        },
      },
      h('div', { className: 'rb-kb-drawerhead' },
        h('h2', { id: 'rb-kb-agents-title', className: 'rb-section-title' }, t('kanban.subagents')),
        h('span', { className: 'rb-grow' }),
        h('button', {
          type: 'button', className: 'rb-btn rb-btn-icon', 'aria-label': t('kanban.subagentsClose'), title: t('kanban.subagentsClose'),
          onClick: closeAgents,
        }, h(Glyph, { name: 'x', size: 14 }))),
      h('div', { className: 'rb-kb-drawerbody' },
        agentsBlocked ? h('p', { className: 'rb-notice', role: 'alert' }, t('kanban.subagentsUnsaved')) : null,
        h(AgentsPanel, { projectId, t, embedded: true, onDraftChange: onAgentsDraft })))
      const clearFilters = () => {
        setQuery('')
        setHidden([])
      }
      const searchVisible = searchOpen || query !== ''
      const activeFilters = model.chips.filter(chip => chip.hidden).length + (query.trim() === '' ? 0 : 1)
      // Any active filter is said on the board, even when every task still matches it.
      const filtered = activeFilters > 0
      // Filters that leave nothing: say so (with a way out) instead of five empty columns.
      const noResults = filtered && model.total > 0 && model.shown === 0
      const filterName = activeFilters === 0 ? t('kanban.filters') : t('kanban.filtersActive', { count: activeFilters })
      const reloadName = busy ? t('reloading') : t('reload')
      const onFilterKey = (event) => {
        if (event?.key !== 'Escape' || !filterOpen) return
        event.preventDefault?.()
        event.stopPropagation?.()
        closeFilter(true)
      }
      // The board's Clear filters (status row, no-results line) unmounts itself: hand focus to the Filter button, which stays.
      const clearOnBoard = () => {
        clearFilters()
        filterButtonRef.current?.focus?.()
      }
      const clearButton = () => h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: clearOnBoard }, t('kanban.clearFilters'))
      // The popover's Clear filters unmounts itself: hand focus to a chip that stays, so Escape still closes the popover.
      const clearInPopover = () => {
        clearFilters()
        const chip = popoverRef.current?.querySelector?.('.rb-kb-chip')
        if (chip !== null && chip !== undefined) chip.focus?.()
        else filterButtonRef.current?.focus?.()
      }
      // Focus that leaves both the popover and its button (Tab onto a card) closes it, and stays where it went.
      // A null relatedTarget (a click that focuses nothing) is not a departure; outside presses close it anyway.
      // Nor is focus falling back to an ancestor: a click on popover padding (or, in Safari, on a chip) focuses the board root.
      const onFilterBlur = (event) => {
        const next = event?.relatedTarget
        if (next === null || next === undefined) return
        if (popoverRef.current?.contains?.(next) || filterButtonRef.current?.contains?.(next)) return
        if (popoverRef.current != null && next.contains?.(popoverRef.current)) return
        setFilterOpen(false)
      }
      const tools = h('div', { className: 'rb-kb-tools' },
        view === null ? null : h('button', {
          type: 'button', ref: searchButtonRef, className: `rb-btn rb-kb-tool${searchVisible ? ' rb-kb-tool-active' : ''}`,
          'aria-label': t('kanban.search'), title: t('kanban.search'), 'aria-expanded': searchVisible,
          'aria-controls': searchVisible ? toolIds.search : undefined, 'aria-keyshortcuts': '/',
          // Never hide an active query: with text the toggle only refocuses the field.
          onClick: () => (searchVisible && query === '' ? setSearchOpen(false) : openSearch()),
        }, h(Glyph, { name: 'search', size: 16 })),
        view === null ? null : h('button', {
          type: 'button', ref: filterButtonRef, className: `rb-btn rb-kb-tool${activeFilters > 0 ? ' rb-kb-tool-active' : ''}`,
          'aria-label': filterName, title: filterName, 'aria-expanded': filterOpen, 'aria-haspopup': 'dialog',
          'aria-controls': toolIds.filter, onKeyDown: onFilterKey, onBlur: onFilterBlur,
          onClick: () => setFilterOpen(value => !value),
        }, h(Glyph, { name: 'filter', size: 16 }),
        activeFilters === 0 ? null : h('span', { className: 'rb-kb-badge', 'aria-hidden': 'true' }, String(activeFilters))),
        view === null || !filterOpen ? null : h('div', {
          id: toolIds.filter, ref: popoverRef, className: 'rb-kb-pop', role: 'dialog', 'aria-label': t('kanban.filters'),
          onKeyDown: onFilterKey, onBlur: onFilterBlur,
        },
        h('div', { className: 'rb-kb-chips', role: 'group', 'aria-label': t('kanban.milestones') },
          model.chips.map(chip => h('button', {
            key: chip.id, type: 'button', className: `rb-kb-chip ${chip.swatch}`, 'aria-pressed': !chip.hidden,
            title: `${chip.id}: ${chip.title}`,
            'aria-label': t('kanban.chipLabel', { id: chip.id, title: chip.title, done: chip.done, total: chip.total }),
            onClick: () => setHidden(current => (current.includes(chip.id) ? current.filter(id => id !== chip.id) : [...current, chip.id])),
          },
          h('span', { className: 'rb-kb-swatch', 'aria-hidden': 'true' }),
          h('span', null, chip.id),
          h('span', { className: 'rb-caption' }, `${chip.done}/${chip.total}`)))),
        activeFilters === 0 ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: clearInPopover }, t('kanban.clearFilters'))),
        h('button', {
          // Busy keeps it focusable (aria-disabled, not disabled) so focus is not dropped and Reloading… is announced.
          type: 'button', className: 'rb-btn rb-kb-tool', disabled: projectId === null, 'aria-busy': busy,
          'aria-disabled': busy ? 'true' : undefined,
          'aria-label': reloadName, title: reloadName, onClick: () => { if (!busy) reload() },
        }, h('span', { className: busy ? 'rb-kb-toolglyph rb-kb-spin' : 'rb-kb-toolglyph', 'aria-hidden': 'true' },
          h(Glyph, { name: 'refresh', size: 16 }))),
        compact ? null : h('button', {
          type: 'button', ref: agentsButtonRef, className: 'rb-btn rb-kb-tool', disabled: projectId === null,
          'aria-label': t('kanban.subagents'), title: t('kanban.subagents'), 'aria-haspopup': 'dialog',
          onClick: () => setAgentsProjectId(projectId),
        }, h(Glyph, { name: 'agents', size: 16 })),
        compact ? h('button', {
          type: 'button', className: 'rb-btn rb-kb-tool rb-kb-full', disabled: projectId === null,
          'aria-label': t('kanban.openFull'), title: t('kanban.openFull'),
          onClick: () => {
            try { onOpenFull(projectId); setActionError(null) }
            catch { setActionError(new BoardError('open-board-failed', t('error.open-board-failed'))) }
          },
        }, h(Glyph, { name: 'expand', size: 16 })) : null)
      const header = h('header', { className: 'rb-kb-head' },
        h(KanbanHeader, { state, projects, model, onSelectProject, t }, tools),
        view === null || (!searchVisible && !filtered) ? null : h('div', { className: 'rb-kb-filters' },
          !searchVisible ? null : h('label', { className: 'rb-kb-search', id: toolIds.search },
            h(Glyph, { name: 'search', size: 14 }),
            h('input', {
              ref: searchRef, type: 'search', value: query, placeholder: t('kanban.searchPlaceholder'),
              'aria-label': t('kanban.search'), 'aria-keyshortcuts': '/', autoComplete: 'off', spellCheck: false,
              onChange: (event) => setQuery(String(event.target.value ?? '')),
              onKeyDown: (event) => {
                if (event.key !== 'Escape') return
                event.preventDefault?.()
                // Text first; an empty field folds back into its button.
                if (query !== '') {
                  setQuery('')
                  return
                }
                setSearchOpen(false)
                searchButtonRef.current?.focus?.()
              },
            })),
          // The filter state stays on the board, not only inside the popover.
          !filtered ? null : h('span', { className: 'rb-row' },
            h('span', { className: 'rb-caption', role: 'status' }, t('kanban.filtered', { shown: model.shown, total: model.total })),
            clearButton())),
        view === null ? null : h(KanbanAttention, { questions: viewProject === null ? [] : attention.state.questions, model, onOpen: open, onChat: openChat, t }))

      const chatOpen = view !== null && chatTask !== undefined
      const rootProps = { className: `${compact ? 'rb-kb rb-kb-compact' : 'rb-kb'}${chatOpen ? ' rb-kb-chatopen' : ''}`, ref: rootRef, tabIndex: -1,
        'data-roadmap-kanban': '', onKeyDown: compact ? onBoardKey : undefined }
      if (view === null) {
        return h('div', rootProps, header, agentsDialog, h(ErrorLine, { error: actionError, t }),
          h('div', { className: 'rb-kb-status' },
            state.loadError !== null
              ? h('div', { className: 'rb-card' },
                  h('h3', { className: 'rb-section-title' }, t('error.title')),
                  h(ErrorLine, { error: state.loadError, t }),
                  h('button', {
                    type: 'button', className: 'rb-btn', style: { marginTop: '6px' },
                    onClick: () => {
                      onRefreshProjects?.()
                      perform(() => retry(store)).catch(() => {})
                    },
                  }, t('retry')))
              : h('p', { className: 'rb-notice', role: 'status' }, t('loading'))))
      }

      const selected = selectedId === null ? undefined : model.cards.get(selectedId)
      // The full board reserves its header beside an open drawer (see .rb-kb-draweropen).
      if (!compact && selected !== undefined && !chatOpen) rootProps.className += ' rb-kb-draweropen'
      return h('div', rootProps,
        header, agentsDialog,
        selected !== undefined ? null : h(ErrorLine, { error: actionError, t }),
        selected !== undefined || notice === null ? null : h('p', { className: 'rb-notice rb-notice-ok rb-kb-notice', role: 'status' }, notice),
        state.streamError === null ? null : h('p', { className: 'rb-notice rb-kb-notice', role: 'status' },
          state.reconnectDelayMs === null ? t('connection.reconnecting')
            : `${t('connection.reconnecting')} ${Math.round(state.reconnectDelayMs / 1000)}s`),
        h(ErrorsBlock, { errors: view.errors, t }),
        !compact || model.chips.length === 0 || noResults ? null : h('div', { className: 'rb-kb-jumps', role: 'group', 'aria-label': t('kanban.jumpColumns') },
          KANBAN_COLUMNS.map(id => {
            const name = t(`kanban.column.${id}`)
            const count = model.columns[id].length
            return h('button', {
              key: id, type: 'button', className: `rb-btn rb-kb-jump rb-kb-c-${id}`, 'data-kanban-jump': id,
              'aria-label': t('kanban.columnLabel', { name, count }), onClick: () => jumpToColumn(scrollerRef.current, id),
            }, h(Glyph, { name: COLUMN_GLYPH[id], size: 12 }), h('span', null, name), h('span', { className: 'rb-kb-count' }, count))
          })),
        model.chips.length === 0
          ? h('p', { className: 'rb-notice rb-kb-notice' }, t('milestones.empty'))
          : noResults
            ? h('p', { className: 'rb-notice rb-kb-notice rb-kb-noresults' }, h('span', null, t('kanban.noResults')), clearButton())
            : h('div', { className: 'rb-kb-board', ref: scrollerRef }, KANBAN_COLUMNS.map(id => h(KanbanColumn, {
              key: id, id, cards: model.columns[id], t, busy, startingId, selectedId, compact,
              collapsed: id === 'done' && !doneOpen,
              onToggle: id === 'done' ? () => setDoneOpen(value => !value) : undefined,
              onOpen: open,
              onStart: typeof handlers.start === 'function' ? handlers.start : undefined,
              onChat: openChat,
            }))),
        selected === undefined || chatOpen ? null : h(KanbanDrawer, {
          key: `drawer:${selected.task.id}`, card: selected, model, view, projectId, now, busy, handlers, attention, t,
          feedback: feedback !== null && feedback.taskId === selected.task.id ? feedback : null,
          notice, actionError, onClose: close, onChat: openChat, sessions: capabilities?.start === true,
          onFeedbackLinked: () => { reloadProject(store, projectId).catch(() => {}) },
        }),
        chatOpen ? h(TaskChatPane, {
          key: `chat:${chatTask.id}`, task: chatTask, chat, openSession, compact, onClose: closeChat, t,
          project: handlers.project, integrating: handlers.integrating, onApprove: handlers.approve, disabled: busy,
          // Approve without merging lives in the drawer: open it as a card click does (closes the chat).
          onOpenTask: open,
        }) : null)
    }

    /**
     * The root-scoped main panel (no Session in scope): the project comes from
     * GET /projects, the last pick is remembered per browser, and each project
     * renders on its own project-keyed store.
     */
    function KanbanPanel({ openSession, t, requestedProject = null, onManualProject, chat }) {
      const [projects, setProjects] = useState(null)
      const [loadError, setLoadError] = useState(null)
      const [projectId, setProjectId] = useState(() => requestedProject ?? rememberedProject())
      const [attempt, setAttempt] = useState(0)
      useEffect(() => {
        let cancelled = false
        setLoadError(null)
        loadProjects().then((list) => {
          if (cancelled) return
          setProjects(list)
          if (requestedProject === null) setProjectId(current => pickProject(list, current))
        }, (error) => {
          if (cancelled) return
          setLoadError(failure(error))
        })
        return () => {
          cancelled = true
        }
      }, [attempt])
      const refresh = useCallback(() => setAttempt(value => value + 1), [])
      const choose = useCallback((next) => {
        if (typeof next !== 'string' || next === '') return
        setProjectId(next)
        rememberProject(next)
        onManualProject?.(next)
      }, [onManualProject])
      const known = Array.isArray(projects) ? projects : []
      const active = requestedProject === null ? pickProject(known, projectId) : projectId
      if (active === null) {
        return h('div', { className: 'rb-kb', 'data-roadmap-kanban': '' },
          h('div', { className: 'rb-kb-status' },
            loadError !== null
              ? h('div', { className: 'rb-card' },
                  h('h3', { className: 'rb-section-title' }, t('error.title')),
                  h(ErrorLine, { error: loadError, t }),
                  h('button', { type: 'button', className: 'rb-btn', style: { marginTop: '6px' }, onClick: () => setAttempt(value => value + 1) }, t('retry')))
              : h('p', { className: 'rb-notice', role: 'status' }, projects === null ? t('loading') : t('error.noProjects'))))
      }
      const store = storeForProject(active)
      return h(KanbanBoard, { key: store.key, store, projects: known, onSelectProject: choose, onRefreshProjects: refresh, openSession, t,
        focusOnMount: requestedProject !== null, chat })
    }

