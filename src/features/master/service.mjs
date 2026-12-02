/**
 * Master agent (spec 2026-12-01-master-agent). `createMaster` is the testable
 * core over ports; `extendService` adapts the Kernel and the host's late-bound
 * `masterPorts` (agents, activity, sessions, models).
 */
import * as git from '../../core/git.mjs'
import { agentAppliers, agentProposal } from './agent-proposals.mjs'
import { createApplier, readBaseOrBlank } from './apply.mjs'
import { fail } from './errors.mjs'
import { createProposalStore } from './proposals.mjs'
import { dbRoadmapProposal } from './db-roadmap.mjs'
import { ROADMAP_KINDS, dropWarnings, localDay, proposalSummary, roadmapProposal } from './propose.mjs'
import { createSessionManager } from './session.mjs'
import { activityText, agentsText, statusText } from './read.mjs'
import { createSupervisor } from './supervise.mjs'

export function createMaster({ sessionsTable, proposalsTable, ports, port, now = Date.now, createId, appliers = {} }) {
  const proposals = createProposalStore({ table: proposalsTable, now, ...(createId ? { createId } : {}) })
  const sessions = createSessionManager({ table: sessionsTable, proposals, ports, port, now })
  const gitOptions = { timeoutMs: port.gitTimeoutMs ?? 20_000 }
  const agentsPort = () => {
    if (ports.agents === undefined) throw fail('master-unavailable', 'Project agents are not available on this Host yet; retry.')
    return ports.agents
  }
  // A master-role model change is an agents change too: open Subagent panels re-read (M12.4 §4.2).
  const writeMasterModel = async (projectId, selection) => {
    await sessions.writeModel(projectId, selection)
    port.bumpAgentsRevision?.(projectId)
  }
  const applier = createApplier({
    proposals, port, ports, gitOptions,
    appliers: { ...agentAppliers({ agents: agentsPort, writeMasterModel, masterModel: sessions.modelOf }), ...appliers },
    currentMaster: projectId => sessionsTable.get(projectId)?.sessionId ?? null,
  })
  const supervisor = createSupervisor({ port, ports })
  /** A db-mode roadmap draft (M12.3): pinned to the stored document's version and rendered hash. */
  async function dbDraft(projectId, record, input) {
    const kind = input.kind
    if (typeof port.readDoc !== 'function') throw fail('master-unavailable', 'Stored roadmaps are not available on this Host yet; retry.')
    if (!ROADMAP_KINDS.includes(kind)) throw fail('proposal-invalid', `Unknown roadmap proposal kind ${String(kind)}; use ${ROADMAP_KINDS.join(', ')}.`)
    const view = await port.readView(projectId)
    const reserved = new Set([...(view?.removedTasks ?? []).map(task => task.id), ...await (port.reservations?.(projectId) ?? new Set())])
    const draft = dbRoadmapProposal({ doc: await port.readDoc(projectId), record, kind, input, today: localDay(new Date(now())), reserved })
    return { ...draft, summary: proposalSummary(kind, draft.payload), warnings: kind === 'milestone-drop' ? dropWarnings(view, draft.payload.milestoneId) : [] }
  }
  return {
    __ports: ports,
    proposals,
    info: sessions.info,
    open: sessions.open,
    newConversation: sessions.newConversation,
    setModel: async (projectId, selection) => {
      const info = await sessions.setModel(projectId, selection)
      port.bumpAgentsRevision?.(projectId)
      port.republish?.(projectId)
      return info
    },
    gate: sessions.gate,
    statusText: async projectId => statusText(await port.readView(projectId)),
    activityText: async projectId => activityText(await port.readView(projectId), id => ports.activityOf?.(id) ?? null),
    agentsText: async projectId => agentsText(await (ports.agents?.list?.(projectId) ?? [])),
    /** Draft a roadmap change as a pending proposal; nothing is written until Confirm. */
    async proposeRoadmap(caller, input) {
      const { projectId, sessionId } = await sessions.gate(caller)
      return port.serialize(projectId, async () => {
        sessions.requireCurrent(projectId, sessionId)
        const record = port.record(projectId)
        const draft = record.roadmapSource === 'db'
          ? await dbDraft(projectId, record, input ?? {})
          : roadmapProposal({ file: await readBaseOrBlank(record, gitOptions), view: await port.readView(projectId), kind: input?.kind, input: input ?? {}, now })
        const created = await proposals.create({ projectId, sessionId, ...draft })
        port.republish(projectId)
        return created
      })
    },
    /** Draft an agent file or model-map change as a pending proposal; the agents port is only read until Confirm. */
    async proposeAgent(caller, input) {
      const { projectId, sessionId } = await sessions.gate(caller)
      const agents = agentsPort()
      return port.serialize(projectId, async () => {
        sessions.requireCurrent(projectId, sessionId)
        let draft
        try {
          draft = await agentProposal({ agents, projectId, input: input ?? {}, validSelection: sessions.validSelection, masterModel: sessions.modelOf })
        } catch (error) {
          // The agents feature answers models-unavailable when it cannot read the catalog: this Host is not ready.
          if (error?.code === 'models-unavailable') throw fail('master-unavailable', error.message)
          throw error
        }
        const created = await proposals.create({ projectId, sessionId, ...draft })
        port.republish(projectId)
        return created
      })
    },
    /** Supervision acts at once; the Master rules limit it to explicit human requests. */
    message: async (caller, input) => supervisor.message(await sessions.gate(caller), input ?? {}),
    stop: async (caller, input) => supervisor.stop(await sessions.gate(caller), input ?? {}),
    confirm: applier.confirm,
    reject: applier.reject,
  }
}

export function extendService(kernel, { masterSessions, masterProposals, masterPorts = {} }) {
  const { requireRecord, readRoadmap, viewOf } = kernel
  const master = createMaster({
    sessionsTable: masterSessions, proposalsTable: masterProposals, ports: masterPorts, now: kernel.now,
    port: {
      rootOf: projectId => git.mainWorktreeRoot(requireRecord(projectId).commonDir),
      projectForCwd: kernel.projectForCwd,
      readView: async (projectId) => { const record = requireRecord(projectId); return viewOf(record, await readRoadmap(record)) },
      record: requireRecord,
      refresh: projectId => kernel.refresh(projectId, { force: true }),
      gitTimeoutMs: kernel.config.gitTimeoutMs,
      serialize: kernel.serialize,
      republish: kernel.republishShown,
      // M12.3: db-mode roadmap proposals write the stored document, never git.
      readDoc: kernel.readRoadmapDoc,
      writeDoc: kernel.writeRoadmapDoc,
      reservations: kernel.feedbackReservations,
      now: kernel.now,
      bumpAgentsRevision: kernel.bumpAgentsRevision,
    },
  })
  const gated = fn => async caller => fn((await master.gate(caller)).projectId)
  const known = fn => async (projectId, ...rest) => { requireRecord(projectId); return fn(projectId, ...rest) }
  return {
    masterInfo: known(master.info),
    masterOpen: known(master.open),
    masterNewConversation: known(master.newConversation),
    masterSetModel: known(master.setModel),
    masterStatusText: gated(master.statusText),
    masterActivityText: gated(master.activityText),
    masterAgentsText: gated(master.agentsText),
    masterProposeRoadmap: master.proposeRoadmap,
    masterProposeAgent: master.proposeAgent,
    masterMessage: master.message,
    masterStop: master.stop,
    masterConfirm: known(master.confirm),
    masterReject: known(master.reject),
  }
}
