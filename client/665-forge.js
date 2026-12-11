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
      const [state, setState] = useState({ data: null, error: null })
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
            if (mounted.current) setState({ data, error: null })
            return data
          },
          (error) => {
            last.current.inflight = false
            if (mounted.current) setState(current => ({ data: current.data, error }))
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
        data: state.data, error: state.error, refresh: () => load(true),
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
      const states = [t(`forge.state.${row.state === 'none' ? 'open' : row.state}`)]
      if (row.state === 'open' || row.state === 'draft') {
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
      const states = forgeLinkState(row, t)
      const label = row.number === null || row.number === undefined ? 'PR/MR' : t('forge.link', { number: row.number })
      return h('button', {
        type: 'button', className: `rb-btn rb-btn-link rb-forge-link${compact ? ' rb-forge-link-compact' : ''}`,
        'data-forge-link': row.url, title: row.url, 'aria-label': `${label} — ${states.join(', ')}`,
        onClick: () => { if (typeof openPanel === 'function') openPanel(sessionId, row.url) },
      },
      h('span', { className: 'rb-mono' }, label),
      states.map(state => h('span', { key: state, className: 'rb-forge-chip', 'data-forge-state': state }, state)))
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

    /** Merge consent: what the code host does, then what the board does locally. */
    function ForgeMergeConfirmation({ row, baseBranch, verification = null, busy = false, onConfirm, onCancel, t }) {
      return h('div', { className: 'rb-card rb-forge-confirm', role: 'group', 'aria-label': t('forge.mergeTitle', { host: row?.host ?? '' }) },
        h('h4', { className: 'rb-section-title' }, t('forge.mergeTitle', { host: row?.host ?? '' })),
        h('p', { className: 'rb-caption' },
          t('forge.mergeSteps', { branch: row?.branch ?? '', host: row?.host ?? '', remote: 'origin', base: baseBranch ?? 'main' })),
        verification === null ? null : h('p', { className: 'rb-caption rb-mono' }, verification),
        h('p', { className: 'rb-caption' }, t('forge.mergeNote', { remote: 'origin', base: baseBranch ?? 'main' })),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-forge-merge-confirm': row?.subjectId ?? '', onClick: onConfirm },
            busy ? t('forge.merging') : t('forge.mergeAction')),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: onCancel }, t('forge.cancel'))))
    }

    /**
     * A task in review, in origin mode: Open PR/MR, Merge through the code host,
     * the link and state, and the code host's reason with Retry. The local merge
     * actions are never rendered here.
     */
    function ForgeTaskReview({ task, project, data, row, busy = false, t, onOpen, onMerge, onRetry, openPanel }) {
      const [confirming, setConfirming] = useState(false)
      useEffect(() => { if (task?.status !== 'review') setConfirming(false) }, [task?.status])
      const unavailable = forgeUnavailable(data, t)
      const live = row?.state === 'open' || row?.state === 'draft'
      const run = (action) => {
        if (busy) return
        try { const result = action(); if (result && typeof result.catch === 'function') result.catch(() => {}) } catch { /* rendered from the store's error */ }
      }
      return h('div', { className: 'rb-forge-review', 'data-forge-review': task?.id ?? '' },
        row === null || row === undefined ? null : h('div', { className: 'rb-row rb-wrap' }, h(ChangeRequestLink, { row, sessionId: task?.claim?.sessionId ?? null, openPanel, t })),
        unavailable === null ? null : h('p', { className: 'rb-notice rb-notice-error', 'data-forge-unavailable': data?.forge?.reason ?? '' }, unavailable),
        h(ForgeFailure, { row, busy, onRetry: (failed) => run(() => onRetry?.(task, failed)), t }),
        confirming ? h(ForgeMergeConfirmation, {
          row, baseBranch: project?.baseBranch ?? 'main', busy,
          verification: project?.verifyCommand ? String(project.verifyCommand) : null,
          onConfirm: () => run(() => onMerge?.(task, { confirmation: task?.integrationToken })),
          onCancel: () => setConfirming(false), t,
        }) : null,
        h('div', { className: 'rb-row rb-wrap' },
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy === true || unavailable !== null || live,
            'data-forge-open': task?.id ?? '', onClick: () => run(() => onOpen?.(task)),
          }, busy ? t('forge.opening') : t('forge.open')),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy === true || unavailable !== null || confirming,
            'data-forge-merge': task?.id ?? '', onClick: () => setConfirming(true),
          }, busy ? t('forge.merging') : t('forge.mergeAction'))))
    }

    /**
     * The sync setting in the board's settings popover: the control saves
     * itself (PUT /projects/:id/settings) and reloads the PR/MR rows after.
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
        if (view?.project?.projectId === undefined || typeof onSave !== 'function') return
        const patch = {}
        if (syncMode !== current) patch.syncMode = syncMode
        const remote = remoteName.trim()
        if (remote !== '' && remote !== (data?.remoteName ?? 'origin')) patch.remoteName = remote
        if (Object.keys(patch).length === 0) return
        // Keep the form's stored values identical to what was saved: the effect
        // above reloads the data after a save, and it must not clobber them.
        setSyncMode(patch.syncMode ?? current)
        if (patch.remoteName !== undefined) setRemoteName(patch.remoteName)
        patch.baseConfigVersion = view?.project?.configVersion
        setSaving(true)
        setNotice(null)
        setError(null)
        saveSettings(onSave, view?.project?.projectId, patch).then(
          () => { setSaving(false); setNotice(t('forge.sync.saved')) },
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

    /** The forge requests of one project, with the board store kept in step. */
    function forgeTaskRunner({ store, project, forge }) {
      const adopt = (result) => {
        const row = result?.changeRequest
        if (row && forge) forge.setData(current => {
          const rows = (current?.changeRequests ?? []).filter(entry => !(entry.subject === row.subject && entry.subjectId === row.subjectId))
          return { ...(current ?? { syncMode: 'origin', changeRequests: [] }), changeRequests: [...rows, row] }
        })
        return result
      }
      return {
        open: task => taskRequest(store, task.id, 'change-request', { projectId: project?.projectId }, project?.projectId).then(adopt),
        merge: (task, body) => request(`/tasks/${encodeURIComponent(task.id)}/change-request/merge`, {
          method: 'POST', body: { projectId: project?.projectId, ...(body ?? {}) },
        }).then(adopt),
        retry: (task, body) => request(`/tasks/${encodeURIComponent(task.id)}/change-request/retry`, {
          method: 'POST', body: { projectId: project?.projectId, ...(body ?? {}) },
        }).then(adopt),
      }
    }
