/**
 * Change requests (PR/MRs) on the code host through DSH forge (M17.2;
 * docs/features/forge-sync.md): the stored rows, forge availability, and the
 * status answer the board reads.
 *
 * Ports (`deps.forgeSyncPorts`, built in `index.mjs`) are all optional: with no
 * `forge` port the DSH "Change requests & worktrees" bundle is not loaded and
 * the status says `bundle-missing`. Writes run inside `kernel.serialize`.
 */
import * as gitRemoteModule from '../../core/git-remote.mjs'
import { memoryChangeRequestsTable } from '../../core/store.mjs'
import { remoteNameOf, syncModeOf } from '../../core/sync-settings.mjs'
import { applySnapshot, publicRow, refOf } from './model.mjs'
import { createForgeActions } from './merge.mjs'

/** An open row is re-read from the host at most this often per project. */
export const REFRESH_INTERVAL_MS = 20_000
/** One `fetchChecks` call is aborted after this long. */
export const FETCH_TIMEOUT_MS = 10_000
const ERROR_LIMIT = 500

/** A provider `ForgeFailure`: `code` and `message`, and no `ref` like a snapshot has. */
const isForgeFailure = value => value !== null && typeof value === 'object' && typeof value.code === 'string'
  && typeof value.message === 'string' && !('ref' in value)

/**
 * Run `fetchChecks` with an abort signal, and never wait longer than the timeout
 * even when a provider ignores the signal.
 * @returns {Promise<any>} a snapshot or a `ForgeFailure`
 */
async function fetchWithTimeout(forge, ref) {
  const controller = new AbortController()
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve({ code: 'unavailable', message: `The code host did not answer within ${FETCH_TIMEOUT_MS / 1000} s.` })
    }, FETCH_TIMEOUT_MS)
  })
  try {
    return await Promise.race([
      Promise.resolve().then(() => forge.fetchChecks(ref, controller.signal)),
      timeout,
    ])
  } catch (error) {
    return { code: 'unavailable', message: String(error?.message ?? error ?? 'fetchChecks failed') }
  } finally {
    clearTimeout(timer)
  }
}

/** Rows in a stable order: oldest first. */
const byCreation = (a, b) => (a.createdAt - b.createdAt) || String(a.label).localeCompare(String(b.label))

/**
 * @param {import('../../core/service.mjs').Kernel} kernel
 * @param {{ changeRequests?: any, forgeSyncPorts?: Record<string, any>, gitRemote?: typeof gitRemoteModule }} [deps]
 */
export function extendService(kernel, deps = {}) {
  const table = deps.changeRequests ?? memoryChangeRequestsTable()
  const ports = deps.forgeSyncPorts && typeof deps.forgeSyncPorts === 'object' ? deps.forgeSyncPorts : {}
  const remote = deps.gitRemote ?? gitRemoteModule
  const gitOptions = { timeoutMs: kernel.config.gitTimeoutMs }
  /** @type {Map<string, number>} when each project's open rows were last re-read */
  const lastRefresh = new Map()

  /** The live DSH forge service, or `undefined` when its bundle is not loaded. */
  const forgeOf = () => {
    try {
      return typeof ports.forge === 'function' ? ports.forge() ?? undefined : undefined
    } catch {
      return undefined
    }
  }

  async function forgeAvailability(record, forge = forgeOf()) {
    const name = remoteNameOf(record)
    const url = await remote.remoteUrl(record.commonDir, name, gitOptions)
    const remoteInfo = { name, exists: url !== null, url }
    const answer = (reason, repo) => ({
      available: reason === null, reason, forge: repo?.forge ?? null, host: repo?.host ?? null, remote: remoteInfo,
    })
    if (forge === undefined) return answer('bundle-missing')
    if (url === null) return answer('remote-missing')
    let repo
    try {
      repo = forge.repositoryFromRemote(url)
    } catch {
      repo = undefined
    }
    return repo ? answer(null, repo) : answer('host-unsupported')
  }

  /**
   * Re-read open PR/MRs from the host, at most once per interval per project.
   * Reads run outside the write slot; each result is written only when the
   * row did not change meanwhile.
   */
  async function refreshOpen(projectId, rows) {
    const forge = forgeOf()
    const due = rows.filter(row => row.state === 'open' && refOf(row) !== null)
    if (forge === undefined || typeof forge.fetchChecks !== 'function' || due.length === 0) return false
    const last = lastRefresh.get(projectId)
    if (last !== undefined && kernel.now() - last < REFRESH_INTERVAL_MS) return false
    lastRefresh.set(projectId, kernel.now())
    const results = await Promise.all(due.map(async row => ({ row, result: await fetchWithTimeout(forge, refOf(row)) })))
    await kernel.serialize(projectId, async () => {
      for (const { row, result } of results) {
        const current = await table.get(projectId, row.subject, row.subjectId)
        if (current === undefined || current.updatedAt !== row.updatedAt || current.number !== row.number) continue
        if (isForgeFailure(result)) {
          await table.put({ ...current, stateError: result.message.slice(0, ERROR_LIMIT) })
        } else if (result && typeof result === 'object' && result.ref) {
          await table.put(applySnapshot(current, result, kernel.now()))
        }
      }
    })
    return true
  }

  return {
    ...createForgeActions({ kernel, ports, remote, git: deps.git, forgeOf, forgeAvailability }),
    /** Every stored row of a project. @param {string} projectId */
    forgeRowsOf: projectId => table.listByProject(projectId),

    /** One row, or `undefined`. @param {string} projectId @param {'task'|'pilot'} subject @param {string} subjectId */
    forgeRowOf: (projectId, subject, subjectId) => table.get(projectId, subject, subjectId),

    /** Store a row; the caller holds `kernel.serialize`. @param {any} row */
    async forgeSaveRow(row) {
      await table.put(row)
      return row
    },

    /** The project's sync mode (absent → `'local'`). @param {string} projectId */
    forgeSyncModeOf: projectId => syncModeOf(kernel.requireRecord(projectId)),

    /**
     * Whether a pilot's PR/MR merge can be resumed after a restart: origin mode,
     * and its row journaled a failed merge or a confirmed host merge (receipt)
     * for the attempt started under the latest final-review approval (`approvedAt`).
     * @param {string} projectId @param {string} pilotId @param {number|null} [approvedAt]
     */
    async forgePilotMergeResumable(projectId, pilotId, approvedAt = null) {
      if (syncModeOf(kernel.requireRecord(projectId)) !== 'origin') return false
      const row = await table.get(projectId, 'pilot', pilotId)
      const journaled = row?.lastAction?.kind === 'merge' && (row.lastAction.outcome === 'failed' || Boolean(row.mergeReceipt))
      // Only the journal of the attempt started under the latest final-review
      // approval counts: the row records that approval (`mergeApprovalAt`), and
      // anything else — no approval, an older one — belongs to another attempt.
      return journaled && Number.isInteger(approvedAt) && row.mergeApprovalAt === approvedAt
    },

    /** Whether PR/MRs can be opened for this project's remote, and why not. */
    forgeAvailability,

    /** `GET /projects/:projectId/change-requests`: the sync setting, the forge, and every PR/MR row. */
    async forgeSyncStatus({ projectId }) {
      const record = kernel.requireRecord(projectId)
      const availability = await forgeAvailability(record)
      let rows = await table.listByProject(projectId)
      if (await refreshOpen(projectId, rows)) rows = await table.listByProject(projectId)
      const { remote: remoteInfo, ...forge } = availability
      return {
        syncMode: syncModeOf(record),
        remoteName: remoteInfo.name,
        remote: remoteInfo,
        configVersion: record.configVersion ?? 1,
        forge,
        changeRequests: [...rows].sort(byCreation).map(publicRow),
      }
    },
  }
}
