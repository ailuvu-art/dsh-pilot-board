/** Host entry for dsh-pilot-board (SPEC.md). Plain ESM, no build step. */
import { createRequire } from 'node:module'
import { resolveConfig, DEFAULT_CONFIG } from './src/core/config.mjs'
import { ROUTE_AUTH, createRequestGuard } from './src/core/admission.mjs'
import { createGoalPort } from './src/features/pilot/goal-port.mjs'
import { createPilotStarter } from './src/features/pilot/starter.mjs'
import { createPilotMerger } from './src/features/pilot/merge.mjs'
import { createForgeSyncPorts } from './src/features/forge-sync/host.mjs'

const require = createRequire(import.meta.url)

export const name = 'roadmap-board'
export const inject = ['storageDomain']
export { resolveConfig, DEFAULT_CONFIG }

export let Config
try {
  const s = require('@deepseek-ai/schemastery')
  const z = s.default ?? s
  Config = z.object({
    baseBranch: z.string().default('main'),
    roadmapPath: z.string().default('ROADMAP.md'),
    pollIntervalMs: z.number().min(250).default(5000),
    gitTimeoutMs: z.number().min(250).default(5000),
    verifyTimeoutMs: z.number().min(1000).default(600000),
    maxEventsPerProject: z.number().min(10).default(5000),
    toolResultMaxChars: z.number().min(500).default(6000),
    autoReleaseOnError: z.boolean().default(true),
  })
} catch {
  Config = undefined
}

/**
 * Activate on the Host. Optional services are read via ctx.get: tools only where a
 * model runs, webServer/connection/sessionController only in the web composition.
 */
export async function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  const host = installHost(ctx, config)
  await host.ready
  // Cordis treats a non-function apply result as an effect disposer and rejects
  // any other value ("Invalid effect"); resolve to undefined. Tests use installHost.
}

export function installHost(ctx, config, domainSpecs) {
  const log = (m) => ctx.logger?.warn?.(m)
  const host = { config, service: null, feedback: null, integrator: null, pilotMerger: null, agents: null, registry: null, api: null, ready: null, disposed: false }
  /** @type {null | { close?: () => Promise<void> }} */
  let store = null
  let service = null
  // Registered before any await so an unload during activation still closes
  // the storage domain, and awaits the close so a quick reload can re-open it.
  ctx.effect(() => async () => {
    host.disposed = true
    await host.ready?.catch(() => {})
    // Stop merges that have not merged yet; let one past its merge record (M8.1).
    const mergers = [host.integrator, host.pilotMerger].filter(Boolean)
    if (mergers.length) {
      for (const merger of mergers) merger.stop()
      let timer
      await Promise.race([
        Promise.allSettled(mergers.map(merger => merger.settledAll())),
        new Promise((resolve) => { timer = setTimeout(resolve, 30_000) }),
      ]).finally(() => clearTimeout(timer))
    }
    await service?.close()
    await store?.close?.()
  }, 'roadmap-board: service')
  host.ready = (async () => {
    const [{ createRoadmapService }, { createTools }, lifecycle, { createStarter }, gitModule, { createFeedbackService }, { createActivityTracker, withActivity }, { createIntegrator }, { createAgentService }, { createFeedbackSessions }, { createModelsPort }, { createDelegationRegistry }, { createSpawner }, { markDelegated, renderRoster }] = await Promise.all([
      import('./src/service.mjs'), import('./src/tools.mjs'), import('./src/core/lifecycle.mjs'),
      import('./src/features/start/service.mjs'), import('./src/core/git.mjs'), import('./src/features/milestone-feedback/service.mjs'), import('./src/features/activity/service.mjs'),
      import('./src/features/integration/service.mjs'), import('./src/features/agents/service.mjs'), import('./src/features/milestone-feedback/sessions.mjs'), import('./src/features/agents/models-port.mjs'),
      import('./src/features/delegate/registry.mjs'), import('./src/features/delegate/spawner.mjs'), import('./src/features/delegate/model.mjs'),
    ])
    store = await openTable(ctx, domainSpecs)
    if (host.disposed) return
    const sessions = ctx.get('sessions')
    // Master agent ports, filled in below as each DSH service becomes available (M10.2).
    const masterPorts = {}
    // Delegation ports (M7.3), filled in once the agent service and storage exist.
    const delegatePorts = {}
    const pilotPorts = { goals: createGoalPort(ctx) }
    const projectSyncPorts = {}
    const forgeSyncPorts = createForgeSyncPorts(ctx, config)
    service = createRoadmapService({
      table: store.table,
      archives: store.archives,
      // M5.1 QA reports: tables, and the session a live sub-agent was delegated from.
      qaReports: store.qaReports,
      qaEvidence: store.qaEvidence,
      masterSessions: store.masterSessions,
      masterProposals: store.masterProposals,
      masterPorts,
      qaBlobs: store.qaBlobs,
      feedbackTable: store.feedback,
      projectSyncPorts,
      // M12.2: stored roadmap documents (lazy domain) and the feedback rows that reserve task ids.
      roadmaps: store.roadmaps,
      reservationsOf: store.feedback === undefined ? undefined : projectId => store.feedback.list(projectId),
      parseRoadmapDoc: (await import('./src/domain.mjs')).roadmapDocParser(),
      delegate: delegatePorts,
      pilots: store.pilots,
      pilotPorts,
      // M17.2: PR/MR rows and optional live DSH forge services.
      changeRequests: store.changeRequests,
      forgeSyncPorts,
      sessionParent: (id) => {
        const header = ctx.get('sessions')?.get?.(id)?.header
        return header?.origin === 'subagent' && typeof header.parentSession === 'string' ? header.parentSession : undefined
      },
      config,
      // Live sessions only: reopen hands a task back to a session that can act now.
      sessionExists: (id) => sessions?.get?.(id) !== undefined,
      deliverFeedback: lifecycle.createFeedbackDelivery(ctx, log),
      logger: { info: m => ctx.logger?.info?.(m), warn: log },
    })
    host.service = service
    await service.pilotHydrate().catch(error => log(`roadmap-board: could not load pilots: ${String(error?.message ?? error)}`))
    const onMerged = (projectId, label) => service.projectSyncAutoAfterMerge(projectId, label)
    forgeSyncPorts.onMerged = onMerged
    const pilotMerger = createPilotMerger({ service, config, logger: { warn: log }, onMerged })
    host.pilotMerger = pilotMerger
    // Approve merges the task branch and cleans up (M8.1).
    const integrator = createIntegrator({ service, config, logger: { warn: log }, onMerged })
    host.integrator = integrator
    // Human board feedback only: no agent tool reads or writes it.
    const feedback = createFeedbackService({
      table: store.feedback,
      readView: projectId => service.readView(projectId),
      knowsProject: projectId => service.listProjects().some(project => project.projectId === projectId),
      // M12.3: one write slot per project, and db-mode follow-ups written into the stored roadmap.
      serialize: service.serialize,
      roadmaps: { read: service.readRoadmapDoc, write: service.writeRoadmapDoc, publish: projectId => service.refresh(projectId, { force: true }) },
    })
    host.feedback = feedback
    // Stored agent definitions (M12.4) with board-owned mappings to live DSH models;
    // writes share the project write slot, and every change republishes the board.
    const models = createModelsPort(ctx)
    const agents = createAgentService({
      rootOf: projectId => service.projectRoot(projectId),
      mappings: store.agents ?? null,
      models,
      serialize: service.serialize,
      revision: service.bumpAgentsRevision,
      republish: service.republishShown,
      parseDirectory: (await import('./src/domain.mjs')).agentDirectoryParser(),
    })
    host.agents = agents
    masterPorts.agents = agents
    masterPorts.modelsPort = models
    delegatePorts.agents = agents
    delegatePorts.spawner = createSpawner(ctx)
    pilotPorts.spawner = delegatePorts.spawner
    pilotPorts.agents = agents
    const tracker = lifecycle.createTurnTracker()
    // In memory only: rebuilt from sessionQuery on the first view after a restart.
    const activity = createActivityTracker({
      query: () => ctx.get('sessionQuery'),
      isLive: (id) => ctx.get('sessions')?.get?.(id) !== undefined,
      archived: () => ctx.get('workspaceRegistry')?.archivedSessionIds,
      log,
    })
    // Subagents the board starts (M7.3); loaded on first lookup. A completed
    // load or a new record repaints the card, so a cold start corrects its labels.
    const registry = store.agents === undefined ? null : createDelegationRegistry(store.agents, {
      onChange: () => activity.touch(),
      log,
    })
    host.registry = registry
    delegatePorts.registry = registry
    // Below the root, a board-started subagent is labelled with its agent; every
    // other subagent is ad hoc once the registry can tell (M7.3).
    const labelledActivity = registry === null ? activity : {
      ...activity,
      activityOf: sessionId => markDelegated(activity.activityOf(sessionId), child => registry.delegationOf(child)),
    }
    masterPorts.activityOf = id => labelledActivity.activityOf(id)
    lifecycle.wireLifecycle(ctx, { service, config, log, tracker, activity })
    // The browser transport sees `activity` on claimed tasks; the tools keep the plain service.
    const boardService = withActivity(service, labelledActivity)

    const { createApiHandler, BASE_PATH } = await import('./src/api.mjs')
    if (host.disposed) return

    // tools / webServer / connection are optional and may be provided after this
    // plugin activates (cold start order). Reading them once with ctx.get left
    // the HTTP API unregistered after a restart; inject waits for them instead.
    whenAvailable(ctx, ['tools'], (scope) => {
      const tools = scope.get('tools')
      const cwdOf = (exec, strict) => ctx.get('workingDirectory')?.get(exec.agent.session) ?? (strict ? undefined : process.cwd())
      for (const def of createTools({ service, config, cwdOf, agents })) {
        scope.effect(() => tools.register(def), `roadmap-board: tool ${def.name}`)
      }
    })

    // The pilot session port needs no browser service, so the pilot starter and
    // its post-restart reconciliation do not depend on the HTTP API coming up.
    const deliverFeedbackMessage = lifecycle.createFeedbackDelivery(ctx, log)
    const sessionsPort = lifecycle.createSessionsPort(ctx, { tracker, deliver: deliverFeedbackMessage, cwdOf: (id) => cwdOfSession(ctx, id) })
    masterPorts.sessions = sessionsPort
    pilotPorts.sessions = sessionsPort
    const pilotStarter = createPilotStarter({
      service, git: gitModule, sessions: sessionsPort, goals: pilotPorts.goals,
      gitOptions: { timeoutMs: config.gitTimeoutMs }, rosterText: async projectId => renderRoster(await agents.roster(projectId)),
      // An origin-mode PR/MR merge journaled by forge-sync survives a restart (M17.2).
      mergeResumable: async row => {
        const approval = row.decisions?.findLast?.(item => item.gate === 'review' && item.decision === 'approve')
        return (await service.forgePilotMergeResumable?.(row.projectId, row.id, approval?.at ?? null)) === true
      },
      // A project-level Superpowers setup is committed on the pilot branch, so
      // the main checkout stays clean and the skills are reviewed with the work.
      installProjectSkills: async ({ projectId, worktree }) => {
        const { commitProjectSuperpowersInWorktree } = await import('./src/features/pilot/skills.mjs')
        const { missing } = await service.pilotSkillsStatus({ projectId })
        await commitProjectSuperpowersInWorktree({ worktree, missingOnly: missing })
        await service.pilotSkillsApplied({ projectId })
      },
    })
    // Reconciliation runs once the goal service and the session controller exist,
    // whenever that happens: a late provider must not skip it forever.
    whenAvailable(ctx, ['goals', 'sessionController'], (scope) => {
      const warnPilot = error => log(`roadmap-board: pilot reconciliation failed: ${String(error?.message ?? error)}`)
      scope.effect(() => {
        void pilotStarter.reconcile().then(entries => {
          for (const entry of entries) if (entry.error) warnPilot(entry.error)
        }, warnPilot)
      }, 'roadmap-board: pilot reconciliation')
    })

    whenAvailable(ctx, ['webServer', 'connection'], (scope) => {
      const webServer = scope.get('webServer')
      const connection = scope.get('connection')
      // Always built: sessionController may appear later, so availability is
      // read per request (`startAvailable`) and start() itself refuses with
      // start-unavailable while the controller is missing.
      const starter = createStarter({
        service, git: gitModule, sessions: sessionsPort, gitOptions: { timeoutMs: config.gitTimeoutMs },
        rosterText: async projectId => renderRoster(await agents.roster(projectId)),
      })
      // Sending feedback can open a new session in the main working tree (M6.4).
      const feedbackSessions = createFeedbackSessions({
        feedback, readView: projectId => service.readView(projectId), rootOf: projectId => service.projectRoot(projectId), sessions: sessionsPort, log,
      })
      const handler = createApiHandler({
        service: boardService,
        rejection: createRequestGuard(connection),
        cwdOfSession: (sessionId) => cwdOfSession(ctx, sessionId),
        starter,
        startAvailable: () => sessionsPort.available(),
        feedback,
        feedbackSessions,
        integrator,
        pilotStarter,
        pilotMerger,
        agents,
      })
      host.api = handler
      scope.effect(() => {
        // DSH >= 0.2.3 admits the route and passes the Peer to `handler`; older Hosts ignore `auth`.
        const off = webServer.register({ kind: 'prefix', path: BASE_PATH, auth: ROUTE_AUTH, handler })
        return () => { handler.close?.(); off() }
      }, 'roadmap-board: HTTP API')
    })
  })()
  host.ready.catch((error) => log(`roadmap-board: activation failed: ${String(error?.stack ?? error)}`))
  return host
}

/**
 * Run `register` with a scope once every named service exists, now or later.
 * Uses Cordis `ctx.inject` (re-runs after a provider restarts, disposes the
 * scope's effects when a provider goes away); a ctx without inject (plain test
 * doubles) falls back to a one-shot check.
 */
function whenAvailable(ctx, names, register) {
  if (typeof ctx.inject === 'function') {
    ctx.inject(names, (scope) => register({
      get: (name) => scope[name] ?? scope.get?.(name),
      effect: (...args) => (scope.effect ?? ctx.effect).apply(scope.effect ? scope : ctx, args),
    }))
    return
  }
  if (names.every((name) => ctx.get(name) !== undefined)) register({ get: (name) => ctx.get(name), effect: (...args) => ctx.effect(...args) })
}

/** Working directory of a session by id, live or cold (docs/DSH-API.md §9). */
export async function cwdOfSession(ctx, sessionId) {
  const wd = ctx.get('workingDirectory')
  if (wd === undefined) return undefined
  const live = ctx.get('sessions')?.get?.(sessionId)
  if (live !== undefined) return wd.get(live)
  const query = ctx.get('sessionQuery')
  if (query?.inspectSession === undefined) return undefined
  try {
    return await query.inspectSession(sessionId, session => wd.get(session))
  } catch (error) {
    if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return undefined
    throw error
  }
}

/**
 * Memory only when no storage facility is mounted (tests). A facility that fails
 * (already-open, invalid-record) fails activation instead of silently starting
 * an empty, volatile ledger. Only the *active* domain opens here: the archive
 * domain opens lazily on the first compaction or history read; the feedback
 * and agents domains open on first use.
 */
async function openTable(ctx, domainSpecs) {
  const { memoryTable, memoryBlobTable, memoryRoadmapTable, memoryPilotsTable, memoryChangeRequestsTable, fromDomain, feedbackTable, agentTables } = await import('./src/core/store.mjs')
  const facility = ctx.get('storageDomain')
  if (facility === undefined) {
    const table = memoryTable()
    return {
      table,
      archives: memoryTable(),
      feedback: feedbackTable(memoryTable()),
      qaReports: memoryTable(),
      qaEvidence: memoryTable(),
      masterSessions: memoryTable(),
      masterProposals: memoryTable(),
      qaBlobs: memoryBlobTable(),
      agents: agentTables({ mappings: memoryTable(), delegations: memoryTable(), definitions: memoryTable() }),
      roadmaps: memoryRoadmapTable(memoryTable()),
      pilots: memoryPilotsTable(),
      changeRequests: memoryChangeRequestsTable(),
    }
  }
  const specs = { ...await import('./src/domain.mjs'), ...domainSpecs }
  const open = spec => facility.open(spec)
  return fromDomain(await facility.open(specs.roadmapDomainSpec()), {
    spec: specs.roadmapArchiveDomainSpec,
    open,
  }, {
    spec: specs.roadmapFeedbackDomainSpec,
    open,
  }, {
    spec: specs.roadmapAgentsDomainSpec,
    open,
  }, {
    spec: specs.roadmapQaBlobDomainSpec,
    open,
  }, {
    spec: specs.roadmapStoreDomainSpec,
    open,
  }, {
    spec: specs.roadmapPilotsDomainSpec,
    open,
  }, {
    spec: specs.changeRequestsDomainSpec,
    open,
  })
}
