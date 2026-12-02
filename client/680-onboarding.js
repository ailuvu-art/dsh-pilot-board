    /* ── blank-board onboarding (M13.2, docs/features/onboarding.md) ──────── */

    /** Per browser: the Master pane was opened automatically once for this project. */
    const ONBOARDING_KEY = 'dsh-roadmap-board.onboarding.master'
    /** Per page: projects whose automatic open is claimed (or done), so a frame or a second board never repeats it. */
    const ONBOARDING_CLAIMED = new Set()

    /**
     * Whether a BoardView is a blank board (as the Host's `isBlankBoard`): no
     * milestones, no removed tasks, and no error other than `roadmap-missing`.
     * Answers `{ db, missing }` (`missing`: a git project whose roadmap file is
     * absent, the legacy case the database switch fixes), or null.
     */
    function blankBoard(view) {
      if (view === null || typeof view !== 'object') return null
      const errors = Array.isArray(view.errors) ? view.errors : []
      if ((view.milestones?.length ?? 0) > 0 || (view.removedTasks?.length ?? 0) > 0) return null
      if (errors.some(error => error?.code !== 'roadmap-missing')) return null
      const db = view.project?.roadmapSource === 'db'
      return { db, missing: !db && errors.length > 0 }
    }

    function onboardedBefore(projectId) {
      try {
        return globalThis.localStorage?.getItem(`${ONBOARDING_KEY}.${projectId}`) === '1'
      } catch {
        return false
      }
    }

    function rememberOnboarded(projectId) {
      try {
        globalThis.localStorage?.setItem(`${ONBOARDING_KEY}.${projectId}`, '1')
      } catch {
        // Private mode or a full quota: the page-level claim still holds.
      }
    }

    /**
     * The board's onboarding state. On a blank board of a project with no
     * Master session yet, the Master pane opens once (per browser and project):
     * closing it, later frames and other boards never open it again. Answers
     * the props of {@link BlankBoard}, the errors the board still lists (the
     * blank card explains `roadmap-missing` itself) and the roadmap editor
     * request a quick action raises.
     */
    function useOnboarding({ store, projectId, view, chatId, openChat, compact }) {
      const blank = projectId !== null && view?.project?.projectId === projectId ? blankBoard(view) : null
      const [editorRequest, setEditorRequest] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const live = useRef({ chatId })
      live.current.chatId = chatId
      // The in-flight read of this board: `{ projectId, cancelled }`.
      const pending = useRef(null)
      const isBlank = blank !== null
      useEffect(() => {
        if (!isBlank) return undefined
        // An effect re-run (React's development double run) resumes this board's own read.
        const own = pending.current !== null && pending.current.projectId === projectId ? pending.current : null
        if (own === null && (ONBOARDING_CLAIMED.has(projectId) || onboardedBefore(projectId))) return undefined
        const attempt = own ?? { projectId, cancelled: false }
        attempt.cancelled = false
        // The board switched project, stopped being blank, or unmounted before the answer: this project was not shown.
        const cancel = () => { attempt.cancelled = true }
        if (own !== null) return cancel
        pending.current = attempt
        // Claimed before the request: frames that land meanwhile see it.
        ONBOARDING_CLAIMED.add(projectId)
        const settle = () => { if (pending.current === attempt) pending.current = null }
        masterRequests.info(projectId).then((info) => {
          settle()
          if (attempt.cancelled) {
            ONBOARDING_CLAIMED.delete(projectId)
            return
          }
          // A Master conversation exists already: the human has met it.
          if (typeof info?.sessionId === 'string' && info.sessionId !== '') return
          rememberOnboarded(projectId)
          // Never take the seat from a chat the human opened meanwhile.
          if (live.current.chatId === null) openChat(MASTER_CHAT)
        }, () => {
          settle()
          ONBOARDING_CLAIMED.delete(projectId)
        })
        return cancel
      }, [isBlank, projectId])
      const missing = blank?.missing === true
      const errors = missing ? view.errors.filter(item => item?.code !== 'roadmap-missing') : view?.errors
      const initDb = () => {
        if (busy) return
        setBusy(true)
        setError(null)
        mutate(store, projectId, roadmapStorePath(projectId, '/source'), {
          body: { source: 'db', mode: 'empty', baseConfigVersion: view?.project?.configVersion ?? 1 },
        }).catch(setError).finally(() => setBusy(false))
      }
      return {
        blank, errors, editorRequest, busy, error,
        project: view?.project ?? {},
        onOpenMaster: () => openChat(MASTER_CHAT),
        // The roadmap editor lives in the full board's toolbar only.
        onAddMilestone: blank?.db === true && !compact ? () => setEditorRequest(current => ({ nonce: (current?.nonce ?? 0) + 1, form: 'milestone-new' })) : null,
        onInitDb: missing ? initDb : null,
      }
    }

    /**
     * The blank board: what the board is for and how to start M1, with quick
     * actions (Master guide, New milestone in the roadmap editor, or the
     * database switch for a git project without its roadmap file). Any other
     * empty board keeps the plain notice.
     */
    function BlankBoard({ blank, project, busy, error, onOpenMaster, onAddMilestone, onInitDb, t }) {
      if (blank === null || blank === undefined) return h('p', { className: 'rb-notice rb-kb-notice' }, t('milestones.empty'))
      const kind = blank.db ? 'db' : blank.missing ? 'missing' : 'git'
      const params = { path: String(project?.roadmapPath ?? 'ROADMAP.md'), base: String(project?.baseBranch ?? 'main') }
      return h('section', { className: 'rb-card rb-onb', 'aria-labelledby': 'rb-onb-title', 'data-roadmap-blank': kind },
        h('h3', { id: 'rb-onb-title', className: 'rb-section-title' }, t('onboarding.title')),
        h('p', null, t(`onboarding.body.${kind}`, params)),
        h('ol', { className: 'rb-onb-steps' },
          ['milestones', 'agents', 'review'].map(step => h('li', { key: step }, t(`onboarding.step.${step}`)))),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', 'data-onboarding-action': 'master', onClick: onOpenMaster },
            h(Glyph, { name: 'chat', size: 12 }), t('onboarding.master')),
          typeof onAddMilestone !== 'function' ? null : h('button', {
            type: 'button', className: 'rb-btn', 'data-onboarding-action': 'milestone', onClick: onAddMilestone,
          }, t('onboarding.addMilestone')),
          typeof onInitDb !== 'function' ? null : h('button', {
            type: 'button', className: 'rb-btn', 'data-onboarding-action': 'init-db', disabled: busy, 'aria-busy': busy || undefined, onClick: onInitDb,
          }, busy ? t('onboarding.initializing') : t('onboarding.initDb'))),
        h(ErrorLine, { error, t }))
    }
