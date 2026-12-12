/**
 * Per-project sync settings (M17.1): `syncMode: 'local' | 'origin'` and
 * `remoteName` (default `origin`), validated and checked against the real Git
 * remote before the project record is written.
 *
 * Extracted from `src/core/service.mjs` so that legacy file stays under its
 * architecture size cap; the kernel calls this inside its project write slot.
 */
import { RoadmapError, fail } from './errors.mjs'
import { normalizeRemoteName, remoteUrl } from './git-remote.mjs'

/** Default remote name when the project sets none. */
export const DEFAULT_REMOTE = 'origin'

/** Where a project syncs: an absent or unknown `syncMode` reads `'local'`. @param {{ syncMode?: string }|null|undefined} record */
export function syncModeOf(record) {
  return record?.syncMode === 'origin' ? 'origin' : 'local'
}

/** The project's Git remote name (`remoteName`, trimmed), defaulting to `origin`. @param {{ remoteName?: string }|null|undefined} record */
export function remoteNameOf(record) {
  const name = typeof record?.remoteName === 'string' ? record.remoteName.trim() : ''
  return name === '' ? DEFAULT_REMOTE : name
}

/**
 * Apply `syncMode`/`remoteName` to `next` and refuse origin mode without a
 * configured remote. Nothing is written here.
 * @param {{
 *   record: { commonDir: string, syncMode?: 'local'|'origin', remoteName?: string },
 *   next: any,
 *   settings: { syncMode?: 'local'|'origin', remoteName?: string },
 *   git?: { remoteUrl: typeof remoteUrl },
 *   gitOptions?: object,
 * }} input
 * @returns {Promise<void>}
 */
export async function applySyncSettings({ record, next, settings, git = { remoteUrl }, gitOptions = {} }) {
  if (settings.syncMode !== undefined) {
    if (settings.syncMode !== 'local' && settings.syncMode !== 'origin') {
      throw new RoadmapError('bad-request', '"syncMode" must be "local" or "origin".', 400)
    }
    next.syncMode = settings.syncMode
  }
  if (settings.remoteName !== undefined) {
    const name = normalizeRemoteName(settings.remoteName)
    if (name === null) throw new RoadmapError('bad-request', '"remoteName" must be a plain Git remote name.', 400)
    next.remoteName = name
  }
  if ((settings.syncMode === undefined && settings.remoteName === undefined) || (next.syncMode ?? 'local') !== 'origin') return

  // The effective pair: changing the remote of an existing origin project must
  // pass the same existence check as switching the mode.
  const remoteName = next.remoteName ?? DEFAULT_REMOTE
  let url = null
  try {
    // A test-injected git module may predate this helper; fall back to the core reader.
    const readRemote = typeof git?.remoteUrl === 'function' ? git.remoteUrl : remoteUrl
    url = await readRemote(record.commonDir, remoteName, gitOptions)
  } catch (error) {
    throw fail('origin-probe-failed', `Cannot inspect Git remote "${remoteName}": ${String(error?.message ?? error)}`, { remote: remoteName })
  }
  if (url === null) {
    throw fail('origin-missing', `No Git remote "${remoteName}" is configured for this project.`, { remote: remoteName })
  }
}
