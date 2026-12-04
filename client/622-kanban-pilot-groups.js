    /* ── Kanban model (M9.1) and its pilot partition ──────────────────────── */

    /**
     * Everything the Kanban board renders from one BoardView. Removed tasks
     * (ledger state ROADMAP.md no longer lists) are not on the board. Column
     * `totals`, milestone `chips` and `total` ignore the filters; `columns` and
     * `shown` apply them. `progress` counts done/all tasks of milestones that
     * are not dropped. A milestone with an active pilot keeps its cards in
     * `cards` and `total`, but moves them out of `columns`/`totals` into
     * `pilotGroups`, so each ticket shows once, in its milestone group.
     * @param {any} view
     * @param {{ query?: string, hidden?: Iterable<string>, pilotRuns?: { milestoneId: string, phase: string, taskProgress?: object }[] }} [filters]
     */
    function kanbanModel(view, { query = '', hidden = [], pilotRuns = [] } = {}) {
      const index = taskIndex(view)
      const hiddenSet = new Set(hidden)
      const needle = String(query ?? '').trim().toLowerCase()
      const columns = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, []]))
      const totals = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, 0]))
      const chips = []
      const cards = new Map()
      const pilotGroups = []
      let shown = 0
      let total = 0
      const progress = { done: 0, total: 0 }
      // Only pilots still running move tickets; `done` and `aborted` restore the lanes.
      const pilotedMilestones = pilotRuns.filter(pilot => pilot !== null && typeof pilot === 'object' && !['done', 'aborted'].includes(pilot.phase))
      const pilotByMilestone = new Map(pilotedMilestones.map(pilot => [pilot.milestoneId, { phase: pilot.phase, progress: pilot.taskProgress ?? {} }]))
      // A dropped milestone has no chip; its in-flight tasks (anything not `dropped`) stay as cards.
      validMilestones(view).forEach((milestone, position) => {
        const dropped = milestone.dropped !== null && milestone.dropped !== undefined
        const tasks = (Array.isArray(milestone.tasks) ? milestone.tasks : [])
          .filter(task => task !== null && typeof task === 'object' && typeof task.id === 'string' && task.id !== '')
          .filter(task => !dropped || task.status !== 'dropped')
        const swatch = milestoneSwatch(position)
        const pilotRun = pilotByMilestone.get(milestone.id)
        const pilotGroup = !dropped && pilotRun !== undefined
          ? { id: milestone.id, title: String(milestone.title ?? ''), phase: pilotRun.phase, done: 0, total: tasks.length, cards: [] }
          : null
        const doneCount = tasks.filter(task => task.status === 'done').length
        if (!dropped) {
          chips.push({
            id: milestone.id, title: String(milestone.title ?? ''), swatch, done: doneCount, total: tasks.length,
            hidden: hiddenSet.has(milestone.id),
          })
          progress.total += tasks.length
          progress.done += doneCount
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
        if (pilotGroup?.cards.length) {
          // The pilot marks a task done in its own progress before the merge writes the
          // roadmap, so the group counts either mark and leaves the task itself unchanged.
          const live = pilotRun.progress
          const merged = id => tasks.find(task => task.id === id)?.status === 'done'
          const unmerged = id => !merged(id) && live?.[id]?.done === true
          pilotGroup.done = tasks.filter(task => merged(task.id) || unmerged(task.id)).length
          pilotGroup.provisional = pilotGroup.cards.filter(card => unmerged(card.task.id))
          pilotGroups.push(pilotGroup)
        }
      })
      return { index, columns, totals, chips, cards, shown, total, progress, pilotGroups }
    }
