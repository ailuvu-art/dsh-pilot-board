    /* ── registration ─────────────────────────────────────────────────────── */

    /**
     * Bind claimant-session navigation once per apply.
     *
     * `uiWorkspace` is deliberately NOT in `face.inject`: Cordis throws on an
     * undeclared read and holds activation until an injected service exists, so
     * a shell without it would lose the whole tab. It is found through
     * `ctx.get('uiWorkspace')` on every click (a plugin loaded later is still
     * seen); the lookup and the navigation share one try, and the returned
     * promise NEVER rejects — a failure is `{ ok: false, code }`, shown inline.
     *
     * `openSession(target)` takes `SessionTarget = SessionId | SubagentAddress`
     * and resolves `target.childSessionId` when given an address, so a
     * claimant's session id is passed as the plain string id. Its return value
     * is `void`; `retain` throws only for an id this client does not know
     * (deleted, or another device's session).
     * @param {any} ctx client root context
     * @returns {(sessionId: string) => Promise<{ok: true} | {ok: false, code: string}>}
     */
    function bindOpenSession(ctx) {
      return async (sessionId) => {
        try {
          const workspace = typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : undefined
          if (typeof workspace?.openSession !== 'function') return { ok: false, code: 'no-workspace' }
          workspace.openSession(sessionId)
          return { ok: true }
        } catch (error) {
          return { ok: false, code: error?.message === undefined || error.message === '' ? 'open-failed' : String(error.message) }
        }
      }
    }

    /**
     * The module system reads `apply`/`inject` from this bundle's exports, so
     * the plugin face is a module-level object (as dsh-working-note/client.js).
     */
    const face = {
      // Every service this apply REQUIRES is declared: Cordis throws on an
      // undeclared read and waits for an injected one that is missing.
      // `uiWorkspace` is optional, so it is resolved lazily in bindOpenSession.
      inject: ['slots', 'locale', 'sidebarRightTabs', 'layout'],
      apply(ctx) {
        // The module system reports activation failures without the reason.
        try {
          install(ctx)
        } catch (error) {
          console.error('[roadmap-board] activation failed', error)
          throw error
        }
      },
    }

    const TAB_ID = 'dsh-roadmap-board'
    const TAB_KIND = 'roadmap-board'

    /** One registration pass; every resource rides ctx effects. */
    function install(ctx) {
      ensureStyles()
      ctx.effect(() => () => removeStyles(), 'roadmap-board: styles')
      const locale = ctx.locale
      // A duplicate (namespace, locale) throws; during an HMR replacement the
      // previous instance may still hold ours for a few ticks, so a collision
      // means "already registered". Only that is swallowed — the binding below
      // happens either way, so a collision still gets real translations.
      try {
        ctx.effect(() => locale.register(NS, DICT), 'roadmap-board: copy')
      } catch (error) {
        if (!/already has locale/.test(String(error?.message ?? error))) throw error
        console.warn('[roadmap-board] copy already registered by a previous instance; reusing it')
      }
      // Bound translate: reads the active locale at call time. Never a key echo.
      const t = locale.bind(NS)

      if (ctx.sidebarRightTabs?.register !== undefined) ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TAB_ID,
        kind: TAB_KIND,
        keepMounted: true,
        priority: 'extension',
        title: () => t('tab.title'),
        guide: [{
          id: TAB_KIND,
          order: 40,
          title: () => t('tab.guide'),
          description: () => t('tab.guideDescription'),
        }],
      }), 'roadmap-board: tab type')

      // A store's stream, timers and listeners must not outlive the plugin.
      ctx.effect(() => () => {
        for (const store of STORES.values()) {
          store.generation += 1
          closeStream(store)
          store.listeners.clear()
        }
        STORES.clear()
        workHandler = null
        CAPABILITIES = null
        FEEDBACK_COUNTS.clear()
        FEEDBACK_DRAFTS.clear()
        OPEN_INBOXES.clear()
        LIVE_INBOXES.clear()
      }, 'roadmap-board: stores')

      // A Host that was unreachable (fetch throws, streams never open) recovers
      // when the browser says the network is back, without waiting out a timer.
      ctx.effect(() => {
        if (typeof window?.addEventListener !== 'function') return () => {}
        const onOnline = () => recoverAll()
        window.addEventListener('online', onOnline)
        return () => window.removeEventListener?.('online', onOnline)
      }, 'roadmap-board: transport recovery')

      // Resolved per click: a shell without the service answers { ok: false }.
      const openSession = bindOpenSession(ctx)

      // The shell's layout.selectPanel takes only the registered main key. Use
      // an in-memory request shared by both slots (including when already open).
      let panelRequest = { projectId: null, serial: 0 }
      const panelListeners = new Set()
      const subscribePanel = (listener) => {
        panelListeners.add(listener)
        return () => panelListeners.delete(listener)
      }
      const getPanelRequest = () => panelRequest
      const openFullBoard = (projectId) => {
        ctx.layout.selectPanel(PANEL_ID)
        rememberProject(projectId)
        panelRequest = { projectId, serial: panelRequest.serial + 1 }
        for (const notify of panelListeners) notify()
      }
      const recordManualProject = (projectId) => {
        if (panelRequest.projectId === null) return
        panelRequest = { ...panelRequest, projectId }
        for (const notify of panelListeners) notify()
      }
      function MainBoard({ chat }) {
        const { projectId, serial } = useSyncExternalStore(subscribePanel, getPanelRequest, getPanelRequest)
        return h(KanbanPanel, { key: serial, requestedProject: projectId, onManualProject: recordManualProject, openSession, chat, t })
      }

      // Embedded task chat. `sessions` is NOT in `face.inject`: this Cordis has
      // no optional inject, so a required one would hold the whole board in a
      // shell without it. It is resolved per open through `ctx.get`, and a
      // missing one is an explicit error in the pane, never a throw here.
      const getSessions = () => (typeof ctx.get === 'function' ? ctx.get('sessions') : undefined)
      /** The renderer's seat for one entry: its SessionProvider and child-slot renderSlot. */
      const chatSeat = (props, slot) => ({
        SessionProvider: props?.SessionProvider, renderSlot: props?.renderSlot, slot, getSessions,
      })

      ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NS,
        // The renderer injects SessionProvider + renderSlot for a session-scoped child.
        children: { [CHAT_SLOT_SIDEBAR]: { kind: 'single', scope: 'session' } },
      }, (props) => h(CompactRoadmap, {
        key: props?.sessionId, sessionId: props?.sessionId,
        openSession, onOpenFull: openFullBoard, chat: chatSeat(props, CHAT_SLOT_SIDEBAR),
        t,
      })))
      ctx.slots.inject(CHAT_SLOT_SIDEBAR, () => ctx.slots.register({ name: CHAT_SLOT_SIDEBAR }, TaskConversation))

      ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab.title', key: TAB_ID, locale: NS,
      }, (props) => h(TabTitle, { sessionId: props?.sessionId, t })))

      // M9.1: the Kanban board as a root-scoped main panel, opened from its
      // left-sidebar entry (the same id addresses both, as ui-schedule does).
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main', key: PANEL_ID, locale: NS,
        children: { [CHAT_SLOT_MAIN]: { kind: 'single', scope: 'session' } },
      }, (props) => h(MainBoard, { chat: chatSeat(props, CHAT_SLOT_MAIN) })))
      ctx.slots.inject(CHAT_SLOT_MAIN, () => ctx.slots.register({ name: CHAT_SLOT_MAIN }, TaskConversation))

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: PANEL_ID, order: 40, locale: NS, label: () => t('kanban.panel'),
      }, KanbanIcon))
    }

    /** The tab chip's live title: the roadmap title of THIS Session's store. */
    function TabTitle({ sessionId, t }) {
      // Attaching here too is what lets a title-only mount resolve the Session.
      const store = typeof sessionId === 'string' && sessionId !== '' ? storeFor(sessionId) : null
      const state = useBoard(store)
      const title = typeof state.view?.title === 'string' && state.view.title !== '' ? state.view.title : t('tab.title')
      return h('span', { title }, '▦ ', title)
    }

