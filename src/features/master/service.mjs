/**
 * Master agent (spec 2026-12-01-master-agent). `createMaster` is the testable
 * core over ports; `extendService` adapts the Kernel and the host's late-bound
 * `masterPorts` (agents, activity, sessions, models).
 */
import * as git from '../../core/git.mjs'
import { createApplier, readBase } from './apply.mjs'
import { createProposalStore } from './proposals.mjs'
import { roadmapProposal } from './propose.mjs'
import { createSessionManager } from './session.mjs'
import { activityText, agentsText, statusText } from './read.mjs'

export function createMaster({ sessionsTable, proposalsTable, ports, port, now = Date.now, createId, appliers = {} }) {
  const proposals = createProposalStore({ table: proposalsTable, now, ...(createId ? { createId } : {}) })
  const sessions = createSessionManager({ table: sessionsTable, proposals, ports, port, now })
  const gitOptions = { timeoutMs: port.gitTimeoutMs ?? 20_000 }
  const applier = createApplier({
    proposals, port, ports, gitOptions, appliers,
    currentMaster: projectId => sessionsTable.get(projectId)?.sessionId ?? null,
  })
  return {
    __ports: ports,
    proposals,
    info: sessions.info,
    open: sessions.open,
    newConversation: sessions.newConversation,
    setModel: sessions.setModel,
    gate: sessions.gate,
    statusText: async projectId => statusText(await port.readView(projectId), (await ports.questionsOf?.(projectId)) ?? []),
    activityText: async projectId => activityText(await port.readView(projectId), id => ports.activityOf?.(id) ?? null),
    agentsText: async projectId => agentsText(await (ports.agents?.list?.(projectId) ?? [])),
    /** Draft a roadmap change as a pending proposal; nothing is written until Confirm. */
    async proposeRoadmap(caller, input) {
      const { projectId, sessionId } = await sessions.gate(caller)
      return port.serialize(projectId, async () => {
        sessions.requireCurrent(projectId, sessionId)
        const record = port.record(projectId)
        const file = await readBase(record, gitOptions)
        const draft = roadmapProposal({ file, view: await port.readView(projectId), kind: input?.kind, input: input ?? {}, now })
        const created = await proposals.create({ projectId, sessionId, ...draft })
        port.republish(projectId)
        return created
      })
    },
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
    masterConfirm: known(master.confirm),
    masterReject: known(master.reject),
  }
}
