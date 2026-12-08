/**
 * `.roadmap/` project bundle bidirectional sync, first-sight clone hydration,
 * post-merge auto-sync, and one-way legacy `ROADMAP.md` migration (spec 2026-12-08 §3–§6).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { RoadmapError } from '../../core/errors.mjs'
import { commitTreeToBase as commitTreeToBaseDefault, readBaseTree, readWorktreeTree, writeWorktreeTree } from '../../core/git-tree.mjs'
import * as gitModule from '../../core/git.mjs'
import { bundleFilesOf, bundleHashOf, parseBundle, serializeBundle } from '../../core/roadmap-bundle.mjs'
import { emptyRoadmapDoc } from '../../core/roadmap-doc.mjs'
import { importRoadmapMarkdown } from '../../core/roadmap-markdown.mjs'
import { sourceOf } from '../../core/view.mjs'
import { fail } from './errors.mjs'
import { classifySyncStatus } from './model.mjs'

const ZERO_BLOB = `sha256-${'0'.repeat(64)}`
const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex')

/** Resolve `<root>/<relPath>` safely inside `root`, rejecting escapes and symlinks. */
async function safeWorktreeFile(root, relPath) {
  const target = path.resolve(root, relPath)
  const rel = path.relative(root, target)
  if (rel === '' || rel.split(path.sep)[0] === '..' || path.isAbsolute(rel)) return null
  let walked = root
  for (const part of rel.split(path.sep)) {
    walked = path.join(walked, part)
    const info = await fs.lstat(walked).catch(() => null)
    if (info === null) return { target, exists: false }
    if (info.isSymbolicLink()) return null
  }
  const stat = await fs.lstat(target).catch(() => null)
  return { target, exists: stat?.isFile() === true }
}

/**
 * @param {import('../../core/service.mjs').Kernel} kernel
 * @param {{
 *   git?: typeof gitModule,
 *   commitTreeToBase?: typeof commitTreeToBaseDefault,
 *   feedbackTable?: any,
 *   feedback?: any,
 *   qaReports?: any,
 *   qaEvidence?: any,
 *   qaBlobs?: any,
 *   projectSyncPorts?: Record<string, any>,
 * }} [deps]
 */
export function extendService(kernel, deps = {}) {
  const git = deps.git ?? gitModule
  const commitTree = deps.commitTreeToBase ?? commitTreeToBaseDefault
  const feedbackTable = deps.feedbackTable ?? deps.feedback ?? null
  const qaReports = deps.qaReports ?? null
  const qaEvidence = deps.qaEvidence ?? null
  const qaBlobs = deps.qaBlobs ?? null
  const gitOptions = { timeoutMs: kernel.config.gitTimeoutMs }

  // Pull prunes rows the incoming bundle no longer has. A table without delete
  // would leave stale rows behind and silently diverge, so refuse it at startup.
  for (const [name, table] of [['feedbackTable', feedbackTable], ['qaReports', qaReports], ['qaEvidence', qaEvidence]]) {
    if (table !== null && typeof table.delete !== 'function') {
      throw new TypeError(`project-sync: ${name} must support delete() so Pull can prune stale rows`)
    }
  }

  function mainRootOf(record) {
    return git.mainWorktreeRoot(record.commonDir)
  }

  function requireMainRoot(record) {
    const root = mainRootOf(record)
    if (root === null) throw fail('no-working-tree', 'The project has no main working tree to write .roadmap/ into.')
    return root
  }

  function projectQaRows(projectId) {
    const reports = qaReports
      ? Array.from(qaReports.entries(), ([, row]) => row).filter(row => row?.projectId === projectId)
      : []
    const evidence = qaEvidence
      ? Array.from(qaEvidence.entries(), ([, row]) => row).filter(row => row?.projectId === projectId)
      : []
    return { reports, evidence }
  }

  async function getBlobContent(blobKey) {
    if (!qaBlobs || typeof blobKey !== 'string' || blobKey === ZERO_BLOB) return null
    const found = await qaBlobs.get(blobKey)
    return typeof found?.content === 'string' && `sha256-${found.sha256}` === blobKey ? found.content : null
  }

  async function buildLocalBundle(projectId, record, docOverride) {
    const doc = docOverride !== undefined ? docOverride : await kernel.readRoadmapDoc(projectId)
    const feedbackRows = feedbackTable ? await feedbackTable.list(projectId) : []
    const { reports, evidence } = projectQaRows(projectId)
    return serializeBundle({ doc, record, feedbackRows, qaReports: reports, qaEvidence: evidence, getBlobContent })
  }

  async function readGitBundleState(record) {
    const baseCommit = await git.baseHead(record.commonDir, record.baseBranch, gitOptions)
    if (baseCommit !== null) {
      const tree = await readBaseTree(record.commonDir, record.baseBranch, '.roadmap', gitOptions)
      // Files the bundle does not own (a hand-written `.roadmap/README.md`) are
      // neither hashed nor parsed, so they cannot make a synced board look behind.
      const files = tree && tree.files.has('manifest.json') ? bundleFilesOf(tree.files) : null
      return { baseCommit, treeSha: files ? tree.treeSha : null, files, gitHash: files ? bundleHashOf(files) : null }
    }
    const root = mainRootOf(record)
    const wtFiles = root ? await readWorktreeTree(root, '.roadmap') : null
    const files = wtFiles === null ? null : bundleFilesOf(wtFiles)
    return { baseCommit: null, treeSha: null, files, gitHash: files ? bundleHashOf(files) : null }
  }

  async function hasLegacyMarkdownOf(record, baseCommit) {
    if (baseCommit !== null) {
      const file = await git.readBaseFile(record.commonDir, record.baseBranch, record.roadmapPath, gitOptions).catch(() => null)
      return file !== null && file !== undefined && typeof file.text === 'string'
    }
    const root = mainRootOf(record)
    if (!root) return false
    const check = await safeWorktreeFile(root, record.roadmapPath)
    return check?.exists === true
  }

  /**
   * Ordered multi-domain hydration (spec §6):
   * 1) `roadmaps` (`RoadmapDoc`), 2) `feedback`, 3) `qa_blobs`/`qa_evidence`/`qa_reports`,
   * 4) returns the hydrated `ProjectRecord` so the caller commits `projects` last.
   */
  async function applyHydratedBundle(projectId, record, parsed, { treeSha, baseCommit, bumpConfig = true }) {
    const at = kernel.now()
    const currentDoc = await kernel.readRoadmapDoc(projectId)
    const nextDoc = { ...parsed.doc, projectId, version: (currentDoc?.version ?? 0) + 1 }
    await kernel.writeRoadmapDoc(projectId, nextDoc)

    const writtenFeedback = []
    if (feedbackTable) {
      const existingFb = await feedbackTable.list(projectId)
      const existingById = new Map(existingFb.map(row => [row.id, row]))
      const incomingIds = new Set(parsed.feedbackRows.map(row => row.id))
      for (const old of existingFb) {
        if (!incomingIds.has(old.id)) await feedbackTable.delete(projectId, old.id)
      }
      for (const row of parsed.feedbackRows) {
        const prev = existingById.get(row.id)
        const merged = Array.isArray(prev?.sessions) ? { ...row, sessions: prev.sessions } : row
        await feedbackTable.put(merged)
        writtenFeedback.push(merged)
      }
    } else {
      writtenFeedback.push(...parsed.feedbackRows)
    }

    if (qaBlobs) {
      for (const blobRow of parsed.qaBlobs) {
        const key = `sha256-${blobRow.sha256}`
        const known = await qaBlobs.get(key)
        if (known?.sha256 !== blobRow.sha256 || typeof known.content !== 'string') {
          await qaBlobs.put(key, blobRow)
        }
      }
    }

    const writtenEvidence = []
    if (qaEvidence) {
      const incomingEvIds = new Set(parsed.qaEvidence.map(row => row.id))
      for (const [key, row] of [...qaEvidence.entries()]) {
        if (row?.projectId === projectId && !incomingEvIds.has(key)) await qaEvidence.delete(key)
      }
      for (const evRow of parsed.qaEvidence) {
        let toStore = evRow
        if (evRow.syncedWithoutBlob === true && qaBlobs && evRow.blob !== ZERO_BLOB) {
          const localContent = await getBlobContent(evRow.blob)
          if (localContent !== null) {
            const { syncedWithoutBlob: _drop, ...withLocalBlob } = evRow
            toStore = withLocalBlob
          }
        }
        await qaEvidence.put(toStore.id, toStore)
        writtenEvidence.push(toStore)
      }
    } else {
      writtenEvidence.push(...parsed.qaEvidence)
    }

    if (qaReports) {
      const incomingRepIds = new Set(parsed.qaReports.map(row => row.id))
      for (const [key, row] of [...qaReports.entries()]) {
        if (row?.projectId === projectId && !incomingRepIds.has(key)) await qaReports.delete(key)
      }
      for (const repRow of parsed.qaReports) await qaReports.put(repRow.id, repRow)
    }

    const nextRecord = {
      ...record,
      roadmapSource: 'db',
      baseBranch: parsed.settings.baseBranch,
      pilotConfig: {
        ...(record.pilotConfig?.superpowersInstall != null ? { superpowersInstall: record.pilotConfig.superpowersInstall } : {}),
        superpowers: parsed.settings.pilotConfig.superpowers === true,
        maxGoalRounds: parsed.settings.pilotConfig.maxGoalRounds,
      },
      events: parsed.events,
      checkpoints: [],
      sequenceFloor: 0,
      configVersion: bumpConfig ? (record.configVersion ?? 1) + 1 : (record.configVersion ?? 1),
      updatedAt: at,
    }
    if (parsed.settings.verifyCommand.trim() === '') delete nextRecord.verifyCommand
    else nextRecord.verifyCommand = parsed.settings.verifyCommand.trim()

    const postLocal = await serializeBundle({
      doc: nextDoc,
      record: nextRecord,
      feedbackRows: writtenFeedback,
      qaReports: parsed.qaReports,
      qaEvidence: writtenEvidence,
      getBlobContent,
    })
    nextRecord.bundleSync = {
      bundleHash: parsed.bundleHash,
      localBundleHash: postLocal.bundleHash,
      treeSha,
      baseCommit,
      at,
    }
    return { nextRecord, localHash: postLocal.bundleHash }
  }

  /** Probe `.roadmap/` on the base branch (falling back to the checked-out branch or worktree). */
  async function probeGitBundleState(record) {
    let gitState = await readGitBundleState(record)
    if (gitState.files === null && gitState.baseCommit === null) {
      const headBranch = await git.currentBranch(record.commonDir, gitOptions)
      if (!headBranch.startsWith('HEAD@') && headBranch !== record.baseBranch) {
        const headCommit = await git.baseHead(record.commonDir, headBranch, gitOptions)
        if (headCommit !== null) {
          const tree = await readBaseTree(record.commonDir, headBranch, '.roadmap', gitOptions)
          if (tree && tree.files.has('manifest.json')) {
            const files = bundleFilesOf(tree.files)
            gitState = { baseCommit: headCommit, treeSha: tree.treeSha, files, gitHash: bundleHashOf(files) }
          }
        }
      }
    }
    return gitState
  }

  /** First-sight clone auto-hydration hook invoked inside `projectForCwd`'s write slot. */
  async function hydrateFirstSight(initialRecord) {
    let gitState
    try {
      gitState = await probeGitBundleState(initialRecord)
    } catch (error) {
      // A malformed bundle is a real problem the user must see; an unreadable
      // repository keeps first sight on its legacy/blank fallback.
      if (error?.code === 'bundle-invalid') throw error
      kernel.logger?.warn?.(`roadmap-board: first-sight .roadmap/ hydration skipped for ${initialRecord.projectId}: ${String(error?.message ?? error)}`)
      return null
    }
    if (gitState.files === null) return null
    const parsed = parseBundle(gitState.files, { projectId: initialRecord.projectId, now: kernel.now() })
    const { nextRecord } = await applyHydratedBundle(initialRecord.projectId, initialRecord, parsed, {
      treeSha: gitState.treeSha,
      baseCommit: gitState.baseCommit,
      bumpConfig: false,
    })
    return nextRecord
  }

  if (deps.projectSyncPorts && typeof deps.projectSyncPorts === 'object') {
    deps.projectSyncPorts.hydrateFirstSight = hydrateFirstSight
  }

  async function computeSyncStatus(projectId, record) {
    const [localBundle, gitState] = await Promise.all([
      buildLocalBundle(projectId, record),
      readGitBundleState(record),
    ])
    const hasLegacyMarkdown = await hasLegacyMarkdownOf(record, gitState.baseCommit)
    const status = classifySyncStatus({
      localHash: localBundle.bundleHash,
      gitHash: gitState.gitHash,
      bundleSync: record.bundleSync ?? null,
    })
    return {
      status,
      localHash: localBundle.bundleHash,
      gitHash: gitState.gitHash,
      baseCommit: gitState.baseCommit,
      syncedAt: record.bundleSync?.at ?? null,
      hasLegacyMarkdown,
    }
  }

  return {
    async projectSyncStatus(projectId) {
      const record = kernel.requireRecord(projectId)
      return computeSyncStatus(projectId, record)
    },

    projectSyncPush(projectId, { commitToBase = true, force = false, message } = {}) {
      kernel.requireRecord(projectId)
      return kernel.serialize(projectId, async () => {
        kernel.assertNotIntegrating(projectId)
        const record = kernel.requireRecord(projectId)
        if (sourceOf(record) !== 'db') {
          throw fail('roadmap-invalid', `Project still reads legacy ${record.roadmapPath} from git; run migrate first.`)
        }
        const root = requireMainRoot(record)
        const [localBundle, gitState] = await Promise.all([
          buildLocalBundle(projectId, record),
          readGitBundleState(record),
        ])
        const status = classifySyncStatus({
          localHash: localBundle.bundleHash,
          gitHash: gitState.gitHash,
          bundleSync: record.bundleSync ?? null,
        })
        // A clone whose only local difference is foreign-session sanitization is
        // already in sync; pushing would erase the owning machine's live claims.
        if (status === 'synced' && localBundle.bundleHash !== gitState.gitHash &&
            localBundle.bundleHash === record.bundleSync?.localBundleHash) {
          const view = await kernel.refresh(projectId, { force: true })
          return {
            status: 'synced',
            commit: null,
            treeSha: record.bundleSync?.treeSha ?? null,
            noop: true,
            filesWritten: 0,
            warnings: [],
            view,
          }
        }
        if (!force && (status === 'diverged' || status === 'behind')) {
          throw fail('sync-diverged', `Cannot push while .roadmap/ sync status is "${status}"; pull first or pass force: true.`, { status })
        }

        const at = kernel.now()
        let commit = null
        let treeSha = null
        let noop = false
        let filesWritten = localBundle.files.size
        let warnings = []

        if (commitToBase !== false) {
          const commitMessage = typeof message === 'string' && message.trim() !== ''
            ? message.trim()
            : 'chore(roadmap): sync .roadmap/ project bundle'
          const res = await commitTree(root, {
            commonDir: record.commonDir,
            baseBranch: record.baseBranch,
            prefix: '.roadmap',
            files: localBundle.files,
            expected: gitState.baseCommit,
            message: commitMessage,
          }, gitOptions)
          if (!res.ok) throw fail('base-busy', `Cannot commit .roadmap/ to ${record.baseBranch}: ${res.reason}.`)
          commit = res.commit
          treeSha = res.treeSha
          noop = res.noop
          warnings = res.warnings ?? []
        } else {
          const written = await writeWorktreeTree(root, localBundle.files, '.roadmap')
          filesWritten = written.filesWritten
        }

        const syncPoint = { bundleHash: localBundle.bundleHash, localBundleHash: localBundle.bundleHash, treeSha, baseCommit: commit, at }
        const nextRecord = {
          ...record,
          // A files-only export changes neither git nor the last real sync point:
          // recording the local hash here would invert `ahead` into `behind` and
          // invite a pull that throws the exported edit away.
          ...(commitToBase === false ? {} : { bundleSync: syncPoint }),
          updatedAt: at,
        }
        await kernel.table.put(projectId, nextRecord)
        const view = await kernel.refresh(projectId, { force: true })
        // A files-only export did not sync with git: answer the status the next
        // GET /sync reports (normally "ahead"), not a misleading "synced".
        return { status: commitToBase === false ? status : 'synced', commit, treeSha, noop, filesWritten, warnings, view }
      })
    },

    projectSyncPull(projectId, { force = false } = {}) {
      kernel.requireRecord(projectId)
      return kernel.serialize(projectId, async () => {
        kernel.assertNotIntegrating(projectId)
        const record = kernel.requireRecord(projectId)
        const [localBundle, gitState] = await Promise.all([
          buildLocalBundle(projectId, record),
          readGitBundleState(record),
        ])
        if (gitState.files === null) {
          throw fail('bundle-missing', `No .roadmap/manifest.json found on branch ${record.baseBranch}.`)
        }
        const status = classifySyncStatus({
          localHash: localBundle.bundleHash,
          gitHash: gitState.gitHash,
          bundleSync: record.bundleSync ?? null,
        })
        if (!force && (status === 'ahead' || status === 'diverged')) {
          throw fail('sync-diverged', `Cannot pull while .roadmap/ sync status is "${status}"; push first or pass force: true.`, { status })
        }

        // Parse & cross-validate the entire incoming bundle in memory before mutating any table.
        const parsed = parseBundle(gitState.files, { projectId, now: kernel.now() })
        const { nextRecord, localHash } = await applyHydratedBundle(projectId, record, parsed, {
          treeSha: gitState.treeSha,
          baseCommit: gitState.baseCommit,
          bumpConfig: true,
        })
        await kernel.table.put(projectId, nextRecord)
        kernel.setWatchEnabled(projectId, false)
        const view = await kernel.refresh(projectId, { force: true })
        const hasLegacyMarkdown = await hasLegacyMarkdownOf(nextRecord, gitState.baseCommit)
        return {
          ...view,
          sync: {
            status: 'synced',
            localHash,
            gitHash: parsed.bundleHash,
            baseCommit: gitState.baseCommit,
            syncedAt: nextRecord.bundleSync.at,
            hasLegacyMarkdown,
          },
        }
      })
    },

    projectSyncMigrate(projectId, { commitToBase = true, removeLegacyMarkdown = false } = {}) {
      kernel.requireRecord(projectId)
      return kernel.serialize(projectId, async () => {
        kernel.assertNotIntegrating(projectId)
        const record = kernel.requireRecord(projectId)
        const root = requireMainRoot(record)
        const at = kernel.now()
        const baseCommit = await git.baseHead(record.commonDir, record.baseBranch, gitOptions)

        let legacyFile = null
        if (baseCommit !== null) {
          legacyFile = await git.readBaseFile(record.commonDir, record.baseBranch, record.roadmapPath, gitOptions).catch(() => null)
        } else {
          const wtLegacy = await safeWorktreeFile(root, record.roadmapPath)
          if (wtLegacy?.exists) {
            const text = await fs.readFile(wtLegacy.target, 'utf8').catch(() => null)
            if (text !== null) legacyFile = { text, commit: null }
          }
        }

        const currentDoc = await kernel.readRoadmapDoc(projectId)
        let nextDoc = currentDoc
        if (sourceOf(record) === 'git' || (nextDoc === null && legacyFile !== null && typeof legacyFile.text === 'string')) {
          if (legacyFile === null || typeof legacyFile.text !== 'string') {
            throw new RoadmapError('roadmap-missing', `No ${record.roadmapPath} on branch ${record.baseBranch}.`, 503)
          }
          const imported = importRoadmapMarkdown(legacyFile.text, {
            projectId,
            now: at,
            fileHash: sha256(legacyFile.text),
            title: record.repoName,
            source: baseCommit !== null ? 'git' : 'worktree',
            commit: legacyFile.commit ?? null,
            path: record.roadmapPath,
          })
          nextDoc = { ...imported, projectId, version: (currentDoc?.version ?? 0) + 1, updatedAt: at }
        } else if (nextDoc === null) {
          const blank = emptyRoadmapDoc({ projectId, title: record.repoName, now: at })
          nextDoc = { ...blank, projectId, version: 1, updatedAt: at }
        }
        const docChanged = nextDoc !== currentDoc

        const draftRecord = {
          ...record,
          roadmapSource: 'db',
          configVersion: (record.configVersion ?? 1) + 1,
          updatedAt: at,
        }
        const localBundle = await buildLocalBundle(projectId, draftRecord, nextDoc)

        let commit = null
        let treeSha = null
        let removedLegacyMarkdown = false
        let warnings = []

        if (commitToBase !== false) {
          const hasLegacyInGit = baseCommit !== null && legacyFile !== null && typeof legacyFile.text === 'string'
          const removePaths = removeLegacyMarkdown === true && hasLegacyInGit ? [record.roadmapPath] : []
          const message = removePaths.length > 0
            ? `chore(roadmap): migrate ${record.roadmapPath} to .roadmap/`
            : 'chore(roadmap): initialize .roadmap/ project bundle'
          const res = await commitTree(root, {
            commonDir: record.commonDir,
            baseBranch: record.baseBranch,
            prefix: '.roadmap',
            files: localBundle.files,
            removePaths,
            expected: baseCommit,
            message,
          }, gitOptions)
          if (!res.ok) throw fail('base-busy', `Cannot commit .roadmap/ migration to ${record.baseBranch}: ${res.reason}.`)
          commit = res.commit
          treeSha = res.treeSha
          removedLegacyMarkdown = removePaths.length > 0
          warnings = res.warnings ?? []
        } else {
          await writeWorktreeTree(root, localBundle.files, '.roadmap')
        }

        // Parity with Pull: the document and then the record are written only
        // once the repository side is settled, so a base-busy/moved refusal
        // leaves the project in its previous git mode and retryable.
        if (docChanged) await kernel.writeRoadmapDoc(projectId, nextDoc)
        if (commitToBase === false && removeLegacyMarkdown === true) {
          const wtLegacy = await safeWorktreeFile(root, record.roadmapPath)
          if (wtLegacy?.exists) {
            await fs.unlink(wtLegacy.target).catch(() => {})
            removedLegacyMarkdown = true
          }
        }

        const nextRecord = {
          ...draftRecord,
          bundleSync: {
            bundleHash: localBundle.bundleHash,
            localBundleHash: localBundle.bundleHash,
            treeSha,
            baseCommit: commit ?? baseCommit,
            at,
          },
        }
        await kernel.table.put(projectId, nextRecord)
        kernel.setWatchEnabled(projectId, false)
        const view = await kernel.refresh(projectId, { force: true })
        return { status: 'synced', commit, removedLegacyMarkdown, warnings, view }
      })
    },

    async projectSyncAutoAfterMerge(projectId, label) {
      try {
        await kernel.serialize(projectId, async () => {
          const record = kernel.table.get(projectId)
          if (!record || sourceOf(record) !== 'db') return
          const gitState = await readGitBundleState(record)
          if (record.bundleSync == null && gitState.files === null) return
          const root = mainRootOf(record)
          if (root === null) return

          const localBundle = await buildLocalBundle(projectId, record)
          const status = classifySyncStatus({
            localHash: localBundle.bundleHash,
            gitHash: gitState.gitHash,
            bundleSync: record.bundleSync ?? null,
          })
          if (status === 'synced') return
          if (status === 'diverged' || status === 'behind') {
            kernel.logger?.warn?.(`roadmap-board: post-merge auto-sync skipped for ${projectId}: sync status is "${status}"`)
            return
          }

          const cleanLabel = typeof label === 'string' && label.trim() !== ''
            ? label.trim().replace(/\s+/g, ' ').slice(0, 200)
            : 'merge'
          const res = await commitTree(root, {
            commonDir: record.commonDir,
            baseBranch: record.baseBranch,
            prefix: '.roadmap',
            files: localBundle.files,
            expected: gitState.baseCommit,
            message: `chore(roadmap): sync board state after ${cleanLabel}`,
          }, gitOptions)
          if (!res.ok) {
            kernel.logger?.warn?.(`roadmap-board: post-merge auto-sync skipped (${res.code}): ${res.reason}`)
            return
          }

          const at = kernel.now()
          const nextRecord = {
            ...record,
            bundleSync: {
              bundleHash: localBundle.bundleHash,
              localBundleHash: localBundle.bundleHash,
              treeSha: res.treeSha,
              baseCommit: res.commit,
              at,
            },
            updatedAt: at,
          }
          await kernel.table.put(projectId, nextRecord)
          await kernel.refresh(projectId, { force: true })
        })
      } catch (error) {
        kernel.logger?.warn?.(`roadmap-board: post-merge auto-sync failed for ${projectId}: ${String(error?.message ?? error)}`)
      }
    },
  }
}
