import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { fail as coreFail } from '../../core/errors.mjs'
import { runMergePipeline } from '../../core/integrate.mjs'
import * as gitModule from '../../core/git.mjs'
import { expectPhase, pilotConfirmationToken } from './model.mjs'

const execFileAsync = promisify(execFile)

/** Whether `ancestor` is contained in `descendant` (both full shas). */
async function isAncestor(dir, ancestor, descendant) {
  try {
    await execFileAsync('git', ['-C', dir, 'merge-base', '--is-ancestor', ancestor, descendant], { timeout: 5000 })
    return true
  } catch (error) {
    if (error?.code === 1) return false
    throw error
  }
}

export function createPilotMerger({ service, config, git = gitModule, check, logger, onMerged } = {}) {
  const running = new Map()
  const checks = new Set()
  let stopped = false
  const warn = text => logger?.warn?.(`roadmap-board: ${text}`)
  const messageOf = error => String(error?.message ?? error)

  async function begin({ pilotId, confirmation }) {
    const pilot = await service.pilotGetById(pilotId)
    expectPhase(pilot, ['awaiting_review'], 'merging')
    const { projectId } = pilot
    const project = service.pilotProject(projectId)
    if (confirmation !== pilotConfirmationToken(project, pilot)) {
      throw coreFail('integration-confirmation-required', 'The confirmation is missing or outdated. Open the final review again.')
    }
    if (stopped) throw coreFail('integration-unavailable', 'The board is shutting down.')
    if (running.has(projectId) || service.view(projectId).integrating) {
      throw coreFail('integration-running', 'Another merge is running for this project.')
    }
    // The setting is re-checked inside the same write slot as the decision
    // below: a settings write to origin queued before it is seen there, so a
    // local merge never starts in origin mode.
    const originGuard = () => {
      if (service.forgeSyncModeOf?.(projectId) === 'origin') {
        throw coreFail('forge-merge-required', 'This project merges through PR/MRs (origin mode). Use Open PR/MR or Merge.')
      }
    }
    const setStep = step => service.setIntegrating(projectId, { taskId: pilot.milestoneId, step })
    setStep('preflight')
    const pending = service.pilotDecide({ pilotId, gate: 'review', decision: 'approve', confirmation, guard: originGuard })
    const job = pending.then(() => merge(pilot, project, setStep)).catch(async error => {
      warn(`pilot ${pilotId} merge stopped: ${String(error?.message ?? error)}`)
      if ((await service.pilotGetById(pilotId)).phase === 'merging') {
        await service.pilotRecordMergeOutcome({ pilotId, outcome: 'blocked', text: 'Pilot merge stopped unexpectedly.', detail: String(error?.message ?? error) })
      }
    }).catch(error => warn(`pilot ${pilotId} outcome could not be recorded: ${String(error?.message ?? error)}`)).finally(() => {
      try { service.setIntegrating(projectId, null) } finally { running.delete(projectId) }
    })
    running.set(projectId, job)
    await pending
    return { started: true }
  }

  async function merge(pilot, project, onStep) {
    const { id: pilotId, projectId, branch, worktree, milestoneId, milestoneTitle } = pilot
    const verifyCommand = project.verifyCommand ?? ''
    const reviewed = pilot.qaRuns.at(-1)?.commit
    const short = sha => String(sha ?? '').slice(0, 7)
    /** Whether a pilot outcome was already recorded, so it is never recorded twice. */
    let finalized = false
    /** Record one pilot outcome exactly once. */
    const finish = payload => {
      if (finalized) return Promise.resolve(null)
      finalized = true
      return service.pilotRecordMergeOutcome({ pilotId, ...payload })
    }
    /**
     * Mark every milestone task done. The merge itself already happened in Git,
     * so a failure here returns the text to report instead of throwing: the
     * caller then keeps the branch and worktree, which still hold the work.
     */
    async function completeTasks(commit, summary, detail) {
      try {
        await service.completeTasks({ projectId, taskIds: pilot.taskIds, sessionId: pilot.sessionId, branch, worktree, summary,
          merged: { base: project.baseBranch, commit, summary, detail } })
        return null
      } catch (error) {
        const text = `Merged into ${project.baseBranch} as ${short(commit)}, but marking the milestone tasks done failed: ${messageOf(error)}. Branch ${branch} and worktree ${worktree} were kept; retry the final review.`
        warn(text)
        return text
      }
    }
    /**
     * The pipeline calls this once the merge is verified, before any cleanup.
     * Returning false halts it there, so a batch that could not be accounted
     * for never loses its branch.
     */
    async function recordVerified({ commit, summary, notes }) {
      const failure = await completeTasks(commit, summary, notes.join('\n'))
      if (failure !== null) {
        await finish({ outcome: 'blocked', text: failure, commit })
        return false
      }
      await finish({ outcome: 'merged', text: summary, commit, detail: notes.join('\n') })
      return true
    }
    // Validate the exact reviewed tip when the shared pipeline first reads it,
    // before it may legitimately change that tip by rebasing.
    let readPilotTip = false
    const guardedGit = { ...git, async branchHead(root, name, options) {
      const head = await git.branchHead(root, name, options)
      if (name === branch && !readPilotTip) {
        readPilotTip = true
        // Only the exact reviewed tip, or a tip this pilot's own recorded failed
        // merge already integrated. A generic "already in the base" test would
        // accept a branch force-reset to any older base commit, and the merge
        // would then mark every task done for work that was never integrated.
        const recorded = pilot.lastMerge?.outcome === 'blocked' ? pilot.lastMerge.commit : null
        const trusted = head !== null && (head === reviewed || (
          typeof recorded === 'string' &&
          await isAncestor(root, head, recorded) &&
          await git.commitInBranch(root, recorded, project.baseBranch, options)))
        if (reviewed && !trusted) return null
      }
      return head
    } }
    const result = await runMergePipeline({
      project: { ...project, verifyCommand },
      target: { branch, worktree, mergeTitle: `Merge ${milestoneId} ${milestoneTitle}` },
      config, git: guardedGit, check, checks, halted: () => stopped, onStep,
      verificationPending: verifyCommand !== '',
      onVerifiedMerge: recordVerified,
      missingBranchMessage: `Branch ${branch} is missing or no longer points at the reviewed commit. Nothing was merged.`,
      revalidate: async () => {
        const current = await service.pilotGetById(pilotId)
        const latest = service.pilotProject(projectId)
        return current.phase === 'merging' && latest.baseBranch === project.baseBranch && (latest.verifyCommand ?? '') === verifyCommand
      },
    })
    const settle = result => settleOutcome(result, { finalized: () => finalized, finish, completeTasks, project })
    await settle(result)
    // Teardown is reported after the outcome; a failure here never undoes the merge.
    if (result.outcome !== 'merged' && result.outcome !== 'already-merged') return
    let completed = false
    try {
      if ((await service.pilotGetById(pilotId)).phase !== 'done') return
      completed = true
      await service.pilotRecordCleanup({ pilotId, cleanup: result.cleanup })
    } catch (error) {
      warn(`pilot ${pilotId} cleanup could not be recorded: ${messageOf(error)}`)
    }
    if (completed && typeof onMerged === 'function') {
      try {
        await onMerged(projectId, `${milestoneId} ${milestoneTitle}`)
      } catch (error) {
        warn(`pilot ${pilotId} post-merge auto-sync failed: ${messageOf(error)}`)
      }
    }
  }

  /** Record the outcome of one pipeline run exactly once (the verified callback may already have). */
  async function settleOutcome(result, { finalized, finish, completeTasks, project }) {
    if (finalized()) return
    if (result.outcome === 'merged' || result.outcome === 'already-merged') {
      // The missing-branch recovery returns before the verified callback: the
      // work is merged, so account for its tasks here.
      const summary = result.text ?? `Already merged into ${project.baseBranch}.`
      const failure = await completeTasks(result.commit, summary, null)
      if (failure !== null) return finish({ outcome: 'blocked', text: failure, commit: result.commit })
      return finish({ outcome: 'merged', text: summary, commit: result.commit })
    }
    return finish(result.outcome === 'halted'
      ? { outcome: 'blocked', text: 'Pilot merge stopped because the board is shutting down.' }
      : result)
  }

  return {
    begin,
    stop() { stopped = true; for (const controller of checks) controller.abort() },
    settledAll: () => Promise.allSettled([...running.values()]),
  }
}
