/** Task lifecycle for opening, merging and retrying code-host PR/MRs. */
import * as gitModule from '../../core/git.mjs'
import { deleteBranchAt, fastForwardBase, fetchBase } from '../../core/git-forge.mjs'
import { fail as coreFail } from '../../core/errors.mjs'
import { syncModeOf } from '../../core/sync-settings.mjs'
import { fail } from './errors.mjs'
import { applyAction, changeRequestText, emptyRow, mergeMethodOf, publicRow, validBranch } from './model.mjs'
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

/** Never remove a worktree whose branch or tip changed since the host merge. */
async function cleanup(ctx, mergedTip) {
  const { git, root, worktree, commonDir, branch, options } = ctx
  const notes = []
  try {
    if (worktree) {
      const tree = await git.integrationWorktree(root, worktree, commonDir, branch, options)
      if (tree === false) notes.push(`Kept worktree ${worktree}: not the registered checkout of ${branch}.`)
      if (tree) {
        const problem = checkoutProblem(await git.worktreeStatus(tree, options), branch)
        if (problem) notes.push(`Kept worktree ${tree}: ${problem}.`)
        else if (!await git.checkoutMatches(tree, commonDir, branch, mergedTip, options)) {
          notes.push(`Kept worktree ${tree}: its checkout no longer matches the merged head.`)
        } else {
          const removed = await git.removeWorktree(root, tree, options)
          notes.push(removed.ok ? `Removed worktree ${tree}.` : `Kept worktree ${tree}: ${removed.message}`)
        }
      }
    }
  } catch (error) {
    notes.push(`Kept worktree ${worktree}: ${messageOf(error)}`)
  }
  try {
    const tip = await git.branchHead(root, branch, options)
    if (tip !== null) {
      if (tip !== mergedTip) notes.push(`Kept branch ${branch}: its tip no longer matches the merged head.`)
      else {
        const deleted = await deleteBranchAt(root, branch, tip, options)
        notes.push(deleted.ok ? deleted.message : `Kept branch ${branch}: ${deleted.message}`)
      }
    }
  } catch (error) {
    notes.push(`Kept branch ${branch}: ${messageOf(error)}`)
  }
  return notes
}

/** Complete a host merge, requiring a fresh snapshot and its exact head. */
async function mergeOnHost(ctx, { ref, snapshot }, localTip, save) {
  if (!snapshot.ref) return { reason: snapshot.message, signIn: snapshot.code === 'unauthenticated' }
  if (snapshot.state === 'closed') return { reason: `The PR/MR is closed on ${ctx.repo.host}.` }
  if (!FULL_SHA.test(snapshot.headSha) || snapshot.headSha !== localTip) {
    return { reason: 'The host PR/MR head does not match the pushed branch; review its changes and retry.' }
  }
  if (snapshot.state === 'merged') return null
  // Preserve the ref before the irreversible host action, even when Merge
  // just created it. A crash can then recover with a read, never a blind push.
  await save({ outcome: 'failed', step: 'status', reason: 'Checking whether the host merged the PR/MR.' })
  const failure = await ctx.forge.merge(ref, { method: mergeMethodOf(snapshot), headSha: snapshot.headSha }, AbortSignal.timeout(60_000))
  if (failure) return { reason: failure.message, signIn: failure.code === 'unauthenticated' }
  const after = await readSnapshot(ctx, ref)
  if (!after.ref) updateSnapshot(ctx, after)
  else if (after.state === 'merged' && after.headSha === snapshot.headSha) updateSnapshot(ctx, after)
  else ctx.row = { ...ctx.row, stateError: 'The follow-up status did not match the merge the host accepted.' }
  ctx.row = { ...ctx.row, state: 'merged', mergeReady: false }
  return null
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

  async function perform(input, kind) {
    const { projectId, subject, subjectId, confirmation } = input
    const service = ports.facade
    if (subject !== 'task') throw fail('forge-target-missing', 'No supported change request target was found.')

    // Reserve using the project write slot so a settings update or a competing
    // integration cannot slip between the fresh consent check and progress state.
    const { record, task, row, availability, repo, forge } = await kernel.serialize(projectId, async () => {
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
      const { task } = kernel.findTask(await service.readView(projectId), subjectId)
      const branch = task.target?.branch
      const { baseBranch } = record
      const previous = await service.forgeRowOf(projectId, subject, subjectId)
      const sessionId = task.claim?.sessionId ?? null
      const row = previous?.branch === branch && previous.baseBranch === baseBranch && sameRepo(previous, repo)
        ? { ...previous, sessionId }
        : { ...emptyRow({ projectId, subject, subjectId, label: subjectId, branch, baseBranch, sessionId, now: kernel.now() }), ...repo }
      const finalizing = kind === 'merge' && row.state === 'merged' && row.lastAction?.kind === 'merge' && row.lastAction.outcome === 'failed'
      if ((task.status !== 'review' && !(task.status === 'done' && finalizing))
        || !validBranch(branch) || !validBranch(baseBranch) || branch === baseBranch) {
        throw fail('forge-target-missing', `Task ${subjectId} must be in review and have a branch of its own.`)
      }
      // An already-approved retry does not authorize any host mutation.
      if (kind === 'merge' && task.status !== 'done' && (typeof confirmation !== 'string' || confirmation !== task.integrationToken)) {
        throw coreFail('integration-confirmation-required', 'The confirmation is missing or outdated. Reopen the confirmation and review it again.')
      }
      if (kind === 'merge') service.setIntegrating(projectId, { taskId: subjectId, step: 'push' })
      return { record, task, row, availability, repo, forge }
    })

    const { commonDir, baseBranch } = record
    const { branch, worktree } = task.target
    const ctx = {
      kind, row, forge, repo, ports, git, root: null, commonDir, baseBranch, branch, worktree,
      options, text: changeRequestText({ ...task, subject, label: subjectId }), now: kernel.now, logger: kernel.logger,
    }
    const remoteName = availability.remote.name
    let step = 'readiness'
    const progress = value => {
      step = value
      if (kind === 'merge') service.setIntegrating(projectId, { taskId: subjectId, step })
    }
    async function save(action) {
      const row = applyAction(ctx.row, { kind, ...action }, kernel.now())
      return kernel.serialize(projectId, () => service.forgeSaveRow(row))
    }
    // Convert explicit refusals and thrown process/provider faults into the same
    // durable failed action. Guards above do not change an existing action.
    const refuse = (reason, signIn = false) => Object.assign(new Error(reason), { signIn })

    let saved
    try {
      ctx.root = git.mainWorktreeRoot(commonDir)
      if (!(kind === 'merge' && row.state === 'merged')) {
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
        const merged = kind === 'merge' && known?.snapshot.state === 'merged' ? known : null
        progress('push')
        const localTip = await git.branchHead(commonDir, branch, options)
        if (!merged) {
          if (localTip === null) throw refuse(`Branch ${branch} has no local commit to push.`)
          const pushed = await remote.pushBranch(commonDir, remoteName, branch, networkOptions)
          if (!pushed.ok) throw refuse(pushed.reason ?? 'git push failed')
        }

        step = 'create'
        const opened = await openRequest(ctx, merged)
        if (kind === 'merge') {
          progress('merge')
          const failure = await mergeOnHost(ctx, opened, merged?.snapshot.headSha ?? localTip, save)
          if (failure) throw refuse(failure.reason, failure.signIn)
          step = 'finalize'
          await save({ outcome: 'failed', step, reason: 'Host merged; finalizing locally.' })
        }
      }
      if (kind === 'merge') {
        progress('fetch')
        const fetched = await fetchBase(commonDir, remoteName, baseBranch, networkOptions)
        if (!fetched.ok || !fetched.commit) throw refuse(fetched.reason ?? 'git fetch failed')
        const target = fetched.commit

        progress('fast-forward')
        if (!ctx.root) throw refuse('The repository has no main worktree to fast-forward.')
        const problem = checkoutProblem(await git.worktreeStatus(ctx.root, options), baseBranch)
        if (problem) throw refuse(`Cannot fast-forward the main worktree: ${problem}.`)
        const updated = await fastForwardBase(ctx.root, baseBranch, target, options)
        if (!updated.ok || !updated.commit) throw refuse(updated.reason ?? `Could not read the local ${baseBranch} head.`)
        if (updated.commit !== target || !(await git.commitInBranch(ctx.root, target, baseBranch, options))
          || await git.branchHead(ctx.root, baseBranch, options) !== target) {
          throw refuse(`The local ${baseBranch} does not match the fetched host head; local cleanup was skipped.`)
        }

        progress('cleanup')
        const notes = await cleanup(ctx, ctx.row.headSha)
        step = 'finalize'
        if (task.status !== 'done') {
          await save({ outcome: 'failed', step, reason: 'Host merged; finalizing locally.' })
          if (task.integration?.outcome !== 'merged' || task.integration.commit !== target) {
            await service.recordIntegration({
              projectId, taskId: subjectId, outcome: 'merged', commit: target, detail: notes.join('\n'),
              text: `Merged ${ctx.row.url} on ${repo.host}; fast-forwarded ${baseBranch} to ${target.slice(0, 7)}.`,
            })
          }
          await service.approve({ projectId, taskId: subjectId, merged: { base: baseBranch, commit: target, notes } })
        }
      }
      saved = await save({ outcome: 'ok' })
    } catch (error) {
      const reason = messageOf(error)
      // A storage outage while recording the failure must not replace the host
      // reason with a generic 500: answer with what happened; the next Retry
      // reads the stored row and the host status again.
      let failed = null
      try {
        failed = await save({ outcome: 'failed', reason, step })
      } catch (saveError) {
        kernel.logger?.warn?.(`roadmap-board: could not record the failed PR/MR action for ${subjectId}: ${messageOf(saveError)}`)
      }
      throw fail(error?.signIn ? 'forge-sign-in-required' : 'forge-action-failed', failed ? failed.lastAction.reason : reason,
        failed ? { changeRequest: publicRow(failed) } : undefined)
    } finally {
      if (kind === 'merge') service.setIntegrating(projectId, null)
    }

    if (kind === 'merge') {
      try {
        await ports.onMerged?.(projectId, `${subjectId} ${task.title}`)
      } catch (error) {
        kernel.logger?.warn?.(`roadmap-board: post-merge sync failed for ${subjectId}: ${messageOf(error)}`)
      }
    }
    return { changeRequest: publicRow(saved), view: await service.refresh(projectId, { force: true }) }
  }

  return {
    forgeOpen: input => locked(input.projectId, () => perform(input, 'open')),
    forgeMerge: input => locked(input.projectId, () => perform(input, 'merge')),
    forgeRetry: input => locked(input.projectId, async () => {
      if (ports.facade.forgeSyncModeOf(input.projectId) !== 'origin') {
        throw fail('forge-mode-required', 'Switch this project to origin mode to use PR/MRs.')
      }
      const row = await ports.facade.forgeRowOf(input.projectId, input.subject, input.subjectId)
      if (row?.lastAction?.outcome !== 'failed') throw fail('forge-target-missing', 'There is no failed PR/MR action to retry.')
      return perform(input, row.lastAction.kind)
    }),
    close: () => Promise.allSettled(running.values()),
  }
}
