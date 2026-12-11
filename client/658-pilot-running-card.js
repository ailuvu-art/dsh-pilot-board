    /* ── pilot milestone card in Running (docs/superpowers/specs/2026-12-04-pilot-running-card-design.md) ── */

    /** Merge outcomes that send the pilot back to work. */
    const PILOT_FAILED_MERGES = ['conflict', 'check-failed', 'blocked']
    /** What a pilot teardown touches, in report order. */
    const PILOT_CLEANUP_ITEMS = ['worktree', 'branch', 'session']
    /** The card action for each gate step. */
    const PILOT_GATE_ACTION = { asking: 'answer', awaiting_approval: 'review-plan', awaiting_review: 'review-merge' }

    /** Teardown items a done pilot kept. */
    function pilotCleanupKept(pilot) {
      return PILOT_CLEANUP_ITEMS.filter(name => pilot?.cleanup?.[name]?.state === 'kept')
    }

    /** A done pilot whose teardown kept something that the human has not dismissed. */
    function pilotCleanupPending(pilot) {
      return pilot?.phase === 'done' && pilot.cleanup !== null && typeof pilot.cleanup === 'object'
        && (pilot.cleanup.dismissedAt ?? null) === null && pilotCleanupKept(pilot).length > 0
    }

    /**
     * The status block of one pilot card, or null while the pilot works on its own.
     * First match wins: cleanup, input, blocked, failed merge, stopped.
     */
    function pilotCardStatus(pilot, t) {
      if (pilot === null || typeof pilot !== 'object') return null
      if (pilotCleanupPending(pilot)) {
        const why = pilotCleanupKept(pilot)
          .map(name => t(`pilot.cleanup.kept.${name}`, { reason: String(pilot.cleanup[name].message ?? '') }))
          .join('\n')
        return { kind: 'cleanup', title: t('pilot.card.cleanup'), why, action: 'retry', secondary: 'dismiss' }
      }
      if (PILOT_GATE_STEPS.includes(pilot.phase)) {
        return { kind: 'input', title: t('pilot.card.input'), why: pilotAttentionWhy(pilot, t), action: PILOT_GATE_ACTION[pilot.phase], secondary: null }
      }
      if (pilot.phase === 'blocked') {
        return { kind: 'blocked', title: t('pilot.card.blocked'), why: String(pilot.blockerReason ?? ''), action: 'open', secondary: 'resume' }
      }
      if (pilot.phase === 'implementing' && PILOT_FAILED_MERGES.includes(pilot.lastMerge?.outcome)) {
        return { kind: 'blocked', title: t('pilot.card.mergeFailed'), why: String(pilot.lastMerge.text ?? ''), action: 'open', secondary: null }
      }
      if (pilot.phase === 'paused') {
        return { kind: 'stopped', title: t('pilot.card.stopped'), why: t('pilot.phase.paused'), action: 'resume', secondary: 'open' }
      }
      // `merging` is the board's own step: re-arming the goal there would message a session mid-merge.
      if (pilot.goalDisarmed === true && PILOT_AGENT_STEPS.includes(pilot.phase) && pilot.phase !== 'merging') {
        return { kind: 'stopped', title: t('pilot.card.stopped'), why: t('pilot.disarmed'), action: 'resume', secondary: 'open' }
      }
      return null
    }

    /** Cleanup and the merge notice speak through these two calls, separate from the drawer's. */
    const pilotCleanupRequests = {
      retry: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/cleanup`, { method: 'POST' }),
      dismiss: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/cleanup/dismiss`, { method: 'POST' }),
    }

    /** Whether a card's task list is open, per project and milestone, in this browser. */
    const PILOT_CARD_KEY = 'dsh-roadmap-board.pilot-card'
    function readPilotCardOpen(projectId, milestoneId) {
      try {
        return globalThis.localStorage?.getItem(`${PILOT_CARD_KEY}.${projectId}.${milestoneId}`) === '1'
      } catch {
        return false
      }
    }
    function writePilotCardOpen(projectId, milestoneId, open) {
      try {
        globalThis.localStorage?.setItem(`${PILOT_CARD_KEY}.${projectId}.${milestoneId}`, open ? '1' : '0')
      } catch {
        // Private mode or a full quota: the choice holds for this page only.
      }
    }

    const PILOT_CARD_ICON = { input: 'alert', blocked: 'ban', stopped: 'flag', cleanup: 'alert' }

    function PilotCardStatus({ status, busy = false, onAction, t }) {
      const urgent = status.kind === 'input' || status.kind === 'blocked'
      // aria-disabled, not disabled: a pressed button keeps focus while its request runs (as in the drawer).
      const button = (action, primary) => h('button', {
        type: 'button', className: `rb-btn${primary ? ' rb-btn-primary' : ''}`, 'aria-disabled': busy ? 'true' : undefined, 'data-pilot-card-action': action,
        onClick: () => { if (!busy) onAction(action) },
      }, t(`pilot.card.action.${action}`))
      return h('div', { className: `rb-pilot-card-status rb-pilot-card-status-${status.kind}`, role: urgent ? 'alert' : 'status' },
        h('strong', null, h(Glyph, { name: PILOT_CARD_ICON[status.kind], size: 12 }), status.title),
        status.why === '' ? null : h('p', { className: 'rb-pilot-card-why' }, status.why),
        h('span', { className: 'rb-row rb-wrap' },
          button(status.action, status.kind === 'input' || status.kind === 'cleanup'),
          status.secondary === null ? null : button(status.secondary, false)))
    }

    /** One active pilot in Running: header (the expand toggle), status block, task rows, footer. */
    function PilotRunningCard({ card, selectedId = null, actions, forge = null, t }) {
      const { pilot } = card
      const [stored, setStored] = useState(() => readPilotCardOpen(pilot.projectId, card.id))
      // A search opens the card for its matches; closing it then holds only for that same set of matches.
      const [closedFor, setClosedFor] = useState(null)
      const matchKey = card.matches.join(',')
      const searching = card.matches.length > 0
      const open = !card.cleanupOnly && (searching ? closedFor !== matchKey : stored)
      // M17.2: a host-refused PR/MR merge is the pilot's status and its reason.
      const forgeStatus = pilotForgeFailureStatus(pilot, forge?.data ?? null, t)
      const status = pilotCardStatus(pilot, t) ?? forgeStatus
      const percent = card.total === 0 ? 0 : Math.round((card.done / card.total) * 100)
      const listId = `rb-pilot-card-${card.id}`
      const press = action => {
        // A forge failure's Retry or Send back belongs to the forge, not the local cleanup.
        if (forgeStatus !== null && (action === 'retry' || action === 'back')) {
          actions?.forge?.(action, pilot)
          return
        }
        const name = Object.values(PILOT_GATE_ACTION).includes(action) ? 'open' : action
        actions?.[name]?.(pilot)
      }
      const toggle = () => {
        if (searching) {
          setClosedFor(closedFor === matchKey ? null : matchKey)
          return
        }
        const next = !stored
        writePilotCardOpen(pilot.projectId, card.id, next)
        setStored(next)
      }
      const head = [
        h('span', { key: 'top', className: 'rb-pilot-card-row' },
          h('span', { className: 'rb-kb-tag' }, card.id),
          h('span', { className: 'rb-pilot-card-kind' }, t('pilot.card.kind')),
          card.cleanupOnly ? null : h('span', { className: 'rb-pilot-card-chev' }, h(Glyph, { name: open ? 'chevronDown' : 'chevron', size: 12 }))),
        h('span', { key: 'title', className: 'rb-pilot-card-title', title: card.title }, card.title),
        card.cleanupOnly ? null : h('span', { key: 'step', className: 'rb-pilot-card-row' },
          h('span', { className: 'rb-pilot-step', 'data-pilot-step': pilot.phase },
            h('span', { className: 'rb-pilot-card-dot', 'aria-hidden': 'true' }), pilotStepLabel(pilot.phase, t)),
          h('span', { className: 'rb-caption' }, t('pilot.milestonesProgress', { done: card.done, total: card.total }))),
        card.cleanupOnly ? null : h('span', { key: 'bar', className: `rb-pilot-progress${card.provisional.length > 0 ? ' rb-pilot-card-prov' : ''}`, 'aria-hidden': 'true' },
          h('span', { style: { width: `${percent}%` } })),
        card.current === null ? null : h('span', { key: 'now', className: 'rb-caption rb-pilot-card-now' },
          t('pilot.card.now', { id: card.current.task.id, title: String(card.current.task.title ?? '') })),

      ]
      return h('article', {
        className: `rb-pilot-card ${card.swatch}${status === null ? '' : ` rb-pilot-card-${status.kind}`}`,
        'data-pilot-card': card.id, 'aria-label': t('pilot.card.label', { id: card.id, title: card.title }),
      },
      card.cleanupOnly
        ? h('div', { className: 'rb-pilot-card-head' }, head)
        : h('button', {
          type: 'button', className: 'rb-pilot-card-head', 'aria-expanded': open, 'aria-controls': open ? listId : undefined,
          title: t('pilot.card.toggle', { id: card.id }), onClick: toggle,
        }, head),
      // The PR/MR link is a sibling of the toggle button, never inside it.
      card.changeRequest === null || card.changeRequest === undefined ? null
        : h('div', { className: 'rb-pilot-card-row rb-pilot-card-link' }, h(ChangeRequestLink, { row: card.changeRequest, sessionId: pilot.sessionId ?? null, compact: true, openPanel: forge?.openPanel, t })),
      status === null ? null : h(PilotCardStatus, { status, busy: actions?.busy != null, onAction: press, t }),
      !open ? null : h('ul', { id: listId, className: 'rb-pilot-card-tasks' }, card.rows.map(row => {
        const id = row.task.id
        const title = String(row.task.title ?? '')
        return h('li', { key: id, className: card.matches.includes(id) ? 'rb-pilot-card-match' : undefined },
          h('button', {
            type: 'button', className: 'rb-btn rb-pilot-card-taskrow', 'data-kanban-task': id,
            'aria-current': selectedId === id ? 'true' : undefined, onClick: () => actions?.openTask?.(id),
          },
          h('span', { className: 'rb-mono' }, id),
          h('span', { className: 'rb-pilot-card-tasktitle', title }, title),
          card.provisional.includes(id)
            ? h('span', { className: 'rb-badge rb-st-done', title: t('pilot.milestonesProvisional') },
              h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), t('pilot.milestoneDoneUnmerged'))
            : h(StatusBadge, { status: row.task.status, t })))
      })),
      card.cleanupOnly ? null : h('div', { className: 'rb-pilot-card-foot' },
        typeof actions?.chat === 'function'
          ? h('button', { type: 'button', className: 'rb-btn', 'data-pilot-card-action': 'chat', onClick: () => actions.chat(pilot) },
            h(Glyph, { name: 'chat', size: 12 }), t('pilot.chat'))
          : null,
        h('button', { type: 'button', className: 'rb-btn', 'data-pilot-card-action': 'open', onClick: () => actions?.open?.(pilot) }, t('pilot.card.action.open')),
        h('span', { className: 'rb-mono rb-caption rb-pilot-card-branch', title: String(pilot.branch ?? '') }, String(pilot.branch ?? ''))))
    }

    /**
     * One notice per pilot that this board saw active and now reads as done with
     * a clean teardown. A kept item shows the cleanup card instead. Mutates `seen`.
     */
    function pilotMergeNotices(seen, pilots, t) {
      const notices = []
      for (const pilot of Array.isArray(pilots) ? pilots : []) {
        if (!['done', 'aborted'].includes(pilot?.phase)) {
          seen.add(pilot.id)
          continue
        }
        if (!seen.has(pilot.id) || pilot.phase !== 'done' || pilot.cleanup === null || typeof pilot.cleanup !== 'object') continue
        seen.delete(pilot.id)
        if (pilotCleanupKept(pilot).length > 0) continue
        const cleanup = PILOT_CLEANUP_ITEMS.map(name => t(`pilot.cleanup.${pilot.cleanup[name]?.state === 'absent' ? 'absent' : 'removed'}.${name}`)).join(', ')
        notices.push(t('pilot.card.mergedNotice', { id: pilot.milestoneId, text: String(pilot.lastMerge?.text ?? ''), cleanup }))
      }
      return notices
    }

    /** What the Running card's buttons do on this board, plus the one-time merge notice. */
    function usePilotCardActions({ pilots, compact, projectId, onOpenFull, showPilot, openSession, openTask, refresh, setNotice, setActionError, t, forge = null }) {
      const [busy, setBusy] = useState(null)
      const seen = useRef(new Set())
      useEffect(() => {
        const notices = pilotMergeNotices(seen.current, pilots, t)
        if (notices.length > 0) setNotice(notices.join('\n'))
      }, [pilots])
      const call = async (pilot, name, send) => {
        if (busy !== null) return
        setBusy(`${name}:${pilot.id}`)
        setActionError(null)
        try {
          await send(pilot.id)
          refresh()
        } catch (error) {
          setActionError(error)
        } finally {
          setBusy(null)
        }
      }
      return {
        busy,
        open: pilot => (compact ? onOpenFull?.(projectId, pilot.id) : showPilot(pilot.id)),
        openTask,
        chat: typeof openSession === 'function' ? pilot => openSession(pilot.sessionId) : undefined,
        resume: pilot => call(pilot, 'resume', pilotRequests.resume),
        retry: pilot => call(pilot, 'retry', pilotCleanupRequests.retry),
        dismiss: pilot => call(pilot, 'dismiss', pilotCleanupRequests.dismiss),
        // M17.2: the forge's Retry and Send back from the card's status.
        forge: (kind, pilot) => call(pilot, `forge-${kind}`, id => forge?.forge?.(kind, id)),
      }
    }
