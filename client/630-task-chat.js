    /* ── embedded task chat (spec 2026-11-30-embedded-task-chat) ──────────── */

    /** Session-scoped child slots: one per board entry (a slot has exactly one declarer). */
    const CHAT_SLOT_MAIN = 'roadmap.task.conversation'
    const CHAT_SLOT_SIDEBAR = 'roadmap.task.conversation.sidebar'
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
     * The task chat pane: header (id, title, live status, session selector,
     * close or Back) and the native conversation of the selected linked
     * Session, keyed by that session. Errors never fall back to the
     * surrounding Session: without a seat, a service or an open reference,
     * the pane says so and offers Retry and Open in DSH.
     */
    function TaskChatPane({ task, chat, openSession, compact = false, onClose, t, project = null, integrating = null, onApprove, disabled = false, onOpenTask, qa,
      forge = null, onForgeOpen = null, onForgeMerge = null, onOpenPanel = null }) {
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
        forge?.syncMode === 'origin' && reviewable ? h(ForgeTaskReview, {
          task, project, data: forge, row: forgeRowFor(forge, 'task', id), busy: disabled === true || running, t,
          openPanel: onOpenPanel, onOpen: handlers => onForgeOpen?.(handlers), onMerge: handlers => onForgeMerge?.(handlers, { confirmation: task.integrationToken }),
          onRetry: handlers => onForgeMerge?.(handlers, { confirmation: task.integrationToken }),
        }) : null,
        forge?.syncMode === 'origin' || !reviewable || showConfirm ? null : h('button', {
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
        ...confirming, mode: 'approve', busy: approveLocked, qa, t,
        onConfirm: () => {
          if (!approveLocked) approve({ confirmation: confirming.task.integrationToken })
        },
        onCancel: cancelConfirm,
      })),
      task === null || task === undefined ? null : h('div', { className: 'rb-kb-chatintegrate' },
        h(IntegrationStatus, { task, integrating: integrating ?? null, t }),
        h(ErrorLine, { error: approveError, t }),
        approveNotice === null ? null : h('p', { className: 'rb-notice rb-notice-ok', role: 'status' }, approveNotice),
        reviewable && ownBranch && !running && !showConfirm && needsSyncedBranchFetch(task)
          ? h('p', { className: 'rb-caption', 'data-synced-branch': task.target.branch }, t('integrate.syncedBranchHint', { branch: task.target.branch }))
          : null,
        // After a failed merge the pane retries Approve & Merge only; approving without
        // merging stays in the task details, which this opens.
        reviewable && ownBranch && !running && !showConfirm && canApproveWithoutMerge(task)
          ? h('div', { className: 'rb-row rb-wrap' },
            h('span', { className: 'rb-caption' }, t('chat.approveElsewhere')),
            typeof onOpenTask !== 'function' ? null : h('button', { type: 'button', className: 'rb-btn', onClick: () => onOpenTask(task.id) }, t('chat.openTaskDetails')))
          : null),
      body)
    }
