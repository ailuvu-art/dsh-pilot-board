    /* ── retained chat target (shared by task chat and Master) ── */

    /** Reference-source label for `ctx.sessions.retain` (a free-form consumer id). */
    const CHAT_SOURCE = 'roadmap-task-chat'
    const IDLE_CHAT = Object.freeze({ sessionId: null, status: 'idle', reference: null, code: null })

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
        console.warn?.('[roadmap-board] embedded chat stopped rendering', error)
        this.props.onCrash?.(error)
      }

      render() {
        return this.state.error === null ? this.props.children : this.props.fallback()
      }
    }
