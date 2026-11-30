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
