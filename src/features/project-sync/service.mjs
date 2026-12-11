/**
 * `.roadmap/` project bundle bidirectional sync, first-sight clone hydration,
 * post-merge auto-sync, and one-way legacy `ROADMAP.md` migration (spec 2026-12-08 §3–§6).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'

import { RoadmapError } from '../../core/errors.mjs'
import { commitTreeToBase as commitTreeToBaseDefault, writeWorktreeTree } from '../../core/git-tree.mjs'
import * as gitModule from '../../core/git.mjs'
import { parseBundle } from '../../core/roadmap-bundle.mjs'
import { emptyRoadmapDoc } from '../../core/roadmap-doc.mjs'
import { importRoadmapMarkdown } from '../../core/roadmap-markdown.mjs'
import { sourceOf } from '../../core/view.mjs'
import { fail } from './errors.mjs'
import { createGitState, safeWorktreeFile } from './git-state.mjs'
import { createHydration } from './hydrate.mjs'
import { classifySyncStatus } from './model.mjs'

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex')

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

  const gitState = createGitState({ git, gitOptions })
  const hydration = createHydration({ kernel, gitState, feedbackTable, qaReports, qaEvidence, qaBlobs })
  const { mainRootOf, requireMainRoot, readGitBundleState, hasLegacyMarkdownOf } = gitState
  const { buildLocalBundle, applyHydratedBundle } = hydration

  if (deps.projectSyncPorts && typeof deps.projectSyncPorts === 'object') {
    deps.projectSyncPorts.hydrateFirstSight = hydration.hydrateFirstSight
  }

  /**
   * In origin mode, push the base branch after its local commit (M17.1). The
   * outcome is written with the rest of this push's record update, so the local
   * commit is always kept and a failure stays visible for Retry.
   * @param {any} record
   */
  async function pushOriginAfterCommit(record) {
    if (record?.syncMode !== 'origin') return null
    const pushMain = deps.originSyncPorts?.pushMain
    if (typeof pushMain !== 'function') {
      return {
        outcome: 'failed',
        reason: 'Origin sync is unavailable in this composition.',
        at: kernel.now(),
        commit: null,
        branch: record.baseBranch,
        remote: record.remoteName ?? 'origin',
      }
    }
    try {
      return await pushMain(record)
    } catch (error) {
      return {
        outcome: 'failed',
        reason: String(error?.message ?? error).slice(0, 500),
        at: kernel.now(),
        commit: null,
        branch: record.baseBranch,
        remote: record.remoteName ?? 'origin',
      }
    }
  }

  /** A failed remote push is a warning the existing push/migrate UI already renders. */
  function pushWarning(record, push) {
    return `Could not push ${record.baseBranch} to ${push.remote}: ${push.reason}. The local commit is kept; Retry from the origin sync status.`
  }

  async function computeSyncStatus(projectId, record) {
    const [localBundle, state] = await Promise.all([
      buildLocalBundle(projectId, record),
      readGitBundleState(record),
    ])
    const hasLegacyMarkdown = await hasLegacyMarkdownOf(record, state.baseCommit)
    const status = classifySyncStatus({
      localHash: localBundle.bundleHash,
      gitHash: state.gitHash,
      bundleSync: record.bundleSync ?? null,
    })
    return {
      status,
      localHash: localBundle.bundleHash,
      gitHash: state.gitHash,
      baseCommit: state.baseCommit,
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
        const [localBundle, state] = await Promise.all([
          buildLocalBundle(projectId, record),
          readGitBundleState(record),
        ])
        const status = classifySyncStatus({
          localHash: localBundle.bundleHash,
          gitHash: state.gitHash,
          bundleSync: record.bundleSync ?? null,
        })
        // A clone whose only local difference is foreign-session sanitization is
        // already in sync; pushing would erase the owning machine's live claims.
        if (status === 'synced' && localBundle.bundleHash !== state.gitHash &&
            localBundle.bundleHash === record.bundleSync?.localBundleHash) {
          const view = await kernel.refresh(projectId, { force: true })
          return {
            status: 'synced',
            commit: null,
            treeSha: record.bundleSync?.treeSha ?? null,
            noop: true,
            filesWritten: 0,
            warnings: [],
            push: null,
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
            expected: state.baseCommit,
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

        // Origin mode pushes main after its local commit. A failed push is
        // recorded here, not thrown: the local commit is already the truth.
        const push = commitToBase === false ? null : await pushOriginAfterCommit(record)
        if (push?.outcome === 'failed') warnings = [...warnings, pushWarning(record, push)]
        const syncPoint = { bundleHash: localBundle.bundleHash, localBundleHash: localBundle.bundleHash, treeSha, baseCommit: commit, at }
        const nextRecord = {
          ...record,
          // A files-only export changes neither git nor the last real sync point:
          // recording the local hash here would invert `ahead` into `behind` and
          // invite a pull that throws the exported edit away.
          ...(commitToBase === false ? {} : { bundleSync: syncPoint }),
          ...(push === null ? {} : { originPush: push }),
          updatedAt: at,
        }
        await kernel.table.put(projectId, nextRecord)
        const view = await kernel.refresh(projectId, { force: true })
        // A files-only export did not sync with git: answer the status the next
        // GET /sync reports (normally "ahead"), not a misleading "synced".
        return { status: commitToBase === false ? status : 'synced', commit, treeSha, noop, filesWritten, warnings, push, view }
      })
    },

    projectSyncPull(projectId, { force = false } = {}) {
      kernel.requireRecord(projectId)
      return kernel.serialize(projectId, async () => {
        kernel.assertNotIntegrating(projectId)
        const record = kernel.requireRecord(projectId)
        const [localBundle, state] = await Promise.all([
          buildLocalBundle(projectId, record),
          readGitBundleState(record),
        ])
        if (state.files === null) {
          throw fail('bundle-missing', `No .roadmap/manifest.json found on branch ${record.baseBranch}.`)
        }
        const status = classifySyncStatus({
          localHash: localBundle.bundleHash,
          gitHash: state.gitHash,
          bundleSync: record.bundleSync ?? null,
        })
        if (!force && (status === 'ahead' || status === 'diverged')) {
          throw fail('sync-diverged', `Cannot pull while .roadmap/ sync status is "${status}"; push first or pass force: true.`, { status })
        }

        // Parse & cross-validate the entire incoming bundle in memory before mutating any table.
        const parsed = parseBundle(state.files, { projectId, now: kernel.now() })
        const { nextRecord, localHash } = await applyHydratedBundle(projectId, record, parsed, {
          treeSha: state.treeSha,
          baseCommit: state.baseCommit,
          bumpConfig: true,
        })
        await kernel.table.put(projectId, nextRecord)
        kernel.setWatchEnabled(projectId, false)
        const view = await kernel.refresh(projectId, { force: true })
        const hasLegacyMarkdown = await hasLegacyMarkdownOf(nextRecord, state.baseCommit)
        return {
          ...view,
          sync: {
            status: 'synced',
            localHash,
            gitHash: parsed.bundleHash,
            baseCommit: state.baseCommit,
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

        const push = commitToBase === false ? null : await pushOriginAfterCommit(record)
        if (push?.outcome === 'failed') warnings = [...warnings, pushWarning(record, push)]
        const nextRecord = {
          ...draftRecord,
          bundleSync: {
            bundleHash: localBundle.bundleHash,
            localBundleHash: localBundle.bundleHash,
            treeSha,
            baseCommit: commit ?? baseCommit,
            at,
          },
          ...(push === null ? {} : { originPush: push }),
        }
        await kernel.table.put(projectId, nextRecord)
        kernel.setWatchEnabled(projectId, false)
        const view = await kernel.refresh(projectId, { force: true })
        return { status: 'synced', commit, removedLegacyMarkdown, warnings, push, view }
      })
    },

    async projectSyncAutoAfterMerge(projectId, label) {
      try {
        await kernel.serialize(projectId, async () => {
          const record = kernel.table.get(projectId)
          if (!record || sourceOf(record) !== 'db') return
          const state = await readGitBundleState(record)
          if (record.bundleSync == null && state.files === null) return
          const root = mainRootOf(record)
          if (root === null) return

          const localBundle = await buildLocalBundle(projectId, record)
          const status = classifySyncStatus({
            localHash: localBundle.bundleHash,
            gitHash: state.gitHash,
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
            expected: state.baseCommit,
            message: `chore(roadmap): sync board state after ${cleanLabel}`,
          }, gitOptions)
          if (!res.ok) {
            kernel.logger?.warn?.(`roadmap-board: post-merge auto-sync skipped (${res.code}): ${res.reason}`)
            return
          }

          const at = kernel.now()
          const push = await pushOriginAfterCommit(record)
          if (push?.outcome === 'failed') {
            kernel.logger?.warn?.(`roadmap-board: post-merge auto-sync could not push ${record.baseBranch} to ${push.remote}: ${push.reason}`)
          }
          const nextRecord = {
            ...record,
            bundleSync: {
              bundleHash: localBundle.bundleHash,
              localBundleHash: localBundle.bundleHash,
              treeSha: res.treeSha,
              baseCommit: res.commit,
              at,
            },
            ...(push === null ? {} : { originPush: push }),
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
