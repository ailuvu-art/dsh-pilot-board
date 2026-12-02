    /* ── milestone pilot (M14.5; docs/features/pilot.md) ──────────────────── */

    /** Which milestone step needs the human, and the card it shows. */
    const PILOT_GATE_STEPS = ['asking', 'awaiting_approval', 'awaiting_review']

    /** `pilot/<milestone-id>-<slug>`, as the Host names the branch (model.mjs). */
    function pilotBranchName(milestoneId, title) {
      const slug = String(title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '')
      return `pilot/${String(milestoneId ?? '').toLowerCase()}-${slug}`
    }

    /** A milestone a pilot could take: not dropped, with work left. */
    function pilotableMilestone(milestone, pilots) {
      if (milestone === null || typeof milestone !== 'object') return false
      if (milestone.dropped !== null && milestone.dropped !== undefined) return false
      if (!Array.isArray(milestone.tasks) || milestone.tasks.length === 0) return false
      if (pilots.some(pilot => pilot.milestoneId === milestone.id && !['done', 'aborted'].includes(pilot.phase))) return false
      return milestone.tasks.some(task => task.status === 'todo')
    }

    /** The HTTP calls of the pilot feature. */
    const pilotRequests = {
      list: projectId => request(`/pilot/projects/${encodeURIComponent(projectId)}`),
      get: (projectId, milestoneId) => request(`/pilot/projects/${encodeURIComponent(projectId)}/milestones/${encodeURIComponent(milestoneId)}`),
      start: (projectId, milestoneId) => request('/pilot/start', { method: 'POST', body: { projectId, milestoneId } }),
      answer: (pilotId, text) => request(`/pilot/runs/${encodeURIComponent(pilotId)}/answer`, { method: 'POST', body: { text } }),
      decide: (pilotId, body) => request(`/pilot/runs/${encodeURIComponent(pilotId)}/decide`, { method: 'POST', body }),
      pause: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/pause`, { method: 'POST' }),
      resume: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/resume`, { method: 'POST' }),
      abort: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/abort`, { method: 'POST' }),
      skills: projectId => request(`/pilot/skills/${encodeURIComponent(projectId)}`),
      installSkills: (projectId, scope, baseConfigVersion) => request('/pilot/skills/install', { method: 'POST', body: { projectId, scope, baseConfigVersion } }),
      setSkills: (projectId, enabled, baseConfigVersion) => request('/pilot/skills/enabled', { method: 'PUT', body: { projectId, enabled, baseConfigVersion } }),
    }

    /**
     * The project's pilots and Superpowers status. Read after every change and
     * whenever the board view moves, so another tab's pilot appears here too.
     */
    function usePilots(projectId, view) {
      const [state, setState] = useState({ pilots: [], skills: null, error: null, loading: true })
      const [attempt, setAttempt] = useState(0)
      const refreshKey = `${projectId ?? ''}:${view?.updatedAt ?? ''}:${view?.project?.configVersion ?? ''}:${attempt}`
      useEffect(() => {
        if (projectId === null || projectId === undefined) return undefined
        let cancelled = false
        Promise.all([
          pilotRequests.list(projectId).catch(error => ({ pilots: [], error })),
          pilotRequests.skills(projectId).catch(error => ({ skills: null, error })),
        ]).then(([listed, skills]) => {
          if (cancelled) return
          setState({
            pilots: Array.isArray(listed?.pilots) ? listed.pilots : [],
            skills: skills?.skills ?? null,
            error: listed?.error ?? skills?.error ?? null,
            loading: false,
          })
        }, (error) => { if (!cancelled) setState(current => ({ ...current, error, loading: false })) })
        return () => { cancelled = true }
      }, [refreshKey])
      const refresh = useCallback(() => setAttempt(value => value + 1), [])
      return { ...state, refresh }
    }

    /** The two decision kinds of a pilot, named without the retired task words. */
    const PILOT_GATE_PLAN = 'plan'
    const PILOT_GATE_REVIEW = 'review'

    /** The label of one pilot step, by copy key (an unknown step shows its id). */
    function pilotStepLabel(step, t) {
      const key = `pilot.phase.${String(step ?? '')}`
      const label = t(key)
      return label === key ? String(step ?? '') : label
    }

    /** One pilot, its step, its progress and the controls a human has. */
    function PilotStrip({ pilot, busy, onAction, t }) {
      const [confirming, setConfirming] = useState(false)
      const total = Array.isArray(pilot.taskIds) ? pilot.taskIds.length : 0
      const done = Object.values(pilot.taskProgress ?? {}).filter(entry => entry?.done === true).length
      const terminal = pilot.phase === 'done' || pilot.phase === 'aborted'
      return h('section', { className: 'rb-card rb-pilot', 'data-pilot': pilot.id, 'aria-label': t('pilot.stripLabel', { id: pilot.milestoneId }) },
        h('div', { className: 'rb-pilot-head' },
          h('span', { className: 'rb-kb-tag' }, pilot.milestoneId),
          h('strong', { className: 'rb-pilot-title' }, String(pilot.milestoneTitle ?? '')),
          h('span', { className: 'rb-chip rb-pilot-step', 'data-pilot-step': pilot.phase }, pilotStepLabel(pilot.phase, t)),
          h('span', { className: 'rb-caption' }, t('pilot.tasks', { done, total }))),
        h('p', { className: 'rb-pilot-branch rb-mono' }, t('pilot.dialog.branch', { branch: pilot.branch })),
        pilot.goalDisarmed === true && !terminal
          ? h('p', { className: 'rb-notice rb-pilot-disarmed', role: 'status' }, t('pilot.disarmed'))
          : null,
        pilot.phase === 'implementing' && pilot.lastMerge !== null && pilot.lastMerge !== undefined && pilot.lastMerge.outcome !== 'merged'
          ? h('p', { className: 'rb-notice rb-notice-error', role: 'alert' }, `${t('pilot.mergeFailed')} (${pilot.lastMerge.outcome})`)
          : null,
        h('div', { className: 'rb-row rb-wrap' },
          typeof pilot.sessionId === 'string' && typeof onAction.openChat === 'function'
            ? h('button', { type: 'button', className: 'rb-btn', onClick: () => onAction.openChat(pilot.sessionId) }, h(Glyph, { name: 'chat', size: 12 }), t('pilot.chat'))
            : null,
          terminal ? null : h('button', {
            type: 'button', className: 'rb-btn', disabled: busy, 'data-pilot-action': 'pause',
            onClick: () => onAction.run('pause', pilot.id),
          }, t('pilot.pause')),
          terminal ? null : h('button', {
            type: 'button', className: 'rb-btn', disabled: busy, 'data-pilot-action': 'resume',
            // A paused pilot resumes its step; a restarted session only re-arms the goal.
            onClick: () => onAction.run('resume', pilot.id),
          }, t('pilot.resume')),
          terminal ? null : (confirming
            ? h('span', { className: 'rb-row' },
                h('span', { className: 'rb-caption' }, t('pilot.abortConfirm')),
                h('button', { type: 'button', className: 'rb-btn rb-btn-danger', disabled: busy, 'data-pilot-action': 'abort', onClick: () => onAction.run('abort', pilot.id) }, t('pilot.abort')),
                h('button', { type: 'button', className: 'rb-btn', onClick: () => setConfirming(false) }, t('pilot.abortCancel')))
            : h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => setConfirming(true) }, t('pilot.abort'))),
          h('span', { className: 'rb-caption' }, t('pilot.rounds', { used: pilot.roundsStarted ?? 0, max: pilot.maxGoalRounds ?? '—' }))))
    }

    /** The question a pilot is waiting on, with a reply box. */
    function PilotQuestionGate({ pilot, busy, onAction, t }) {
      const [text, setText] = useState('')
      const question = pilot.pendingQuestion
      if (question === null || question === undefined) return null
      return h('section', { className: 'rb-card rb-pilot-gate', 'data-pilot-gate': 'question' },
        h('h3', { className: 'rb-section-title' }, t('pilot.gate.question')),
        h('p', { className: 'rb-pilot-question' }, String(question.question ?? '')),
        h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.gate.answerPlaceholder')),
          h('textarea', {
            className: 'rb-pilot-textarea', rows: 3, value: text, 'data-pilot-answer': pilot.id,
            onChange: event => setText(String(event?.target?.value ?? '')),
          })),
        h('button', {
          type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy || text.trim() === '',
          onClick: () => onAction.run('answer', pilot.id, { text: text.trim() }),
        }, t('pilot.gate.send')))
    }

    /** A minimal line diff between the previous revision and this one. */
    function pilotRevisionDiff(previous, current) {
      const before = new Set(String(previous ?? '').split('\n'))
      const after = new Set(String(current ?? '').split('\n'))
      return [
        ...String(previous ?? '').split('\n').filter(line => line.trim() !== '' && !after.has(line)).map(line => `- ${line}`),
        ...String(current ?? '').split('\n').filter(line => line.trim() !== '' && !before.has(line)).map(line => `+ ${line}`),
      ]
    }

    /** The spec-and-plan approval of one pilot. */
    function PilotPlanGate({ pilot, busy, onAction, t }) {
      const [reason, setReason] = useState('')
      const [showDiff, setShowDiff] = useState(false)
      const revisions = Array.isArray(pilot.revisions) ? pilot.revisions : []
      const latest = revisions.at(-1)
      if (latest === undefined) return null
      const previous = revisions.length > 1 ? revisions[revisions.length - 2] : null
      const changes = previous === null ? [] : pilotRevisionDiff(previous.plan, latest.plan)
      const decide = decision => onAction.run('decide', pilot.id, {
        gate: PILOT_GATE_PLAN, revision: latest.number, decision, text: decision === 'changes' ? reason.trim() : null,
      })
      return h('section', { className: 'rb-card rb-pilot-gate', 'data-pilot-gate': 'plan' },
        h('h3', { className: 'rb-section-title' }, t('pilot.gate.plan')),
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-chip' }, t('pilot.gate.revision', { number: latest.number })),
          h('button', { type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': showDiff, onClick: () => setShowDiff(value => !value) },
            showDiff ? t('pilot.gate.diffHide') : t('pilot.gate.diffShow'))),
        showDiff && previous !== null
          ? h('pre', { className: 'rb-pre rb-pilot-diff', 'data-pilot-diff': pilot.id },
              changes.length === 0 ? '—' : changes.join('\n'))
          : null,
        h('h4', { className: 'rb-caption' }, t('pilot.gate.spec')),
        h('pre', { className: 'rb-pre rb-pilot-doc' }, String(latest.spec ?? '')),
        h('h4', { className: 'rb-caption' }, t('pilot.gate.planText')),
        h('pre', { className: 'rb-pre rb-pilot-doc' }, String(latest.plan ?? '')),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-pilot-approve': pilot.id, onClick: () => decide('approve') }, t('pilot.gate.approve')),
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || reason.trim() === '', 'data-pilot-changes': pilot.id,
            onClick: () => decide('changes'),
          }, t('pilot.gate.changes'))),
        h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.gate.changesPlaceholder')),
          h('textarea', { className: 'rb-pilot-textarea', rows: 2, value: reason, onChange: event => setReason(String(event?.target?.value ?? '')) })))
    }

    /** The final review: what was reviewed, what QA found, and the merge consent. */
    function PilotReviewGate({ pilot, project, busy, onAction, t }) {
      const [reason, setReason] = useState('')
      // What the human opened and therefore saw: the token, branch and worktree
      // at that moment. A board update between opening and confirming must not
      // swap in a newer consent, so the snapshot is compared on every render.
      const [pending, setPending] = useState(null)
      const review = Array.isArray(pilot.reviews) ? pilot.reviews.at(-1) : null
      const run = Array.isArray(pilot.qaRuns) ? pilot.qaRuns.at(-1) : null
      const reports = Array.isArray(run?.reportIds) ? run.reportIds : []
      const decide = (decision, extra = {}) => onAction.run('decide', pilot.id, { gate: PILOT_GATE_REVIEW, decision, ...extra })
      const stale = pending !== null && pending.token !== pilot.confirmation
      const openConsent = () => setPending({ token: pilot.confirmation, branch: pilot.branch, worktree: pilot.worktree })
      const merge = () => {
        if (pending === null || pending.token === null || pending.token === undefined) {
          onAction.fail(new BoardError('pilot-stale-revision', t('pilot.gate.stale')))
          return
        }
        if (stale) return
        decide('approve', { confirmation: pending.token })
      }
      return h('section', { className: 'rb-card rb-pilot-gate', 'data-pilot-gate': 'review' },
        h('h3', { className: 'rb-section-title' }, t('pilot.gate.review')),
        h('p', { className: 'rb-pilot-branch rb-mono' }, t('pilot.dialog.branch', { branch: pilot.branch })),
        review === null ? null : h('p', { className: 'rb-caption' }, t('pilot.gate.reviewCode', { verdict: review.verdict, commit: String(review.commit).slice(0, 7) })),
        review !== null && Array.isArray(review.deferredMinors) && review.deferredMinors.length > 0
          ? h('p', { className: 'rb-caption' }, t('pilot.gate.reviewMinor', { text: review.deferredMinors.join('; ') }))
          : null,
        run === null ? null : h('p', { className: 'rb-caption' }, t('pilot.gate.reviewQa', { verdict: run.verdict, commit: String(run.commit).slice(0, 7) })),
        reports.length === 0 ? null : h('p', { className: 'rb-caption rb-mono', style: { wordBreak: 'break-all' } }, t('pilot.gate.reviewQaReports', { ids: reports.join(', ') })),
        pending === null
          ? h('div', { className: 'rb-row rb-wrap' },
              h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-pilot-confirm': pilot.id, onClick: openConsent },
                h(Glyph, { name: 'check', size: 12 }), t('pilot.gate.merge')),
              h('button', {
                type: 'button', className: 'rb-btn', disabled: busy || reason.trim() === '',
                'data-pilot-review-changes': pilot.id,
                onClick: () => decide('changes', { text: reason.trim() }),
              }, t('pilot.gate.changes')))
          : h('div', { className: 'rb-pilot-confirm' },
              h('p', { className: 'rb-caption' }, t('pilot.gate.confirmTitle')),
              stale
                ? h('p', { className: 'rb-notice rb-notice-error', role: 'alert', 'data-pilot-stale': pilot.id }, t('pilot.gate.stale'))
                : h('p', null, t('pilot.gate.confirm', {
                    branch: pending.branch, base: String(project?.baseBranch ?? 'main'), worktree: pending.worktree,
                    count: Array.isArray(pilot.taskIds) ? pilot.taskIds.length : 0,
                  })),
              h('div', { className: 'rb-row rb-wrap' },
                h('button', {
                  type: 'button', className: 'rb-btn rb-btn-primary', 'data-pilot-merge': pilot.id,
                  disabled: busy || stale, onClick: merge,
                }, busy ? t('pilot.gate.merging') : t('pilot.gate.merge')),
                h('button', { type: 'button', className: 'rb-btn', onClick: () => setPending(null) }, t('pilot.gate.mergeCancel')))),
        h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.gate.changesPlaceholder')),
          h('textarea', { className: 'rb-pilot-textarea', rows: 2, value: reason, onChange: event => setReason(String(event?.target?.value ?? '')) })))
    }

    /** Which gate card a pilot needs, if any. */
    function PilotGate({ pilot, project, busy, onAction, t }) {
      if (pilot.phase === 'asking') return h(PilotQuestionGate, { pilot, busy, onAction, t })
      if (pilot.phase === 'awaiting_approval') return h(PilotPlanGate, { pilot, busy, onAction, t })
      if (pilot.phase === 'awaiting_review') return h(PilotReviewGate, { pilot, project, busy, onAction, t })
      return null
    }

    /** The Superpowers setup: an Enable switch when everything is installed. */
    function PilotSkillsPanel({ projectId, skills, busy, onAction, t }) {
      if (skills === null || skills === undefined) return null
      const missing = Array.isArray(skills.missing) ? skills.missing : []
      const base = onAction.configVersion
      return h('section', { className: 'rb-card rb-pilot-skills', 'data-pilot-skills': projectId },
        h('h3', { className: 'rb-section-title' }, t('pilot.skills.title')),
        h('p', { className: 'rb-caption' }, missing.length === 0 ? t('pilot.skills.installed') : t('pilot.skills.partial', { count: missing.length })),
        missing.length === 0 ? null : h('p', { className: 'rb-caption' }, t('pilot.skills.missing', { names: missing.join(', ') })),
        missing.length === 0
          ? h('label', { className: 'rb-row' },
              h('input', {
                type: 'checkbox', checked: skills.enabled === true, disabled: busy, 'data-pilot-skills-toggle': projectId,
                onChange: event => onAction.skills('enabled', { enabled: event?.target?.checked === true, baseConfigVersion: base }),
              }),
              h('span', null, t('pilot.skills.enable')))
          : h('div', { className: 'rb-row rb-wrap' },
              h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-pilot-skills-install': 'user', onClick: () => onAction.skills('install', { scope: 'user', baseConfigVersion: base }) }, t('pilot.skills.user')),
              h('button', { type: 'button', className: 'rb-btn', disabled: busy, 'data-pilot-skills-install': 'project', onClick: () => onAction.skills('install', { scope: 'project', baseConfigVersion: base }) }, t('pilot.skills.project'))),
        skills.installQueued === true ? h('p', { className: 'rb-notice', role: 'status' }, t('pilot.skills.projectQueued')) : null,
        h('p', { className: 'rb-caption' }, t('pilot.skills.source', { repo: skills.source?.repo ?? '', tag: skills.source?.tag ?? '' })))
    }

    /** The milestone to pilot, with its branch and open work. */
    function PilotStartDialog({ view, projectId, pilots, busy, onStart, onClose, t }) {
      const milestones = validMilestones(view).filter(milestone => pilotableMilestone(milestone, pilots))
      const [picked, setPicked] = useState(null)
      const chosen = milestones.find(milestone => milestone.id === picked) ?? milestones[0] ?? null
      return h('section', { className: 'rb-card rb-pilot-start', role: 'dialog', 'aria-label': t('pilot.title'), 'data-pilot-start': projectId },
        h('h3', { className: 'rb-section-title' }, t('pilot.title')),
        milestones.length === 0
          ? h('p', { className: 'rb-notice' }, t('pilot.dialog.none'))
          : h('div', null,
              h('label', { className: 'rb-pilot-field' },
                h('span', { className: 'rb-caption' }, t('pilot.dialog.choose')),
                h('select', {
                  className: 'rb-select', value: chosen?.id ?? '', 'aria-label': t('pilot.dialog.choose'),
                  onChange: event => setPicked(String(event?.target?.value ?? '')),
                }, milestones.map(milestone => h('option', { key: milestone.id, value: milestone.id },
                  t('pilot.dialog.title', { id: milestone.id, title: String(milestone.title ?? '') }))))),
              h('p', { className: 'rb-caption' }, t('pilot.dialog.branch', { branch: pilotBranchName(chosen.id, chosen.title) })),
              h('p', { className: 'rb-caption' }, t('pilot.dialog.openTasks', {
                count: chosen.tasks.filter(task => task.status !== 'done').length,
              })),
              h('div', { className: 'rb-row rb-wrap' },
                h('button', {
                  type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-pilot-start-confirm': chosen.id,
                  onClick: () => onStart(chosen.id),
                }, busy ? t('pilot.dialog.starting') : t('pilot.dialog.start')),
                h('button', { type: 'button', className: 'rb-btn', onClick: onClose }, t('pilot.dialog.close')))))
    }

    /**
     * Everything the pilot feature shows on the board: the start control, the
     * strip of running pilots, the gate the human must answer, and the
     * Superpowers setup. Reads its own state; refreshes the board after a merge.
     */
    function PilotBoardSection({ view, projectId, store, compact = false, t, openChat }) {
      const { pilots, skills, error, loading, refresh } = usePilots(projectId, view)
      const [busy, setBusy] = useState(false)
      const [actionError, setActionError] = useState(null)
      const [showStart, setShowStart] = useState(false)
      const [showSkills, setShowSkills] = useState(false)
      const project = view?.project ?? {}
      const after = useCallback(() => {
        refresh()
        if (store !== null && projectId !== null) reloadProject(store, projectId).catch(() => {})
      }, [refresh, store, projectId])
      const onAction = {
        configVersion: project.configVersion ?? 1,
        openChat,
        fail: setActionError,
        run(action, pilotId, body) {
          setBusy(true)
          setActionError(null)
          const call = action === 'pause' ? pilotRequests.pause(pilotId)
            : action === 'resume' ? pilotRequests.resume(pilotId)
              : action === 'abort' ? pilotRequests.abort(pilotId)
                : action === 'answer' ? pilotRequests.answer(pilotId, body?.text ?? '')
                  : pilotRequests.decide(pilotId, body)
          call.then(after, setActionError).finally(() => setBusy(false))
        },
        skills(kind, body) {
          setBusy(true)
          setActionError(null)
          const call = kind === 'install'
            ? pilotRequests.installSkills(projectId, body.scope, body.baseConfigVersion)
            : pilotRequests.setSkills(projectId, body.enabled, body.baseConfigVersion)
          call.then(() => { refresh(); if (store !== null) reloadProject(store, projectId).catch(() => {}) }, setActionError)
            .finally(() => setBusy(false))
        },
      }
      const start = milestoneId => {
        setBusy(true)
        setActionError(null)
        pilotRequests.start(projectId, milestoneId)
          .then(async (result) => {
            setShowStart(false)
            const sessionId = result?.pilot?.sessionId
            if (typeof sessionId === 'string' && typeof openChat === 'function') openChat(sessionId)
            after()
          }, setActionError)
          .finally(() => setBusy(false))
      }
      const active = pilots.filter(pilot => !['done', 'aborted'].includes(pilot.phase))
      const gates = active.filter(pilot => PILOT_GATE_STEPS.includes(pilot.phase))
      return h('div', { className: 'rb-pilot-root', 'data-pilot-root': projectId ?? '' },
        h('div', { className: 'rb-row rb-wrap rb-pilot-actions' },
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', disabled: projectId === null, 'data-pilot-milestones': '',
            'aria-expanded': showStart, onClick: () => setShowStart(value => !value),
          }, h(Glyph, { name: 'play', size: 12 }), t('pilot.button')),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-link', disabled: projectId === null,
            'data-pilot-skills-open': '', 'aria-expanded': showSkills, onClick: () => setShowSkills(value => !value),
          }, skills === null ? t('pilot.skills.loading') : t('pilot.skills.title'))),
        showStart ? h(PilotStartDialog, { view, projectId, pilots, busy, onStart: start, onClose: () => setShowStart(false), t }) : null,
        loading && pilots.length === 0 ? h('p', { className: 'rb-notice' }, t('pilot.skills.loading')) : null,
        active.map(pilot => h(PilotStrip, { key: `strip:${pilot.id}`, pilot, busy, onAction, t })),
        gates.map(pilot => h(PilotGate, { key: `gate:${pilot.id}`, pilot, project, busy, onAction, t })),
        showSkills ? h(PilotSkillsPanel, { projectId, skills, busy, onAction, t }) : null,
        h(ErrorLine, { error: error ?? actionError, t }))
    }
