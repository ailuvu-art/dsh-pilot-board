    /* ── pure helpers ─────────────────────────────────────────────────────── */

    /** Every task by ID (with its milestone), then the removed ones. */
    function taskIndex(view) {
      const index = new Map()
      if (view === null || typeof view !== 'object') return index
      for (const milestone of Array.isArray(view.milestones) ? view.milestones : []) {
        for (const task of Array.isArray(milestone?.tasks) ? milestone.tasks : []) {
          if (task !== null && typeof task === 'object' && typeof task.id === 'string') {
            index.set(task.id, { ...task, milestoneId: milestone.id ?? null, milestoneTitle: milestone.title ?? null })
          }
        }
      }
      for (const task of Array.isArray(view.removedTasks) ? view.removedTasks : []) {
        if (task !== null && typeof task === 'object' && typeof task.id === 'string' && !index.has(task.id)) {
          index.set(task.id, { ...task, milestoneId: null, milestoneTitle: null, removed: true })
        }
      }
      return index
    }

    /**
     * The roadmap task this Session holds an open claim on (in progress,
     * blocked or in review), or null. Milestone tasks only, as the Host counts
     * it: removed tasks do not hold the Session's one claim.
     */
    function ownTaskOf(view, sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return null
      for (const milestone of validMilestones(view)) {
        for (const task of Array.isArray(milestone.tasks) ? milestone.tasks : []) {
          if (task?.claim?.sessionId === sessionId && ['in_progress', 'blocked', 'review'].includes(task.status)) return String(task.id)
        }
      }
      return null
    }

    /**
     * Whether Claim here applies to the rendered store, and what this Session
     * already holds. Claim here binds the sidebar Session, so it is offered only
     * on that Session's own project (its store, or a picked store of the same
     * project); the held claim is read from the Session store's view.
     */
    function claimScope(sessionStore, store, sessionId) {
      if (sessionStore === null || sessionStore === undefined || typeof sessionId !== 'string' || sessionId === '') {
        return { allowed: false, ownTaskId: null }
      }
      const ownProject = sessionStore.snapshot?.projectId ?? null
      const allowed = store === sessionStore || (ownProject !== null && store?.snapshot?.projectId === ownProject)
      return { allowed, ownTaskId: ownTaskOf(sessionStore.snapshot?.view, sessionId) }
    }

    /** The notice after a successful start: kickoff delivered or not. */
    function startNotice(t, id, result) {
      if (result?.kickoff?.ok === false) return t('task.kickoffFailed', { code: String(result.kickoff.code ?? 'error') })
      return t('task.started', { id, session: shortSession(typeof result?.sessionId === 'string' ? result.sessionId : '') })
    }

    /** Well-formed milestones, dropped ones included: an object with a string id. For claim and task lookups. */
    function validMilestones(view) {
      return (Array.isArray(view?.milestones) ? view.milestones : []).filter(milestone => (
        milestone !== null && typeof milestone === 'object' && typeof milestone.id === 'string' && milestone.id !== ''
      ))
    }

    /** Valid milestones that are not dropped: chips, progress and the milestone filter. */
    function usableMilestones(view) {
      return validMilestones(view).filter(milestone => milestone.dropped === null || milestone.dropped === undefined)
    }

    /** Milestone id + title in file order, for the timeline filter. */
    function milestoneChoices(view) {
      return usableMilestones(view).map(milestone => ({ id: milestone.id, title: String(milestone.title ?? '') }))
    }

    /** Header bar: every milestone's done ÷ every task. */
    function overallProgress(view) {
      let done = 0
      let total = 0
      for (const milestone of usableMilestones(view)) {
        done += Number(milestone?.progress?.done ?? 0)
        total += Number(milestone?.progress?.total ?? 0)
      }
      return { done, total, percent: total === 0 ? 0 : Math.round((done / total) * 100) }
    }

    /** Status counts of one milestone's tasks. */
    function statusCounts(tasks) {
      const counts = { todo: 0, in_progress: 0, blocked: 0, review: 0, done: 0 }
      for (const task of Array.isArray(tasks) ? tasks : []) {
        if (task !== null && typeof task === 'object' && Object.prototype.hasOwnProperty.call(counts, task.status)) {
          counts[task.status] += 1
        }
      }
      return counts
    }

    /** `a1b2c3d4e5f6…` → `a1b2c3d`. */
    function shortCommit(commit) {
      return typeof commit === 'string' && commit !== '' ? commit.slice(0, 7) : null
    }

    /** A session id long enough to hurt the card is shortened for the link text. */
    function shortSession(sessionId) {
      if (typeof sessionId !== 'string') return ''
      return sessionId.length > 20 ? `${sessionId.slice(0, 8)}…${sessionId.slice(-4)}` : sessionId
    }

    /** `relativeTime(at, now, t)` → copy already rendered ("12m ago"). */
    function relativeTime(at, now, t) {
      if (typeof at !== 'number' || !Number.isFinite(at)) return ''
      const seconds = Math.max(0, Math.round((now - at) / 1000))
      if (seconds < 45) return t('time.now')
      const minutes = Math.round(seconds / 60)
      if (minutes < 60) return t('time.minutes', { count: minutes })
      const hours = Math.round(minutes / 60)
      if (hours < 24) return t('time.hours', { count: hours })
      const days = Math.round(hours / 24)
      if (days < 14) return t('time.days', { count: days })
      try {
        return t('time.date', { date: new Date(at).toLocaleDateString() })
      } catch {
        return t('time.days', { count: days })
      }
    }

    /** The wall clock of one event, in the browser's zone. */
    function clockTime(at) {
      const value = Number(at)
      if (!Number.isFinite(value)) return ''
      try {
        return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      } catch {
        return ''
      }
    }

    /**
     * Markdown → plain text. Descriptions keep their line breaks and words;
     * heading markers, emphasis, code fences/spans, link targets, quote marks
     * and block markers lose their syntax. No renderer, no innerHTML.
     * @param {unknown} source
     */
    function plainText(source) {
      if (typeof source !== 'string' || source.trim() === '') return ''
      return source
        .replace(/\r\n?/g, '\n')
        .replace(/^\s{0,3}#{1,6}\s+/gm, '')
        .replace(/^\s{0,3}(?:>\s*)+/gm, '')
        .replace(/^\s*```[^\n]*$/gm, '')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/`+([^`]*)`+/g, '$1')
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/(^|[^*\w])\*(?!\s)([^*]+?)\*/g, '$1$2')
        .replace(/(^|[^_\w])_(?!\s)([^_]+?)_/g, '$1$2')
        .replace(/^\s*[-*+]\s+/gm, '• ')
        .replace(/^\s*(\d+)[.)]\s+/gm, '$1. ')
        .replace(/^\s*(?:[-*_]\s*){3,}$/gm, '')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    }

    /** TaskView timeline is newest LAST; the card reads newest first. */
    function timelineOfTask(task) {
      const list = Array.isArray(task?.timeline) ? task.timeline : []
      return [...list].reverse()
    }

    /** Every event on the board, newest first, optionally one milestone. */
    function projectTimeline(index, milestoneId) {
      const rows = []
      for (const task of index.values()) {
        if (milestoneId !== null && milestoneId !== '' && task.milestoneId !== milestoneId) continue
        for (const event of Array.isArray(task.timeline) ? task.timeline : []) {
          if (event !== null && typeof event === 'object') rows.push({ event, task })
        }
      }
      rows.sort((a, b) => {
        const delta = Number(b.event.at ?? 0) - Number(a.event.at ?? 0)
        return delta !== 0 ? delta : Number(b.event.seq ?? 0) - Number(a.event.seq ?? 0)
      })
      return rows
    }

    /** A task's "updated" stamp: its newest event, else its claim time. */
    function updatedAtOf(task) {
      const timeline = Array.isArray(task?.timeline) ? task.timeline : []
      const last = timeline[timeline.length - 1]
      if (last !== undefined && typeof last.at === 'number') return last.at
      if (typeof task?.claim?.at === 'number') return task.claim.at
      return undefined
    }

    /** Release / Reopen are allowed by the state, per SPEC §5. */
    const ACTIONS_FOR = {
      todo: [],
      in_progress: ['release'],
      blocked: ['release'],
      review: ['release'],
      done: ['reopen'],
    }

    /** The kinds an actions menu offers for one task. */
    function actionsAllowed(status) {
      return ACTIONS_FOR[status] ?? []
    }

    /** Backoff for the stream: 1s, 2s, 4s … capped at 30s. */
    const RECONNECT_MIN_MS = 1000
    const RECONNECT_MAX_MS = 30_000
    const backoffDelay = (attempt) => Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * (2 ** Math.max(0, attempt)))

