    function PilotMilestoneGroups({ groups, t, onOpen }) {
      if (groups.length === 0) return null
      return h('section', { className: 'rb-pilot-groups', 'aria-label': t('pilot.milestonesHeading') },
        h('h2', { className: 'rb-section-title' }, t('pilot.milestonesHeading')),
        groups.map(group => h('details', { className: 'rb-pilot-group', key: group.id, open: true },
          h('summary', null, `${group.id} · ${group.title}`,
            h('span', { className: 'rb-badge' }, pilotStepLabel(group.phase, t)),
            h('span', { className: 'rb-caption' }, t('pilot.milestonesProgress', group))),
          h('ul', null, group.cards.map(({ task }) => h('li', { key: task.id },
            h('button', { type: 'button', className: 'rb-btn rb-pilot-group-row', 'data-kanban-task': task.id, onClick: () => onOpen(task.id) },
              h('span', { className: 'rb-mono' }, task.id),
              h('span', { className: 'rb-pilot-group-title', title: task.title }, task.title),
              group.provisional.some(entry => entry.id === task.id)
                ? h('span', { className: 'rb-badge rb-st-done', title: t('pilot.milestonesProvisional') },
                  h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), t('pilot.milestoneDoneUnmerged'))
                : h(StatusBadge, { status: task.status, t }))))))))
    }
