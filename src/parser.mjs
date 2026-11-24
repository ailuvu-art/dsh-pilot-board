/**
 * ROADMAP.md parser (SPEC §4) and plan index helper.
 *
 * The parser is deliberately forgiving: content that does not follow the
 * documented rules is ignored instead of throwing, and structural problems are
 * reported through the returned `errors` array so the board can keep rendering.
 *
 * @typedef {object} ParseError
 * @property {'duplicate-id'|'plan-outside-phase'|'unknown-dependency'|'dependency-cycle'} code
 * @property {string} message
 * @property {number} [line] 1-based line in the source text
 *
 * @typedef {object} ParsedPlan
 * @property {string} id
 * @property {string} title
 * @property {string} description
 * @property {string|null} doneWhen
 * @property {string[]} depends
 * @property {number} line
 *
 * @typedef {object} ParsedPhase
 * @property {string} id
 * @property {string} title
 * @property {string} description
 * @property {number} line
 * @property {ParsedPlan[]} plans
 *
 * @typedef {object} ParsedRoadmap
 * @property {string|null} title
 * @property {ParsedPhase[]} phases
 * @property {ParseError[]} errors
 */

/** Placeholder values accepted for `Depends:` (SPEC §4). */
const DEPENDENCY_PLACEHOLDERS = new Set(['—', '–', '-', 'none'])

/** `## P1: Title` — the phase id is `P` plus digits. */
const PHASE_HEADING = /^(P\d+)\s*:\s*(.*)$/

/** `### P1.2: Title` — the plan id is `<phase id>.<digits>`. */
const PLAN_HEADING = /^(P\d+\.\d+)\s*:\s*(.*)$/

/** Any ATX heading; recognized with at most 3 leading spaces (CommonMark). */
const ATX_HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/

/** Fenced code block opener/closer; `rest` is the info string or trailing text. */
const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/

/**
 * Metadata bullets. The label may be plain (`- Depends: x`) or wrapped in
 * emphasis (`- **Depends:** x` closes after the colon, `- **Depends**: x`
 * closes before it). Only the label is normalized, so a value that contains or
 * starts with `**`/`__` is captured verbatim from the source line.
 *
 * Each pattern's second capture group is the raw value.
 */
const META_BOLD_COLON = /^[ \t]*[-*+][ \t]+(?:\*\*|__)[ \t]*(done when|depends)[ \t]*:[ \t]*(?:\*\*|__)[ \t]*(.*)$/i
const META_BOLD_LABEL = /^[ \t]*[-*+][ \t]+(?:\*\*|__)[ \t]*(done when|depends)[ \t]*(?:\*\*|__)[ \t]*:[ \t]*(.*)$/i
const META_BULLET = /^[ \t]*[-*+][ \t]+(done when|depends)[ \t]*(?:\*\*|__)?[ \t]*:[ \t]*(.*)$/i

/**
 * Normalize line endings and a leading BOM so all line numbers stay 1-based.
 * @param {string} text
 * @returns {string}
 */
function normalizeText(text) {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

/**
 * Strip an optional ATX closing sequence (`## Title ##`) and surrounding space.
 * @param {string} raw
 * @returns {string}
 */
function cleanHeadingText(raw) {
  return raw.replace(/\s+#+\s*$/, '').trim()
}

/**
 * Number of leading columns before the first non-space character, with tab
 * stops every 4 columns (CommonMark): a leading tab therefore counts as 4.
 * @param {string} line
 * @returns {number} columns
 */
function leadingIndent(line) {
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
const isIndentedCode = (line) => line.trim() !== '' && !startsBlock(line)

/**
 * Match a metadata bullet. The label may be plain (`Done when:`) or wrapped in
 * bold (`**Done when:**`); the value is taken verbatim from the source line.
 * @param {string} line
 * @returns {{ label: 'done when' | 'depends', value: string } | null}
 */
function matchMetaBullet(line) {
  for (const pattern of [META_BOLD_COLON, META_BOLD_LABEL, META_BULLET]) {
    const match = pattern.exec(line)
    if (match) {
      return { label: /** @type {'done when' | 'depends'} */ (match[1].toLowerCase()), value: match[2] }
    }
  }
  return null
}

/**
 * Parse a `Depends:` value into plan ids. Accepts `,` and/or whitespace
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
function finalizeDescription(lines) {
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
 * Parse `ROADMAP.md` content into phases, plans, and validation errors.
 *
 * Never throws: non-string input returns an empty roadmap; malformed headings,
 * stray content, and unknown structures are ignored or reported in `errors`.
 *
 * @param {string} text ROADMAP.md content
 * @returns {ParsedRoadmap}
 */
export function parseRoadmap(text) {
  /** @type {ParsedRoadmap} */
  const empty = { title: null, phases: [], errors: [] }
  if (typeof text !== 'string') return empty

  const lines = normalizeText(text).split('\n')
  /** @type {ParseError[]} */
  const errors = []

  /** @type {{ id: string, title: string, line: number, lines: string[], plans: { id: string, title: string, line: number, lines: string[], doneWhen: string|null, doneWhenSeen: boolean, depends: string[], dependsLine: number|null }[] }[]} */
  const phases = []
  /** @type {Map<string, (typeof phases)[number]>} */
  const phaseById = new Map()
  /** Phase and plan ids share one namespace so a phase cannot reuse a plan id. */
  const seenIds = new Set()

  let title = null
  let titleSeen = false
  /** @type {(typeof phases)[number] | null} */
  let currentPhase = null
  /** @type {{ kind: 'phase', node: (typeof phases)[number] } | { kind: 'plan', node: (typeof phases)[number]['plans'][number] } | null} */
  let target = null
  /** @type {{ ch: string, len: number } | null} */
  let fence = null
  /** Whether the previous source line was blank (or this is the first line). */
  let prevBlank = true

  /** @param {string} line */
  const addContent = (line) => {
    if (target?.kind === 'plan') target.node.lines.push(line)
    else if (target?.kind === 'phase') target.node.lines.push(line)
  }

  /** Schedule description lines of a duplicate phase after the original ones. */
  const appendPhaseSeparator = (phase) => {
    const last = phase.lines[phase.lines.length - 1]
    if (phase.lines.length > 0 && last !== undefined && last.trim() !== '') phase.lines.push('')
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const lineNo = i + 1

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

    const heading = indented ? null : ATX_HEADING.exec(line)
    if (indented || !heading) {
      const meta = indented ? null : target?.kind === 'plan' ? matchMetaBullet(line) : null
      if (meta) {
        const value = meta.value.trim()
        if (meta.label === 'done when') {
          if (!target.node.doneWhenSeen) {
            target.node.doneWhenSeen = true
            target.node.doneWhen = value || null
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

    if (level === 1) {
      if (!titleSeen) {
        titleSeen = true
        const stripped = headingText.replace(/^roadmap\s*:\s*/i, '').trim()
        title = stripped || null
      }
      currentPhase = null
      target = null
      continue
    }

    if (level === 2) {
      target = null
      const phaseHeading = PHASE_HEADING.exec(headingText)
      if (!phaseHeading) {
        // A non-phase level-2 heading closes the current phase; its content is
        // outside the format and is ignored.
        currentPhase = null
        continue
      }
      const id = phaseHeading[1]
      const phaseTitle = phaseHeading[2].trim()

      if (seenIds.has(id)) {
        errors.push({ code: 'duplicate-id', message: `Duplicate phase id ${id}.`, line: lineNo })
        const existing = phaseById.get(id)
        if (existing) {
          appendPhaseSeparator(existing)
          currentPhase = existing
          target = { kind: 'phase', node: existing }
        }
        continue
      }

      const phase = { id, title: phaseTitle, line: lineNo, lines: [], plans: [] }
      seenIds.add(id)
      phases.push(phase)
      phaseById.set(id, phase)
      currentPhase = phase
      target = { kind: 'phase', node: phase }
      continue
    }

    if (level === 3) {
      const planHeading = PLAN_HEADING.exec(headingText)
      if (!planHeading) {
        // A descriptive subheading stays part of the surrounding description.
        addContent(line)
        continue
      }
      const id = planHeading[1]
      const planTitle = planHeading[2].trim()
      target = null

      if (seenIds.has(id)) {
        errors.push({ code: 'duplicate-id', message: `Duplicate plan id ${id}.`, line: lineNo })
        continue
      }

      if (!currentPhase) {
        errors.push({
          code: 'plan-outside-phase',
          message: `Plan ${id} does not appear under a phase heading.`,
          line: lineNo,
        })
        continue
      }

      if (!id.startsWith(`${currentPhase.id}.`)) {
        errors.push({
          code: 'plan-outside-phase',
          message: `Plan ${id} does not belong to phase ${currentPhase.id}.`,
          line: lineNo,
        })
        // Keep the plan under the phase it physically sits in so its content
        // stays readable; the error explains the mismatch.
      }

      const plan = {
        id,
        title: planTitle,
        line: lineNo,
        lines: [],
        doneWhen: null,
        doneWhenSeen: false,
        depends: [],
        dependsLine: /** @type {number|null} */ (null),
      }
      currentPhase.plans.push(plan)
      seenIds.add(id)
      target = { kind: 'plan', node: plan }
      continue
    }

    // Level 4-6 headings are ordinary description content.
    addContent(line)
  }

  /** @type {Map<string, (typeof phases)[number]['plans'][number]>} */
  const byId = new Map()
  for (const phase of phases) {
    for (const plan of phase.plans) {
      if (!byId.has(plan.id)) byId.set(plan.id, plan)
    }
  }

  for (const plan of byId.values()) {
    for (const dep of plan.depends) {
      if (!byId.has(dep)) {
        errors.push({
          code: 'unknown-dependency',
          message: `Plan ${plan.id} depends on unknown plan ${dep}.`,
          line: plan.dependsLine ?? plan.line,
        })
      }
    }
  }

  detectCycles(byId, errors)

  errors.sort((a, b) => (a.line ?? Number.MAX_SAFE_INTEGER) - (b.line ?? Number.MAX_SAFE_INTEGER))

  return {
    title,
    phases: phases.map((phase) => ({
      id: phase.id,
      title: phase.title,
      description: finalizeDescription(phase.lines),
      line: phase.line,
      plans: phase.plans.map((plan) => ({
        id: plan.id,
        title: plan.title,
        description: finalizeDescription(plan.lines),
        doneWhen: plan.doneWhen,
        depends: plan.depends,
        line: plan.line,
      })),
    })),
    errors,
  }
}

/**
 * Index every parsed plan by id, adding the id of its enclosing phase.
 * Defensive: a malformed `parsed` value yields an empty Map.
 *
 * @param {ParsedRoadmap} parsed result of {@link parseRoadmap}
 * @returns {Map<string, ParsedPlan & { phaseId: string }>}
 */
export function planIndex(parsed) {
  /** @type {Map<string, ParsedPlan & { phaseId: string }>} */
  const index = new Map()
  const phases = Array.isArray(parsed?.phases) ? parsed.phases : []
  for (const phase of phases) {
    if (!phase || typeof phase.id !== 'string' || !Array.isArray(phase.plans)) continue
    for (const plan of phase.plans) {
      if (!plan || typeof plan.id !== 'string') continue
      index.set(plan.id, { ...plan, phaseId: phase.id })
    }
  }
  return index
}
