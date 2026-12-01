/**
 * Delegation text and tree labels (docs/features/delegate.md; spec
 * 2026-11-28-agent-directory §5). Pure: no Host, no storage.
 *
 * @typedef {{ provider: string, model: string, reasoningEffort?: string }} Route
 * @typedef {{ name: string, description: string, route: Route }[]} Roster
 */

/** Longest assignment accepted by `roadmap_delegate`, in UTF-8 bytes. */
export const ASSIGNMENT_MAX_BYTES = 8 * 1024
/** Longest agent description shown in the roster. */
const ROSTER_DESCRIPTION_LIMIT = 200

/**
 * `provider/model (effort)`, the same shape the agents board shows. Duplicated
 * from the agents feature on purpose: a feature imports only core and itself.
 * @param {Route} route
 */
export function routeText(route) {
  return `${route.provider}/${route.model}${route.reasoningEffort === undefined ? '' : ` (${route.reasoningEffort})`}`
}

/**
 * The subagent's first message: its instructions, then the task, then the
 * assignment. The child sees nothing else of the main agent's conversation.
 * @param {{ agent: { name: string, body: string }, task: { id: string, title: string }, assignment: string }} input
 */
export function delegationPrompt({ agent, task, assignment }) {
  return [
    agent.body,
    '',
    '---',
    `You are the "${agent.name}" agent working on roadmap task ${task.id}: ${task.title}.`,
    'The main agent of the task assigned you the work below. Do only this work, then reply with your result.',
    'Do not claim, submit, block or release roadmap tasks; the main agent owns the task.',
    '',
    'Assignment:',
    assignment,
  ].join('\n')
}

/**
 * The roster the main agent reads in its kickoff, in `roadmap_status` /
 * `roadmap_claim`, and in a `roadmap_delegate` refusal.
 * @param {Roster} roster
 */
export function renderRoster(roster) {
  if (!Array.isArray(roster) || roster.length === 0) {
    return 'No project agent is ready for delegation; do the work yourself, or ask the human to add agents and map their models on the board.'
  }
  const line = (entry) => {
    const flat = String(entry.description).replace(/\s+/g, ' ').trim()
    const description = flat.length > ROSTER_DESCRIPTION_LIMIT ? `${flat.slice(0, ROSTER_DESCRIPTION_LIMIT - 1)}…` : flat
    return `- ${entry.name} — ${description} (${routeText(entry.route)})`
  }
  return ['Project agents — delegate with roadmap_delegate; keep coordinating, review gating and roadmap_submit yourself:', ...roster.map(line)].join('\n')
}

/**
 * Label an activity tree: below the root, a node started through
 * roadmap_delegate gets `delegated: true` and its agent name; any other
 * subagent gets `delegated: false` (shown as "ad hoc"). A node the registry
 * cannot classify yet (`undefined`) gets no label, so an unloaded registry
 * never shows a false "ad hoc". The root (the claimant, the main agent) is
 * never marked.
 * @param {any} activity M1.2 activity tree, or null
 * @param {(childSessionId: string) => string|null|undefined} agentOf
 */
export function markDelegated(activity, agentOf) {
  if (activity === null || typeof activity !== 'object') return activity
  const visit = (node, isRoot) => {
    const agent = isRoot ? undefined : agentOf(String(node?.sessionId ?? ''))
    return {
      ...node,
      ...(isRoot || agent === undefined ? {} : { delegated: agent !== null }),
      ...(typeof agent === 'string' ? { agent } : {}),
      children: Array.isArray(node?.children) ? node.children.map(child => visit(child, false)) : [],
    }
  }
  return visit(activity, true)
}
