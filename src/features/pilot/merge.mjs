import { fail as coreFail } from '../../core/errors.mjs'
import { runMergePipeline } from '../../core/integrate.mjs'
import * as gitModule from '../../core/git.mjs'
import { expectPhase, pilotConfirmationToken } from './model.mjs'

export function createPilotMerger({ service, config, git = gitModule, check, logger } = {}) {
  const running = new Map()
  const checks = new Set()
  let stopped = false
  const warn = text => logger?.warn?.(`roadmap-board: ${text}`)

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
    const setStep = step => service.setIntegrating(projectId, { taskId: pilot.milestoneId, step })
    setStep('preflight')
    const pending = service.pilotDecide({ pilotId, gate: 'review', decision: 'approve', confirmation })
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
    async function recordVerified({ commit, summary, notes }) {
      let detail = notes.join('\n')
      try {
        // The lock is keyed to the milestone, not any individual task in the batch.
        await service.completeTasks({ projectId, taskIds: pilot.taskIds, sessionId: pilot.sessionId, branch, worktree, summary,
          merged: { base: project.baseBranch, commit, summary, detail } })
      } catch (error) {
        const text = `Could not complete milestone tasks: ${String(error?.message ?? error)}`
        warn(text)
        detail = [detail, text].filter(Boolean).join('\n')
      }
      await service.pilotRecordMergeOutcome({ pilotId, outcome: 'merged', text: summary, commit, detail })
      return true
    }
    // Validate the exact reviewed tip when the shared pipeline first reads it,
    // before it may legitimately change that tip by rebasing.
    let readPilotTip = false
    const guardedGit = { ...git, async branchHead(root, name, options) {
      const head = await git.branchHead(root, name, options)
      if (name === branch && !readPilotTip) {
        readPilotTip = true
        if (reviewed && head !== reviewed) return null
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
    if (result.outcome !== 'merged' && result.outcome !== 'already-merged') {
      const failure = result.outcome === 'halted' ? { outcome: 'blocked', text: 'Pilot merge stopped because the board is shutting down.' } : result
      await service.pilotRecordMergeOutcome({ pilotId, ...failure })
    }
  }

  return {
    begin,
    stop() { stopped = true; for (const controller of checks) controller.abort() },
    settledAll: () => Promise.allSettled([...running.values()]),
  }
}
