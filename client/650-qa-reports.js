    /* ── QA reports (M5.1) ────────────────────────────────────────────────── */

    const emptyQaReports = (projectId = null) => ({ projectId, list: [], loaded: false, loadError: null, evidence: new Map() })
    const emptyTaskQaReports = (projectId = null, taskId = null) => ({
      projectId, taskId, list: [], branchHead: null, loaded: false, loading: false, loadError: null, evidence: new Map(),
    })

    /** Shared on-demand evidence reader for project-wide and task-scoped QA stores. */
    function createEvidenceLoader(base, state, publish, isActive, timeoutMs) {
      const loads = new Map()
      function loadEvidence(id) {
        if (!isActive()) return Promise.resolve()
        const known = state.evidence.get(id)
        if (typeof known?.content === 'string') return Promise.resolve()
        if (loads.has(id)) return loads.get(id).done
        const read = boundedAttentionRequest(`${base}/qa-evidence/${encodeURIComponent(id)}`, timeoutMs)
        loads.set(id, read)
        state.evidence.set(id, { loading: true })
        publish()
        read.done = read.result.then((row) => {
          if (!isActive()) return
          if (row?.id !== id || typeof row.content !== 'string' || typeof row.report?.id !== 'string') throw new BoardError('request', 'Invalid evidence.')
          state.evidence.set(id, row)
        }).catch((error) => {
          if (isActive()) state.evidence.set(id, { error })
        }).finally(() => {
          loads.delete(id)
          publish()
        })
        return read.done
      }
      function cancelAll() {
        for (const read of loads.values()) read.cancel()
        loads.clear()
      }
      return { loadEvidence, cancelAll }
    }

    /**
     * One project's QA reports on the board: the summaries (GET
     * /projects/:id/qa-reports, newest first per task) and each evidence item's
     * content on demand. Reports and evidence are immutable, so a loaded item is kept.
     */
    function createQaReportStore(projectId, onChange, timeoutMs = 10_000) {
      const state = emptyQaReports(projectId)
      const base = `/projects/${encodeURIComponent(projectId)}`
      let active = true
      let listing = null
      let dirty = false
      const publish = () => {
        if (active) onChange({ ...state, evidence: new Map(state.evidence) })
      }
      const { loadEvidence, cancelAll } = createEvidenceLoader(base, state, publish, () => active, timeoutMs)

      function refresh() {
        if (!active) return Promise.resolve()
        if (listing !== null) {
          dirty = true
          return listing.done
        }
        dirty = false
        const read = boundedAttentionRequest(`${base}/qa-reports`, timeoutMs)
        listing = read
        read.done = read.result.then((payload) => {
          if (listing !== read) return
          if (!Array.isArray(payload?.reports)) throw new BoardError('request', 'Invalid QA report list.')
          state.list = payload.reports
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

      return { refresh, loadEvidence, dispose: () => {
        active = false
        listing?.cancel()
        listing = null
        cancelAll()
      } }
    }

    /**
     * Lazy task-scoped QA store: queries `/projects/:id/qa-reports?taskId=:taskId`
     * and records `branchHead` so the merge confirmation can flag stale QA commits.
     */
    function createTaskQaStore(projectId, taskId, onChange, timeoutMs = 10_000) {
      const state = emptyTaskQaReports(projectId, taskId)
      const base = `/projects/${encodeURIComponent(projectId)}`
      const path = `${base}/qa-reports?taskId=${encodeURIComponent(taskId)}`
      let active = true
      let listing = null
      let dirty = false
      const publish = () => {
        if (active) onChange({ ...state, evidence: new Map(state.evidence) })
      }
      const { loadEvidence, cancelAll } = createEvidenceLoader(base, state, publish, () => active, timeoutMs)

      function refresh() {
        if (!active) return Promise.resolve()
        if (listing !== null) {
          dirty = true
          return listing.done
        }
        dirty = false
        // A refresh keeps the loaded report and branchHead on screen; only a first load shows loading.
        state.loading = !state.loaded
        state.loadError = null
        publish()
        const read = boundedAttentionRequest(path, timeoutMs)
        listing = read
        read.done = read.result.then((payload) => {
          if (listing !== read) return
          if (!Array.isArray(payload?.reports)) throw new BoardError('request', 'Invalid QA report list.')
          state.list = payload.reports
          state.branchHead = typeof payload.branchHead === 'string' && payload.branchHead !== '' ? payload.branchHead : null
          state.loaded = true
          state.loading = false
          state.loadError = null
          publish()
        }).catch((error) => {
          if (listing !== read) return
          state.loading = false
          state.loadError = error
          publish()
        }).finally(() => {
          if (listing !== read) return
          listing = null
          if (dirty) return refresh()
        })
        return read.done
      }

      return { refresh, loadEvidence, dispose: () => {
        active = false
        listing?.cancel()
        listing = null
        cancelAll()
      } }
    }

    /** One task's reports, newest first (the list arrives that way per task). */
    const qaReportsOf = (list, taskId) => (Array.isArray(list) ? list : []).filter(row => row?.taskId === taskId && typeof row.id === 'string' && Array.isArray(row.results))

    /** The first 7 characters of a commit, for labels (the full sha is in the title). */
    const shortSha = commit => String(commit ?? '').slice(0, 7)
    const QA_TONES = { pass: 'done', fail: 'blocked', 'not-checked': 'todo', incomplete: 'review' }

    /** Pass / Fail / Not checked for a result, or Passed / Failed / Incomplete for a report. */
    function QaBadge({ kind, value, t }) {
      const known = Object.hasOwn(QA_TONES, value) && (kind === 'result' ? value !== 'incomplete' : value !== 'not-checked') ? value : null
      if (known === null) return h('span', { className: 'rb-chip' }, String(value ?? ''))
      return h('span', { className: `rb-badge rb-st-${QA_TONES[known]}`, 'data-qa': `${kind}-${known}` },
        h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), t(`qa.${kind}.${known}`))
    }

    /** Latest, or Superseded by <sha> (<build>). */
    function QaStanding({ report, t }) {
      if (report.latest === true) return h('span', { className: 'rb-chip rb-chip-done', 'data-qa': 'latest' }, t('qa.latest'))
      const next = report.supersededBy
      const commit = shortSha(next?.commit)
      return h('span', { className: 'rb-chip rb-qa-superseded', 'data-qa': 'superseded', title: next?.commit ?? '' },
        typeof next?.build === 'string' && next.build !== '' ? t('qa.supersededByBuild', { commit, build: next.build }) : t('qa.supersededBy', { commit }))
    }

    /**
     * An opened evidence item: which report, commit and build it comes from,
     * whether that report is still the latest (read from the current list, so
     * a newer report marks it superseded at once), then the content — text as
     * plain text, an image only as a PNG/JPEG/GIF/WebP data URL.
     */
    function QaEvidenceBody({ entry, item, reports, t }) {
      if (entry === undefined || entry.loading === true) return h('p', { className: 'rb-caption', role: 'status' }, t('qa.evidenceLoading'))
      if (entry.error !== undefined) return h(ErrorLine, { error: entry.error, t })
      const from = entry.report
      const standing = reports.find(row => row.id === from.id) ?? from
      // Current only if both the list and the evidence's own answer say so: either may be the newer read.
      const latest = standing.latest === true && from.latest === true
      // The newest report known to either read; never this report's own commit.
      const newest = reports.find(row => row.taskId === from.taskId && row.latest === true && row.id !== from.id)
      const latestCommit = latest ? from.commit : (newest?.commit ?? from.supersededBy?.commit ?? standing.supersededBy?.commit)
      const header = typeof from.build === 'string' && from.build !== ''
        ? t('qa.evidenceFromBuild', { id: from.id, commit: from.commit, build: from.build })
        : t('qa.evidenceFrom', { id: from.id, commit: from.commit })
      const image = entry.kind === 'image' && /^image\/(png|jpeg|gif|webp)$/.test(String(entry.mediaType ?? ''))
      return h('div', { className: 'rb-qa-evidence', 'data-evidence-id': entry.id },
        h('p', { className: 'rb-caption rb-mono' }, header),
        latest
          ? h('p', { className: 'rb-caption', 'data-qa': 'evidence-current' }, t('qa.evidenceCurrent'))
          : h('p', { className: 'rb-notice rb-qa-stale', role: 'note', 'data-qa': 'evidence-superseded' }, t('qa.evidenceSuperseded', { commit: shortSha(latestCommit) })),
        image
          ? h('img', { className: 'rb-qa-image', src: `data:${entry.mediaType};base64,${entry.content}`, alt: t('qa.imageAlt', { title: item.title, commit: shortSha(from.commit) }) })
          : h('pre', { className: 'rb-pre rb-revision-body' }, entry.kind === 'image' ? '' : entry.content))
    }

    function QaEvidenceItemView({ item, open, onToggle, state, reports, t }) {
      const title = typeof item.title === 'string' ? item.title : ''
      return h('li', { className: 'rb-qa-evidence-item', 'data-evidence-id': item.id },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-chip' }, item.kind === 'image' ? t('qa.kind.image') : t('qa.kind.text')),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': open, onClick: onToggle,
          }, open ? t('qa.evidenceClose', { title }) : t('qa.evidenceOpen', { title }))),
        open ? h(QaEvidenceBody, { entry: state.evidence?.get(item.id), item, reports, t }) : null)
    }

    function QaEvidenceItem({ item, state, controls, reports, t }) {
      const [open, setOpen] = useState(false)
      return h(QaEvidenceItemView, {
        item, open, state, reports, t,
        onToggle: () => {
          if (!open) void controls?.loadEvidence?.(item.id)
          setOpen(value => !value)
        },
      })
    }

    /** One report: verdict, standing, commit/build/branch, author, time, summary and its results. */
    function QaReportView({ report, state, controls, reports, t }) {
      const at = Number.isFinite(report.at) ? report.at : null
      const author = typeof report.author === 'string' ? report.author : ''
      return h('li', { className: `rb-revision rb-qa-report${report.latest === true ? '' : ' rb-qa-old'}`, 'data-qa-report-id': report.id, 'data-commit': report.commit },
        h('div', { className: 'rb-row rb-wrap' },
          h(QaBadge, { kind: 'verdict', value: report.verdict, t }),
          h(QaStanding, { report, t }),
          h('span', { className: 'rb-chip', title: report.commit }, t('qa.commit', { commit: shortSha(report.commit) })),
          typeof report.build === 'string' && report.build !== '' ? h('span', { className: 'rb-chip' }, t('qa.build', { build: report.build })) : null),
        h('div', { className: 'rb-task-meta' },
          h('span', { className: 'rb-mono', title: t('qa.reportId') }, report.id),
          h('span', { className: 'rb-mono rb-caption' }, report.commit),
          typeof report.branch === 'string' && report.branch !== '' ? h('span', { className: 'rb-caption' }, t('qa.branch', { branch: report.branch })) : null,
          author === '' ? null : h('span', { className: 'rb-mono rb-caption', title: author }, t('qa.author', { author: shortSession(author) })),
          at === null ? null : h('span', { className: 'rb-caption', title: new Date(at).toISOString?.() ?? '' }, clockTime(at))),
        typeof report.summary === 'string' && report.summary !== '' ? h('p', { className: 'rb-feedback-text' }, report.summary) : null,
        h('ol', { className: 'rb-qa-results', 'aria-label': t('qa.resultsLabel', { commit: shortSha(report.commit) }) },
          report.results.map((row, index) => h('li', { key: `r-${index}`, className: 'rb-qa-result', 'data-result': row.result },
            h('div', { className: 'rb-row rb-wrap' },
              h(QaBadge, { kind: 'result', value: row.result, t }),
              h('span', { className: 'rb-qa-criterion' }, String(row.criterion ?? ''))),
            typeof row.note === 'string' && row.note !== '' ? h('p', { className: 'rb-caption rb-feedback-text' }, row.note) : null,
            h('ul', { className: 'rb-qa-evidence-list' }, (Array.isArray(row.evidence) ? row.evidence : []).filter(item => typeof item?.id === 'string')
              .map(item => h(QaEvidenceItem, { key: item.id, item, state, controls, reports, t })))))))
    }

    /** A task's QA reports, newest first: collapsed to a count until opened. */
    function QaSectionView({ reports, open, onToggle, state, controls, t }) {
      const count = reports.length
      return h('div', { className: 'rb-revisions rb-qa' },
        h('button', { type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': open, onClick: onToggle },
          open ? t('qa.sectionHide', { count }) : t('qa.sectionShow', { count })),
        open ? h('ul', { className: 'rb-revision-list', 'aria-label': t('qa.listLabel') },
          reports.map(report => h(QaReportView, { key: report.id, report, state, controls, reports: state.list ?? reports, t }))) : null,
        open ? h(ErrorLine, { error: state.loadError, t }) : null)
    }

    function QaSection({ reports, state, controls, t }) {
      const [open, setOpen] = useState(false)
      return h(QaSectionView, { reports, open, state, controls, t, onToggle: () => setOpen(value => !value) })
    }

    /** Compact QA summary banner inside `IntegrationConfirmation` (M8.2 + M5.1). */
    function QaMergeBanner({ qa, t }) {
      if (qa === null || qa === undefined || qa.state === null || qa.state === undefined) return null
      const { state, controls } = qa
      if (state.loadError !== null && state.loadError !== undefined) {
        return h('div', { className: 'rb-qa-banner', 'data-qa': 'banner-error' },
          h(ErrorLine, { error: state.loadError, t }),
          typeof controls?.refresh === 'function'
            ? h('div', { className: 'rb-row' },
                h('button', { type: 'button', className: 'rb-btn', onClick: () => { void controls.refresh() } }, t('integrate.qaRetry')))
            : null)
      }
      if (state.loading === true || !state.loaded) {
        return h('p', { className: 'rb-qa-banner rb-caption', role: 'status', 'data-qa': 'banner-loading' }, t('integrate.qaLoading'))
      }
      const reports = typeof state.taskId === 'string' && state.taskId !== ''
        ? qaReportsOf(state.list, state.taskId)
        : (Array.isArray(state.list) ? state.list : [])
      if (reports.length === 0) {
        return h('p', { className: 'rb-notice rb-qa-banner', role: 'status', 'data-qa': 'banner-none' }, t('integrate.qaNone'))
      }
      const latest = reports.find(row => row?.latest === true) ?? reports[0]
      const results = Array.isArray(latest.results) ? latest.results : []
      const passed = results.filter(row => row?.result === 'pass').length
      const total = results.length
      const commit = shortSha(latest.commit)
      const branchHead = typeof state.branchHead === 'string' && state.branchHead !== '' ? state.branchHead : null
      const stale = branchHead !== null && branchHead !== latest.commit
      const matches = branchHead !== null && branchHead === latest.commit
      return h('div', { className: `rb-qa-banner${stale ? ' rb-qa-stale' : ''}`, 'data-qa': 'banner-report' },
        h('div', { className: 'rb-row rb-wrap' },
          h(QaBadge, { kind: 'verdict', value: latest.verdict, t }),
          h('span', { className: 'rb-caption' }, t('integrate.qaCounts', { passed, total })),
          h('span', { className: 'rb-chip', title: latest.commit }, t('qa.commit', { commit })),
          typeof latest.build === 'string' && latest.build !== '' ? h('span', { className: 'rb-chip' }, t('qa.build', { build: latest.build })) : null),
        matches ? h('p', { className: 'rb-caption', style: { margin: 0 }, 'data-qa': 'head-match' }, t('integrate.qaMatchesHead', { commit })) : null,
        stale ? h('p', { className: 'rb-notice rb-qa-stale', role: 'note', 'data-qa': 'head-stale' }, t('integrate.qaStaleHead', { commit, head: shortSha(branchHead) })) : null)
    }

    /** Lazy task-scoped QA reports: zero network calls while no task is active; refreshes only on `[projectId, taskId, refreshKey]`. */
    function useTaskQaReports(projectId, taskId, refreshKey) {
      const [state, setState] = useState(emptyTaskQaReports)
      const control = useRef(null)
      const active = typeof projectId === 'string' && projectId !== '' && typeof taskId === 'string' && taskId !== ''
      useEffect(() => {
        if (!active) return undefined
        const store = createTaskQaStore(projectId, taskId, setState)
        control.current = store
        setState({ ...emptyTaskQaReports(projectId, taskId), loading: true })
        return () => {
          store.dispose()
          if (control.current === store) control.current = null
        }
      }, [projectId, taskId])
      useEffect(() => {
        if (!active) return
        void control.current?.refresh()
      }, [projectId, taskId, refreshKey])
      if (!active) return undefined
      const currentState = state.projectId === projectId && state.taskId === taskId
        ? state
        : { ...emptyTaskQaReports(projectId, taskId), loading: true }
      return { state: currentState, controls: control.current }
    }

    /** The card handler for a project's QA reports, or undefined while the list belongs to another project. */
    function qaHandle(projectId, view, qaReports) {
      return projectId !== null && view?.project?.projectId === projectId && qaReports?.state?.projectId === projectId
        ? { state: qaReports.state, controls: qaReports.controls } : undefined
    }

    /** The QA section a task card shows: nothing until the task has a report. */
    function qaCardChildren(handlers, task, t) {
      const qa = handlers?.qaReports
      const reports = qa === undefined ? [] : qaReportsOf(qa.state.list, task.id)
      return reports.length === 0 ? [] : [h(QaSection, { key: 'qa', reports, state: qa.state, controls: qa.controls, t })]
    }
