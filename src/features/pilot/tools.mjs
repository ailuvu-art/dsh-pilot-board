import { oneLine } from '../../core/tool-kit.mjs'

function renderPilotSummary(pilot, instructions, headline) {
  const doneCount = pilot.taskIds.filter(id => pilot.taskProgress[id]?.done === true).length
  const lines = [
    headline ?? `Pilot ${pilot.id} on ${pilot.milestoneId} (${pilot.milestoneTitle}) — phase: ${pilot.phase}.`,
    `Branch: ${pilot.branch} | Worktree: ${pilot.worktree} | Tasks done: ${doneCount}/${pilot.taskIds.length}.`,
  ]
  if (pilot.pendingQuestion && pilot.phase === 'asking') {
    lines.push(`Pending question: ${oneLine(pilot.pendingQuestion.question)}`)
  }
  if (pilot.pendingQuestion?.answer && pilot.phase === 'spec') {
    lines.push(`Latest answer: ${oneLine(pilot.pendingQuestion.answer)}`)
  }
  const latestDecision = pilot.decisions.at(-1)
  if (latestDecision) {
    lines.push(`Last human decision (${latestDecision.gate}): ${latestDecision.decision}${latestDecision.text ? ` — ${oneLine(latestDecision.text)}` : ''}`)
  }
  if (pilot.lastMerge && pilot.lastMerge.outcome !== 'merged') {
    lines.push(`Last merge attempt (${pilot.lastMerge.outcome}): ${oneLine(pilot.lastMerge.text)}`)
  }
  if (pilot.taskIds.length > 0) {
    const taskLines = pilot.taskIds.map((id) => {
      const entry = pilot.taskProgress[id]
      return entry?.done ? `[x] ${id}${entry.commit ? ` (${entry.commit.slice(0, 7)})` : ''}: ${oneLine(entry.note, 120)}` : `[ ] ${id}`
    })
    lines.push(`Tasks:\n${taskLines.map(item => `  ${item}`).join('\n')}`)
  }
  if (instructions) lines.push(`Next step: ${instructions}`)
  return lines.join('\n\n')
}

/**
 * @param {import('../../core/tool-kit.mjs').ToolKit} kit
 * @returns {import('../../core/tool-kit.mjs').ToolDefinition[]}
 */
export function tools({ service, run, requireString, output, appendRoster }) {
  if (typeof service?.pilotStatus !== 'function') return []
  return [
    {
      name: 'pilot_status',
      description:
        'Inspect the active milestone pilot owned by this session: current phase, branch, task completion progress, '
        + 'latest human gate decisions or answers, and the exact instructions for the next required step. '
        + 'Call this whenever starting a turn or unsure how to advance the milestone pilot.',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output,
      presentCall: () => 'Check milestone pilot status',
      async execute(_args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const { pilot, instructions } = await service.pilotStatus({ sessionId, cwd })
          return appendRoster(renderPilotSummary(pilot, instructions), pilot.projectId)
        })
      },
    },
    {
      name: 'pilot_ask',
      description:
        'Ask the human a clarifying question on the board during the spec phase when milestone requirements are genuinely ambiguous. '
        + 'Moves the pilot into the asking phase and pauses the goal until the human replies on the board.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['question'],
        properties: {
          question: { type: 'string', description: 'Concise, specific question for the human decision-maker.' },
        },
      },
      output,
      presentCall: (args) => `Ask human on pilot: ${oneLine(args?.question ?? '', 60)}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const question = requireString(args?.question, 'question')
          const { pilot, instructions } = await service.pilotAsk({ sessionId, cwd, question })
          return renderPilotSummary(pilot, instructions, `Recorded question on ${pilot.milestoneId}; pilot is now in phase ${pilot.phase}.`)
        })
      },
    },
    {
      name: 'pilot_submit_spec',
      description:
        'Submit the drafted milestone specification during the spec phase and advance the pilot directly to the planning phase. '
        + 'Human approval happens once both the spec and the implementation plan are submitted together via pilot_submit_plan.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['spec'],
        properties: {
          spec: { type: 'string', description: 'Complete Markdown specification covering every open task in the milestone.' },
        },
      },
      output,
      presentCall: () => 'Submit milestone pilot spec',
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const spec = requireString(args?.spec, 'spec')
          const { pilot, instructions } = await service.pilotSubmitSpec({ sessionId, cwd, spec })
          return renderPilotSummary(pilot, instructions, `Stored draft spec for ${pilot.milestoneId}; pilot moved to phase ${pilot.phase}.`)
        })
      },
    },
    {
      name: 'pilot_submit_plan',
      description:
        'Submit an immutable spec + implementation plan revision during the planning phase for human approval on the board. '
        + 'Moves the pilot to awaiting_approval and pauses the goal until the human approves or requests changes.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['plan'],
        properties: {
          plan: { type: 'string', description: 'Dependency-ordered Markdown implementation and verification plan.' },
          spec: { type: 'string', description: 'Optional updated Markdown specification; defaults to the draft submitted in pilot_submit_spec.' },
          summary: { type: 'string', description: 'Optional short summary of what changed in this revision.' },
        },
      },
      output,
      presentCall: () => 'Submit milestone pilot plan for approval',
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const plan = requireString(args?.plan, 'plan')
          const spec = typeof args?.spec === 'string' && args.spec.trim() !== '' ? args.spec : undefined
          const summary = typeof args?.summary === 'string' && args.summary.trim() !== '' ? args.summary.trim() : null
          const { pilot, instructions } = await service.pilotSubmitPlan({ sessionId, cwd, plan, spec, summary })
          const rev = pilot.revisions.at(-1)?.number ?? 1
          return renderPilotSummary(pilot, instructions, `Submitted spec + plan revision ${rev} for ${pilot.milestoneId}; phase is now ${pilot.phase}.`)
        })
      },
    },
    {
      name: 'pilot_task_done',
      description:
        'Record completion of one milestone task on the pilot branch during the implementing phase after its code and tests pass. '
        + 'Every open task in the milestone must be recorded here before calling pilot_finish_implementation.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['task_id', 'note'],
        properties: {
          task_id: { type: 'string', description: 'Task ID in the piloted milestone, such as "M14.2".' },
          note: { type: 'string', description: 'Short summary of what was implemented and verified for this task.' },
          commit: { type: 'string', description: 'Optional commit SHA on the pilot branch for this task.' },
        },
      },
      output,
      presentCall: (args) => `Mark pilot task ${String(args?.task_id ?? '')} done`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const taskId = requireString(args?.task_id, 'task_id')
          const note = requireString(args?.note, 'note')
          const commit = typeof args?.commit === 'string' && args.commit.trim() !== '' ? args.commit.trim() : null
          const { pilot, instructions } = await service.pilotTaskDone({ sessionId, cwd, taskId, note, commit })
          return renderPilotSummary(pilot, instructions, `Marked ${taskId} done in milestone pilot ${pilot.milestoneId} (phase: ${pilot.phase}).`)
        })
      },
    },
    {
      name: 'pilot_finish_implementation',
      description:
        'Finish the implementing phase once every task in the milestone has been marked done via pilot_task_done, '
        + 'advancing the milestone pilot to the local_review phase.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['summary'],
        properties: {
          summary: { type: 'string', description: 'Summary of the completed implementation and test verification across all milestone tasks.' },
        },
      },
      output,
      presentCall: () => 'Finish milestone implementation',
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const summary = requireString(args?.summary, 'summary')
          const { pilot, instructions } = await service.pilotFinishImplementation({ sessionId, cwd, summary })
          return renderPilotSummary(pilot, instructions, `Finished implementation for ${pilot.milestoneId}; phase is now ${pilot.phase}.`)
        })
      },
    },
    {
      name: 'pilot_record_review',
      description:
        'Record the local whole-branch code review verdict during local_review. '
        + 'Verdict "clean" advances the pilot to blind qa on that commit; verdict "changes" returns the pilot to implementing.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['commit', 'verdict', 'summary'],
        properties: {
          commit: { type: 'string', description: 'Reviewed HEAD commit SHA on the pilot branch.' },
          verdict: { type: 'string', enum: ['clean', 'changes'], description: '"clean" when zero Critical/Important findings remain; "changes" otherwise.' },
          summary: { type: 'string', description: 'Code review summary.' },
          deferred_minors: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional list of explicitly deferred minor findings.',
          },
        },
      },
      output,
      presentCall: (args) => `Record local review (${String(args?.verdict ?? '')}) on ${String(args?.commit ?? '').slice(0, 7)}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const commit = requireString(args?.commit, 'commit')
          const verdict = requireString(args?.verdict, 'verdict')
          const summary = requireString(args?.summary, 'summary')
          const deferredMinors = Array.isArray(args?.deferred_minors) ? args.deferred_minors : []
          const { pilot, instructions } = await service.pilotRecordReview({ sessionId, cwd, commit, verdict, summary, deferredMinors })
          return renderPilotSummary(pilot, instructions, `Recorded ${verdict} local review for ${pilot.milestoneId}; phase is now ${pilot.phase}.`)
        })
      },
    },
    {
      name: 'pilot_start_blind_qa',
      description:
        'Start an independent blind QA run on the reviewed HEAD commit during the qa phase. '
        + 'Builds a server-owned prompt with only the Done-when criteria, branch, and verification command (excluding spec, plan, and chat) '
        + 'and spawns a fresh QA subagent when available.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['commit'],
        properties: {
          commit: { type: 'string', description: 'Reviewed HEAD commit SHA to verify.' },
        },
      },
      output,
      presentCall: (args) => `Start blind QA on ${String(args?.commit ?? '').slice(0, 7)}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const commit = requireString(args?.commit, 'commit')
          const result = await service.pilotStartBlindQa({
            sessionId,
            cwd,
            commit,
            parent: exec?.agent,
            signal: exec?.signal,
          })
          if (result.spawned) {
            return [
              `Started blind QA subagent ${result.spawned.name} (session ${result.spawned.childId}) on commit ${result.commit}.`,
              'Wait for its completion notice, then record the QA verdict with pilot_record_qa.',
            ].join('\n')
          }
          return [
            `Recorded blind QA run on commit ${result.commit} (subagent spawner not configured on this Host; delegate a fresh QA subagent with the prompt below):`,
            result.prompt,
          ].join('\n\n')
        })
      },
    },
    {
      name: 'pilot_record_qa',
      description:
        'Record the blind QA verdict during the qa phase. '
        + 'Verdict "approve" requires a passing latest roadmap_report_qa report on the reviewed commit for every task in the milestone, '
        + 'and advances the pilot to awaiting_review (pausing the goal for human review). Verdict "reject" returns the pilot to implementing.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['commit', 'verdict', 'summary'],
        properties: {
          commit: { type: 'string', description: 'Tested HEAD commit SHA matching the clean local review.' },
          verdict: { type: 'string', enum: ['approve', 'reject'], description: '"approve" if all criteria passed with QA reports; "reject" otherwise.' },
          summary: { type: 'string', description: 'Blind QA summary or reproduction steps on rejection.' },
        },
      },
      output,
      presentCall: (args) => `Record blind QA (${String(args?.verdict ?? '')}) on ${String(args?.commit ?? '').slice(0, 7)}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const commit = requireString(args?.commit, 'commit')
          const verdict = requireString(args?.verdict, 'verdict')
          const summary = requireString(args?.summary, 'summary')
          const { pilot, instructions } = await service.pilotRecordQa({ sessionId, cwd, commit, verdict, summary })
          return renderPilotSummary(pilot, instructions, `Recorded QA verdict (${verdict}) for ${pilot.milestoneId}; phase is now ${pilot.phase}.`)
        })
      },
    },
    {
      name: 'pilot_block',
      description:
        'Mark the milestone pilot blocked when an external blocker prevents progress, saving the current phase so the human can resume it from the board.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['reason'],
        properties: {
          reason: { type: 'string', description: 'Concrete blocker and what is needed to unblock the pilot.' },
        },
      },
      output,
      presentCall: (args) => `Block milestone pilot: ${oneLine(args?.reason ?? '', 60)}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const reason = requireString(args?.reason, 'reason')
          const { pilot, instructions } = await service.pilotBlock({ sessionId, cwd, reason })
          return renderPilotSummary(pilot, instructions, `Blocked milestone pilot ${pilot.milestoneId}: ${oneLine(reason, 120)}`)
        })
      },
    },
  ]
}
