    /* ── milestone pilot (M14.5; docs/features/pilot.md) ──────────────────── */

    /** Which milestone steps need a human decision. */
    const PILOT_GATE_STEPS = ['asking', 'awaiting_approval', 'awaiting_review']
    /** Gates plus a pilot that stopped and needs a human to restart or unblock it. */
    const pilotNeedsAttention = pilot => !['done', 'aborted'].includes(pilot.phase)
      && (PILOT_GATE_STEPS.includes(pilot.phase) || pilot.phase === 'blocked' || pilot.goalDisarmed === true)
    /** Steps where the pilot works on its own, so Pause is the meaningful control. */
    const PILOT_AGENT_STEPS = ['spec', 'planning', 'implementing', 'local_review', 'qa', 'merging']

    /** Steps whose drawer has no footer. */
    const PILOT_FOOTLESS_STEPS = ['done', 'aborted', 'merging']

    const PILOT_GATE_PLAN = 'plan'
    const PILOT_GATE_REVIEW = 'review'

    /** `pilot/<milestone-id>-<slug>`, as the Host names the branch (model.mjs). */
    function pilotBranchName(milestoneId, title) {
      // Same rule as the Host (src/features/pilot/model.mjs): one 80-character
      // cap, so a long title promises exactly the branch that will be created.
      const slug = String(title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-|-$/g, '')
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
     * Read on mount and on a slow timer: an idle board stays request-free
     * between polls, while another tab's gate or an agent tool still arrives.
     */
    function usePilots(projectId) {
      const [state, setState] = useState(null)
      const [attempt, setAttempt] = useState(0)
      useEffect(() => {
        if (projectId === null || projectId === undefined) return undefined
        let cancelled = false
        let timer = null
        // Only the newest read schedules the next one: a visibility read that
        // overlaps a poll must not start a second timer chain.
        let latest = 0
        const load = async () => {
          const mine = ++latest
          const [listed, skills] = await Promise.all([
            pilotRequests.list(projectId).catch(error => ({ pilots: [], error })),
            pilotRequests.skills(projectId).catch(error => ({ skills: null, error })),
          ])
          if (cancelled || mine !== latest) return
          // A failed read keeps the last good list: it decides where tickets show,
          // and emptying it would move an active pilot's tickets back into the lanes.
          const pilots = Array.isArray(listed?.pilots) ? listed.pilots : null
          setState(previous => ({
            projectId,
            pilots: pilots ?? (previous?.projectId === projectId ? previous.pilots : []),
            roster: listed?.roster ?? previous?.roster ?? null,
            skills: skills?.skills ?? previous?.skills ?? null,
            error: listed?.error ?? null,
            skillsError: skills?.error ?? null,
            loading: false,
          }))
          // Gates need a prompt refresh; a pilot that is merely paused or
          // blocked can wait longer, and a hidden tab waits longer still.
          const waiting = pilots === null || pilots.some(pilot => PILOT_GATE_STEPS.includes(pilot.phase) || pilot.phase === 'merging')
          const hidden = globalThis.document?.visibilityState === 'hidden'
          schedule(hidden ? 30000 : waiting ? 8000 : 30000)
        }
        // A failed read still schedules the next one, so polling never stops silently.
        const poll = () => load().catch(() => schedule(30000))
        const schedule = delay => {
          if (cancelled) return
          if (timer !== null) globalThis.clearTimeout(timer)
          timer = globalThis.setTimeout(poll, delay)
        }
        poll()
        // A tab that comes back into view reads at once instead of waiting out a hidden-tab delay.
        const doc = globalThis.document
        const onVisible = () => {
          if (cancelled || doc?.visibilityState !== 'visible') return
          if (timer !== null) globalThis.clearTimeout(timer)
          timer = null
          poll()
        }
        doc?.addEventListener?.('visibilitychange', onVisible)
        return () => {
          cancelled = true
          if (timer !== null) globalThis.clearTimeout(timer)
          doc?.removeEventListener?.('visibilitychange', onVisible)
        }
      }, [projectId, attempt])
      const refresh = useCallback(() => setAttempt(value => value + 1), [])
      return { ...(state?.projectId === projectId ? state : { pilots: [], roster: null, skills: null, error: null, skillsError: null, loading: true }), refresh }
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

    function pilotAttentionTitle(count, t) {
      return count === 1 ? t('pilot.attentionTitleOne') : t('pilot.attentionTitle', { count })
    }

    function pilotTriggerName(count, t) {
      return count === 1 ? t('pilot.toolbarAttentionOne') : t('pilot.toolbarAttention', { count })
    }

    /** What changed between two revisions of one document; `null` when the rewrite is too large to diff here. */
    function pilotRevisionDiff(previous, current) {
      const before = String(previous ?? '')
      const after = String(current ?? '')
      if (before === after) return []
      const oldLines = before === '' ? [] : before.split('\n')
      const newLines = after === '' ? [] : after.split('\n')
      // Trim the unchanged ends first: a pilot plan usually changes in one place,
      // and Myers only needs the differing span plus two context lines.
      let prefix = 0
      while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1
      let suffix = 0
      while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix
        && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix += 1
      const from = Math.max(0, prefix - 2)
      const oldEnd = Math.min(oldLines.length, oldLines.length - suffix + 2)
      const newEnd = Math.min(newLines.length, newLines.length - suffix + 2)
      return pilotDiffHunks(oldLines.slice(from, oldEnd), newLines.slice(from, newEnd), from, from)
    }

    /**
     * Whether the panel keeps focus where it is. A poll that only changes the
     * step must not move it, but a focused gate action that unmounted (the
     * merge succeeded) must hand focus to the new step's control.
     * Focus outside the panel stays put: the panel is non-modal, so the user
     * may be typing in the chat composer while a poll changes the step.
     */
    function pilotKeepFocus(previous, { id, withFooter, focusLost }) {
      return !focusLost && previous != null && previous.id === id && (previous.withFooter || !withFooter)
    }

    /** Whether nothing holds focus: the focused node unmounted and focus fell back to the page. */
    function pilotFocusLost(holder, doc = globalThis.document) {
      return holder == null || holder === doc?.body || holder === doc?.documentElement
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

    /** One pilot: step, progress and copyable identity (its id and title head the drawer). */
    function PilotStrip({ pilot, t }) {
      const total = Array.isArray(pilot.taskIds) ? pilot.taskIds.length : 0
      const done = pilotDoneCount(pilot)
      const terminal = pilot.phase === 'done' || pilot.phase === 'aborted'
      return h('section', { className: 'rb-pilot', 'data-pilot': pilot.id, 'aria-label': t('pilot.stripLabel', { id: pilot.milestoneId }) },
        h('div', { className: 'rb-pilot-status' },
          h('span', { className: 'rb-pilot-step', 'data-pilot-step': pilot.phase }, pilotStepLabel(pilot.phase, t)),
          h('span', { className: 'rb-caption' }, t(total === 1 ? 'pilot.tasksOne' : 'pilot.tasks', { done, total })),
          pilot.maxGoalRounds === null || pilot.maxGoalRounds === undefined
            ? null
            : h('span', { className: 'rb-caption' }, t('pilot.rounds', { used: pilot.roundsStarted ?? 0, max: pilot.maxGoalRounds }))),

        h('div', { className: 'rb-pilot-progress', 'aria-hidden': 'true' },
          h('span', { style: { width: `${total === 0 ? 0 : Math.round((done / total) * 100)}%` } })),

        pilot.goalDisarmed === true && !terminal
          ? h('p', { className: 'rb-notice rb-pilot-disarmed', role: 'status' }, t('pilot.disarmed'))
          : null,
        pilot.phase === 'implementing' && pilot.lastMerge !== null && pilot.lastMerge !== undefined && pilot.lastMerge.outcome !== 'merged'
          ? h('p', { className: 'rb-notice rb-notice-error', role: 'alert' }, `${t('pilot.mergeFailed')} (${pilot.lastMerge.outcome})`)
          : null,

        h('dl', { className: 'rb-pilot-facts' },
          h('dt', null, t('pilot.branch')),
          h('dd', null, h(PilotCopyFact, { value: pilot.branch, label: t('pilot.branch'), t })),
          h('dt', null, t('pilot.worktree')),
          h('dd', null, h(PilotCopyFact, { value: pilot.worktree, label: t('pilot.worktree'), t }))))
    }

    function PilotRunActions({ pilot, busyAction, onAction, t }) {
      const [confirming, setConfirming] = useState(false)
      const terminal = ['done', 'aborted'].includes(pilot.phase)
      const agentStep = PILOT_AGENT_STEPS.includes(pilot.phase) && pilot.phase !== 'merging'
      // A disarmed goal is already stopped, so it offers Resume only: Pause
      // beside it would be a second, conflicting request.
      const canPause = agentStep && pilot.goalDisarmed !== true
      const canResume = pilot.phase === 'paused' || pilot.phase === 'blocked' || (agentStep && pilot.goalDisarmed === true)
      // Only the pressed control shows a busy label; Chat never blocks on a
      // lifecycle request, and lifecycle siblings stay focusable but inert.
      const lifecycleBusy = ['pause', 'resume', 'abort'].includes(busyAction)
      const act = action => onAction.run(action, pilot.id)

      return terminal || pilot.phase === 'merging' ? null : h('div', { className: 'rb-pilot-actions' },
          typeof pilot.sessionId === 'string' && (typeof onAction.openSession === 'function' || typeof onAction.openChat === 'function')
            ? h('button', { type: 'button', className: 'rb-btn', onClick: () => (onAction.openSession ?? onAction.openChat)(pilot.sessionId) },
                h(Glyph, { name: 'chat', size: 12 }), t('pilot.chat'))
            : null,
          // Only the action that fits this step: Pause while it works, Resume once stopped.
          canPause ? h('button', {
            type: 'button', className: 'rb-btn', 'aria-disabled': lifecycleBusy ? 'true' : undefined,
            'aria-busy': busyAction === 'pause' ? 'true' : undefined, 'data-pilot-action': 'pause',
            onClick: () => { if (!lifecycleBusy) act('pause') },
          }, busyAction === 'pause' ? t('pilot.pausing') : t('pilot.pause')) : null,
           canResume ? h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', 'aria-disabled': lifecycleBusy ? 'true' : undefined,
            'aria-busy': busyAction === 'resume' ? 'true' : undefined, 'data-pilot-action': 'resume',
            onClick: () => { if (!lifecycleBusy) act('resume') },
          }, busyAction === 'resume' ? t('pilot.resuming') : t('pilot.resume')) : null,
          h('span', { className: 'rb-grow' }),
          confirming
            ? h('span', { className: 'rb-row' },
                h('span', { className: 'rb-caption' }, t('pilot.abortConfirm')),
                h('button', { type: 'button', className: 'rb-btn rb-btn-danger', 'aria-disabled': lifecycleBusy ? 'true' : undefined,
                  'data-pilot-action': 'abort', onClick: () => { if (!lifecycleBusy) act('abort') } },
                  busyAction === 'abort' ? t('pilot.aborting') : t('pilot.abort')),
                h('button', { type: 'button', className: 'rb-btn', onClick: () => setConfirming(false) }, t('pilot.abortCancel')))
            : h('button', { type: 'button', className: 'rb-btn rb-btn-ghost rb-pilot-danger', onClick: () => setConfirming(true) }, t('pilot.abortOpen')))
    }

    /** The question a pilot is waiting on, with a reply box. */
    function PilotQuestionGate({ pilot, busy, onAction, footer, t }) {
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
        pilotFooter(h('button', {
          type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy || text.trim() === '',
          onClick: () => onAction.run('answer', pilot.id, { text: text.trim() }),
        }, t('pilot.gate.send')), footer))
    }

    /** The spec approval gate: collapsed documents, the change diff, two decisions. */
    function PilotPlanGate({ pilot, busy, onAction, footer, t }) {
      const [reason, setReason] = useState('')
      const [showSpec, setShowSpec] = useState(false)
      const [showOutline, setShowOutline] = useState(false)
      const revisions = Array.isArray(pilot.revisions) ? pilot.revisions : []
      const latest = revisions.at(-1)
      const previous = revisions.length > 1 ? revisions[revisions.length - 2] : null
      const changes = useMemo(() => previous === null || latest === undefined ? [] : pilotRevisionDiff(previous[PILOT_GATE_PLAN], latest[PILOT_GATE_PLAN]), [previous?.[PILOT_GATE_PLAN], latest?.[PILOT_GATE_PLAN]])
      const specChanges = useMemo(() => previous === null || latest === undefined ? [] : pilotRevisionDiff(previous.spec, latest.spec), [previous?.spec, latest?.spec])
      if (latest === undefined) return null
      const specLines = String(latest.spec ?? '').split('\n').length
      const outlineLines = String(latest[PILOT_GATE_PLAN] ?? '').split('\n').length
      const decide = decision => onAction.run('decide', pilot.id, {
        gate: PILOT_GATE_PLAN, revision: latest.number, decision, text: decision === 'changes' ? reason.trim() : null,
      })
      const block = (label, { lines, header }) => h('div', { key: `${label} ${header}`, className: 'rb-pilot-diff' },
        h('div', { className: 'rb-pilot-hunk' }, `${label} · ${header}`),
        lines.map((line, position) => h('div', {
          key: `l${position}`, className: `rb-pilot-line rb-pilot-${line.kind}`,
        }, h('span', { className: 'rb-pilot-sign' }, line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '),
        h('span', null, line.text === '' ? ' ' : line.text))))
      return h('section', { className: 'rb-card rb-pilot-gate', 'data-pilot-gate': 'plan' },
        h('h3', { className: 'rb-section-title' }, t('pilot.gate.plan')),
        h('p', { className: 'rb-caption' }, t('pilot.gate.revision', { number: latest.number })),
        h(PilotDisclosure, { label: t(specLines === 1 ? 'pilot.gate.showSpecOne' : 'pilot.gate.showSpec', { count: specLines }), open: showSpec, onToggle: () => setShowSpec(value => !value) }),
        showSpec ? h('pre', { className: 'rb-pre rb-pilot-doc' }, String(latest.spec ?? '')) : null,
        h(PilotDisclosure, { label: t(outlineLines === 1 ? 'pilot.gate.showPlanOne' : 'pilot.gate.showPlan', { count: outlineLines }), open: showOutline, onToggle: () => setShowOutline(value => !value) }),
        showOutline ? h('pre', { className: 'rb-pre rb-pilot-doc' }, String(latest[PILOT_GATE_PLAN] ?? '')) : null,
        previous === null ? null : h('div', { className: 'rb-pilot-diffs' },
          h('h4', { className: 'rb-pilot-changes-title' }, t('pilot.gate.changesSince', { number: previous.number })),
          (specChanges?.length ?? 1) + (changes?.length ?? 1) === 0 ? h('p', { className: 'rb-caption' }, t('pilot.gate.noDiff')) : null,
          // A rewrite too large to diff is said so plainly; the document stays one click away.
          specChanges === null ? h('p', { className: 'rb-caption', 'data-pilot-diff-too-large': 'spec' }, t('pilot.gate.diffTooLarge', { label: t('pilot.gate.specTitle') }))
            : specChanges.map(hunk => block(t('pilot.gate.specTitle'), hunk)),
          changes === null ? h('p', { className: 'rb-caption', 'data-pilot-diff-too-large': 'plan' }, t('pilot.gate.diffTooLarge', { label: t('pilot.gate.planTitle') }))
            : changes.map(hunk => block(t('pilot.gate.planTitle'), hunk))),
        h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.gate.changesPlaceholder')),
          h('textarea', {
            className: 'rb-pilot-textarea', rows: 2, value: reason,
            onChange: event => setReason(String(event?.target?.value ?? '')),
          })),
        pilotFooter(h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-pilot-approve': pilot.id, onClick: () => decide('approve') },
            t('pilot.gate.approve')),
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || reason.trim() === '', 'data-pilot-changes': pilot.id,
            onClick: () => decide('changes'),
          }, t('pilot.gate.changes'))), footer))
    }

    /** The final review: what was reviewed, what QA found, and the merge consent. */
    function PilotReviewGate({ pilot, project, busy, busyAction, onAction, footer, t }) {
      const [reason, setReason] = useState('')
      const [showDetail, setShowDetail] = useState(false)
      // What the human opened and therefore saw: the token, branch and worktree
      // at that moment. A board update between opening and confirming must not
      // swap in a newer consent, so the snapshot is compared on every render.
      const [pending, setPending] = useState(null)
      const mergeButton = useRef(null)
      const confirmButton = useRef(null)
      const hadPending = useRef(false)
      const review = Array.isArray(pilot.reviews) ? pilot.reviews.at(-1) : null
      const run = Array.isArray(pilot.qaRuns) ? pilot.qaRuns.at(-1) : null
      const reports = Array.isArray(run?.reportIds) ? run.reportIds : []
      const decide = (decision, extra = {}) => onAction.run('decide', pilot.id, { gate: PILOT_GATE_REVIEW, decision, ...extra })
      const visible = {
        id: pilot.id, phase: pilot.phase, token: pilot.confirmation,
        branch: String(pilot.branch ?? ''), base: String(project?.baseBranch ?? 'main'),
        worktree: String(pilot.worktree ?? ''), count: Array.isArray(pilot.taskIds) ? pilot.taskIds.length : 0,
        commit: String(run?.commit ?? review?.commit ?? ''), command: String(project?.verifyCommand ?? ''),
      }
      const stale = pending !== null && Object.keys(visible).some(key => pending[key] !== visible[key])
      const hasToken = typeof visible.token === 'string' && visible.token.length > 0
      const openConsent = () => { if (!busy && hasToken) setPending(visible) }
      useEffect(() => {
        if (pending !== null) {
          hadPending.current = true
          mergeButton.current?.focus?.()
        } else if (hadPending.current) {
          hadPending.current = false
          confirmButton.current?.focus?.()
        }
      }, [pending])
      const merge = () => {
        if (busy || stale || pending === null || !hasToken) return
        decide('approve', { confirmation: pending.token })
      }
      return h('section', { className: 'rb-card rb-pilot-gate', 'data-pilot-gate': 'review' },
        h('h3', { className: 'rb-section-title' }, t('pilot.gate.review')),
        review === null ? null : h('p', { className: 'rb-caption' }, t('pilot.gate.reviewCode', { verdict: review.verdict, commit: String(review.commit).slice(0, 7) })),
        run === null ? null : h('p', { className: 'rb-caption' }, t('pilot.gate.reviewQa', { verdict: run.verdict, commit: String(run.commit).slice(0, 7) })),
        h(PilotDisclosure, {
          label: t(reports.length === 1 ? 'pilot.gate.showDetailOne' : 'pilot.gate.showDetail', { count: reports.length }), open: showDetail, onToggle: () => setShowDetail(value => !value),
        }),
        showDetail ? h('div', { className: 'rb-pilot-detail' },
          review !== null && Array.isArray(review.deferredMinors) && review.deferredMinors.length > 0
            ? h('p', { className: 'rb-caption' }, t('pilot.gate.reviewMinor', { text: review.deferredMinors.join('; ') }))
            : null,
          reports.length === 0
            ? h('p', { className: 'rb-caption' }, t('pilot.gate.noReports'))
            : h('p', { className: 'rb-caption rb-mono' }, t('pilot.gate.reviewQaReports', { ids: reports.join(', ') }))) : null,
        pending === null ? null : h('div', { className: 'rb-pilot-confirm', role: 'group', 'aria-live': 'polite' },
              h('p', { className: 'rb-caption' }, t('pilot.gate.confirmTitle')),
               stale ? h('p', { className: 'rb-notice rb-notice-error', role: 'alert', 'data-pilot-stale': pilot.id }, t('pilot.gate.stale')) : null,
               h('p', null, t(pending.count === 1 ? 'pilot.gate.confirmOne' : 'pilot.gate.confirm', pending)),
               pending.commit === '' ? null : h('p', { className: 'rb-caption rb-mono' }, t('pilot.gate.testedCommit', { commit: pending.commit })),
               pending.command === '' ? null : h('p', { className: 'rb-caption rb-mono' }, t('pilot.gate.verifyCommand', { command: pending.command }))),
        h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.gate.changesPlaceholder')),
          h('textarea', { className: 'rb-pilot-textarea', rows: 2, value: reason, onChange: event => setReason(String(event?.target?.value ?? '')) })),
        pilotFooter(h('div', { className: 'rb-row rb-wrap' },
          pending === null && !hasToken ? h('p', { className: 'rb-caption', role: 'status' }, t('pilot.gate.noToken')) : null,
          pending === null
            ? h('button', { type: 'button', ref: confirmButton, className: 'rb-btn rb-btn-primary', disabled: busy || !hasToken, 'data-pilot-confirm': pilot.id, onClick: openConsent },
                h(Glyph, { name: 'check', size: 12 }), t('pilot.gate.merge'))
            : h('button', {
                type: 'button', ref: mergeButton, className: 'rb-btn rb-btn-primary', 'data-pilot-merge': pilot.id,
                disabled: busy || stale, onClick: merge,
              }, busyAction === 'decide' ? t('pilot.gate.merging') : t('pilot.gate.merge')),
          pending === null ? null : h('button', { type: 'button', className: 'rb-btn', onClick: () => setPending(null) }, t('pilot.gate.mergeCancel')),
          pending === null ? h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || reason.trim() === '',
            onClick: () => decide('changes', { text: reason.trim() }),
          }, t('pilot.gate.changes')) : null), footer))
    }

    /** Which gate card a pilot needs, if any. */
    function PilotGate({ pilot, project, busy, busyAction, onAction, footer, t }) {
      if (pilot.phase === 'asking') return h(PilotQuestionGate, { pilot, busy, onAction, footer, t })
      if (pilot.phase === 'awaiting_approval') return h(PilotPlanGate, { pilot, busy, onAction, footer, t })
      if (pilot.phase === 'awaiting_review') return h(PilotReviewGate, { pilot, project, busy, busyAction, onAction, footer, t })
      return null
    }

    /** The drawer reports status; only Roadmap settings can change it. */
    function PilotSkillsPanel({ projectId, skills, error = null, onOpenSettings, t }) {
      const tone = skills == null ? null : (skills.missing?.length ?? 0) > 0 ? 'warn' : 'ok'
      return h('div', { className: 'rb-row rb-wrap rb-pilot-skills-summary', 'data-pilot-skills-summary': projectId },
        tone === null ? null : h('span', { className: `rb-pilot-dot rb-pilot-dot-${tone}`, 'aria-hidden': 'true' }),
        h('span', { className: 'rb-caption' }, skills === null && error !== null ? t('pilot.skills.error') : t('pilot.skills.summary', {
          status: pilotSkillsStatusText(skills, t),
          mode: skills == null ? '' : ` · ${t(skills.enabled ? 'pilot.skills.enabled' : 'pilot.skills.disabled')}`,
        })),
        typeof onOpenSettings !== 'function' ? null : h('button', {
          type: 'button', className: 'rb-btn rb-btn-link', 'aria-label': t('kanban.settings'), onClick: onOpenSettings,
        }, t('pilot.skills.settings')))
    }

    /** The milestone to pilot, with its branch and open work. */
    function PilotStartDialog({ view, projectId, pilots, busy, error, onStart, onClose, t }) {
      const milestones = validMilestones(view).filter(milestone => pilotableMilestone(milestone, pilots))
      const [picked, setPicked] = useState(null)
      const chosen = milestones.find(milestone => milestone.id === picked) ?? milestones[0] ?? null
      const dialog = useRef(null)
      useEffect(() => {
        const node = dialog.current
        if (!node) return undefined
        const previousFocus = node.ownerDocument.activeElement
        if (!node.open) node.showModal?.()
        return () => { if (node.open) node.close?.(); if (previousFocus?.isConnected) previousFocus.focus() }
      }, [])
      return h('dialog', {
        ref: dialog, id: 'pilot-start-dialog', className: 'rb-card rb-pilot-start', 'aria-modal': 'true',
        'aria-labelledby': 'pilot-start-title', 'data-pilot-start': projectId,
        onCancel: event => { event.preventDefault(); onClose?.() },
        onKeyDown: event => { event.stopPropagation() },
      },
        h('h3', { id: 'pilot-start-title', className: 'rb-section-title' }, t('pilot.title')),
        milestones.length === 0
          ? h('p', { className: 'rb-notice' }, t('pilot.dialog.none'))
          : h('div', null,
              h('label', { className: 'rb-pilot-field' },
                h('span', { className: 'rb-caption' }, t('pilot.dialog.choose')),
                h('select', {
                  className: 'rb-select', value: chosen?.id ?? '', disabled: busy, autoFocus: true, 'aria-label': t('pilot.dialog.choose'),
                  onChange: event => setPicked(String(event?.target?.value ?? '')),
                }, milestones.map(milestone => h('option', { key: milestone.id, value: milestone.id },
                  t('pilot.dialog.title', { id: milestone.id, title: String(milestone.title ?? '') }))))),
              h('p', { className: 'rb-caption' }, t('pilot.dialog.branch', { branch: pilotBranchName(chosen.id, chosen.title) })),
              h('p', { className: 'rb-caption' }, t(chosen.tasks.filter(task => task.status !== 'done').length === 1
                ? 'pilot.dialog.openTaskOne' : 'pilot.dialog.openTasks', {
                count: chosen.tasks.filter(task => task.status !== 'done').length,
              })),
               h('div', { className: 'rb-row rb-wrap' },
                h('button', {
                  type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-pilot-start-confirm': chosen.id,
                  onClick: () => onStart(chosen.id),
                 }, busy ? t('pilot.dialog.starting') : t('pilot.dialog.start')))),
        busy ? h('p', { className: 'rb-caption', role: 'status' }, t('pilot.dialog.starting')) : null,
        h('button', { type: 'button', className: 'rb-btn', onClick: onClose }, t('pilot.dialog.close')),
        h(ErrorLine, { error, t }))
    }

    /**
     * Everything the pilot feature shows on the board: the start control, the
     * panel of running pilots, the gate the human must answer, and the
     * Superpowers status. Mounted as a right-hand drawer on the full board,
     * reading the project's pilots and refreshing the board after a merge.
     */
    function PilotBoardSection({ view, projectId, store, compact = false, t, openChat, openSession, onClose,
      pilotData, selectedPilotId, onSelectPilot, openStart, onOpenStart, onCloseStart, onOpenSettings }) {
      const { pilots = [], roster = null, skills, error, skillsError, loading, refresh } = pilotData ?? {}
      const [busyAction, setBusyAction] = useState(null)
      const [actionError, setActionError] = useState(null)
      const [footer, setFooter] = useState(null)
      const actionLock = useRef(false)
      const panelRef = useRef(null)
      const closeButton = useRef(null)
      const startsOpen = useRef(openStart)
      const project = view?.project ?? {}
      const working = busyAction !== null
      const after = useCallback(() => {
        if (store != null && projectId != null) reloadProject(store, projectId).catch(() => {})
        return refresh?.()
      }, [refresh, store, projectId])
      async function perform(action, requestAction, success = after) {
        if (actionLock.current) return
        actionLock.current = true
        setBusyAction(action)
        setActionError(null)
        try { await success(await requestAction()) }
        catch (failure) { setActionError(failure) }
        finally { actionLock.current = false; setBusyAction(null) }
      }
      const onAction = {
        openChat,
        openSession,
        run(action, pilotId, body) {
          return perform(action, () => action === 'pause' ? pilotRequests.pause(pilotId)
            : action === 'resume' ? pilotRequests.resume(pilotId)
              : action === 'abort' ? pilotRequests.abort(pilotId)
                : action === 'answer' ? pilotRequests.answer(pilotId, body?.text ?? '')
                  : pilotRequests.decide(pilotId, body))
        },
      }
      const start = milestoneId => perform('start', () => pilotRequests.start(projectId, milestoneId), result => {
        onCloseStart?.()
        // Opened through ▾: once a pilot starts, its gate may take focus as usual.
        startsOpen.current = false
        if (result?.pilot?.id) onSelectPilot?.(result.pilot.id)
        const sessionId = result?.pilot?.sessionId
        if (typeof sessionId === 'string') {
          if (typeof openSession === 'function') openSession(sessionId)
          else if (typeof openChat === 'function') openChat(sessionId)
        }
        return after()
      })
      const active = pilots.filter(pilot => !['done', 'aborted'].includes(pilot.phase))
      const selected = pilots.find(pilot => pilot.id === selectedPilotId) ?? active[0] ?? null
      useEffect(() => { if (selected === null) setFooter(null) }, [selected?.id])
      // Opening the panel, or selecting another pilot, lands on the gate (or its
      // answer box); the close button is the first stop when there is nothing to
      // act on. A poll that only changes the step never moves focus; a pilot that
      // first appears (just started) does.
      const focused = useRef(null)
      useEffect(() => {
        if (startsOpen.current) return
        const id = selected?.id ?? null
        const root = panelRef.current
        const focusLost = pilotFocusLost(globalThis.document?.activeElement)
        // The gate actions start inline and move into the footer portal once its
        // node exists: refocus that once, after the move, and never again for
        // this pilot (a footer that unmounts on a poll must not pull focus).
        if (pilotKeepFocus(focused.current, { id, withFooter: footer !== null, focusLost })) return
        // Wait for a footer only when this step renders one; otherwise a poll that
        // later mounts it (a failed merge back to implementing) would pull focus.
        focused.current = { id, withFooter: footer !== null || PILOT_FOOTLESS_STEPS.includes(selected?.phase) }
        const ctas = root?.querySelectorAll?.('[data-pilot-confirm], [data-pilot-approve], [data-pilot-action="resume"]') ?? []
        const target = [...ctas].find(node => !node.disabled && node.getAttribute?.('aria-disabled') !== 'true')
          ?? root?.querySelector?.('[data-pilot-gate] textarea')
        ;(target ?? closeButton.current)?.focus?.()
      }, [selected?.id, footer])
      return h('aside', {
        className: `rb-pilot-panel${compact ? ' rb-pilot-panel-compact' : ''}`, 'data-pilot-panel': projectId ?? '',
        id: `pilot-panel-${projectId}`, role: 'dialog', 'aria-modal': 'false', 'aria-label': t('pilot.title'), ref: panelRef,
        onKeyDown: event => {
          // A typed draft survives the first Escape: it closes only when the
          // field is empty or focus is outside an editor.
          const editing = event.target?.tagName === 'TEXTAREA' && String(event.target.value ?? '').trim() !== ''
          if (event.key === 'Escape' && !event.defaultPrevented && !openStart && !editing) { event.stopPropagation(); onClose?.() }
        },
      },
      h('header', { className: 'rb-pilot-panelhead' },
        // The mockup heads the drawer with the pilot itself: "M14 Milestone pilot".
        ...(selected === null
          ? [h('h3', { key: 'title', className: 'rb-section-title' }, t('pilot.title'))]
          // The id sits inside the heading, so its accessible name is "M14 Milestone pilot".
          : [h('h3', { key: 'title', className: 'rb-pilot-title rb-pilot-headtitle', title: String(selected.milestoneTitle ?? '') },
            h('span', { className: 'rb-kb-tag' }, selected.milestoneId),
            h('span', { className: 'rb-kb-ellipsis' }, String(selected.milestoneTitle ?? '') || t('pilot.title')))]),
        h('span', { className: 'rb-grow' }),
        onOpenStart && (selected === null || compact) ? h('button', {
          type: 'button', className: 'rb-btn', disabled: projectId == null || working, 'data-pilot-milestones': '',
          'aria-expanded': Boolean(openStart), onClick: () => { setActionError(null); onOpenStart() },
        }, t('pilot.start')) : null,
        typeof onClose === 'function' ? h('button', {
          ref: closeButton, type: 'button', className: 'rb-btn rb-btn-icon', 'aria-label': t('pilot.close'), title: t('pilot.close'), onClick: onClose,
        }, h(Glyph, { name: 'x', size: 14 })) : null),

      openStart ? h(PilotStartDialog, { view, projectId, pilots, busy: working, error: actionError, onStart: start, onClose: () => { startsOpen.current = false; onCloseStart?.() }, t }) : null,
      h('div', { className: 'rb-pilot-panelbody' },
        active.length > 1 || (active.length > 0 && selected !== null && !active.includes(selected)) ? h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.pickRun')),
          h('select', { className: 'rb-select', value: selected?.id ?? '', disabled: working, onChange: event => { setActionError(null); onSelectPilot?.(event.target.value) } },
            (active.includes(selected) ? active : [selected, ...active]).map(pilot => h('option', { key: pilot.id, value: pilot.id },
              `${pilot.milestoneId} · ${pilot.milestoneTitle ?? ''}`)))) : null,
        loading && pilots.length === 0 ? h('p', { className: 'rb-notice' }, t('pilot.loading')) : null,
        selected === null && !loading ? h('p', { className: 'rb-caption' }, t('pilot.empty')) : null,
        selected === null ? null : h(PilotStrip, { key: selected.id, pilot: selected, t }),
        h(PilotSkillsPanel, { projectId, skills, error: skillsError, onOpenSettings, t }),
        h(PilotAgentsLine, { roster, onOpenSettings, t }),
        selected === null ? null : h(PilotGate, { key: `${selected.id}:${selected.phase}`, pilot: selected, project, busy: working, busyAction, onAction, footer, t }),
        h(ErrorLine, { error: (!openStart && actionError) || error, t })),
      selected === null || PILOT_FOOTLESS_STEPS.includes(selected.phase) ? null : h('footer', { className: 'rb-pilot-panelfoot' },
        h('div', { ref: setFooter, className: 'rb-pilot-footactions' }),
        h(PilotRunActions, { key: selected.id, pilot: selected, busyAction, onAction, t })))
    }
