/**
 * Explicit `.agent/agents` sync of the stored agent directory (M12.4;
 * docs/features/roadmap-store.md §7.3 items 4, 6 and 7). Every function here
 * runs on the project's write slot; the service wraps them.
 *
 * - Export writes each document agent to `.agent/agents/<name>.md`, never
 *   deletes an agent file, refuses to overwrite a file edited outside the
 *   board (`agent-file-conflict`) unless forced, regenerates the Codex copy,
 *   then records the file hashes (files first, document second: a crash is
 *   repaired by re-running, because a file that already says what the
 *   document says is accepted).
 * - Import reads the valid files into the document (`merge` or `replace`),
 *   then deletes every mapping whose agent is no longer in the document.
 */
import { importFiles, nextDirectory, sameContent, syncStatusOf } from './directory-doc.mjs'
import { fail } from './errors.mjs'

const IMPORT_MODES = Object.freeze(['merge', 'replace'])

/** @param {Record<string, any>} deps the service's internals (see service.mjs) */
export function createAgentSync({ store, files, root, read, write, presentAll, invalidOf, assertVersion, baseVersionOf, now, changed }) {
  /** Regenerate the Codex copy; report problems as a warning, never as a failure. @param {string} dir @returns {Promise<string|null>} */
  async function codexCopy(dir) {
    try {
      const { skipped } = await files.syncCodexAgents(dir)
      if (skipped.length === 0) return null
      return `Codex copy not updated for hand-written or unsupported files in ${files.CODEX_AGENTS_DIR.join('/')}: ${skipped.join(', ')}.`
    } catch (error) {
      return `Codex copy not updated: ${String(error?.message ?? error)}`
    }
  }

  /** The answer every sync action shares, read after the write. @param {string} projectId */
  async function state(projectId) {
    const { doc, disk } = await read(projectId)
    return { version: doc.version, agents: await presentAll(projectId, doc, disk), invalid: invalidOf(doc, disk), syncStatus: syncStatusOf(doc.agents, disk) }
  }

  const withWarning = (answer, warnings) => {
    const list = warnings.filter(Boolean)
    return list.length === 0 ? answer : { ...answer, warning: list.join(' ') }
  }

  /** @param {string} projectId @param {{ force?: unknown }} input */
  async function exportUnlocked(projectId, input = {}) {
    const force = input?.force === true
    const dir = await root(projectId)
    const { doc, disk } = await read(projectId)
    const onDisk = new Map((disk ?? []).map(file => [file.name, file]))
    /** @type {{ name: string, text: string|null, hash: string }[]} what to write (text) or keep (null) */
    const steps = []
    const conflicts = []
    for (const entry of doc.agents) {
      const target = files.serializeAgent(entry)
      const targetHash = files.hashOf(target)
      const file = onDisk.get(entry.name)
      if (file !== undefined && sameContent(entry, file)) {
        steps.push({ name: entry.name, text: null, hash: /** @type {string} */ (file.hash) })
        continue
      }
      const known = file === undefined || (file.hash !== null && (file.hash === entry.fileHash || file.hash === targetHash))
      if (!known) {
        conflicts.push({ name: entry.name, path: `${files.AGENTS_DIR.join('/')}/${entry.name}.md`, reason: file.error ?? 'edited outside the board since the last import or export' })
        if (!force) continue
      }
      steps.push({ name: entry.name, text: target, hash: targetHash })
    }
    if (conflicts.length > 0 && !force) {
      throw fail('agent-file-conflict', `Nothing was exported: ${conflicts.map(c => c.path).join(', ')} changed outside the board. Import them, or export again with force to overwrite.`, { files: conflicts })
    }
    const target = await files.projectDir(dir, files.AGENTS_DIR, { create: true })
    const written = []
    for (const step of steps) {
      if (step.text === null) continue
      await files.atomicWrite(target, `${step.name}.md`, step.text)
      written.push(step.name)
    }
    const warning = await codexCopy(dir)
    const hashes = new Map(steps.map(step => [step.name, step.hash]))
    const at = now()
    await write(nextDirectory(doc, doc.agents.map(entry => ({ ...entry, fileHash: hashes.get(entry.name) ?? entry.fileHash })), at, { exportedAt: at }))
    return withWarning({ ...(await state(projectId)), written, overwritten: force ? conflicts.map(c => c.name) : [] }, [warning])
  }

  /** @param {string} projectId @param {{ baseVersion?: unknown, mode?: unknown }} input */
  async function importUnlocked(projectId, input = {}) {
    const mode = input?.mode === undefined ? 'merge' : input.mode
    if (!IMPORT_MODES.includes(/** @type {string} */ (mode))) throw fail('invalid-agent', '"mode" must be "merge" or "replace".')
    const base = baseVersionOf(input?.baseVersion)
    const dir = await root(projectId)
    const { doc, disk } = await read(projectId)
    await assertVersion(projectId, doc, disk, base)
    const broken = (disk ?? []).filter(file => file.error !== null)
    if (broken.length > 0) {
      throw fail('agent-invalid', `Nothing was imported: fix ${broken.map(file => `${files.AGENTS_DIR.join('/')}/${file.name}.md (${file.error})`).join('; ')} first.`,
        { invalid: broken.map(file => ({ name: file.name, error: file.error })) })
    }
    const at = now()
    const { agents, counts } = importFiles(doc.agents, disk ?? [], /** @type {'merge'|'replace'} */ (mode), at)
    const next = await write(nextDirectory(doc, agents, at, { importedAt: at }))
    const warnings = []
    // The document is the commit point; a mapping whose agent is gone is an ignored orphan until swept.
    try {
      const names = new Set(next.agents.map(entry => entry.name))
      for (const row of await store.listMappings(projectId)) {
        if (!names.has(row.agent)) await store.deleteMapping(projectId, row.agent)
      }
    } catch (error) {
      warnings.push(`Model mappings of removed agents were not cleaned up: ${String(error?.message ?? error)}`)
    }
    warnings.push(await codexCopy(dir))
    return withWarning({ ...(await state(projectId)), counts }, warnings)
  }

  /** Check the links, export, then create the links; a conflict changes nothing. @param {string} projectId */
  async function applyLinksUnlocked(projectId) {
    const dir = await root(projectId)
    const preview = await files.planLinks(dir)
    const blocked = preview.filter(link => link.state === 'conflict')
    if (blocked.length > 0) {
      throw fail('link-conflict', `Nothing was changed: ${blocked.map(link => `${link.path} (${link.detail})`).join('; ')}.`, { links: preview })
    }
    const exported = await exportUnlocked(projectId, {})
    // files.applyLinks regenerates the Codex copy again (a no-op after the export); the export reported its warning.
    const links = await files.applyLinks(dir)
    changed(projectId)
    return withWarning({ links, version: exported.version, syncStatus: exported.syncStatus }, [exported.warning])
  }

  return { exportUnlocked, importUnlocked, applyLinksUnlocked }
}
