/** Hydration of a `.roadmap/` bundle into the local board (spec 2026-12-08 §6). */
import { parseBundle, serializeBundle } from '../../core/roadmap-bundle.mjs'

const ZERO_BLOB = `sha256-${'0'.repeat(64)}`

/**
 * @param {{
 *   kernel: import('../../core/service.mjs').Kernel,
 *   gitState: ReturnType<typeof import('./git-state.mjs').createGitState>,
 *   feedbackTable?: any,
 *   qaReports?: any,
 *   qaEvidence?: any,
 *   qaBlobs?: any,
 * }} deps
 */
export function createHydration({ kernel, gitState, feedbackTable, qaReports, qaEvidence, qaBlobs }) {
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

  /** First-sight clone auto-hydration hook invoked inside `projectForCwd`'s write slot. */
  async function hydrateFirstSight(initialRecord) {
    let gitStateNow
    try {
      gitStateNow = await gitState.probeGitBundleState(initialRecord)
    } catch (error) {
      // A malformed bundle is a real problem the user must see; an unreadable
      // repository keeps first sight on its legacy/blank fallback.
      if (error?.code === 'bundle-invalid') throw error
      kernel.logger?.warn?.(`roadmap-board: first-sight .roadmap/ hydration skipped for ${initialRecord.projectId}: ${String(error?.message ?? error)}`)
      return null
    }
    if (gitStateNow.files === null) return null
    const parsed = parseBundle(gitStateNow.files, { projectId: initialRecord.projectId, now: kernel.now() })
    // A worktree/other branch bundle may name its own base branch; adopting it
    // is safe only when the manifest and the checked-out branch agree.
    if (gitStateNow.sourceBranch !== null && parsed.settings.baseBranch !== gitStateNow.sourceBranch) return null
    const { nextRecord } = await applyHydratedBundle(initialRecord.projectId, initialRecord, parsed, {
      treeSha: gitStateNow.treeSha,
      baseCommit: gitStateNow.baseCommit,
      bumpConfig: false,
    })
    return nextRecord
  }

  return { buildLocalBundle, applyHydratedBundle, hydrateFirstSight }
}
