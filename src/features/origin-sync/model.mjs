/**
 * Pure helpers of the origin-sync feature (M17.1): the project's sync mode,
 * its remote, the remote probe, and the recorded push outcome.
 *
 * No I/O lives here; `service.mjs` runs Git and storage. The sync mode and
 * remote name readers live in core (`src/core/sync-settings.mjs`), shared with forge-sync.
 */

/**
 * Probe answer for a remote: `{ name, exists, url }`. A missing remote is a
 * normal state, never an error; `url` is `null` then.
 * @param {string} name @param {string|null|undefined} url
 */
export function remoteView(name, url) {
  const found = typeof url === 'string' && url !== '' ? url : null
  return { name, exists: found !== null, url: found }
}

/**
 * The recorded outcome, `null` when nothing was pushed yet, or whether a Retry
 * makes sense (the last push failed).
 * @param {{ originPush?: { outcome: string } | null }|null|undefined} record
 */
export function pushOutcomeOf(record) {
  const push = record?.originPush
  if (push === undefined || push === null) return null
  const outcome = push.outcome === 'failed' ? 'failed' : 'pushed'
  return {
    outcome,
    reason: typeof push.reason === 'string' && push.reason !== '' ? push.reason : null,
    at: push.at,
    commit: push.commit ?? null,
    branch: push.branch,
    remote: push.remote,
  }
}

/** Retry is offered only after a push that did not reach the remote. @param {{ originPush?: { outcome: string } | null }|null|undefined} record */
export function isRetryable(record) {
  return record?.originPush?.outcome === 'failed'
}
