/** Task and pilot lifecycle for opening, merging and retrying code-host PR/MRs. */
import * as gitModule from '../../core/git.mjs'
import { deleteBranchAt, fastForwardBase, fetchBase, isAncestor } from '../../core/git-forge.mjs'
import { fail as coreFail } from '../../core/errors.mjs'
import { syncModeOf } from '../../core/sync-settings.mjs'
import { fail } from './errors.mjs'
import { applyAction, applySnapshot, changeRequestText, emptyRow, mergeMethodOf, publicRow, RESUMABLE_STEPS, validBranch } from './model.mjs'
import { openRequest, readKnownRequest, readSnapshot, requireReadiness, sameRepo, updateSnapshot } from './open.mjs'

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const messageOf = error => String(error?.message ?? error)
const busy = () => coreFail('integration-running', 'Another integration is running for this project; wait for it to finish.')

function checkoutProblem(status, branch) {
  if (!status.exists) return 'the worktree is missing'
  if (status.branch !== branch) return `it is on ${status.branch ?? 'a detached HEAD'}, not ${branch}`
  if (status.operation) return `a ${status.operation} is in progress`
  if (status.dirty.length > 0) return 'it has uncommitted changes'
  return null
}

/** The commit the human's QA approved for a milestone pilot (the latest QA run on its row). */
export function reviewedPilotCommit(pilot) {
  const latest = Array.isArray(pilot?.qaRuns) ? pilot.qaRuns.at(-1) : null
  return latest?.verdict === 'approve' && FULL_SHA.test(latest.commit) ? latest.commit : null
}

/** A merge receipt naming a full source commit and the configured base. */
function validReceipt(receipt, baseBranch) {
  return receipt !== null && receipt !== undefined && typeof receipt === 'object'
    && FULL_SHA.test(String(receipt.headSha ?? '')) && receipt.baseBranch === baseBranch
}

/** Status of one task id in a board view, or undefined when it is not there. */
function taskStatusOf(view, taskId) {
  for (const milestone of view.milestones) for (const task of milestone.tasks) if (task.id === taskId) return task.status
  return view.removedTasks?.find(task => task.id === taskId)?.status
}

/**
 * Whether the fetched base commit `head` carries the host's confirmed merge of
 * `receipt.headSha`. Git proves a merge commit and a fast-forward exactly
 * (ancestry). A squash or rebase merge keeps the changes but no ancestry, and
 * the local commit objects cannot prove that a range equals what the host
 * wrote, so it is refused here with the local work kept (the human finishes or
 * retries); the board never deletes work it cannot prove was merged.
 */
async function mergeLanded(dir, receipt, head, options) {
  return isAncestor(dir, receipt.headSha, head, options)
}

/** Never remove a worktree whose branch or tip changed since the host merge. */
async function cleanup(ctx, mergedTip) {
  const { git, root, worktree, commonDir, branch, options } = ctx
  const notes = []
  const cleanup = {
    worktree: { state: 'absent', path: worktree || null },
    branch: { state: 'absent', name: branch },
  }
  try {
    if (worktree) {
      const tree = await git.integrationWorktree(root, worktree, commonDir, branch, options)
      if (tree === false) {
        notes.push(`Kept worktree ${worktree}: not the registered checkout of ${branch}.`)
        cleanup.worktree = { state: 'kept', path: worktree, message: `Not the registered checkout of ${branch}.` }
      } else if (tree) {
        const problem = checkoutProblem(await git.worktreeStatus(tree, options), branch)
        if (problem) {
          notes.push(`Kept worktree ${tree}: ${problem}.`)
          cleanup.worktree = { state: 'kept', path: worktree, message: problem }
        } else if (!await git.checkoutMatches(tree, commonDir, branch, mergedTip, options)) {
          notes.push(`Kept worktree ${tree}: its checkout no longer matches the merged head.`)
          cleanup.worktree = { state: 'kept', path: worktree, message: 'Its checkout no longer matches the merged head.' }
        } else {
          const removed = await git.removeWorktree(root, tree, options)
          notes.push(removed.ok ? `Removed worktree ${tree}.` : `Kept worktree ${tree}: ${removed.message}`)
          cleanup.worktree = removed.ok ? { state: 'removed', path: worktree } : { state: 'kept', path: worktree, message: removed.message }
        }
      }
    }
  } catch (error) {
    notes.push(`Kept worktree ${worktree}: ${messageOf(error)}`)
    cleanup.worktree = { state: 'kept', path: worktree, message: messageOf(error) }
  }
  try {
    const tip = await git.branchHead(root, branch, options)
    if (tip !== null) {
      if (tip !== mergedTip) {
        notes.push(`Kept branch ${branch}: its tip no longer matches the merged head.`)
        cleanup.branch = { state: 'kept', name: branch, message: 'Its tip no longer matches the merged head.' }
      } else {
        const deleted = await deleteBranchAt(root, branch, tip, options)
        notes.push(deleted.ok ? deleted.message : `Kept branch ${branch}: ${deleted.message}`)
        cleanup.branch = deleted.ok ? { state: 'removed', name: branch } : { state: 'kept', name: branch, message: deleted.message }
      }
    }
  } catch (error) {
    notes.push(`Kept branch ${branch}: ${messageOf(error)}`)
    cleanup.branch = { state: 'kept', name: branch, message: messageOf(error) }
  }
  return { notes, cleanup }
}

/** Complete a host merge, requiring a fresh snapshot and its exact head. */
async function mergeOnHost(ctx, { ref, snapshot }, localTip, save) {
  if (!snapshot.ref) return { reason: snapshot.message, signIn: snapshot.code === 'unauthenticated' }
  if (snapshot.state === 'closed') return { reason: `The PR/MR ${snapshot.url ?? ''} is closed on ${ctx.repo.host}; open a new one.` }
  if (!FULL_SHA.test(snapshot.headSha) || snapshot.headSha !== localTip) {
    return { reason: 'The host PR/MR head does not match the pushed branch; review its changes and retry.' }
  }
  if (snapshot.state === 'merged') return { receipt: receiptOf(ctx, snapshot) }
  // Preserve the ref before the irreversible host action, even when Merge
  // just created it. A crash can then recover with a read, never a blind push.
  await save({ outcome: 'failed', step: 'status', reason: 'Checking whether the host merged the PR/MR.' })
  const failure = await ctx.forge.merge(ref, { method: mergeMethodOf(snapshot), headSha: snapshot.headSha }, AbortSignal.timeout(60_000))
  if (failure) return { reason: failure.message, signIn: failure.code === 'unauthenticated' }
  // A host "accepted" is only proof once its own status reports the merge of
  // exactly this head into exactly this base.
  const after = await readSnapshot(ctx, ref)
  if (!after.ref) {
    updateSnapshot(ctx, after)
    return { reason: `The code host did not confirm the merge (${after.message}); nothing was changed locally. Check the PR/MR, then retry.` }
  }
  ctx.row = applySnapshot(ctx.row, after, ctx.now())
  if (after.state !== 'merged' || after.headSha !== snapshot.headSha || after.baseBranch !== ctx.baseBranch) {
    return { reason: `The code host still reports the PR/MR as ${after.state} (head ${String(after.headSha).slice(0, 7)}, base ${after.baseBranch}); nothing was changed locally. Retry when the host reports it merged.` }
  }
  return { receipt: receiptOf(ctx, after) }
}

/** What the host merged, recorded on the row: the proof a later retry finalizes from. */
function receiptOf(ctx, snapshot) {
  return {
    url: snapshot.url ?? ctx.row.url, headSha: snapshot.headSha, baseBranch: snapshot.baseBranch,
    baseSha: typeof snapshot.baseSha === 'string' ? snapshot.baseSha : null, at: ctx.now(),
  }
}

/**
 * The shared remote pipeline for one task or pilot (`target`): readiness, the
 * pre-push status read, push, create, host merge, authoritative fetch,
 * fast-forward and cleanup, then the target's finalize. Persists each step's
 * failure on the row so Retry can resume; throws a marked Error on refusal.
 * @returns {Promise<any>} the saved successful row
 */
export async function runPipeline(ctx, target, { save, progress, logger }) {
  let step = 'readiness'
  const refuse = (reason, signIn = false) => Object.assign(new Error(reason), { signIn })
  const mark = value => {
    step = value
    progress(value)
  }
  const { git, commonDir, baseBranch, branch } = ctx
  const options = ctx.options
  const remoteName = ctx.remoteName
  const networkOptions = ctx.networkOptions
  try {
    ctx.root = git.mainWorktreeRoot(commonDir)
    // Consent covers exactly the reviewed state and is never skipped for a
    // reused row: an awaiting-review pilot must still approve before anything.
    if (target.consent) {
      step = 'consent'
      try {
        await target.consent()
      } catch (error) {
        throw Object.assign(error, { typed: true })
      }
    }
    // Only an explicit Retry resumes a journaled merge run (the row keeps a
    // receipt only for the run that earned it, see `applyAction`). Any other
    // Merge is a new merge: it reads the host again and journals its own.
    const resuming = ctx.retry === true && ctx.row.lastAction?.kind === 'merge'
    const journaled = ctx.kind === 'merge' && resuming && validReceipt(ctx.row.mergeReceipt, baseBranch)
    /** A task already approved by an earlier run: only its bookkeeping is left. */
    const bookkeepingOnly = target.alreadyFinalized === true
    const alreadyMerged = journaled || bookkeepingOnly
    if (alreadyMerged) {
      ctx.receipt = journaled ? ctx.row.mergeReceipt : {
        url: ctx.row.url, headSha: ctx.row.headSha, baseBranch: ctx.row.baseBranch, baseSha: ctx.row.mergeBaseSha ?? null, at: ctx.now(),
      }
      ctx.row = { ...ctx.row, state: 'merged', mergeReady: false }
    }
    if (!(ctx.kind === 'merge' && journaled)) {
      const readiness = await requireReadiness(ctx)
      if (readiness) {
        step = readiness.signIn ? 'sign-in' : 'readiness'
        throw refuse(readiness.reason, readiness.signIn)
      }

      step = 'status'
      const known = await readKnownRequest(ctx)
      if (known && !known.snapshot.ref) {
        updateSnapshot(ctx, known.snapshot)
        throw refuse(known.snapshot.message, known.snapshot.code === 'unauthenticated')
      }
      const merged = ctx.kind === 'merge' && known?.snapshot.state === 'merged' ? known : null
      mark('push')
      const localTip = await git.branchHead(commonDir, branch, options)
      ctx.expected = localTip
      if (ctx.subject === 'pilot') {
        // Consent covers the reviewed commit only: every pilot merge, even a
        // resumed one, must merge exactly the commit QA approved.
        const reviewed = reviewedPilotCommit(await ctx.ports.facade.pilotGetById(ctx.subjectId))
        if (reviewed === null) throw refuse('The pilot has no passing QA commit to merge.')
        ctx.expected = reviewed
        if (localTip !== null && localTip !== reviewed) {
          throw refuse(`Branch ${branch} is not at the QA-approved commit ${reviewed.slice(0, 7)}; re-run review and QA.`)
        }
        if (localTip === null && merged?.snapshot.headSha !== reviewed) {
          throw refuse(`Branch ${branch} is missing and the PR/MR head is not the QA-approved commit ${reviewed.slice(0, 7)}.`)
        }
      }
      if (!merged) {
        if (localTip === null) throw refuse(`Branch ${branch} has no local commit to push.`)
        const pushed = await ctx.remote.pushBranch(commonDir, remoteName, branch, {
          ...networkOptions, ...(ctx.subject === 'pilot' ? { source: ctx.expected } : {}),
        })
        if (!pushed.ok) throw refuse(pushed.reason ?? 'git push failed')
      }

      step = 'create'
      const opened = await openRequest(ctx, merged)
      if (ctx.kind === 'merge') {
        mark('merge')
        const outcome = await mergeOnHost(ctx, opened, ctx.expected, save)
        if (outcome.reason) throw refuse(outcome.reason, outcome.signIn)
        ctx.receipt = outcome.receipt
        step = 'finalize'
        ctx.row = await save({ outcome: 'failed', step, reason: 'Host merged; finalizing locally.', receipt: ctx.receipt })
      }
    } else {
      // Resume from the journaled receipt: the source and base the host merged.
      ctx.receipt = ctx.row.mergeReceipt
    }
    if (ctx.kind === 'merge') {
      if (ctx.subject === 'pilot') {
        const reviewed = reviewedPilotCommit(await ctx.ports.facade.pilotGetById(ctx.subjectId))
        if (reviewed === null || ctx.receipt.headSha !== reviewed) {
          throw refuse(`The merged PR/MR head is not the QA-approved commit ${String(reviewed ?? '').slice(0, 7) || '(none)'}; re-run review and QA.`)
        }
      }
      const receipt = ctx.receipt
      if (!validReceipt(receipt, baseBranch)) {
        throw refuse('There is no verified merge to finalize; open the PR/MR and merge it again.')
      }
      mark('fetch')
      const fetched = await fetchBase(commonDir, remoteName, baseBranch, { ...networkOptions, id: `${ctx.subjectId}-${ctx.now()}`.replace(/[^A-Za-z0-9._-]/g, '_') })
      if (!fetched.ok || !fetched.commit) throw refuse(fetched.reason ?? 'git fetch failed')
      const commit = fetched.commit
      // The fetched base must carry the confirmed source commit by ancestry (a
      // merge commit or a fast-forward). A squash/rebase merge cannot be proven
      // locally, so it is refused with everything kept (docs/features/forge-sync.md).
      if (!(await mergeLanded(commonDir, receipt, commit, options))) {
        throw refuse(`The fetched ${baseBranch} (${commit.slice(0, 7)}) does not contain the merged PR/MR head (${receipt.headSha.slice(0, 7)}) by ancestry — a squash or rebase merge cannot be proven here; the branch, worktree and PR/MR were kept. Finish it locally, or retry once ${baseBranch} carries that commit.`)
      }

      mark('fast-forward')
      if (!ctx.root) throw refuse('The repository has no main worktree to fast-forward.')
      const problem = checkoutProblem(await git.worktreeStatus(ctx.root, options), baseBranch)
      if (problem) throw refuse(`Cannot fast-forward the main worktree: ${problem}.`)
      const updated = await fastForwardBase(ctx.root, baseBranch, commit, options)
      if (!updated.ok || !updated.commit) throw refuse(updated.reason ?? `Could not read the local ${baseBranch} head.`)
      if (updated.commit !== commit || !(await git.commitInBranch(ctx.root, commit, baseBranch, options))
        || await git.branchHead(ctx.root, baseBranch, options) !== commit) {
        throw refuse(`The local ${baseBranch} does not match the fetched host head; local cleanup was skipped.`)
      }

      mark('cleanup')
      const { notes, cleanup: treeCleanup } = await cleanup(ctx, receipt.headSha)
      step = 'finalize'
      if (!target.alreadyFinalized) {
        await save({ outcome: 'failed', step, reason: 'Host merged; finalizing locally.' })
        await target.finalize(ctx, commit, notes, treeCleanup)
      }
    }
    return await save({ outcome: 'ok' })
  } catch (error) {
    if (error?.typed === true) throw error
    const reason = messageOf(error)
    // A storage outage while recording the failure must not replace the host
    // reason with a generic 500: answer with what happened; the next Retry
    // reads the stored row and the host status again.
    let failed = null
    try {
      // After the host accepted, the failure record carries this run's receipt
      // (its own journal write may be the one that failed), so Retry resumes it.
      const resumable = ctx.receipt && RESUMABLE_STEPS.has(step) ? { receipt: ctx.receipt } : {}
      failed = await save({ outcome: 'failed', reason, step, ...resumable })
    } catch (saveError) {
      logger?.warn?.(`roadmap-board: could not record the failed PR/MR action for ${target.subjectId}: ${messageOf(saveError)}`)
    }
    throw Object.assign(new Error(failed ? failed.lastAction.reason : reason), {
      signIn: error?.signIn === true, failedRow: failed,
    })
  }
}

/**
 * A merge Retry carries no confirmation the human saw for the state it retries,
 * so it is bound to the merge that failed: the same branch, base and repository
 * (a remote switched to another repository is a different target), and — when
 * the merge needs consent — exactly the confirmation that merge was given. Any
 * change (settings, remote, review cycle) makes the current confirmation differ,
 * so the human confirms again through Merge. A fresh Merge records its consent.
 */
function bindMergeConsent({ subject, retry, confirmation, previous, resolved }) {
  const needsConsent = subject === 'task' ? resolved.status !== 'done' : resolved.status === 'awaiting_review'
  if (!retry) {
    if (needsConsent) resolved.row = { ...resolved.row, mergeConsent: confirmation }
    return
  }
  const sameTarget = previous != null && previous.branch === resolved.row.branch
    && previous.baseBranch === resolved.row.baseBranch && sameRepo(previous, resolved.row)
  if (!sameTarget) {
    throw coreFail('integration-confirmation-required', 'The remote or PR/MR target changed since the failed merge. Open the merge confirmation again.')
  }
  if (needsConsent && (typeof confirmation !== 'string' || confirmation !== previous.mergeConsent)) {
    throw coreFail('integration-confirmation-required', 'The project or the review changed since the failed merge. Open the merge confirmation again.')
  }
}

/** The stored row for this target, reused only when it still names the same branch and repository. */
function rowFor({ previous, repo, branch, baseBranch, sessionId, now, projectId, subject, subjectId, label }) {
  return previous?.branch === branch && previous.baseBranch === baseBranch && sameRepo(previous, repo)
    ? { ...previous, sessionId }
    : { ...emptyRow({ projectId, subject, subjectId, label, branch, baseBranch, sessionId, now }), ...repo }
}

export function createForgeActions({ kernel, ports, git = gitModule, remote, forgeOf, forgeAvailability }) {
  const running = new Map()
  const options = { timeoutMs: kernel.config.gitTimeoutMs }
  const networkOptions = { timeoutMs: Math.max(options.timeoutMs ?? 0, 120_000) }

  async function locked(projectId, run) {
    if (running.has(projectId)) throw busy()
    const work = Promise.resolve().then(run)
    running.set(projectId, work)
    try {
      return await work
    } finally {
      running.delete(projectId)
    }
  }

  /** Resolve the task target and its guards inside the project write slot. */
  async function resolveTask({ projectId, subjectId, kind, confirmation, record, availability, repo, forge, previous, now }) {
    const service = ports.facade
    const { task } = kernel.findTask(await service.readView(projectId), subjectId)
    const branch = task.target?.branch
    const { baseBranch } = record
    const sessionId = task.claim?.sessionId ?? null
    const row = rowFor({ previous, repo, branch, baseBranch, sessionId, now, projectId, subject: 'task', subjectId, label: subjectId })
    const finalizing = kind === 'merge' && validReceipt(row.mergeReceipt, baseBranch)
    if ((task.status !== 'review' && !(task.status === 'done' && finalizing))
      || !validBranch(branch) || !validBranch(baseBranch) || branch === baseBranch) {
      throw fail('forge-target-missing', `Task ${subjectId} must be in review and have a branch of its own.`)
    }
    // An already-approved retry does not authorize any host mutation.
    if (kind === 'merge' && task.status !== 'done' && (typeof confirmation !== 'string' || confirmation !== task.integrationToken)) {
      throw coreFail('integration-confirmation-required', 'The confirmation is missing or outdated. Open the merge confirmation again.')
    }
    return {
      projectId, subject: 'task', subjectId, record, availability, repo, forge, row,
      branch, worktree: task.target.worktree, sessionId, label: subjectId, title: task.title,
      text: changeRequestText({ ...task, subject: 'task', label: subjectId }),
      status: task.status,
      consent: null,
      alreadyFinalized: task.status === 'done',
      async finalize(ctx, commit, notes) {
        if (task.status === 'done') return
        if (task.integration?.outcome !== 'merged' || task.integration.commit !== commit) {
          await service.recordIntegration({
            projectId, taskId: subjectId, outcome: 'merged', commit, detail: notes.join('\n'),
            text: `Merged ${ctx.row.url} on ${repo.host}; fast-forwarded ${baseBranch} to ${commit.slice(0, 7)}.`,
          })
        }
        await service.approve({ projectId, taskId: subjectId, merged: { base: baseBranch, commit, notes } })
      },
    }
  }

  /** Resolve the milestone-pilot target and its guards. Consent is applied after readiness. */
  async function resolvePilot({ projectId, subjectId, kind, confirmation, record, availability, repo, forge, previous, now }) {
    const service = ports.facade
    const pilot = await service.pilotGetById(subjectId)
    if (pilot.projectId !== projectId) throw fail('forge-target-missing', `Pilot ${subjectId} is not part of this project.`)
    const branch = pilot.branch
    const { baseBranch } = record
    const sessionId = pilot.sessionId ?? null
    const row = rowFor({ previous, repo, branch, baseBranch, sessionId, now, projectId, subject: 'pilot', subjectId, label: pilot.milestoneId })
    const receipt = validReceipt(row.mergeReceipt, baseBranch) && row.lastAction?.step === 'finalize'
    const finalizing = kind === 'merge' && receipt
    // `pilot.step` is the pilot feature's own phase field.
    const step = pilot.phase
    // `merging` is either a refused host merge (no receipt: Retry runs the host
    // again) or an accepted one being finalized (the receipt decides; no display
    // state is consulted).
    const retrying = kind === 'merge' && step === 'merging'
    const allowed = kind === 'open'
      ? step === 'awaiting_review'
      : step === 'awaiting_review' || retrying || (step === 'done' && finalizing)
    if (!allowed || !validBranch(branch) || !validBranch(baseBranch) || branch === baseBranch) {
      throw fail('forge-target-missing', `Pilot ${subjectId} is ${step}; it has no PR/MR to open or merge now.`)
    }
    return {
      projectId, subject: 'pilot', subjectId, record, availability, repo, forge, row,
      branch, worktree: pilot.worktree, sessionId, label: pilot.milestoneId, title: pilot.milestoneTitle,
      text: changeRequestText({ subject: 'pilot', label: pilot.milestoneId, title: pilot.milestoneTitle, taskIds: pilot.taskIds }),
      status: step,
      consent: kind === 'merge' && step === 'awaiting_review'
        ? () => service.pilotDecide({ pilotId: subjectId, gate: 'review', decision: 'approve', confirmation })
        : null,
      alreadyFinalized: step === 'done' && pilot.cleanup != null,
      async finalize(ctx, commit, notes, cleanup) {
        const summary = `Merged ${ctx.row.url} on ${repo.host}; fast-forwarded ${baseBranch} to ${commit.slice(0, 7)}.`
        const pilotTasks = await service.pilotGetById(subjectId)
        if (pilotTasks.phase !== 'done') {
          const view = await service.readView(projectId)
          const pending = pilotTasks.taskIds.filter(id => taskStatusOf(view, id) !== 'done')
          if (pending.length) {
            await service.completeTasks({
              projectId, taskIds: pending, sessionId: pilotTasks.sessionId, branch, worktree: pilotTasks.worktree,
              summary, merged: { base: baseBranch, commit, summary, detail: notes.join('\n') },
            })
          }
          await service.pilotRecordMergeOutcome({ pilotId: subjectId, outcome: 'merged', text: summary, commit, detail: notes.join('\n') })
        }
        const after = await service.pilotGetById(subjectId)
        if (after.phase === 'done' && after.cleanup == null) await service.pilotRecordCleanup({ pilotId: subjectId, cleanup })
      },
    }
  }

  async function perform(input, kind) {
    const { projectId, subject, subjectId, confirmation, retry = false } = input
    const service = ports.facade
    if (subject !== 'task' && subject !== 'pilot') throw fail('forge-target-missing', 'No supported change request target was found.')

    // Reserve using the project write slot so a settings update or a competing
    // integration cannot slip between the fresh consent check and progress state.
    const target = await kernel.serialize(projectId, async () => {
      const record = kernel.requireRecord(projectId)
      if (syncModeOf(record) !== 'origin') throw fail('forge-mode-required', 'Switch this project to origin mode to use PR/MRs.')
      const forge = forgeOf()
      if (!forge) throw fail('forge-unavailable', 'The DSH Change requests & worktrees bundle is not loaded.')
      const availability = await forgeAvailability(record, forge)
      const repo = availability.available && forge.repositoryFromRemote(availability.remote.url)
      if (!repo || !['github', 'gitlab'].includes(repo.forge)) {
        throw fail('forge-host-unsupported', `Remote "${availability.remote.name}" is missing or not served by a supported forge.`)
      }
      if (service.view(projectId).integrating) throw busy()
      const previous = await service.forgeRowOf(projectId, subject, subjectId)
      const shared = { projectId, subjectId, kind, confirmation, record, availability, repo, forge, previous, now: kernel.now }
      const resolved = subject === 'task' ? await resolveTask(shared) : await resolvePilot(shared)
      if (kind === 'merge') bindMergeConsent({ subject, retry, confirmation, previous, resolved })
      if (kind === 'merge') service.setIntegrating(projectId, { taskId: resolved.label, step: 'push' })
      return resolved
    })

    const { record, availability, repo, row, branch, worktree, text } = target
    const { commonDir, baseBranch } = record
    const ctx = {
      kind, retry, subject: target.subject, subjectId, row, forge: target.forge, repo, ports, git, remote, root: null, commonDir, baseBranch, branch, worktree,
      options, remoteName: availability.remote.name, networkOptions,
      text, now: kernel.now, logger: kernel.logger,
    }
    const progress = step => {
      if (kind === 'merge') service.setIntegrating(projectId, { taskId: target.label, step })
    }
    // The in-memory row follows every journal write at once, even if storage then
    // fails: a later write in this run starts from what this run meant (an older
    // receipt dropped by the pre-merge write never comes back from memory).
    const save = action => {
      const next = applyAction(ctx.row, { kind, ...action }, kernel.now())
      ctx.row = next
      return kernel.serialize(projectId, () => service.forgeSaveRow(next))
    }

    let saved
    try {
      saved = await runPipeline(ctx, target, { save, progress, logger: kernel.logger })
    } catch (error) {
      // Consent and staleness keep their own codes: they are not host failures.
      if (error?.typed === true) throw error
      throw fail(error?.signIn ? 'forge-sign-in-required' : 'forge-action-failed', messageOf(error),
        error?.failedRow ? { changeRequest: publicRow(error.failedRow) } : undefined)
    } finally {
      if (kind === 'merge') service.setIntegrating(projectId, null)
    }

    if (kind === 'merge') {
      try {
        await ports.onMerged?.(projectId, `${target.label} ${target.title}`)
      } catch (error) {
        kernel.logger?.warn?.(`roadmap-board: post-merge sync failed for ${target.subjectId}: ${messageOf(error)}`)
      }
    }
    const answer = { changeRequest: publicRow(saved), view: await service.refresh(projectId, { force: true }) }
    if (target.subject === 'pilot') answer.pilot = await service.pilotGetById(subjectId)
    return answer
  }

  /** The kind of the failed action Retry re-runs; read inside the project lock. */
  async function failedKindOf(projectId, subject, subjectId) {
    const row = await ports.facade.forgeRowOf(projectId, subject, subjectId)
    // Retry re-runs whatever failed, for tasks and pilots alike: an Open, a merge
    // the host refused, or a merge run that stopped after the host accepted.
    if (row?.lastAction?.kind === 'merge' && (row.lastAction.outcome === 'failed' || row.mergeReceipt)) return 'merge'
    if (row?.lastAction?.kind === 'open' && row.lastAction.outcome === 'failed') return 'open'
    throw fail('forge-target-missing', 'There is no failed PR/MR action to retry.')
  }

  /** Read a pilot to find its project before taking that project's lock. */
  async function pilotProjectOf(pilotId) {
    return ports.facade.pilotGetById(pilotId)
  }

  return {
    forgeOpen: input => locked(input.projectId, () => perform(input, 'open')),
    forgeMerge: input => locked(input.projectId, () => perform(input, 'merge')),
    forgeRetry: input => locked(input.projectId, async () => {
      if (ports.facade.forgeSyncModeOf(input.projectId) !== 'origin') {
        throw fail('forge-mode-required', 'Switch this project to origin mode to use PR/MRs.')
      }
      return perform({ ...input, retry: true }, await failedKindOf(input.projectId, input.subject, input.subjectId))
    }),
    forgeOpenPilot: async ({ pilotId }) => {
      const pilot = await pilotProjectOf(pilotId)
      return locked(pilot.projectId, () => perform({ projectId: pilot.projectId, subject: 'pilot', subjectId: pilotId }, 'open'))
    },
    forgeMergePilot: async ({ pilotId, confirmation }) => {
      const pilot = await pilotProjectOf(pilotId)
      return locked(pilot.projectId, () => perform({ projectId: pilot.projectId, subject: 'pilot', subjectId: pilotId, confirmation }, 'merge'))
    },
    forgeRetryPilot: async ({ pilotId, confirmation }) => {
      const pilot = await pilotProjectOf(pilotId)
      if (ports.facade.forgeSyncModeOf(pilot.projectId) !== 'origin') {
        throw fail('forge-mode-required', 'Switch this project to origin mode to use PR/MRs.')
      }
      return locked(pilot.projectId, async () =>
        perform({ projectId: pilot.projectId, subject: 'pilot', subjectId: pilotId, confirmation, retry: true },
          await failedKindOf(pilot.projectId, 'pilot', pilotId)))
    },
    /** Send a failed host merge back to the pilot agent, keeping the PR/MR link for a later retry. */
    async forgeReturnPilot({ pilotId, text = null }) {
      const pilot = await pilotProjectOf(pilotId)
      // The forge lock keeps Retry from being interrupted mid-finalize; the
      // pilot service takes the project's write slot itself.
      return locked(pilot.projectId, async () => {
        const current = await ports.facade.pilotGetById(pilotId)
        if (current.phase !== 'merging') throw fail('forge-target-missing', 'This pilot is not merging a PR/MR.')
        const row = await ports.facade.forgeRowOf(pilot.projectId, 'pilot', pilotId)
        if (row?.lastAction?.kind !== 'merge' || row.lastAction.outcome !== 'failed') {
          throw fail('forge-target-missing', 'There is no failed PR/MR merge to send back.')
        }
        const extra = typeof text === 'string' && text.trim() !== '' ? `\n\n${text.trim().slice(0, 2000)}` : ''
        const saved = await ports.facade.pilotRecordMergeOutcome({
          pilotId, outcome: 'blocked',
          text: `The PR/MR could not be merged on ${row.host}: ${row.lastAction.reason ?? 'the host refused it.'}${extra}`,
        })
        // Sent back, the failed merge is over: its journal (receipt, consent, failed
        // action) is retired, so neither a Retry nor a restart can resume it after a
        // new review. The PR/MR link stays for the next Merge.
        const { mergeReceipt: _receipt, mergeBaseSha: _base, mergeConsent: _consent, ...kept } = row
        const retired = { ...kept, lastAction: null, updatedAt: kernel.now() }
        await kernel.serialize(pilot.projectId, () => ports.facade.forgeSaveRow(retired))
        return { changeRequest: publicRow(retired), pilot: saved }
      })
    },
    close: () => Promise.allSettled(running.values()),
  }
}
