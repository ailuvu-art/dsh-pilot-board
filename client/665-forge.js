    /* ── PR/MR through the DSH forge (M17.2; docs/features/forge-sync.md) ─── */

    /** The DSH Session panel opener, bound once per apply (client/900-registration.js). */
    let forgePanelPort = null
    function setForgePanelPort(port) { forgePanelPort = port }

    /**
     * The project's sync setting and PR/MR rows (`GET /projects/:id/change-requests`).
     * Read on mount, when the board view moved (throttled), after every forge
     * action and on a slow timer; a failed read keeps the last data.
     */
    function useForgeSync(view) {
      const projectId = view?.project?.projectId ?? null
      const updatedAt = Number(view?.updatedAt ?? 0)
      const [state, setState] = useState({ data: null, error: null, ready: false, projectId: null })
      const bump = useRef(null)
      if (bump.current === null) bump.current = { listeners: new Set(), value: 0 }
      const subscribeAttempt = useCallback((listener) => {
        bump.current.listeners.add(listener)
        return () => bump.current.listeners.delete(listener)
      }, [])
      const attempt = useSyncExternalStore(subscribeAttempt, () => bump.current.value, () => bump.current.value)
      const retry = useCallback(() => {
        bump.current.value += 1
        for (const listener of [...bump.current.listeners]) listener()
      }, [])
      const last = useRef({ projectId: null, at: 0, inflight: false })
      const mounted = useRef(true)
      const load = useCallback((force = false) => {
        if (projectId === null) return Promise.resolve()
        const now = Date.now()
        if (!force && last.current.projectId === projectId && now - last.current.at < 5000) return Promise.resolve()
        last.current = { projectId, at: now, inflight: true }
        return request(`/projects/${encodeURIComponent(projectId)}/change-requests`).then(
          (data) => {
            last.current.inflight = false
            if (mounted.current && last.current.projectId === projectId) setState({ data, error: null, ready: true, projectId })
            return data
          },
          (error) => {
            last.current.inflight = false
            if (mounted.current && last.current.projectId === projectId) {
              // Keep the earlier data only when it belongs to this same project.
              setState(current => current.projectId === projectId
                ? { data: current.data, error, ready: current.ready, projectId }
                : { data: null, error, ready: false, projectId })
            }
            return undefined
          },
        )
      }, [projectId])
      useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])
      useEffect(() => {
        if (projectId === null) return undefined
        let cancelled = false
        last.current = { projectId: null, at: 0, inflight: false }
        load(true)
        const timer = setInterval(() => { if (!cancelled) load(true) }, 60_000)
        return () => { cancelled = true; clearInterval(timer) }
      }, [projectId, attempt, load])
      // The board view moves after create/claim/submit and after actions: follow it, throttled.
      useEffect(() => {
        if (projectId !== null) load(false)
      }, [projectId, updatedAt, load])
      return {
        // Until the first read lands, cards get `{ unresolved: true }` from the handlers and fail closed.
        // A result belongs to the project it was read for: another project's data
        // never rides along through a switch (the hook is mounted per board, not re-keyed).
        data: state.projectId === projectId ? state.data : null,
        ready: state.projectId === projectId && state.ready === true,
        error: state.projectId === projectId ? state.error : null,
        refresh: () => load(true),
        // Adopt one row from an action (its view arrives on the stream).
        adopt: (row) => {
          if (row === null || row === undefined) return
          setState(current => (current.projectId !== projectId ? current : { error: current.error, ready: current.ready, projectId: current.projectId, data: (() => {
            const base = current.data ?? { syncMode: 'origin', changeRequests: [] }
            const rows = (base.changeRequests ?? []).filter(entry => !(entry.subject === row.subject && entry.subjectId === row.subjectId))
            return { ...base, changeRequests: [...rows, row] }
          })() }))
        },
        retry,
        setData: data => setState(current => ({ data, error: current.error })),
      }
    }

    /** One stored PR/MR row of a task (`task` + task id) or a pilot (`pilot` + pilot id). */
    function forgeRowFor(data, subject, subjectId) {
      return (data?.changeRequests ?? []).find(row => row.subject === subject && row.subjectId === subjectId) ?? null
    }

    /** Human text for a row's state and checks. */
    function forgeLinkState(row, t) {
      if (row === null || row === undefined) return []
      // DSH reports a draft as `state: 'open'` with `draft: true`.
      const shown = row.state === 'open' && row.draft === true ? 'draft' : row.state === 'none' ? 'open' : row.state
      const states = [t(`forge.state.${shown}`)]
      if (row.state === 'open') {
        if (row.checksRollup === 'pending') states.push(t('forge.state.pending'))
        if (row.checksRollup === 'failure') states.push(t('forge.state.failing'))
        if (row.reviewDecision === 'changes-requested') states.push(t('forge.state.changes'))
      }
      return states
    }

    /** `dsh-resource://forge-changes/<session>/change/<url>` (the forge panel's changes tab). */
    function forgeChangesAddress(sessionId, url) {
      return `dsh-resource://forge-changes/${encodeURIComponent(String(sessionId))}/change/${encodeURIComponent(String(url))}`
    }

    /**
     * Open a PR/MR in the DSH Session panel: show the board Session, wait for the
     * right sidebar to mount it (briefly) and open the forge changes tab; any
     * unavailable service or failure falls back to the host page in a new tab.
     * @param {any} ctx client root context
     * @returns {(sessionId: string|null, url: string) => { mode: 'panel'|'browser' }}
     */
    function bindForgePanel(ctx) {
      const get = name => (typeof ctx?.get === 'function' ? ctx.get(name) : ctx?.[name])
      return (sessionId, url) => {
        const text = String(url ?? '')
        if (text === '') return { mode: 'browser' }
        const fallback = () => {
          globalThis.window?.open?.(text, '_blank', 'noopener,noreferrer')
          return { mode: 'browser' }
        }
        try {
          const workspace = get('uiWorkspace')
          const sidebar = get('sidebarRight')
          if (typeof sessionId !== 'string' || sessionId === '' || typeof workspace?.openSession !== 'function'
            || typeof sidebar?.openResource !== 'function') return fallback()
          workspace.openSession(sessionId)
          const address = forgeChangesAddress(sessionId, text)
          const mounted = sidebar.mounted?.getSnapshot?.()
          if (mounted === sessionId) {
            sidebar.openResource(address)
            return { mode: 'panel' }
          }
          // The panel mounts after the Session shows; retry briefly instead of racing it.
          let tries = 0
          const timer = setInterval(() => {
            tries += 1
            try {
              if (sidebar.mounted?.getSnapshot?.() === sessionId) {
                clearInterval(timer)
                sidebar.openResource(address)
              } else if (tries >= 30) {
                clearInterval(timer)
                globalThis.window?.open?.(text, '_blank', 'noopener,noreferrer')
              }
            } catch {
              clearInterval(timer)
              globalThis.window?.open?.(text, '_blank', 'noopener,noreferrer')
            }
          }, 100)
          return { mode: 'panel' }
        } catch {
          return fallback()
        }
      }
    }

    /** HTTP calls of the forge feature. */
    const forgeRequests = {
      status: projectId => request(`/projects/${encodeURIComponent(projectId)}/change-requests`),
      open: (projectId, taskId) => request(`/tasks/${encodeURIComponent(taskId)}/change-request`, { method: 'POST', body: { projectId } }),
      merge: (projectId, taskId, body) => request(`/tasks/${encodeURIComponent(taskId)}/change-request/merge`, { method: 'POST', body: { projectId, ...(body ?? {}) } }),
      retry: (projectId, taskId, body) => request(`/tasks/${encodeURIComponent(taskId)}/change-request/retry`, { method: 'POST', body: { projectId, ...(body ?? {}) } }),
      openPilot: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/change-request`, { method: 'POST', body: {} }),
      mergePilot: (pilotId, body) => request(`/pilot/runs/${encodeURIComponent(pilotId)}/change-request/merge`, { method: 'POST', body: { ...(body ?? {}) } }),
      retryPilot: (pilotId, body) => request(`/pilot/runs/${encodeURIComponent(pilotId)}/change-request/retry`, { method: 'POST', body: { ...(body ?? {}) } }),
      returnPilot: (pilotId, text) => request(`/pilot/runs/${encodeURIComponent(pilotId)}/change-request/return`, { method: 'POST', body: { text: String(text ?? '') } }),
    }

    /** The PR/MR link with its state; click opens the DSH Session panel (or the host page). */
    function ChangeRequestLink({ row, sessionId, compact = false, openPanel, t }) {
      if (row === null || row === undefined || typeof row.url !== 'string' || row.url === '') return null
      // A done task has no claimant any more: the Session recorded on the row still opens the panel.
      const session = typeof sessionId === 'string' && sessionId !== '' ? sessionId : row.sessionId ?? null
      const states = forgeLinkState(row, t)
      const label = row.number === null || row.number === undefined ? 'PR/MR' : t('forge.link', { number: row.number })
      return h('button', {
        type: 'button', className: `rb-btn rb-btn-link rb-forge-link${compact ? ' rb-forge-link-compact' : ''}`,
        'data-forge-link': row.url, title: row.url, 'aria-label': `${label} — ${states.join(', ')}`,
        onClick: () => { if (typeof openPanel === 'function') openPanel(session, row.url) },
      },
      h('span', { className: 'rb-mono' }, label),
      states.map(state => h('span', { key: state, className: 'rb-forge-chip', 'data-forge-state': state }, state)))
    }

    /**
     * The Session a task's PR/MR link opens: its claimant, else its most recent
     * chat Session (the ledger lists the newest first), else null so the link
     * falls back to the Session recorded on the PR/MR row.
     */
    function taskSessionOf(task) {
      const chats = Array.isArray(task?.chatSessionIds) ? task.chatSessionIds.filter(id => typeof id === 'string' && id !== '') : []
      return task?.claim?.sessionId ?? chats[0] ?? null
    }

    /** A failed forge action: the code host's reason and Retry. */
    function ForgeFailure({ row, busy = false, onRetry, t }) {
      if (row === null || row === undefined || row.retryable !== true) return null
      const reason = String(row.lastAction?.reason ?? '')
      return h('div', { className: 'rb-notice rb-notice-error rb-forge-failure', role: 'alert', 'data-forge-failure': row.url ?? '' },
        h('p', { className: 'rb-forge-reason' }, t('forge.failed', { reason })),
        h('button', {
          type: 'button', className: 'rb-btn', disabled: busy === true, 'data-forge-retry': row.subjectId,
          onClick: () => { if (typeof onRetry === 'function') onRetry(row) },
        }, busy === true ? t('forge.retrying') : t('forge.retry')))
    }

    /** Why PR/MRs cannot be opened here, or null when they can. */
    function forgeUnavailable(data, t) {
      const forge = data?.forge
      if (data !== null && data !== undefined && forge?.available === true) return null
      const reason = forge?.reason ?? 'bundle-missing'
      return t(`forge.unavailable.${reason}`, { name: data?.remote?.name ?? 'origin', url: data?.remote?.url ?? '' })
    }

    /**
     * Merge consent: the exact PR/MR, remote, host, branch, base, worktree and
     * (for a pilot) tested commit this confirmation merges — what the human saw.
     */
    function ForgeMergeConfirmation({ confirmation, busy = false, onConfirm, onCancel, t }) {
      const row = confirmation?.row ?? {}
      const host = row.host ?? ''
      const worktree = confirmation?.worktree ?? null
      return h('div', { className: 'rb-card rb-forge-confirm', role: 'group', 'aria-label': t('forge.mergeTitle', { host }) },
        h('h4', { className: 'rb-section-title' }, t('forge.mergeTitle', { host })),
        h('p', { className: 'rb-caption' },
          t('forge.mergeSteps', {
            branch: row.branch ?? '', host, remote: confirmation?.remote ?? 'origin', base: confirmation?.baseBranch ?? 'main',
            worktree: worktree ?? t('forge.noWorktree'),
          })),
        row.url ? h('p', { className: 'rb-caption rb-mono', 'data-forge-confirm-url': row.url }, row.url) : null,
        confirmation?.testedAt ? h('p', { className: 'rb-caption rb-mono' }, t('pilot.gate.testedCommit', { commit: String(confirmation.testedAt).slice(0, 7) })) : null,
        h('p', { className: 'rb-caption' }, t('forge.mergeNote', { remote: confirmation?.remote ?? 'origin', base: confirmation?.baseBranch ?? 'main' })),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-forge-merge-confirm': row.subjectId ?? '', onClick: onConfirm },
            busy ? t('forge.merging') : t('forge.mergeAction')),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: onCancel }, t('forge.cancel'))))
    }

    /**
     * A task in review, in origin mode: Open PR/MR, Merge through the code host,
     * the link and state, and the code host's reason with Retry. The local merge
     * actions are never rendered here.
     */
    function ForgeTaskReview({ task, project, data, row, busy = false, t, onChange, openPanel }) {
      const [confirming, setConfirming] = useState(false)
      useEffect(() => { if (task?.status !== 'review') setConfirming(false) }, [task?.status])
      const unavailable = forgeUnavailable(data, t)
      // Open PR/MR stays available until an open request exists; a closed one can be
      // replaced (the Host finds nothing for its head and creates a new PR/MR).
      const live = row !== null && row !== undefined && row.number !== null && row.number !== undefined && row.state === 'open'
      const call = (action) => { if (!busy) onChange?.(action) }
      // The human just confirmed this exact state: its current consent token goes with the merge.
      const confirmMerge = () => { if (!busy) onChange?.('merge', { confirmation: task?.integrationToken }) }
      return h('div', { className: 'rb-forge-review', 'data-forge-review': task?.id ?? '' },
        row === null || row === undefined ? null : h('div', { className: 'rb-row rb-wrap' }, h(ChangeRequestLink, { row, sessionId: taskSessionOf(task), openPanel, t })),
        unavailable === null ? null : h('p', { className: 'rb-notice rb-notice-error', 'data-forge-unavailable': data?.forge?.reason ?? '' }, unavailable),
        // A failed Merge's Retry re-merges, so it carries the current consent too.
        h(ForgeFailure, { row, busy, onRetry: () => { if (!busy) onChange?.('retry', { confirmation: task?.integrationToken }) }, t }),
        row?.stateError === null || row?.stateError === undefined ? null : h('p', { className: 'rb-caption rb-forge-state-error', 'data-forge-state-error': '' }, row.stateError),
        confirming ? h(ForgeMergeConfirmation, {
          confirmation: {
            row: { ...row, branch: row?.branch ?? task?.target?.branch, host: row?.host ?? data?.forge?.host, subjectId: task?.id },
            remote: data?.remoteName ?? 'origin', baseBranch: project?.baseBranch ?? 'main', worktree: task?.target?.worktree ?? null,
          },
          busy, onConfirm: () => { setConfirming(false); confirmMerge() }, onCancel: () => setConfirming(false), t,
        }) : null,
        h('div', { className: 'rb-row rb-wrap' },
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy === true || unavailable !== null || live,
            'data-forge-open': task?.id ?? '', onClick: () => call('open'),
          }, busy ? t('forge.opening') : t('forge.open')),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy === true || unavailable !== null || confirming,
            'data-forge-merge': task?.id ?? '', onClick: () => setConfirming(true),
          }, busy ? t('forge.merging') : t('forge.mergeAction'))))
    }

    /**
     * A milestone pilot's final review in origin mode: Open PR/MR, Merge through
     * the code host (the pilot's own confirmation token), the link, Request
     * changes, and — while the host holds the merge — its reason with Retry or
     * Send back.
     */
    function ForgePilotReview({ pilot, project, data, busy = false, busyAction = null, t, onAction, openPanel }) {
      const row = forgeRowFor(data, 'pilot', pilot?.id)
      return pilot?.phase === 'merging'
        ? h(ForgePilotMerging, { pilot, data, row, busy, t, onAction, openPanel })
        : h(ForgePilotConsent, { pilot, project, data, row, busy, busyAction, t, onAction, openPanel })
    }

    function ForgePilotConsent({ pilot, project, data, row, busy, busyAction, t, onAction, openPanel }) {
      const [confirming, setConfirming] = useState(false)
      const [reason, setReason] = useState('')
      const review = Array.isArray(pilot?.reviews) ? pilot.reviews.at(-1) : null
      const run = Array.isArray(pilot?.qaRuns) ? pilot.qaRuns.at(-1) : null
      const unavailable = forgeUnavailable(data, t)
      const hasToken = typeof pilot?.confirmation === 'string' && pilot.confirmation.length > 0
      const live = row?.state === 'open'
      const runAction = (kind, body) => { if (!busy) onAction?.(kind, pilot?.id, body) }
      return h('section', { className: 'rb-card rb-pilot-gate rb-forge-pilot-gate', 'data-forge-pilot-gate': 'review' },
        h('h3', { className: 'rb-section-title' }, t('pilot.gate.review')),
        review === null ? null : h('p', { className: 'rb-caption' }, t('pilot.gate.reviewCode', { verdict: review.verdict, commit: String(review.commit).slice(0, 7) })),
        run === null ? null : h('p', { className: 'rb-caption' }, t('pilot.gate.reviewQa', { verdict: run.verdict, commit: String(run.commit).slice(0, 7) })),
        row === null ? null : h('div', { className: 'rb-row rb-wrap' }, h(ChangeRequestLink, { row, sessionId: pilot?.sessionId ?? null, openPanel, t })),
        unavailable === null ? null : h('p', { className: 'rb-notice rb-notice-error', 'data-forge-unavailable': data?.forge?.reason ?? '' }, unavailable),
        // Awaiting review, only a failed Open is retryable: any merge failure left on
        // the row belongs to an earlier attempt (a merge that starts moves the pilot to
        // `merging`), and its Retry would be refused, so it is not offered.
        h(ForgeFailure, { row: row?.lastAction?.kind === 'open' ? row : null, busy, onRetry: () => runAction('retry', { confirmation: pilot?.confirmation }), t }),
        confirming ? h(ForgeMergeConfirmation, {
          confirmation: {
            row: { ...row, branch: row?.branch ?? pilot?.branch, host: row?.host ?? data?.forge?.host, subjectId: pilot?.id },
            remote: data?.remoteName ?? 'origin', baseBranch: project?.baseBranch ?? 'main', worktree: pilot?.worktree ?? null,
            testedAt: run?.commit ?? null,
          },
          busy, token: pilot?.confirmation, onConfirm: () => runAction('merge', { confirmation: pilot?.confirmation }), onCancel: () => setConfirming(false), t,
        }) : null,
        h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.gate.changesPlaceholder')),
          h('textarea', { className: 'rb-pilot-textarea', rows: 2, value: reason, onChange: event => setReason(String(event?.target?.value ?? '')) })),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || unavailable !== null || live || pilot?.phase !== 'awaiting_review',
            'data-forge-open-pilot': pilot?.id ?? '', onClick: () => runAction('open'),
          }, busyAction === 'open' ? t('forge.opening') : t('forge.pilot.open', { milestone: pilot?.milestoneId ?? '' })),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy || unavailable !== null || confirming || !hasToken || pilot?.phase !== 'awaiting_review',
            'data-forge-merge-pilot': pilot?.id ?? '', onClick: () => setConfirming(true),
          }, busyAction === 'merge' ? t('forge.merging') : t('forge.pilot.merge', { host: row?.host ?? data?.forge?.host ?? '' })),
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || reason.trim() === '',
            'data-forge-changes': pilot?.id ?? '', onClick: () => runAction('changes', { text: reason.trim() }),
          }, t('pilot.gate.changes'))))
    }

    function ForgePilotMerging({ pilot, data, row, busy, t, onAction, openPanel }) {
      const [reason, setReason] = useState('')
      const [askBack, setAskBack] = useState(false)
      const runAction = kind => { if (!busy) onAction?.(kind, pilot?.id, kind === 'return' ? { text: reason.trim() } : undefined) }
      return h('section', { className: 'rb-card rb-pilot-gate rb-forge-pilot-gate', 'data-forge-pilot-gate': 'merging' },
        h('h3', { className: 'rb-section-title' }, t('forge.pilot.waiting', { host: row?.host ?? data?.forge?.host ?? '' })),
        row === null ? null : h('div', { className: 'rb-row rb-wrap' }, h(ChangeRequestLink, { row, sessionId: pilot?.sessionId ?? null, openPanel, t })),
        h(ForgeFailure, { row, busy, onRetry: () => runAction('retry'), t }),
        row?.retryable !== true ? null : (askBack ? h('div', { className: 'rb-forge-return' },
          h('label', { className: 'rb-pilot-field' },
            h('span', { className: 'rb-caption' }, t('forge.pilot.backPlaceholder')),
            h('textarea', { className: 'rb-pilot-textarea', rows: 2, value: reason, onChange: event => setReason(String(event?.target?.value ?? '')) })),
          h('div', { className: 'rb-row' },
            h('button', { type: 'button', className: 'rb-btn', disabled: busy, 'data-forge-return-send': pilot.id, onClick: () => runAction('return') }, t('forge.pilot.back')),
            h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: () => setAskBack(false) }, t('forge.cancel'))))
          : h('button', { type: 'button', className: 'rb-btn', 'data-forge-return': pilot.id, onClick: () => setAskBack(true) }, t('forge.pilot.back'))))
    }

    /** The pilot gate wrapper: the forge gate in origin mode, the local one otherwise. */
    function PilotForgeGate({ pilot, project, data, busy, busyAction, t, onAction, footer, openPanel }) {
      // Origin, or not known yet (unresolved): the local merge gate only shows once the setting says local.
      if (data !== null && data !== undefined && data.unresolved !== true && data.syncMode !== 'origin') {
        return h(PilotReviewGate, { pilot, project, busy, busyAction, onAction, footer, t })
      }
      const forge = h(ForgePilotReview, {
        pilot, project, data, busy, busyAction, t, openPanel,
        onAction: (kind, pilotId, body) => (kind === 'changes'
          ? onAction?.run?.('decide', pilotId, { gate: 'review', decision: 'changes', text: body?.text })
          : onAction?.forge?.(kind, pilotId, body)),
      })
      return footer != null && typeof createPortal === 'function' ? h(React.Fragment, null, forge, footer) : forge
    }

    /** A failure status for a pilot whose PR/MR merge the host refused. */
    function pilotForgeFailureStatus(pilot, forge, t) {
      if (pilot?.phase !== 'merging') return null
      const row = forgeRowFor(forge, 'pilot', pilot.id)
      if (row?.retryable !== true) return null
      return { kind: 'blocked', title: t('pilot.card.forgeFailed'), why: String(row.lastAction?.reason ?? ''), action: 'retry', secondary: 'back' }
    }

    /**
     * The sync setting in the board's settings popover. It saves through
     * `onSave(projectId, patch)` (the board's own settings request) and keeps
     * the fields it saved, so the reload after the save does not revert them.
     */
    function ForgeSyncSettings({ view, data, busy = false, onSave = null, t }) {
      const [error, setError] = useState(null)
      const current = data?.syncMode ?? 'local'
      const [syncMode, setSyncMode] = useState(current)
      const [remoteName, setRemoteName] = useState(data?.remoteName ?? 'origin')
      const [saving, setSaving] = useState(false)
      const [notice, setNotice] = useState(null)
      useEffect(() => {
        setSyncMode(current)
        setRemoteName(data?.remoteName ?? 'origin')
      }, [current, data?.remoteName])
      const save = (event) => {
        event?.preventDefault?.()
        const projectId = view?.project?.projectId
        if (projectId === undefined || typeof onSave !== 'function') return
        const patch = {}
        if (syncMode !== current) patch.syncMode = syncMode
        const remote = remoteName.trim()
        if (remote !== '' && remote !== (data?.remoteName ?? 'origin')) patch.remoteName = remote
        if (Object.keys(patch).length === 0) return
        patch.baseConfigVersion = view?.project?.configVersion
        setSaving(true)
        setNotice(null)
        setError(null)
        Promise.resolve(onSave(projectId, patch)).then(
          () => {
            setSaving(false)
            setNotice(t('forge.sync.saved'))
            setSyncMode(patch.syncMode ?? current)
            if (patch.remoteName !== undefined) setRemoteName(patch.remoteName)
          },
          (failure) => { setSaving(false); setError(failure) },
        )
      }
      const unavailable = forgeUnavailable(data, t)
      return h('div', { className: 'rb-forge-settings', 'data-forge-settings': '', role: 'group', 'aria-label': t('forge.sync.title') },
        h('div', { className: 'rb-label' }, t('forge.sync.title')),
        h('p', { className: 'rb-caption', style: { margin: '0' } }, t('forge.sync.hint')),
        h('form', { onSubmit: save, className: 'rb-forge-settings-form' },
          h('label', { className: 'rb-row' },
            h('span', { className: 'rb-caption' }, t('forge.sync.mode')),
            h('select', { className: 'rb-select', name: 'syncMode', value: syncMode, disabled: busy || saving, onChange: event => setSyncMode(String(event.target.value)) },
              h('option', { value: 'local' }, t('forge.sync.local')),
              h('option', { value: 'origin' }, t('forge.sync.origin')))),
          h('label', { className: 'rb-row' },
            h('span', { className: 'rb-caption' }, t('forge.sync.remote')),
            h('input', {
              className: 'rb-input rb-mono', name: 'remoteName', value: remoteName, autoComplete: 'off', spellCheck: false,
              disabled: busy || saving, maxLength: 200, onChange: event => setRemoteName(String(event.target.value)),
            })),
          data?.remote?.exists === true
            ? h('p', { className: 'rb-caption rb-mono', style: { margin: '0' } }, t('forge.sync.detected', { name: data.remote.name, url: data.remote.url }))
            : h('p', { className: 'rb-caption', style: { margin: '0' } }, t('forge.sync.missing', { name: remoteName.trim() || 'origin' })),
          h('div', { className: 'rb-row' },
            h('button', { type: 'submit', className: 'rb-btn', disabled: busy || saving, 'data-forge-sync-save': '' },
              saving ? t('forge.opening') : t('forge.sync.save')))),
        h(ErrorLine, { error, t }),
        notice === null ? null : h('p', { className: 'rb-caption', role: 'status' }, notice),
        unavailable === null ? null : h('p', { className: 'rb-caption rb-forge-note', 'data-forge-settings-note': '' }, unavailable))
    }

    /** Task PR/MR actions for the drawer, chat and cards: `perform` owns busy and errors. */
    function forgeTaskRunner({ project, forge, perform }) {
      return forgeTaskAction({ project, forge, perform })
    }

    /**
     * Run one forge request for a task or pilot and adopt the row it changed:
     * on success `{ changeRequest }` replaces the stored row; on a refusal the
     * error body's `changeRequest` is adopted the same way, so the reason and
     * Retry show at once without another read.
     */
    function forgeAction(forge, send) {
      return () => Promise.resolve().then(send).then(
        (result) => { forge?.adopt?.(result?.changeRequest); return result },
        (error) => {
          if (error?.details?.changeRequest !== undefined) { forge?.adopt?.(error.details.changeRequest); forge?.refresh?.() }
          throw error
        },
      )
    }

    /** A board click on a task's Open PR/MR / Merge / Retry; Retry re-runs whatever failed. */
    function forgeTaskAction({ project, forge, perform }) {
      const send = (action, task, body) => request(`/tasks/${encodeURIComponent(task.id)}/change-request${action}`, {
        method: 'POST', body: { projectId: project?.projectId, ...(body ?? {}) },
      })
      return {
        open: task => perform(forgeAction(forge, () => send('', task))),
        merge: (task, body) => perform(forgeAction(forge, () => send('/merge', task, body))),
        // The Host re-runs the action that failed (Open or Merge) with its own consent.
        retry: (task, body) => perform(forgeAction(forge, () => send('/retry', task, body ?? { confirmation: task?.integrationToken }))),
      }
    }

    /** One pilot PR/MR request by action kind. */
    function forgePilotRequest(kind, pilotId, body) {
      return kind === 'return' || kind === 'back' ? forgeRequests.returnPilot(pilotId, body?.text ?? '')
        : kind === 'retry' ? forgeRequests.retryPilot(pilotId, body)
          : kind === 'merge' ? forgeRequests.mergePilot(pilotId, body) : forgeRequests.openPilot(pilotId)
    }


    /** The pilot face of `forge` state for the board and its drawer: rows, actions, panel. */
    function forgePilot(forge, perform) {
      return {
        data: forge.ready === false ? { unresolved: true } : forge.data,
        forge: (kind, pilotId, body) => perform(forgeAction(forge, () => forgePilotRequest(kind, pilotId, body))),
        openPanel: (session, url) => forgePanelPort?.(session, url),
      }
    }
