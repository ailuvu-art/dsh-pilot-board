/**
 * The six `roadmap_*` agent tools (SPEC §6; CONTRACTS.md `src/tools.mjs`).
 *
 * They are thin: every rule (claims, dependencies, review) lives in the
 * service and the ledger, so a tool can only translate arguments and render the
 * result. Results are plain text bounded to `config.toolResultMaxChars`, never
 * raw JSON, and a `RoadmapError` becomes text — the model must be able to read
 * *why* a call failed and try something else, which a thrown error in a tool
 * result does not guarantee.
 *
 * @typedef {import('./service.mjs').BoardView} BoardView
 * @typedef {import('./service.mjs').PlanView} PlanView
 * @typedef {import('./service.mjs').RoadmapService} RoadmapService
 * @typedef {{ name: string, description: string, parameters: object, output: object,
 *             presentCall: (args: any) => string, execute: (args: any, exec: any) => Promise<string> }} ToolDefinition
 */

import { RoadmapError } from './errors.mjs'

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
 * phase with its percentage, each plan with its status and claimant, marking
 * claimable plans and the caller's own claim).
 * @param {{ view: BoardView, ownPlanId: string|null, claimable: string[], phaseId: string|null }} result
 * @param {{ sessionId: string }} caller
 * @returns {string}
 */
export function renderStatus(result, caller) {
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

  const phases = result.phaseId === null ? view.phases : view.phases.filter((phase) => phase.id === result.phaseId)
  if (phases.length === 0 && result.phaseId !== null) {
    lines.push('')
    lines.push(`No phase ${result.phaseId}. Phases: ${view.phases.map((phase) => phase.id).join(', ') || 'none'}.`)
    return lines.join('\n')
  }

  const claimable = new Set(result.claimable)
  const own = result.ownPlanId
  for (const phase of phases) {
    lines.push('')
    lines.push(`${phase.id} ${phase.title} — ${percent(phase.progress.done, phase.progress.total)} done`)
    if (phase.description.trim() !== '') lines.push(`  ${oneLine(phase.description, 200)}`)
    if (phase.plans.length === 0) lines.push('  (no plans)')
    for (const plan of phase.plans) {
      const marks = []
      if (plan.id === own) marks.push('(yours)')
      if (claimable.has(plan.id)) marks.push('(claimable)')
      const who = plan.claim === null ? '' : ` · ${plan.claim.sessionId}${plan.claim.branch ? ` @ ${plan.claim.branch}` : ''}`
      lines.push(`  ${plan.id} ${plan.title}  [${plan.status}]${who}${marks.length ? `  ${marks.join(' ')}` : ''}`)
      if (plan.depends.length > 0) lines.push(`    depends on: ${plan.depends.join(', ')}`)
    }
  }

  lines.push('')
  // A plan waiting for review is not shown as (yours) or claimed: the agent
  // has nothing to do on it, and it no longer blocks the session.
  const reviewOwned = view.phases.flatMap((phase) => phase.plans).filter((plan) => plan.status === 'review' && plan.claim?.sessionId === caller.sessionId)
  if (own !== null) {
    const plan = findPlan(view, own)
    lines.push(`Your active claim: ${own}${plan ? ` ${plan.title} [${plan.status}]` : ''}. Submit it with roadmap_submit when the work is done; you cannot mark it done yourself.`)
  } else if (reviewOwned.length > 0) {
    lines.push(`You are waiting for review of ${reviewOwned.map((plan) => plan.id).join(', ')}; the plan unlocks only when the human approves it or sends feedback. Meanwhile you may claim another plan marked (claimable).`)
  } else if (result.claimable.length > 0) {
    lines.push(`Claimable now by you: ${result.claimable.join(', ')}. Use roadmap_claim with one of these ids.`)
  } else {
    lines.push('Nothing is claimable by you right now: every remaining plan is claimed, done, or has an unfinished dependency.')
  }
  if (result.phaseId !== null) {
    lines.push(`(Filtered to phase ${result.phaseId}; call roadmap_status without phase_id for the whole board.)`)
  }

  const problems = view.errors.filter((error) => error.code !== 'roadmap-missing')
  if (problems.length > 0) {
    lines.push('')
    lines.push(`Roadmap problems (${problems.length}); valid plans still work:`)
    for (const error of problems) {
      lines.push(`  - ${error.code}${error.line ? ` (line ${error.line})` : ''}: ${oneLine(error.message, 200)}`)
    }
  }
  if (view.removedPlans.length > 0) {
    lines.push(`Removed plans still in the ledger: ${view.removedPlans.map((plan) => plan.id).join(', ')}.`)
  }
  lines.push(STATUS_NOTE)
  return lines.join('\n')
}

/**
 * Render the `roadmap_claim` result: the plan the agent just took, plus every
 * piece of earlier human feedback so a new claimant is not blind to it.
 * @param {{ plan: PlanView, feedback: string[] }} result
 * @returns {string}
 */
export function renderClaim(result) {
  const { plan } = result
  const lines = [`Claimed ${plan.id} ${plan.title}.`, `Status: ${plan.status}. You have at most one claim at a time.`, '']
  if (plan.description.trim() !== '') {
    lines.push('Description:')
    lines.push(quote(plan.description))
    lines.push('')
  }
  lines.push(`Done when: ${plan.doneWhen ?? '(no done criteria recorded in ROADMAP.md)'}`)
  if (plan.depends.length > 0) lines.push(`Depends on: ${plan.depends.join(', ')} (all done, checked at claim time).`)
  if (result.feedback.length > 0) {
    lines.push('')
    lines.push(`Earlier review feedback on this plan (${result.feedback.length}) — address all of it:`)
    result.feedback.forEach((text, index) => {
      const body = quote(text, EXCERPT_LIMIT)
      lines.push(`  ${index + 1}. ${body.trimStart()}`)
    })
  }
  lines.push('')
  lines.push('Work on it, then call roadmap_submit with a summary. Do not mark the plan done yourself: a human reviews it and either approves it or sends feedback. Use roadmap_block if you cannot proceed, roadmap_note to record progress.')
  return lines.join('\n')
}

/**
 * Render the confirmation of note / submit / block / unblock.
 * @param {'note'|'submit'|'block'|'unblock'} kind
 * @param {PlanView} plan
 * @returns {string}
 */
export function renderWrite(kind, plan) {
  switch (kind) {
    case 'note':
      return `Note recorded on ${plan.id} ${plan.title}. Status is still ${plan.status}.`
    case 'submit':
      return [
        `Submitted ${plan.id} ${plan.title} for review. Status: ${plan.status}.`,
        'The summary is with the human reviewer and the plan is locked to you until they act.',
        'Wait for the review: do not start other roadmap plans and do not change this one. The review arrives as a follow-up message — approval (the plan becomes done) or feedback (the plan returns to in_progress and you must address it, then call roadmap_submit again).',
      ].join('\n')
    case 'block':
      return `Blocked ${plan.id} ${plan.title} with your reason. Status: ${plan.status}. You still hold the claim, so nobody else can claim this plan. Call roadmap_unblock once the blocker is gone.`
    case 'unblock':
      return `Unblocked ${plan.id} ${plan.title}. Status: ${plan.status}; the claim is still yours. Call roadmap_submit when the work is done.`
    default:
      return `Recorded ${kind} on ${plan.id} ${plan.title}.`
  }
}

/** @param {BoardView} view @param {string} planId @returns {PlanView|null} */
function findPlan(view, planId) {
  for (const phase of view.phases) for (const plan of phase.plans) if (plan.id === planId) return plan
  for (const plan of view.removedPlans) if (plan.id === planId) return plan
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
 * Create the six tool definitions.
 * @param {object} options
 * @param {RoadmapService} options.service
 * @param {ReturnType<import('./config.mjs').resolveConfig>} options.config
 * @param {(exec: any) => string} options.cwdOf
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
  const run = async (exec, body) => {
    try {
      const sessionId = exec?.agent?.session?.header?.id ?? exec?.agent?.id
      if (typeof sessionId !== 'string' || sessionId === '') {
        return clampText('Error invalid-transition: this tool needs a session id.', max)
      }
      let cwd
      try {
        cwd = cwdOf(exec)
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
        'Show this project\'s roadmap: every phase with its completion percentage and every plan with its status '
        + `(todo, in_progress, blocked, review, done) and claimant. ${STATUS_NOTE} `
        + 'Read this first, and again after any refusal, to see which plans are marked (claimable) for this session. '
        + 'The roadmap comes from ROADMAP.md on the base branch, not from your checkout.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          phase_id: {
            type: 'string',
            description: 'Optional phase id such as "P1" to show one phase only. Omit for the whole board.',
          },
        },
      },
      output,
      presentCall: (args) => (typeof args?.phase_id === 'string' && args.phase_id !== '' ? `Roadmap status: phase ${args.phase_id}` : 'Roadmap status'),
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const result = await service.status({ sessionId, cwd, phaseId: args?.phase_id })
          return renderStatus(result, { sessionId })
        })
      },
    },
    {
      name: 'roadmap_claim',
      description:
        'Claim one roadmap plan for this session before doing its work. '
        + 'Preconditions: the plan is todo, every plan it depends on is done, and this session holds no other claim. '
        + 'The result carries the plan\'s description, done criteria, and any earlier review feedback. '
        + 'One session can hold only one plan at a time. A claim blocks other agents and sessions from the same plan; '
        + 'release it only through the human or by submitting the work.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['plan_id'],
        properties: {
          plan_id: { type: 'string', description: 'Plan id from roadmap_status, such as "P1.2".' },
        },
      },
      output,
      presentCall: (args) => `Claim plan ${String(args?.plan_id ?? '')}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const result = await service.claim({ sessionId, cwd, planId: requireString(args?.plan_id, 'plan_id') })
          return renderClaim(result)
        })
      },
    },
    {
      name: 'roadmap_note',
      description:
        'Record a short progress note on the plan this session has claimed. The note goes into the plan timeline the board shows to the human; '
        + 'it does not change the plan\'s status. Use it for decisions, blockers you are working around, or what you verified.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['plan_id', 'text'],
        properties: {
          plan_id: { type: 'string', description: 'Id of the plan this session holds.' },
          text: { type: 'string', description: 'The note, one or two sentences of plain text.' },
        },
      },
      output,
      presentCall: (args) => `Note on ${String(args?.plan_id ?? '')}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const { plan } = await service.note({
            sessionId,
            cwd,
            planId: requireString(args?.plan_id, 'plan_id'),
            text: requireString(args?.text, 'text'),
          })
          return renderWrite('note', plan)
        })
      },
    },
    {
      name: 'roadmap_submit',
      description:
        'Submit the claimed plan for human review when its work is complete. The summary is what the reviewer reads, so state what changed, '
        + 'where, and how you verified it. The plan moves to review and stays locked to this session until the human approves it (done) or sends '
        + 'feedback (back to in_progress). Agents cannot mark a plan done; only the human approves.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['plan_id', 'summary'],
        properties: {
          plan_id: { type: 'string', description: 'Id of the plan this session holds.' },
          summary: {
            type: 'string',
            description: 'What you did and how it was verified, written for a reviewer who has not seen your work.',
          },
        },
      },
      output,
      presentCall: (args) => `Submit ${String(args?.plan_id ?? '')} for review`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const { plan } = await service.submit({
            sessionId,
            cwd,
            planId: requireString(args?.plan_id, 'plan_id'),
            text: requireString(args?.summary, 'summary'),
          })
          return renderWrite('submit', plan)
        })
      },
    },
    {
      name: 'roadmap_block',
      description:
        'Mark the claimed plan blocked when you cannot continue, for example because of a missing decision, a broken environment, or a dependency '
        + 'that is not really done. The reason is shown to the human. The claim is kept, so the plan stays reserved for this session; '
        + 'call roadmap_unblock to resume, or tell the user why you are blocked.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['plan_id', 'reason'],
        properties: {
          plan_id: { type: 'string', description: 'Id of the plan this session holds.' },
          reason: { type: 'string', description: 'What blocks the work and what would unblock it.' },
        },
      },
      output,
      presentCall: (args) => `Block ${String(args?.plan_id ?? '')}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const { plan } = await service.block({
            sessionId,
            cwd,
            planId: requireString(args?.plan_id, 'plan_id'),
            text: requireString(args?.reason, 'reason'),
          })
          return renderWrite('block', plan)
        })
      },
    },
    {
      name: 'roadmap_unblock',
      description:
        'Resume the claimed plan after a block. The plan returns to in_progress and the claim stays yours. '
        + 'Optionally say what changed so the timeline records why the work can continue.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['plan_id'],
        properties: {
          plan_id: { type: 'string', description: 'Id of the plan this session holds.' },
          text: { type: 'string', description: 'Optional: what unblocked the work.' },
        },
      },
      output,
      presentCall: (args) => `Unblock ${String(args?.plan_id ?? '')}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const { plan } = await service.unblock({
            sessionId,
            cwd,
            planId: requireString(args?.plan_id, 'plan_id'),
            text: typeof args?.text === 'string' && args.text.trim() !== '' ? args.text : undefined,
          })
          return renderWrite('unblock', plan)
        })
      },
    },
  ]
}
