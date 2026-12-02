    /* ── Master agent pane (spec 2026-12-01-master-agent §5, docs/features/master.md) ── */

    /** Pseudo chat id: the board's chat seat shows the Master instead of a task chat. */
    const MASTER_CHAT = '@master'

    const masterPath = (projectId, rest = '') => `/projects/${encodeURIComponent(projectId)}/master${rest}`
    const proposalPath = (projectId, id, action) => masterPath(projectId, `/proposals/${encodeURIComponent(id)}/${action}`)

    /** The Master routes; every mutation sends a JSON object body (the API is JSON-only). */
    const masterRequests = {
      info: projectId => request(masterPath(projectId)),
      open: projectId => request(masterPath(projectId, '/open'), { method: 'POST', body: {} }),
      fresh: projectId => request(masterPath(projectId, '/new'), { method: 'POST', body: {} }),
      setModel: (projectId, selection) => request(masterPath(projectId, '/model'), { method: 'PUT', body: { selection } }),
      confirm: (projectId, id) => request(proposalPath(projectId, id, 'confirm'), { method: 'POST', body: {} }),
      reject: (projectId, id, reason) => request(proposalPath(projectId, id, 'reject'), { method: 'POST', body: reason ? { reason } : {} }),
    }

    const PROPOSAL_STATES = ['pending', 'applied', 'rejected', 'stale']
    const PROPOSAL_KINDS = ['milestone-add', 'milestone-drop', 'milestone-restore', 'agent-upsert', 'agent-remove', 'model-map']

    /** A proposal kind as a caption: known kinds localized, anything else as sent. */
    const proposalKindLabel = (kind, t) => (PROPOSAL_KINDS.includes(kind) ? t(`master.kind.${kind}`) : String(kind ?? ''))

    /** The Master's model as the header says it. */
    const masterModelLabel = (model, t) => (model?.kind === 'route' ? routeLabel(model) : t('master.modelDefault'))

    /** A diff line's class: added and removed lines, not the `+++`/`---` file headers. */
    function diffLineClass(line) {
      if (line.startsWith('+') && !line.startsWith('+++')) return 'rb-diff-add'
      if (line.startsWith('-') && !line.startsWith('---')) return 'rb-diff-del'
      return undefined
    }

    /** One proposal: summary, state, warnings, diff; Confirm / Reject (optional reason) only while pending. */
    function ProposalCard({ proposal, projectId, onDone, t }) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [rejecting, setRejecting] = useState(false)
      const [reason, setReason] = useState('')
      // A ref, not `busy`: two clicks in one tick see the same render's state.
      const inFlight = useRef(false)
      const reasonInput = useRef(null)
      useEffect(() => {
        if (rejecting) reasonInput.current?.focus?.()
      }, [rejecting])
      const act = (call) => {
        if (inFlight.current) return
        inFlight.current = true
        setBusy(true)
        setError(null)
        Promise.resolve().then(call).then(() => {
          inFlight.current = false
          setBusy(false)
          setRejecting(false)
          onDone?.(proposal?.id)
        }, (failure) => {
          inFlight.current = false
          setBusy(false)
          setError(failure ?? new Error('proposal action failed'))
          // A stale or closed proposal has moved on: show it where it went.
          if (failure?.code === 'proposal-stale' || failure?.code === 'proposal-closed') onDone?.(proposal?.id)
        })
      }
      const known = PROPOSAL_STATES.includes(proposal?.status)
      const status = known ? proposal.status : 'unknown'
      const pending = status === 'pending'
      const kind = proposal?.kind === undefined || proposal?.kind === null || proposal?.kind === '' ? null : proposalKindLabel(proposal.kind, t)
      const warnings = Array.isArray(proposal?.warnings) ? proposal.warnings : []
      const diff = typeof proposal?.diff === 'string' ? proposal.diff.replace(/\n$/, '') : ''
      const commit = typeof proposal?.commit === 'string' && proposal.commit !== '' ? proposal.commit : null
      return h('article', { className: `rb-card rb-master-card rb-master-${status}`, role: 'listitem', 'data-master-proposal': String(proposal?.id ?? '') },
        h('div', { className: 'rb-row rb-wrap' },
          h('strong', { className: 'rb-grow' }, String(proposal?.summary ?? '')),
          h('span', { className: `rb-caption rb-master-state-${status}` }, known ? t(`master.state.${status}`) : String(proposal?.status ?? ''))),
        kind === null ? null : h('p', { className: 'rb-caption rb-master-kind' }, kind),
        warnings.length === 0 ? null : h('ul', { className: 'rb-master-warn', 'aria-label': t('master.warnings') },
          warnings.map((warning, index) => h('li', { key: index }, String(warning)))),
        diff === '' ? null : h('pre', { className: 'rb-master-diff', tabIndex: 0, 'aria-label': t('master.diff') },
          diff.split('\n').map((line, index) => h('span', { key: index, className: diffLineClass(line) }, `${line}\n`))),
        !pending && typeof proposal?.reason === 'string' && proposal.reason !== '' ? h('p', { className: 'rb-caption' }, proposal.reason) : null,
        !pending && commit !== null ? h('p', { className: 'rb-caption rb-mono', title: commit }, t('master.commit', { commit: commit.slice(0, 7) })) : null,
        !pending && commit === null && Number.isInteger(proposal?.resultVersion) ? h('p', { className: 'rb-caption rb-mono' }, t('master.resultVersion', { version: proposal.resultVersion })) : null,
        h(ErrorLine, { error, t }),
        !pending ? null : rejecting
          ? h('div', { className: 'rb-row rb-wrap' },
            h('input', {
              ref: reasonInput, className: 'rb-input rb-grow', value: reason, maxLength: 500, disabled: busy,
              'aria-label': t('master.rejectReason'), placeholder: t('master.rejectReason'),
              onChange: event => setReason(String(event?.target?.value ?? '')),
              // Escape cancels the reason only; the board's pane Escape never sees it.
              onKeyDown: (event) => {
                if (event?.key !== 'Escape' || event.isComposing === true) return
                event.preventDefault?.()
                event.stopPropagation?.()
                setRejecting(false)
              },
            }),
            h('button', { type: 'button', className: 'rb-btn rb-btn-danger', disabled: busy, 'aria-busy': busy || undefined,
              onClick: () => act(() => masterRequests.reject(projectId, proposal.id, reason.trim())) }, t('master.reject')),
            h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => setRejecting(false) }, t('master.cancel')))
          : h('div', { className: 'rb-row rb-wrap' },
            h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'aria-busy': busy || undefined,
              onClick: () => act(() => masterRequests.confirm(projectId, proposal.id)) }, t('master.confirm')),
            h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => setRejecting(true) }, t('master.reject'))))
    }

    /**
     * The Master pane in the board's chat seat: header (title, model, New
     * conversation, close or Back), pending proposal cards, earlier proposals
     * folded, then the native conversation of the Master session. Mounting
     * opens the Master (the Host creates it only when none is stored); every
     * board frame (`version`) re-reads it, so cards follow the Host.
     */
    function MasterPane({ projectId, projectName, chat, openSession, compact = false, onClose, t, version }) {
      const [info, setInfo] = useState(null)
      const [error, setError] = useState(null)
      const [refreshError, setRefreshError] = useState(null)
      const [openFailure, setOpenFailure] = useState(null)
      const [attempt, setAttempt] = useState(0)
      const [starting, setStarting] = useState(false)
      const [state, setState] = useState(IDLE_CHAT)
      const [showClosed, setShowClosed] = useState(false)
      const target = useRef(null)
      const firstControl = useRef(null)
      const heading = useRef(null)
      const historyToggle = useRef(null)
      // Request ordering: every read or write that answers the Master gets a number; an
      // answer older than the latest applied one (e.g. a frame's GET sent before New
      // conversation or a Confirm answered) is dropped.
      const sent = useRef(0)
      const applied = useRef(0)
      const leaving = useRef(null)
      const project = String(projectName || projectId)
      const seat = typeof chat?.SessionProvider === 'function' && typeof chat?.renderSlot === 'function' && typeof chat?.slot === 'string'
      if (target.current === null) target.current = createChatTarget(() => chat?.getSessions?.(), setState)
      const load = (call, live = () => true) => {
        const number = ++sent.current
        return Promise.resolve().then(call).then((next) => {
          if (!live() || number < applied.current) return false
          applied.current = number
          setInfo(next)
          return true
        })
      }
      useEffect(() => () => target.current?.close({ quiet: true }), [])
      useEffect(() => {
        firstControl.current?.focus?.({ preventScroll: true })
      }, [])
      // Open on mount and on Retry; later frames only re-read.
      useEffect(() => {
        let cancelled = false
        setError(null)
        load(() => masterRequests.open(projectId), () => !cancelled).catch((failure) => { if (!cancelled) setError(failure) })
        return () => { cancelled = true }
      }, [projectId, attempt])
      const loaded = info !== null
      useEffect(() => {
        if (!loaded) return undefined
        let cancelled = false
        load(() => masterRequests.info(projectId), () => !cancelled).then((ok) => { if (ok) setRefreshError(null) }, () => {})
        return () => { cancelled = true }
      }, [version])
      const sessionId = info?.state === 'ready' && typeof info.sessionId === 'string' ? info.sessionId : null
      useEffect(() => {
        if (!seat || sessionId === null) target.current.close()
        else target.current.open(sessionId)
      }, [sessionId, attempt, seat])
      // A failed open is released only after the commit that unmounted its provider.
      useEffect(() => {
        if (state.status === 'error') target.current.releaseFailed()
      }, [state])
      const retry = () => {
        setOpenFailure(null)
        setAttempt(value => value + 1)
      }
      const startNew = () => {
        if (starting) return
        setStarting(true)
        setError(null)
        load(() => masterRequests.fresh(projectId)).catch(setError).finally(() => setStarting(false))
      }
      // A card that closed (or turned out closed) shows its outcome among the earlier
      // proposals. Its answer is newer than any read already on the way, so those are dropped.
      const refresh = (id) => {
        applied.current = ++sent.current
        leaving.current = id ?? null
        setShowClosed(true)
        setRefreshError(null)
        return load(() => masterRequests.info(projectId)).catch(setRefreshError)
      }
      const proposals = Array.isArray(info?.proposals) ? info.proposals : []
      const pending = proposals.filter(proposal => proposal?.status === 'pending')
      const closed = proposals.filter(proposal => proposal?.status !== 'pending').slice(0, 10)
      // The acted-on card left the list: focus goes to the earlier proposals, else the title.
      useEffect(() => {
        const id = leaving.current
        if (id === null || pending.some(proposal => proposal?.id === id)) return
        leaving.current = null
        const next = historyToggle.current ?? heading.current
        next?.focus?.({ preventScroll: true })
      }, [info])
      const openInDsh = async () => {
        setOpenFailure(null)
        try {
          const result = await openSession(sessionId)
          if (result?.ok === false) setOpenFailure(String(result.code ?? 'open-failed'))
        } catch (failure) {
          console.warn?.('[roadmap-board] Open in DSH failed', sessionId, failure)
          setOpenFailure('open-failed')
        }
      }
      const notice = (text, alert = false) => h('p', { className: alert ? 'rb-notice rb-notice-error' : 'rb-notice', role: alert ? 'alert' : 'status' }, text)
      const retryButton = () => h('button', { type: 'button', className: 'rb-btn', onClick: retry }, t('retry'))
      let body
      if (error !== null) {
        body = h('div', { className: 'rb-kb-chatstate' }, h(ErrorLine, { error, t }), retryButton())
      } else if (info === null) {
        body = h('div', { className: 'rb-kb-chatstate' }, notice(t('master.loading')))
      } else if (info.state === 'unavailable') {
        body = h('div', { className: 'rb-kb-chatstate' },
          notice(t('master.unavailable', { reason: String(info.reason ?? '') }), true),
          h('div', { className: 'rb-row rb-wrap' }, retryButton(),
            h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: starting, onClick: startNew }, t('master.startNew'))))
      } else if (sessionId === null) {
        body = h('div', { className: 'rb-kb-chatstate' }, notice(t('master.none')), retryButton())
      } else if (seat && state.reference !== null && state.sessionId === sessionId && (state.status === 'loading' || state.status === 'ready')) {
        const reference = state.reference
        body = h(ChatBoundary, {
          key: `master:${sessionId}`, onCrash: () => target.current.crashed(reference),
          fallback: () => h('div', { className: 'rb-kb-chatstate' }, notice(t('master.error.crashed'), true)),
        }, h('div', { className: 'rb-kb-chatbody', 'data-chat-session': sessionId },
          h(chat.SessionProvider, { session: reference }, chat.renderSlot(chat.slot, {}))))
      } else if (!seat || state.status === 'error') {
        const code = !seat ? 'unavailable' : String(state.code ?? 'open-failed')
        body = h('div', { className: 'rb-kb-chatstate' },
          notice(code === 'unavailable' ? t('chat.error.unavailable') : code === 'crashed' ? t('master.error.crashed') : t('master.error.failed', { code }), true),
          h('div', { className: 'rb-row rb-wrap' }, retryButton(),
            typeof openSession !== 'function' ? null : h('button', {
              type: 'button', className: 'rb-btn',
              onClick: () => { openInDsh() },
            }, t('chat.openInDsh'))),
          openFailure === null ? null : notice(t('chat.openFailed', { code: openFailure }), true))
      } else {
        body = h('div', { className: 'rb-kb-chatstate' }, notice(t('master.loading')))
      }
      return h('section', { className: 'rb-kb-chat rb-master', role: 'region', 'aria-label': t('master.pane', { project }), 'data-kanban-chat-pane': MASTER_CHAT },
        h('header', { className: 'rb-kb-chathead' },
          compact ? h('button', { type: 'button', className: 'rb-btn', ref: firstControl, onClick: onClose },
            h('span', { style: { display: 'inline-flex', transform: 'scaleX(-1)' } }, h(Glyph, { name: 'chevron', size: 12 })), t('chat.back')) : null,
          h('span', { className: 'rb-kb-chattitle', role: 'heading', 'aria-level': 2, tabIndex: -1, ref: heading, title: project },
            t('master.title', { project })),
          info === null ? null : h('span', { className: 'rb-caption', title: info.modelPending ? t('master.modelPending') : undefined },
            masterModelLabel(info.model, t), info.modelPending ? ` · ${t('master.modelPending')}` : ''),
          h('button', { type: 'button', className: 'rb-btn', disabled: info === null || starting, 'aria-busy': starting || undefined, onClick: startNew },
            t('master.newConversation')),
          compact ? null : h('button', {
            type: 'button', className: 'rb-btn rb-btn-icon', ref: firstControl, 'aria-label': t('chat.close'), title: t('chat.close'), onClick: onClose,
          }, h(Glyph, { name: 'x', size: 14 }))),
        pending.length === 0 ? null : h('div', { className: 'rb-master-cards', role: 'list', 'aria-label': t('master.pending', { count: pending.length }) },
          pending.map(proposal => h(ProposalCard, { key: proposal.id, proposal, projectId, onDone: refresh, t }))),
        h(ErrorLine, { error: refreshError, t }),
        closed.length === 0 ? null : h('div', { className: 'rb-master-closed' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-link', ref: historyToggle, 'aria-expanded': showClosed, onClick: () => setShowClosed(value => !value) },
            t('master.history', { count: closed.length })),
          !showClosed ? null : h('div', { className: 'rb-master-cards', role: 'list', 'aria-label': t('master.closedList') },
            closed.map(proposal => h(ProposalCard, { key: proposal.id, proposal, projectId, onDone: refresh, t })))),
        body)
    }

    /** The built-in `master` row in Subagent configuration: its model only, no Edit or Remove. */
    function MasterModelRow({ projectId, models, t }) {
      const [info, setInfo] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      useEffect(() => {
        if (typeof projectId !== 'string' || projectId === '') return undefined
        let cancelled = false
        masterRequests.info(projectId).then((next) => { if (!cancelled) setInfo(next) }, (failure) => { if (!cancelled) setError(failure) })
        return () => { cancelled = true }
      }, [projectId])
      if (info === null) return error === null ? null : h('li', { className: 'rb-agent-dir-row', 'data-agent-row': 'master' }, h(ErrorLine, { error, t }))
      // The Master has no "not assigned": clearing it means the DSH default.
      const change = (selection) => {
        setBusy(true)
        setError(null)
        masterRequests.setModel(projectId, selection ?? { kind: 'default' }).then(setInfo, setError).finally(() => setBusy(false))
      }
      return h('li', { className: 'rb-agent-dir-row', 'data-agent-row': 'master' },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-mono' }, 'master'),
          h('span', { className: 'rb-agent-status' }, t('master.builtin'))),
        h('p', { className: 'rb-caption' }, t('master.builtinHint')),
        h(AgentModelSelect, { agent: { name: 'master', model: info.model ?? { kind: 'default' } }, models, busy, t, onChange: change }),
        info.modelPending ? h('p', { className: 'rb-caption' }, t('master.modelPendingRow')) : null,
        h(ErrorLine, { error, t }))
    }
