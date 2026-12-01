    /* ── dropped milestones (spec 2026-12-01-master-agent §4) ───────────── */

    /** Milestones archived with a `roadmap-dropped` marker, in file order. */
    function droppedMilestones(view) {
      return (Array.isArray(view?.milestones) ? view.milestones : []).filter(milestone => (
        milestone !== null && typeof milestone === 'object' && typeof milestone.id === 'string' && milestone.id !== ''
        && milestone.dropped !== null && typeof milestone.dropped === 'object'
      ))
    }

    /** A collapsed group under the board: one line per dropped milestone with its date and reason. */
    function DroppedGroup({ milestones, t }) {
      const [open, setOpen] = useState(false)
      if (!Array.isArray(milestones) || milestones.length === 0) return null
      return h('section', { className: 'rb-card rb-dropped', 'data-roadmap-dropped': '' },
        h('button', { type: 'button', className: `rb-btn rb-btn-link${open ? ' rb-dropped-open' : ''}`, 'aria-expanded': open, onClick: () => setOpen(value => !value) },
          h(Glyph, { name: 'chevron', size: 12 }), t('dropped.title', { count: milestones.length })),
        !open ? null : h('ul', { className: 'rb-dropped-list' }, milestones.map(milestone => h('li', { key: milestone.id },
          h('span', { className: 'rb-kb-tag' }, milestone.id), ' ', String(milestone.title ?? ''), ' ',
          h('span', { className: 'rb-caption' }, t('dropped.meta', { date: milestone.dropped.date, reason: milestone.dropped.reason }))))))
    }
