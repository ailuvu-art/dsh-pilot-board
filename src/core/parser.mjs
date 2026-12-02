/**
 * ROADMAP.md parser (SPEC §4) and task index helper.
 *
 * The parser is deliberately forgiving: content that does not follow the
 * documented rules is ignored instead of throwing, and structural problems are
 * reported through the returned `errors` array so the board can keep rendering.
 *
 * @typedef {object} ParseError
 * @property {'duplicate-id'|'task-outside-milestone'|'unknown-dependency'|'dependency-cycle'|'legacy-id'} code
 * @property {string} message
 * @property {number} [line] 1-based line in the source text
 * @property {string} [id] the repeated id (`duplicate-id` only)
 *
 * @typedef {object} ParsedTask
 * @property {string} id
 * @property {string} title
 * @property {string} description
 * @property {string|null} doneWhen
 * @property {string[]} depends
 * @property {number} line
 *
 * @typedef {object} ParsedMilestone
 * @property {string} id
 * @property {string} title
 * @property {string} description
 * @property {number} line
 * @property {ParsedTask[]} tasks
 * @property {{ date: string, reason: string, line: number }|null} dropped
 *
 * @typedef {object} FeedbackMarker
 * @property {string} feedbackId id inside `<!-- roadmap-feedback:<id> -->`
 * @property {string|null} milestoneId milestone the marker sits in, or null
 * @property {string|null} taskId task the marker sits in, or null (milestone text, duplicate heading, outside)
 * @property {string} [duplicateTaskId] set when the marker sits under a duplicate heading of this task id
 * @property {number} line 1-based line in the source text
 *
 * @typedef {object} ParsedRoadmap
 * @property {string|null} title
 * @property {ParsedMilestone[]} milestones
 * @property {ParseError[]} errors
 * @property {FeedbackMarker[]} feedbackMarkers milestone feedback markers, in source order
 */

/** Placeholder values accepted for `Depends:` (SPEC §4). */
const DEPENDENCY_PLACEHOLDERS = new Set(['—', '–', '-', 'none'])

/** `## M1: Title` — the milestone id is `M` plus digits. */
export const MILESTONE_HEADING = /^(M\d+)\s*:\s*(.*)$/

/** `### M1.2: Title` — the task id is `<milestone id>.<digits>`. */
export const TASK_HEADING = /^(M\d+\.\d+)\s*:\s*(.*)$/

/** Old `P` headings (before the Milestone/Task rename). */
export const LEGACY_MILESTONE_HEADING = /^P\d+\s*:/
export const LEGACY_TASK_HEADING = /^P\d+\.\d+\s*:/

/**
 * A milestone feedback marker on its own line (≤ 3 leading spaces): links a
 * published follow-up task to its feedback item. Never shown as content.
 */
export const FEEDBACK_MARKER = /^ {0,3}<!--[ \t]*roadmap-feedback:([A-Za-z0-9_][A-Za-z0-9_.-]*)[ \t]*-->[ \t]*$/

/** `<!-- roadmap-dropped: YYYY-MM-DD | reason -->` under a milestone heading: the milestone is dropped (spec 2026-12-01-master-agent §4). */
export const DROPPED_MARKER = /^ {0,3}<!--[ \t]*roadmap-dropped:[ \t]*(\d{4}-\d{2}-\d{2})[ \t]*\|[ \t]*(\S(?:.*?\S)?)[ \t]*-->[ \t]*$/

/** Any ATX heading; recognized with at most 3 leading spaces (CommonMark). */
export const ATX_HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/

/** Fenced code block opener/closer; `rest` is the info string or trailing text. */
export const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/

/**
 * Metadata bullets. The label may be plain (`- Depends: x`) or wrapped in
 * emphasis (`- **Depends:** x` closes after the colon, `- **Depends**: x`
 * closes before it). Only the label is normalized, so a value that contains or
 * starts with `**`/`__` is captured verbatim from the source line.
 *
 * Each pattern's second capture group is the raw value.
 */
export const META_BOLD_COLON = /^[ \t]*[-*+][ \t]+(?:\*\*|__)[ \t]*(done when|depends)[ \t]*:[ \t]*(?:\*\*|__)[ \t]*(.*)$/i
export const META_BOLD_LABEL = /^[ \t]*[-*+][ \t]+(?:\*\*|__)[ \t]*(done when|depends)[ \t]*(?:\*\*|__)[ \t]*:[ \t]*(.*)$/i
export const META_BULLET = /^[ \t]*[-*+][ \t]+(done when|depends)[ \t]*(?:\*\*|__)?[ \t]*:[ \t]*(.*)$/i

/**
 * Normalize line endings and a leading BOM so all line numbers stay 1-based.
 * @param {string} text
 * @returns {string}
 */
export function normalizeText(text) {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

/**
 * Strip an optional ATX closing sequence (`## Title ##`) and surrounding space.
 * @param {string} raw
 * @returns {string}
 */
export function cleanHeadingText(raw) {
  return raw.replace(/\s+#+\s*$/, '').trim()
}

/**
 * Number of leading columns before the first non-space character, with tab
 * stops every 4 columns (CommonMark): a leading tab therefore counts as 4.
 * @param {string} line
 * @returns {number} columns
 */
export function leadingIndent(line) {
  let columns = 0
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === ' ') columns += 1
    else if (ch === '\t') columns += 4 - (columns % 4)
    else break
  }
  return columns
}

/** A block only starts an ATX heading or a metadata bullet with ≤ 3 leading spaces. */
const startsBlock = (line) => leadingIndent(line) <= 3

/**
 * An indented code block line: tab- or 4+-space-indented and not blank.
 * @param {string} line
 */
export const isIndentedCode = (line) => line.trim() !== '' && !startsBlock(line)

/**
 * Match a metadata bullet. The label may be plain (`Done when:`) or wrapped in
 * bold (`**Done when:**`); the value is taken verbatim from the source line.
 * @param {string} line
 * @returns {{ label: 'done when' | 'depends', value: string } | null}
 */
export function matchMetaBullet(line) {
  for (const pattern of [META_BOLD_COLON, META_BOLD_LABEL, META_BULLET]) {
    const match = pattern.exec(line)
    if (match) {
      return { label: /** @type {'done when' | 'depends'} */ (match[1].toLowerCase()), value: match[2] }
    }
  }
  return null
}

/**
 * Parse a `Depends:` value into task ids. Accepts `,` and/or whitespace
 * separators, backticks around ids, and the documented placeholders.
 * @param {string} value
 * @returns {string[]}
 */
function parseDepends(value) {
  /** @type {string[]} */
  const ids = []
  for (const raw of value.split(/[\s,]+/)) {
    const token = raw
      .replace(/^[*_`]+/, '')
      .replace(/[*_`.,;:]+$/, '')
      .trim()
    if (!token) continue
    if (DEPENDENCY_PLACEHOLDERS.has(token.toLowerCase())) continue
    if (!ids.includes(token)) ids.push(token)
  }
  return ids
}

/**
 * Join collected Markdown lines, drop leading/trailing blank lines, and strip
 * trailing whitespace per line while keeping internal blank lines.
 * @param {string[]} lines
 * @returns {string}
 */
export function finalizeDescription(lines) {
  const out = lines.map((line) => line.replace(/\s+$/, ''))
  while (out.length > 0 && out[0].trim() === '') out.shift()
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop()
  return out.join('\n')
}

/**
 * Canonical key for a dependency cycle, independent of the starting node.
 * @param {string[]} members cycle members without the repeated closing id
 * @returns {string}
 */
function cycleKey(members) {
  if (members.length === 0) return ''
  let first = 0
  for (let i = 1; i < members.length; i += 1) {
    if (members[i] < members[first]) first = i
  }
  return [...members.slice(first), ...members.slice(0, first)].join('>')
}

/**
 * Report one `dependency-cycle` error per distinct cycle reachable from the
 * graph. Unknown dependencies are ignored here (they are reported separately).
 * @param {Map<string, {id: string, depends: string[], line: number}>} byId
 * @param {ParseError[]} errors
 */
function detectCycles(byId, errors) {
  /** @type {Map<string, 1|2>} 1 = on the current path, 2 = fully visited */
  const color = new Map()
  /** @type {string[]} */
  const path = []
  /** @type {{ id: string, deps: string[], index: number }[]} */
  const frames = []
  const reported = new Set()

  for (const root of byId.keys()) {
    if (color.has(root)) continue
    color.set(root, 1)
    path.push(root)
    frames.push({ id: root, deps: byId.get(root).depends, index: 0 })

    while (frames.length > 0) {
      const frame = frames[frames.length - 1]
      if (frame.index >= frame.deps.length) {
        color.set(frame.id, 2)
        frames.pop()
        path.pop()
        continue
      }

      const dep = frame.deps[frame.index]
      frame.index += 1
      if (!byId.has(dep)) continue

      const state = color.get(dep)
      if (state === 1) {
        const start = path.indexOf(dep)
        if (start === -1) continue
        const members = path.slice(start)
        const key = cycleKey(members)
        if (reported.has(key)) continue
        reported.add(key)
        const cycle = [...members, dep]
        errors.push({
          code: 'dependency-cycle',
          message: `Dependency cycle: ${cycle.join(' → ')}`,
          line: byId.get(frame.id).line,
        })
      } else if (state === undefined) {
        color.set(dep, 1)
        path.push(dep)
        frames.push({ id: dep, deps: byId.get(dep).depends, index: 0 })
      }
    }
  }
}

/**
 * Parse `ROADMAP.md` content into milestones, tasks, and validation errors.
 *
 * Never throws: non-string input returns an empty roadmap; malformed headings,
 * stray content, and unknown structures are ignored or reported in `errors`.
 *
 * @param {string} text ROADMAP.md content
 * @returns {ParsedRoadmap}
 */
export function parseRoadmap(text) {
  /** @type {ParsedRoadmap} */
  const empty = { title: null, milestones: [], errors: [], feedbackMarkers: [] }
  if (typeof text !== 'string') return empty

  const lines = normalizeText(text).split('\n')
  /** @type {ParseError[]} */
  const errors = []
  /** @type {FeedbackMarker[]} */
  const feedbackMarkers = []

  /** @type {{ id: string, title: string, line: number, lines: string[], tasks: { id: string, title: string, line: number, lines: string[], doneWhen: string|null, doneWhenSeen: boolean, depends: string[], dependsLine: number|null }[], dropped: { date: string, reason: string, line: number }|null }[]} */
  const milestones = []
  /** @type {Map<string, (typeof milestones)[number]>} */
  const milestoneById = new Map()
  /** Milestone and task ids share one namespace so a milestone cannot reuse a task id. */
  const seenIds = new Set()

  let title = null
  let titleSeen = false
  /** @type {(typeof milestones)[number] | null} */
  let currentMilestone = null
  /** @type {{ kind: 'milestone', node: (typeof milestones)[number] } | { kind: 'task', node: (typeof milestones)[number]['tasks'][number] } | null} */
  let target = null
  /** @type {{ ch: string, len: number } | null} */
  let fence = null
  /** Whether the previous source line was blank (or this is the first line). */
  let prevBlank = true
  /**
   * The `Done when:` bullet the previous line belonged to: a non-blank line
   * indented past its marker continues the criteria (a list item paragraph).
   * @type {{ node: { doneWhen: string|null }, minIndent: number } | null}
   */
  let continuation = null
  /** Id of the duplicate task heading whose (ignored) content follows, if any. */
  let duplicateHeading = null

  /** @param {string} line */
  const addContent = (line) => {
    if (target?.kind === 'task') target.node.lines.push(line)
    else if (target?.kind === 'milestone') target.node.lines.push(line)
  }

  /** Schedule description lines of a duplicate milestone after the original ones. */
  const appendMilestoneSeparator = (milestone) => {
    const last = milestone.lines[milestone.lines.length - 1]
    if (milestone.lines.length > 0 && last !== undefined && last.trim() !== '') milestone.lines.push('')
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const lineNo = i + 1
    const continuing = continuation
    continuation = null

    if (fence) {
      const close = CODE_FENCE.exec(line)
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len && close[2].trim() === '') {
        fence = null
      }
      addContent(line)
      continue
    }

    const fenceStart = CODE_FENCE.exec(line)
    if (fenceStart) {
      fence = { ch: fenceStart[1][0], len: fenceStart[1].length }
      addContent(line)
      continue
    }

    // CommonMark indented code: a tab- or 4+-space-indented line is literal
    // text. After a blank line (or at the start of the block) an indented run
    // is a code block, so its `###` headings and `- Depends:` bullets are
    // description content, not structure.
    const indented = isIndentedCode(line)
    const indentedCode = indented && prevBlank
    prevBlank = line.trim() === ''

    if (indentedCode) {
      addContent(line)
      continue
    }

    const marker = indented ? null : FEEDBACK_MARKER.exec(line)
    if (marker) {
      feedbackMarkers.push({
        feedbackId: marker[1],
        milestoneId: currentMilestone?.id ?? null,
        taskId: target?.kind === 'task' ? target.node.id : null,
        ...(duplicateHeading !== null && target === null ? { duplicateTaskId: duplicateHeading } : {}),
        line: lineNo,
      })
      continue
    }

    const drop = indented ? null : DROPPED_MARKER.exec(line)
    if (drop) {
      if (target?.kind === 'milestone' && target.node.dropped === null) target.node.dropped = { date: drop[1], reason: drop[2], line: lineNo }
      continue
    }

    const heading = indented ? null : ATX_HEADING.exec(line)
    if (indented || !heading) {
      const meta = indented ? null : target?.kind === 'task' ? matchMetaBullet(line) : null
      if (!meta && continuing && line.trim() !== '' && leadingIndent(line) >= continuing.minIndent) {
        const text = line.trim()
        continuing.node.doneWhen = continuing.node.doneWhen === null ? text : `${continuing.node.doneWhen}\n${text}`
        continuation = continuing
        continue
      }
      if (meta) {
        const value = meta.value.trim()
        if (meta.label === 'done when') {
          if (!target.node.doneWhenSeen) {
            target.node.doneWhenSeen = true
            target.node.doneWhen = value || null
            continuation = { node: target.node, minIndent: leadingIndent(line) + 2 }
          }
        } else {
          if (target.node.dependsLine === null) target.node.dependsLine = lineNo
          for (const dep of parseDepends(value)) {
            if (!target.node.depends.includes(dep)) target.node.depends.push(dep)
          }
        }
        continue
      }
      addContent(line)
      continue
    }

    const level = heading[1].length
    const headingText = cleanHeadingText(heading[2])
    // A structural heading ends the content of an earlier duplicate task heading.
    if (level <= 2 || (level === 3 && (TASK_HEADING.test(headingText) || LEGACY_TASK_HEADING.test(headingText)))) duplicateHeading = null

    if (level === 1) {
      if (!titleSeen) {
        titleSeen = true
        const stripped = headingText.replace(/^roadmap\s*:\s*/i, '').trim()
        title = stripped || null
      }
      currentMilestone = null
      target = null
      continue
    }

    if (level === 2) {
      target = null
      const milestoneHeading = MILESTONE_HEADING.exec(headingText)
      if (!milestoneHeading) {
        // A non-milestone level-2 heading closes the current milestone; its content is
        // outside the format and is ignored.
        if (LEGACY_MILESTONE_HEADING.test(headingText)) {
          errors.push({ code: 'legacy-id', message: `Milestone heading "${headingText}" uses an old P-id; use M-ids such as "M1: Title".`, line: lineNo })
        }
        currentMilestone = null
        continue
      }
      const id = milestoneHeading[1]
      const milestoneTitle = milestoneHeading[2].trim()

      if (seenIds.has(id)) {
        errors.push({ code: 'duplicate-id', message: `Duplicate milestone id ${id}.`, line: lineNo, id })
        const existing = milestoneById.get(id)
        if (existing) {
          appendMilestoneSeparator(existing)
          currentMilestone = existing
          target = { kind: 'milestone', node: existing }
        }
        continue
      }

      const milestone = { id, title: milestoneTitle, line: lineNo, lines: [], tasks: [], dropped: null }
      seenIds.add(id)
      milestones.push(milestone)
      milestoneById.set(id, milestone)
      currentMilestone = milestone
      target = { kind: 'milestone', node: milestone }
      continue
    }

    if (level === 3) {
      const taskHeading = TASK_HEADING.exec(headingText)
      if (!taskHeading) {
        if (LEGACY_TASK_HEADING.test(headingText)) {
          errors.push({ code: 'legacy-id', message: `Task heading "${headingText}" uses an old P-id; use M-ids such as "M1.1: Title".`, line: lineNo })
          target = null
          continue
        }
        // A descriptive subheading stays part of the surrounding description.
        addContent(line)
        continue
      }
      const id = taskHeading[1]
      const taskTitle = taskHeading[2].trim()
      target = null

      if (seenIds.has(id)) {
        errors.push({ code: 'duplicate-id', message: `Duplicate task id ${id}.`, line: lineNo, id })
        duplicateHeading = id
        continue
      }

      if (!currentMilestone) {
        errors.push({
          code: 'task-outside-milestone',
          message: `Task ${id} does not appear under a milestone heading.`,
          line: lineNo,
        })
        continue
      }

      if (!id.startsWith(`${currentMilestone.id}.`)) {
        errors.push({
          code: 'task-outside-milestone',
          message: `Task ${id} does not belong to milestone ${currentMilestone.id}.`,
          line: lineNo,
        })
        // Keep the task under the milestone it physically sits in so its content
        // stays readable; the error explains the mismatch.
      }

      const task = {
        id,
        title: taskTitle,
        line: lineNo,
        lines: [],
        doneWhen: null,
        doneWhenSeen: false,
        depends: [],
        dependsLine: /** @type {number|null} */ (null),
      }
      currentMilestone.tasks.push(task)
      seenIds.add(id)
      target = { kind: 'task', node: task }
      continue
    }

    // Level 4-6 headings are ordinary description content.
    addContent(line)
  }

  /** @type {Map<string, (typeof milestones)[number]['tasks'][number]>} */
  const byId = new Map()
  for (const milestone of milestones) {
    for (const task of milestone.tasks) {
      if (!byId.has(task.id)) byId.set(task.id, task)
    }
  }

  for (const task of byId.values()) {
    for (const dep of task.depends) {
      if (!byId.has(dep)) {
        errors.push({
          code: 'unknown-dependency',
          message: `Task ${task.id} depends on unknown task ${dep}.`,
          line: task.dependsLine ?? task.line,
        })
      }
    }
  }

  detectCycles(byId, errors)

  errors.sort((a, b) => (a.line ?? Number.MAX_SAFE_INTEGER) - (b.line ?? Number.MAX_SAFE_INTEGER))

  return {
    title,
    milestones: milestones.map((milestone) => ({
      id: milestone.id,
      title: milestone.title,
      description: finalizeDescription(milestone.lines),
      line: milestone.line,
      dropped: milestone.dropped,
      tasks: milestone.tasks.map((task) => ({
        id: task.id,
        title: task.title,
        description: finalizeDescription(task.lines),
        doneWhen: task.doneWhen,
        depends: task.depends,
        line: task.line,
      })),
    })),
    errors,
    feedbackMarkers,
  }
}

/**
 * Index every parsed task by id, adding the id of its enclosing milestone.
 * Defensive: a malformed `parsed` value yields an empty Map.
 *
 * @param {ParsedRoadmap} parsed result of {@link parseRoadmap}
 * @returns {Map<string, ParsedTask & { milestoneId: string }>}
 */
export function taskIndex(parsed) {
  /** @type {Map<string, ParsedTask & { milestoneId: string }>} */
  const index = new Map()
  const milestones = Array.isArray(parsed?.milestones) ? parsed.milestones : []
  for (const milestone of milestones) {
    if (!milestone || typeof milestone.id !== 'string' || !Array.isArray(milestone.tasks)) continue
    for (const task of milestone.tasks) {
      if (!task || typeof task.id !== 'string') continue
      index.set(task.id, { ...task, milestoneId: milestone.id })
    }
  }
  return index
}
