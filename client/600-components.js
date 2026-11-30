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

    /** in_progress / review / blocked counts next to a milestone bar. */
    function Counts({ tasks, t }) {
      const counts = statusCounts(tasks)
      return h('span', { className: 'rb-counts' }, ['in_progress', 'review', 'blocked'].map(status => h('span', {
        key: status, className: `rb-count rb-st-${status}`, title: t(`status.${status}`),
      },
      h('span', { className: 'rb-dot', 'aria-hidden': 'true' }),
      h('span', { 'aria-label': t(`status.${status}`) }, String(counts[status])))))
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

    function SettingsForm({ view, busy, onClose, onSave, onError, t }) {
      const [baseBranch, setBaseBranch] = useState(() => String(view?.project?.baseBranch ?? ''))
      const [roadmapPath, setRoadmapPath] = useState(() => String(view?.project?.roadmapPath ?? ''))
      const [verifyCommand, setVerifyCommand] = useState(() => String(view?.project?.verifyCommand ?? ''))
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
        onSave(patch).then(onClose, onError)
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
          h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: busy === true }, t('header.settingsSave')))))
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

    /** Release / Reopen for one task, shown only where SPEC §5 allows it. */
    function TaskActions({ task, disabled, run, t }) {
      const [open, setOpen] = useState(false)
      const kinds = actionsAllowed(task.status)
      if (kinds.length === 0 || typeof run !== 'function') return null
      const label = t('task.actions', { id: task.id })
      return h('div', { className: 'rb-actions' },
        h('button', {
          type: 'button', className: 'rb-btn rb-btn-icon', 'aria-haspopup': 'menu', 'aria-expanded': open,
          'aria-label': label, title: label, disabled: disabled === true,
          onClick: () => setOpen(value => !value),
        }, '⋯'),
        open === true ? h('div', { className: 'rb-menu', role: 'menu', 'aria-label': label }, kinds.map(kind => h('button', {
          key: kind, type: 'button', role: 'menuitem', disabled: disabled === true,
          className: `rb-menu-item${kind === 'release' ? ' rb-menu-item-danger' : ''}`,
          onClick: () => {
            setOpen(false)
            run(kind, task.id)
          },
        }, t(`task.${kind}`)))) : null)
    }

    /** What Approve or Merge will do; confirming is the human's consent to the deletions (spec §1). */
    function IntegrationConfirmation({ task, project, mode, busy, t, onConfirm, onCancel }) {
      const branch = String(task.target?.branch ?? '')
      const worktree = typeof task.target?.worktree === 'string' && task.target.worktree !== '' ? task.target.worktree : null
      const command = typeof project?.verifyCommand === 'string' ? project.verifyCommand : ''
      const base = String(project?.baseBranch ?? 'main')
      return h('div', { className: 'rb-card rb-integrate-confirm', role: 'group', 'aria-label': t(mode === 'approve' ? 'integrate.confirmTitle' : 'integrate.mergeTitle') },
        h('h4', { className: 'rb-section-title' }, t(mode === 'approve' ? 'integrate.confirmTitle' : 'integrate.mergeTitle')),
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
    function ReviewBox({ task, disabled, onApprove, onFeedback, t, project, integrating }) {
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
        h('div', { className: 'rb-row' },
          confirming ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: locked, onClick: ownBranch ? () => setConfirming({ task, project }) : () => approve() },
            busy === 'approve' ? t('review.approving') : t('review.approve')),
          !confirming && ownBranch && FALLBACK_OUTCOMES.includes(task.integration?.outcome)
            ? h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => approve({ merge: false }) }, t('integrate.approveWithoutMerge')) : null,
          notice === null || (notice === t('integrate.started') && integrating?.taskId !== task.id)
            ? null : h('span', { className: 'rb-muted', role: 'status' }, notice)),
        confirming ? h(IntegrationConfirmation, { ...confirming, mode: 'approve', busy: locked, t, onConfirm: () => approve({ confirmation: confirming.task.integrationToken }), onCancel: () => setConfirming(false) }) : null,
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
    function MergeBox({ task, project, integrating, disabled, onMerge, t }) {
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
        confirming ? h(IntegrationConfirmation, { ...confirming, mode: 'merge', busy: locked, t, onConfirm: merge, onCancel: () => setConfirming(false) }) : null)
    }

    /** Undecided / Approved / Changes requested, as a badge. */
    function DecisionBadge({ row, t }) {
      const known = decisionState(row)
      const tone = known === 'approve' ? 'done' : known === 'request-changes' ? 'review' : 'todo'
      return h('span', { className: `rb-badge rb-st-${tone}` }, h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), t(`revision.status.${known}`))
    }

    /** The type label and version, e.g. `Spec v1`. */
    const revisionLabel = (row, t) => t('revision.label', { type: t(`revision.type.${row.type}`), version: row.version })

    /** A loaded revision body, its loading state, or its load error. */
    function RevisionBody({ entry, t }) {
      if (entry === undefined || entry.loading === true) return h('p', { className: 'rb-caption', role: 'status' }, t('revision.loading'))
      if (entry.error !== undefined) return h(ErrorLine, { error: entry.error, t })
      return h('pre', { className: 'rb-pre rb-revision-body' }, entry.content)
    }

    /** `HTML mockup` / `Mermaid diagram`; an unknown kind shows as stored. */
    const artifactKind = (kind, t) => (kind === 'html' || kind === 'mermaid' ? t(`artifact.kind.${kind}`) : String(kind ?? ''))

    /** M4.1: the artifacts and feedback a summary row lists (never another revision's). */
    const artifactsOf = row => (Array.isArray(row?.artifacts) ? row.artifacts.filter(item => typeof item?.id === 'string') : [])
    const feedbackOf = row => (Array.isArray(row?.feedback) ? row.feedback.filter(item => typeof item?.id === 'string') : [])

    /** One artifact of a revision: kind, title, full ID, author and time; opened, its source as plain text. */
    function ArtifactItemView({ artifact, open, onToggle, state, t }) {
      const title = typeof artifact.title === 'string' ? artifact.title : ''
      const author = typeof artifact.author === 'string' ? artifact.author : ''
      const at = Number.isFinite(artifact.at) ? artifact.at : null
      const entry = state.artifacts?.get(artifact.id)
      return h('li', { className: 'rb-revision rb-artifact', 'data-artifact-id': artifact.id },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-chip' }, artifactKind(artifact.kind, t)),
          h('span', { className: 'rb-task-title' }, title),
          h('span', { className: 'rb-grow' }),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': open,
            'aria-label': open ? t('artifact.hideSource', { title }) : t('artifact.showSource', { title }),
            onClick: onToggle,
          }, open ? t('artifact.hideShort') : t('artifact.showShort'))),
        h('div', { className: 'rb-task-meta' },
          h('span', { className: 'rb-mono', title: t('artifact.id') }, artifact.id),
          author === '' ? null : h('span', { className: 'rb-mono rb-caption', title: author }, t('revision.author', { author: shortSession(author) })),
          at === null ? null : h('span', { className: 'rb-caption', title: new Date(at).toISOString?.() ?? '' }, clockTime(at))),
        open ? h(RevisionBody, { entry, t }) : null)
    }

    function ArtifactItem({ artifact, state, controls, t }) {
      const [open, setOpen] = useState(false)
      return h(ArtifactItemView, {
        artifact, open, state, t,
        onToggle: () => {
          if (!open) void controls?.loadArtifact?.(artifact.id)
          setOpen(value => !value)
        },
      })
    }

    /**
     * M4.1: a revision's artifacts and its feedback (newest first), with the
     * feedback form. Everything here belongs to this revision only.
     */
    function RevisionAttachments({ row, label, state, controls, t }) {
      const artifacts = artifactsOf(row)
      const feedback = [...feedbackOf(row)].reverse()
      const titleOf = id => {
        const artifact = artifacts.find(item => item.id === id)
        return artifact === undefined ? String(id).slice(0, 8) : artifact.title
      }
      const pending = state.pendingFeedback === row.id
      const locked = state.pendingFeedback !== null
      const draft = state.feedbackDrafts?.get(row.id) ?? ''
      const target = state.feedbackTargets?.get(row.id) ?? ''
      return h('div', { className: 'rb-revision-open' },
        h('h5', { className: 'rb-section-title' }, t('artifact.section')),
        artifacts.length === 0
          ? h('p', { className: 'rb-caption' }, t('artifact.none'))
          : h('ul', { className: 'rb-revision-list', 'aria-label': t('artifact.listLabel', { label }) },
              artifacts.map(artifact => h(ArtifactItem, { key: artifact.id, artifact, state, controls, t }))),
        h('h5', { className: 'rb-section-title' }, t('revisionFeedback.section')),
        feedback.length === 0
          ? h('p', { className: 'rb-caption' }, t('revisionFeedback.none'))
          : h('ul', { className: 'rb-timeline', 'aria-label': t('revisionFeedback.listLabel', { label }) }, feedback.map(entry => h('li', {
              key: entry.id, className: 'rb-timeline-row', 'data-feedback-id': entry.id,
            },
              h('span', { className: 'rb-mono rb-caption', title: Number.isFinite(entry.at) ? new Date(entry.at).toISOString() : '' }, clockTime(entry.at)),
              h('span', null, entry.actor === 'human' ? t('actor.human') : String(entry.actor ?? '')),
              h('span', { className: 'rb-caption' }, typeof entry.artifactId === 'string' ? t('revisionFeedback.about', { title: titleOf(entry.artifactId) }) : ''),
              h('span', { className: 'rb-timeline-text' }, String(entry.text ?? ''))))),
        h('form', { className: 'rb-attention-form', onSubmit: (event) => {
          event?.preventDefault?.()
          void controls?.sendFeedback?.(row.id)
        } },
          artifacts.length === 0 ? null : h('label', { className: 'rb-label' }, t('revisionFeedback.target'),
            h('select', {
              className: 'rb-select', value: target, disabled: pending,
              onChange: (event) => controls?.targetFeedback?.(row.id, String(event.target.value ?? '')),
            },
              h('option', { value: '' }, t('revisionFeedback.targetRevision', { label })),
              artifacts.map(artifact => h('option', { key: artifact.id, value: artifact.id }, `${artifactKind(artifact.kind, t)} · ${artifact.title}`)))),
          h('textarea', {
            className: 'rb-input', rows: 2, value: draft, disabled: pending, placeholder: t('revisionFeedback.placeholder'),
            'aria-label': t('revisionFeedback.label', { label }),
            onChange: (event) => controls?.draftFeedback?.(row.id, String(event.target.value ?? '')),
          }),
          h('div', { className: 'rb-row rb-wrap' },
            h('button', { type: 'submit', className: 'rb-btn', disabled: locked || draft.trim() === '' },
              pending ? t('revisionFeedback.sending') : t('revisionFeedback.send', { label })))),
        h('p', { className: 'rb-caption', role: 'status' }, state.feedbackSent?.get(row.id) === true ? t('revisionFeedback.sent', { label }) : ''),
        h(ErrorLine, { error: state.feedbackErrors?.get(row.id) ?? null, t }))
    }

    /**
     * One revision: label, decision, full ID, author and time; opened, its
     * content, artifacts and feedback (M4.1), decision history (newest first)
     * and the decision form.
     */
    function RevisionRowView({ row, expanded, onToggle, state, controls, t }) {
      const pending = state.pending === row.id
      // Without decision storage there is no version to decide against.
      const decidable = Number.isSafeInteger(row.decision?.version)
      const locked = state.pending !== null || !decidable
      const draft = state.drafts.get(row.id) ?? ''
      const label = revisionLabel(row, t)
      const history = Array.isArray(row.decision?.history) ? [...row.decision.history].reverse() : []
      const decided = state.decided.get(row.id)
      const author = typeof row.author === 'string' ? row.author : ''
      const at = Number.isFinite(row.at) ? row.at : null
      const artifactCount = artifactsOf(row).length
      const feedbackCount = feedbackOf(row).length
      return h('li', { className: 'rb-revision', 'data-revision-id': row.id },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-task-title' }, label),
          h(DecisionBadge, { row, t }),
          h('span', { className: 'rb-grow' }),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': expanded,
            'aria-label': expanded ? t('revision.hide', { label }) : t('revision.show', { label }),
            onClick: onToggle,
          }, expanded ? t('revision.hideShort') : t('revision.showShort'))),
        h('div', { className: 'rb-task-meta' },
          h('span', { className: 'rb-mono', title: t('revision.id') }, row.id),
          author === '' ? null : h('span', { className: 'rb-mono rb-caption', title: author }, t('revision.author', { author: shortSession(author) })),
          at === null ? null : h('span', { className: 'rb-caption', title: new Date(at).toISOString?.() ?? '' }, clockTime(at)),
          artifactCount === 0 ? null : h('span', { className: 'rb-chip' }, t('artifact.count', { count: artifactCount })),
          feedbackCount === 0 ? null : h('span', { className: 'rb-chip' }, t('revisionFeedback.count', { count: feedbackCount }))),
        expanded ? h('div', { className: 'rb-revision-open' },
          h(RevisionBody, { entry: state.contents.get(row.id), t }),
          h(RevisionAttachments, { row, label, state, controls, t }),
          h('h5', { className: 'rb-section-title' }, t('revision.history')),
          history.length === 0
            ? h('p', { className: 'rb-caption' }, t('revision.noDecision'))
            : h('ul', { className: 'rb-timeline' }, history.map(entry => h('li', { key: `d-${entry.version}`, className: 'rb-timeline-row' },
                h('span', { className: 'rb-mono rb-caption', title: Number.isFinite(entry.at) ? new Date(entry.at).toISOString() : '' }, clockTime(entry.at)),
                h('span', null, `${t('actor.human')} · ${t(`revision.status.${entry.decision === 'approve' ? 'approve' : 'request-changes'}`)}`),
                h('span'),
                h('span', { className: 'rb-timeline-text' }, typeof entry.reason === 'string' && entry.reason !== '' ? entry.reason : t('revision.noReason'))))),
          h('form', { className: 'rb-attention-form', onSubmit: (event) => {
            event?.preventDefault?.()
            void controls?.decide(row.id, 'request-changes')
          } },
            h('textarea', {
              className: 'rb-input', rows: 2, value: draft, disabled: pending, placeholder: t('revision.reasonHint'),
              'aria-label': t('revision.reasonLabel', { label }),
              onChange: (event) => controls?.draft(row.id, String(event.target.value ?? '')),
            }),
            h('div', { className: 'rb-row rb-wrap' },
              h('button', {
                type: 'button', className: 'rb-btn rb-btn-primary', disabled: locked,
                onClick: () => { void controls?.decide(row.id, 'approve') },
              }, pending && state.pendingDecision === 'approve' ? t('revision.deciding') : t('revision.approve', { label })),
              h('button', { type: 'submit', className: 'rb-btn', disabled: locked || draft.trim() === '' },
                pending && state.pendingDecision === 'request-changes' ? t('revision.deciding') : t('revision.requestChanges', { label })))),
          h('p', { className: 'rb-caption', role: 'status' }, decided === undefined ? '' : t(`revision.decided.${decided}`, { label })),
          h(ErrorLine, { error: state.errors.get(row.id) ?? null, t })) : null)
    }

    function RevisionRow({ row, state, controls, t }) {
      const [expanded, setExpanded] = useState(false)
      return h(RevisionRowView, {
        row, expanded, state, controls, t,
        onToggle: () => {
          if (!expanded) void controls?.load(row.id)
          setExpanded(value => !value)
        },
      })
    }

    /** Revisions never change, so a diff is cached by its two IDs (a few recent pairs). */
    const DIFF_CACHE = new Map()
    function cachedDiff(from, to, before, after) {
      const key = `${from.id}>${to.id}`
      const hit = DIFF_CACHE.get(key)
      if (hit !== undefined && hit.before === before && hit.after === after) return hit.ops
      const ops = lineDiff(before, after)
      DIFF_CACHE.set(key, { before, after, ops })
      if (DIFF_CACHE.size > 8) DIFF_CACHE.delete(DIFF_CACHE.keys().next().value)
      return ops
    }

    /** The changes from one revision to another of the same type. */
    function DiffView({ from, to, state, t }) {
      const before = state.contents.get(from.id)
      const after = state.contents.get(to.id)
      if (typeof before?.content !== 'string' || typeof after?.content !== 'string') {
        const failed = before?.error ?? after?.error
        return failed === undefined ? h('p', { className: 'rb-caption', role: 'status' }, t('revision.loading')) : h(ErrorLine, { error: failed, t })
      }
      const ops = cachedDiff(from, to, before.content, after.content)
      if (ops === null) return h('p', { className: 'rb-notice' }, t('revision.diffTooLarge'))
      const added = ops.filter(op => op.kind === 'add').length
      const removed = ops.filter(op => op.kind === 'del').length
      const mark = { add: '+', del: '−', same: ' ' }
      return h('div', { className: 'rb-diff-wrap' },
        h('p', { className: 'rb-caption', role: 'status' }, added === 0 && removed === 0
          ? t('revision.diffSame') : t('revision.diffSummary', { added, removed })),
        h('ol', { className: 'rb-diff', 'aria-label': t('revision.diffLabel', { from: revisionLabel(from, t), to: revisionLabel(to, t) }) },
          ops.map((op, position) => h('li', { key: `l-${position}`, className: `rb-diff-line rb-diff-${op.kind}` },
            h('span', { className: 'rb-diff-mark', 'aria-label': t(`revision.diff.${op.kind}`) }, mark[op.kind]),
            h('span', null, op.text === '' ? ' ' : op.text)))))
    }

    /** Pick two revisions of one type and show what changed. */
    function CompareView({ rows, fromId, toId, open, onPick, onToggle, state, t }) {
      const from = rows.find(row => row.id === fromId) ?? rows.at(-2)
      const to = rows.find(row => row.id === toId) ?? rows.at(-1)
      const select = (which, value) => h('label', { className: 'rb-label' }, t(`revision.compare.${which}`),
        h('select', {
          className: 'rb-select', value: value.id,
          onChange: (event) => onPick(which, String(event.target.value ?? '')),
        }, rows.map(row => h('option', { key: row.id, value: row.id }, `${revisionLabel(row, t)} · ${row.id.slice(0, 8)}`))))
      return h('div', { className: 'rb-compare' },
        h('div', { className: 'rb-row rb-wrap', style: { alignItems: 'flex-end' } },
          select('from', from),
          select('to', to),
          h('button', { type: 'button', className: 'rb-btn', 'aria-expanded': open, onClick: () => onToggle(from, to) },
            open ? t('revision.compare.hide') : t('revision.compare.show'))),
        open ? (from.id === to.id
          ? h('p', { className: 'rb-caption' }, t('revision.compare.same'))
          : h(DiffView, { from, to, state, t })) : null)
    }

    function CompareBox({ rows, state, controls, t }) {
      const [pick, setPick] = useState({ from: null, to: null, open: false })
      return h(CompareView, {
        rows, state, t, fromId: pick.from, toId: pick.to, open: pick.open,
        onPick: (which, id) => {
          void controls?.load(id)
          setPick(current => ({ ...current, [which]: id }))
        },
        onToggle: (from, to) => {
          if (!pick.open) {
            void controls?.load(from.id)
            void controls?.load(to.id)
          }
          setPick(current => ({ ...current, from: from.id, to: to.id, open: !current.open }))
        },
      })
    }

    /** A task's revisions of every type: collapsed to a count until opened. */
    function RevisionSectionView({ groups, open, onToggle, state, controls, t }) {
      const count = groups.reduce((sum, group) => sum + group.rows.length, 0)
      const waiting = groups.reduce((sum, group) => sum + group.rows.filter(row => decisionState(row) === 'undecided').length, 0)
      return h('div', { className: 'rb-revisions' },
        h('button', { type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': open, onClick: onToggle },
          open ? t('revision.sectionHide', { count, waiting }) : t('revision.sectionShow', { count, waiting })),
        open ? groups.map(group => h('section', { key: group.type, className: 'rb-revision-group', 'aria-label': t(`revision.type.${group.type}`) },
          h('h4', { className: 'rb-section-title' }, t(`revision.type.${group.type}`)),
          h('ul', { className: 'rb-revision-list' }, group.rows.map(row => h(RevisionRow, { key: row.id, row, state, controls, t }))),
          group.rows.length >= 2 ? h(CompareBox, { rows: group.rows, state, controls, t }) : null)) : null,
        open ? h(ErrorLine, { error: state.loadError, t }) : null)
    }

    function RevisionSection({ groups, state, controls, t }) {
      const [open, setOpen] = useState(false)
      return h(RevisionSectionView, { groups, open, state, controls, t, onToggle: () => setOpen(value => !value) })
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
    function TaskCard({ task, milestoneId, index, now, disabled, handlers, t, expanded }) {
      // The Kanban drawer opens a card with its description and timeline shown.
      const [showDescription, setShowDescription] = useState(expanded === true)
      const [showTimeline, setShowTimeline] = useState(expanded === true)
      const description = plainText(task.description)
      const depends = (Array.isArray(task.depends) ? task.depends : []).filter(id => typeof id === 'string')
      const claimant = typeof task.claim?.sessionId === 'string' && task.claim.sessionId !== '' ? task.claim.sessionId : null
      const timeline = timelineOfTask(task)
      const updated = updatedAtOf(task)
      const worktree = typeof task.claim?.worktree === 'string' && task.claim.worktree !== '' ? task.claim.worktree : null
      const branch = typeof task.claim?.branch === 'string' && task.claim.branch !== '' ? task.claim.branch : null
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
        children.push(h(MergeBox, { key: 'merge', task, project: handlers.project, integrating: handlers.integrating ?? null, disabled, onMerge: handlers.merge, t }))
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

      const revisions = handlers?.revisions
      const groups = revisions === undefined ? [] : revisionGroups(revisions.state.list, task.id)
      if (groups.length > 0) children.push(h(RevisionSection, { key: 'revisions', groups, state: revisions.state, controls: revisions.controls, t }))
      children.push(...qaCardChildren(handlers, task, t)) // M5.1: client/650-qa-reports.js

      if (task.status === 'review') {
        children.push(h(ReviewBox, {
          key: 'review', task, disabled, t, project: handlers.project, integrating: handlers.integrating,
          onApprove: handlers.approve,
          onFeedback: (id, text) => handlers.feedback(id, text),
        }))
      }

      return h('article', {
        className: `rb-task${task.status === 'review' ? ' rb-task-review' : ''}`,
        'aria-label': `${task.id}: ${title}`,
      }, children)
    }

    /** An expandable milestone row. */
    function MilestoneRow({ milestone, index, now, open, disabled, onToggle, handlers, feedbackCount, inboxOpen, onToggleInbox, inbox, t }) {
      const tasks = Array.isArray(milestone.tasks) ? milestone.tasks : []
      const done = Number(milestone.progress?.done ?? statusCounts(tasks).done)
      const total = Number(milestone.progress?.total ?? tasks.length)
      const label = open ? t('milestones.collapse', { id: milestone.id }) : t('milestones.expand', { id: milestone.id })
      const bodyId = `rb-milestone-${String(milestone.id).replace(/[^\w-]/g, '_')}`
      return h('section', { className: 'rb-milestone' },
        h('button', {
          type: 'button', className: 'rb-milestone-head', 'aria-expanded': open, 'aria-controls': bodyId,
          'aria-label': label, title: label, onClick: () => onToggle(milestone.id),
        },
        h('span', { className: `rb-caret${open ? ' rb-caret-open' : ''}`, 'aria-hidden': 'true' }, '▸'),
        h('span', { className: 'rb-grow' },
          h('span', { className: 'rb-row rb-wrap' },
            h('span', { className: 'rb-mono rb-caption' }, String(milestone.id)),
            h('span', { className: 'rb-task-title' }, String(milestone.title ?? ''))),
          h('span', { className: 'rb-row', style: { marginTop: '4px' } },
            h(ProgressBar, { done, total, small: true, label: t('milestones.progress', { done, total }) }),
            h('span', { className: 'rb-caption' }, t('milestones.progress', { done, total })),
            h(Counts, { tasks, t }))),
        h('span', { className: 'rb-caption' }, t('milestones.tasks', { count: tasks.length }))),
        // Every milestone, 100% ones included, has its inbox entry point and pending count.
        h('div', { className: 'rb-row rb-feedback-entry' },
          h('button', {
            type: 'button', className: 'rb-btn', 'aria-expanded': inboxOpen === true,
            onClick: () => onToggleInbox?.(milestone.id),
          },
          t('feedback.entry'),
          typeof feedbackCount === 'number'
            ? h('span', { className: 'rb-caption' }, t('feedback.pendingCount', { count: feedbackCount }))
            : null)),
        inboxOpen === true && inbox !== null && inbox !== undefined ? h('div', { className: 'rb-milestone-body' }, inbox) : null,
        open
          ? h('div', { className: 'rb-milestone-body', id: bodyId },
              tasks.length === 0
                ? h('p', { className: 'rb-notice' }, t('milestones.noTasks'))
                : tasks.map(task => h(TaskCard, { key: task.id, task, milestoneId: String(milestone.id), index, now, disabled, handlers, t })))
          : null)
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

    /** Ledger state for task IDs ROADMAP.md no longer lists (`orphan-state`). */
    /** BoardView does not change when just a question or acknowledgment is saved. */
    const ATTENTION_REFRESH_MS = 5_000

    /**
     * One project's questions while mounted: polled every
     * {@link ATTENTION_REFRESH_MS} and re-read on every BoardView. No project
     * (null) reads nothing.
     */
    function useAttention(projectId, view) {
      const [state, setState] = useState(emptyAttention)
      const control = useRef(null)
      useEffect(() => {
        if (typeof projectId !== 'string' || projectId === '') return undefined
        const active = createAttention(projectId, setState)
        control.current = active
        const timer = setInterval(active.refresh, ATTENTION_REFRESH_MS)
        return () => {
          clearInterval(timer)
          active.dispose()
          if (control.current === active) control.current = null
        }
      }, [projectId])
      // A new BoardView (including a manual reload or SSE frame) also refreshes attention.
      useEffect(() => {
        void control.current?.refresh()
      }, [projectId, view])
      return { state, controls: control.current }
    }

    function AttentionSection({ projectId, view, index, t }) {
      const { state, controls } = useAttention(projectId, view)
      return h(AttentionContent, { index, t, state, controls })
    }

    function AttentionContent({ index, t, state, controls, onChat, inTask = false }) {
      const blockers = [...index.values()].filter(task => task.status === 'blocked' && !task.removed)
      if (blockers.length === 0 && state.questions.length === 0 && state.loadError === null) return null
      const taskLabel = (id) => {
        const title = index.get(id)?.title
        return title ? t('attention.task', { id, title }) : id
      }
      const paragraph = (text) => h('p', { className: 'rb-attention-text' }, text)
      return h('section', { className: 'rb-card rb-attention', 'aria-label': t('attention.title') },
        h('h3', { className: 'rb-section-title' }, t('attention.title')),
        h(ErrorLine, { error: state.loadError, t }),
        state.questions.map(question => {
          const reply = question.reply
          const pending = state.pending.has(question.id)
          const locked = state.pending.size > 0
          const draft = state.drafts.get(question.id) ?? ''
          const task = taskLabel(question.taskId)
          return h('article', { key: question.id, className: 'rb-attention-item' },
            h('h4', { className: 'rb-section-title' }, `${t('attention.question')} · ${task}`),
            paragraph(question.text),
            reply === null ? h('form', { className: 'rb-attention-form', onSubmit: (event) => {
              event.preventDefault()
              void controls?.submit(question.id, 'reply')
            } },
              h('textarea', { className: 'rb-input', rows: 2, disabled: pending, value: draft,
                'aria-label': t('attention.replyLabel', { task, question: question.text }),
                onChange: (event) => controls?.draft(question.id, event.target.value),
              }),
              h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: locked || draft.trim() === '' }, t('attention.send')))
              : paragraph(`${t('attention.saved')} ${reply.text}`),
            reply !== null && draft !== '' && draft !== reply.text ? h('label', { className: 'rb-attention-form' },
              t('attention.unsent'), h('textarea', { className: 'rb-input', rows: 2, readOnly: true, value: draft })) : null,
            h('p', { className: 'rb-attention-text', role: 'status' }, pending ? t('attention.sending')
              : reply === null ? '' : t(`attention.${reply.status}`)),
            h('p', { className: 'rb-attention-text', 'aria-live': 'polite', 'aria-atomic': true },
              question.acknowledgment ? `${t('attention.acknowledgment')} ${question.acknowledgment.text}` : ''),
            reply?.status === 'failed' ? h('button', { type: 'button', className: 'rb-btn', disabled: locked,
              onClick: () => { void controls?.submit(question.id, 'retry') },
            }, t('attention.retry')) : canCheckDelivery(reply) ? h('button', { type: 'button', className: 'rb-btn', disabled: locked,
               onClick: () => { void controls?.submit(question.id, 'reconcile') },
             }, t('attention.check')) : null,
            h(ErrorLine, { error: state.errors.get(question.id) ?? null, t }))
        }),
        blockers.map(task => {
          return h('article', { key: task.id, className: 'rb-attention-item' },
            h('h4', { className: 'rb-section-title' }, `${t('attention.blocker')} · ${taskLabel(task.id)}`),
            // Inside the task drawer the user is already in the task, so the no-chat note says only that.
            inputBadge({ task, onChat, t, noChatKey: inTask ? 'input.noChatHere' : 'input.noChat' }),
            paragraph(task.blockerReason || t('attention.noReason')))
        }))
    }

