/**
 * Start a task from the board (spec 2026-11-26-start-and-activity §1).
 * Pure orchestration over injected ports; the Host builds the real ones.
 * Order: check → (worktree → session → cd) → claim → kickoff. Never deletes.
 */
import { RoadmapError } from './errors.mjs'

/** @param {{ id: string, title: string, description?: string|null, doneWhen?: string|null }} task */
export function kickoffMessage(task) {
  const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : '—')
  return [
    `Work on roadmap task ${task.id}: ${task.title} (claimed for this session).`,
    `Description: ${text(task.description)}`,
    `Done when: ${text(task.doneWhen)}`,
    'Follow AGENTS.md: code → code review → QA loop; call roadmap_submit only after QA approves. Record each gate with roadmap_note.',
  ].join('\n')
}

/** Wrap a failure after the worktree exists: keep the code, name the kept path. */
function afterWorktree(error, worktree) {
  const code = typeof error?.code === 'string' ? error.code : 'start-failed'
  const status = typeof error?.status === 'number' ? error.status : 500
  return new RoadmapError(code, `${String(error?.message ?? error)} (worktree kept at ${worktree})`, status)
}

/**
 * @param {{ service: any, git: any, sessions: any, gitOptions?: object }} deps
 */
export function createStarter({ service, git, sessions, gitOptions = {} }) {
  return {
    async start({ projectId, taskId, mode, sessionId }) {
      if (sessions?.available?.() !== true) throw new RoadmapError('start-unavailable', 'Starting a session needs the DSH session controller.', 503)
      if (mode !== 'new' && mode !== 'current') throw new RoadmapError('bad-request', '"mode" must be "new" or "current".', 400)
      if (mode === 'current') {
        if (typeof sessionId !== 'string' || sessionId === '') throw new RoadmapError('bad-request', '"sessionId" is required for mode "current".', 400)
        if (sessions.isArchived(sessionId)) throw new RoadmapError('session-archived', `Session ${sessionId} is archived.`, 409)
        if (sessions.isBusy(sessionId)) throw new RoadmapError('session-busy', `Session ${sessionId} is running a turn; try again when it is idle.`, 409)
        const { task } = await service.checkClaimable({ projectId, taskId, sessionId })
        const cwd = await sessions.cwdOf(sessionId)
        if (typeof cwd !== 'string' || cwd === '') throw new RoadmapError('unknown-session', `No working directory for session ${sessionId}.`, 404)
        await service.claim({ sessionId, cwd, taskId })
        return { sessionId, kickoff: await deliver(sessionId, task) }
      }
      const { task, record } = await service.checkClaimable({ projectId, taskId })
      const target = git.worktreeTarget({ commonDir: record.commonDir, repoName: record.repoName, taskId, title: task.title })
      const created = await git.addWorktree({ root: target.root, branch: target.branch, path: target.path, baseBranch: record.baseBranch }, gitOptions)
      let newSession
      try {
        newSession = await sessions.create(target.root)
        await sessions.setCwd(newSession, created.path)
        await service.claim({ sessionId: newSession, cwd: created.path, taskId })
      } catch (error) {
        throw afterWorktree(error, created.path)
      }
      return { sessionId: newSession, worktree: created.path, branch: created.branch, kickoff: await deliver(newSession, task) }
    },
  }

  async function deliver(id, task) {
    try {
      const result = await sessions.deliver(id, kickoffMessage(task))
      return result?.ok === true ? { ok: true } : { ok: false, code: String(result?.code ?? 'unknown') }
    } catch (error) {
      return { ok: false, code: String(error?.code ?? error?.message ?? 'delivery-error') }
    }
  }
}
