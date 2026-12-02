    /* ── add a milestone or task without the Master (quick create) ──────────── */

    /** The milestones a new task can join: active, non-dropped ones in roadmap order. */
    function quickCreateMilestones(view) {
      return validMilestones(view).filter(milestone => milestone.dropped === null || milestone.dropped === undefined)
    }

    /**
     * Toolbar "Add": one question per step (milestone, then task), handing the
     * chosen form to the roadmap dialog. A git-sourced board cannot be edited in
     * place, so the dialog explains the switch and opens the chosen form once
     * the database roadmap is live (the ids survive the import).
     */
    function QuickCreate({ store, projectId, view, t, onOpenForm }) {
      const [open, setOpen] = useState(false)
      const [picking, setPicking] = useState(false)
      const buttonRef = useRef(null)
      const popoverRef = useRef(null)
      const close = () => {
        setOpen(false)
        setPicking(false)
      }
      useOutsidePointerDown(open, popoverRef, buttonRef, close)
      if (projectId === null || view === null || typeof onOpenForm !== 'function') return null
      const db = view?.project?.roadmapSource === 'db'
      const milestones = quickCreateMilestones(view)
      const path = String(view?.project?.roadmapPath ?? 'ROADMAP.md')
      const label = t('quickCreate.open')
      /** Open the form for one milestone (task) or the document (milestone). */
      const openForm = (form, milestoneId) => {
        close()
        onOpenForm({ form, milestoneId })
      }
      const newTask = () => {
        if (milestones.length === 0) return
        if (milestones.length === 1) openForm('task-new', milestones[0].id)
        else setPicking(true)
      }
      const item = (key, text, onClick, disabled) => h('button', {
        key, type: 'button', role: 'menuitem', className: 'rb-menu-item', disabled: disabled === true, onClick,
      }, text)
      return h('div', { className: 'rb-quick', 'data-kanban-new': '' },
        h('button', {
          type: 'button', ref: buttonRef, className: `rb-btn rb-kb-tool${open ? ' rb-kb-tool-active' : ''}`,
          'aria-label': label, title: label, 'aria-haspopup': 'menu', 'aria-expanded': open, disabled: false,
          onClick: () => (open ? close() : setOpen(true)),
        }, h(Glyph, { name: 'plus', size: 16 })),
        !open ? null : h('div', {
          ref: popoverRef, className: 'rb-kb-pop rb-quick-pop', role: 'menu', 'aria-label': label,
          onKeyDown: (event) => {
            if (event?.key !== 'Escape') return
            event.preventDefault?.()
            event.stopPropagation?.()
            close()
            buttonRef.current?.focus?.()
          },
        },
        !db ? h('p', { className: 'rb-caption rb-quick-hint' }, t('quickCreate.gitHint', { path })) : null,
        !picking
          ? [
            item('milestone', t('quickCreate.milestone'), () => openForm('milestone-new')),
            item('task', t('quickCreate.task'), newTask, milestones.length === 0),
            milestones.length === 0 ? h('p', { key: 'none', className: 'rb-caption rb-quick-hint' }, t('quickCreate.noMilestones')) : null,
          ]
          : [
            h('p', { key: 'pick', className: 'rb-caption rb-quick-hint' }, t('quickCreate.pickMilestone')),
            ...milestones.map(milestone => item(milestone.id, `${milestone.id} · ${String(milestone.title ?? '')}`, () => openForm('task-new', milestone.id))),
          ]))
    }

    /**
     * Toolbar entry for human roadmap edits: "Add" (milestone/task) and the
     * roadmap dialog it opens. The dialog also serves the blank board's own
     * request, so a quick create never hides that one.
     */
    function RoadmapCreateTools({ store, projectId, view, t, fallbackRequest = null }) {
      const [request, setRequest] = useState(null)
      // A new blank-board request joins the same counter, so it always reopens the dialog.
      const seenFallback = useRef(fallbackRequest?.nonce ?? null)
      useEffect(() => {
        const nonce = fallbackRequest?.nonce ?? null
        if (nonce === null || nonce === seenFallback.current || fallbackRequest?.form === undefined) return
        seenFallback.current = nonce
        setRequest(current => ({ nonce: (current?.nonce ?? 0) + 1, form: fallbackRequest.form }))
      }, [fallbackRequest?.nonce])
      return [
        h(QuickCreate, {
          key: 'quick-create', store, projectId, view, t,
          onOpenForm: ({ form, milestoneId }) => setRequest(current => ({ nonce: (current?.nonce ?? 0) + 1, form, milestoneId })),
        }),
        h(RoadmapStoreTool, { key: 'roadmap-store', store, projectId, view, t, openRequest: request ?? fallbackRequest }),
      ]
    }
