    /* ── components ───────────────────────────────────────────────────────── */

    /** `t`, with a guard for a stubbed locale that echoes keys. */
    function hasCopy(t, key) {
      try {
        return t(key) !== key
      } catch {
        return false
      }
    }

    function ProgressBar({ done, total, status, small, label }) {
      const value = Number(done) || 0
      const max = Number(total) || 0
      const percent = max > 0 ? Math.max(0, Math.min(100, Math.round((value / max) * 100))) : 0
      return h('span', {
        'className': `rb-bar${small === true ? ' rb-bar-sm' : ''}${typeof status === 'string' ? ` rb-bar-${status}` : ''}`,
        'role': 'progressbar',
        'aria-valuemin': 0,
        'aria-valuemax': max,
        'aria-valuenow': value,
        'aria-label': label,
      }, h('span', { className: 'rb-bar-fill', style: { width: `${percent}%` } }))
    }

    function StatusBadge({ status, t }) {
      const known = ['todo', 'in_progress', 'blocked', 'review', 'done', 'dropped'].includes(status) ? status : 'todo'
      return h('span', { className: `rb-badge rb-st-${known}` }, h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), t(`status.${known}`))
    }

    /** The user's copy for a failure code; the Host's message is the tooltip. */
    function ErrorLine({ error, t }) {
      if (error === null || error === undefined) return null
      const code = errorCode(error)
      const message = String(error.message ?? '')
      const key = `error.${code}`
      const text = hasCopy(t, key) ? t(key) : t('error.unknown', { code })
      return h('p', { className: 'rb-notice rb-notice-error', role: 'alert', title: message }, text)
    }

    function SettingsForm({ view, busy, onClose, onSave, onError, extra = null, t }) {
      const [baseBranch, setBaseBranch] = useState(() => String(view?.project?.baseBranch ?? ''))
      const [roadmapPath, setRoadmapPath] = useState(() => String(view?.project?.roadmapPath ?? ''))
      const [verifyCommand, setVerifyCommand] = useState(() => String(view?.project?.verifyCommand ?? ''))
      // The settings version this form was opened at (M12.4): a save from a stale form is 409, never a silent overwrite.
      const [baseConfigVersion, setBaseConfigVersion] = useState(() => view?.project?.configVersion)
      // The newest view, read when a save fails: the stream may deliver it after this render.
      const latestView = useRef(view)
      latestView.current = view
      const first = useRef(null)
      useEffect(() => {
        if (typeof first.current?.focus === 'function') first.current.focus()
      }, [])
      const submit = (event) => {
        event?.preventDefault?.()
        const patch = {}
        if (baseBranch.trim() !== '' && baseBranch.trim() !== view?.project?.baseBranch) patch.baseBranch = baseBranch.trim()
        if (roadmapPath.trim() !== '' && roadmapPath.trim() !== view?.project?.roadmapPath) patch.roadmapPath = roadmapPath.trim()
        if (verifyCommand.trim() !== String(view?.project?.verifyCommand ?? '')) patch.verifyCommand = verifyCommand.trim()
        if (Object.keys(patch).length === 0) {
          onClose()
          return
        }
        if (Number.isInteger(baseConfigVersion)) patch.baseConfigVersion = baseConfigVersion
        onSave(patch).then(onClose, (failure) => {
          if (failure?.code === 'config-version-conflict') {
            // Show the settings as they are now; the next save is checked against them.
            const project = latestView.current?.project
            setBaseBranch(String(project?.baseBranch ?? ''))
            setRoadmapPath(String(project?.roadmapPath ?? ''))
            setVerifyCommand(String(project?.verifyCommand ?? ''))
            // Pin the version the shown fields belong to; if the stream has not caught up, the next save answers 409 again.
            setBaseConfigVersion(project?.configVersion)
          }
          onError(failure)
        })
      }
      return h('div', {
        className: 'rb-card', id: 'rb-settings', role: 'group', 'aria-label': t('header.settingsTitle'),
      },
      h('div', { className: 'rb-row' },
        h('h3', { className: 'rb-section-title' }, t('header.settingsTitle')),
        h('span', { className: 'rb-grow' }),
        h('button', { type: 'button', className: 'rb-btn', disabled: busy === true, onClick: onClose }, t('header.settingsClose'))),
      h('p', { className: 'rb-caption', style: { margin: '4px 0 6px' } }, t('header.settingsHint')),
      h('form', { onSubmit: submit, style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
        h('label', { className: 'rb-label', htmlFor: 'rb-base-branch' }, t('header.baseBranchLabel'),
          h('input', {
            id: 'rb-base-branch', ref: first, className: 'rb-input', name: 'baseBranch', value: baseBranch,
            autoComplete: 'off', spellCheck: false, disabled: busy === true,
            onChange: (event) => setBaseBranch(String(event.target.value ?? '')),
          })),
        h('label', { className: 'rb-label', htmlFor: 'rb-roadmap-path' }, t('header.roadmapPathLabel'),
          h('input', {
            id: 'rb-roadmap-path', className: 'rb-input', name: 'roadmapPath', value: roadmapPath,
            autoComplete: 'off', spellCheck: false, disabled: busy === true,
            onChange: (event) => setRoadmapPath(String(event.target.value ?? '')),
          })),
        h('label', { className: 'rb-label', htmlFor: 'rb-verify-command' }, t('header.verifyCommandLabel'),
          h('input', {
            id: 'rb-verify-command', className: 'rb-input rb-mono', name: 'verifyCommand', value: verifyCommand,
            autoComplete: 'off', spellCheck: false, disabled: busy === true, maxLength: 1000,
            placeholder: 'npm run check && npm test',
            onChange: (event) => setVerifyCommand(String(event.target.value ?? '')),
          })),
        h('div', { className: 'rb-row', style: { marginTop: '2px' } },
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: busy === true }, t('header.settingsSave')))),
      // A slot for settings that belong to a feature (M14.5: project agents).
      extra === null || extra === undefined ? null : h('div', { className: 'rb-settings-extra' }, extra))
    }

    /** One event line of a timeline (newest first). */
    function TimelineRow({ event, task, t, showTask }) {
      const kind = hasCopy(t, `event.${event.kind}`) ? String(event.kind) : 'note'
      const actor = hasCopy(t, `actor.${event.actor}`) ? String(event.actor) : 'system'
      const text = typeof event.text === 'string' && event.text.trim() !== '' ? event.text : null
      const where = typeof event.worktree === 'string' && event.worktree !== '' ? event.worktree : (typeof event.branch === 'string' ? event.branch : null)
      return h('li', { className: 'rb-timeline-row' },
        h('span', { className: 'rb-mono rb-caption', title: new Date(Number(event.at)).toISOString?.() ?? clockTime(event.at) }, clockTime(event.at)),
        h('span', { className: 'rb-muted' },
          showTask === true ? h('span', null, h('span', { className: 'rb-mono' }, String(task?.id ?? '')), ' · ') : null,
          `${t(`actor.${actor}`)} ${t(`event.${kind}`)}`),
        where === null ? h('span') : h('span', { className: 'rb-caption rb-mono', title: where }, where.split('/').filter(Boolean).slice(-2).join('/')),
        text === null ? null : h('span', { className: 'rb-timeline-text' }, text))
    }

    /**
     * Release / Reopen / Mark as done for one task, shown only where SPEC §5
     * allows it. Manual completion asks once, because it writes Done without a
     * review and unlocks dependents.
     */
    function TaskActions({ task, disabled, run, t }) {
      const [open, setOpen] = useState(false)
      const [confirming, setConfirming] = useState(null)
      const kinds = actionsForTask(task)
      if (kinds.length === 0 || typeof run !== 'function') return null
      const label = t('task.actions', { id: task.id })
      const choose = (kind) => {
        if (kind === 'mark-done') {
          setConfirming(kind)
          return
        }
        setOpen(false)
        run(kind, task.id)
      }
      const close = () => {
        setOpen(false)
        setConfirming(null)
      }
      return h('div', { className: 'rb-actions' },
        h('button', {
          type: 'button', className: 'rb-btn rb-btn-icon', 'aria-haspopup': 'menu', 'aria-expanded': open,
          'aria-label': label, title: label, disabled: disabled === true,
          // With the confirmation open the trigger backs out to the menu; it never writes.
          onClick: () => (open && confirming === null ? close() : open ? setConfirming(null) : setOpen(true)),
        }, '⋯'),
        open === true ? h('div', { className: 'rb-menu', role: confirming === null ? 'menu' : 'group', 'aria-label': label },
          confirming === 'mark-done'
            ? h('div', { className: 'rb-confirm', role: 'group', 'aria-label': t('task.markDone'), 'data-confirm': 'mark-done' },
              h('p', { className: 'rb-caption' }, t('task.markDoneConfirm')),
              h('div', { className: 'rb-row' },
                h('button', { key: 'cancel', type: 'button', className: 'rb-btn', disabled: disabled === true, onClick: close }, t('task.cancel')),
                h('button', {
                  key: 'yes', type: 'button', className: 'rb-btn rb-btn-primary', disabled: disabled === true,
                  onClick: () => {
                    close()
                    run('mark-done', task.id)
                  },
                }, t('task.markDoneYes'))))
            : kinds.map(kind => h('button', {
              key: kind, type: 'button', role: 'menuitem', disabled: disabled === true,
              className: `rb-menu-item${kind === 'release' ? ' rb-menu-item-danger' : ''}`,
              onClick: () => choose(kind),
            }, t(kind === 'mark-done' ? 'task.markDone' : `task.${kind}`)))) : null)
    }

    /** What Approve or Merge will do; confirming is the human's consent to the deletions (spec §1). */
    function IntegrationConfirmation({ task, project, mode, busy, qa, t, onConfirm, onCancel }) {
      const branch = String(task.target?.branch ?? '')
      const worktree = typeof task.target?.worktree === 'string' && task.target.worktree !== '' ? task.target.worktree : null
      const command = typeof project?.verifyCommand === 'string' ? project.verifyCommand : ''
      const base = String(project?.baseBranch ?? 'main')
      // Opening rereads QA once so the HEAD comparison is current; the loaded report stays on screen meanwhile.
      useEffect(() => { void qa?.controls?.refresh?.() }, [])
      return h('div', { className: 'rb-card rb-integrate-confirm', role: 'group', 'aria-label': t(mode === 'approve' ? 'integrate.confirmTitle' : 'integrate.mergeTitle') },
        h('h4', { className: 'rb-section-title' }, t(mode === 'approve' ? 'integrate.confirmTitle' : 'integrate.mergeTitle')),
        qa ? h(QaMergeBanner, { qa, t }) : null,
        h('ul', { className: 'rb-integrate-steps' },
          h('li', null, t('integrate.rebaseAndMerge', { branch, base })),
          h('li', null, command === '' ? t('integrate.confirmNoCheck') : t('integrate.confirmCheck', { command })),
          worktree === null ? null : h('li', null, t('integrate.confirmRemove', { path: worktree })),
          h('li', null, t('integrate.confirmDelete', { branch }))),
        h('p', { className: 'rb-caption' }, t('integrate.confirmStop')),
        h('div', { className: 'rb-row' },
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', autoFocus: true, onClick: onCancel }, t('integrate.cancel')),
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy === true, onClick: onConfirm },
            mode === 'approve' ? t('integrate.confirmApprove') : t('integrate.confirmMerge'))))
    }

    const INTEGRATION_OUTCOMES = ['merged', 'conflict', 'check-failed', 'blocked']
    const INTEGRATION_STEPS = ['preflight', 'rebase', 'check', 'merge', 'cleanup']
    /** Not-merged outcomes after which the drawer also offers Approve without merging. */
    const FALLBACK_OUTCOMES = ['blocked', 'conflict', 'check-failed']
    const FETCHED_FALLBACK_OUTCOMES = ['conflict', 'check-failed']

    /** A synced branch offers Approve without merging only once a local merge attempt ran (`conflict` / `check-failed`). */
    function canApproveWithoutMerge(task) {
      const outcome = task?.integration?.outcome
      return task?.target?.synced === true ? FETCHED_FALLBACK_OUTCOMES.includes(outcome) : FALLBACK_OUTCOMES.includes(outcome)
    }

    /** A synced branch not yet proven fetched (`null` or `blocked` missing-branch attempt) shows the fetch hint instead. */
    function needsSyncedBranchFetch(task) {
      return task?.target?.synced === true && !FETCHED_FALLBACK_OUTCOMES.includes(task?.integration?.outcome)
    }

    /** The running step, or the last outcome with its detail; null when there is neither. */
    function IntegrationStatus({ task, integrating, t }) {
      if (integrating !== null && integrating !== undefined && integrating.taskId === task.id) {
        const step = INTEGRATION_STEPS.includes(integrating.step) ? integrating.step : 'preflight'
        return h('p', { className: 'rb-notice rb-integrate-running', role: 'status' }, t('integrate.running', { step: t(`integrate.step.${step}`) }))
      }
      const last = task.integration
      if (last === null || last === undefined || !INTEGRATION_OUTCOMES.includes(last.outcome)) return null
      const headline = last.outcome === 'merged'
        ? t('integrate.outcome.merged', { commit: String(last.commit ?? '').slice(0, 7) })
        : t(`integrate.outcome.${last.outcome}`)
      return h('div', { className: `rb-integrate rb-integrate-${last.outcome}`, role: last.outcome === 'merged' ? 'status' : 'alert' },
        h('p', { className: 'rb-integrate-head' }, headline),
        h('p', { className: 'rb-caption' }, String(last.text ?? '')),
        typeof last.detail === 'string' && last.detail !== '' ? h('pre', { className: 'rb-pre rb-integrate-detail' }, last.detail) : null)
    }

    /** Review block: the agent's summary, Approve, and a feedback box. */
    function ReviewBox({ task, disabled, onApprove, onFeedback, t, project, integrating, qa, forge = null, onForgeOpen, onForgeMerge, onForgeRetry, onOpenPanel }) {
      // M17.2: origin mode merges through PR/MRs only (client/665-forge.js).
      // M17.2: origin mode merges through PR/MRs only (client/665-forge.js).
      const origin = forge !== null && forge !== undefined && (forge.unresolved === true || forge.syncMode === 'origin')
      const [feedback, setFeedback] = useState('')
      const [busy, setBusy] = useState(null)
      const [notice, setNotice] = useState(null)
      const [confirming, setConfirming] = useState(false)
      const running = integrating !== null && integrating !== undefined
      const ownBranch = typeof task.target?.branch === 'string' && task.target.branch !== '' && task.target.branch !== project?.baseBranch
      const locked = disabled === true || busy !== null || running
      const summary = plainText(task.lastSummary)
      const approve = (body = {}) => {
        setNotice(null)
        setConfirming(false)
        setBusy('approve')
        onApprove(task.id, body).then(
          (view) => setNotice(view?.integrating?.taskId === task.id ? t('integrate.started') : ownBranch ? null : t('review.approved')),
          () => setNotice(null),
        ).finally(() => setBusy(null))
      }
      const send = () => {
        const text = feedback.trim()
        if (text === '') return
        setNotice(null)
        setBusy('feedback')
        onFeedback(task.id, text).then(() => {
          setFeedback('')
          setNotice(t('review.feedbackSent'))
        }, () => setNotice(null)).finally(() => setBusy(null))
      }
      return h('div', { className: 'rb-review' },
        h('h4', { className: 'rb-section-title' }, t('review.summary')),
        h('pre', { className: 'rb-pre' }, summary === '' ? '—' : summary),
        origin ? h(ForgeTaskReview, {
          task, project, data: forge, row: forgeRowFor(forge, 'task', task.id), busy: disabled === true || busy !== null,
          t, openPanel: onOpenPanel,
          onChange: (action, body) => (action === 'open' ? onForgeOpen : action === 'merge' ? onForgeMerge : onForgeRetry)?.(task, body),
        }) : null,
        h('div', { className: 'rb-row' },
          origin ? null : confirming ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: locked, onClick: ownBranch ? () => setConfirming({ task, project }) : () => approve() },
            busy === 'approve' ? t('review.approving') : t('review.approve')),
          !confirming && ownBranch && canApproveWithoutMerge(task)
            ? h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => approve({ merge: false }) }, t('integrate.approveWithoutMerge')) : null,
          notice === null || (notice === t('integrate.started') && integrating?.taskId !== task.id)
            ? null : h('span', { className: 'rb-muted', role: 'status' }, notice)),
        confirming ? h(IntegrationConfirmation, { ...confirming, mode: 'approve', busy: locked, qa, t, onConfirm: () => approve({ confirmation: confirming.task.integrationToken }), onCancel: () => setConfirming(false) }) : null,
        !confirming && ownBranch && needsSyncedBranchFetch(task)
          ? h('p', { className: 'rb-caption', 'data-synced-branch': task.target.branch }, t('integrate.syncedBranchHint', { branch: task.target.branch }))
          : null,
        h('label', { className: 'rb-label' }, t('review.feedbackLabel'),
          h('textarea', {
            className: 'rb-input', rows: 3, value: feedback, placeholder: t('review.empty'), disabled: locked,
            'aria-label': t('review.feedbackLabel'),
            onChange: (event) => setFeedback(String(event.target.value ?? '')),
          })),
        h('div', { className: 'rb-row' },
          h('span', { className: 'rb-grow' }),
          h('button', {
            type: 'button', className: 'rb-btn', disabled: locked || feedback.trim() === '', onClick: send,
          }, busy === 'feedback' ? t('review.feedbackSending') : t('review.feedbackSend'))))
    }

    /** Merge for a done task whose branch never reached the base branch. */
    function MergeBox({ task, project, integrating, disabled, onMerge, qa, t }) {
      const [confirming, setConfirming] = useState(false)
      const [busy, setBusy] = useState(false)
      const locked = disabled === true || busy || (integrating !== null && integrating !== undefined)
      const merge = () => {
        setConfirming(false)
        setBusy(true)
        Promise.resolve(onMerge(task.id, { confirmation: confirming.task.integrationToken })).catch(() => {}).finally(() => setBusy(false))
      }
      return h('div', { className: 'rb-merge' },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-caption' }, t('integrate.mergeHint', { base: String(project?.baseBranch ?? 'main') })),
          h('span', { className: 'rb-grow' }),
          confirming ? null : h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => setConfirming({ task, project }) }, t('integrate.merge'))),
        confirming ? h(IntegrationConfirmation, { ...confirming, mode: 'merge', busy: locked, qa, t, onConfirm: merge, onCancel: () => setConfirming(false) }) : null)
    }

    /** Bounds for a rendered agent tree (a damaged payload must not hang the card). */
    const AGENT_MAX_DEPTH = 32
    const AGENT_MAX_ROWS = 200

    /**
     * The agent rows of a task's `activity` tree, depth first, each with its
     * depth. A node without a session id is dropped with its subtree.
     * @returns {{ node: object, depth: number }[]}
     */
    function agentRowsOf(activity) {
      const rows = []
      const visit = (node, depth) => {
        if (rows.length >= AGENT_MAX_ROWS || depth > AGENT_MAX_DEPTH) return
        if (node === null || typeof node !== 'object' || typeof node.sessionId !== 'string' || node.sessionId === '') return
        rows.push({ node, depth })
        if (Array.isArray(node.children)) for (const child of node.children) visit(child, depth + 1)
      }
      visit(activity, 0)
      return rows
    }

    /** "provider/model (effort)", or what of it is known. */
    function agentModelText(node) {
      const str = (value) => (typeof value === 'string' && value !== '' ? value : null)
      const model = str(node.model)
      if (model === null) return null
      const provider = str(node.provider)
      const effort = str(node.effort)
      return `${provider === null ? '' : `${provider}/`}${model}${effort === null ? '' : ` (${effort})`}`
    }

    /** One agent: state dot, name (opens its session), model, preset, state. */
    function AgentRow({ node, depth, handlers, t }) {
      const state = node.state === 'working' ? 'working' : 'idle'
      const name = typeof node.name === 'string' && node.name !== '' ? node.name : shortSession(node.sessionId)
      const model = agentModelText(node)
      const preset = typeof node.preset === 'string' && node.preset !== '' ? node.preset : null
      const canOpen = typeof handlers?.openSession === 'function'
      const open = () => {
        void Promise.resolve(handlers.openSession(node.sessionId)).then((result) => {
          if (result !== undefined && result !== null && result.ok !== true) handlers.onFailure?.(result)
        })
      }
      return h('li', {
        className: 'rb-agent', 'data-session': node.sessionId, 'data-depth': depth, 'data-state': state,
        style: { paddingLeft: `${depth * 14}px` },
      },
      depth > 0 ? h('span', { className: 'rb-caption', 'aria-hidden': 'true' }, '└') : null,
      h('span', { className: `rb-dot rb-agent-${state}`, 'aria-hidden': 'true' }),
      canOpen
        ? h('button', { type: 'button', className: 'rb-btn rb-btn-link rb-agent-name', title: t('activity.open', { name }), onClick: open }, name)
        : h('span', { className: 'rb-agent-name', title: node.sessionId }, name),
      node.delegated === false
        ? h('span', { className: 'rb-caption rb-agent-adhoc', title: t('activity.adHocHint') }, t('activity.adHoc'))
        : null,
      model === null ? null : h('span', { className: 'rb-mono rb-caption rb-agent-model', title: model }, model),
      preset === null ? null : h('span', { className: 'rb-caption' }, t('activity.preset', { preset })),
      h('span', { className: 'rb-grow' }),
      h('span', { className: `rb-agent-state rb-agent-${state}` }, t(`activity.${state}`)))
    }

    /** The live tree of agents working on a claimed task. */
    function AgentTree({ activity, handlers, t }) {
      const rows = agentRowsOf(activity)
      if (rows.length === 0) return null
      return h('div', { className: 'rb-agents' },
        h('h4', { className: 'rb-section-title' }, t('activity.title')),
        h('ul', { className: 'rb-agent-list', 'aria-label': t('activity.title') }, rows.map(({ node, depth }) => h(AgentRow, {
          key: `${node.sessionId}-${depth}`, node, depth, handlers, t,
        }))))
    }

    /** One task: ID, title, badge, claim facts, dependencies, text, timeline. */
    function TaskCard({ task, milestoneId, index, now, disabled, handlers, t, expanded, qa }) {
      const taskQa = qa ?? handlers?.qaReports
      // The Kanban drawer opens a card with its description and timeline shown.
      const [showDescription, setShowDescription] = useState(expanded === true)
      const [showTimeline, setShowTimeline] = useState(expanded === true)
      const description = plainText(task.description)
      const depends = (Array.isArray(task.depends) ? task.depends : []).filter(id => typeof id === 'string')
      const claimant = typeof task.claim?.sessionId === 'string' && task.claim.sessionId !== '' ? task.claim.sessionId : null
      const timeline = timelineOfTask(task)
      const updated = updatedAtOf(task)
      const worktree = typeof task.claim?.worktree === 'string' && task.claim.worktree !== '' ? task.claim.worktree : null
      const branch = typeof task.claim?.branch === 'string' && task.claim.branch !== ''
        ? task.claim.branch
        : (typeof task.target?.branch === 'string' && task.target.branch !== '' ? task.target.branch : null)
      const doneWhen = typeof task.doneWhen === 'string' && task.doneWhen.trim() !== '' ? plainText(task.doneWhen) : null
      const title = String(task.title ?? '')
      const canOpen = typeof handlers?.openSession === 'function' && claimant !== null
      const children = []

      children.push(h('div', { key: 'head', className: 'rb-task-head' },
        h('div', { className: 'rb-grow' },
          h('div', { className: 'rb-row rb-wrap' },
            h('span', { className: 'rb-mono rb-caption' }, String(task.id)),
            h('span', { className: 'rb-task-title' }, title),
            h('span', { className: 'rb-grow' }),
            h(StatusBadge, { status: task.status, t })),
          h('div', { className: 'rb-task-meta' },
            branch === null
              ? h('span', { className: 'rb-caption' }, t('task.noBranch'))
              : h('span', { className: 'rb-mono', title: t('task.branch', { branch }) }, `⎇ ${branch}`),
            worktree === null ? null : h('span', {
              className: 'rb-mono rb-caption', title: t('task.worktree', { path: worktree }),
            }, worktree.split('/').filter(Boolean).slice(-2).join('/')),
            (handlers?.forge?.syncMode !== 'origin' ? null : (() => {
              const row = forgeRowFor(handlers.forge, 'task', task.id)
              return row === null ? null : h(ChangeRequestLink, { row, sessionId: claimant, openPanel: handlers.openChangeRequestPanel, compact: expanded !== true, t })
            })()),
            claimant === null ? null : (canOpen
              ? h('button', {
                  type: 'button', className: 'rb-btn rb-btn-link rb-mono',
                  title: t('task.claimantOpen', { id: claimant }),
                  onClick: () => {
                    // Closed (deleted, or another device's session): say so inline.
                    void Promise.resolve(handlers.openSession(claimant)).then((result) => {
                      if (result !== undefined && result !== null && result.ok !== true) handlers.onFailure?.(result)
                    })
                  },
                }, shortSession(claimant))
              : h('span', { className: 'rb-mono', title: claimant }, shortSession(claimant))),
            h('span', { className: 'rb-caption' }, t('task.updated', { time: relativeTime(updated, now, t) })))),
        h(TaskActions, { task, disabled, run: handlers?.run, t })))

      // Start / Claim here: only for a todo task with no claim and every dependency done.
      const claimable = task.status === 'todo' && (task.claim === null || task.claim === undefined)
        && depends.every(id => index instanceof Map && index.get(id)?.status === 'done')
      if (claimable && typeof handlers?.start === 'function') {
        const ownTaskId = typeof handlers.ownTaskId === 'string' ? handlers.ownTaskId : null
        children.push(h('div', { key: 'start', className: 'rb-row rb-start' },
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', disabled: disabled === true, title: t('task.startHint'),
            onClick: () => handlers.start(task.id, 'new'),
          }, handlers.startingId === task.id ? t('task.starting') : t('task.start')),
          typeof handlers.claimHere !== 'function' ? null : h('button', {
            type: 'button', className: 'rb-btn rb-btn-link',
            disabled: disabled === true || ownTaskId !== null,
            title: ownTaskId !== null ? t('task.claimHereHasClaim', { id: ownTaskId }) : t('task.claimHereHint'),
            onClick: () => handlers.claimHere(task.id),
          }, t('task.claimHere'))))
      }

      if (task.activity !== null && typeof task.activity === 'object') {
        children.push(h(AgentTree, { key: 'agents', activity: task.activity, handlers, t }))
      }

      if (depends.length > 0) {
        children.push(h('div', { key: 'depends', className: 'rb-row rb-wrap', style: { marginTop: '4px' } },
          h('span', { className: 'rb-caption' }, `${t('task.depends')}:`),
          depends.map((id) => {
            const target = index instanceof Map ? index.get(id) : undefined
            const done = target?.status === 'done'
            return h('span', {
              key: `dep-${id}`,
              className: `rb-chip${done ? ' rb-chip-done' : ''}`,
              title: typeof target?.title === 'string' && target.title !== '' ? `${id}: ${target.title}` : id,
              'data-done': done ? 'true' : 'false',
            }, done ? '✓' : '○', id)
          })))
      }

      if (description !== '') {
        children.push(h('div', { key: 'description', className: 'rb-desc' },
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': showDescription,
            onClick: () => setShowDescription(value => !value),
          }, showDescription ? t('task.descriptionHide') : t('task.descriptionShow')),
          showDescription ? h('pre', { className: 'rb-pre', style: { color: 'inherit' } }, description) : null))
      }

      if (doneWhen !== null) {
        // Multi-line criteria (continuation lines) stack one line per criterion; one line stays inline.
        const lines = doneWhen.split('\n').filter(line => line.trim() !== '')
        children.push(h('div', { key: 'done-when', className: `rb-task-meta${lines.length > 1 ? ' rb-criteria' : ''}` },
          h('span', { className: 'rb-caption' }, `${t('task.doneWhen')}:`),
          lines.length > 1
            ? h('div', { className: 'rb-criteria-lines' }, lines.map((line, position) => h('span', {
                key: `criterion-${position}`, className: 'rb-criteria-line',
              }, line)))
            : h('span', { className: 'rb-criteria-line' }, lines[0] ?? '')))
      }

      // Post-acceptance feedback starts from an accepted task, prefilled with it.
      if (task.status === 'done' && typeof handlers?.openFeedback === 'function' && typeof milestoneId === 'string') {
        children.push(h('div', { key: 'give-feedback', className: 'rb-row', style: { marginTop: '4px' } },
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-link', title: t('feedback.giveHint'),
            onClick: () => handlers.openFeedback(milestoneId, task.id),
          }, t('feedback.give'))))
      }

      const status = h(IntegrationStatus, { key: 'integration', task, integrating: handlers?.integrating ?? null, t })
      children.push(status)

      if (task.status === 'done' && task.mergeable === true && typeof handlers?.merge === 'function') {
        children.push(h(MergeBox, { key: 'merge', task, project: handlers.project, integrating: handlers.integrating ?? null, disabled, onMerge: handlers.merge, qa: taskQa, t }))
      }

      children.push(h('div', { key: 'timeline', style: { marginTop: '4px' } },
        h('button', {
          type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': showTimeline,
          onClick: () => setShowTimeline(value => !value),
        }, showTimeline
          ? t('task.timelineHide', { count: timeline.length })
          : t('task.timelineShow', { count: timeline.length })),
        showTimeline
          ? (timeline.length === 0
              ? h('p', { className: 'rb-notice', style: { marginTop: '6px' } }, t('timeline.empty'))
              : h('ul', { className: 'rb-timeline' }, timeline.map(event => h(TimelineRow, {
                  key: `evt-${event.seq}`, event, t,
                }))))
          : null))

      children.push(...qaCardChildren({ ...handlers, qaReports: taskQa }, task, t)) // M5.1: client/650-qa-reports.js

      if (task.status === 'review') {
        children.push(h(ReviewBox, {
          key: 'review', task, disabled, t, project: handlers.project, integrating: handlers.integrating, qa: taskQa,
          onApprove: handlers.approve, forge: handlers.forge, onForgeOpen: handlers.openChangeRequest,
          onForgeMerge: handlers.mergeChangeRequest, onForgeRetry: handlers.retryChangeRequest, onOpenPanel: handlers.openChangeRequestPanel,
          onFeedback: (id, text) => handlers.feedback(id, text),
        }))
      }

      return h('article', {
        className: `rb-task${task.status === 'review' ? ' rb-task-review' : ''}`,
        'aria-label': `${task.id}: ${title}`,
      }, children)
    }

    /** ROADMAP.md validation errors (code, message, line). */
    function ErrorsBlock({ errors, t }) {
      const list = Array.isArray(errors) ? errors : []
      if (list.length === 0) return null
      return h('div', { className: 'rb-errors', role: 'alert' },
        h('h3', { className: 'rb-section-title', style: { color: 'inherit' } }, t('errors.title')),
        h('ul', { className: 'rb-error-list' }, list.map((error, position) => h('li', { key: `${error?.code ?? 'error'}-${position}-${error?.line ?? ''}` },
          h('span', { className: 'rb-error-code rb-mono' }, String(error?.code ?? '')),
          error?.line === undefined || error?.line === null
            ? null
            : h('span', { className: 'rb-caption rb-mono' }, ` · ${t('errors.line', { line: error.line })}`),
          h('span', null, ` — ${String(error?.message ?? '')}`)))))
    }

    function AttentionContent({ index, t, onChat, inTask = false }) {
      const blockers = [...index.values()].filter(task => task.status === 'blocked' && !task.removed)
      if (blockers.length === 0) return null
      const taskLabel = (id) => {
        const title = index.get(id)?.title
        return title ? t('attention.task', { id, title }) : id
      }
      return h('section', { className: 'rb-card rb-attention', 'aria-label': t('attention.title') },
        h('h3', { className: 'rb-section-title' }, t('attention.title')),
        blockers.map(task => h('article', { key: task.id, className: 'rb-attention-item' },
          h('h4', { className: 'rb-section-title' }, `${t('attention.blocker')} · ${taskLabel(task.id)}`),
          // Inside the task drawer the user is already in the task, so the no-chat note says only that.
          inputBadge({ task, onChat, t, noChatKey: inTask ? 'input.noChatHere' : 'input.noChat' }),
          h('p', { className: 'rb-attention-text' }, task.blockerReason || t('attention.noReason')))))
    }
