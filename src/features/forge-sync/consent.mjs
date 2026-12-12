/**
 * Binding a merge to what the human confirmed (M17.2; docs/features/forge-sync.md).
 * A token proves consent for one state; these facts carry that consent to the
 * later attempts of the same merge, which the human did not confirm again.
 */
import { createHash } from 'node:crypto'
import { fail as coreFail } from '../../core/errors.mjs'
import { remoteNameOf, syncModeOf } from '../../core/sync-settings.mjs'
import { sameRepo } from './open.mjs'

/**
 * What a merge was confirmed for, beyond the token: the sync settings and the
 * code-host repository. A pilot in `merging` has no token any more (its consent
 * was the final-review approval), so this is what binds its later attempts.
 */
export function mergeTargetOf(record, repo) {
  const facts = [syncModeOf(record), remoteNameOf(record), record.baseBranch, record.verifyCommand ?? '',
    repo.forge, repo.host, String(repo.owner).toLowerCase(), String(repo.name).toLowerCase()]
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex')
}

/**
 * A merge that continues an earlier one (a Retry, any merge of a pilot already
 * in `merging`, or the bookkeeping of a task or pilot already done) carries no
 * confirmation the human saw for the state it runs on, so it is bound to the
 * merge that started it: the same branch, base and repository, the same sync
 * settings (`mergeTarget`), and — when that merge needed consent — exactly the
 * confirmation it was given. Any change makes the human confirm again through
 * Merge (`integration-confirmation-required`). A fresh merge records both.
 */
export function bindMergeConsent({ subject, retry, confirmation, previous, resolved, record, repo }) {
  const needsConsent = subject === 'task' ? resolved.status !== 'done' : resolved.status === 'awaiting_review'
  const continuing = retry || (subject === 'pilot' && ['merging', 'done'].includes(resolved.status))
    || (subject === 'task' && resolved.status === 'done')
  const target = mergeTargetOf(record, repo)
  if (!continuing) {
    resolved.row = { ...resolved.row, mergeTarget: target, ...(needsConsent ? { mergeConsent: confirmation } : {}) }
    return
  }
  // A row journaled before `mergeTarget` existed (development builds) is bound by
  // its branch, base, repository and consent only, so it can still be finished.
  const sameTarget = previous != null && previous.branch === resolved.row.branch
    && previous.baseBranch === resolved.row.baseBranch && sameRepo(previous, resolved.row)
    && (previous.mergeTarget === undefined || previous.mergeTarget === target)
  if (!sameTarget) {
    throw coreFail('integration-confirmation-required', 'The project settings, remote or PR/MR target changed since the merge started. Open the merge confirmation again.')
  }
  if (needsConsent && (typeof confirmation !== 'string' || confirmation !== previous.mergeConsent)) {
    throw coreFail('integration-confirmation-required', 'The project or the review changed since the failed merge. Open the merge confirmation again.')
  }
}
