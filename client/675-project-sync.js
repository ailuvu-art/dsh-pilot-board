    /* ── .roadmap/ project sync: status, push, pull, migrate (2026-12-08) ──── */

    const projectSyncPath = (projectId, rest = '') => `/projects/${encodeURIComponent(projectId)}/sync${rest}`
    const PROJECT_SYNC_STATUSES = ['synced', 'ahead', 'behind', 'diverged', 'uninitialized']
    /** Statuses that need the human's attention on the toolbar. */
    const PROJECT_SYNC_ATTENTION = new Set(['ahead', 'behind', 'diverged'])
    /** One GET /sync shared by the toolbar and the dialog, so opening it does not repeat the read. */
    let syncInFlight = null
    function fetchProjectSync(projectId, key) {
      if (syncInFlight !== null && syncInFlight.key === key) return syncInFlight.promise
      const promise = request(projectSyncPath(projectId)).finally(() => {
        if (syncInFlight !== null && syncInFlight.key === key) syncInFlight = null
      })
      syncInFlight = { key, promise }
      return promise
    }

    /**
     * The project's live `.roadmap/` status. Re-read whenever the project or a
     * field the Host updates on sync/roadmap writes changes — including the
     * `bundleSyncedAt` of an SSE frame, so every open board converges.
     */
    function useProjectSync(projectId, view) {
      const [state, setState] = useState(null)
      const [error, setError] = useState(null)
      const [loading, setLoading] = useState(false)
      const ticket = useRef(0)
      const lastProject = useRef(null)
      const updatedAt = view?.updatedAt ?? null
      const roadmapVersion = view?.project?.roadmapVersion ?? null
      const bundleSyncedAt = view?.project?.bundleSyncedAt ?? null
      const load = useCallback(() => {
        const mine = ++ticket.current
        // A different project never shows the previous project's badge while its read is in flight.
        if (lastProject.current !== projectId) {
          lastProject.current = projectId
          setState(null); setError(null)
        }
        if (projectId === null || projectId === undefined || projectId === '') {
          setState(null); setError(null); setLoading(false)
          return Promise.resolve(null)
        }
        setLoading(true)
        const key = `${projectId}|${updatedAt}|${roadmapVersion}|${bundleSyncedAt}`
        return fetchProjectSync(projectId, key).then((answer) => {
          if (ticket.current !== mine) return null
          setState(answer); setError(null)
          return answer
        }, (failed) => {
          if (ticket.current === mine) setError(failed)
          return null
        }).finally(() => {
          if (ticket.current === mine) setLoading(false)
        })
      }, [projectId, updatedAt, roadmapVersion, bundleSyncedAt])
      useEffect(() => { load() }, [load])
      return { state, error, loading, reload: load }
    }

    /** "Ahead — changes not in git" and the other four, from the route's status. */
    function projectSyncStatusLabel(status, t) {
      return t(`projectSync.status.${status ?? 'unknown'}`)
    }

    /** The toolbar dot: only a state the human must resolve shows it. */
    function ProjectSyncDot({ status }) {
      return PROJECT_SYNC_ATTENTION.has(status)
        ? h('span', { className: 'rb-dot rb-sync-dot', 'data-sync-attention': status, 'aria-hidden': 'true' })
        : null
    }

    /**
     * The sync card inside the roadmap dialog: the status badge, Sync to Project
     * (commit or files only), Pull from Project, the diverged overwrite choice,
     * and the one-way legacy `ROADMAP.md` migration. The old file export and
     * source switch are gone: `.roadmap/` is the repository format.
     */
    function ProjectSyncSection({ store, projectId, view, syncState = null, syncError = null, reloadSync = () => {}, t }) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [notice, setNotice] = useState(null)
      const [commitToBase, setCommitToBase] = useState(true)
      const [removeLegacy, setRemoveLegacy] = useState(true)
      const [confirm, setConfirm] = useState(null)
      const [failureStatus, setFailureStatus] = useState(null)
      const project = view?.project ?? {}
      const base = String(project.baseBranch ?? 'main')
      const path = String(project.roadmapPath ?? 'ROADMAP.md')
      const legacy = project.roadmapSource !== 'db'
      const propStatus = PROJECT_SYNC_STATUSES.includes(syncState?.status) ? syncState.status : null
      // A refused push/pull carries the status it saw; show it until the prop catches up.
      const status = failureStatus !== null && failureStatus.from === propStatus ? failureStatus.status : propStatus
      const known = status !== null
      const hasLegacyFile = syncState?.hasLegacyMarkdown === true

      const run = (call, done) => {
        if (busy) return Promise.resolve(null)
        setBusy(true); setError(null); setNotice(null)
        return Promise.resolve().then(call).then((answer) => {
          if (answer?.view !== undefined && answer.view !== null) applyView(store, answer.view, projectId)
          else if (answer?.project !== undefined) applyView(store, answer, projectId)
          setConfirm(null)
          setFailureStatus(null)
          const text = done?.(answer)
          if (typeof text === 'string' && text !== '') setNotice(text)
          else if (Array.isArray(text) && text.length > 0) setNotice(text)
          reloadSync?.()
          return answer
        }, (failed) => {
          setError(failed)
          setConfirm(null)
          // A stale "synced/ahead" badge would hide the recovery controls: adopt the
          // diverged status the Host refused with, then refetch to confirm it.
          if (failed?.code === 'sync-diverged' && PROJECT_SYNC_STATUSES.includes(failed?.details?.status)) {
            setFailureStatus({ from: propStatus, status: failed.details.status })
          }
          if (failed?.code === 'sync-diverged') reloadSync?.()
          return null
        }).finally(() => setBusy(false))
      }
      const warningNotices = answer => (Array.isArray(answer?.warnings) ? answer.warnings : [])
        .filter(warning => typeof warning === 'string' && warning !== '')
        .map(warning => t('projectSync.pushWarning', { warning }))
      const pushed = (answer) => {
        const summary = answer?.noop === true
        ? t('projectSync.pushedNoop')
        : typeof answer?.commit === 'string' && answer.commit !== ''
          ? t('projectSync.pushedCommit', { base, commit: shortCommit(answer.commit) })
          : t('projectSync.written', { count: Number(answer?.filesWritten ?? 0) })
        // A commit that could not fast-forward the checkout is not a clean commit.
        const warnings = warningNotices(answer)
        return warnings.length === 0 ? summary : [summary, ...warnings]
      }
      const push = (force, commit = commitToBase) => run(
        () => request(projectSyncPath(projectId, '/push'), { method: 'POST', body: { commitToBase: commit, ...(force === true ? { force: true } : {}) } }),
        pushed)
      const pull = force => run(
        () => request(projectSyncPath(projectId, '/pull'), { method: 'POST', body: { force: force === true } }),
        () => t('projectSync.pulled', { base }))
      const migrate = () => run(
        () => request(projectSyncPath(projectId, '/migrate'), { method: 'POST', body: { commitToBase, removeLegacyMarkdown: removeLegacy } }),
        (answer) => {
          const summary = answer?.removedLegacyMarkdown === true ? t('projectSync.migratedRemoved', { path }) : t('projectSync.migrated')
          const warnings = warningNotices(answer)
          return warnings.length === 0 ? summary : [summary, ...warnings]
        })

      const commitBox = h('label', { className: 'rb-row' },
        h('input', {
          type: 'checkbox', checked: commitToBase, disabled: busy, 'data-sync-commit': '',
          onChange: event => setCommitToBase(event.target.checked === true),
        }),
        h('span', null, t('projectSync.commitToBase', { base })))
      const syncBlock = h('div', { className: 'rb-rs-sync-actions' },
        commitBox,
        h('p', { className: 'rb-caption' }, t('projectSync.commitHint')),
        h('div', { className: 'rb-row rb-wrap' },
          rsButton('push', t('projectSync.sync'), () => push(false), busy, { className: 'rb-btn rb-btn-primary', 'data-sync-action': 'push' }),
          rsButton('push-files', t('projectSync.writeOnly'), () => push(false, false), busy, { 'data-sync-action': 'push-files' })))
      const pullBlock = h('div', { className: 'rb-row rb-wrap' },
        rsButton('pull', t('projectSync.pull'), () => setConfirm({ kind: 'pull' }), busy, { className: 'rb-btn rb-btn-primary', 'data-sync-action': 'pull' }))
      const divergedBlock = h('div', { className: 'rb-rs-diverged', 'data-sync-diverged': '' },
        h('p', { className: 'rb-caption' }, t('projectSync.resolveHint')),
        h('div', { className: 'rb-row rb-wrap' },
          rsButton('overwrite-git', t('projectSync.overwriteGit'), () => setConfirm({ kind: 'push-force' }), busy, { 'data-sync-action': 'push-force' }),
          rsButton('overwrite-board', t('projectSync.overwriteBoard'), () => setConfirm({ kind: 'pull-force' }), busy, { 'data-sync-action': 'pull-force' })))
      const migrateBlock = h('div', { className: 'rb-rs-migrate', 'data-sync-migrate': '' },
        h('p', { className: 'rb-caption' }, t('projectSync.migrateHint', { path, base })),
        h('label', { className: 'rb-row' },
          h('input', {
            type: 'checkbox', checked: removeLegacy, disabled: busy, 'data-sync-remove-legacy': '',
            onChange: event => setRemoveLegacy(event.target.checked === true),
          }),
          h('span', null, t('projectSync.removeLegacy'))),
        h('div', { className: 'rb-row' },
          rsButton('migrate', t('projectSync.migrate'), migrate, busy, { className: 'rb-btn rb-btn-primary', 'data-sync-action': 'migrate' })))
      const confirmText = confirm === null
        ? null
        : t(confirm.kind === 'pull' ? 'projectSync.pullConfirm'
          : confirm.kind === 'push-force' ? 'projectSync.overwriteGitConfirm' : 'projectSync.overwriteBoardConfirm', { base })
      const confirmBlock = confirm === null ? null : h('div', { className: 'rb-card rb-rs-confirm', role: 'group', 'data-sync-confirm': confirm.kind },
        h('p', { className: 'rb-caption' }, confirmText),
        h('div', { className: 'rb-row' },
          rsButton('cancel', t('projectSync.cancel'), () => setConfirm(null), busy, { 'data-sync-action': 'cancel' }),
          rsButton('confirm', t(confirm.kind === 'pull' ? 'projectSync.pullConfirmYes' : 'projectSync.confirm'), () => {
            if (confirm.kind === 'pull') pull(false)
            // Overwriting the repository always commits: the commit toggle is not
            // rendered while diverged, so it must not silently send files only.
            else if (confirm.kind === 'push-force') push(true, true)
            else pull(true)
          }, busy, { className: 'rb-btn rb-btn-primary', 'data-sync-action': 'confirm' })))

      const hintKey = legacy ? 'projectSync.hint.git' : `projectSync.hint.${status ?? 'unknown'}`
      const synced = typeof syncState?.syncedAt === 'number' && syncState.syncedAt > 0
        ? h('p', { className: 'rb-caption', 'data-sync-synced-at': String(syncState.syncedAt) }, t('projectSync.lastSynced', { time: relativeTime(syncState.syncedAt, Date.now(), t) }))
        : null
      const notices = notice === null ? [] : Array.isArray(notice) ? notice : [notice]
      const actions = legacy
        ? (hasLegacyFile ? migrateBlock : null)
        : !known ? null
          : status === 'diverged' ? divergedBlock
            : status === 'behind' ? pullBlock
              : syncBlock

      return h('section', { className: 'rb-card rb-rs-sync', 'data-project-sync': status ?? 'unknown', 'aria-label': t('projectSync.title') },
        h('div', { className: 'rb-row rb-wrap' },
          h('strong', { className: 'rb-grow' }, t('projectSync.title')),
          h('span', { className: `rb-chip rb-sync-${status ?? 'unknown'}`, 'data-sync-status': status ?? 'unknown' }, projectSyncStatusLabel(status, t))),
        h('p', { className: 'rb-caption' }, t(hintKey, { base, path })),
        syncError !== null ? h(ErrorLine, { error: syncError, t }) : null,
        !known && syncState === null && syncError === null ? h('p', { className: 'rb-caption' }, t('projectSync.loading')) : null,
        synced,
        h(ErrorLine, { error, t }),
        notices.length === 0 ? null : h('div', { className: 'rb-rs-notices', 'data-sync-notices': '' },
          notices.map((line, index) => h('p', {
            key: `notice-${index}`, className: `rb-notice ${index === 0 ? 'rb-notice-ok' : ''}`, role: 'status',
          }, line))),
        confirmBlock, actions)
    }
