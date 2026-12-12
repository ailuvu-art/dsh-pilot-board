    /* ── one-pass render (the unit test drives it; also usable from a console) ── */

    /**
     * Seed one Session's store with a BoardView (or a failure) and render the
     * board for it, calling each function component once with its props (the
     * hooks return their initial value). Every element reached must build
     * without throwing.
     * @param {object | null} view a BoardView as the HTTP API sends it
     * @param {(key: string, params?: Record<string, unknown>) => string} [customT]
     * @param {string} [sessionId] whose store to seed
     * @param {{ code: string, message: string } | null} [loadError]
     * @param {(sessionId: string) => unknown} [openSession]
     * @param {{ start: boolean }} [capabilities] seeds the page-load capabilities cache
     * @returns {number} how many elements were rendered
     */
    function renderSnapshot(view, customT = t, sessionId = 'render-session', loadError = null, openSession = (id) => id, capabilities = { start: true }) {
      CAPABILITIES = capabilities?.start === true ? { start: true } : null
      const store = storeFor(sessionId)
      if (view === null) {
        store.view = null
        store.loadError = loadError
        if (store.projectId === null && loadError === null) {
          store.loadError = new BoardError('missing-session', 'This tab needs a Session to resolve its project.')
        }
      } else {
        store.view = view
        if (typeof view.project?.projectId === 'string') store.projectId = view.project.projectId
        store.loadError = null
      }
      publish(store)
      let count = 0
      const seen = new Set()
      const visit = (node, depth) => {
        if (node === null || node === undefined || typeof node === 'boolean' || depth > 60) return
        if (Array.isArray(node)) {
          for (const child of node) visit(child, depth)
          return
        }
        if (typeof node !== 'object') return
        count += 1
        if (typeof node.type === 'function') {
          if (seen.has(node.type)) return
          seen.add(node.type)
          visit(node.type(node.props ?? {}), depth + 1)
          return
        }
        visit(node.props?.children, depth + 1)
      }
      visit(KanbanBoard({ store, projects: [], onSelectProject: () => {}, sessionStore: store, sessionId, openSession, t: customT }), 0)
      return count
    }

    /**
     * Let the tests see the in-flight work state a surface would render:
     * every request start reports (store, start: boolean) to the current handler.
     */
    function watchWork(handler) {
      workHandler = handler
      return () => {
        if (workHandler === handler) workHandler = null
      }
    }

    /** Pieces the unit test drives through `face.testHooks`; `apply` stays the only entry the module system acts on. */
    function testHooks() {
      return {
        copy: COPY,
        t,
        /** The project agents section; `initial` seeds open/agents/models/draft. */
        agentLinks: (props) => AgentLinks(props),
        agentsPanel: (props) => AgentsPanel(props),
        /** One activity row (M7.3 labels it delegated or ad hoc). */
        agentRow: (props) => AgentRow(props),
        agentForm: (props) => AgentForm(props),
        agentModelSelect: AgentModelSelect,
        modelOptions,
        selectionValue,
        selectionFromValue,
        agentRequests: {
          models: loadModels,
          setModel: setAgentModel,
          list: (projectId) => loadAgents(projectId),
          save: (projectId, draft, baseVersion) => saveAgent(projectId, draft, baseVersion),
          remove: (projectId, name, baseVersion) => removeAgentRequest(projectId, name, baseVersion),
          sync: (projectId, action, body) => syncAgentsRequest(projectId, action, body),
        },
        renderSnapshot: (view, customT, sessionId, loadError, openSession, capabilities) => renderSnapshot(view, customT, sessionId, loadError, openSession, capabilities),
        /** Open a just-started session, retrying while the client does not list it; `wait` replaces the timer. */
        openWithRetry: (openSession, sessionId, options) => openWithRetry(openSession, sessionId, options),
        startNotice: (t, id, result) => startNotice(t, id, result),
        attentionContent: AttentionContent,
        /** A milestone inbox controller: `(projectId, milestoneId, onChange, { onLinked, onChanged })`. */
        feedbackInbox: createFeedbackInbox,
        /** The inbox body for a controller state (props: milestone, milestones, index, baseBranch, state, controls, t). */
        feedbackContent: (props) => FeedbackInboxContent(props),
        emptyInbox: () => emptyInbox(),
        /** Forget every unsent inbox draft and open inbox (a test's clean slate). */
        clearFeedbackDrafts: () => {
          FEEDBACK_DRAFTS.clear()
          OPEN_INBOXES.clear()
          LIVE_INBOXES.clear()
        },
        /** Call the mounted inbox component itself (for a hook harness). */
        feedbackInboxComponent: (props) => FeedbackInbox(props),
        compactRoadmap: CompactRoadmap,
        /** M12.3 stored roadmap: request builder, conflict diff, reorder, panel, tool. */
        /** M13.2 blank-board onboarding: the blank rule, the hook, the card and the per-page claims. */
        onboarding: { blankBoard, useOnboarding, blankCard: BlankBoard, claimed: ONBOARDING_CLAIMED, key: ONBOARDING_KEY },
        roadmapStore: { roadmapEditRequest, roadmapConflictChanges, roadmapTarget, movedIds, parseDepends, panel: RoadmapStorePanel, form: RoadmapForm, tool: RoadmapStoreTool, path: roadmapStorePath },
        /** 2026-12-08 `.roadmap/` sync: the status hook and the dialog card. */
        projectSync: { use: useProjectSync, section: ProjectSyncSection, statusLabel: projectSyncStatusLabel, path: projectSyncPath },
        /** Toolbar Add (manual milestone/task creation) and Mark as done's action filter. */
        quickCreate: QuickCreate,
        roadmapCreateTools: RoadmapCreateTools,
        quickCreateMilestones: (view) => quickCreateMilestones(view),
        actionsForTask: (task) => actionsForTask(task),
        /** M5.1 QA reports: the controller, the task filter and the views. */
        qaReportStore: createQaReportStore,
        taskQaStore: createTaskQaStore,
        emptyQaReports: (projectId) => emptyQaReports(projectId),
        emptyTaskQaReports: (projectId, taskId) => emptyTaskQaReports(projectId, taskId),
        qaReportsOf: (list, taskId) => qaReportsOf(list, taskId),
        qaMergeBanner: QaMergeBanner,
        qaSection: QaSectionView,
        qaReport: QaReportView,
        qaEvidenceItem: QaEvidenceItemView,
        taskCard: TaskCard,
        taskActions: TaskActions,
        /** Embedded task chat: the retained-target controller, the pane, and the child-slot body. */
        chatTarget: (getSessions, onChange) => createChatTarget(getSessions, onChange),
        taskChatPane: TaskChatPane,
        /** M10.5 Master pane: requests, the pane, a proposal card, the built-in master model row. */
        masterRequests, MASTER_CHAT, masterPane: MasterPane, proposalCard: ProposalCard, masterModelRow: MasterModelRow,
        /** M14.5 milestone pilot: requests, the board section, gates, strip and helpers. */
        pilotRequests, pilotStrip: PilotStrip, pilotGate: PilotGate,
        pilotPlanGate: PilotPlanGate, pilotReviewGate: PilotReviewGate, pilotQuestionGate: PilotQuestionGate,
        /** M17.2 PR/MRs through the DSH forge (client/665-forge.js). */
        forgeChangesAddress, forgeLinkState, forgeRowFor, forgeRequests, bindForgePanel, setForgePanelPort, forgeAction, forgePilot, usePilotCardActions,
        reviewBox: props => ReviewBox(props), forgeTaskRunner, taskSessionOf,
        kanbanCard: props => KanbanCard(props), kanbanModel, doneGroup: props => DoneGroup(props),
        changeRequestLink: props => ChangeRequestLink(props), forgeFailure: props => ForgeFailure(props),
        forgeTaskReview: props => ForgeTaskReview(props), forgeSyncSettings: props => ForgeSyncSettings(props),
        forgeMergeConfirmation: props => ForgeMergeConfirmation(props),
        pilotForgeGate: props => PilotForgeGate(props), pilotForgeFailureStatus: (pilot, forge, tr) => pilotForgeFailureStatus(pilot, forge, tr),
        pilotToolbar: PilotToolbar, pilotAttention: PilotAttention, pilotRunActions: PilotRunActions,
        pilotAgentsLine: PilotAgentsLine, pilotAttentionWhy, pilotSection: PilotBoardSection,
        pilotRunningCard: PilotRunningCard, pilotMergeNotices: (seen, pilots, t) => pilotMergeNotices(seen, pilots, t),
        pilotCardStatus: (pilot, t) => pilotCardStatus(pilot, t),
        pilotCleanupPending: pilot => pilotCleanupPending(pilot),
        pilotSkillsPanel: PilotSkillsPanel, pilotSkillsSettings: PilotSkillsSettings, pilotStartDialog: PilotStartDialog, pilotBranchName, pilotableMilestone, pilotRevisionDiff, pilotKeepFocus, pilotFocusLost,
        pilotPreviewAddress, bindPilotPreview, PilotDocumentRow,
        chatBoundary: ChatBoundary,
        glyphs: GLYPHS,
        taskConversation: TaskConversation,
        settingsForm: SettingsForm,
        integrationConfirmation: IntegrationConfirmation,
        integrationStatus: IntegrationStatus,
        /** Seed any store (a picked one too) with a BoardView and publish it. */
        seedView: (store, view) => {
          store.view = view
          if (typeof view?.project?.projectId === 'string') store.projectId = view.project.projectId
          store.loadError = null
          publish(store)
        },
        plainText: (source) => plainText(source),
        /** M9.1 Kanban: the column rule, the whole model, and the components. */
        kanbanColumn: (task, index) => kanbanColumn(task, index),
        kanbanKeyAction: (event, state) => kanbanKeyAction(event, state),
        kanbanModel: (view, filters) => kanbanModel(view, filters),
        /** M16: the Done column grouped by milestone. */
        doneGroupsOf: (cards, needle) => doneGroupsOf(cards, needle),
        useDoneColumn: (query, doneCount) => useDoneColumn(query, doneCount),
        doneGroup: (props) => DoneGroup(props),
        kanbanColumns: () => [...KANBAN_COLUMNS],
        pickProject: (projects, remembered) => pickProject(projects, remembered),
        kanbanPanel: KanbanPanel,
        kanbanBoard: KanbanBoard,
        kanbanColumnView: KanbanColumn,
        kanbanCard: KanbanCard,
        kanbanDrawer: KanbanDrawer,
        kanbanAttention: KanbanAttention,
        kanbanIcon: KanbanIcon,
        taskIndex: (view) => taskIndex(view),
        overallProgress: (view) => overallProgress(view),
        droppedMilestones,
        droppedGroup: DroppedGroup,
        claimScope: (sessionStore, store, sessionId) => claimScope(sessionStore, store, sessionId),
        actionsAllowed: (status) => actionsAllowed(status),
        relativeTime: (at, now, t) => relativeTime(at, now, t),
        timelineOfTask: (task) => timelineOfTask(task),
        /** One Session's store, as the surfaces see it. */
        store: (sessionId) => storeFor(sessionId),
        /** The store a header pick creates (no Session). */
        pickedStore: (projectId) => storeForProject(projectId),
        attachStore: (store) => attach(store),
        detachStore: (store) => detach(store),
        snapshot: (sessionId = 's1') => storeFor(sessionId).snapshot,
        /** Attach/detach like the mount effect (refcounted). */
        attach: (sessionId) => attach(storeFor(sessionId)),
        detach: (sessionId) => detach(storeFor(sessionId)),
        /** The store's own request functions, so a test can assert the wire format. */
        requests: {
          retry: (sessionId = 's1') => retry(storeFor(sessionId)),
          view: (projectId, sessionId = 's1') => selectProject(storeFor(sessionId), projectId),
          reload: (sessionId = 's1') => reloadProject(storeFor(sessionId), storeFor(sessionId).projectId),
          task: (taskId, action, body, sessionId = 's1') => {
            const store = storeFor(sessionId)
            return taskRequest(store, taskId, action, body ?? {}, store.projectId)
          },
          settings: (projectId, patch, sessionId = 's1') => saveSettings(storeFor(sessionId), projectId, patch),
          start: (taskId, body, sessionId = 's1') => {
            const store = storeFor(sessionId)
            return startRequest(store, taskId, body ?? {}, store.projectId)
          },
          /** GET /projects/:projectId/feedback, cached for the next board render. */
          feedbackCounts: (projectId) => loadFeedbackCounts(projectId),
          /** GET /capabilities through the page-load cache; `{ refresh: true }` skips it. */
          capabilities: (options) => loadCapabilities(options),
        },
        /** A store dropped entirely (a test's clean slate). */
        reset: (sessionId = 's1') => {
          const store = storeFor(sessionId)
          store.generation += 1
          closeStream(store)
          store.attached = 0
          store.mode = 'session'
          store.projectId = null
          store.view = null
          store.loadError = null
          store.streamError = null
          store.connected = false
          publish(store)
        },
        watchWork: (handler) => watchWork(handler),
        /** Drop every store (a test's clean slate between applies). */
        clear: () => {
          for (const store of STORES.values()) {
            store.generation += 1
            closeStream(store)
            store.listeners.clear()
            store.attached = 0
          }
          STORES.clear()
          workHandler = null
          CAPABILITIES = null
          FEEDBACK_COUNTS.clear()
          FEEDBACK_DRAFTS.clear()
          OPEN_INBOXES.clear()
          LIVE_INBOXES.clear()
          ONBOARDING_CLAIMED.clear()
        },
        /** What the transport does after a browser "online" event. */
        recover: () => recoverAll(),
        /** Late frames of a closed stream must not land: the body keeps its own handler. */
        framesOf: (store) => store.onFrame,
      }
    }

    // Attached after the face exists (a module-level const cannot be read early).
    face.testHooks = testHooks

    return face
  },
})
