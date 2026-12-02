/**
 * The core `roadmap_*` tools: status, claim, note, submit, block, unblock
 * (SPEC §6). Feature tools live in `src/features/<name>/tools.mjs`.
 *
 * @typedef {import('./service.mjs').BoardView} BoardView
 * @typedef {import('./service.mjs').TaskView} TaskView
 */

import { RoadmapError } from './errors.mjs'
import { EXCERPT_LIMIT, oneLine, quote } from './tool-kit.mjs'

/** @param {number} done @param {number} total @returns {string} e.g. `67% (2/3)` */
function percent(done, total) {
  if (total <= 0) return '0% (0/0)'
  return `${Math.round((done / total) * 100)}% (${done}/${total})`
}

/** Vocabulary of the board in tool results; statuses stay machine-readable ids. */
const STATUS_NOTE = 'States: todo, in_progress, blocked, review (waiting for the human), done.'

/**
 * Render `roadmap_status` (SPEC §6: the roadmap title and base commit, each
 * milestone with its percentage, each task with its status and claimant, marking
 * claimable tasks and the caller's own claim).
 * @param {{ view: BoardView, ownTaskId: string|null, claimable: string[], milestoneId: string|null }} result
 * @returns {string}
 */
export function renderStatus(result) {
  const { view } = result
  const lines = []
  const missing = view.errors.find((error) => error.code === 'roadmap-missing')
  if (view.project.roadmapSource === 'db') {
    lines.push(`Roadmap: ${view.title ?? '(untitled)'} — ${view.project.repoName} · database (v${view.project.roadmapVersion ?? 0})`)
    lines.push(`Source: database, version ${view.project.roadmapVersion ?? 0}`)
  } else {
    lines.push(`Roadmap: ${view.title ?? '(untitled)'} — ${view.project.repoName} · branch ${view.project.baseBranch} · ${view.project.roadmapPath}`)
    lines.push(`Base commit: ${view.project.baseCommit ?? 'none (branch or file missing)'}`)
  }
  if (missing !== undefined) {
    lines.push('')
    lines.push(`${missing.code}: ${missing.message}`)
    return lines.join('\n')
  }

  const milestones = result.milestoneId === null ? view.milestones : view.milestones.filter((milestone) => milestone.id === result.milestoneId)
  if (milestones.length === 0 && result.milestoneId !== null) {
    lines.push('')
    lines.push(`No milestone ${result.milestoneId}. Milestones: ${view.milestones.map((milestone) => milestone.id).join(', ') || 'none'}.`)
    return lines.join('\n')
  }

  const claimable = new Set(result.claimable)
  const own = result.ownTaskId
  for (const milestone of milestones) {
    lines.push('')
    lines.push(`${milestone.id} ${milestone.title} — ${percent(milestone.progress.done, milestone.progress.total)} done`)
    if (milestone.description.trim() !== '') lines.push(`  ${oneLine(milestone.description, 200)}`)
    if (milestone.tasks.length === 0) lines.push('  (no tasks)')
    for (const task of milestone.tasks) {
      const marks = []
      if (task.id === own) marks.push('(yours)')
      if (claimable.has(task.id)) marks.push('(claimable)')
      const who = task.claim === null ? '' : ` · ${task.claim.sessionId}${task.claim.branch ? ` @ ${task.claim.branch}` : ''}`
      lines.push(`  ${task.id} ${task.title}  [${task.status}]${who}${marks.length ? `  ${marks.join(' ')}` : ''}`)
      if (task.depends.length > 0) lines.push(`    depends on: ${task.depends.join(', ')}`)
    }
  }

  lines.push('')
  // `ownTaskId` is the session's active claim in any of SPEC §5's active
  // states, `review` included: a submitted task still belongs to the agent.
  if (own !== null) {
    const task = findTask(view, own)
    if (task?.status === 'review') {
      lines.push(`You are waiting for review of ${own}; do nothing on it until the human approves or sends feedback (feedback arrives as a new message).`)
    } else {
      lines.push(`Your active claim: ${own}${task ? ` ${task.title} [${task.status}]` : ''}. Submit it with roadmap_submit when the work is done; you cannot mark it done yourself.`)
    }
  } else if (result.claimable.length > 0) {
    lines.push(`Claimable now by you: ${result.claimable.join(', ')}. Use roadmap_claim with one of these ids.`)
  } else {
    lines.push('Nothing is claimable by you right now: every remaining task is claimed, done, or has an unfinished dependency.')
  }
  if (result.milestoneId !== null) {
    lines.push(`(Filtered to milestone ${result.milestoneId}; call roadmap_status without milestone_id for the whole board.)`)
  }

  const problems = view.errors.filter((error) => error.code !== 'roadmap-missing')
  if (problems.length > 0) {
    lines.push('')
    lines.push(`Roadmap problems (${problems.length}); valid tasks still work:`)
    for (const error of problems) {
      lines.push(`  - ${error.code}${error.line ? ` (line ${error.line})` : ''}: ${oneLine(error.message, 200)}`)
    }
  }
  if (view.removedTasks.length > 0) {
    lines.push(`Removed tasks still in the ledger: ${view.removedTasks.map((task) => task.id).join(', ')}.`)
  }
  lines.push(STATUS_NOTE)
  return lines.join('\n')
}

/**
 * Render the `roadmap_claim` result: the task the agent just took, plus every
 * piece of earlier human feedback so a new claimant is not blind to it.
 * @param {{ task: TaskView, feedback: string[] }} result
 * @returns {string}
 */
export function renderClaim(result) {
  const { task } = result
  const lines = [`Claimed ${task.id} ${task.title}.`, `Status: ${task.status}. You have at most one claim at a time.`, '']
  if (task.description.trim() !== '') {
    lines.push('Description:')
    lines.push(quote(task.description))
    lines.push('')
  }
  lines.push(`Done when: ${task.doneWhen ?? '(no done criteria recorded in ROADMAP.md)'}`)
  if (task.depends.length > 0) lines.push(`Depends on: ${task.depends.join(', ')} (all done, checked at claim time).`)
  if (result.feedback.length > 0) {
    lines.push('')
    lines.push(`Earlier review feedback on this task (${result.feedback.length}) — address all of it:`)
    result.feedback.forEach((text, index) => {
      const body = quote(text, EXCERPT_LIMIT)
      lines.push(`  ${index + 1}. ${body.trimStart()}`)
    })
  }
  lines.push('')
  lines.push('Work on it, then call roadmap_submit with a summary. Do not mark the task done yourself: a human reviews it and either approves it or sends feedback. Use roadmap_block if you cannot proceed and roadmap_note to record progress.')
  return lines.join('\n')
}

/**
 * Render the confirmation of note / submit / block / unblock.
 * @param {'note'|'submit'|'block'|'unblock'} kind
 * @param {TaskView} task
 * @returns {string}
 */
export function renderWrite(kind, task) {
  switch (kind) {
    case 'note':
      return `Note recorded on ${task.id} ${task.title}. Status is still ${task.status}.`
    case 'submit':
      return [
        `Submitted ${task.id} ${task.title} for review. Status: ${task.status}.`,
        'Your summary has gone to the human reviewer, and the task stays locked to you until they act.',
        'Wait for the review: do not start other roadmap tasks and do not change this one. The review arrives as a follow-up message — approval (the task becomes done) or feedback (the task returns to in_progress and you must address it, then call roadmap_submit again).',
      ].join('\n')
    case 'block':
      return [
        `Blocked ${task.id} ${task.title} with your reason. Status: ${task.status}. You still hold the claim, so nobody else can claim this task. Call roadmap_unblock once the blocker is gone.`,
        ...(task.needsHumanInput === true
          ? ['The board shows "Needs your input": the human answers in this task chat, as a message to this session. Their reply does not unblock the task; call roadmap_unblock when you have what you need.']
          : []),
      ].join('\n')
    case 'unblock':
      return `Unblocked ${task.id} ${task.title}. Status: ${task.status}; the claim is still yours. Call roadmap_submit when the work is done.`
    default:
      return `Recorded ${kind} on ${task.id} ${task.title}.`
  }
}

/** @param {BoardView} view @param {string} taskId @returns {TaskView|null} */
function findTask(view, taskId) {
  for (const milestone of view.milestones) for (const task of milestone.tasks) if (task.id === taskId) return task
  for (const task of view.removedTasks) if (task.id === taskId) return task
  return null
}

/**
 * @param {import('./tool-kit.mjs').ToolKit} kit
 * @returns {import('./tool-kit.mjs').ToolDefinition[]}
 */
export function tools({ service, run, requireString, output, appendRoster }) {
  return [
    {
      name: 'roadmap_status',
      description:
        'Show this project\'s roadmap: every milestone with its completion percentage and every task with its status '
        + `(todo, in_progress, blocked, review, done) and claimant. ${STATUS_NOTE} `
        + 'Read this first, and again after any refusal, to see which tasks are marked (claimable) for this session. '
        + 'The roadmap comes from ROADMAP.md on the base branch, not from your checkout.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          milestone_id: {
            type: 'string',
            description: 'Optional milestone id such as "M1" to show one milestone only. Omit for the whole board.',
          },
        },
      },
      output,
      presentCall: (args) => (typeof args?.milestone_id === 'string' && args.milestone_id !== '' ? `Roadmap status: milestone ${args.milestone_id}` : 'Roadmap status'),
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const result = await service.status({ sessionId, cwd, milestoneId: args?.milestone_id })
          const text = renderStatus(result)
          // A claimant gets the roster again, so a lost kickoff can be recovered.
          return result.ownTaskId === null ? text : appendRoster(text, result.view.project.projectId)
        })
      },
    },
    {
      name: 'roadmap_claim',
      description:
        'Claim one roadmap task for this session before doing its work. '
        + 'Preconditions: the task is todo, every task it depends on is done, and this session holds no other claim. '
        + 'The result carries the task\'s description, done criteria, and any earlier review feedback. '
        + 'One session can hold only one task at a time. A claim keeps other agents and sessions off the same task; '
        + 'it ends only when the human releases it or approves your submitted work.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['task_id'],
        properties: {
          task_id: { type: 'string', description: 'Task id from roadmap_status, such as "M1.2".' },
        },
      },
      output,
      presentCall: (args) => `Claim task ${String(args?.task_id ?? '')}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const result = await service.claim({ sessionId, cwd, taskId: requireString(args?.task_id, 'task_id') })
          return appendRoster(renderClaim(result), result.view.project.projectId)
        })
      },
    },
    {
      name: 'roadmap_note',
      description:
        'Record a short progress note on the task this session has claimed. The note goes into the task timeline the board shows to the human; '
        + 'it does not change the task\'s status. Use it for decisions, blockers you are working around, or what you verified.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['task_id', 'text'],
        properties: {
          task_id: { type: 'string', description: 'Id of the task this session holds.' },
          text: { type: 'string', description: 'The note, one or two sentences of plain text.' },
        },
      },
      output,
      presentCall: (args) => `Note on ${String(args?.task_id ?? '')}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const { task } = await service.note({
            sessionId,
            cwd,
            taskId: requireString(args?.task_id, 'task_id'),
            text: requireString(args?.text, 'text'),
          })
          return renderWrite('note', task)
        })
      },
    },
    {
      name: 'roadmap_submit',
      description:
        'Submit the claimed task for human review when its work is complete. The summary is what the reviewer reads, so state what changed, '
        + 'where, and how you verified it. The task moves to review and stays locked to this session until the human approves it (done) or sends '
        + 'feedback (back to in_progress). Agents cannot mark a task done; only the human approves.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['task_id', 'summary'],
        properties: {
          task_id: { type: 'string', description: 'Id of the task this session holds.' },
          summary: {
            type: 'string',
            description: 'What you did and how you verified it, written for a reviewer who has not seen your work.',
          },
        },
      },
      output,
      presentCall: (args) => `Submit ${String(args?.task_id ?? '')} for review`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const { task } = await service.submit({
            sessionId,
            cwd,
            taskId: requireString(args?.task_id, 'task_id'),
            text: requireString(args?.summary, 'summary'),
          })
          return renderWrite('submit', task)
        })
      },
    },
    {
      name: 'roadmap_block',
      description:
        'Mark the claimed task blocked when you cannot continue, for example because of a missing decision, a broken environment, or a dependency '
        + 'that is not really done. The reason is shown to the human. The claim is kept, so the task stays reserved for this session; '
        + 'call roadmap_unblock once you can resume, or tell the user why you are blocked. '
        + 'Set needs_human_input to true only when you need a decision or answer from the human: the board then marks the task '
        + '"Needs your input" and the human answers in this task chat (your session). Leave it unset for technical blockers. '
        + 'A human reply does not clear the mark; call roadmap_unblock once you have what you need.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['task_id', 'reason'],
        properties: {
          task_id: { type: 'string', description: 'Id of the task this session holds.' },
          reason: { type: 'string', description: 'What blocks the work and what would unblock it.' },
          needs_human_input: {
            type: 'boolean',
            description: 'Optional, default false. True when you are waiting for a human decision or answer, which the human gives in the task chat.',
          },
        },
      },
      output,
      presentCall: (args) => `Block ${String(args?.task_id ?? '')}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const needsHumanInput = args?.needs_human_input
          if (needsHumanInput !== undefined && typeof needsHumanInput !== 'boolean') {
            throw new RoadmapError('invalid-transition', 'needs_human_input must be true or false.')
          }
          const { task } = await service.block({
            sessionId,
            cwd,
            taskId: requireString(args?.task_id, 'task_id'),
            text: requireString(args?.reason, 'reason'),
            ...(needsHumanInput === true ? { needsHumanInput: true } : {}),
          })
          return renderWrite('block', task)
        })
      },
    },
    {
      name: 'roadmap_unblock',
      description:
        'Resume the claimed task after a block. The task returns to in_progress and the claim stays yours. '
        + 'Optionally say what changed so the timeline records why the work can continue.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['task_id'],
        properties: {
          task_id: { type: 'string', description: 'Id of the task this session holds.' },
          text: { type: 'string', description: 'Optional: what unblocked the work.' },
        },
      },
      output,
      presentCall: (args) => `Unblock ${String(args?.task_id ?? '')}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const { task } = await service.unblock({
            sessionId,
            cwd,
            taskId: requireString(args?.task_id, 'task_id'),
            text: typeof args?.text === 'string' && args.text.trim() !== '' ? args.text : undefined,
          })
          return renderWrite('unblock', task)
        })
      },
    },
  ]
}
