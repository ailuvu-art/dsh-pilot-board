/**
 * Confirm and reject (human routes only; spec 2026-12-01-master-agent §4).
 * Both run on the project's write slot. `stale` runs inside that slot and must
 * never call `port.serialize` itself (the chain is not re-entrant).
 */
import { RoadmapError } from '../../core/errors.mjs'
import { commitFileToBase, commitParents } from '../../core/git-commit.mjs'
import { baseHead, readBaseFile } from '../../core/git.mjs'
import { applyDbProposal } from './db-roadmap.mjs'
import { fail } from './errors.mjs'
import { ROADMAP_KINDS, editRoadmap, sha } from './propose.mjs'

const PREFIX = '[Roadmap master]'
const REPLACED = 'A newer Master conversation replaced the one that drafted this.'
const SOURCE_CHANGED = 'Project roadmap source changed since this proposal was drafted.'

/** ROADMAP.md at the base tip; a git failure (timeout, git missing, bad config) is a coded `base-busy`. */
export async function readBase(record, gitOptions) {
  try {
    return await readBaseFile(record.commonDir, record.baseBranch, record.roadmapPath, gitOptions)
  } catch (error) {
    if (error instanceof RoadmapError) throw error
    throw fail('base-busy', `Cannot read ${record.roadmapPath} from ${record.baseBranch}: ${error?.message ?? String(error)}`)
  }
}

/**
 * ROADMAP.md at the base tip, or an empty file at the tip when the branch has
 * commits but no ROADMAP.md (M13.1): a milestone-add then creates the file.
 * Null only when the branch has no commit.
 */
export async function readBaseOrBlank(record, gitOptions) {
  const file = await readBase(record, gitOptions)
  if (file !== null) return file
  let commit
  try {
    commit = await baseHead(record.commonDir, record.baseBranch, gitOptions)
  } catch (error) {
    throw fail('base-busy', `Cannot read the head of ${record.baseBranch}: ${error?.message ?? String(error)}`)
  }
  return commit === null ? null : { commit, text: '' }
}

/** The tip is this proposal's own commit (committed before a crash closed it): parent is the base, file is the after-text. */
async function alreadyApplied(record, file, proposal, gitOptions) {
  if (file === null || sha(file.text) !== proposal.afterHash) return false
  const parents = await commitParents(record.commonDir, file.commit, gitOptions)
  return parents?.length === 1 && parents[0] === proposal.baseCommit
}

/**
 * @param {{ proposals: object, port: object, ports: object, currentMaster: (projectId: string) => string|null, gitOptions: object, appliers?: Record<string, Function> }} deps
 */
export function createApplier({ proposals, port, ports, currentMaster, gitOptions, appliers = {} }) {
  /** Deliver a result line to the Master session that drafted the proposal; a failed delivery never fails the action. */
  async function tell(proposal, text) {
    try {
      const result = await ports.sessions?.deliver?.(proposal.sessionId, text)
      return result?.ok === true
    } catch {
      return false
    }
  }

  async function stale(projectId, proposal, reason) {
    await proposals.close(projectId, proposal.id, { status: 'stale', reason })
    await tell(proposal, `${PREFIX} Proposal ${proposal.id} (${proposal.summary}) is stale: ${reason} Redraft it if it is still wanted.`)
    port.republish(projectId)
    throw fail('proposal-stale', reason)
  }

  /** db mode (M12.3, §7.2): the stored document at the drafted version; git and the main tree are never touched. */
  async function applyDb(projectId, proposal, record, payload) {
    const outcome = await applyDbProposal({
      proposal, payload, record, readDoc: port.readDoc, writeDoc: port.writeDoc, now: port.now ?? Date.now,
      stale: reason => stale(projectId, proposal, reason),
    })
    await port.refresh(projectId)
    return outcome
  }

  async function applyRoadmap(projectId, proposal) {
    const record = port.record(projectId)
    const payload = JSON.parse(proposal.payload)
    const db = record.roadmapSource === 'db'
    if (db !== (payload?.source === 'db')) return stale(projectId, proposal, SOURCE_CHANGED)
    if (db) return applyDb(projectId, proposal, record, payload)
    const file = await readBaseOrBlank(record, gitOptions)
    if (file !== null && file.commit !== proposal.baseCommit && await alreadyApplied(record, file, proposal, gitOptions)) {
      await port.refresh(projectId)
      return { commit: file.commit, warnings: [] }
    }
    if (file === null || file.commit !== proposal.baseCommit || sha(file.text) !== proposal.fileHash) {
      return stale(projectId, proposal, 'ROADMAP.md or the base branch changed since this proposal was drafted.')
    }
    let after
    try {
      after = editRoadmap(file.text, proposal.kind, payload)
    } catch (error) {
      if (error?.code !== 'proposal-invalid') throw error
      return stale(projectId, proposal, `The change no longer applies: ${error.message}`)
    }
    if (sha(after) !== proposal.afterHash) return stale(projectId, proposal, 'The change no longer renders the same diff.')
    const message = payload.commitSubject ?? `roadmap: ${proposal.summary}`
    const root = port.rootOf(projectId)
    if (root === null) throw fail('base-busy', 'The project has no main working tree to commit in.')
    const result = await commitFileToBase(root, {
      commonDir: record.commonDir, baseBranch: record.baseBranch, filePath: record.roadmapPath, text: after,
      expected: proposal.baseCommit, message,
    }, gitOptions)
    if (!result.ok && result.code === 'moved') return stale(projectId, proposal, `${result.reason}.`)
    if (!result.ok) throw fail('base-busy', `Cannot commit to ${record.baseBranch}: ${result.reason}. The proposal stays pending; retry Confirm when it is clear.`)
    await port.refresh(projectId)
    return { commit: result.commit, warnings: result.warnings }
  }

  return {
    confirm: (projectId, id) => port.serialize(projectId, async () => {
      const proposal = proposals.get(projectId, id)
      if (proposal.status !== 'pending') throw fail('proposal-closed', `proposal ${id} is already ${proposal.status}`)
      if (currentMaster(projectId) !== proposal.sessionId) return stale(projectId, proposal, REPLACED)
      const apply = ROADMAP_KINDS.includes(proposal.kind) ? applyRoadmap : appliers[proposal.kind]
      if (apply === undefined) throw fail('proposal-invalid', `No applier for ${proposal.kind} proposals on this Host.`)
      const outcome = await apply(projectId, proposal, { stale: reason => stale(projectId, proposal, reason) })
      const notes = outcome?.warnings?.join(' ') || null
      const result = Number.isInteger(outcome?.resultVersion) ? { resultVersion: outcome.resultVersion, resultHash: outcome.resultHash ?? null } : {}
      const closed = await proposals.close(projectId, id, { status: 'applied', commit: outcome?.commit ?? null, reason: notes, ...result })
      const where = closed.commit ? ` as ${closed.commit.slice(0, 7)}` : Number.isInteger(closed.resultVersion) ? ` (roadmap v${closed.resultVersion})` : ''
      await tell(closed, `${PREFIX} Confirmed: ${closed.summary} — applied${where}.${notes ? ` ${notes}` : ''}`)
      port.republish(projectId)
      return closed
    }),
    reject: (projectId, id, reason) => port.serialize(projectId, async () => {
      const why = typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : null
      const closed = await proposals.close(projectId, id, { status: 'rejected', reason: why })
      await tell(closed, `${PREFIX} Rejected: ${closed.summary}${why ? ` — reason: ${why}` : ''}. Nothing was changed.`)
      port.republish(projectId)
      return closed
    }),
  }
}
