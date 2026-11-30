/**
 * Open an agent session from milestone feedback (M6.4).
 *
 * Sending feedback from the board can open a new agent session in the same
 * step. The session works in the project's main working tree, claims no task,
 * and its first prompt recaps the milestone (goal, tasks and their status)
 * with the feedback text and its source task. Pure orchestration over
 * injected ports; the Host builds the real ones. Never deletes.
 */
import { fail } from '../../core/errors.mjs'

/** Bounds that keep the first prompt readable; the feedback text gets the most room. */
const TEXT_LIMIT = 4000
const GOAL_LIMIT = 1500
const LINE_LIMIT = 300

/** @param {unknown} value @param {number} limit */
function bounded(value, limit) {
  const text = String(value ?? '').trim()
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

/** Every line indented by two spaces (blank lines stay blank). @param {string} text */
const indent = text => text.split('\n').map(line => (line.trim() === '' ? '' : `  ${line.trimEnd()}`)).join('\n')

/** @param {unknown} value */
const oneLine = value => bounded(String(value ?? '').replace(/\s+/g, ' '), LINE_LIMIT)

/**
 * The first prompt of a session opened from a feedback item.
 * @param {{ milestone: { id: string, title?: string, description?: string, tasks?: Array<{ id: string, title?: string, status?: string, doneWhen?: string|null }> },
 *           item: { id: string, text: string, category?: string|null, sourceTaskId?: string|null },
 *           milestones?: Array<{ tasks?: Array<{ id: string, title?: string, status?: string, doneWhen?: string|null }> }> }} input
 * @returns {string}
 */
export function feedbackKickoff({ milestone, item, milestones = [milestone] }) {
  const tasks = Array.isArray(milestone.tasks) ? milestone.tasks : []
  const done = tasks.filter(task => task?.status === 'done').length
  // The source task may have moved to another milestone since the feedback was sent.
  const everyTask = [...tasks, ...(Array.isArray(milestones) ? milestones : []).flatMap(entry => (Array.isArray(entry?.tasks) ? entry.tasks : []))]
  const source = typeof item.sourceTaskId === 'string' && item.sourceTaskId !== ''
    ? everyTask.find(task => task?.id === item.sourceTaskId) ?? { id: item.sourceTaskId }
    : null
  const goal = bounded(milestone.description, GOAL_LIMIT)
  const lines = [
    `[Roadmap feedback] Feedback ${item.id} on milestone ${milestone.id}: ${oneLine(milestone.title)}`,
    '',
    `Feedback${typeof item.category === 'string' && item.category !== '' ? ` (${item.category})` : ''}:`,
    indent(bounded(item.text, TEXT_LIMIT)),
    '',
    source === null
      ? 'Source task: none (feedback on the whole milestone).'
      : `Source task: ${source.id}${source.title === undefined ? '' : ` "${oneLine(source.title)}"`}${source.status === undefined ? ' (no longer in the roadmap)' : ` — ${source.status}`}`,
    ...(source !== null && typeof source.doneWhen === 'string' && source.doneWhen.trim() !== ''
      ? [`  Done when: ${oneLine(source.doneWhen)}`] : []),
    '',
    'Milestone goal:',
    goal === '' ? '  —' : indent(goal),
    '',
    `Tasks (${done}/${tasks.length} done):`,
    ...(tasks.length === 0 ? ['  —'] : tasks.map(task => `  - ${task.id} ${oneLine(task.title)} — ${String(task.status ?? 'unknown')}`)),
    '',
    'This session was opened from the board\'s feedback inbox; it holds no roadmap task. Investigate the feedback: reproduce it and report what you find and what you propose (a fix, or a follow-up task). Do not change code, the roadmap or the feedback item before the human decides; the human triages it in the inbox.',
  ]
  return lines.join('\n')
}

/**
 * @param {{ feedback: any, readView: (projectId: string) => Promise<any>, rootOf: (projectId: string) => string|null,
 *           sessions: any, log?: (message: string) => void }} deps
 */
export function createFeedbackSessions({ feedback, readView, rootOf, sessions, log = () => {} }) {
  return {
    /** Whether a session can be opened now (the DSH session controller is there). */
    available: () => sessions?.available?.() === true,

    /**
     * Open a new session for one feedback item and send it the kickoff. The
     * item must exist and its milestone must be readable; the session id is
     * then recorded on the item (best effort: a failed record is logged, the
     * session is kept and still answered).
     * @param {string} projectId @param {string} id
     * @returns {Promise<{ sessionId: string, kickoff: { ok: true } | { ok: false, code: string }, feedback: object|null }>}
     */
    async open(projectId, id) {
      if (sessions?.available?.() !== true) throw fail('start-unavailable', 'Opening a session needs the DSH session controller.')
      // The view first: an unknown project is unknown-project, not unknown-feedback.
      const view = await readView(projectId)
      const item = await feedback.get(projectId, id)
      // The latest record rides along so a stale card shows the item's real state.
      if (item.status !== 'pending') throw fail('feedback-conflict', `Feedback ${item.id} is already ${item.status}.`, { feedback: item })
      if (item.conversion !== undefined && item.conversion !== null) {
        throw fail('feedback-conflict', `Feedback ${item.id} has a prepared follow-up task ${item.conversion.taskId}; publish or cancel it first.`)
      }
      const missing = view.errors?.find(error => error.code === 'roadmap-missing')
      if (missing !== undefined) throw fail('roadmap-missing', `${missing.message} The session prompt needs a readable roadmap; retry once it is back.`)
      const milestone = view.milestones.find(entry => entry.id === item.milestoneId)
      if (milestone === undefined) throw fail('unknown-milestone', `unknown milestone: ${String(item.milestoneId)}`)
      const root = rootOf(projectId)
      if (typeof root !== 'string' || root === '') throw fail('no-working-tree', `Project ${projectId} has no main working tree to open a session in.`)
      const sessionId = await sessions.create(root)
      const kickoff = await deliver(sessionId, feedbackKickoff({ milestone, item, milestones: view.milestones }))
      /** @type {object|null} null when the record failed: the caller keeps the record it has */
      let record = null
      try {
        record = await feedback.recordSession(projectId, item.id, { sessionId })
      } catch (error) {
        log(`roadmap-board: could not record session ${sessionId} on feedback ${item.id}: ${String(error?.message ?? error)}`)
      }
      return { sessionId, kickoff, feedback: record }
    },
  }

  /** @param {string} id @param {string} message */
  async function deliver(id, message) {
    try {
      const result = await sessions.deliver(id, message)
      return result?.ok === true ? { ok: true } : { ok: false, code: String(result?.code ?? 'unknown') }
    } catch (error) {
      return { ok: false, code: String(error?.code ?? error?.message ?? 'delivery-error') }
    }
  }
}
