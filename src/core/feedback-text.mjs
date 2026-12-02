/**
 * Text of the `system` release recorded right after a `feedback` that could
 * not be delivered (SPEC §7 step 3). It names the failure so the board shows
 * why the task returned to `todo`, and quotes the feedback so the text is
 * still in the timeline even if the ledger cap later trims the feedback event.
 * @param {string} text the undeliverable feedback
 * @param {string} code delivery failure code
 */
export function undeliverableMarker(text, code) {
  return `feedback undeliverable: ${code} (feedback text kept: ${JSON.stringify(text)})`
}

/**
 * The feedback text carried by an undeliverable marker.
 * @param {string} marker @returns {string|null}
 */
export function markedFeedback(marker) {
  const match = /^feedback undeliverable: [^(]*\(feedback text kept: ([\s\S]*)\)$/.exec(String(marker ?? ''))
  if (match === null) return null
  try {
    const text = JSON.parse(match[1])
    return typeof text === 'string' ? text : null
  } catch {
    return null
  }
}

/**
 * Text of the SPEC §7 follow-up message delivered to a claimant session.
 * @param {{ id: string, title: string }} task @param {string} text human feedback
 * @returns {string}
 */
export function feedbackMessage(task, text) {
  return `[Roadmap review] Feedback on ${task.id} "${task.title}":\n${text}\nAddress it, then call roadmap_submit again.`
}

/**
 * Text of the follow-up message delivered to the claimant when a human approves its task.
 * @param {{ id: string, title: string }} task
 * @param {{ base: string, commit: string, notes?: string[] }} [merged] the merge, when the board merged the branch
 * @returns {string}
 */
export function approvalMessage(task, merged) {
  const head = `[Roadmap review] Approved ${task.id} "${task.title}": the task is done and your claim is released. Do not change this task further.`
  if (merged === undefined || merged === null) return head
  return [head, `Merged into ${merged.base} as ${String(merged.commit).slice(0, 7)}.`, ...(merged.notes ?? [])].join('\n')
}

/**
 * Every feedback text recorded on one task, oldest first, including texts that
 * a failed delivery carried onto its system release (SPEC §7 step 3: the next
 * claimant receives them). Unknown text shapes are skipped, never thrown on.
 * @param {{ events?: Array<{ kind?: string, actor?: string, text?: string }> } | undefined} state
 * @param {{ kind?: string, text?: string }} [precedingEvent]
 * @returns {string[]}
 */
export function collectFeedback(state, precedingEvent) {
  /** @type {string[]} */
  const out = []
  const events = Array.isArray(state?.events) ? state.events : []
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (event?.kind === 'feedback' && typeof event.text === 'string' && event.text.trim()) out.push(event.text)
    if (event?.kind !== 'release' || event.actor !== 'system') continue
    const carried = markedFeedback(event.text)
    if (carried === null || !carried.trim()) continue
    // The marker follows its own feedback event, which already listed the
    // text (the undo-safe copy): list it only when that event is gone.
    const previous = i === 0 ? precedingEvent : events[i - 1]
    const alreadyListed = previous?.kind === 'feedback' && previous.text === carried
    if (!alreadyListed) out.push(carried)
  }
  return out
}
