const phases = {
  spec: 'Draft the milestone spec from the task criteria. Use pilot_ask only for a question that needs the human. Submit the draft with pilot_submit_spec.',
  asking: 'Wait for the human to answer the question on the board.',
  planning: 'Write a dependency-ordered implementation and verification plan. Submit it with pilot_submit_plan for approval.',
  awaiting_approval: 'Wait for approval or requested changes on the board. Do not implement yet.',
  implementing: 'Implement in dependency order. Test each task, commit the work, and call pilot_task_done for each task. Call pilot_finish_implementation when all are ready.',
  local_review: 'Review the whole branch from its merge base. Record changes if any Critical or Important finding remains; otherwise record clean and list deferred minor findings.',
  qa: 'Call pilot_start_blind_qa on the reviewed HEAD. Wait for independent QA and record its verdict with pilot_record_qa. Approval requires a passing report per task on HEAD.',
  awaiting_review: 'Wait for the human to review the branch. Do not merge it yourself.',
  merging: 'The board is integrating the branch. Wait for the outcome.',
  paused: 'The pilot is paused. Wait for the human to resume it.',
  blocked: 'The pilot is blocked. Wait for the human to resume it.',
  done: 'The milestone pilot is complete.',
  aborted: 'The milestone pilot was aborted.',
}
const skills = {
  spec: ['brainstorming', 'verification-before-completion'],
  planning: ['writing-plans', 'verification-before-completion'],
  implementing: ['subagent-driven-development', 'test-driven-development', 'verification-before-completion'],
  local_review: ['requesting-code-review', 'receiving-code-review', 'verification-before-completion'],
  qa: ['verification-before-completion'],
}

export const pilotGoalObjective = milestone => `Deliver ${milestone.id}: ${milestone.title} through its milestone pilot. Call pilot_status to learn the current step. Follow the gates and wait for human decisions; do not merge on your own.`

export function pilotPhaseInstructions(pilot, _milestone, { superpowers = pilot.superpowers } = {}) {
  const names = skills[pilot.phase]
  return [phases[pilot.phase], superpowers && names ? `Use the ${names.map(name => `\`${name}\``).join(', ')} skills.` : ''].filter(Boolean).join(' ')
}

const criteria = tasks => tasks.map(task => `- ${task.id}: ${task.title}\n  Done when: ${task.doneWhen ?? 'No explicit criterion recorded.'}`).join('\n')

export function pilotKickoffMessage({ pilot, milestone, openTasks, agentsText, superpowers }) {
  return [pilotGoalObjective(milestone), milestone.goal, criteria(openTasks), agentsText, pilotPhaseInstructions(pilot, milestone, { superpowers })].filter(Boolean).join('\n\n')
}

export function blindQaPrompt({ pilot, milestone, openTasks, headCommit, verifyCommand }) {
  return [`Independently verify ${milestone.title}. Test commit ${headCommit} on branch ${pilot.branch}.`,
    verifyCommand ? `Verification command: ${verifyCommand}` : 'No project verification command is configured.',
    criteria(openTasks),
    'File one roadmap_report_qa per task using its task_id and the tested commit. Return APPROVE only if every criterion passes; otherwise REJECT with reproduction steps. Do not modify the branch.'].join('\n\n')
}

export function gateResumeMessage(kind, payload = {}) {
  return [`Pilot gate: ${kind}${payload.decision ? ` (${payload.decision})` : ''}.`, payload.text ?? payload.answer, 'Call pilot_status for the next step.'].filter(Boolean).join('\n\n')
}
