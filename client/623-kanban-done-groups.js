    /* ── Done column grouped by milestone (M16, docs/features/done-groups.md) ── */

    /** A group's collapsed choice, per project and milestone, in this browser (`'1'` = collapsed). */
    const DONE_GROUP_KEY = 'dsh-roadmap-board.done-group'
    /** Natural id order: M3.2 before M3.10. */
    const compareTaskIds = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true })
    /** List ids for aria-controls; a counter, so a full and a compact board never share one. */
    let doneGroupIds = 0

    /**
     * The Done column's cards (already filtered, roadmap order) grouped by
     * milestone. Newest-completed milestone first: the newest `updatedAtOf`
     * among its tasks (none counts as 0), a tie going to the later milestone.
     * Tasks inside a group are in id order; `matches` lists the ids a non-empty
     * search (`needle`, lower case) matched.
     */
    function doneGroupsOf(cards, needle = '') {
      const groups = new Map()
      for (const card of Array.isArray(cards) ? cards : []) {
        let group = groups.get(card.milestoneId)
        if (group === undefined) {
          group = { id: card.milestoneId, title: card.milestoneTitle, swatch: card.swatch, cards: [], latestAt: 0, matches: [], position: groups.size }
          groups.set(card.milestoneId, group)
        }
        group.cards.push(card)
        const at = updatedAtOf(card.task)
        if (typeof at === 'number' && at > group.latestAt) group.latestAt = at
        if (needle !== '' && matchesQuery(card.task, needle)) group.matches.push(card.task.id)
      }
      return [...groups.values()]
        .sort((a, b) => b.latestAt - a.latestAt || b.position - a.position)
        .map(({ position, ...group }) => ({
          ...group, count: group.cards.length,
          cards: [...group.cards].sort((x, y) => compareTaskIds(x.task.id, y.task.id)),
        }))
    }

    function readDoneGroupCollapsed(projectId, milestoneId) {
      try {
        return globalThis.localStorage?.getItem(`${DONE_GROUP_KEY}.${projectId ?? ''}.${milestoneId}`) === '1'
      } catch {
        return false
      }
    }

    function writeDoneGroupCollapsed(projectId, milestoneId, collapsed) {
      try {
        globalThis.localStorage?.setItem(`${DONE_GROUP_KEY}.${projectId ?? ''}.${milestoneId}`, collapsed ? '1' : '0')
      } catch {
        // Private mode or a full quota: the choice holds for this page only.
      }
    }

    /**
     * The Done column's open state. Collapsed by default; a search that matches
     * a done task shows it open, and its toggle then closes it for that query only.
     */
    function useDoneColumn(query, doneCount) {
      const [open, setOpen] = useState(false)
      const [closedFor, setClosedFor] = useState(null)
      const key = String(query ?? '').trim().toLowerCase()
      const searching = key !== '' && doneCount > 0
      return {
        collapsed: searching ? closedFor === key : !open,
        toggle: () => (searching ? setClosedFor(closedFor === key ? null : key) : setOpen(value => !value)),
      }
    }

    /** One milestone in Done: a header that toggles, then its done cards. */
    function DoneGroup({ group, projectId, selectedId, cardProps, t }) {
      const [stored, setStored] = useState(() => readDoneGroupCollapsed(projectId, group.id))
      // A search opens the group for its matches; closing it then holds only for that same set.
      const [closedFor, setClosedFor] = useState(null)
      const [listId] = useState(() => `rb-kb-done-${++doneGroupIds}`)
      const matchKey = group.matches.join(',')
      const searching = group.matches.length > 0
      const open = searching ? closedFor !== matchKey : !stored
      const toggle = () => {
        if (searching) {
          setClosedFor(closedFor === matchKey ? null : matchKey)
          return
        }
        writeDoneGroupCollapsed(projectId, group.id, !stored)
        setStored(!stored)
      }
      const name = t(group.count === 1 ? 'kanban.doneGroup.labelOne' : 'kanban.doneGroup.label', { id: group.id, title: group.title, count: group.count })
      return h('section', { className: `rb-kb-done-group ${group.swatch}`, 'data-done-group': group.id, 'aria-label': name },
        h('button', {
          type: 'button', className: 'rb-kb-done-head', 'aria-expanded': open, 'aria-controls': open ? listId : undefined,
          'aria-label': name, title: t('kanban.doneGroup.toggle', { id: group.id }), onClick: toggle,
        },
        h(Glyph, { name: open ? 'chevronDown' : 'chevron', size: 12 }),
        h('span', { className: 'rb-kb-tag' }, group.id),
        h('span', { className: 'rb-kb-done-title', title: group.title }, group.title),
        h('span', { className: 'rb-kb-count' }, String(group.count))),
        group.changeRequest === null || group.changeRequest === undefined ? null
          : h(ChangeRequestLink, { row: group.changeRequest, sessionId: group.pilotSessionId ?? null, compact: true, openPanel: cardProps?.cardForge?.openPanel, t }),
        !open ? null : h('ul', { id: listId, className: 'rb-kb-list rb-kb-done-list' }, group.cards.map(card => h('li', {
          key: card.task.id, className: group.matches.includes(card.task.id) ? 'rb-kb-done-match' : undefined,
        }, h(KanbanCard, { ...cardProps, card, selected: selectedId === card.task.id, t })))))
    }

    /** The open Done column's body: one group per milestone. */
    function DoneGroups({ groups, projectId, selectedId, cardProps, t }) {
      return h('div', { className: 'rb-kb-done-groups' }, groups.map(group => h(DoneGroup, {
        key: `${projectId ?? ''}:${group.id}`, group, projectId, selectedId, cardProps, t,
      })))
    }
