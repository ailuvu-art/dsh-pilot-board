/** Plain-text answers for the read tools (spec §3). Pure over their inputs. */
const CLAIMED = new Set(['in_progress', 'blocked', 'review'])

export function statusText(view) {
  const out = []
  const live = view.milestones.filter(m => !m.dropped)
  for (const m of live) {
    out.push(`${m.id} ${m.title} — ${m.progress.done}/${m.progress.total} done`)
    for (const t of m.tasks) {
      const flags = [t.status, t.claim ? `session ${t.claim.sessionId}` : null, t.needsHumanInput ? 'needs your input' : null, t.blockerReason ? `blocked: ${t.blockerReason}` : null].filter(Boolean)
      out.push(`  ${t.id} ${t.title} — ${flags.join(', ')}`)
    }
  }
  for (const m of view.milestones.filter(m => m.dropped)) out.push(`Dropped: ${m.id} ${m.title} — ${m.dropped.date}: ${m.dropped.reason}`)
  if (view.errors?.length) out.push(`Roadmap errors: ${view.errors.map(e => `${e.code} ${e.message}`).join('; ')}`)
  return out.join('\n') || 'The roadmap has no milestones.'
}

export function activityText(view, activityOf) {
  const out = []
  const walk = (node, depth, taskId) => {
    if (!node) return
    const model = `${node.model ?? 'default'}${node.effort ? `/${node.effort}` : ''}`
    out.push(`${'  '.repeat(depth)}${[depth === 0 ? taskId : null, node.sessionId, node.name, model, node.state].filter(Boolean).join(' ')}`)
    for (const child of node.children ?? []) walk(child, depth + 1, taskId)
  }
  for (const m of view.milestones) for (const t of m.tasks) if (CLAIMED.has(t.status) && t.claim) walk(activityOf(t.claim.sessionId), 0, t.id)
  return out.join('\n') || 'No agent is working on a task.'
}

export function agentsText(agents) {
  if (agents.length === 0) return 'No project agents in .agent/agents.'
  return agents.map(a => (a.error
    ? `${a.name} — invalid: ${a.error}`
    : `${a.name} — ${a.description} — ${a.route ? `${a.route.provider}/${a.route.model}` : a.model?.kind === 'default' ? 'DSH default' : 'not assigned'} — ${a.status}${a.reason ? `: ${a.reason}` : ''}`)).join('\n')
}

/** Every session id in the activity trees of the project's claimed tasks. */
export function supervisable(view, activityOf) {
  const ids = new Set()
  const walk = (node) => { if (!node) return; ids.add(node.sessionId); for (const c of node.children ?? []) walk(c) }
  for (const m of view.milestones) for (const t of m.tasks) if (CLAIMED.has(t.status) && t.claim) walk(activityOf(t.claim.sessionId))
  return ids
}
