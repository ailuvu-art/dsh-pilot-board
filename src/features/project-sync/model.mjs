/**
 * Pure `.roadmap/` sync status classification (spec 2026-12-08 §3.3).
 *
 * Handles post-sanitization local hashes (`bundleSync.localBundleHash`):
 * when a repository `.roadmap/state/tasks.json` contains foreign `in_progress`
 * or `blocked` tasks, hydration sanitizes them to `todo` in the local ledger,
 * so re-serializing the local database yields `localBundleHash` while the
 * machine remains `'synced'` with `bundleSync.bundleHash`.
 *
 * @param {{
 *   localHash: string,
 *   gitHash: string | null,
 *   bundleSync?: { bundleHash?: string | null, localBundleHash?: string | null } | null,
 *   lastSyncedHash?: string | null,
 * }} input
 * @returns {'uninitialized' | 'synced' | 'ahead' | 'behind' | 'diverged'}
 */
export function classifySyncStatus({ localHash, gitHash, bundleSync = null, lastSyncedHash = null }) {
  if (gitHash === null) return 'uninitialized'
  if (localHash === gitHash) return 'synced'
  const syncedGitHash = bundleSync?.bundleHash ?? lastSyncedHash ?? null
  const syncedLocalHash = bundleSync?.localBundleHash ?? syncedGitHash
  if (syncedGitHash !== null && syncedGitHash === gitHash && localHash === syncedLocalHash) return 'synced'
  if (syncedGitHash !== null && syncedGitHash === gitHash && localHash !== syncedLocalHash) return 'ahead'
  if (syncedLocalHash !== null && localHash === syncedLocalHash && gitHash !== syncedGitHash) return 'behind'
  return 'diverged'
}
