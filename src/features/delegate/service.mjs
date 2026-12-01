/**
 * `roadmap_delegate`: start a project agent as a subagent of the task's main
 * agent (docs/features/delegate.md; spec 2026-11-28-agent-directory §5).
 *
 * The Host resolves the task, worktree and model, so the caller passes only the
 * agent name and the assignment. The claim is checked again right before
 * activation; the main agent keeps it.
 */
import { RoadmapError } from '../../core/errors.mjs'
import { ASSIGNMENT_MAX_BYTES, delegationPrompt, renderRoster, routeText } from './model.mjs'
import { fail } from './errors.mjs'

/** Codes whose refusal lists the ready agents, so the model can pick another. */
const ROSTER_CODES = new Set(['agent-not-found', 'agent-invalid', 'model-not-assigned', 'model-unavailable'])

/**
 * @param {import('../../core/service.mjs').Kernel} kernel
 * @param {Record<string, any>} deps the host options; `deps.delegate` holds the
 *   agents service, the spawner and the delegation registry when available
 */
export function extendService(kernel, deps = {}) {
  /** @type {{ agents?: any, spawner?: any, registry?: any }} */
  const ports = deps.delegate ?? {}

  const agents = () => {
    if (ports.agents === undefined || ports.agents === null) {
      throw fail('delegate-unavailable', 'Project agents are not available on this Host.')
    }
    return ports.agents
  }

  /** @param {unknown} error */
  const reason = error => String(error?.code ?? error?.message ?? error)

  /** The roster as text; never throws. @param {string} projectId */
  async function rosterText(projectId) {
    try {
      return renderRoster(await agents().roster(projectId))
    } catch (error) {
      return `Project agents could not be read (${reason(error)}); do the work yourself or ask the human.`
    }
  }

  /** The project of a working directory, or null when it cannot be resolved. @param {string} cwd */
  const projectOrNull = async (cwd) => {
    try {
      return await kernel.projectForCwd(cwd)
    } catch {
      return null
    }
  }

  /**
   * Append the ready agents to a refusal when the project is known (spec §5).
   * @param {unknown} error @param {string|null} projectId
   */
  const refusal = async (error, projectId) => {
    if (!(error instanceof RoadmapError) || projectId === null) return error
    return new RoadmapError(error.code, `${error.message}\n\n${await rosterText(projectId)}`, error.status)
  }

  return {
    /** The roster as text for the tools and the kickoff. @param {string} projectId */
    rosterText,

    /**
     * @param {{ sessionId: string, cwd: string, parent: any, name: unknown, assignment: unknown, signal?: AbortSignal }} input
     * @returns {Promise<{ text: string, taskId: string, note: string, warning: string|null }>} what the main agent reads
     */
    async delegate({ sessionId, cwd, parent, name: rawName, assignment: rawAssignment, signal }) {
      const name = typeof rawName === 'string' ? rawName.trim() : ''
      const assignment = typeof rawAssignment === 'string' ? rawAssignment.trim() : ''
      if (name === '' || assignment === '' || Buffer.byteLength(assignment, 'utf8') > ASSIGNMENT_MAX_BYTES) {
        const projectId = await projectOrNull(cwd)
        if (name === '') throw await refusal(fail('invalid-delegation', '"agent" is required: a name from the roster in roadmap_status.'), projectId)
        if (assignment === '') throw await refusal(fail('invalid-delegation', '"assignment" is required.'), projectId)
        throw await refusal(fail('invalid-delegation', `"assignment" is longer than ${ASSIGNMENT_MAX_BYTES} bytes; split the work.`), projectId)
      }

      const projectId = await kernel.projectForCwd(cwd)
      const first = await kernel.refresh(projectId)
      const taskId = kernel.ownTaskOf(first, sessionId)
      if (taskId === null) throw await refusal(fail('not-claimant', 'This session holds no active task claim. Only the main agent of a claimed task delegates.'), projectId)
      const task = kernel.findTask(first, taskId).task
      if (ports.spawner?.available?.() !== true) {
        throw await refusal(fail('delegate-unavailable', 'DSH subagents (the spawn provider) are not available on this Host.'), projectId)
      }
      let resolved
      try {
        resolved = await agents().resolveForDelegation(projectId, name)
      } catch (error) {
        if (error instanceof RoadmapError && ROSTER_CODES.has(error.code)) throw await refusal(error, projectId)
        throw error
      }
      const worktree = typeof task?.claim?.worktree === 'string' && task.claim.worktree !== '' ? task.claim.worktree : cwd

      // The claim is checked again right before activation (spec §5).
      const again = await kernel.refresh(projectId)
      if (kernel.ownTaskOf(again, sessionId) !== taskId) throw await refusal(fail('not-claimant', `The claim on ${taskId} ended; nothing was started.`), projectId)

      const started = await ports.spawner.start({
        parent,
        cwd: worktree,
        label: resolved.agent.name,
        route: resolved.route,
        prompt: delegationPrompt({ agent: resolved.agent, task: { id: taskId, title: task?.title ?? taskId }, assignment }),
        signal,
      })
      const route = resolved.route
      let recorded = ports.registry !== undefined && ports.registry !== null
      try {
        await ports.registry?.record({
          projectId, taskId, agent: resolved.agent.name, parentSessionId: sessionId,
          childSessionId: started.childId, childName: started.name, ...route, at: Date.now(),
        })
      } catch {
        recorded = false
      }
      return {
        text: [
          `Started ${resolved.agent.name} as subagent ${started.name} on ${routeText(route)} in ${worktree}.`,
          'Its result comes back to you when it finishes. Keep coordinating, reviewing and submitting the task yourself.',
        ].join('\n'),
        taskId,
        note: `Delegated to ${resolved.agent.name} on ${routeText(route)} as ${started.name} (session ${started.childId}).`,
        warning: recorded ? null : 'Warning: the delegation could not be recorded for the task card.',
      }
    },
  }
}
