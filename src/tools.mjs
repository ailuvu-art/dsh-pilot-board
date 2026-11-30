/**
 * The `roadmap_*` agent tools (SPEC §6; CONTRACTS.md `src/tools.mjs`).
 *
 * They are thin: every rule (claims, dependencies, review) lives in the
 * service and the ledger, so a tool can only translate arguments and render the
 * result. Results are plain text bounded to `config.toolResultMaxChars`, never
 * raw JSON, and a `RoadmapError` becomes text — the model must be able to read
 * *why* a call failed and try something else, which a thrown error in a tool
 * result does not guarantee.
 *
 * @typedef {import('./core/service.mjs').BoardView} BoardView
 * @typedef {import('./core/service.mjs').TaskView} TaskView
 * @typedef {import('./core/service.mjs').RoadmapService} RoadmapService
 * @typedef {{ name: string, description: string, parameters: object, output: object,
 *             presentCall: (args: any) => string, execute: (args: any, exec: any) => Promise<string> }} ToolDefinition
 */

import { BASE_PATH } from './core/http.mjs'
import { RoadmapError } from './core/errors.mjs'

/** Longest description excerpt shown in a tool result. */
const DESCRIPTION_LIMIT = 1200

/** Longest single feedback / summary excerpt shown in a tool result. */
const EXCERPT_LIMIT = 400

/**
 * Bound one result, cutting on a character boundary and saying so.
 * @param {string} text @param {number} max
 * @returns {string}
 */
export function clampText(text, max) {
  const value = String(text ?? '')
  if (!Number.isFinite(max) || max <= 0 || value.length <= max) return value
  // The notice length depends on the digits of the cut count; two passes are
  // enough for any size a tool result can have.
  let cut = value.length - max
  let notice = `\n… (truncated, ${cut} more characters)`
  cut = value.length - Math.max(0, max - notice.length)
  notice = `\n… (truncated, ${cut} more characters)`
  return `${value.slice(0, Math.max(0, max - notice.length))}${notice}`.slice(0, max)
}

/**
 * Collapse to one line and bound the length, for list rows and previews.
 * @param {string} text @param {number} [limit]
 */
function oneLine(text, limit = EXCERPT_LIMIT) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat
}

/**
 * Indent a Markdown block so it reads as a quotation inside the result.
 * @param {string} text @param {number} [limit]
 */
function quote(text, limit = DESCRIPTION_LIMIT) {
  const body = String(text ?? '').trim()
  if (body === '') return ''
  const bounded = body.length > limit ? `${body.slice(0, limit - 1)}…` : body
  return bounded.split('\n').map((line) => `  ${line}`).join('\n')
}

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
  lines.push(`Roadmap: ${view.title ?? '(untitled)'} — ${view.project.repoName} · branch ${view.project.baseBranch} · ${view.project.roadmapPath}`)
  lines.push(`Base commit: ${view.project.baseCommit ?? 'none (branch or file missing)'}`)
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

/**
 * A stored revision as bounded text: its identity and where to read it, never
 * the content itself (SPEC §6: plain text, no raw JSON; a long body would only
 * echo back what the agent just sent).
 * @param {import('./core/service.mjs').StoredRevision} revision
 * @returns {string}
 */
export function renderRevision(revision) {
  const version = Number.isSafeInteger(revision.number) ? ` (v${revision.number})` : ''
  return [
    `Stored ${revision.type} revision ${revision.id}${version} on ${revision.taskId} by ${revision.author} (${revision.content.length} characters, stored exactly as sent).`,
    'Revisions are immutable: to change it, submit a new revision; this one stays readable by its ID.',
    `Board HTTP read route (needs the board's connection, not for agent calls): GET ${BASE_PATH}/projects/${revision.projectId}/revisions/${revision.id}`,
  ].join('\n')
}

/**
 * A stored artifact as bounded text: its identity, the revision it is on, and
 * where to read it; never the content itself (M4.1).
 * @param {import('./core/service.mjs').Artifact} artifact
 * @returns {string}
 */
export function renderArtifact(artifact) {
  return [
    `Attached ${artifact.kind} artifact ${artifact.id} "${artifact.title}" to revision ${artifact.revisionId} on ${artifact.taskId} by ${artifact.author} (${artifact.content.length} characters, stored exactly as sent).`,
    'It stays on that revision only: a later revision does not inherit it. Attach again to a newer revision if it should show there too.',
    `Board HTTP read route (needs the board's connection, not for agent calls): GET ${BASE_PATH}/projects/${artifact.projectId}/artifacts/${artifact.id}`,
  ].join('\n')
}

/** @param {BoardView} view @param {string} taskId @returns {TaskView|null} */
function findTask(view, taskId) {
  for (const milestone of view.milestones) for (const task of milestone.tasks) if (task.id === taskId) return task
  for (const task of view.removedTasks) if (task.id === taskId) return task
  return null
}

/**
 * The text a model sees when a call fails. Codes are SPEC §6's stable set; the
 * message already says what to do next, so keep the shape short and uniform.
 * @param {unknown} error
 * @returns {string}
 */
export function renderError(error) {
  if (error instanceof RoadmapError) return `Error ${error.code}: ${error.message}`
  const code = typeof error?.code === 'string' && error.code !== '' && error.code !== 'ERR_ASSERTION' ? error.code : 'internal'
  return `Error ${code}: ${String(error?.message ?? error)}`
}

/**
 * Create the tool definitions.
 * @param {object} options
 * @param {RoadmapService} options.service
 * @param {ReturnType<import('./core/config.mjs').resolveConfig>} options.config
 * @param {(exec: any, strict?: boolean) => string|undefined} options.cwdOf
 * @returns {ToolDefinition[]}
 */
export function createTools({ service, config, cwdOf }) {
  if (service === undefined || service === null) throw new TypeError('dsh-roadmap-board: createTools needs a service')
  if (typeof cwdOf !== 'function') throw new TypeError('dsh-roadmap-board: createTools needs cwdOf(exec)')

  const max = config.toolResultMaxChars

  /**
   * Shared wrapper: session + cwd from the execution, errors as text, output
   * bounded (CONTRACTS).
   * @param {(context: { sessionId: string, cwd: string }) => Promise<string>} body
   */
  const run = async (exec, body, strict = false) => {
    try {
      const sessionId = exec?.agent?.session?.header?.id ?? exec?.agent?.session?.id ?? (strict ? undefined : exec?.agent?.id)
      if (typeof sessionId !== 'string' || sessionId === '') {
        return clampText('Error invalid-transition: this tool needs a session id.', max)
      }
      let cwd
      try {
        cwd = cwdOf(exec, strict)
      } catch (error) {
        return clampText(renderError(error), max)
      }
      if (typeof cwd !== 'string' || cwd === '') {
        return clampText('Error not-a-project: the session has no working directory.', max)
      }
      return clampText(await body({ sessionId, cwd }), max)
    } catch (error) {
      return clampText(renderError(error), max)
    }
  }

  /** @param {unknown} value @param {string} name */
  const requireString = (value, name) => {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new RoadmapError('invalid-transition', `${name} is required and must be non-empty.`)
    }
    return value.trim()
  }

  const output = {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
  }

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
          return renderStatus(result)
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
          return renderClaim(result)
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
      name: 'roadmap_submit_revision',
      description:
        'Submit an immutable spec or plan revision for the task this session holds in progress. Each call stores a new revision with its own ID; '
        + 'earlier revisions are never changed. The author and task come from this session\'s claim. Returns the new revision ID and where to read it.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'content'],
        properties: {
          type: { type: 'string', enum: ['spec', 'plan'], description: 'Revision type.' },
          content: { type: 'string', description: 'Full Markdown content, stored exactly as given.' },
        },
      },
      output,
      presentCall: (args) => `Submit ${String(args?.type ?? '')} revision`,
      async execute(args, exec) {
        return run(exec, async (caller) => {
          const revision = await service.submitRevision(caller, { type: args?.type, content: args?.content })
          return renderRevision(revision)
        }, true)
      },
    },
    {
      name: 'roadmap_attach_artifact',
      description:
        'Attach a visual design artifact (an HTML mockup or a Mermaid diagram) to one exact revision of the task this session holds in progress. '
        + 'The artifact stays on that revision only and is immutable; a newer revision does not inherit it. The human sees it on the board with any feedback. '
        + 'Returns the artifact ID and where to read it.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['revision_id', 'kind', 'title', 'content'],
        properties: {
          revision_id: { type: 'string', description: 'ID of the revision, as returned by roadmap_submit_revision.' },
          kind: { type: 'string', enum: ['html', 'mermaid'], description: 'Artifact kind: a self-contained HTML mockup or Mermaid diagram source.' },
          title: { type: 'string', description: 'Short one-line title shown on the board.' },
          content: { type: 'string', description: 'Full artifact source, stored exactly as given.' },
        },
      },
      output,
      presentCall: (args) => `Attach ${String(args?.kind ?? '')} artifact`,
      async execute(args, exec) {
        return run(exec, async (caller) => {
          const artifact = await service.attachArtifact(caller, {
            revisionId: args?.revision_id, kind: args?.kind, title: args?.title, content: args?.content,
          })
          return renderArtifact(artifact)
        }, true)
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
    {
      name: 'roadmap_ask',
      description: 'Record a question for the human about this session’s active roadmap claim. A reply is sent back to this session as a follow-up message.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: { text: { type: 'string', description: 'The question for the human.' } },
      },
      output,
      presentCall: () => 'Ask about the active roadmap claim',
      async execute(args, exec) {
        return run(exec, async (caller) => {
          if (exec.agent.session.header?.origin === 'subagent') {
            throw new RoadmapError('unsupported-session', 'Roadmap questions cannot receive durable replies in subagent sessions. Ask from an ordinary session with an active claim.')
          }
          const question = await service.askQuestion(caller, { text: args?.text })
          return `Question ${question.id} recorded on ${question.taskId}. A reply will arrive as a follow-up message.`
        }, true)
      },
    },
    {
      name: 'roadmap_acknowledge',
      description: 'Acknowledge a delivered roadmap reply from the session that asked the question and still holds the task claim.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['taskId', 'questionId', 'text'],
        properties: {
          taskId: { type: 'string', description: 'Task ID from the reply.' },
          questionId: { type: 'string', description: 'Question ID from the reply.' },
          text: { type: 'string', description: 'A short acknowledgment of how you will use the reply.' },
        },
      },
      output,
      presentCall: args => `Acknowledge roadmap reply on ${String(args?.taskId ?? '')}`,
      async execute(args, exec) {
        return run(exec, async caller => {
          const question = await service.acknowledgeQuestion(caller, {
            taskId: requireString(args?.taskId, 'taskId'),
            questionId: requireString(args?.questionId, 'questionId'),
            text: args?.text,
          })
          return `Acknowledged reply to question ${question.id} on ${question.taskId}.`
        }, true)
      },
    },
  ]
}
