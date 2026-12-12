    /* ── Kanban model (M9.1) and its pilot milestone cards ──────────────── */

    /**
     * Everything the Kanban board renders from one BoardView. Removed tasks
     * are not on the board. Column `totals`, milestone `chips` and `total`
     * ignore the filters; `columns` and `shown` apply them. `progress` counts
     * done/all tasks of milestones that are not dropped.
     *
     * An active pilot (docs/superpowers/specs/2026-12-04-pilot-running-card-design.md)
     * takes its milestone's tasks out of every lane and becomes one entry of
     * `pilotCards`, listed first in Running and counted there as one. A done
     * pilot whose teardown kept something stays as a cleanup-only card while
     * its tasks show in their lanes.
     * `doneGroups` is `columns.done` grouped by milestone (M16, see doneGroupsOf).
     * @param {any} view
     * @param {{ query?: string, hidden?: Iterable<string>, pilotRuns?: any[] }} [filters]
     */
    function kanbanModel(view, { query = '', hidden = [], pilotRuns = [], forge = null } = {}) {
      const index = taskIndex(view)
      const hiddenSet = new Set(hidden)
      const needle = String(query ?? '').trim().toLowerCase()
      const columns = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, []]))
      const totals = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, 0]))
      const chips = []
      const cards = new Map()
      const pilotCards = []
      let shown = 0
      let total = 0
      const progress = { done: 0, total: 0 }
      // The Host lists runs newest first: the first active run per milestone wins.
      const activeBy = new Map()
      const cleanupBy = new Map()
      const doneBy = new Map()
      for (const pilot of Array.isArray(pilotRuns) ? pilotRuns : []) {
        if (pilot === null || typeof pilot !== 'object' || typeof pilot.milestoneId !== 'string') continue
        if (!['done', 'aborted'].includes(pilot.phase)) {
          if (!activeBy.has(pilot.milestoneId)) activeBy.set(pilot.milestoneId, pilot)
        } else if (pilotCleanupPending(pilot) && !cleanupBy.has(pilot.milestoneId)) {
          cleanupBy.set(pilot.milestoneId, pilot)
        } else if (pilot.phase === 'done' && !doneBy.has(pilot.milestoneId)) {
          doneBy.set(pilot.milestoneId, pilot)
        }
      }
      // A dropped milestone has no chip; its in-flight tasks (anything not `dropped`) stay as cards.
      validMilestones(view).forEach((milestone, position) => {
        const dropped = milestone.dropped !== null && milestone.dropped !== undefined
        const tasks = (Array.isArray(milestone.tasks) ? milestone.tasks : [])
          .filter(task => task !== null && typeof task === 'object' && typeof task.id === 'string' && task.id !== '')
          .filter(task => !dropped || task.status !== 'dropped')
        const swatch = milestoneSwatch(position)
        const title = String(milestone.title ?? '')
        const active = dropped ? undefined : activeBy.get(milestone.id)
        const pilot = active ?? (dropped ? undefined : cleanupBy.get(milestone.id))
        const pilotCard = pilot === undefined ? null : {
          pilot, id: milestone.id, title, swatch, done: 0, total: tasks.length,
          // M17.2: the PR/MR row of this pilot, so its card can link it.
          changeRequest: (forge?.changeRequests ?? []).find(row => row.subject === 'pilot' && row.subjectId === pilot.id) ?? null,
          rows: [], matches: [], provisional: [], current: null, cleanupOnly: active === undefined,
        }
        const doneCount = tasks.filter(task => task.status === 'done').length
        const milestoneHidden = !dropped && hiddenSet.has(milestone.id)
        if (!dropped) {
          chips.push({ id: milestone.id, title, swatch, done: doneCount, total: tasks.length, hidden: milestoneHidden })
          progress.total += tasks.length
          progress.done += doneCount
        }
        for (const task of tasks) {
          const column = kanbanColumn(task, index)
          total += 1
          const card = {
            task, column, swatch, milestoneId: milestone.id, milestoneTitle: title,
            flags: {
              blocked: task.status === 'blocked',
              waiting: column === 'locked' ? waitingOn(task, index) : [],
              droppedDeps: (Array.isArray(task.depends) ? task.depends : []).filter(id => index.get(id)?.status === 'dropped'),
            },
          }
          cards.set(task.id, card)
          const matched = matchesQuery(task, needle)
          if (active !== undefined) {
            pilotCard.rows.push(card)
            if (!milestoneHidden && matched) {
              shown += 1
              if (needle !== '') pilotCard.matches.push(task.id)
            }
            continue
          }
          totals[column] += 1
          if (milestoneHidden || !matched) continue
          shown += 1
          columns[column].push(card)
        }
        if (pilotCard === null) return
        // The pilot marks a task done before the merge writes the roadmap; count either mark.
        const live = pilot.taskProgress ?? {}
        const merged = task => task.status === 'done'
        const unmerged = task => !merged(task) && live[task.id]?.done === true
        pilotCard.done = tasks.filter(task => merged(task) || unmerged(task)).length
        pilotCard.provisional = tasks.filter(unmerged).map(task => task.id)
        pilotCard.current = pilot.phase === 'implementing'
          ? pilotCard.rows.find(card => !merged(card.task) && !unmerged(card.task)) ?? null
          : null
        totals.running += 1
        if (!milestoneHidden && (pilotCard.cleanupOnly || needle === '' || pilotCard.matches.length > 0)) pilotCards.push(pilotCard)
      })
      // M17.2: a milestone whose pilot merged through a PR/MR shows its link on the Done group.
      const doneGroups = doneGroupsOf(columns.done, needle).map(group => {
        const pilot = doneBy.get(group.id)
        const changeRequest = pilot === undefined ? null
          : (forge?.changeRequests ?? []).find(row => row.subject === 'pilot' && row.subjectId === pilot.id && row.state === 'merged') ?? null
        return changeRequest === null ? group : { ...group, changeRequest, pilotSessionId: pilot.sessionId ?? null }
      })
      return { index, columns, totals, chips, cards, shown, total, progress, pilotCards, doneGroups }
    }
