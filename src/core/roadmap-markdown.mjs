/**
 * Lossless ROADMAP.md import and deterministic export for the stored roadmap
 * document (docs/features/roadmap-store.md §6). Pure, no I/O.
 */
import { RoadmapError } from './errors.mjs'
import {
  ATX_HEADING, CODE_FENCE, DROPPED_MARKER, FEEDBACK_MARKER, LEGACY_TASK_HEADING, MILESTONE_HEADING, TASK_HEADING,
  cleanHeadingText, finalizeDescription, isIndentedCode, matchMetaBullet, normalizeText, parseRoadmap,
} from './parser.mjs'
import { DOC_BYTES_MAX, normalizeDoc, validateDoc } from './roadmap-doc.mjs'

/**
 * Walk `text` with the parser's fence, indented-code, and heading rules and
 * list its structure plus every heading under which `parseRoadmap` discards
 * content (§6.1 item 2). `strayDroppedMarkers` lists dropped markers the
 * parser ignores (outside milestone scope, or a second one).
 * @param {string} text
 */
export function sourceInventory(text) {
  const lines = normalizeText(typeof text === 'string' ? text : '').split('\n')
  const inventory = {
    titleLine: null, preamble: '', milestones: [], tasks: [], lossHeadings: [],
    doneWhenBullets: [], feedbackMarkers: [], strayDroppedMarkers: [],
  }
  const preambleLines = []
  const milestoneById = new Map()
  const seen = new Set()
  let inPreamble = true
  let titleSeen = false
  let milestone = null
  /** @type {{ kind: 'milestone', node: { id: string, dropped: boolean } } | { kind: 'task', id: string } | null} */
  let target = null
  let fence = null
  let prevBlank = true

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const lineNo = i + 1
    const keep = () => { if (inPreamble) preambleLines.push(line) }
    const loss = (level, headingText) => inventory.lossHeadings.push({ level, text: headingText, line: lineNo })

    if (fence) {
      const close = CODE_FENCE.exec(line)
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len && close[2].trim() === '') fence = null
      keep()
      continue
    }
    const fenceStart = CODE_FENCE.exec(line)
    if (fenceStart) {
      fence = { ch: fenceStart[1][0], len: fenceStart[1].length }
      keep()
      continue
    }
    const indented = isIndentedCode(line)
    const indentedCode = indented && prevBlank
    prevBlank = line.trim() === ''
    if (indentedCode) { keep(); continue }

    const marker = indented ? null : FEEDBACK_MARKER.exec(line)
    if (marker) {
      inventory.feedbackMarkers.push({
        id: marker[1], taskId: target?.kind === 'task' ? target.id : null, milestoneId: milestone?.id ?? null, line: lineNo,
      })
      keep()
      continue
    }
    if (!indented && DROPPED_MARKER.test(line)) {
      if (target?.kind === 'milestone' && !target.node.dropped) target.node.dropped = true
      else inventory.strayDroppedMarkers.push({ line: lineNo })
      keep()
      continue
    }

    const heading = indented ? null : ATX_HEADING.exec(line)
    if (!heading) {
      if (!indented && target?.kind === 'task' && matchMetaBullet(line)?.label === 'done when') {
        inventory.doneWhenBullets.push({ taskId: target.id, line: lineNo })
      }
      keep()
      continue
    }

    const level = heading[1].length
    const headingText = cleanHeadingText(heading[2])
    if (level === 1) {
      // Only the first H1 before any milestone is the title; any other H1 drops what follows it.
      if (titleSeen || !inPreamble) { loss(level, headingText); keep() }
      if (!titleSeen) {
        titleSeen = true
        inventory.titleLine = lineNo
      }
      milestone = null
      target = null
      continue
    }
    if (level === 2) {
      target = null
      const match = MILESTONE_HEADING.exec(headingText)
      if (!match) {
        loss(level, headingText)
        keep()
        milestone = null
        continue
      }
      inPreamble = false
      const id = match[1]
      if (seen.has(id)) {
        const existing = milestoneById.get(id)
        if (existing) { milestone = existing; target = { kind: 'milestone', node: existing } }
        continue
      }
      const node = { id, dropped: false }
      seen.add(id)
      milestoneById.set(id, node)
      inventory.milestones.push({ id, line: lineNo })
      milestone = node
      target = { kind: 'milestone', node }
      continue
    }
    if (level === 3) {
      const match = TASK_HEADING.exec(headingText)
      if (!match) {
        if (LEGACY_TASK_HEADING.test(headingText)) {
          loss(level, headingText)
          target = null
        } else if (target === null) {
          loss(level, headingText)
        }
        keep()
        continue
      }
      const id = match[1]
      target = null
      if (seen.has(id) || !milestone) {
        loss(level, headingText)
        keep()
        continue
      }
      seen.add(id)
      inventory.tasks.push({ id, milestoneId: milestone.id, line: lineNo })
      target = { kind: 'task', id }
      continue
    }
    if (target === null) loss(level, headingText)
    keep()
  }
  inventory.preamble = finalizeDescription(preambleLines)
  return inventory
}

/**
 * Canonical Markdown of a document (§6.2): LF, ends in exactly one "\n".
 * @param {object} doc a normalized RoadmapDoc
 */
export function renderRoadmapMarkdown(doc) {
  const out = []
  const block = (line) => {
    if (out.length > 0) out.push('')
    out.push(line)
  }
  if (doc.title !== null && doc.title !== undefined) out.push(`# Roadmap: ${doc.title}`)
  if (doc.preamble) block(doc.preamble)
  for (const milestone of doc.milestones) {
    block(`## ${milestone.id}: ${milestone.title}`)
    if (milestone.dropped) out.push(`<!-- roadmap-dropped: ${milestone.dropped.date} | ${milestone.dropped.reason} -->`)
    if (milestone.description) out.push(milestone.description)
    for (const task of milestone.tasks) {
      block(`### ${task.id}: ${task.title}`)
      if (task.description) out.push(task.description)
      if (task.doneWhen !== null && task.doneWhen !== undefined) {
        const [first, ...rest] = task.doneWhen.split('\n')
        out.push(`- Done when: ${first}`, ...rest.map((line) => `  ${line}`))
      }
      out.push(`- Depends: ${task.depends.length > 0 ? task.depends.join(', ') : '—'}`)
      if (task.feedbackId) out.push(`<!-- roadmap-feedback:${task.feedbackId} -->`)
    }
  }
  return `${out.join('\n')}\n`
}

/** The fields an import/export round trip must preserve. */
export function semanticProjection(doc) {
  return {
    title: doc.title ?? null,
    preamble: doc.preamble ?? '',
    milestones: (doc.milestones ?? []).map((m) => ({
      id: m.id,
      title: m.title,
      description: m.description,
      dropped: m.dropped ? { date: m.dropped.date, reason: m.dropped.reason } : null,
      tasks: (m.tasks ?? []).map((t) => ({
        id: t.id, title: t.title, description: t.description, doneWhen: t.doneWhen ?? null,
        depends: [...(t.depends ?? [])], feedbackId: t.feedbackId ?? null,
      })),
    })),
  }
}

/** `semanticProjection` of parsed Markdown (feedback ids from the markers, preamble from the inventory). */
function parsedProjection(parsed, inventory) {
  const feedbackOf = new Map()
  for (const marker of parsed.feedbackMarkers) {
    if (marker.taskId && !feedbackOf.has(marker.taskId)) feedbackOf.set(marker.taskId, marker.feedbackId)
  }
  return semanticProjection({
    title: parsed.title,
    preamble: inventory.preamble,
    milestones: parsed.milestones.map((m) => ({
      ...m,
      tasks: m.tasks.map((t) => ({ ...t, feedbackId: feedbackOf.get(t.id) ?? null })),
    })),
  })
}

/** Path of the first field where two projections differ, or null. */
function firstDifference(want, got) {
  if (want.title !== got.title) return 'title'
  if (want.preamble !== got.preamble) return 'preamble'
  if (want.milestones.length !== got.milestones.length) return 'milestones'
  for (let i = 0; i < want.milestones.length; i += 1) {
    const wm = want.milestones[i]
    const gm = got.milestones[i]
    const mPath = `milestones.${wm.id}`
    if (wm.id !== gm.id) return `${mPath}.id`
    for (const key of ['title', 'description', 'dropped']) {
      if (JSON.stringify(wm[key]) !== JSON.stringify(gm[key])) return `${mPath}.${key}`
    }
    if (wm.tasks.length !== gm.tasks.length) return `${mPath}.tasks`
    for (let j = 0; j < wm.tasks.length; j += 1) {
      const wt = wm.tasks[j]
      const gt = gm.tasks[j]
      for (const key of ['id', 'title', 'description', 'doneWhen', 'depends', 'feedbackId']) {
        if (JSON.stringify(wt[key]) !== JSON.stringify(gt[key])) return `${mPath}.tasks.${wt.id}.${key}`
      }
    }
  }
  return null
}

/** Structural problems of a Markdown inventory that the parser would silently drop. */
function inventoryErrors(inventory, feedbackMarkers) {
  const errors = []
  const add = (message, line) => errors.push({ code: 'roadmap-invalid', message, line })
  for (const h of inventory.lossHeadings) {
    add(`Line ${h.line}: heading "${'#'.repeat(h.level)} ${h.text}" is outside the roadmap format; it and the text under it would be lost.`, h.line)
  }
  for (const stray of inventory.strayDroppedMarkers) {
    add(`Line ${stray.line}: a roadmap-dropped marker outside its milestone heading (or a second one) would be lost.`, stray.line)
  }
  const doneWhenSeen = new Set()
  for (const bullet of inventory.doneWhenBullets) {
    if (doneWhenSeen.has(bullet.taskId)) add(`Line ${bullet.line}: task ${bullet.taskId} has a second Done when bullet.`, bullet.line)
    doneWhenSeen.add(bullet.taskId)
  }
  const markerSeen = new Set()
  for (const marker of feedbackMarkers) {
    if (marker.taskId === null || marker.duplicateTaskId !== undefined) {
      add(`Line ${marker.line}: feedback marker ${marker.feedbackId} is not inside a task.`, marker.line)
    } else if (markerSeen.has(marker.taskId)) {
      add(`Line ${marker.line}: task ${marker.taskId} has more than one feedback marker.`, marker.line)
    }
    if (marker.taskId) markerSeen.add(marker.taskId)
  }
  return errors
}

/**
 * Validation plus the §6.1 item 7 self-check: the rendered Markdown must
 * read back as exactly this document. Run before every write.
 * @returns {{ errors: { code: string, message: string, field?: string, line?: number }[], warnings: string[] }}
 */
export function verifyDoc(doc, { taskStates = new Map() } = {}) {
  const { errors, warnings } = validateDoc(doc, { taskStates, markdownCompat: true })
  if (errors.length > 0) return { errors, warnings }
  const fail = (message, field) => ({ errors: [{ code: 'invalid-roadmap-edit', message, ...(field ? { field } : {}) }], warnings })
  const rendered = renderRoadmapMarkdown(doc)
  const bytes = new TextEncoder().encode(rendered).length
  if (bytes > DOC_BYTES_MAX) return fail(`The rendered roadmap is ${bytes} bytes; the limit is ${DOC_BYTES_MAX}.`)
  const parsed = parseRoadmap(rendered)
  if (parsed.errors.length > 0) return fail(`The rendered roadmap does not parse: ${parsed.errors[0].message}`)
  const inventory = sourceInventory(rendered)
  const structural = inventoryErrors(inventory, parsed.feedbackMarkers)
  if (structural.length > 0) return fail(`The rendered roadmap would lose content: ${structural[0].message}`)
  const field = firstDifference(semanticProjection(doc), parsedProjection(parsed, inventory))
  if (field) return fail(`${field} does not survive a Markdown round trip.`, field)
  return { errors: [], warnings }
}

const reject = (errors) => new RoadmapError(
  'roadmap-invalid',
  `ROADMAP.md cannot be imported: ${errors[0].message}${errors.length > 1 ? ` (+${errors.length - 1} more)` : ''}`,
  422,
  { errors },
)

/**
 * Import ROADMAP.md text as a new document (version 1). Throws 422
 * `roadmap-invalid` with `details.errors` on any rule of §6.1.
 * @param {string} text
 * @param {{ projectId: string, now: number, source?: 'git'|'worktree'|'markdown', commit?: string|null, path?: string, fileHash?: string, title?: string|null }} meta
 */
export function importRoadmapMarkdown(text, { projectId, now, source, commit, path, fileHash, title } = {}) {
  if (typeof text !== 'string') throw reject([{ code: 'roadmap-invalid', message: 'ROADMAP.md text must be a string.' }])
  const parsed = parseRoadmap(text)
  if (parsed.errors.length > 0) {
    throw reject(parsed.errors.map((e) => ({ code: e.code, message: e.message, ...(e.line ? { line: e.line } : {}) })))
  }
  const inventory = sourceInventory(text)
  const structural = inventoryErrors(inventory, parsed.feedbackMarkers)
  if (structural.length > 0) throw reject(structural)
  const feedbackOf = new Map(parsed.feedbackMarkers.map((m) => [m.taskId, m.feedbackId]))
  const doc = normalizeDoc({
    projectId,
    version: 1,
    title: inventory.titleLine === null ? (title ?? null) : parsed.title,
    preamble: inventory.preamble,
    milestones: parsed.milestones.map((m) => ({
      id: m.id,
      title: m.title,
      description: m.description,
      dropped: m.dropped ? { date: m.dropped.date, reason: m.dropped.reason } : null,
      tasks: m.tasks.map((t) => ({
        id: t.id, title: t.title, description: t.description, doneWhen: t.doneWhen, depends: t.depends,
        feedbackId: feedbackOf.get(t.id) ?? null,
      })),
    })),
    importedFrom: source === 'markdown' ? null : { commit: commit ?? null, path, fileHash, at: now },
    updatedAt: now,
  })
  const check = verifyDoc(doc)
  if (check.errors.length > 0) throw reject(check.errors)
  return doc
}
