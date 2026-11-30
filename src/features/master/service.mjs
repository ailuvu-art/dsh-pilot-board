/**
 * Master agent (spec 2026-12-01-master-agent). `createMaster` is the testable
 * core over ports; `extendService` adapts the Kernel and the host's late-bound
 * `masterPorts` (agents, activity, sessions, models).
 */
import * as git from '../../core/git.mjs'
import { createProposalStore } from './proposals.mjs'
import { createSessionManager } from './session.mjs'
import { activityText, agentsText, statusText } from './read.mjs'

export function createMaster({ sessionsTable, proposalsTable, ports, port, now = Date.now, createId }) {
  const proposals = createProposalStore({ table: proposalsTable, now, ...(createId ? { createId } : {}) })
  const sessions = createSessionManager({ table: sessionsTable, proposals, ports, port, now })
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
      serialize: kernel.serialize,
      republish: kernel.republishShown,
    },
  })
  const gated = fn => async caller => fn((await master.gate(caller)).projectId)
  return {
    masterInfo: projectId => { requireRecord(projectId); return master.info(projectId) },
    masterOpen: projectId => { requireRecord(projectId); return master.open(projectId) },
    masterNewConversation: projectId => { requireRecord(projectId); return master.newConversation(projectId) },
    masterSetModel: (projectId, selection) => { requireRecord(projectId); return master.setModel(projectId, selection) },
    masterStatusText: gated(master.statusText),
    masterActivityText: gated(master.activityText),
    masterAgentsText: gated(master.agentsText),
  }
}
