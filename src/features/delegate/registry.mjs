/**
 * The registry of subagents the board started (spec 2026-11-28-agent-directory
 * §5). The task card uses it to label a delegated row with its agent, and every
 * other subagent as ad hoc. Storage is the agents domain's `delegations` table.
 *
 * `delegationOf` is tri-state: a string for a delegated child, `null` for a
 * known subagent the board did not start, and `undefined` while the registry
 * has not loaded yet. The card must not call an unloaded row "ad hoc".
 */

/**
 * @param {{ listDelegations: () => Promise<any[]>, putDelegation: (row: any) => Promise<void> }} table
 * @param {{ onChange?: () => void, log?: (message: string) => void }} [options]
 */
export function createDelegationRegistry(table, { onChange = () => {}, log = () => {} } = {}) {
  /** @type {Map<string, any>} */
  const byChild = new Map()
  /** @type {Promise<void> | null} */
  let loading = null
  let loaded = false
  let loadFailed = false
  let failureLogged = false
  const load = () => {
    if (loaded) return Promise.resolve()
    loading ??= table.listDelegations().then((rows) => {
      for (const row of rows) if (!byChild.has(row.childSessionId)) byChild.set(row.childSessionId, row)
      loaded = true
      loadFailed = false
      onChange()
    }, (error) => {
      loading = null
      loadFailed = true
      if (!failureLogged) {
        failureLogged = true
        log(`roadmap-board: delegation registry: ${String(error?.message ?? error)}`)
      }
      throw error
    })
    return loading
  }
  /**
   * The agent name of a board-started child, `null` for another subagent,
   * `undefined` while the registry cannot tell yet.
   * @param {string} childSessionId @returns {string|null|undefined}
   */
  const delegationOf = (childSessionId) => {
    const row = byChild.get(childSessionId)
    if (row !== undefined) return row.agent
    if (!loaded) {
      if (loading === null) load().catch(() => {})
      return undefined
    }
    return null
  }

  return {
    /** Persist, then remember, then repaint the card. */
    async record(row) {
      await table.putDelegation(row)
      byChild.set(row.childSessionId, row)
      onChange()
    },
    delegationOf,
    /** @param {string} childSessionId @returns {string|undefined} the agent name, once loaded */
    agentOf: childSessionId => {
      const value = delegationOf(childSessionId)
      return typeof value === 'string' ? value : undefined
    },
    load,
    /** Whether the stored rows have been read (tests, diagnostics). */
    isLoaded: () => loaded,
    /** Whether the last load failed and is retried on the next lookup. */
    isFailed: () => loadFailed,
  }
}
