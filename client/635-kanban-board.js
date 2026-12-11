    /* ── shared Kanban board (moved out of 630 so both stay small) ───────── */


    function KanbanBoard({ store, projects, onSelectProject, onRefreshProjects, openSession, t,
      compact = false, onOpenFull, requestedPilot = null, sessionStore, sessionId, focusOnMount = false, chat }) {
      const state = useBoard(store), projectId = state.projectId, view = state.view
      const viewProject = view !== null && view?.project?.projectId === projectId ? projectId : null
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState(null)
      const [actionError, setActionError] = useState(null)
      const [now, setNow] = useState(() => Date.now())
      const [capabilities, setCapabilities] = useState(() => CAPABILITIES ?? { start: false })
      const [startingId, setStartingId] = useState(null)
      const pilotData = usePilots(viewProject)
      const forge = useForgeSync(view)
      const [pilotPanel, setPilotPanel] = useState(() => requestedPilot === null ? null : { projectId, selectedPilotId: requestedPilot.id ?? null, openStart: false })
      const handledPilotRequest = useRef(null)
      const pilotOpen = pilotPanel !== null && pilotPanel.projectId === projectId
      const waitingPilots = pilotData.pilots.filter(pilotNeedsAttention), pilotAttention = waitingPilots.length
      const pilotButtonRef = useRef(null)
      const showPilot = (selectedPilotId = null, openStart = false) => {
        // One side pane at a time: the task drawer, inbox and chat are absolute
        // panes and would otherwise sit over the pilot drawer.
        setSelectedId(null)
        setFeedback(null)
        setMilestoneInbox(null)
        if (chatReturn.current !== null) { chatReturn.current.focus = false; setChatId(null) }
        setPilotPanel({ projectId, selectedPilotId, openStart })
      }
      const closePilot = () => { setPilotPanel(null); pilotButtonRef.current?.focus?.() }
      // The full board resolves its project a beat after mounting; honour the
      // attention jump once the project is known, and once per request.
      useEffect(() => {
        if (requestedPilot === null || projectId === null) return
        if (handledPilotRequest.current === requestedPilot.nonce) return
        handledPilotRequest.current = requestedPilot.nonce
        setPilotPanel({ projectId, selectedPilotId: requestedPilot.id ?? null, openStart: false })
      }, [requestedPilot, projectId])
      const [query, setQuery] = useState('')
      const [hidden, setHidden] = useState([])
      const [selectedId, setSelectedId] = useState(null)
      // Give feedback from the drawer: `{ taskId, milestoneId, nonce }` opens that milestone's capture form.
      const [feedback, setFeedback] = useState(null)
      const [milestoneInbox, setMilestoneInbox] = useState(null)
      const [, setFeedbackCountsTick] = useState(0)
      const startRun = useRef({ cancelled: false })
      const rootRef = useRef(null)
      const scrollerRef = useRef(null)
      const searchRef = useRef(null)
      const returnFocus = useRef(null)
      const keys = useRef({ selected: null, close: () => {} })
      // The task whose chat pane is open; the drawer selection, filters and scroll survive it.
      const [chatId, setChatId] = useState(null)
      const chatReturn = useRef(null)
      // Toolbar: Search reveals its field, Filter opens milestone chips + inbox triggers, Settings opens SettingsForm.
      const [searchOpen, setSearchOpen] = useState(false)
      const [filterOpen, setFilterOpen] = useState(false)
      const [settingsProjectId, setSettingsProjectId] = useState(null)
      const settingsOpen = projectId !== null && settingsProjectId === projectId
      const [toolIds] = useState(() => {
        toolbarIds += 1
        return { search: `rb-kb-search-${toolbarIds}`, filter: `rb-kb-filter-${toolbarIds}`, settings: `rb-kb-settings-${toolbarIds}` }
      })
      const searchButtonRef = useRef(null)
      const filterButtonRef = useRef(null)
      const popoverRef = useRef(null)
      const settingsButtonRef = useRef(null)
      const settingsPopRef = useRef(null)
      const focusSearch = useRef(false)
      /** Reveal the search field and focus it (now if it is mounted, else once it is). */
      const openSearch = () => {
        setSearchOpen(true)
        if (searchRef.current !== null && searchRef.current !== undefined) searchRef.current.focus?.()
        else focusSearch.current = true
      }
      useEffect(() => {
        if (!focusSearch.current || searchRef.current === null || searchRef.current === undefined) return
        focusSearch.current = false
        searchRef.current.focus?.()
      })
      const closeFilter = (restore) => {
        setFilterOpen(false)
        if (restore) filterButtonRef.current?.focus?.()
      }
      const closeSettings = (restore) => {
        setSettingsProjectId(null)
        if (restore) settingsButtonRef.current?.focus?.()
      }
      useOutsidePointerDown(filterOpen, popoverRef, filterButtonRef, () => setFilterOpen(false))
      useOutsidePointerDown(settingsOpen, settingsPopRef, settingsButtonRef, () => setSettingsProjectId(null))
      const refreshFeedbackCounts = useCallback(() => {
        if (projectId === null) return
        loadFeedbackCounts(projectId).then(() => setFeedbackCountsTick(value => value + 1), () => {})
      }, [projectId])
      useEffect(() => {
        if (filterOpen && projectId !== null) refreshFeedbackCounts()
      }, [filterOpen, projectId, refreshFeedbackCounts])
      const [agentsProjectId, setAgentsProjectId] = useState(null)
      const agentsButtonRef = useRef(null)
      const agentsDialogRef = useRef(null)
      const bindAgentsDialog = useCallback((dialog) => {
        agentsDialogRef.current = dialog
        if (dialog !== null && !dialog.open) dialog.showModal()
      }, [])
      const agentsOpen = projectId !== null && agentsProjectId === projectId
      const agentsDirty = useRef(false)
      const [agentsBlocked, setAgentsBlocked] = useState(false)
      const onAgentsDraft = useCallback((dirty) => {
        agentsDirty.current = dirty
        if (!dirty) setAgentsBlocked(false)
      }, [])
      useEffect(() => {
        if (agentsOpen || agentsProjectId === null) return
        // The project changed under the modal: React removed it without a close event.
        setAgentsProjectId(null)
        agentsDirty.current = false
        setAgentsBlocked(false)
        settingsButtonRef.current?.focus?.()
      }, [projectId, agentsOpen, agentsProjectId])
      /** Close unless an agent form is open; then say why and keep it. */
      const closeAgents = () => {
        if (agentsDirty.current) {
          setAgentsBlocked(true)
          return
        }
        agentsDialogRef.current?.close()
      }

      useEffect(() => () => {
        startRun.current.cancelled = true
      }, [])
      // Opened from the sidebar: the button that had focus is gone, so focus lands here, not on <body>.
      useEffect(() => {
        if (focusOnMount) rootRef.current?.focus?.({ preventScroll: true })
      }, [])
      useCapabilities(setCapabilities)
      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30_000)
        return () => clearInterval(timer)
      }, [])

      const perform = usePerform(setBusy, setActionError, setNotice)
      const pilotForge = forgePilot(forge, perform)
      const open = useCallback((id) => {
        const active = globalThis.document?.activeElement
        returnFocus.current = { id, opener: active !== null && typeof active === 'object' ? active : null }
        // A card clicked while a chat is open closes the chat (scroll restores) and opens its drawer instead.
        if (chatReturn.current !== null) {
          chatReturn.current.focus = false
          setChatId(null)
        }
        setMilestoneInbox(null)
        setFeedback(current => (current !== null && current.taskId !== id ? null : current))
        setSelectedId(id)
      }, [])
      const close = useCallback(() => {
        setSelectedId(null)
        setFeedback(null)
      }, [])
      const closeMilestoneInbox = useCallback(() => {
        setMilestoneInbox(null)
        filterButtonRef.current?.focus?.()
      }, [])
      const openMilestoneInbox = (milestoneId) => {
        setFilterOpen(false)
        setSettingsProjectId(null)
        setSelectedId(null)
        setFeedback(null)
        if (chatReturn.current !== null) {
          chatReturn.current.focus = false
          setChatId(null)
        }
        setMilestoneInbox({ projectId, milestoneId })
      }
      /** Open a task's chat, remembering what Back/close restores: scroll positions and the opener. */
      const openChat = useCallback((id) => {
        // Switching chats keeps the snapshot of the first open until the pane finally closes.
        if (chatReturn.current !== null) {
          setChatId(id)
          return
        }
        const active = globalThis.document?.activeElement
        const scrolls = []
        const remember = (element) => {
          if (element === null || typeof element !== 'object' || scrolls.some(entry => entry.element === element)) return
          scrolls.push({ element, top: Number(element.scrollTop) || 0, left: Number(element.scrollLeft) || 0 })
        }
        remember(scrollerRef.current)
        for (let element = rootRef.current, depth = 0; element !== null && element !== undefined && depth < 8; element = element.parentElement, depth += 1) {
          remember(element)
        }
        chatReturn.current = { id, opener: active !== null && typeof active === 'object' ? active : null, scrolls }
        setChatId(id)
      }, [])
      const closeChat = useCallback(() => setChatId(null), [])
      const activeInboxId = projectId !== null && milestoneInbox?.projectId === projectId ? milestoneInbox.milestoneId : null
      useEffect(() => {
        keys.current = chatId !== null
          ? { selected: chatId, close: closeChat, chat: true }
          : selectedId !== null
            ? { selected: selectedId, close }
            : { selected: activeInboxId, close: closeMilestoneInbox }
      })
      // A closed chat restores the board's scroll if the pane hid the board (compact, narrow);
      // beside a wide pane the board stayed visible, so the user's own scrolling is kept.
      // Focus then goes to its Chat button (else the opener, else the board).
      useEffect(() => {
        if (chatId !== null || chatReturn.current === null) return
        const { id, opener, scrolls, focus = true } = chatReturn.current
        chatReturn.current = null
        if (chatHidesBoard(compact)) {
          for (const { element, top, left } of scrolls) {
            try {
              element.scrollTop = top
              element.scrollLeft = left
            } catch {
              // Scroll is a convenience.
            }
          }
        }
        // A drawer shown in its place (newly opened, or selected underneath and back now) takes focus itself.
        if (!focus || selectedId !== null) return
        try {
          const root = rootRef.current
          const button = [...(root?.querySelectorAll?.('[data-kanban-chat]') ?? [])].find(element => element.getAttribute?.('data-kanban-chat') === id)
          const target = button ?? (opener?.isConnected === true && opener !== globalThis.document?.body ? opener : root)
          target?.focus?.({ preventScroll: true })
        } catch {
          // Focus is a convenience.
        }
      }, [chatId])

      // A compact tab may stay mounted while hidden. Its shortcuts are local;
      // the full board's document listener also leaves compact events alone.
      const onBoardKey = (event) => {
        // The embedded conversation owns its own keys (Escape, '/'); the pane header does not.
        if (event?.target?.closest?.('.rb-kb-chatbody')) return
        let action = kanbanKeyAction(event, { selected: keys.current.selected })
        if (action === null) return
        // '/' typed in the pane is the pane's. While the pane hides the board (compact, narrow),
        // its search is hidden too, so '/' is left alone; beside a wide pane the search stays visible.
        if (action === 'search' && (event?.target?.closest?.('.rb-kb-chat') || (keys.current.chat === true && chatHidesBoard(compact)))) return
        // The header has no text to lose: Escape on its selector closes the pane at once.
        if (action === 'blur' && event?.target?.closest?.('.rb-kb-chat')) action = 'close'
        event.preventDefault?.()
        if (action === 'close') keys.current.close()
        else if (action === 'blur') event.target?.blur?.()
        else openSearch()
      }
      useEffect(() => {
        const doc = globalThis.document
        if (compact || typeof doc?.addEventListener !== 'function') return undefined
        const onKey = (event) => {
          const root = rootRef.current
          if (root == null || root.isConnected === false || event.target?.closest?.('.rb-kb-sidebar')) return
          if (agentsDialogRef.current?.open) return
          onBoardKey(event)
        }
        doc.addEventListener('keydown', onKey)
        return () => doc.removeEventListener?.('keydown', onKey)
      }, [compact])

      // A closed drawer gives focus back to its card, else to what opened it, else to the board.
      useEffect(() => {
        if (selectedId !== null || returnFocus.current === null) return
        const { id, opener } = returnFocus.current
        returnFocus.current = null
        try {
          const root = rootRef.current
          // Never steal focus the user moved elsewhere (e.g. into search) meanwhile.
          const active = globalThis.document?.activeElement
          const drawer = root?.querySelector?.('[data-kanban-drawer]')
          if (active !== null && active !== undefined && active !== globalThis.document?.body && active.isConnected !== false
            && !(drawer?.contains?.(active) ?? false)) return
          // A card inside a collapsed column or a closed pilot card is hidden; focus its opener instead.
          const card = [...(root?.querySelectorAll?.('[data-kanban-task]') ?? [])]
            .find(element => element.getAttribute('data-kanban-task') === id && element.getClientRects?.().length > 0)
          const target = card ?? (opener?.isConnected === true && opener !== globalThis.document?.body ? opener : root)
          target?.focus?.()
        } catch {
          // Focus is a convenience.
        }
      }, [selectedId])

      const forgeData = forge.ready === true ? forge.data : null
      const model = kanbanModel(view, { query, hidden, pilotRuns: pilotData.pilots, forge: forgeData })
      const done = useDoneColumn(query, model.columns.done.length)
      const pilotActions = usePilotCardActions({ pilots: pilotData.pilots, compact, projectId, onOpenFull, showPilot, openSession, openTask: open, refresh: pilotData.refresh, setNotice, setActionError, t, forge: pilotForge })
      const selected = selectedId === null ? undefined : model.cards.get(selectedId)
      // A task that left the roadmap closes its drawer for good (it does not pop back if it returns).
      const selectionGone = selectedId !== null && view !== null && selected === undefined
      useEffect(() => {
        if (selectionGone) close()
      }, [selectionGone])
      const masterOpen = chatId === MASTER_CHAT
      const chatTask = chatId === null || masterOpen ? undefined : model.index.get(chatId)
      const chatGone = chatId !== null && !masterOpen && view !== null && chatTask === undefined
      useEffect(() => {
        if (chatGone) closeChat()
      }, [chatGone])
      const chatOpen = view !== null && (chatTask !== undefined || masterOpen)
      const activeQaTask = chatOpen
        ? (chatTask?.status === 'review' ? chatTask : null)
        : (selected?.task ?? null)
      const qaRefreshKey = activeQaTask !== null
        ? `${activeQaTask.status}:${activeQaTask.lastSummary ?? ''}:${updatedAtOf(activeQaTask) ?? ''}`
        : ''
      const qaReports = useTaskQaReports(viewProject, activeQaTask?.id ?? null, qaRefreshKey)
      const onboarding = useOnboarding({ store, projectId, view, chatId, openChat, compact })
      // The picker follows the projects the Host knows.
      useEffect(() => {
        if (projectId !== null) onRefreshProjects?.()
      }, [projectId])
      const { handlers, begin } = taskHandlers({
        store, projectId, view, perform, t, setNotice, setActionError, openSession, capabilities,
        startingId, setStartingId, startRun, qaReports,
        openFeedback: (milestoneId, taskId) => setFeedback({ milestoneId, taskId: taskId ?? null, nonce: ++captureRequests }),
        forge, forgePanel: (session, url) => forgePanelPort?.(session, url),
      })
      if (compact && begin !== null) {
        const scope = claimScope(sessionStore, store, sessionId)
        if (scope.allowed) {
          handlers.ownTaskId = scope.ownTaskId
          handlers.claimHere = id => { begin(id, { mode: 'current', sessionId }).catch(() => {}) }
        }
      }
      // Manual Reload re-reads the board and the projects the Host knows.
      const reload = () => perform(() => { onRefreshProjects?.(); return reloadProject(store, projectId) }).catch(() => {})
      // Native modal handles focus containment and Escape, even when a task drawer is open.
      // DSH's global shortcut dispatcher listens on window and does not treat a native
      // <dialog> as modal, so keys typed here must not bubble past it.
      const agentsDialog = !agentsOpen ? null : h('dialog', {
        key: `agents:${projectId}`, ref: bindAgentsDialog, className: 'rb-kb-agents-dialog',
        role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'rb-kb-agents-title',
        onKeyDown: (event) => event.stopPropagation?.(),
        onCancel: (event) => {
          if (!agentsDirty.current) return
          event.preventDefault?.()
          setAgentsBlocked(true)
        },
        onClose: () => {
          // A browser may refuse to cancel a repeated Escape; reopen rather than drop the form.
          const dialog = agentsDialogRef.current
          if (agentsDirty.current && dialog !== null && dialog !== undefined && dialog.isConnected !== false) {
            if (!dialog.open) dialog.showModal()
            setAgentsBlocked(true)
            return
          }
          setAgentsProjectId(null)
          agentsDirty.current = false
          setAgentsBlocked(false)
          settingsButtonRef.current?.focus?.()
        },
      },
      h('div', { className: 'rb-kb-drawerhead' },
        h('h2', { id: 'rb-kb-agents-title', className: 'rb-section-title' }, t('kanban.subagents')),
        h('span', { className: 'rb-grow' }),
        h('button', {
          type: 'button', className: 'rb-btn rb-btn-icon', 'aria-label': t('kanban.subagentsClose'), title: t('kanban.subagentsClose'),
          onClick: closeAgents,
        }, h(Glyph, { name: 'x', size: 14 }))),
      h('div', { className: 'rb-kb-drawerbody' },
        agentsBlocked ? h('p', { className: 'rb-notice', role: 'alert' }, t('kanban.subagentsUnsaved')) : null,
        h(AgentsPanel, { projectId, t, embedded: true, onDraftChange: onAgentsDraft, agentsRevision: view?.agentsRevision })))
      const clearFilters = () => {
        setQuery('')
        setHidden([])
      }
      const searchVisible = searchOpen || query !== ''
      const activeFilters = model.chips.filter(chip => chip.hidden).length + (query.trim() === '' ? 0 : 1)
      // Any active filter is said on the board, even when every task still matches it.
      const filtered = activeFilters > 0
      // Filters that leave nothing: say so (with a way out) instead of five empty columns.
      const noResults = filtered && model.total > 0 && model.shown === 0
      const filterName = activeFilters === 0 ? t('kanban.filters') : t('kanban.filtersActive', { count: activeFilters })
      const reloadName = busy ? t('reloading') : t('reload')
      const onFilterKey = (event) => {
        if (event?.key !== 'Escape' || !filterOpen) return
        event.preventDefault?.()
        event.stopPropagation?.()
        closeFilter(true)
      }
      const onSettingsKey = (event) => {
        if (event?.key !== 'Escape' || !settingsOpen) return
        event.preventDefault?.()
        event.stopPropagation?.()
        closeSettings(true)
      }
      // The board's Clear filters (status row, no-results line) unmounts itself: hand focus to the Filter button, which stays.
      const clearOnBoard = () => {
        clearFilters()
        filterButtonRef.current?.focus?.()
      }
      const clearButton = () => h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: clearOnBoard }, t('kanban.clearFilters'))
      // The popover's Clear filters unmounts itself: hand focus to a chip that stays, so Escape still closes the popover.
      const clearInPopover = () => {
        clearFilters()
        const chip = popoverRef.current?.querySelector?.('.rb-kb-chip')
        if (chip !== null && chip !== undefined) chip.focus?.()
        else filterButtonRef.current?.focus?.()
      }
      const onFilterBlur = (event) => {
        const next = event?.relatedTarget
        if (next === null || next === undefined) return
        if (popoverRef.current?.contains?.(next) || filterButtonRef.current?.contains?.(next)) return
        if (popoverRef.current != null && next.contains?.(popoverRef.current)) return
        setFilterOpen(false)
      }
      const onSettingsBlur = popoverBlurHandler(settingsPopRef, settingsButtonRef, () => setSettingsProjectId(null))
      const feedbackCounts = projectId === null ? undefined : FEEDBACK_COUNTS.get(projectId)
      const pilotTrigger = projectId === null ? null : PilotToolbar({
        compact, pilotOpen, pilotStartOpen: pilotPanel?.openStart === true, pilotAttention, pilotButtonRef, showPilot, closePilot, onOpenFull, projectId, t,
      })
      const tools = h('div', { className: 'rb-kb-tools' },
         compact ? null : h(RoadmapCreateTools, { store, projectId, view, t, fallbackRequest: onboarding.editorRequest }),
        view === null ? null : h('button', {
          type: 'button', ref: searchButtonRef, className: `rb-btn rb-kb-tool${searchVisible ? ' rb-kb-tool-active' : ''}`,
          'aria-label': t('kanban.search'), title: t('kanban.search'), 'aria-expanded': searchVisible,
          'aria-controls': searchVisible ? toolIds.search : undefined, 'aria-keyshortcuts': '/',
          // Never hide an active query: with text the toggle only refocuses the field.
          onClick: () => (searchVisible && query === '' ? setSearchOpen(false) : openSearch()),
        }, h(Glyph, { name: 'search', size: 16 })),
        view === null ? null : h('button', {
          type: 'button', ref: filterButtonRef, className: `rb-btn rb-kb-tool${activeFilters > 0 ? ' rb-kb-tool-active' : ''}`,
          'aria-label': filterName, title: filterName, 'aria-expanded': filterOpen, 'aria-haspopup': 'dialog',
          'aria-controls': toolIds.filter, onKeyDown: onFilterKey, onBlur: onFilterBlur,
          onClick: () => {
            setSettingsProjectId(null)
            setFilterOpen(value => !value)
          },
        }, h(Glyph, { name: 'filter', size: 16 }),
        activeFilters === 0 ? null : h('span', { className: 'rb-kb-badge', 'aria-hidden': 'true' }, String(activeFilters))),
        view === null || !filterOpen ? null : kanbanFilterPopover({
          id: toolIds.filter, popoverRef, chips: model.chips, counts: feedbackCounts, activeFilters,
          onToggleChip: id => setHidden(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id])),
          onOpenInbox: openMilestoneInbox, onClear: clearInPopover, onKeyDown: onFilterKey, onBlur: onFilterBlur, t,
        }),
        h('button', {
          // Busy keeps it focusable (aria-disabled, not disabled) so focus is not dropped and Reloading… is announced.
          type: 'button', className: 'rb-btn rb-kb-tool', disabled: projectId === null, 'aria-busy': busy,
          'aria-disabled': busy ? 'true' : undefined,
          'aria-label': reloadName, title: reloadName, onClick: () => { if (!busy) reload() },
        }, h('span', { className: busy ? 'rb-kb-toolglyph rb-kb-spin' : 'rb-kb-toolglyph', 'aria-hidden': 'true' },
          h(Glyph, { name: 'refresh', size: 16 }))),
        h('button', {
          type: 'button', ref: settingsButtonRef, className: `rb-btn rb-kb-tool${settingsOpen ? ' rb-kb-tool-active' : ''}`,
          disabled: projectId === null, 'aria-label': t('kanban.settings'), title: t('kanban.settings'),
          'aria-expanded': settingsOpen, 'aria-haspopup': 'dialog', 'aria-controls': settingsOpen ? toolIds.settings : undefined,
          onKeyDown: onSettingsKey, onBlur: onSettingsBlur,
          onClick: () => {
            setFilterOpen(false)
            setSettingsProjectId(current => (current === projectId ? null : projectId))
          },
        }, h(Glyph, { name: 'settings', size: 16 })),
        !settingsOpen ? null : kanbanSettingsPopover({
          id: toolIds.settings, popoverRef: settingsPopRef, view, busy,
          onClose: () => closeSettings(true),
           onSave: patch => perform(() => saveSettings(store, projectId, patch)),
           onAgents: () => setAgentsProjectId(projectId),
           syncContent: h(ForgeSyncSettings, { view, data: forge.data, busy, onSave: saveSettings.bind(null, store), t }),
           skillsContent: h(PilotSkillsSettings, {
             projectId, skills: pilotData.skills, refresh: pilotData.refresh, store, busy,
             configVersion: view?.project?.configVersion ?? 1, loadError: pilotData.skillsError, onRetry: pilotData.refresh,
             roundCap: view?.project?.pilotConfig?.maxGoalRounds ?? null, t,
           }),
          onKeyDown: onSettingsKey, onBlur: onSettingsBlur, t,
        }),
        h('button', { type: 'button', className: `rb-btn rb-kb-tool${masterOpen ? ' rb-kb-tool-active' : ''}`, disabled: projectId === null,
          'aria-label': t('master.open'), title: t('master.open'), 'aria-pressed': masterOpen, onClick: () => openChat(MASTER_CHAT) }, h(Glyph, { name: 'chat', size: 16 })),
        compact ? h('button', {
          type: 'button', className: 'rb-btn rb-kb-tool rb-kb-full', disabled: projectId === null,
          'aria-label': t('kanban.openFull'), title: t('kanban.openFull'),
          onClick: () => {
            try { onOpenFull(projectId); setActionError(null) }
            catch { setActionError(new BoardError('open-board-failed', t('error.open-board-failed'))) }
          },
        }, h(Glyph, { name: 'expand', size: 16 })) : null)
      const header = h('header', { className: 'rb-kb-head' },
        h(KanbanHeader, { state, projects, model, onSelectProject, t, lead: pilotTrigger }, tools),
        view === null || (!searchVisible && !filtered) ? null : h('div', { className: 'rb-kb-filters' },
          !searchVisible ? null : h('label', { className: 'rb-kb-search', id: toolIds.search },
            h(Glyph, { name: 'search', size: 14 }),
            h('input', {
              ref: searchRef, type: 'search', value: query, placeholder: t('kanban.searchPlaceholder'),
              'aria-label': t('kanban.search'), 'aria-keyshortcuts': '/', autoComplete: 'off', spellCheck: false,
              onChange: (event) => setQuery(String(event.target.value ?? '')),
              onKeyDown: (event) => {
                if (event.key !== 'Escape') return
                event.preventDefault?.()
                // Text first; an empty field folds back into its button.
                if (query !== '') {
                  setQuery('')
                  return
                }
                setSearchOpen(false)
                searchButtonRef.current?.focus?.()
              },
            })),
          // The filter state stays on the board, not only inside the popover.
          !filtered ? null : h('span', { className: 'rb-row' },
            h('span', { className: 'rb-caption', role: 'status' }, t('kanban.filtered', { shown: model.shown, total: model.total })),
            clearButton())),
        PilotAttention({ pilots: waitingPilots, error: pilotData.error, onRetry: pilotData.refresh,
          onOpen: compact ? id => onOpenFull?.(projectId, id) : showPilot, t }),
        view === null ? null : h(KanbanAttention, { model, onOpen: open, onChat: openChat, t }))

      const rootProps = { className: `${compact ? 'rb-kb rb-kb-compact' : 'rb-kb'}${chatOpen ? ' rb-kb-chatopen' : ''}`, ref: rootRef, tabIndex: -1,
        'data-roadmap-kanban': '', onKeyDown: compact ? onBoardKey : undefined }
      if (view === null) {
        return h('div', rootProps, header, agentsDialog, h(ErrorLine, { error: actionError, t }),
          h('div', { className: 'rb-kb-status' },
            state.loadError !== null
              ? h('div', { className: 'rb-card' },
                  h('h3', { className: 'rb-section-title' }, t('error.title')),
                  h(ErrorLine, { error: state.loadError, t }),
                  h('button', {
                    type: 'button', className: 'rb-btn', style: { marginTop: '6px' },
                    onClick: () => {
                      onRefreshProjects?.()
                      perform(() => retry(store)).catch(() => {})
                    },
                  }, t('retry')))
              : h('p', { className: 'rb-notice', role: 'status' }, t('loading'))))
      }

      // Columns and the milestone jumps, so the pilot drawer can sit beside them.
      const mainContent = h('div', { className: 'rb-kb-mainboard' },
          !compact || model.chips.length + model.total === 0 || noResults ? null : h('div', { className: 'rb-kb-jumps', role: 'group', 'aria-label': t('kanban.jumpColumns') },
            KANBAN_COLUMNS.map(id => {
              const name = t(`kanban.column.${id}`)
              const count = model.columns[id].length + (id === 'running' ? model.pilotCards.length : 0)
              return h('button', {
                key: id, type: 'button', className: `rb-btn rb-kb-jump rb-kb-c-${id}`, 'data-kanban-jump': id,
                'aria-label': t('kanban.columnLabel', { name, count }), onClick: () => jumpToColumn(scrollerRef.current, id),
              }, h(Glyph, { name: COLUMN_GLYPH[id], size: 12 }), h('span', null, name), h('span', { className: 'rb-kb-count' }, count))
            })),
          model.chips.length + model.total === 0
            ? h(BlankBoard, { ...onboarding, t })
            : noResults
              ? h('p', { className: 'rb-notice rb-kb-notice rb-kb-noresults' }, h('span', null, t('kanban.noResults')), clearButton())
              : h('div', { className: 'rb-kb-board', ref: scrollerRef }, KANBAN_COLUMNS.map(id => h(KanbanColumn, {
                key: id, id, cards: model.columns[id], t, busy, startingId, selectedId, compact,
                pilotCards: id === 'running' ? model.pilotCards : [], pilotActions, doneGroups: model.doneGroups, projectId, kanbanForge: pilotForge,
                collapsed: id === 'done' && done.collapsed,
                onToggle: id === 'done' ? done.toggle : undefined,
                onOpen: open,
                onStart: typeof handlers.start === 'function' ? handlers.start : undefined,
                onChat: openChat,
              }))),
      )
      const inboxMilestone = activeInboxId === null ? undefined : validMilestones(view).find(item => item.id === activeInboxId)
      const inboxChip = activeInboxId === null ? undefined : model.chips.find(chip => chip.id === activeInboxId)
      // The full board reserves its header beside an open drawer (see .rb-kb-draweropen).
      if (!compact && (selected !== undefined || inboxMilestone !== undefined) && !chatOpen) rootProps.className += ' rb-kb-draweropen'
      return h('div', rootProps,
        header, agentsDialog,
        selected !== undefined ? null : h(ErrorLine, { error: actionError, t }),
        selected !== undefined || notice === null ? null : h('p', { className: 'rb-notice rb-notice-ok rb-kb-notice', role: 'status' }, notice),
        state.streamError === null ? null : h('p', { className: 'rb-notice rb-kb-notice', role: 'status' },
          state.reconnectDelayMs === null ? t('connection.reconnecting')
            : `${t('connection.reconnecting')} ${Math.round(state.reconnectDelayMs / 1000)}s`),
        h(ErrorsBlock, { errors: onboarding.errors, t }),
        // One wrapper for both states: remounting mainContent would reset a collapsed
        // pilot group and the columns' scroll whenever the pilot drawer opens or closes.
        h('div', { className: pilotOpen && projectId !== null ? 'rb-kb-pilotwrap' : 'rb-kb-nowrap' },
          mainContent,
          pilotOpen && projectId !== null ? h(PilotBoardSection, {
             key: projectId, view, projectId, store, compact, t, openChat, openSession, pilotData: { ...pilotData, forge: pilotForge },
             selectedPilotId: pilotPanel.selectedPilotId, onSelectPilot: showPilot,
             onOpenStart: () => showPilot(pilotPanel.selectedPilotId, true),
             openStart: pilotPanel.openStart, onCloseStart: () => showPilot(pilotPanel.selectedPilotId),
             onOpenSettings: () => { setSettingsProjectId(projectId); settingsButtonRef.current?.focus?.() },
             onClose: closePilot,
          }) : null),
        h(DroppedGroup, { milestones: droppedMilestones(view), t }),
        selected === undefined || chatOpen ? null : h(KanbanDrawer, {
          key: `drawer:${selected.task.id}`, card: selected, model, view, projectId, now, busy, handlers, t, forge: handlers.forge,
          feedback: feedback !== null && feedback.taskId === selected.task.id ? feedback : null,
          notice, actionError, onClose: close, onChat: openChat, sessions: capabilities?.start === true,
          onFeedbackLinked: () => { reloadProject(store, projectId).catch(() => {}) },
        }),
        selected !== undefined || chatOpen || inboxMilestone === undefined || projectId === null ? null : h(KanbanMilestoneInboxDrawer, {
          key: `ms-inbox:${projectId}:${inboxMilestone.id}`, milestone: inboxMilestone,
          swatch: inboxChip?.swatch ?? 'rb-kb-m0', model, view, projectId,
          openSession: handlers?.openSession, sessions: capabilities?.start === true,
          onClose: closeMilestoneInbox,
          onFeedbackLinked: () => { reloadProject(store, projectId).catch(() => {}) },
          onFeedbackChanged: refreshFeedbackCounts, t,
        }),
        chatOpen && masterOpen ? h(MasterPane, { key: `master:${projectId}`, projectId, projectName: String(view?.project?.repoName || projectId), chat, openSession, compact, onClose: closeChat, t, version: view }) : null,
        chatOpen && !masterOpen ? h(TaskChatPane, {
          key: `chat:${chatTask.id}`, task: chatTask, chat, openSession, compact, onClose: closeChat, t,
          project: handlers.project, integrating: handlers.integrating, onApprove: handlers.approve, disabled: busy,
          qa: handlers.qaReports, forge: handlers.forge, onOpenPanel: handlers.openChangeRequestPanel,
          onForgeOpen: handlers.openChangeRequest, onForgeMerge: handlers.mergeChangeRequest, onForgeRetry: handlers.retryChangeRequest,
          // Approve without merging lives in the drawer: open it as a card click does (closes the chat).
          onOpenTask: open,
        }) : null)
    }
