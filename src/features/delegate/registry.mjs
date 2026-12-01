/**
 * The registry of subagents the board started (spec 2026-11-28-agent-directory
 * §5). The task card uses it to label a delegated row with its agent, and every
 * other subagent as ad hoc. Storage is the agents domain's `delegations` table.
 */

/**
 * @param {{ listDelegations: () => Promise<any[]>, putDelegation: (row: any) => Promise<void> }} table
 */
export function createDelegationRegistry(table) {
  /** @type {Map<string, any>} */
  const byChild = new Map()
  /** @type {Promise<void> | null} */
  let loading = null
  let loaded = false
  const load = () => {
    loading ??= table.listDelegations().then((rows) => {
      for (const row of rows) if (!byChild.has(row.childSessionId)) byChild.set(row.childSessionId, row)
      loaded = true
    }, (error) => {
      loading = null
      throw error
    })
    return loading
  }
  return {
    /** Persist, then remember. */
    async record(row) {
      await table.putDelegation(row)
      byChild.set(row.childSessionId, row)
    },
    /** @param {string} childSessionId @returns {string|undefined} the agent name, once loaded */
    agentOf(childSessionId) {
      if (!loaded) load().catch(() => {})
      return byChild.get(childSessionId)?.agent
    },
    load,
  }
}
