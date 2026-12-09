/** Repository-side `.roadmap/` reads and the main-worktree paths `project-sync` writes to. */
import fs from 'node:fs/promises'
import path from 'node:path'

import { readBaseTree, readWorktreeTree } from '../../core/git-tree.mjs'
import { bundleFilesOf, bundleHashOf } from '../../core/roadmap-bundle.mjs'
import { fail } from './errors.mjs'

/** Resolve `<root>/<relPath>` safely inside `root`, rejecting escapes and symlinks. */
export async function safeWorktreeFile(root, relPath) {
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
 * @param {{ git: any, gitOptions: object }} deps
 */
export function createGitState({ git, gitOptions }) {
  function mainRootOf(record) {
    return git.mainWorktreeRoot(record.commonDir)
  }

  function requireMainRoot(record) {
    const root = mainRootOf(record)
    if (root === null) throw fail('no-working-tree', 'The project has no main working tree to write .roadmap/ into.')
    return root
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
   * Probe `.roadmap/` for first sight. When `baseBranch` has no commits the
   * worktree reflects the checked-out branch, so report that branch as the
   * source; hydration may adopt it only if the manifest names it too.
   */
  async function probeGitBundleState(record) {
    const base = await readGitBundleState(record)
    if (base.baseCommit !== null) return { ...base, sourceBranch: null }
    const headBranch = await git.currentBranch(record.commonDir, gitOptions)
    if (headBranch.startsWith('HEAD@') || headBranch === record.baseBranch) {
      return { ...base, sourceBranch: headBranch.startsWith('HEAD@') ? null : headBranch }
    }
    const headCommit = await git.baseHead(record.commonDir, headBranch, gitOptions)
    if (headCommit === null) return { ...base, sourceBranch: headBranch }
    // Prefer the committed branch over the worktree: a bundle that only exists
    // as untracked files cannot be re-read on the next `GET /sync`.
    const tree = await readBaseTree(record.commonDir, headBranch, '.roadmap', gitOptions)
    if (!tree?.files.has('manifest.json')) return { ...base, treeSha: null, files: null, gitHash: null, sourceBranch: headBranch }
    const files = bundleFilesOf(tree.files)
    return { baseCommit: headCommit, treeSha: tree.treeSha, files, gitHash: bundleHashOf(files), sourceBranch: headBranch }
  }

  return { mainRootOf, requireMainRoot, readGitBundleState, hasLegacyMarkdownOf, probeGitBundleState }
}
