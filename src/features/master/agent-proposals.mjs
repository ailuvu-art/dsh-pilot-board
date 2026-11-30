/**
 * Agent file and model-map proposals (spec 2026-12-01-master-agent §4). Drafting
 * only reads the agents port; Confirm applies through it (create, update, remove,
 * setModel), so the agents service's hash checks decide whether the file changed.
 * Field rules mirror the agents feature (src/features/agents/directory.mjs), which
 * a feature may not import: an invalid draft is `proposal-invalid` with no card.
 */
import { fail } from './errors.mjs'
import { lineDiff } from './roadmap-edit.mjs'

export const AGENT_KINDS = Object.freeze(['agent-upsert', 'agent-remove', 'model-map'])
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const CONTROL = /[\u0000-\u001f\u007f]/
const STALE_FILE = 'The agent file changed since this proposal was drafted.'

const normalizeBody = text => String(text ?? '').replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, '')

/** Why the fields cannot be saved, or null; the agents service's rules. */
export function agentFieldsError({ name, description, body }) {
  if (typeof name !== 'string' || name === '') return 'name is required'
  if (name.length > 64) return 'name is longer than 64 characters'
  if (!NAME.test(name)) return 'name may contain only a-z, 0-9 and single "-", not at either end'
  if (typeof description !== 'string' || description.trim() === '') return 'description (the purpose) is required'
  if (description.length > 1024) return 'description is longer than 1024 characters'
  if (CONTROL.test(description)) return 'description must be one line without control characters'
  if (!description.isWellFormed()) return 'description is not valid Unicode'
  if (typeof body !== 'string' || body.trim() === '') return 'instructions (body) are required'
  if (Buffer.byteLength(body, 'utf8') > 16 * 1024) return 'instructions are longer than 16384 bytes'
  if (!body.isWellFormed()) return 'instructions are not valid Unicode'
  if (body.includes('\u0000')) return 'instructions must not contain NUL characters'
  return null
}

/** The file as the agents service writes it (frontmatter extras of the current file are not shown). */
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
  const list = await agents.list(projectId)
  const find = name => list.find(a => a.name === name) ?? null

  if (kind === 'agent-upsert') {
    const next = { name: input.name, description: typeof input.description === 'string' ? input.description.trim() : input.description, body: typeof input.body === 'string' ? normalizeBody(input.body) : input.body }
    const invalid = agentFieldsError(next)
    if (invalid !== null) throw fail('proposal-invalid', `Agent ${String(input.name)}: ${invalid}.`)
    const current = find(next.name)
    if (current !== null && typeof current.hash !== 'string') throw fail('proposal-invalid', `${fileOf(next.name)} cannot be read by the board (${current.error}); edit it by hand.`)
    if (current !== null && current.error === null && current.description === next.description && current.body === next.body) {
      throw fail('proposal-invalid', `The change changes nothing in ${fileOf(next.name)}.`)
    }
    return {
      kind, payload: { ...next, hash: current?.hash ?? null }, summary: `${current ? 'Edit' : 'Create'} agent ${next.name}`,
      diff: lineDiff(fileText(current), fileText(next), fileOf(next.name)),
      warnings: current?.error ? [`The current file is invalid (${current.error}); Confirm replaces it.`] : [],
    }
  }

  if (kind === 'agent-remove') {
    const current = typeof input.name === 'string' ? find(input.name) : null
    if (current === null) throw fail('proposal-invalid', `Unknown agent ${String(input.name)}.`)
    if (typeof current.hash !== 'string') throw fail('proposal-invalid', `${fileOf(current.name)} cannot be read by the board (${current.error}); remove it by hand.`)
    return {
      kind, payload: { name: current.name, hash: current.hash }, summary: `Remove agent ${current.name}`,
      diff: lineDiff(fileText(current), '', fileOf(current.name)),
      warnings: current.model ? [`Its model mapping (${selectionLabel(current.model)}) is removed too.`] : [],
    }
  }

  const agent = input.agent
  const isMaster = agent === 'master'
  const current = isMaster ? null : typeof agent === 'string' ? find(agent) : null
  if (!isMaster && current === null) throw fail('proposal-invalid', `Unknown agent ${String(agent)}; use a name from master_list_agents or "master".`)
  if (!isMaster && current.error) throw fail('proposal-invalid', `${fileOf(current.name)} is invalid (${current.error}); fix the file before mapping a model.`)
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
 * slot: `writeMasterModel` must not call `port.serialize`.
 * @param {{ agents: () => object, writeMasterModel: Function, masterModel: Function }} deps `agents` resolves the port at call time
 */
export function agentAppliers({ agents, writeMasterModel, masterModel }) {
  const STALE_CODES = new Set(['agent-conflict', 'agent-not-found', 'agent-invalid'])
  async function guarded(fn, stale, reason = () => STALE_FILE) {
    let answer
    try {
      answer = await fn()
    } catch (error) {
      if (STALE_CODES.has(error?.code) || error?.code === 'model-unavailable' || error?.code === 'master-model-unavailable') return stale(reason(error))
      throw error
    }
    return { warnings: answer?.warning ? [answer.warning] : [] }
  }
  const modelGone = error => (STALE_CODES.has(error?.code) ? STALE_FILE : `The model is unavailable now: ${error.message}`)
  return {
    'agent-upsert': (projectId, proposal, { stale }) => {
      const { name, description, body, hash } = JSON.parse(proposal.payload)
      const port = agents()
      return guarded(() => (hash === null ? port.create(projectId, { name, description, body }) : port.update(projectId, name, { description, body, hash })), stale)
    },
    'agent-remove': (projectId, proposal, { stale }) => {
      const { name, hash } = JSON.parse(proposal.payload)
      return guarded(() => agents().remove(projectId, name, { hash }), stale)
    },
    'model-map': async (projectId, proposal, { stale }) => {
      const { agent, selection, from } = JSON.parse(proposal.payload)
      const changed = `The ${agent} model mapping changed since this proposal was drafted.`
      if (agent === 'master') {
        if (!sameSelection(masterModel(projectId), from)) return stale(changed)
        return guarded(() => writeMasterModel(projectId, selection), stale, modelGone)
      }
      const port = agents()
      const current = (await port.list(projectId)).find(a => a.name === agent) ?? null
      if (current === null || current.error) return stale(STALE_FILE)
      if (!sameSelection(current.model ?? null, from)) return stale(changed)
      return guarded(() => port.setModel(projectId, agent, { selection }), stale, modelGone)
    },
  }
}
