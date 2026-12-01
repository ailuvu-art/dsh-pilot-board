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

    /** A question still needs the human: no reply yet, or a reply whose delivery failed. */
    const questionOpen = question => question?.reply === null || question?.reply === undefined || question?.reply?.status === 'failed'

    /** taskId → count of rows matching `keep`. */
    function countByTask(rows, keep) {
      const counts = new Map()
      for (const row of Array.isArray(rows) ? rows : []) {
        if (typeof row?.taskId !== 'string' || !keep(row)) continue
        counts.set(row.taskId, (counts.get(row.taskId) ?? 0) + 1)
      }
      return counts
    }

    /** Search: the needle (already lower case) in the task id or title. */
    function matchesQuery(task, needle) {
      if (needle === '') return true
      return `${String(task?.id ?? '')}\n${String(task?.title ?? '')}`.toLowerCase().includes(needle)
    }

    /**
     * Everything the Kanban board renders, from one BoardView plus the
     * question and revision lists. Removed tasks (ledger state ROADMAP.md no
     * longer lists) are not on the board. Column `totals`, milestone `chips`
     * and `total` ignore the filters; `columns` and `shown` apply them.
     * `progress` counts done/all tasks of milestones that are not dropped.
     * @param {any} view
     * @param {{ query?: string, hidden?: Iterable<string>, questions?: any[], revisions?: any[] }} [filters]
     */
    function kanbanModel(view, { query = '', hidden = [], questions = [], revisions = [] } = {}) {
      const index = taskIndex(view)
      const hiddenSet = new Set(hidden)
      const needle = String(query ?? '').trim().toLowerCase()
      const asked = countByTask(questions, questionOpen)
      const undecided = countByTask(revisions, row => REVISION_TYPES.includes(row?.type) && decisionState(row) === 'undecided')
      const columns = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, []]))
      const totals = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, 0]))
      const chips = []
      const cards = new Map()
      let shown = 0
      let total = 0
      const progress = { done: 0, total: 0 }
      // A dropped milestone has no chip; its in-flight tasks (anything not `dropped`) stay as cards.
      validMilestones(view).forEach((milestone, position) => {
        const dropped = milestone.dropped !== null && milestone.dropped !== undefined
        const tasks = (Array.isArray(milestone.tasks) ? milestone.tasks : [])
          .filter(task => task !== null && typeof task === 'object' && typeof task.id === 'string' && task.id !== '')
          .filter(task => !dropped || task.status !== 'dropped')
        const swatch = milestoneSwatch(position)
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
          totals[column] += 1
          total += 1
          const card = {
            task, column, swatch, milestoneId: milestone.id, milestoneTitle: String(milestone.title ?? ''),
            flags: {
              questions: asked.get(task.id) ?? 0,
              revisions: undecided.get(task.id) ?? 0,
              blocked: task.status === 'blocked',
              waiting: column === 'locked' ? waitingOn(task, index) : [],
              droppedDeps: (Array.isArray(task.depends) ? task.depends : []).filter(id => index.get(id)?.status === 'dropped'),
            },
          }
          cards.set(task.id, card)
          if ((!dropped && hiddenSet.has(milestone.id)) || !matchesQuery(task, needle)) continue
          shown += 1
          columns[column].push(card)
        }
      })
      return { index, columns, totals, chips, cards, shown, total, progress }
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
      eye: ['M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'],
      check: ['M20 6L9 17l-5-5'],
      msg: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
      // A round speech bubble: the Chat action, distinct from `msg` (open questions).
      chat: ['M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z'],
      doc: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z', 'M14 3v6h6'],
      ban: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M5.7 5.7l12.6 12.6'],
      x: ['M18 6L6 18', 'M6 6l12 12'],
      search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M21 21l-4.3-4.3'],
      chevron: ['M9 6l6 6-6 6'],
      alert: ['M12 3l10 18H2z', 'M12 10v5', 'M12 18h.01'],
      // Toolbar: a funnel (Filter), two chasing arrows (Reload, unlike `run`'s one), outward corners (Open full board).
      filter: ['M3 4h18l-7 8.5V19l-4 2v-8.5z'],
      refresh: ['M20.5 9A8.5 8.5 0 0 0 5.6 6.1L3 8.5', 'M3 3.5v5h5', 'M3.5 15a8.5 8.5 0 0 0 14.9 2.9L21 15.5', 'M21 20.5v-5h-5'],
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
      if (flags.questions > 0) {
        const label = t('kanban.flag.questions', { count: flags.questions })
        flagNodes.push(h('span', { key: 'q', className: 'rb-kb-flag rb-kb-flag-question', title: label, role: 'img', 'aria-label': label },
          h(Glyph, { name: 'msg', size: 11 }), String(flags.questions)))
      }
      if (flags.revisions > 0) {
        const label = t('kanban.flag.revisions', { count: flags.revisions })
        flagNodes.push(h('span', { key: 'r', className: 'rb-kb-flag rb-kb-flag-revision', title: label },
          h(Glyph, { name: 'doc', size: 11 }), label))
      }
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
     * "Needs your attention": open questions and blockers, each a button to its
     * task (drawer); a task waiting for human input also gets its badge, which
     * opens its chat.
     */
    function KanbanAttention({ questions, model, onOpen, onChat, t }) {
      const open = (Array.isArray(questions) ? questions : []).filter(question => questionOpen(question) && model.cards.has(question?.taskId))
      const blockers = [...model.cards.values()].filter(card => card.task.status === 'blocked')
      if (open.length === 0 && blockers.length === 0) return null
      const ids = []
      for (const id of [...open.map(question => question.taskId), ...blockers.map(card => card.task.id)]) {
        if (typeof id === 'string' && model.cards.has(id) && !ids.includes(id)) ids.push(id)
      }
      const parts = []
      if (open.length > 0) parts.push(t('kanban.attentionQuestions', { count: open.length }))
      if (blockers.length > 0) parts.push(t('kanban.attentionBlockers', { count: blockers.length }))
      return h('section', { className: 'rb-kb-attn', 'aria-label': t('attention.title') },
        h('span', { className: 'rb-kb-attn-icon' }, h(Glyph, { name: 'alert', size: 14 })),
        h('strong', null, t('attention.title')),
        h('span', { className: 'rb-muted' }, parts.join(' · ')),
        h('span', { className: 'rb-row rb-wrap' }, ids.map(id => {
          const task = model.cards.get(id)?.task
          const title = String(task?.title ?? '')
          const button = h('button', {
            key: id, type: 'button', className: 'rb-btn', title: t('attention.task', { id, title }),
            onClick: () => onOpen(id),
          }, id)
          const input = inputBadge({ task, onChat, t, key: `input:${id}` })
          return input === null ? button : h('span', { key: id, className: 'rb-row' }, button, input)
        })))
    }

    /**
     * Task detail drawer: the existing reply (AttentionContent for this task),
     * TaskCard (claim facts, Start, Release / Reopen, dependencies, criteria,
     * timeline, revisions with compare and decisions, review with Approve /
     * Feedback, Give feedback) and, once asked, the milestone feedback form.
     */
    function KanbanDrawer({ card, model, view, projectId, now, busy, handlers, attention, feedback, notice, actionError, onClose, onFeedbackLinked, onChat, sessions = false, t }) {
      const closeRef = useRef(null)
      const task = card.task
      useEffect(() => {
        if (typeof closeRef.current?.focus === 'function') closeRef.current.focus()
      }, [task.id])
      // Feedback destinations exclude dropped milestones; the card's own milestone is found among all.
      const milestones = usableMilestones(view)
      const milestone = validMilestones(view).find(item => item.id === card.milestoneId)
      const own = new Map([[task.id, model.index.get(task.id) ?? task]])
      const attentionState = { ...attention.state, questions: attention.state.questions.filter(question => question?.taskId === task.id) }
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
        h(AttentionContent, { index: own, t, state: attentionState, controls: attention.controls, onChat, inTask: true }),
        h(TaskCard, { task, milestoneId: card.milestoneId, index: model.index, now, disabled: busy, handlers, t, expanded: true }),
        feedback === null || milestone === undefined || projectId === null ? null : h(FeedbackInbox, {
          key: `kb-inbox:${projectId}:${milestone.id}`, projectId, milestone, milestones, index: model.index, t,
          baseBranch: view.project?.baseBranch, roadmapPath: view.project?.roadmapPath,
          capture: { nonce: feedback.nonce, sourceTaskId: feedback.taskId }, onLinked: onFeedbackLinked, onChanged: () => {},
          sessions: sessions === true, openSession: handlers?.openSession,
        })))
    }

