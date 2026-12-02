/** Pending Master proposals and their one-way state machine: pending → applied | rejected | stale. */
import { randomUUID } from 'node:crypto'
import { fail } from './errors.mjs'

const CLOSED = ['applied', 'rejected', 'stale']

export function createProposalStore({ table, now = Date.now, createId = randomUUID }) {
  function get(projectId, id) {
    const row = table.get(id)
    if (row === undefined || row.projectId !== projectId) throw fail('unknown-proposal', `unknown proposal ${String(id)}`)
    return row
  }
  return {
    get,
    list(projectId, { status } = {}) {
      const rows = []
      for (const [, row] of table.entries()) if (row.projectId === projectId && (status === undefined || row.status === status)) rows.push(row)
      return rows.sort((a, b) => b.createdAt - a.createdAt)
    },
    async create({ projectId, sessionId, kind, payload, summary, diff, baseCommit = null, fileHash = null, afterHash = null, warnings = [] }) {
      if (payload === undefined) throw fail('proposal-invalid', 'A proposal needs a payload.')
      const row = {
        id: createId(), projectId, sessionId, kind, payload: JSON.stringify(payload), summary, diff,
        baseCommit, fileHash, afterHash, warnings: [...warnings], status: 'pending', reason: null, commit: null,
        createdAt: now(), closedAt: null,
      }
      await table.put(row.id, row)
      return row
    },
    async close(projectId, id, { status, reason = null, commit = null, resultVersion, resultHash }) {
      if (!CLOSED.includes(status)) throw fail('proposal-invalid', `a proposal closes as ${CLOSED.join(', ')}; got ${String(status)}`)
      const row = get(projectId, id)
      if (row.status !== 'pending') throw fail('proposal-closed', `proposal ${id} is already ${row.status}`)
      const next = { ...row, status, reason, commit, closedAt: now() }
      // M12.3: a db-mode Confirm records the document version and rendered hash it wrote.
      if (Number.isInteger(resultVersion)) Object.assign(next, { resultVersion, resultHash: resultHash ?? null })
      await table.put(id, next)
      return next
    },
    async staleAllOf(projectId, sessionId, reason) {
      let count = 0
      for (const [id, row] of [...table.entries()]) {
        if (row.projectId !== projectId || row.sessionId !== sessionId || row.status !== 'pending') continue
        await table.put(id, { ...row, status: 'stale', reason, closedAt: now() })
        count += 1
      }
      return count
    },
  }
}
