    /* ── Shared main and compact Kanban board ─────────────────────────────── */

    /**
     * Column ids in board order; also the copy keys `kanban.column.*` /
     * `kanban.hint.*` and the CSS tone classes `rb-kb-c-*`. Columns are derived
     * from the BoardView alone (docs/superpowers/specs/2026-11-29-kanban-board-design.md):
     *  - locked  — `todo` that cannot start: a dependency is not `done` (or,
     *              defensively, a `todo` that already carries a claim);
     *  - ready   — `todo`, no claim, every dependency `done`;
     *  - running — `in_progress` or `blocked` (blocked cards carry a flag);
     *  - review  — `review`;
     *  - done    — `done` (the column is collapsed by default).
     * An unknown status is shown as locked rather than dropped.
     */
    const KANBAN_COLUMNS = ['locked', 'ready', 'running', 'review', 'done']
    /** Milestone colours: a fixed token palette (CSS `rb-kb-m0`…), indexed by milestone order. */
    const MILESTONE_SWATCHES = 8
    /** The main-panel id: the `main` slot key and the `sidebar.panellist` entry id. */
    const PANEL_ID = 'dsh-roadmap-board'
    /** The project the panel showed last, per browser. */
    const KANBAN_PROJECT_KEY = 'dsh-roadmap-board.kanban.project'

    /** The palette class of the milestone at `position` in file order. */
    const milestoneSwatch = (position) => `rb-kb-m${((Math.trunc(Number(position) || 0) % MILESTONE_SWATCHES) + MILESTONE_SWATCHES) % MILESTONE_SWATCHES}`

    /** The dependency ids of `task` that are not `done` (an unknown id is not done). */
    function waitingOn(task, index) {
      const depends = Array.isArray(task?.depends) ? task.depends.filter(id => typeof id === 'string' && id !== '') : []
      return depends.filter(id => !(index instanceof Map) || index.get(id)?.status !== 'done')
    }

    /** The Kanban column of one task, per the design's rules (see {@link KANBAN_COLUMNS}). */
    function kanbanColumn(task, index) {
      const status = task?.status
      if (status === 'done') return 'done'
      if (status === 'review') return 'review'
      if (status === 'in_progress' || status === 'blocked') return 'running'
      if (status === 'todo') {
        const unclaimed = task.claim === null || task.claim === undefined
        return unclaimed && waitingOn(task, index).length === 0 ? 'ready' : 'locked'
      }
      return 'locked'
    }

    /** Search: the needle (already lower case) in the task id or title. */
    function matchesQuery(task, needle) {
      if (needle === '') return true
      return `${String(task?.id ?? '')}\n${String(task?.title ?? '')}`.toLowerCase().includes(needle)
    }

    /** Filters affect visible cards, not chips, progress or unfiltered totals. Lane totals exclude pilot tasks; board-wide counts include them.
     * @param {any} view
     * @param {{ query?: string, hidden?: Iterable<string>, pilotRuns?: { milestoneId: string, phase: string }[] }} [filters]
     */
    function kanbanModel(view, { query = '', hidden = [], pilotRuns = [] } = {}) {
      const index = taskIndex(view)
      const hiddenSet = new Set(hidden)
      const needle = String(query ?? '').trim().toLowerCase()
      const columns = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, []]))
      const totals = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, 0]))
      const chips = []
      const cards = new Map()
      let shown = 0
      let total = 0
      const progress = { done: 0, total: 0 }
      const pilotByMilestone = new Map(pilotRuns.filter(p => !['done', 'aborted'].includes(p.phase)).map(p => [p.milestoneId, p.phase]))
      const pilotGroups = []
      // A dropped milestone has no chip; its in-flight tasks (anything not `dropped`) stay as cards.
      validMilestones(view).forEach((milestone, position) => {
        const dropped = milestone.dropped !== null && milestone.dropped !== undefined
        const tasks = (Array.isArray(milestone.tasks) ? milestone.tasks : [])
          .filter(task => task !== null && typeof task === 'object' && typeof task.id === 'string' && task.id !== '')
          .filter(task => !dropped || task.status !== 'dropped')
        const swatch = milestoneSwatch(position)
        const pilotGroup = !dropped && pilotByMilestone.has(milestone.id) ? { id: milestone.id, title: String(milestone.title ?? ''), phase: pilotByMilestone.get(milestone.id), done: tasks.filter(task => task.status === 'done').length, total: tasks.length, cards: [] } : null
        if (!dropped) chips.push({
          id: milestone.id, title: String(milestone.title ?? ''), swatch,
          done: tasks.filter(task => task.status === 'done').length, total: tasks.length,
          hidden: hiddenSet.has(milestone.id),
        })
        if (!dropped) {
          progress.total += tasks.length
          progress.done += tasks.filter(task => task.status === 'done').length
        }
        for (const task of tasks) {
          const column = kanbanColumn(task, index)
          if (pilotGroup === null) totals[column] += 1
          total += 1
          const card = {
            task, column, swatch, milestoneId: milestone.id, milestoneTitle: String(milestone.title ?? ''),
            flags: {
              blocked: task.status === 'blocked',
              waiting: column === 'locked' ? waitingOn(task, index) : [],
              droppedDeps: (Array.isArray(task.depends) ? task.depends : []).filter(id => index.get(id)?.status === 'dropped'),
            },
          }
          cards.set(task.id, card)
          if ((!dropped && hiddenSet.has(milestone.id)) || !matchesQuery(task, needle)) continue
          shown += 1
          const destination = pilotGroup?.cards ?? columns[column]
          destination.push(card)
        }
        if (pilotGroup?.cards.length) pilotGroups.push(pilotGroup)
      })
      return { index, columns, totals, chips, cards, shown, total, progress, pilotGroups }
    }

    /** The project to show: the remembered one while it is still known, else the first. */
    function pickProject(projects, remembered) {
      const list = Array.isArray(projects) ? projects : []
      if (typeof remembered === 'string' && list.some(project => project.projectId === remembered)) return remembered
      return list[0]?.projectId ?? null
    }

    function rememberedProject() {
      try {
        const value = globalThis.localStorage?.getItem(KANBAN_PROJECT_KEY)
        return typeof value === 'string' && value !== '' ? value : null
      } catch {
        return null
      }
    }

    function rememberProject(projectId) {
      try {
        globalThis.localStorage?.setItem(KANBAN_PROJECT_KEY, projectId)
      } catch {
        // Private mode or a full quota: the pick holds for this page only.
      }
    }

    /** A keystroke typed into a field is not a board shortcut. */
    function isEditable(target) {
      if (target === null || typeof target !== 'object') return false
      if (target.isContentEditable === true) return true
      const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : ''
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
    }

    /**
     * What one document keystroke does on the Kanban panel:
     *  - `close` — Escape with the drawer open and focus outside a field;
     *  - `blur`  — Escape inside a field of the open drawer (the first Escape
     *              leaves the field, so typed text is never thrown away);
     *  - `search` — `/` outside a field, without modifiers;
     *  - null — anything else, an IME composition, or a key a field already handled.
     */
    function kanbanKeyAction(event, { selected = null } = {}) {
      if (event === null || typeof event !== 'object' || event.isComposing === true || event.keyCode === 229) return null
      if (event.defaultPrevented === true) return null
      if (event.key === 'Escape') {
        if (selected === null || selected === undefined) return null
        return isEditable(event.target) ? 'blur' : 'close'
      }
      if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !isEditable(event.target)) return 'search'
      return null
    }

    /** Two letters of a claimant id for its avatar. */
    const avatarText = sessionId => String(sessionId ?? '').replace(/^session-/, '').replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase() || '··'

    /** Stroke glyphs (24×24, currentColor), shape first: status is never colour alone. */
    const GLYPHS = {
      lock: ['M7 11V7a5 5 0 0 1 10 0v4', 'M5 11h14v10H5z'],
      play: ['M7 4l13 8-13 8z'],
      run: ['M21 12a9 9 0 1 1-3-6.7L21 8', 'M21 3v5h-5'],
      flag: ['M5 3v18', 'M5 4h13l-2.5 4 2.5 4H5'], chevronDown: ['M6 9l6 6 6-6'],
      eye: ['M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'],
      check: ['M20 6L9 17l-5-5'],
      msg: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
      // A round speech bubble: the Chat action, distinct from `msg` (open questions).
      chat: ['M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z'],
      doc: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z', 'M14 3v6h6'],
      plus: ['M12 5v14', 'M5 12h14'],
      ban: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M5.7 5.7l12.6 12.6'],
      x: ['M18 6L6 18', 'M6 6l12 12'],
      search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M21 21l-4.3-4.3'],
      chevron: ['M9 6l6 6-6 6'],
      alert: ['M12 3l10 18H2z', 'M12 10v5', 'M12 18h.01'],
      // Toolbar: a funnel (Filter), two chasing arrows (Reload, unlike `run`'s one), gear (Settings), outward corners (Open full board).
      filter: ['M3 4h18l-7 8.5V19l-4 2v-8.5z'],
      refresh: ['M20.5 9A8.5 8.5 0 0 0 5.6 6.1L3 8.5', 'M3 3.5v5h5', 'M3.5 15a8.5 8.5 0 0 0 14.9 2.9L21 15.5', 'M21 20.5v-5h-5'],
      settings: [
        'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
        'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
      ],
      expand: ['M14 3h7v7', 'M21 3l-7 7', 'M10 21H3v-7', 'M3 21l7-7'],
      // Two people: Subagent configuration (M7.2).
      agents: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
    }
    const COLUMN_GLYPH = { locked: 'lock', ready: 'play', running: 'run', review: 'eye', done: 'check' }

    function Glyph({ name, size = 14 }) {
      return h('svg', {
        className: 'rb-kb-glyph', width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false',
      }, (GLYPHS[name] ?? []).map((d, position) => h('path', { key: `p${position}`, d })))
    }

    /** The `sidebar.panellist` icon: a board of three columns. The sidebar owns the label. */
    function KanbanIcon({ size }) {
      const edge = Number(size) > 0 ? Number(size) : 16
      return h('svg', {
        width: edge, height: edge, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
      },
      h('rect', { x: 3, y: 3.5, width: 18, height: 17, rx: 2.5 }),
      h('path', { d: 'M9 3.5v17M15 3.5v17' }),
      h('path', { d: 'M5.3 7.5h1.4M11.3 7.5h1.4M17.3 7.5h1.4M11.3 11h1.4M17.3 11h1.4M17.3 14.5h1.4' }))
    }

    /** Blocked by its owner with the explicit human-input marker. */
    function needsInput(task) {
      return task?.status === 'blocked' && task.needsHumanInput === true
    }

    /**
     * "Needs your input" (spec 2026-11-30-embedded-task-chat): only for a task
     * its owner blocked with the explicit human-input marker, never inferred
     * from the reason. With a linked chat and `onChat` it is a button opening
     * that task's chat (default session); without a chat it stays a text badge
     * that says so, and never creates one. Nothing here clears the marker.
     */
    function inputBadge({ task, onChat, t, key, noChatKey = 'input.noChat' }) {
      if (!needsInput(task)) return null
      const id = String(task.id)
      const badge = [h(Glyph, { key: 'g', name: 'alert', size: 11 }), h('span', { key: 'l' }, t('input.badge'))]
      if (chatIdsOf(task).length > 0 && typeof onChat === 'function') {
        const stop = (event) => event?.stopPropagation?.()
        return h('button', {
          key, type: 'button', className: 'rb-btn rb-kb-input', 'data-kanban-input': id,
          'aria-label': t('input.open', { id }), title: t('input.open', { id }),
          onClick: (event) => {
            stop(event)
            onChat(id)
          },
          onKeyDown: stop,
        }, badge)
      }
      const noChat = chatIdsOf(task).length === 0
      return h('span', { key, className: 'rb-kb-flag rb-kb-input', 'data-kanban-input': id },
        badge, noChat ? h('span', { key: 'n', className: 'rb-kb-input-note' }, ` · ${t(noChatKey)}`) : null)
    }

    /** One card: milestone colour + id, two-line title, claimant, flags, one primary action. */
    function KanbanCard({ card, selected, busy, startingId, onOpen, onStart, onChat, t }) {
      const { task, column, flags, swatch } = card
      const title = String(task.title ?? '')
      const claimant = typeof task.claim?.sessionId === 'string' && task.claim.sessionId !== '' ? task.claim.sessionId : null
      const shownWaiting = flags.waiting.slice(0, 2).join(', ')
      const moreWaiting = flags.waiting.length - 2
      const stop = (event) => event?.stopPropagation?.()
      const flagNodes = []
      // Called, not mounted: the badge is plain markup with no state of its own.
      const input = inputBadge({ task, onChat, t, key: 'input' })
      if (input !== null) flagNodes.push(input)
      if (flags.blocked) {
        flagNodes.push(h('span', { key: 'b', className: 'rb-kb-flag rb-kb-flag-blocked' },
          h(Glyph, { name: 'ban', size: 11 }), t('kanban.flag.blocked')))
      }
      if (flags.waiting.length > 0) {
        flagNodes.push(h('span', {
          key: 'w', className: 'rb-kb-flag rb-kb-flag-waiting', title: t('kanban.flag.waiting', { ids: flags.waiting.join(', ') }),
        }, h(Glyph, { name: 'lock', size: 11 }),
        t('kanban.flag.waiting', { ids: moreWaiting > 0 ? `${shownWaiting} ${t('kanban.flag.more', { count: moreWaiting })}` : shownWaiting })))
      }
      if (flags.droppedDeps?.length > 0) {
        const label = t('dropped.dependency', { ids: flags.droppedDeps.join(', ') })
        flagNodes.push(h('span', { key: 'd', className: 'rb-kb-flag rb-kb-flag-dropped', title: label }, label))
      }
      let action = null
      if (column === 'ready' && typeof onStart === 'function') {
        action = h('button', {
          type: 'button', className: 'rb-btn', disabled: busy === true, title: t('task.startHint'),
          onClick: (event) => {
            stop(event)
            onStart(task.id)
          },
          onKeyDown: stop,
        }, h(Glyph, { name: 'play', size: 11 }), startingId === task.id ? t('task.starting') : t('task.start'))
      } else if (column === 'review') {
        action = h('button', {
          type: 'button', className: 'rb-btn rb-btn-primary',
          onClick: (event) => {
            stop(event)
            onOpen(task.id)
          },
          onKeyDown: stop,
        }, t('kanban.review'))
      }
      // Chat only for a task with a linked session: no session means no chat, never a new one.
      const chatIds = Array.isArray(task.chatSessionIds) ? task.chatSessionIds.filter(id => typeof id === 'string' && id !== '') : []
      const chat = chatIds.length === 0 || typeof onChat !== 'function' ? null : h('button', {
        type: 'button', className: 'rb-btn', 'data-kanban-chat': task.id,
        'aria-label': t('chat.open', { id: task.id }), title: t('chat.open', { id: task.id }),
        onClick: (event) => {
          stop(event)
          onChat(task.id)
        },
        onKeyDown: stop,
      }, h(Glyph, { name: 'chat', size: 11 }), t('chat.action'))
      return h('article', {
        className: `rb-kb-card ${swatch}${column === 'done' ? ' rb-kb-card-done' : ''}`,
        tabIndex: 0,
        'data-kanban-task': task.id,
        'aria-current': selected === true ? 'true' : undefined,
        'aria-label': t(needsInput(task) ? 'kanban.cardLabelInput' : 'kanban.cardLabel', { id: task.id, title, column: t(`kanban.column.${column}`) }),
        onClick: () => onOpen(task.id),
        onKeyDown: (event) => {
          if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
          event.preventDefault?.()
          onOpen(task.id)
        },
      },
      h('div', { className: 'rb-kb-cardtop' },
        h('span', { className: 'rb-kb-tag', title: `${card.milestoneId}: ${card.milestoneTitle}` }, String(task.id)),
        h('span', { className: 'rb-grow' }),
        claimant === null ? null : h('span', {
          className: 'rb-kb-avatar', title: t('task.claimant', { id: claimant }), role: 'img', 'aria-label': t('task.claimant', { id: claimant }),
        }, avatarText(claimant)),
        column === 'done' ? h('span', { className: 'rb-kb-donemark', title: t('status.done') }, h(Glyph, { name: 'check', size: 14 })) : null),
      h('div', { className: 'rb-kb-cardtitle', title }, title),
      flagNodes.length === 0 ? null : h('div', { className: 'rb-kb-flags' }, flagNodes),
      action === null && chat === null ? null : h('div', { className: 'rb-row' }, action, chat))
    }

    /** One column: tone + glyph + name + count, a hint, and its cards; Done can collapse to a rail. */
    function KanbanColumn({ id, cards, collapsed, onToggle, selectedId, busy, startingId, onOpen, onStart, onChat, compact, t }) {
      const name = t(`kanban.column.${id}`)
      const label = t('kanban.columnLabel', { name, count: cards.length })
      if (collapsed) {
        return h('section', { className: `rb-kb-col rb-kb-c-${id} rb-kb-collapsed`, 'aria-label': label, 'data-kanban-column': id, tabIndex: compact ? -1 : undefined },
          h('button', {
            type: 'button', className: 'rb-kb-expand', 'aria-expanded': false,
            'aria-label': t('kanban.doneShow', { count: cards.length }), title: t('kanban.doneShow', { count: cards.length }),
            onClick: onToggle,
          },
          h('span', { className: 'rb-kb-colicon' }, h(Glyph, { name: COLUMN_GLYPH[id] })),
          h('span', null, name),
          h('span', { className: 'rb-kb-count' }, String(cards.length))))
      }
      return h('section', { className: `rb-kb-col rb-kb-c-${id}`, 'aria-label': label, 'data-kanban-column': id, tabIndex: compact ? -1 : undefined },
        h('div', { className: 'rb-kb-colhead' },
          h('span', { className: 'rb-kb-tone', 'aria-hidden': 'true' }),
          h('span', { className: 'rb-kb-colicon' }, h(Glyph, { name: COLUMN_GLYPH[id] })),
          h('h3', { className: 'rb-kb-colname' }, name),
          h('span', { className: 'rb-kb-count' }, String(cards.length)),
          h('span', { className: 'rb-grow' }),
          typeof onToggle === 'function' ? h('button', {
            type: 'button', className: 'rb-btn rb-btn-icon', 'aria-expanded': true,
            'aria-label': t('kanban.doneHide'), title: t('kanban.doneHide'), onClick: onToggle,
          }, h(Glyph, { name: 'x', size: 12 })) : null),
        h('p', { className: 'rb-kb-hint' }, t(`kanban.hint.${id}`)),
        cards.length === 0
          ? h('p', { className: 'rb-kb-empty' }, t('kanban.empty'))
          : h('ul', { className: 'rb-kb-list' }, cards.map(card => h('li', { key: card.task.id },
              h(KanbanCard, { card, selected: selectedId === card.task.id, busy, startingId, onOpen, onStart, onChat, t })))))
    }

    /**
     * "Needs your attention": blockers, each a button to its task (drawer); a
     * task waiting for human input also gets its badge, which opens its chat.
     */
    function KanbanAttention({ model, onOpen, onChat, t }) {
      const blockers = [...model.cards.values()].filter(card => card.task.status === 'blocked')
      if (blockers.length === 0) return null
      return h('section', { className: 'rb-kb-attn', 'aria-label': t('attention.title') },
        h('span', { className: 'rb-kb-attn-icon' }, h(Glyph, { name: 'alert', size: 14 })),
        h('strong', null, t('attention.title')),
        h('span', { className: 'rb-muted' }, t('kanban.attentionBlockers', { count: blockers.length })),
        h('span', { className: 'rb-row rb-wrap' }, blockers.map(card => {
          const task = card.task
          const id = task.id
          const title = String(task.title ?? '')
          const button = h('button', {
            key: id, type: 'button', className: 'rb-btn', title: t('attention.task', { id, title }),
            onClick: () => onOpen(id),
          }, id)
          const input = inputBadge({ task, onChat, t, key: `input:${id}` })
          return input === null ? button : h('span', { key: id, className: 'rb-row' }, button, input)
        })))
    }

    /**
     * Task detail drawer: blocker notice (AttentionContent for this task),
     * TaskCard (claim facts, Start, Release / Reopen, dependencies, criteria,
     * timeline, QA reports, review with Approve / Feedback, Give feedback) and,
     * once asked, the milestone feedback form.
     */
    function KanbanDrawer({ card, model, view, projectId, now, busy, handlers, feedback, notice, actionError, onClose, onFeedbackLinked, onChat, sessions = false, t }) {
      const closeRef = useRef(null)
      const task = card.task
      useEffect(() => {
        if (typeof closeRef.current?.focus === 'function') closeRef.current.focus()
      }, [task.id])
      // Feedback destinations exclude dropped milestones; the card's own milestone is found among all.
      const milestones = usableMilestones(view)
      const milestone = validMilestones(view).find(item => item.id === card.milestoneId)
      const own = new Map([[task.id, model.index.get(task.id) ?? task]])
      const title = String(task.title ?? '')
      return h('aside', {
        className: 'rb-kb-drawer', role: 'dialog', 'aria-modal': 'false',
        'aria-label': t('kanban.drawer', { id: task.id, title }), 'data-kanban-drawer': task.id,
      },
      h('div', { className: `rb-kb-drawerhead ${card.swatch}` },
        h('span', { className: 'rb-kb-tag', title: `${card.milestoneId}: ${card.milestoneTitle}` }, String(task.id)),
        h('span', { className: `rb-kb-colchip rb-kb-c-${card.column}` },
          h(Glyph, { name: COLUMN_GLYPH[card.column], size: 12 }), t(`kanban.column.${card.column}`)),
        h('span', { className: 'rb-caption rb-kb-ellipsis', title: card.milestoneTitle }, `${card.milestoneId} · ${card.milestoneTitle}`),
        h('span', { className: 'rb-grow' }),
        h('button', {
          type: 'button', ref: closeRef, className: 'rb-btn rb-btn-icon', 'aria-label': t('kanban.close'), title: t('kanban.close'),
          onClick: onClose,
        }, h(Glyph, { name: 'x', size: 14 }))),
      h('div', { className: 'rb-kb-drawerbody' },
        h(ErrorLine, { error: actionError, t }),
        notice === null ? null : h('p', { className: 'rb-notice rb-notice-ok', role: 'status' }, notice),
        h(AttentionContent, { index: own, t, onChat, inTask: true }),
        h(TaskCard, { task, milestoneId: card.milestoneId, index: model.index, now, disabled: busy, handlers, t, expanded: true }),
        feedback === null || milestone === undefined || projectId === null ? null : h(FeedbackInbox, {
          key: `kb-inbox:${projectId}:${milestone.id}`, projectId, milestone, milestones, index: model.index, t,
          baseBranch: view.project?.baseBranch, roadmapPath: view.project?.roadmapPath, stored: view.project?.roadmapSource === 'db',
          capture: { nonce: feedback.nonce, sourceTaskId: feedback.taskId }, onLinked: onFeedbackLinked, onChanged: () => {},
          sessions: sessions === true, openSession: handlers?.openSession,
        })))
    }

    /** Header: project picker, title, base, live status, progress by column, then the toolbar (children). */
    function KanbanHeader({ state, projects, model, onSelectProject, t, lead = null, children }) {
      const view = state.view
      const projectId = state.projectId
      const known = projectId === null || projects.some(project => project.projectId === projectId) ? projects
        : [{ projectId, repoName: String(view?.project?.repoName ?? '') }, ...projects]
      const statusClass = state.streamError !== null ? ' rb-status-error' : (state.connected ? '' : ' rb-status-off')
      const statusText = state.streamError !== null ? t('connection.reconnecting') : (state.connected ? t('connection.live') : t('connection.offline'))
      const { done, total } = model.progress
      const percent = total === 0 ? 0 : Math.round((done / total) * 100)
      const summary = KANBAN_COLUMNS.map(id => `${t(`kanban.column.${id}`)} ${model.totals[id]}`).join(', ')
      const commit = shortCommit(view?.project?.baseCommit)
      return h('div', { className: 'rb-kb-top' },
        h('select', {
          className: 'rb-select rb-kb-project', value: projectId ?? '', 'aria-label': t('header.project'), title: t('header.project'),
          disabled: known.length <= 1,
          onChange: (event) => onSelectProject(String(event.target.value ?? '')),
        }, known.map(project => h('option', { key: project.projectId, value: project.projectId },
          t('header.projectOption', { repo: String(project.repoName ?? ''), id: project.projectId })))),
        lead,
        h('h2', { className: 'rb-kb-title', title: String(view?.title ?? '') }, String(view?.title ?? t('header.untitled'))),
        view === null ? null : view.project?.roadmapSource === 'db'
          ? h('span', { className: 'rb-mono rb-caption', 'data-roadmap-source': 'db' }, t('roadmapStore.source.db', { version: view.project.roadmapVersion ?? 0 }))
          : h('span', { className: 'rb-mono rb-caption', title: String(view.project?.baseCommit ?? '') },
            `${String(view.project?.baseBranch ?? '—')} @ ${commit ?? '—'}`),
        h('span', {
          className: `rb-status${statusClass}`, role: 'status',
          title: state.streamError === null ? statusText
            : `${statusText}${state.reconnectDelayMs === null ? '' : ` (${Math.round(state.reconnectDelayMs / 1000)}s)`}`,
        }, h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), statusText),
        h('span', { className: 'rb-grow' }),
        view === null ? null : h('span', { className: 'rb-kb-seg', role: 'img', 'aria-label': t('kanban.segments', { summary }), title: summary },
          [...KANBAN_COLUMNS].reverse().map(id => (model.totals[id] > 0
            ? h('span', { key: id, className: `rb-kb-c-${id}`, style: { flex: `${model.totals[id]} 1 0` } })
            : null))),
        view === null ? null : h('span', { className: 'rb-caption' }, t('kanban.progress', { done, total, percent })),
        children)
    }

    /** Ids that tie each board's toolbar buttons to what they control (several boards can be mounted). */
    let toolbarIds = 0

    /** Move only the local horizontal scroller; scrollIntoView can move the shell too. */
    function jumpToColumn(scroller, id) {
      const column = scroller?.querySelector(`[data-kanban-column="${id}"]`)
      if (column === null || column === undefined) return
      column.focus({ preventScroll: true })
      scroller.scrollBy({ left: column.getBoundingClientRect().left - scroller.getBoundingClientRect().left - scroller.clientLeft })
    }

    /** Close an open toolbar popover on pointerdown outside both the popover and its button. */
    function useOutsidePointerDown(open, popRef, btnRef, onClose) {
      useEffect(() => {
        const doc = globalThis.document
        if (!open || typeof doc?.addEventListener !== 'function') return undefined
        const onDown = (event) => {
          const target = event?.target
          if (popRef.current?.contains?.(target) || btnRef.current?.contains?.(target)) return
          onClose()
        }
        doc.addEventListener('pointerdown', onDown, true)
        return () => doc.removeEventListener?.('pointerdown', onDown, true)
      }, [open])
    }

    /** Close a popover when focus leaves both it and its trigger (ignoring null or ancestor fallback). */
    function popoverBlurHandler(popRef, btnRef, onClose) {
      return (event) => {
        const next = event?.relatedTarget
        if (next === null || next === undefined) return
        if (popRef.current?.contains?.(next) || btnRef.current?.contains?.(next)) return
        if (popRef.current != null && next.contains?.(popRef.current)) return
        onClose()
      }
    }

    /** Filter popover markup (called, not mounted: no hooks of its own). */
    function kanbanFilterPopover({ id, popoverRef, chips, counts, activeFilters, onToggleChip, onOpenInbox, onClear, onKeyDown, onBlur, t }) {
      return h('div', {
        id, ref: popoverRef, className: 'rb-kb-pop', role: 'dialog', 'aria-label': t('kanban.filters'),
        onKeyDown, onBlur,
      },
      h('div', { className: 'rb-kb-chips', role: 'group', 'aria-label': t('kanban.milestones') },
        chips.map((chip) => {
          const pending = Number(counts?.[chip.id]?.pending ?? 0)
          return h('div', { key: chip.id, className: 'rb-kb-msrow' },
            h('button', {
              type: 'button', className: `rb-kb-chip ${chip.swatch}`, 'aria-pressed': !chip.hidden,
              title: `${chip.id}: ${chip.title}`,
              'aria-label': t('kanban.chipLabel', { id: chip.id, title: chip.title, done: chip.done, total: chip.total }),
              onClick: () => onToggleChip(chip.id),
            },
            h('span', { className: 'rb-kb-swatch', 'aria-hidden': 'true' }),
            h('span', null, chip.id),
            h('span', { className: 'rb-caption' }, `${chip.done}/${chip.total}`)),
            h('button', {
              type: 'button', className: `rb-btn rb-kb-inbox${pending > 0 ? ' rb-btn-primary' : ''}`,
              'data-kanban-inbox': chip.id,
              // The name contains the visible label and count (WCAG 2.5.3).
              'aria-label': t('kanban.inboxOpen', { id: chip.id, count: pending }),
              title: t('kanban.inboxOpen', { id: chip.id, count: pending }),
              onClick: () => onOpenInbox(chip.id),
            }, t('kanban.inboxCount', { count: pending })))
        })),
      activeFilters === 0 ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: onClear }, t('kanban.clearFilters')))
    }

    /** Settings popover markup (called, not mounted: SettingsForm owns the state). */
    function kanbanSettingsPopover({ id, popoverRef, view, busy, onClose, onSave, onAgents = null, skillsContent = null, onKeyDown, onBlur, t }) {
      const formKey = `${view?.project?.projectId ?? ''}:${view?.project?.baseBranch ?? ''}:${view?.project?.roadmapPath ?? ''}:${view?.project?.verifyCommand ?? ''}`
      return h('div', {
        id, ref: popoverRef, className: 'rb-kb-pop rb-kb-settings-pop', role: 'dialog', 'aria-label': t('kanban.settings'),
        onKeyDown, onBlur,
      }, h(SettingsForm, {
        key: formKey, view, busy, onClose, onSave, onError: () => {}, t,
        extra: h(React.Fragment, null, typeof onAgents !== 'function' ? null : h('div', { className: 'rb-row' },
          h('div', null,
            h('div', { className: 'rb-label' }, t('kanban.subagents')),
            h('p', { className: 'rb-caption', style: { margin: '0' } }, t('settings.agentsHint'))),
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', 'data-settings-agents': '', onClick: () => { onClose?.(); onAgents() } }, t('settings.agentsManage'))), skillsContent),
      }))
    }

    /**
     * The root-scoped main panel (no Session in scope): the project comes from
     * GET /projects, the last pick is remembered per browser, and each project
     * renders on its own project-keyed store.
     */
    function KanbanPanel({ openSession, t, requestedProject = null, requestedPilot = null, onManualProject, chat }) {
      const [projects, setProjects] = useState(null)
      const [loadError, setLoadError] = useState(null)
      const [projectId, setProjectId] = useState(() => requestedProject ?? rememberedProject())
      const [attempt, setAttempt] = useState(0)
      useEffect(() => {
        let cancelled = false
        setLoadError(null)
        loadProjects().then((list) => {
          if (cancelled) return
          setProjects(list)
          if (requestedProject === null) setProjectId(current => pickProject(list, current))
        }, (error) => {
          if (cancelled) return
          setLoadError(failure(error))
        })
        return () => {
          cancelled = true
        }
      }, [attempt])
      const refresh = useCallback(() => setAttempt(value => value + 1), [])
      const choose = useCallback((next) => {
        if (typeof next !== 'string' || next === '') return
        setProjectId(next)
        rememberProject(next)
        onManualProject?.(next)
      }, [onManualProject])
      const known = Array.isArray(projects) ? projects : []
      const active = requestedProject === null ? pickProject(known, projectId) : projectId
      if (active === null) {
        return h('div', { className: 'rb-kb', 'data-roadmap-kanban': '' },
          h('div', { className: 'rb-kb-status' },
            loadError !== null
              ? h('div', { className: 'rb-card' },
                  h('h3', { className: 'rb-section-title' }, t('error.title')),
                  h(ErrorLine, { error: loadError, t }),
                  h('button', { type: 'button', className: 'rb-btn', style: { marginTop: '6px' }, onClick: () => setAttempt(value => value + 1) }, t('retry')))
              : h('p', { className: 'rb-notice', role: 'status' }, projects === null ? t('loading') : t('error.noProjects'))))
      }
      const store = storeForProject(active)
      return h(KanbanBoard, { key: store.key, store, projects: known, onSelectProject: choose, onRefreshProjects: refresh, openSession, t,
        focusOnMount: requestedProject !== null && requestedPilot === null, requestedPilot, chat })
    }
