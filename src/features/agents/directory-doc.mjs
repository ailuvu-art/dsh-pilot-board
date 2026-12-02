/**
 * The stored agent directory (M12.4; docs/features/roadmap-store.md §2.4, §7.3).
 * Pure: no I/O. One `AgentDirectoryDoc` per project is authoritative for the
 * board; `.agent/agents/*.md` is the export target the CLIs discover.
 *
 * @typedef {{ name: string, description: string, body: string, extra: string[], fileHash: string|null, updatedAt: number }} AgentEntry
 * @typedef {{ projectId: string, version: number, agents: AgentEntry[], importedAt: number|null, exportedAt: number|null, updatedAt: number }} AgentDirectoryDoc
 * @typedef {import('./directory.mjs').AgentFile} AgentFile
 * @typedef {'synced'|'unsynced'|'no-worktree'} SyncStatus
 */
import { AGENTS_MAX } from './schema.mjs'

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)

/** @param {AgentEntry[]} agents @returns {AgentEntry[]} a sorted copy */
export const sortAgents = agents => [...agents].sort(byName)

/** A valid file as a document entry. @param {AgentFile} file @param {number} at @returns {AgentEntry} */
export function entryFromFile(file, at) {
  return { name: file.name, description: file.description, body: file.body, extra: [...file.extra], fileHash: file.hash, updatedAt: at }
}

/** Whether a parsed file says what the entry says. @param {AgentEntry} entry @param {AgentFile|undefined} file */
export function sameContent(entry, file) {
  return file !== undefined && file.error === null && file.description === entry.description && file.body === entry.body &&
    file.extra.length === entry.extra.length && file.extra.every((line, index) => line === entry.extra[index])
}

/**
 * The directory a project has before its first write: the valid files of
 * `.agent/agents` at version 0. Nothing is stored by deriving it.
 * @param {string} projectId @param {AgentFile[]} disk
 * @returns {AgentDirectoryDoc}
 */
export function derivedDirectory(projectId, disk) {
  return {
    projectId, version: 0, agents: sortAgents(disk.filter(file => file.error === null).map(file => entryFromFile(file, 0))),
    importedAt: null, exportedAt: null, updatedAt: 0,
  }
}

/**
 * Whether `.agent/agents` says exactly what the document says (valid files
 * only; an invalid file is reported separately and never counts).
 * @param {AgentEntry[]} agents @param {AgentFile[]|null} disk null without a working tree
 * @returns {SyncStatus}
 */
export function syncStatusOf(agents, disk) {
  if (disk === null) return 'no-worktree'
  const files = new Map(disk.filter(file => file.error === null).map(file => [file.name, file]))
  if (files.size !== agents.length) return 'unsynced'
  return agents.every(entry => sameContent(entry, files.get(entry.name))) ? 'synced' : 'unsynced'
}

/**
 * The next stored document: version + 1, sorted agents, `importedAt` set when
 * this write materializes the derived directory.
 * @param {AgentDirectoryDoc} current @param {AgentEntry[]} agents @param {number} at
 * @param {{ importedAt?: number|null, exportedAt?: number|null }} [stamps]
 * @returns {AgentDirectoryDoc}
 */
export function nextDirectory(current, agents, at, stamps = {}) {
  return {
    projectId: current.projectId,
    version: current.version + 1,
    agents: sortAgents(agents),
    importedAt: stamps.importedAt !== undefined ? stamps.importedAt : current.version === 0 ? at : current.importedAt,
    exportedAt: stamps.exportedAt !== undefined ? stamps.exportedAt : current.exportedAt,
    updatedAt: at,
  }
}

/** Why the document cannot be stored, or null (the count cap; fields are checked by agent-fields). */
export function directoryError(agents) {
  return agents.length > AGENTS_MAX ? `a project stores at most ${AGENTS_MAX} agents` : null
}

/**
 * Import the valid files into the document.
 * - `merge`: every file is upserted by name (the file wins); document agents with no file are kept.
 * - `replace`: the document becomes exactly the files; document agents with no file are removed.
 * @param {AgentEntry[]} agents @param {AgentFile[]} files valid files only @param {'merge'|'replace'} mode @param {number} at
 * @returns {{ agents: AgentEntry[], counts: { added: number, updated: number, removed: number, kept: number } }}
 */
export function importFiles(agents, files, mode, at) {
  const current = new Map(agents.map(entry => [entry.name, entry]))
  const onDisk = new Set(files.map(file => file.name))
  const counts = { added: 0, updated: 0, removed: 0, kept: 0 }
  /** @type {AgentEntry[]} */
  const next = []
  for (const file of files) {
    const before = current.get(file.name)
    if (before === undefined) counts.added += 1
    else if (!sameContent(before, file) || before.fileHash !== file.hash) counts.updated += 1
    next.push(before !== undefined && sameContent(before, file) ? { ...before, fileHash: file.hash } : entryFromFile(file, at))
  }
  for (const entry of agents) {
    if (onDisk.has(entry.name)) continue
    if (mode === 'replace') counts.removed += 1
    else {
      counts.kept += 1
      next.push(entry)
    }
  }
  return { agents: sortAgents(next), counts }
}
