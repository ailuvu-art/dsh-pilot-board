    /* ── milestone pilot (M14.5; docs/features/pilot.md) ──────────────────── */

    /** Which milestone steps need a human decision. */
    const PILOT_GATE_STEPS = ['asking', 'awaiting_approval', 'awaiting_review']
    /** Steps where the pilot works on its own, so Pause is the meaningful control. */
    const PILOT_AGENT_STEPS = ['spec', 'planning', 'implementing', 'local_review', 'qa', 'merging']

    const PILOT_GATE_PLAN = 'plan'
    const PILOT_GATE_REVIEW = 'review'

    /** `pilot/<milestone-id>-<slug>`, as the Host names the branch (model.mjs). */
    function pilotBranchName(milestoneId, title) {
      const slug = String(title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '')
      return `pilot/${String(milestoneId ?? '').toLowerCase()}-${slug}`
    }

    /** A milestone a pilot could take: not dropped, with work left, not already piloted. */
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
     * `onAttention` reports how many pilots wait for a human, so the toolbar can
     * badge the trigger without a read of its own.
     */
    function usePilots(projectId, view, onAttention) {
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
          const pilots = Array.isArray(listed?.pilots) ? listed.pilots : []
          setState({
            pilots,
            skills: skills?.skills ?? null,
            error: listed?.error ?? skills?.error ?? null,
            loading: false,
          })
          if (typeof onAttention === 'function') onAttention(pilots.filter(pilot => PILOT_GATE_STEPS.includes(pilot.phase)).length)
        }, (error) => { if (!cancelled) setState(current => ({ ...current, error, loading: false })) })
        return () => { cancelled = true }
      }, [refreshKey])
      const refresh = useCallback(() => setAttempt(value => value + 1), [])
      return { ...state, refresh }
    }

    /** The label of one pilot step, by copy key (an unknown step shows its id). */
    function pilotStepLabel(step, t) {
      const key = `pilot.phase.${String(step ?? '')}`
      const label = t(key)
      return label === key ? String(step ?? '') : label
    }

    /** How many of this pilot's tasks are done. */
    function pilotDoneCount(pilot) {
      return Object.values(pilot?.taskProgress ?? {}).filter(entry => entry?.done === true).length
    }

    /**
     * What changed between two revisions of one document: the common prefix and
     * suffix are context, the differing middle is removed then added. A real line
     * diff, unlike the old set comparison that also mis-reported reordering.
     */
    function pilotRevisionDiff(previous, current) {
      const before = String(previous ?? '').split('\n')
      const after = String(current ?? '').split('\n')
      let head = 0
      while (head < before.length && head < after.length && before[head] === after[head]) head += 1
      let tail = 0
      while (tail < before.length - head && tail < after.length - head &&
        before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1
      const context = Math.min(head + 1, 2)
      const from = Math.max(0, head - context)
      const lines = []
      for (let index = from; index < head; index += 1) lines.push({ kind: 'context', text: before[index] })
      for (let index = head; index < before.length - tail; index += 1) lines.push({ kind: 'del', text: before[index] })
      for (let index = head; index < after.length - tail; index += 1) lines.push({ kind: 'add', text: after[index] })
      const afterTail = Math.min(tail, 2)
      for (let index = 0; index < afterTail; index += 1) lines.push({ kind: 'context', text: before[before.length - tail + index] })
      return { lines, hunk: `@@ ${from + 1},${Math.max(1, before.length - tail - from)} @@` }
    }

    /** A disclosure row: label plus a chevron, expanded on demand. */
    function PilotDisclosure({ label, open, onToggle, strong = false }) {
      return h('button', {
        type: 'button', className: `rb-pilot-disclosure${strong ? ' rb-pilot-disclosure-strong' : ''}`,
        'aria-expanded': open, onClick: onToggle,
      },
      h('svg', {
        className: 'rb-pilot-chev', width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, 'aria-hidden': 'true', focusable: 'false',
        style: { transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 150ms ease' },
      }, h('path', { d: 'M9 6l6 6-6 6' })),
      h('span', null, label))
    }

    /** One pilot: step, progress, identity and the controls that fit this step. */
    function PilotStrip({ pilot, busy, busyAction, onAction, onClose, t }) {
      const [confirming, setConfirming] = useState(false)
      const total = Array.isArray(pilot.taskIds) ? pilot.taskIds.length : 0
      const done = pilotDoneCount(pilot)
      const gate = PILOT_GATE_STEPS.includes(pilot.phase)
      const terminal = pilot.phase === 'done' || pilot.phase === 'aborted'
      const agentStep = PILOT_AGENT_STEPS.includes(pilot.phase)
      const working = busyAction !== null && busyAction !== undefined
      const act = action => onAction.run(action, pilot.id)
      return h('section', { className: 'rb-pilot', 'data-pilot': pilot.id, 'aria-label': t('pilot.stripLabel', { id: pilot.milestoneId }) },
        h('header', { className: 'rb-pilot-head' },
          h('span', { className: 'rb-kb-tag' }, pilot.milestoneId),
          h('strong', { className: 'rb-pilot-title' }, String(pilot.milestoneTitle ?? '')),
          h('span', { className: 'rb-grow' }),
          typeof onClose === 'function' ? h('button', {
            type: 'button', className: 'rb-btn rb-btn-icon', 'aria-label': t('pilot.close'), title: t('pilot.close'), onClick: onClose,
          }, h(Glyph, { name: 'x', size: 14 })) : null),

        h('div', { className: 'rb-pilot-status' },
          h('span', { className: 'rb-pilot-step', 'data-pilot-step': pilot.phase }, pilotStepLabel(pilot.phase, t)),
          h('span', { className: 'rb-caption' }, t('pilot.tasks', { done, total })),
          pilot.maxGoalRounds === null || pilot.maxGoalRounds === undefined
            ? null
            : h('span', { className: 'rb-caption' }, t('pilot.rounds', { used: pilot.roundsStarted ?? 0, max: pilot.maxGoalRounds }))),

        h('div', { className: 'rb-pilot-progress', role: 'img', 'aria-label': t('pilot.tasks', { done, total }) },
          h('span', { style: { width: `${total === 0 ? 0 : Math.round((done / total) * 100)}%` } })),

        pilot.goalDisarmed === true && !terminal
          ? h('p', { className: 'rb-notice rb-pilot-disarmed', role: 'status' }, t('pilot.disarmed'))
          : null,
        pilot.phase === 'implementing' && pilot.lastMerge !== null && pilot.lastMerge !== undefined && pilot.lastMerge.outcome !== 'merged'
          ? h('p', { className: 'rb-notice rb-notice-error', role: 'alert' }, `${t('pilot.mergeFailed')} (${pilot.lastMerge.outcome})`)
          : null,

        h('dl', { className: 'rb-pilot-facts' },
          h('dt', null, t('pilot.branch')),
          h('dd', null, h('span', { className: 'rb-pilot-trunc', title: String(pilot.branch ?? '') }, String(pilot.branch ?? ''))),
          h('dt', null, t('pilot.worktree')),
          h('dd', null, h('span', { className: 'rb-pilot-trunc', title: String(pilot.worktree ?? '') }, String(pilot.worktree ?? '')))),

        terminal ? null : h('div', { className: 'rb-pilot-actions' },
          typeof pilot.sessionId === 'string' && typeof onAction.openChat === 'function'
            ? h('button', { type: 'button', className: 'rb-btn', disabled: working, onClick: () => onAction.openChat(pilot.sessionId) },
                h(Glyph, { name: 'chat', size: 12 }), t('pilot.chat'))
            : null,
          // Only the action that fits this step: Pause while it works, Resume once stopped.
          agentStep ? h('button', {
            type: 'button', className: 'rb-btn', disabled: working, 'data-pilot-action': 'pause', onClick: () => act('pause'),
          }, busyAction === 'pause' ? t('pilot.pausing') : t('pilot.pause')) : null,
          pilot.phase === 'paused' || pilot.phase === 'blocked' ? h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', disabled: working, 'data-pilot-action': 'resume', onClick: () => act('resume'),
          }, busyAction === 'resume' ? t('pilot.resuming') : t('pilot.resume')) : null,
          !gate && !terminal && pilot.goalDisarmed === true && agentStep ? h('span', { className: 'rb-caption' }, t('pilot.disarmedShort')) : null,
          h('span', { className: 'rb-grow' }),
          terminal ? null : (confirming
            ? h('span', { className: 'rb-row' },
                h('span', { className: 'rb-caption' }, t('pilot.abortConfirm')),
                h('button', { type: 'button', className: 'rb-btn rb-btn-danger', disabled: working, 'data-pilot-action': 'abort', onClick: () => act('abort') },
                  busyAction === 'abort' ? t('pilot.aborting') : t('pilot.abort')),
                h('button', { type: 'button', className: 'rb-btn', onClick: () => setConfirming(false) }, t('pilot.abortCancel')))
            : h('button', { type: 'button', className: 'rb-btn rb-btn-ghost rb-pilot-danger', disabled: working, onClick: () => setConfirming(true) }, t('pilot.abort')))))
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

    /** The spec approval gate: collapsed documents, the change diff, two decisions. */
    function PilotPlanGate({ pilot, busy, onAction, t }) {
      const [reason, setReason] = useState('')
      const [showSpec, setShowSpec] = useState(false)
      const [showOutline, setShowOutline] = useState(false)
      const [showDiff, setShowDiff] = useState(false)
      const revisions = Array.isArray(pilot.revisions) ? pilot.revisions : []
      const latest = revisions.at(-1)
      if (latest === undefined) return null
      const previous = revisions.length > 1 ? revisions[revisions.length - 2] : null
      const changes = previous === null ? null : pilotRevisionDiff(previous[PILOT_GATE_PLAN], latest[PILOT_GATE_PLAN])
      const specChanges = previous === null ? null : pilotRevisionDiff(previous.spec, latest.spec)
      const specLines = String(latest.spec ?? '').split('\n').length
      const outlineLines = String(latest[PILOT_GATE_PLAN] ?? '').split('\n').length
      const decide = decision => onAction.run('decide', pilot.id, {
        gate: PILOT_GATE_PLAN, revision: latest.number, decision, text: decision === 'changes' ? reason.trim() : null,
      })
      const block = (lines, hunk) => h('div', { className: 'rb-pilot-diff' },
        h('div', { className: 'rb-pilot-hunk' }, hunk),
        lines.map((line, position) => h('div', {
          key: `l${position}`, className: `rb-pilot-line rb-pilot-${line.kind}`,
        }, h('span', { className: 'rb-pilot-sign', 'aria-hidden': 'true' }, line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '),
        h('span', null, line.text === '' ? ' ' : line.text))))
      return h('section', { className: 'rb-card rb-pilot-gate', 'data-pilot-gate': 'plan' },
        h('h3', { className: 'rb-section-title' }, t('pilot.gate.plan')),
        h('p', { className: 'rb-caption' }, t('pilot.gate.revision', { number: latest.number })),
        h(PilotDisclosure, { label: t('pilot.gate.showSpec', { count: specLines }), open: showSpec, onToggle: () => setShowSpec(value => !value) }),
        showSpec ? h('pre', { className: 'rb-pre rb-pilot-doc' }, String(latest.spec ?? '')) : null,
        h(PilotDisclosure, { label: t('pilot.gate.showPlan', { count: outlineLines }), open: showOutline, onToggle: () => setShowOutline(value => !value) }),
        showOutline ? h('pre', { className: 'rb-pre rb-pilot-doc' }, String(latest[PILOT_GATE_PLAN] ?? '')) : null,
        previous === null ? null : h(PilotDisclosure, {
          label: t('pilot.gate.showDiff'), open: showDiff, strong: true, onToggle: () => setShowDiff(value => !value),
        }),
        previous !== null && showDiff ? h('div', { className: 'rb-pilot-diffs' },
          specChanges.lines.length === 0 ? null : block(specChanges.lines, `spec ${specChanges.hunk}`),
          changes.lines.length === 0 ? h('p', { className: 'rb-caption' }, t('pilot.gate.noDiff')) : block(changes.lines, `plan ${changes.hunk}`)) : null,
        h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.gate.changesPlaceholder')),
          h('textarea', {
            className: 'rb-pilot-textarea', rows: 2, value: reason,
            onChange: event => setReason(String(event?.target?.value ?? '')),
          })),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-pilot-approve': pilot.id, onClick: () => decide('approve') },
            t('pilot.gate.approve')),
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || reason.trim() === '', 'data-pilot-changes': pilot.id,
            onClick: () => decide('changes'),
          }, t('pilot.gate.changes'))))
    }

    /** The final review: what was reviewed, what QA found, and the merge consent. */
    function PilotReviewGate({ pilot, project, busy, onAction, t }) {
      const [reason, setReason] = useState('')
      const [showDetail, setShowDetail] = useState(false)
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
        review === null ? null : h('p', { className: 'rb-caption' }, t('pilot.gate.reviewCode', { verdict: review.verdict, commit: String(review.commit).slice(0, 7) })),
        run === null ? null : h('p', { className: 'rb-caption' }, t('pilot.gate.reviewQa', { verdict: run.verdict, commit: String(run.commit).slice(0, 7) })),
        h(PilotDisclosure, {
          label: t('pilot.gate.showDetail', { count: reports.length }), open: showDetail, onToggle: () => setShowDetail(value => !value),
        }),
        showDetail ? h('div', { className: 'rb-pilot-detail' },
          review !== null && Array.isArray(review.deferredMinors) && review.deferredMinors.length > 0
            ? h('p', { className: 'rb-caption' }, t('pilot.gate.reviewMinor', { text: review.deferredMinors.join('; ') }))
            : null,
          reports.length === 0
            ? h('p', { className: 'rb-caption' }, t('pilot.gate.noReports'))
            : h('p', { className: 'rb-caption rb-mono' }, t('pilot.gate.reviewQaReports', { ids: reports.join(', ') }))) : null,
        h('p', { className: 'rb-pilot-branch rb-mono' }, t('pilot.dialog.branch', { branch: pilot.branch })),
        pending === null
          ? h('div', { className: 'rb-row rb-wrap' },
              h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-pilot-confirm': pilot.id, onClick: openConsent },
                h(Glyph, { name: 'check', size: 12 }), t('pilot.gate.merge')))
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
          h('textarea', { className: 'rb-pilot-textarea', rows: 2, value: reason, onChange: event => setReason(String(event?.target?.value ?? '')) })),
        h('button', {
          type: 'button', className: 'rb-btn', disabled: busy || reason.trim() === '',
          onClick: () => decide('changes', { text: reason.trim() }),
        }, t('pilot.gate.changes')))
    }

    /** Which gate card a pilot needs, if any. */
    function PilotGate({ pilot, project, busy, onAction, t }) {
      if (pilot.phase === 'asking') return h(PilotQuestionGate, { pilot, busy, onAction, t })
      if (pilot.phase === 'awaiting_approval') return h(PilotPlanGate, { pilot, busy, onAction, t })
      if (pilot.phase === 'awaiting_review') return h(PilotReviewGate, { pilot, project, busy, onAction, t })
      return null
    }

    /** The Superpowers setup: enable when everything is installed, install otherwise. */
    function PilotSkillsPanel({ projectId, skills, busy, onAction, t }) {
      if (skills === null || skills === undefined) return null
      const missing = Array.isArray(skills.missing) ? skills.missing : []
      const base = onAction.configVersion
      return h('section', { className: 'rb-card rb-pilot-skills', 'data-pilot-skills': projectId },
        h('h3', { className: 'rb-section-title' }, t('pilot.skills.title')),
        h('p', { className: 'rb-caption' }, missing.length === 0 ? t('pilot.skills.installed') : t('pilot.skills.partial', { count: missing.length })),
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
        missing.length === 0 ? null : h('p', { className: 'rb-caption' }, t('pilot.skills.missing', { names: missing.join(', ') })),
        h('p', { className: 'rb-caption' }, t('pilot.skills.source', { repo: skills.source?.repo ?? '', tag: skills.source?.tag ?? '' })))
    }

    /** The milestone to pilot, with its branch and open work. */
    function PilotStartDialog({ view, projectId, pilots, busy, onStart, onClose, t }) {
      const milestones = validMilestones(view).filter(milestone => pilotableMilestone(milestone, pilots))
      const [picked, setPicked] = useState(null)
      const chosen = milestones.find(milestone => milestone.id === picked) ?? milestones[0] ?? null
      return h('section', { className: 'rb-card rb-pilot-start', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('pilot.title'), 'data-pilot-start': projectId },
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
     * panel of running pilots, the gate the human must answer, and the
     * Superpowers setup. Mounted as a right-hand drawer on the full board, and
     * in flow on the compact one. Reads its own state; refreshes the board after
     * a merge so task columns move.
     */
    function PilotBoardSection({ view, projectId, store, compact = false, t, openChat, onClose, onAttention }) {
      const { pilots, skills, error, loading, refresh } = usePilots(projectId, view, onAttention)
      const [busyAction, setBusyAction] = useState(null)
      const [actionError, setActionError] = useState(null)
      const [showStart, setShowStart] = useState(false)
      const [showSkills, setShowSkills] = useState(false)
      const project = view?.project ?? {}
      const working = busyAction !== null
      const after = useCallback(() => {
        refresh()
        if (store !== null && projectId !== null) reloadProject(store, projectId).catch(() => {})
      }, [refresh, store, projectId])
      const onAction = {
        configVersion: project.configVersion ?? 1,
        openChat,
        fail: setActionError,
        run(action, pilotId, body) {
          setBusyAction(action)
          setActionError(null)
          const call = action === 'pause' ? pilotRequests.pause(pilotId)
            : action === 'resume' ? pilotRequests.resume(pilotId)
              : action === 'abort' ? pilotRequests.abort(pilotId)
                : action === 'answer' ? pilotRequests.answer(pilotId, body?.text ?? '')
                  : pilotRequests.decide(pilotId, body)
          call.then(after, setActionError).finally(() => setBusyAction(null))
        },
        skills(kind, body) {
          setBusyAction('skills')
          setActionError(null)
          const call = kind === 'install'
            ? pilotRequests.installSkills(projectId, body.scope, body.baseConfigVersion)
            : pilotRequests.setSkills(projectId, body.enabled, body.baseConfigVersion)
          call.then(() => { refresh(); if (store !== null) reloadProject(store, projectId).catch(() => {}) }, setActionError)
            .finally(() => setBusyAction(null))
        },
      }
      const start = milestoneId => {
        setBusyAction('start')
        setActionError(null)
        pilotRequests.start(projectId, milestoneId)
          .then(async (result) => {
            setShowStart(false)
            const sessionId = result?.pilot?.sessionId
            if (typeof sessionId === 'string' && typeof openChat === 'function') openChat(sessionId)
            after()
          }, setActionError)
          .finally(() => setBusyAction(null))
      }
      const active = pilots.filter(pilot => !['done', 'aborted'].includes(pilot.phase))
      const gates = active.filter(pilot => PILOT_GATE_STEPS.includes(pilot.phase))
      return h('aside', {
        className: `rb-pilot-panel${compact ? ' rb-pilot-panel-compact' : ''}`, 'data-pilot-panel': projectId ?? '',
        'aria-label': t('pilot.title'),
      },
      h('header', { className: 'rb-pilot-panelhead' },
        h('h3', { className: 'rb-section-title' }, t('pilot.title')),
        h('span', { className: 'rb-grow' }),
        h('button', {
          type: 'button', className: 'rb-btn rb-btn-link', disabled: projectId === null, 'data-pilot-skills-open': '',
          'aria-expanded': showSkills, onClick: () => setShowSkills(value => !value),
        }, skills === null ? t('pilot.skills.loading') : t('pilot.skills.title')),
        typeof onClose === 'function' ? h('button', {
          type: 'button', className: 'rb-btn rb-btn-icon', 'aria-label': t('pilot.close'), title: t('pilot.close'), onClick: onClose,
        }, h(Glyph, { name: 'x', size: 14 })) : null),

      h('div', { className: 'rb-pilot-panelbody' },
        h('div', { className: 'rb-row rb-wrap' },
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', disabled: projectId === null || working, 'data-pilot-milestones': '',
            'aria-expanded': showStart, onClick: () => setShowStart(value => !value),
          }, h(Glyph, { name: 'play', size: 12 }), t('pilot.button'))),
        showStart ? h(PilotStartDialog, { view, projectId, pilots, busy: busyAction === 'start', onStart: start, onClose: () => setShowStart(false), t }) : null,
        loading && pilots.length === 0 ? h('p', { className: 'rb-notice' }, t('pilot.loading')) : null,
        active.length === 0 && !loading ? h('p', { className: 'rb-caption' }, t('pilot.dialog.none')) : null,
        active.map(pilot => h(PilotStrip, { key: `strip:${pilot.id}`, pilot, busy: working, busyAction, onAction, onClose, t })),
        gates.map(pilot => h(PilotGate, { key: `gate:${pilot.id}`, pilot, project, busy: working, onAction, t })),
        showSkills ? h(PilotSkillsPanel, { projectId, skills, busy: working, onAction, t }) : null,
        h(ErrorLine, { error: error ?? actionError, t })))
    }
