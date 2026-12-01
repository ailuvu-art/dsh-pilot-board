/** master_* tools: read tools and roadmap proposal tools; supervise tools are added in M10.4. */
const read = (name, description, method, label) => ({ name, description, method, label })
const READS = [
  read('master_board_status', 'Master only. Milestones with progress, tasks with status and claimant, questions waiting for the human, blocked tasks and dropped milestones, from the live board.', 'masterStatusText', 'Read board status'),
  read('master_activity', 'Master only. Agents working on claimed tasks and their sub-agents: session id, name, model, working or idle.', 'masterActivityText', 'Read agent activity'),
  read('master_list_agents', 'Master only. Project agents in .agent/agents with purpose, mapped model and readiness; invalid files with their error.', 'masterAgentsText', 'List project agents'),
]

const str = { type: 'string' }
const ROADMAP_PROPOSALS = [
  {
    name: 'master_propose_milestone_add', kind: 'milestone-add', label: a => `Propose milestone "${String(a?.title ?? '')}"`,
    description: 'Master only. Draft a whole new milestone for the human to confirm on the board. Tasks get ids M<next>.1..n; depends are existing task ids or "+N" for the N-th task of this draft. Nothing changes until the human clicks Confirm.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['title', 'tasks'], properties: {
        title: str, goal: str,
        tasks: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'object', additionalProperties: false, required: ['title', 'done_when'], properties: { title: str, description: str, done_when: str, depends: { type: 'array', items: str } } } },
      },
    },
    input: a => ({ title: a?.title, goal: a?.goal, tasks: Array.isArray(a?.tasks) ? a.tasks.map(t => ({ title: t?.title, description: t?.description, doneWhen: t?.done_when, depends: t?.depends ?? [] })) : [] }),
  },
  {
    name: 'master_propose_milestone_drop', kind: 'milestone-drop', label: a => `Propose dropping ${String(a?.milestone_id ?? '')}`,
    description: 'Master only. Propose archiving a milestone with a reason. Its todo tasks become unclaimable; claimed work keeps running and the card warns about it. Nothing changes until the human clicks Confirm.',
    parameters: { type: 'object', additionalProperties: false, required: ['milestone_id', 'reason'], properties: { milestone_id: str, reason: str } },
    input: a => ({ milestoneId: a?.milestone_id, reason: a?.reason }),
  },
  {
    name: 'master_propose_milestone_restore', kind: 'milestone-restore', label: a => `Propose restoring ${String(a?.milestone_id ?? '')}`,
    description: 'Master only. Propose restoring a dropped milestone so its tasks count and can be claimed again. Nothing changes until the human clicks Confirm.',
    parameters: { type: 'object', additionalProperties: false, required: ['milestone_id'], properties: { milestone_id: str } },
    input: a => ({ milestoneId: a?.milestone_id }),
  },
]

const renderProposal = p => [
  `Proposal ${p.id} (${p.status}): ${p.summary}`,
  ...p.warnings.map(w => `Warning: ${w}`),
  p.diff.replace(/\n$/, ''),
  'The human sees a card with Confirm / Reject on the board; you will receive the result.',
].join('\n')

/**
 * @param {import('../../core/tool-kit.mjs').ToolKit} kit
 * @returns {import('../../core/tool-kit.mjs').ToolDefinition[]}
 */
export function tools({ service, run, output }) {
  const reads = READS.map(({ name, description, method, label }) => ({
    name, description, output,
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    presentCall: () => label,
    async execute(_args, exec) {
      return run(exec, caller => service[method](caller), true)
    },
  }))
  const proposes = ROADMAP_PROPOSALS.map(def => ({
    name: def.name, description: def.description, parameters: def.parameters, output,
    presentCall: def.label,
    async execute(args, exec) {
      return run(exec, async caller => renderProposal(await service.masterProposeRoadmap(caller, { kind: def.kind, ...def.input(args) })), true)
    },
  }))
  return [...reads, ...proposes]
}
