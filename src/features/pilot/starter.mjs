import { RoadmapError } from '../../core/errors.mjs'
import { fail } from './errors.mjs'
import { checkMilestoneStartable, HUMAN_WAIT_PHASES, isPilotActive, pilotBranchName } from './model.mjs'
import { pilotGoalObjective, pilotKickoffMessage } from './prompts.mjs'

const messageOf = error => String(error?.message ?? error)

export function createPilotStarter({ service, git, sessions, goals, gitOptions = {}, rosterText = null, installProjectSkills = null }) {
  /**
   * The kickoff must reach the pilot session: everything before it is durable
   * (worktree, branch, row, goal), so a failure is a typed error and the
   * caller is told what was kept (spec §4). Delivery is never silently dropped.
   */
  async function deliver(sessionId, payload) {
    let result
    try {
      const agentsText = await rosterText?.(payload.pilot.projectId) ?? null
      result = await sessions.deliver(sessionId, pilotKickoffMessage({ ...payload, agentsText }))
    } catch (error) {
      throw fail('pilot-start-failed', `The kickoff message could not be delivered (${messageOf(error)}).`)
    }
    if (result?.ok !== true) throw fail('pilot-start-failed', `The kickoff message could not be delivered (${String(result?.code ?? 'unknown')}).`)
  }

  async function start({ projectId, milestoneId }) {
    if (sessions?.available?.() !== true || goals?.available?.() !== true) {
      throw fail('pilot-goal-unavailable', 'Starting a pilot needs the DSH session controller and the goal service.')
    }
    const view = await service.readView(projectId)
    const listed = await service.pilotList?.({ projectId, includeGoal: false })
    const { milestone, openTasks } = checkMilestoneStartable(view, milestoneId, listed?.active ?? listed ?? [])
    const { commonDir, repoName, baseBranch, pilotConfig = {} } = service.pilotProject(projectId)
    const target = git.worktreeTarget({ commonDir, repoName, taskId: milestoneId, title: milestone.title })
    const branch = pilotBranchName(milestoneId, milestone.title)
    const superpowers = pilotConfig.superpowers === true
    let created, sessionId
    try {
      created = await git.addWorktree({ root: target.root, branch, path: target.path, baseBranch }, gitOptions)
      // A queued project-level setup is committed onto the pilot branch itself,
      // never the main checkout; a failure keeps the worktree and names it.
      if (typeof installProjectSkills === 'function' && pilotConfig.superpowersInstall === 'project') {
        await installProjectSkills({ projectId, worktree: created.path })
      }
      sessionId = await sessions.create(target.root)
      await sessions.setCwd(sessionId, created.path)
      const row = await service.pilotCreateRow({
        projectId, milestoneId, milestoneTitle: milestone.title, taskIds: openTasks.map(task => task.id),
        sessionId, branch: created.branch, worktree: created.path, superpowers,
      })
      const goal = await goals.create(sessionId, { objective: pilotGoalObjective(milestone), maxGoalRounds: pilotConfig.maxGoalRounds ?? 200 })
      const pilot = await service.pilotAttachGoal(row.id, goal.id)
      await deliver(sessionId, { pilot, milestone, openTasks, superpowers })
      return { pilotId: pilot.id, sessionId, worktree: created.path, branch: created.branch }
    } catch (error) {
      const kept = created ? `worktree kept at ${created.path}` : `worktree target ${target.path}; nothing was cleaned up`
      const message = `${messageOf(error)} (${kept}${sessionId ? `; session ${sessionId} kept` : ''})`
      if (error instanceof RoadmapError) throw new RoadmapError(error.code, message, error.status)
      throw fail('pilot-start-failed', message)
    }
  }

  /** Whether an origin-mode pilot's PR/MR merge left a retryable journal (forge-sync row). */
  async function forgeMergeJournaled(row) {
    if (service.forgeSyncModeOf?.(row.projectId) !== 'origin') return false
    const request = await service.forgeRowOf?.(row.projectId, 'pilot', row.id)
    return request?.lastAction?.kind === 'merge' && (request.lastAction.outcome === 'failed' || Boolean(request.mergeReceipt))
  }

  async function reconcile() {
    let rows
    try {
      rows = await service.pilotHydrate()
    } catch (error) {
      return [{ pilotId: null, action: 'error', error: messageOf(error) }]
    }
    const results = []
    for (const row of rows.filter(isPilotActive)) {
      const pilotId = row.id
      let action = 'unchanged'
      try {
        // A crash between the pilot moving to `merging` and its outcome being
        // recorded would otherwise leave the pilot stuck forever: put it back
        // into implementation so a fresh review and consent are required.
        // In origin mode a journaled PR/MR merge (a host refusal or a run that
        // stopped after the host accepted) stays in `merging`: its Retry and Send
        // back resume it on the code host, and its worktree may already be gone.
        if (row.phase === 'merging' && await forgeMergeJournaled(row)) {
          results.push({ pilotId, action: 'kept-forge-merge' })
          continue
        }
        if (row.phase === 'merging') {
          await service.pilotRecordMergeOutcome({
            pilotId,
            outcome: 'blocked',
            text: 'The board restarted during the merge. The branch and worktree were kept; review it again and the merge can be retried.',
            // After a restart the goal is disarmed. Recovering the row must not
            // resume it: the human re-arms it explicitly, as for any other gate.
            resume: false,
          })
          results.push({ pilotId, action: 'recovered-merge' })
          continue
        }
        const goal = await goals.get(row.sessionId)
        if (!goal || (row.goalId != null && goal.id !== row.goalId)) action = 'missing'
        else if (HUMAN_WAIT_PHASES.has(row.phase)) {
          if (goal.phase === 'active') {
            await goals.pause(row.sessionId, row.goalId)
            action = 'paused'
          }
        } else if (['paused', 'blocked'].includes(goal.phase) || (goal.phase === 'active' && goal.activation === 'disarmed')) {
          action = 'needs-resume'
        }
        results.push({ pilotId, action })
      } catch (error) {
        results.push({ pilotId, action: 'error', error: messageOf(error) })
      }
    }
    return results
  }

  return { start, reconcile }
}
