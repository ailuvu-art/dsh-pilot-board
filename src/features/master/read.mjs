/** Plain-text answers for the read tools (spec §3). Pure over their inputs. */
const CLAIMED = new Set(['in_progress', 'blocked', 'review'])

const clip = (text, max = 200) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
const oneLine = text => String(text ?? '').replace(/\s+/g, ' ').trim()

/** A question the human has not answered yet (no reply, or a reply that failed to send). */
export const waiting = q => q.reply === null || q.reply === undefined || q.reply.status === 'failed'

export function statusText(view, questions = []) {
  const out = []
  const live = view.milestones.filter(m => !m.dropped)
  const flagsOf = t => [t.status, t.claim ? `session ${t.claim.sessionId}` : null, t.needsHumanInput ? 'needs your input' : null, t.blockerReason ? `blocked: ${t.blockerReason}` : null].filter(Boolean)
  for (const m of live) {
    out.push(`${m.id} ${m.title} — ${m.progress.done}/${m.progress.total} done`)
    for (const t of m.tasks) out.push(`  ${t.id} ${t.title} — ${flagsOf(t).join(', ')}`)
  }
  for (const m of view.milestones.filter(m => m.dropped)) {
    out.push(`Dropped: ${m.id} ${m.title} — ${m.dropped.date}: ${m.dropped.reason}`)
    // Running work keeps its status in a dropped milestone.
    for (const t of m.tasks) if (t.status !== 'dropped') out.push(`  ${t.id} ${t.title} — ${flagsOf(t).join(', ')}`)
  }
  const open = questions.filter(waiting)
  const needing = view.milestones.flatMap(m => m.tasks).filter(t => t.needsHumanInput && !open.some(q => q.taskId === t.id))
  if (open.length > 0 || needing.length > 0) {
    out.push('Waiting for you:')
    for (const q of open) out.push(`  ${q.taskId} question ${String(q.id).slice(0, 8)}: ${clip(oneLine(q.text))}`)
    for (const t of needing) out.push(`  ${t.id} blocked, needs your input${t.blockerReason ? `: ${clip(oneLine(t.blockerReason))}` : ''}`)
  }
  if (view.errors?.length) out.push(`Roadmap errors: ${view.errors.map(e => `${e.code} ${e.message}`).join('; ')}`)
  return out.join('\n') || 'The roadmap has no milestones.'
}

export function activityText(view, activityOf) {
  const out = []
  const walk = (node, depth, taskId) => {
    if (!node) return
    const model = `${node.provider ? `${node.provider}/` : ''}${node.model ?? 'model?'}${node.effort ? `/${node.effort}` : ''}`
    const preset = node.preset ? `preset ${node.preset}` : null
    out.push(`${'  '.repeat(depth)}${[depth === 0 ? taskId : null, node.sessionId, node.name, preset, model, node.state].filter(Boolean).join(' ')}`)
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
