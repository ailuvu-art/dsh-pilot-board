/**
 * Persistence adapter: table `projects`, key = projectId, value = ProjectRecord (SPEC §9).
 * Real handle comes from `ctx.storageDomain.open`; tests use `memoryTable()`.
 */

export const DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board', version: 1 })

/** @returns a Map-backed table with the domain table API. */
export function memoryTable() {
  const map = new Map()
  return {
    get: key => map.get(key),
    entries: () => map.entries(),
    put: async (key, value) => { map.set(key, value) },
    delete: async key => map.delete(key),
    get size() { return map.size },
  }
}

/** @param {{ table: (name: string) => any, close?: () => Promise<void> }} domain */
export function fromDomain(domain) {
  return { table: domain.table('projects'), close: () => domain.close?.() }
}

/** Build a fresh ProjectRecord. */
export function newProjectRecord({ projectId, commonDir, repoName, baseBranch, roadmapPath }, at) {
  return { projectId, commonDir, repoName, baseBranch, roadmapPath, events: [], updatedAt: at }
}
