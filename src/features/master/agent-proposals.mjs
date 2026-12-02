/**
 * Agent definition and model-map proposals (spec 2026-12-01-master-agent §4;
 * M12.4 docs/features/roadmap-store.md §7.3 item 2). Drafting only reads the
 * agents port (`directory`) and pins its version as `baseAgentVersion`;
 * Confirm runs on the project's write slot and applies through the port's
 * unlocked methods, whose version check decides whether the directory changed.
 * Field rules are the agents feature's (src/core/agent-fields.mjs): an invalid
 * draft is `proposal-invalid` with no card.
 */
import { fieldsError, normalizeBody } from '../../core/agent-fields.mjs'
import { fail } from './errors.mjs'
import { lineDiff } from './roadmap-edit.mjs'

export const AGENT_KINDS = Object.freeze(['agent-upsert', 'agent-remove', 'model-map'])
const STALE_FILE = 'The project agents changed since this proposal was drafted.'
const LEGACY = 'This proposal was drafted before agent definitions moved to board storage.'

/** Why the fields cannot be saved, or null; the agents service's rules, naming the tool's `body` field. */
export function agentFieldsError(fields) {
  const error = fieldsError(fields)
  return error === null ? null : error.replace(/^instructions\b/, 'instructions (body)')
}

/** The definition as the agents export writes it (frontmatter extras are not shown). */
const fileText = a => (a === null ? '' : ['---', `name: ${a.name}`, `description: ${JSON.stringify(a.description)}`, '---', '', a.body, ''].join('\n'))
const fileOf = name => `.agent/agents/${name}.md`

export const selectionLabel = s => (s === null || s === undefined ? 'not assigned'
  : s.kind === 'default' ? 'DSH default'
    : `${s.provider}/${s.model}${s.reasoningEffort ? ` (${s.reasoningEffort})` : ''}`)
const sameSelection = (a, b) => (a === null || a === undefined ? b === null || b === undefined
  : b !== null && b !== undefined && a.kind === b.kind && a.provider === b.provider && a.model === b.model && (a.reasoningEffort ?? null) === (b.reasoningEffort ?? null))

const DEFAULT = Object.freeze({ kind: 'default' })

/**
 * @param {{ agents: object, projectId: string, input: object, validSelection: Function, masterModel: (projectId: string) => object }} deps
 * @returns {Promise<{ kind, payload, summary, diff, warnings: string[] }>}
 */
export async function agentProposal({ agents, projectId, input, validSelection, masterModel }) {
  const kind = input?.kind
  if (!AGENT_KINDS.includes(kind)) throw fail('proposal-invalid', `Unknown agent proposal kind ${String(kind)}; use ${AGENT_KINDS.join(', ')}.`)
  const directory = await agents.directory(projectId)
  const baseAgentVersion = directory.version
  // Stored definitions only: an invalid file on disk is not an agent of the board.
  const find = name => directory.agents.find(a => a.name === name && a.status !== 'invalid') ?? null

  if (kind === 'agent-upsert') {
    const next = { name: typeof input.name === 'string' ? input.name.trim() : input.name, description: typeof input.description === 'string' ? input.description.trim() : input.description, body: typeof input.body === 'string' ? normalizeBody(input.body) : input.body }
    const invalid = agentFieldsError(next)
    if (invalid !== null) throw fail('proposal-invalid', `Agent ${String(input.name)}: ${invalid}.`)
    const current = find(next.name)
    if (current !== null && current.description === next.description && current.body === next.body) {
      throw fail('proposal-invalid', `The change changes nothing in agent ${next.name}.`)
    }
    const broken = directory.invalid?.find(file => file.name === next.name)
    return {
      kind, payload: { ...next, create: current === null, baseAgentVersion }, summary: `${current ? 'Edit' : 'Create'} agent ${next.name}`,
      diff: lineDiff(fileText(current), fileText(next), fileOf(next.name)),
      warnings: broken ? [`${fileOf(next.name)} on disk is invalid (${broken.error}); exporting will need force to replace it.`] : [],
    }
  }

  if (kind === 'agent-remove') {
    const current = typeof input.name === 'string' ? find(input.name) : null
    if (current === null) throw fail('proposal-invalid', `Unknown agent ${String(input.name)}.`)
    return {
      kind, payload: { name: current.name, baseAgentVersion }, summary: `Remove agent ${current.name}`,
      diff: lineDiff(fileText(current), '', fileOf(current.name)),
      warnings: [
        ...(current.model ? [`Its model mapping (${selectionLabel(current.model)}) is removed too.`] : []),
        `An exported ${fileOf(current.name)} stays on disk; delete it by hand if the CLIs should stop seeing it.`,
      ],
    }
  }

  const agent = input.agent
  const isMaster = agent === 'master'
  const current = isMaster ? null : typeof agent === 'string' ? find(agent) : null
  if (!isMaster && current === null) {
    const broken = typeof agent === 'string' ? directory.invalid?.find(file => file.name === agent) : undefined
    if (broken) throw fail('proposal-invalid', `${fileOf(broken.name)} is invalid (${broken.error}); fix the file and import it before mapping a model.`)
    throw fail('proposal-invalid', `Unknown agent ${String(agent)}; use a name from master_list_agents or "master".`)
  }
  let selection
  try {
    selection = input.selection === null ? (isMaster ? DEFAULT : null) : await validSelection(projectId, input.selection)
  } catch (error) {
    if (error?.code === 'invalid-master-model' || error?.code === 'master-model-unavailable') throw fail('proposal-invalid', error.message)
    throw error
  }
  const from = isMaster ? masterModel(projectId) : current.model ?? null
  if (sameSelection(from, selection)) throw fail('proposal-invalid', `The change changes nothing: ${agent} is already mapped to ${selectionLabel(from)}.`)
  const header = `model of ${isMaster ? 'the master role' : agent}`
  return {
    kind, payload: { agent, selection, from }, summary: `Map ${agent} to ${selectionLabel(selection)}`,
    diff: `--- ${header}\n+++ ${header}\n-${selectionLabel(from)}\n+${selectionLabel(selection)}\n`,
    warnings: isMaster ? ['Applies to the next New conversation.'] : [],
  }
}

/**
 * Appliers keyed by kind for createApplier. They run on the project's write
 * slot: they call only the agents port's unlocked methods, and
 * `writeMasterModel` must not call `port.serialize`.
 * @param {{ agents: () => object, writeMasterModel: Function, masterModel: Function }} deps `agents` resolves the port at call time
 */
export function agentAppliers({ agents, writeMasterModel, masterModel }) {
  const STALE_CODES = new Set(['agent-conflict', 'agent-not-found', 'agent-invalid'])
  // The agents service no longer accepts the draft (its validation rules or
  // input shape); the card must not stay pending, so it is stale with that reason.
  const REJECTED_CODES = new Set(['invalid-agent', 'invalid-model', 'invalid-master-model'])
  async function guarded(fn, stale, reason = () => STALE_FILE) {
    let answer
    try {
      answer = await fn()
    } catch (error) {
      if (REJECTED_CODES.has(error?.code)) return stale(`The change is no longer valid: ${error.message}`)
      if (STALE_CODES.has(error?.code) || error?.code === 'model-unavailable' || error?.code === 'master-model-unavailable') return stale(reason(error))
      throw error
    }
    return { warnings: answer?.warning ? [answer.warning] : [] }
  }
  const modelGone = error => (STALE_CODES.has(error?.code) ? STALE_FILE : `The model is unavailable now: ${error.message}`)
  return {
    'agent-upsert': (projectId, proposal, { stale }) => {
      const { name, description, body, create, baseAgentVersion } = JSON.parse(proposal.payload)
      if (!Number.isInteger(baseAgentVersion)) return stale(LEGACY)
      const port = agents()
      return guarded(() => (create
        ? port.createUnlocked(projectId, { name, description, body, baseVersion: baseAgentVersion })
        : port.updateUnlocked(projectId, name, { description, body, baseVersion: baseAgentVersion })), stale)
    },
    'agent-remove': (projectId, proposal, { stale }) => {
      const { name, baseAgentVersion } = JSON.parse(proposal.payload)
      if (!Number.isInteger(baseAgentVersion)) return stale(LEGACY)
      return guarded(() => agents().removeUnlocked(projectId, name, { baseVersion: baseAgentVersion }), stale)
    },
    'model-map': async (projectId, proposal, { stale }) => {
      const { agent, selection, from } = JSON.parse(proposal.payload)
      const changed = `The ${agent} model mapping changed since this proposal was drafted.`
      if (agent === 'master') {
        if (!sameSelection(masterModel(projectId), from)) return stale(changed)
        return guarded(() => writeMasterModel(projectId, selection), stale, modelGone)
      }
      const port = agents()
      const current = (await port.directory(projectId)).agents.find(a => a.name === agent && a.status !== 'invalid') ?? null
      if (current === null) return stale(STALE_FILE)
      if (!sameSelection(current.model ?? null, from)) return stale(changed)
      return guarded(() => port.setModelUnlocked(projectId, agent, { selection }), stale, modelGone)
    },
  }
}
