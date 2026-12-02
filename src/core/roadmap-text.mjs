/**
 * Free-text rules shared by the roadmap document model and its Markdown
 * export: canonical text normalization and the 'free text cannot forge
 * structure' scan (docs/features/roadmap-store.md §3.3). Pure, no I/O.
 */
import {
  ATX_HEADING, CODE_FENCE, DROPPED_MARKER, FEEDBACK_MARKER, LEGACY_TASK_HEADING, TASK_HEADING,
  cleanHeadingText, finalizeDescription, leadingIndent, matchMetaBullet,
} from './parser.mjs'

/** Free text the way the parser returns a description: CRLF → LF, trailing space and edge blank lines dropped. */
export function normalizeFreeText(value) {
  if (typeof value !== 'string') return ''
  return finalizeDescription(value.replace(/\r\n?/g, '\n').split('\n'))
}

/** Each line trimmed, blank lines removed; '' → null. */
export function normalizeDoneWhen(value) {
  if (typeof value !== 'string') return null
  const lines = value.split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean)
  return lines.length > 0 ? lines.join('\n') : null
}

/**
 * First line of free text that the Markdown format would read as structure
 * (§3.3 "free text cannot forge structure"), or null.
 * @param {string} text
 * @param {'title'|'preamble'|'description'} kind
 * @returns {{ line: number, reason: string } | null}
 */
export function forgedLine(text, kind) {
  if (typeof text !== 'string' || text === '') return null
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let fence = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const at = (reason) => ({ line: i + 1, reason })
    if (fence) {
      const close = CODE_FENCE.exec(line)
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len && close[2].trim() === '') fence = null
      continue
    }
    const open = CODE_FENCE.exec(line)
    if (open) {
      if (kind === 'title') continue
      fence = { ch: open[1][0], len: open[1].length, line: i + 1 }
      continue
    }
    if (leadingIndent(line) > 3) continue
    if (kind !== 'title' && (FEEDBACK_MARKER.test(line) || DROPPED_MARKER.test(line))) return at('a roadmap marker comment')
    const heading = ATX_HEADING.exec(line)
    if (heading) {
      if (kind !== 'description') return at('a Markdown heading')
      const level = heading[1].length
      const headingText = cleanHeadingText(heading[2])
      if (level <= 2) return at(`a level-${level} heading`)
      if (level === 3 && (TASK_HEADING.test(headingText) || LEGACY_TASK_HEADING.test(headingText))) return at('a task heading')
    }
    if (kind === 'description' && matchMetaBullet(line)) return at('a Done when / Depends bullet')
  }
  if (fence) return { line: fence.line, reason: 'an unclosed code fence' }
  return null
}

/** Reason a single doneWhen line cannot round-trip as a continuation, or null. */
export function forgedDoneWhenLine(line) {
  if (CODE_FENCE.test(line)) return 'a code fence'
  if (ATX_HEADING.test(line)) return 'a Markdown heading'
  if (matchMetaBullet(line)) return 'a Done when / Depends bullet'
  if (FEEDBACK_MARKER.test(line) || DROPPED_MARKER.test(line)) return 'a roadmap marker comment'
  return null
}
