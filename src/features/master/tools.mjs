/** master_* tools: read tools, roadmap and agent proposal tools, and supervise tools. */
import { fail } from './errors.mjs'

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

// One flat object (no anyOf/null), so every model provider accepts the schema.
const selectionSchema = {
  type: 'object', additionalProperties: false, required: ['kind'],
  description: 'kind "default": the DSH default model; kind "route": provider + model (+ optional reasoning_effort) from the live catalog; kind "none": clear an agent mapping (for master, the DSH default).',
  properties: { kind: { type: 'string', enum: ['default', 'route', 'none'] }, provider: str, model: str, reasoning_effort: str },
}
const blank = v => typeof v !== 'string' || v.trim() === ''
function selectionOf(s) {
  if (s === null || typeof s !== 'object') return s
  if (s.kind === 'none') return null
  if (s.kind !== 'route') return { kind: s.kind }
  if (blank(s.provider) || blank(s.model)) throw fail('proposal-invalid', 'selection kind "route" needs "provider" and "model" (plus optional "reasoning_effort") from the live catalog.')
  return { kind: 'route', provider: s.provider, model: s.model, ...(s.reasoning_effort === undefined ? {} : { reasoningEffort: s.reasoning_effort }) }
}
const AGENT_PROPOSALS = [
  {
    name: 'master_propose_agent_upsert', label: a => `Propose agent ${String(a?.name ?? '')}`,
    description: 'Master only. Draft creating or editing the project agent .agent/agents/<name>.md (name: a-z, 0-9 and "-"; description: one line; body: the instructions). The card shows the file diff. Nothing changes until the human clicks Confirm; an outside edit before then makes the proposal stale.',
    parameters: { type: 'object', additionalProperties: false, required: ['name', 'description', 'body'], properties: { name: str, description: str, body: str } },
    input: a => ({ kind: 'agent-upsert', name: a?.name, description: a?.description, body: a?.body }),
  },
  {
    name: 'master_propose_agent_remove', label: a => `Propose removing agent ${String(a?.name ?? '')}`,
    description: 'Master only. Draft removing the project agent .agent/agents/<name>.md and its model mapping. Nothing changes until the human clicks Confirm; an outside edit before then makes the proposal stale.',
    parameters: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: str } },
    input: a => ({ kind: 'agent-remove', name: a?.name }),
  },
  {
    name: 'master_propose_model_map', label: a => `Propose model for ${String(a?.agent ?? '')}`,
    description: 'Master only. Draft mapping a project agent (or "master", the Master role itself) to a model from the live catalog. The card shows the old and new model. Nothing changes until the human clicks Confirm; a master mapping applies to the next New conversation.',
    parameters: { type: 'object', additionalProperties: false, required: ['agent', 'selection'], properties: { agent: str, selection: selectionSchema } },
    input: a => ({ kind: 'model-map', agent: a?.agent, selection: selectionOf(a?.selection) }),
  },
]
const SUPERVISE = [
  {
    name: 'master_message_session', label: a => `Message ${String(a?.session_id ?? '')}`, method: 'masterMessage',
    description: 'Master only. Send a message (prefixed "[Roadmap master]") to a session listed by master_activity: an agent working on a claimed task of this project or one of its sub-agents. Only when the human asked for it in this conversation.',
    parameters: { type: 'object', additionalProperties: false, required: ['session_id', 'text'], properties: { session_id: str, text: str } },
    input: a => ({ sessionId: a?.session_id, text: a?.text }),
  },
  {
    name: 'master_stop_session', label: a => `Stop ${String(a?.session_id ?? '')}`, method: 'masterStop',
    description: 'Master only. Stop the running turn of a session listed by master_activity: an agent working on a claimed task of this project or one of its sub-agents. Only when the human asked for it in this conversation.',
    parameters: { type: 'object', additionalProperties: false, required: ['session_id'], properties: { session_id: str } },
    input: a => ({ sessionId: a?.session_id }),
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
  const agentProposes = AGENT_PROPOSALS.map(def => ({
    name: def.name, description: def.description, parameters: def.parameters, output,
    presentCall: def.label,
    async execute(args, exec) {
      return run(exec, async caller => renderProposal(await service.masterProposeAgent(caller, def.input(args))), true)
    },
  }))
  const supervise = SUPERVISE.map(def => ({
    name: def.name, description: def.description, parameters: def.parameters, output,
    presentCall: def.label,
    async execute(args, exec) {
      return run(exec, caller => service[def.method](caller, def.input(args)), true)
    },
  }))
  return [...reads, ...proposes, ...agentProposes, ...supervise]
}
