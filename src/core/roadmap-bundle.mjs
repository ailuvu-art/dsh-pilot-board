/**
 * Pure `.roadmap/` project bundle codec & cross-machine ledger event synthesizer.
 * Zero I/O: serializes board domains into deterministic UTF-8 LF JSON files and
 * parses/validates `.roadmap/` file maps back into portable records + events.
 */
import { createHash } from 'node:crypto'
import { RoadmapError } from './errors.mjs'
import { collectFeedback } from './feedback-text.mjs'
import { INTEGRATION_OUTCOMES, STATES, fold } from './ledger.mjs'
import { DOC_BYTES_MAX, TASK_ID_RE, normalizeDoc, validateDoc } from './roadmap-doc.mjs'
import { SYNCED_SESSION_PREFIX, integrationOf, targetOf } from './view.mjs'

export { SYNCED_SESSION_PREFIX }
export const BUNDLE_SCHEMA_VERSION = 1
export const INLINE_EVIDENCE_BYTES_MAX = 4096
/** Most bytes one bundle file may carry; the whole bundle is bounded too. */
export const BUNDLE_FILE_BYTES_MAX = 1024 * 1024
export const BUNDLE_TOTAL_BYTES_MAX = 4 * 1024 * 1024

const MILESTONE_ID_RE = /^M[1-9]\d*$/
const MILESTONE_FILE_RE = /^milestones\/(M[1-9]\d*)\.json$/
const TASK_NUM_RE = /^M([1-9]\d*)\.([1-9]\d*)$/
const COMMIT_RE = /^[0-9a-f]{40,64}$/
const BLOB_KEY_RE = /^sha256-([0-9a-f]{64})$/
const UUID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/
const FEEDBACK_CATEGORIES = Object.freeze(new Set(['bug', 'addition', 'change']))
const FEEDBACK_STATUSES = Object.freeze(new Set(['pending', 'linked', 'closed']))
const QA_RESULTS = new Set(['pass', 'fail', 'not-checked'])
const QA_KINDS = new Set(['text', 'image'])
const KNOWN_ROOT_FILES = new Set(['manifest.json', 'state/tasks.json', 'state/feedback.json', 'state/qa-reports.json'])
const ZERO_BLOB = `sha256-${'0'.repeat(64)}`
const SYSTEM_RELEASE_TEXT = 'Synced from repository; previous session is not on this machine.'

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex')
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonEmpty = v => typeof v === 'string' && v.trim() !== ''
const isNullableStr = v => v === null || typeof v === 'string'

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => (item === undefined ? null : canonicalize(item)))
  const out = {}
  for (const key of Object.keys(value).sort()) if (value[key] !== undefined) out[key] = canonicalize(value[key])
  return out
}

/** Deterministic 2-space indented UTF-8 LF JSON with sorted object keys and trailing `\n`. */
export function canonicalJson(value) {
  return `${JSON.stringify(canonicalize(value), null, 2)}\n`
}

const normalizeRelPath = (rawPath) => {
  const clean = String(rawPath).replace(/\\/g, '/').replace(/^\.\//, '')
  return clean.startsWith('.roadmap/') ? clean.slice('.roadmap/'.length) : clean
}

/** Content hash over all `[relPath, content]` entries sorted ascending by `relPath`. */
export function bundleHashOf(filesMap) {
  const entries = filesMap instanceof Map ? [...filesMap.entries()] : Object.entries(filesMap ?? {})
  const sorted = entries
    .map(([relPath, content]) => [normalizeRelPath(relPath), String(content).replace(/\r\n?/g, '\n')])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const hash = createHash('sha256')
  for (const [relPath, lf] of sorted) hash.update(`${relPath}\0${Buffer.byteLength(lf, 'utf8')}\n${lf}\0`, 'utf8')
  return hash.digest('hex')
}

/** Whether `relPath` is a file the `.roadmap/` bundle owns (and may therefore prune). */
export function isBundleFilePath(relPath) {
  const clean = normalizeRelPath(relPath)
  return KNOWN_ROOT_FILES.has(clean) || MILESTONE_FILE_RE.test(clean)
}

/**
 * Drop files the bundle does not own (a hand-written `.roadmap/README.md`, for
 * example) before hashing or parsing, so they neither break the hash comparison
 * nor make an otherwise valid bundle look unexpected.
 */
export function bundleFilesOf(filesMap) {
  const entries = filesMap instanceof Map ? filesMap.entries() : Object.entries(filesMap ?? {})
  const owned = new Map()
  for (const [relPath, content] of entries) {
    const clean = normalizeRelPath(relPath)
    if (isBundleFilePath(clean)) owned.set(clean, content)
  }
  return owned
}

function budgetFailure(file, size, limit, total) {
  const message = total
    ? `the .roadmap/ bundle is ${size} bytes across its bundle files; the total limit is ${limit} bytes. Prune old feedback or QA reports from this project, then sync again.`
    : `${file} is ${size} bytes; a .roadmap/ file may carry at most ${limit} bytes. Prune old feedback or QA reports from this project, then sync again.`
  return new RoadmapError('bundle-invalid', `Invalid .roadmap/ bundle: ${message}`, 422, {
    errors: [{ file, field: 'size', message }],
  })
}

/**
 * The one per-file and total byte budget for a bundle, shared by the writers
 * (`serializeBundle`) and every reader (`parseBundle`, `readBaseTree`,
 * `readWorktreeTree`). Values are UTF-8 byte lengths or, when a reader already
 * has them from `ls-tree`/`stat`, numbers. Unowned files are ignored.
 * @param {Map<string, string|number> | Record<string, string|number>} files
 * @returns {number} total bytes counted
 */
export function assertBundleBudget(files) {
  const entries = files instanceof Map ? files.entries() : Object.entries(files ?? {})
  let total = 0
  for (const [relPath, value] of entries) {
    const clean = normalizeRelPath(relPath)
    if (!isBundleFilePath(clean)) continue
    const size = typeof value === 'number' ? value : Buffer.byteLength(String(value), 'utf8')
    if (size > BUNDLE_FILE_BYTES_MAX) throw budgetFailure(clean, size, BUNDLE_FILE_BYTES_MAX, false)
    total += size
    if (total > BUNDLE_TOTAL_BYTES_MAX) throw budgetFailure('.roadmap', total, BUNDLE_TOTAL_BYTES_MAX, true)
  }
  return total
}

function compareTaskIds(a, b) {
  const ma = TASK_NUM_RE.exec(a)
  const mb = TASK_NUM_RE.exec(b)
  if (ma && mb) return Number(ma[1]) - Number(mb[1]) || Number(ma[2]) - Number(mb[2])
  return ma ? -1 : mb ? 1 : (a < b ? -1 : a > b ? 1 : 0)
}

const rejectBundle = errors => new RoadmapError(
  'bundle-invalid',
  `Invalid .roadmap/ bundle: ${errors[0].message}${errors.length > 1 ? ` (+${errors.length - 1} more)` : ''}`,
  422,
  { errors },
)

function extractTasksFromRecord(record) {
  const states = fold(record?.events ?? [], record?.checkpoints ?? [])
  const tasks = []
  for (const [taskId, state] of states) {
    const checkpoint = record?.checkpoints?.find(entry => entry.taskId === taskId)
    const branch = targetOf(state, checkpoint)?.branch ?? null
    const feedbackHistory = Array.isArray(checkpoint?.feedback)
      ? [...checkpoint.feedback, ...collectFeedback(state, checkpoint.lastEvent)]
      : collectFeedback(state)
    const lastSummary = state.lastSummary ?? null
    const lastFeedback = state.lastFeedback ?? null
    const blockerReason = typeof state.blockerReason === 'string' ? state.blockerReason : null
    const needsHumanInput = state.status === 'blocked' && state.needsHumanInput === true
    const rawInt = integrationOf(state)
    const integration = rawInt
      ? { outcome: rawInt.outcome, commit: typeof rawInt.commit === 'string' ? rawInt.commit : null, text: rawInt.text ?? '', detail: typeof rawInt.detail === 'string' ? rawInt.detail : null, at: rawInt.at }
      : null
    if (state.status === 'todo' && branch === null && lastSummary === null && lastFeedback === null && feedbackHistory.length === 0 && blockerReason === null && integration === null) continue
    tasks.push({
      taskId, status: state.status, branch, lastSummary, lastFeedback, feedbackHistory,
      blockerReason, needsHumanInput, integration, updatedAt: Number.isInteger(state.updatedAt) ? state.updatedAt : 0,
    })
  }
  return tasks.sort((a, b) => compareTaskIds(a.taskId, b.taskId))
}

function serializeFeedbackItems(feedbackRows) {
  return [...(feedbackRows ?? [])]
    .map(({ resolution: res, conversion: conv, ...row }) => ({
      id: row.id, milestoneId: row.milestoneId, sourceTaskId: row.sourceTaskId ?? null,
      category: row.category ?? null, text: row.text, actor: row.actor,
      createdAt: row.createdAt, version: row.version, status: row.status,
      resolution: res ? { actor: res.actor, at: res.at, ...(typeof res.targetTaskId === 'string' ? { targetTaskId: res.targetTaskId } : {}), ...(typeof res.reason === 'string' ? { reason: res.reason } : {}) } : null,
      conversion: conv ? { destinationMilestoneId: conv.destinationMilestoneId, title: conv.title, criteria: conv.criteria, taskId: conv.taskId, baseCommit: conv.baseCommit ?? null, actor: conv.actor, createdAt: conv.createdAt } : null,
      retiredTaskIds: [...(row.retiredTaskIds ?? [])],
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

async function serializeQaReports(qaReports, qaEvidence, getBlobContent) {
  const evidenceById = new Map((qaEvidence ?? []).map(row => [row.id, row]))
  const sorted = [...(qaReports ?? [])].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const reports = []
  for (const report of sorted) {
    const results = []
    for (const entry of report.results ?? []) {
      const evidence = []
      for (const ev of entry.evidence ?? []) {
        const evRow = evidenceById.get(ev.id)
        let blob = typeof evRow?.blob === 'string' && BLOB_KEY_RE.test(evRow.blob)
          ? evRow.blob
          : (typeof ev.blob === 'string' && BLOB_KEY_RE.test(ev.blob) ? ev.blob : ZERO_BLOB)
        let inlineText = null
        if (ev.kind === 'text' && ev.length <= INLINE_EVIDENCE_BYTES_MAX && evRow?.syncedWithoutBlob !== true && typeof getBlobContent === 'function') {
          const raw = await getBlobContent(blob)
          if (typeof raw === 'string' && Buffer.byteLength(raw, 'utf8') <= INLINE_EVIDENCE_BYTES_MAX) {
            inlineText = raw
            if (blob === ZERO_BLOB) blob = `sha256-${sha256(raw)}`
          }
        }
        evidence.push({ id: ev.id, title: ev.title, kind: ev.kind, mediaType: ev.mediaType, length: ev.length, blob, inlineText })
      }
      results.push({ criterion: entry.criterion, result: entry.result, note: entry.note ?? null, evidence })
    }
    reports.push({
      id: report.id, taskId: report.taskId, commit: report.commit, branch: report.branch ?? null,
      build: report.build ?? null, summary: report.summary ?? null, author: report.author, at: report.at, results,
    })
  }
  return reports
}

/** Serialize structure, portable settings, task states, feedback, and QA reports into `.roadmap/` files. */
export async function serializeBundle({ doc, record, feedbackRows = [], qaReports = [], qaEvidence = [], getBlobContent }) {
  const cleanDoc = normalizeDoc(doc ?? {
    projectId: record?.projectId ?? 'project', version: 1, title: record?.repoName ?? null,
    preamble: '', milestones: [], importedFrom: null, updatedAt: 0,
  })
  const check = validateDoc(cleanDoc, { markdownCompat: false })
  if (check.errors.length > 0) throw rejectBundle(check.errors)
  if (Buffer.byteLength(JSON.stringify(cleanDoc), 'utf8') > DOC_BYTES_MAX) {
    throw rejectBundle([{ code: 'invalid-roadmap-edit', message: `The roadmap exceeds ${DOC_BYTES_MAX} bytes.` }])
  }

  const tasks = extractTasksFromRecord(record)
  const feedbackItems = serializeFeedbackItems(feedbackRows)
  const reports = await serializeQaReports(qaReports, qaEvidence, getBlobContent)
  const updatedAt = Math.max(
    0,
    Number.isInteger(cleanDoc.updatedAt) ? cleanDoc.updatedAt : 0,
    ...tasks.flatMap(t => [t.updatedAt, t.integration?.at ?? 0]),
    ...feedbackItems.flatMap(f => [f.createdAt, f.resolution?.at ?? 0, f.conversion?.createdAt ?? 0]),
    ...reports.map(r => r.at),
  )

  const maxRounds = record?.pilotConfig?.maxGoalRounds
  const manifest = {
    schemaVersion: BUNDLE_SCHEMA_VERSION,
    title: cleanDoc.title,
    preamble: cleanDoc.preamble,
    milestoneOrder: cleanDoc.milestones.map(m => m.id),
    settings: {
      baseBranch: nonEmpty(record?.baseBranch) ? record.baseBranch.trim() : 'main',
      verifyCommand: typeof record?.verifyCommand === 'string' ? record.verifyCommand : '',
      pilotConfig: {
        superpowers: record?.pilotConfig?.superpowers === true,
        maxGoalRounds: Number.isInteger(maxRounds) && maxRounds > 0 ? maxRounds : 200,
      },
    },
    updatedAt,
  }

  const files = new Map([['manifest.json', canonicalJson(manifest)]])
  for (const m of cleanDoc.milestones) {
    files.set(`milestones/${m.id}.json`, canonicalJson({
      schemaVersion: BUNDLE_SCHEMA_VERSION, id: m.id, title: m.title, description: m.description, dropped: m.dropped, tasks: m.tasks,
    }))
  }
  files.set('state/tasks.json', canonicalJson({ schemaVersion: BUNDLE_SCHEMA_VERSION, tasks }))
  files.set('state/feedback.json', canonicalJson({ schemaVersion: BUNDLE_SCHEMA_VERSION, items: feedbackItems }))
  files.set('state/qa-reports.json', canonicalJson({ schemaVersion: BUNDLE_SCHEMA_VERSION, reports }))
  assertBundleBudget(files)
  return { files, bundleHash: bundleHashOf(files), manifest }
}

/** Synthesize compact, sanitized `LedgerEvent` sequences (`seq = 1..N`) from `state/tasks.json`. */
export function synthesizeHydratedEvents(tasks) {
  const events = []
  let seq = 0
  const push = ev => events.push({ seq: (seq += 1), ...ev })

  for (const task of tasks) {
    const { taskId, status, branch, lastSummary, lastFeedback, integration, updatedAt } = task
    const feedbackList = task.feedbackHistory.length > 0 ? task.feedbackHistory : (nonEmpty(lastFeedback) ? [lastFeedback] : [])
    const sessionId = `${SYNCED_SESSION_PREFIX}${taskId}`
    const baseAt = integration ? Math.min(updatedAt, integration.at) : updatedAt
    // `synced` marks the claim as repository provenance: no session on this machine can open it.
    const claimEvent = { taskId, kind: 'claim', actor: 'agent', sessionId, synced: true, ...(nonEmpty(branch) ? { branch } : {}), at: baseAt }
    const integrateEvent = integration
      ? {
          taskId, kind: 'integrate', actor: 'human', outcome: integration.outcome,
          text: nonEmpty(integration.text) ? integration.text : `Integration ${integration.outcome}`,
          ...(nonEmpty(integration.commit) ? { commit: integration.commit } : {}),
          ...(nonEmpty(integration.detail) ? { detail: integration.detail } : {}),
          at: integration.at,
        }
      : null

    if (status === 'done') {
      if (branch === null && lastSummary === null && feedbackList.length === 0 && integration === null) {
        push({ taskId, kind: 'mark-done', actor: 'human', at: updatedAt })
      } else {
        push(claimEvent)
        for (const fb of feedbackList) {
          push({ taskId, kind: 'submit', actor: 'agent', sessionId, text: 'Revision', at: baseAt })
          push({ taskId, kind: 'feedback', actor: 'human', text: fb, at: baseAt })
        }
        push({ taskId, kind: 'submit', actor: 'agent', sessionId, text: nonEmpty(lastSummary) ? lastSummary : 'Completed', at: baseAt })
        if (integrateEvent) push(integrateEvent)
        push({ taskId, kind: 'approve', actor: 'human', at: Math.max(updatedAt, integration?.at ?? updatedAt) })
      }
    } else if (status === 'review') {
      push(claimEvent)
      for (const fb of feedbackList) {
        push({ taskId, kind: 'submit', actor: 'agent', sessionId, text: 'Revision', at: baseAt })
        push({ taskId, kind: 'feedback', actor: 'human', text: fb, at: baseAt })
      }
      const submitAt = integrateEvent ? Math.min(updatedAt, integration.at) : updatedAt
      push({ taskId, kind: 'submit', actor: 'agent', sessionId, text: nonEmpty(lastSummary) ? lastSummary : 'Submitted for review', at: submitAt })
      if (integrateEvent) {
        push(integrateEvent)
        if (updatedAt > integration.at) push({ taskId, kind: 'note', actor: 'agent', sessionId, text: 'Synced review state', at: updatedAt })
      }
    } else if (status === 'todo' && (lastSummary !== null || integration !== null)) {
      push(claimEvent)
      for (const fb of feedbackList) {
        push({ taskId, kind: 'submit', actor: 'agent', sessionId, text: 'Revision', at: baseAt })
        push({ taskId, kind: 'feedback', actor: 'human', text: fb, at: baseAt })
      }
      push({ taskId, kind: 'submit', actor: 'agent', sessionId, text: nonEmpty(lastSummary) ? lastSummary : 'Submitted', at: baseAt })
      if (integrateEvent) push(integrateEvent)
      push({ taskId, kind: 'release', actor: 'human', at: Math.max(updatedAt, integration?.at ?? updatedAt) })
    } else {
      push(claimEvent)
      for (let i = 0; i < feedbackList.length; i += 1) {
        const revText = i === feedbackList.length - 1 && nonEmpty(lastSummary) ? lastSummary : 'Revision'
        push({ taskId, kind: 'submit', actor: 'agent', sessionId, text: revText, at: baseAt })
        push({ taskId, kind: 'feedback', actor: 'human', text: feedbackList[i], at: baseAt })
      }
      const notes = [
        ...(feedbackList.length === 0 && nonEmpty(lastSummary) ? [lastSummary] : []),
        ...(nonEmpty(task.blockerReason) ? [`Blocked: ${task.blockerReason}`] : []),
      ]
      if (notes.length > 0) push({ taskId, kind: 'note', actor: 'agent', sessionId, text: notes.join('\n'), at: baseAt })
      push({ taskId, kind: 'release', actor: 'system', text: SYSTEM_RELEASE_TEXT, at: updatedAt })
    }
  }
  return events
}

function readJsonFile(normalized, relPath, errors) {
  try { return JSON.parse(normalized.get(relPath)) } catch (err) {
    errors.push({ file: relPath, message: `${relPath} is not valid JSON: ${err.message}` })
    return null
  }
}

function validateTasksFile(parsed, errors) {
  const file = 'state/tasks.json'
  if (!isObj(parsed) || parsed.schemaVersion !== BUNDLE_SCHEMA_VERSION || !Array.isArray(parsed.tasks)) {
    errors.push({ file, message: `${file} must have schemaVersion ${BUNDLE_SCHEMA_VERSION} and a tasks array.` })
    return []
  }
  const seen = new Set()
  const out = []
  parsed.tasks.forEach((t, i) => {
    const field = `tasks[${i}]`
    if (!isObj(t) || !nonEmpty(t.taskId) || !TASK_ID_RE.test(t.taskId) || seen.has(t.taskId)) {
      errors.push({ file, field, message: `${field} must carry a unique valid taskId.` })
      return
    }
    seen.add(t.taskId)
    const int = t.integration
    const intOk = int === null || (isObj(int) && INTEGRATION_OUTCOMES.includes(int.outcome)
      && (int.commit === null || (typeof int.commit === 'string' && COMMIT_RE.test(int.commit)))
      && typeof int.text === 'string' && isNullableStr(int.detail) && Number.isInteger(int.at))
    const ok = STATES.includes(t.status) && (t.branch === null || nonEmpty(t.branch))
      && isNullableStr(t.lastSummary) && isNullableStr(t.lastFeedback) && isNullableStr(t.blockerReason)
      && Array.isArray(t.feedbackHistory) && t.feedbackHistory.every(nonEmpty)
      && typeof t.needsHumanInput === 'boolean' && Number.isInteger(t.updatedAt) && intOk
    if (!ok) errors.push({ file, field, message: `${field} (${t.taskId}) has malformed state fields.` })
    else out.push(t)
  })
  return out
}

function validateFeedbackFile(parsed, projectId, errors) {
  const file = 'state/feedback.json'
  if (!isObj(parsed) || parsed.schemaVersion !== BUNDLE_SCHEMA_VERSION || !Array.isArray(parsed.items)) {
    errors.push({ file, message: `${file} must have schemaVersion ${BUNDLE_SCHEMA_VERSION} and an items array.` })
    return []
  }
  const seen = new Set()
  const rows = []
  parsed.items.forEach((item, i) => {
    const field = `items[${i}]`
    if (!isObj(item) || !nonEmpty(item.id) || seen.has(item.id)) {
      errors.push({ file, field, message: `${field}.id must be a unique non-empty string.` })
      return
    }
    seen.add(item.id)
    const r = item.resolution
    const resOk = r === null || (isObj(r) && nonEmpty(r.actor) && Number.isInteger(r.at)
      && (r.targetTaskId === undefined || nonEmpty(r.targetTaskId)) && (r.reason === undefined || nonEmpty(r.reason)))
    const c = item.conversion ?? null
    const convOk = c === null || (isObj(c) && MILESTONE_ID_RE.test(c.destinationMilestoneId ?? '') && nonEmpty(c.title)
      && nonEmpty(c.criteria) && TASK_ID_RE.test(c.taskId ?? '') && isNullableStr(c.baseCommit) && nonEmpty(c.actor) && Number.isInteger(c.createdAt))
    const retired = item.retiredTaskIds ?? []
    const ok = typeof item.milestoneId === 'string' && MILESTONE_ID_RE.test(item.milestoneId)
      && (item.sourceTaskId === null || (typeof item.sourceTaskId === 'string' && TASK_ID_RE.test(item.sourceTaskId)))
      && (item.category === null || FEEDBACK_CATEGORIES.has(item.category)) && nonEmpty(item.text) && nonEmpty(item.actor)
      && Number.isInteger(item.createdAt) && Number.isInteger(item.version) && item.version >= 1
      && FEEDBACK_STATUSES.has(item.status) && resOk && convOk && Array.isArray(retired) && retired.every(x => typeof x === 'string')
    if (!ok) { errors.push({ file, field, message: `${field} (${item.id}) is malformed.` }); return }
    rows.push({
      id: item.id, projectId, milestoneId: item.milestoneId, sourceTaskId: item.sourceTaskId,
      text: item.text, category: item.category, actor: item.actor, createdAt: item.createdAt,
      version: item.version, status: item.status,
      resolution: r ? { actor: r.actor, at: r.at, ...(r.targetTaskId !== undefined ? { targetTaskId: r.targetTaskId } : {}), ...(r.reason !== undefined ? { reason: r.reason } : {}) } : null,
      conversion: c ? { destinationMilestoneId: c.destinationMilestoneId, title: c.title, criteria: c.criteria, taskId: c.taskId, baseCommit: c.baseCommit, actor: c.actor, createdAt: c.createdAt } : null,
      retiredTaskIds: [...retired],
    })
  })
  return rows
}

function validateQaFile(parsed, projectId, errors) {
  const file = 'state/qa-reports.json'
  if (!isObj(parsed) || parsed.schemaVersion !== BUNDLE_SCHEMA_VERSION || !Array.isArray(parsed.reports)) {
    errors.push({ file, message: `${file} must have schemaVersion ${BUNDLE_SCHEMA_VERSION} and a reports array.` })
    return { qaReports: [], qaEvidence: [], qaBlobs: [] }
  }
  const seenReports = new Set()
  const seenEvidence = new Set()
  const blobsBySha = new Map()
  const qaReports = []
  const qaEvidence = []
  parsed.reports.forEach((rep, i) => {
    const field = `reports[${i}]`
    if (!isObj(rep) || typeof rep.id !== 'string' || !UUID_RE.test(rep.id) || seenReports.has(rep.id)
      || typeof rep.taskId !== 'string' || !TASK_ID_RE.test(rep.taskId) || typeof rep.commit !== 'string' || !COMMIT_RE.test(rep.commit)
      || !isNullableStr(rep.branch) || !isNullableStr(rep.build) || !isNullableStr(rep.summary)
      || !nonEmpty(rep.author) || !Number.isInteger(rep.at) || !Array.isArray(rep.results) || rep.results.length === 0) {
      errors.push({ file, field, message: `${field} is malformed.` })
      return
    }
    seenReports.add(rep.id)
    const hydratedResults = []
    rep.results.forEach((r, j) => {
      const rField = `${field}.results[${j}]`
      if (!isObj(r) || !nonEmpty(r.criterion) || !QA_RESULTS.has(r.result) || !isNullableStr(r.note) || !Array.isArray(r.evidence) || r.evidence.length === 0) {
        errors.push({ file, field: rField, message: `${rField} is malformed.` })
        return
      }
      const refs = []
      r.evidence.forEach((ev, k) => {
        const eField = `${rField}.evidence[${k}]`
        if (!isObj(ev) || typeof ev.id !== 'string' || !UUID_RE.test(ev.id) || seenEvidence.has(ev.id)
          || typeof ev.title !== 'string' || !QA_KINDS.has(ev.kind) || typeof ev.mediaType !== 'string'
          || !Number.isInteger(ev.length) || ev.length < 0 || !isNullableStr(ev.inlineText)
          || (ev.blob !== undefined && (typeof ev.blob !== 'string' || !BLOB_KEY_RE.test(ev.blob)))) {
          errors.push({ file, field: eField, message: `${eField} is malformed.` })
          return
        }
        seenEvidence.add(ev.id)
        refs.push({ id: ev.id, title: ev.title, kind: ev.kind, mediaType: ev.mediaType, length: ev.length })
        if (typeof ev.inlineText === 'string') {
          if (ev.kind !== 'text' || Buffer.byteLength(ev.inlineText, 'utf8') > INLINE_EVIDENCE_BYTES_MAX) {
            errors.push({ file, field: eField, message: `${eField}.inlineText is invalid or exceeds ${INLINE_EVIDENCE_BYTES_MAX} bytes.` })
            return
          }
          const digest = sha256(ev.inlineText)
          const blobKey = `sha256-${digest}`
          if (ev.blob !== undefined && ev.blob !== ZERO_BLOB && ev.blob !== blobKey) {
            errors.push({ file, field: eField, message: `${eField}.blob does not match inlineText sha256.` })
            return
          }
          if (!blobsBySha.has(digest)) blobsBySha.set(digest, { sha256: digest, content: ev.inlineText, at: rep.at })
          qaEvidence.push({ id: ev.id, projectId, taskId: rep.taskId, reportId: rep.id, title: ev.title, kind: ev.kind, mediaType: ev.mediaType, length: ev.length, blob: blobKey, at: rep.at })
        } else {
          qaEvidence.push({ id: ev.id, projectId, taskId: rep.taskId, reportId: rep.id, title: ev.title, kind: ev.kind, mediaType: ev.mediaType, length: ev.length, blob: ev.blob ?? ZERO_BLOB, at: rep.at, syncedWithoutBlob: true })
        }
      })
      hydratedResults.push({ criterion: r.criterion, result: r.result, note: r.note, evidence: refs })
    })
    qaReports.push({ id: rep.id, projectId, taskId: rep.taskId, commit: rep.commit, build: rep.build, branch: rep.branch, summary: rep.summary, results: hydratedResults, author: rep.author, at: rep.at })
  })
  return { qaReports, qaEvidence, qaBlobs: [...blobsBySha.values()] }
}

/**
 * Parse and validate all `.roadmap/` files in memory before any storage write.
 * Throws `RoadmapError('bundle-invalid', message, 422, { errors })` on any failure.
 */
export function parseBundle(filesMap, { projectId, now } = {}) {
  const errors = []
  if (!nonEmpty(projectId)) errors.push({ file: 'manifest.json', message: 'projectId is required.' })
  if (!Number.isInteger(now)) errors.push({ file: 'manifest.json', message: 'now must be an integer timestamp.' })
  if (!(filesMap instanceof Map) && !isObj(filesMap)) throw rejectBundle([{ file: '.roadmap', message: 'Bundle files must be a Map or plain object.' }])

  const normalized = new Map()
  for (const [rawPath, content] of (filesMap instanceof Map ? filesMap.entries() : Object.entries(filesMap))) {
    const relPath = normalizeRelPath(rawPath)
    if (typeof content !== 'string') errors.push({ file: relPath, message: `${relPath} content must be a UTF-8 string.` })
    else if (normalized.has(relPath)) errors.push({ file: relPath, message: `Duplicate bundle file entry ${relPath}.` })
    else normalized.set(relPath, content)
  }
  if (!normalized.has('manifest.json')) throw rejectBundle([...errors, { file: 'manifest.json', message: 'Missing .roadmap/manifest.json.' }])
  assertBundleBudget(normalized)

  for (const relPath of normalized.keys()) {
    if (!KNOWN_ROOT_FILES.has(relPath) && !MILESTONE_FILE_RE.test(relPath)) {
      errors.push({ file: relPath, message: `Unexpected file ${relPath} in .roadmap/ bundle.` })
    }
  }

  const manifest = readJsonFile(normalized, 'manifest.json', errors)
  if (!isObj(manifest) || manifest.schemaVersion !== BUNDLE_SCHEMA_VERSION) {
    throw rejectBundle([...errors, { file: 'manifest.json', message: `manifest.json must have schemaVersion ${BUNDLE_SCHEMA_VERSION}.` }])
  }
  if (!isNullableStr(manifest.title) || typeof manifest.preamble !== 'string' || !Array.isArray(manifest.milestoneOrder) || !Number.isInteger(manifest.updatedAt)) {
    errors.push({ file: 'manifest.json', message: 'manifest.json has malformed top-level fields.' })
  }

  const rawSettings = manifest.settings
  const pc = rawSettings?.pilotConfig
  const pcOk = pc === undefined || (isObj(pc) && (pc.superpowers === undefined || typeof pc.superpowers === 'boolean')
    && (pc.maxGoalRounds === undefined || (Number.isInteger(pc.maxGoalRounds) && pc.maxGoalRounds > 0)))
  if (!isObj(rawSettings) || !nonEmpty(rawSettings.baseBranch) || typeof rawSettings.verifyCommand !== 'string' || !pcOk) {
    errors.push({ file: 'manifest.json', field: 'settings', message: 'manifest.settings is malformed.' })
  }
  const settings = {
    baseBranch: nonEmpty(rawSettings?.baseBranch) ? rawSettings.baseBranch.trim() : 'main',
    verifyCommand: typeof rawSettings?.verifyCommand === 'string' ? rawSettings.verifyCommand : '',
    pilotConfig: { superpowers: pc?.superpowers === true, maxGoalRounds: pc?.maxGoalRounds ?? 200 },
  }

  const expectedMilestoneFiles = new Set()
  const milestones = []
  for (const mid of (Array.isArray(manifest.milestoneOrder) ? manifest.milestoneOrder : [])) {
    if (typeof mid !== 'string' || !MILESTONE_ID_RE.test(mid)) {
      errors.push({ file: 'manifest.json', field: 'milestoneOrder', message: `Invalid milestone ID ${JSON.stringify(mid)}.` })
      continue
    }
    const relPath = `milestones/${mid}.json`
    if (expectedMilestoneFiles.has(relPath)) {
      errors.push({ file: 'manifest.json', field: 'milestoneOrder', message: `Duplicate milestone ID ${mid} in milestoneOrder.` })
      continue
    }
    expectedMilestoneFiles.add(relPath)
    if (!normalized.has(relPath)) {
      errors.push({ file: relPath, message: `Missing milestone file ${relPath} referenced by manifest.milestoneOrder.` })
      continue
    }
    const m = readJsonFile(normalized, relPath, errors)
    if (!isObj(m) || m.schemaVersion !== BUNDLE_SCHEMA_VERSION || m.id !== mid || !Array.isArray(m.tasks)) {
      errors.push({ file: relPath, message: `${relPath} must have schemaVersion ${BUNDLE_SCHEMA_VERSION}, id "${mid}", and a tasks array.` })
      continue
    }
    milestones.push({ id: m.id, title: m.title, description: m.description, dropped: m.dropped ?? null, tasks: m.tasks })
  }

  for (const relPath of normalized.keys()) {
    if (MILESTONE_FILE_RE.test(relPath) && !expectedMilestoneFiles.has(relPath)) {
      errors.push({ file: relPath, message: `Orphan milestone file ${relPath} is not listed in manifest.milestoneOrder.` })
    }
  }

  const doc = {
    projectId, version: 1, title: manifest.title ?? null, preamble: typeof manifest.preamble === 'string' ? manifest.preamble : '',
    milestones, importedFrom: null, updatedAt: Number.isInteger(manifest.updatedAt) ? manifest.updatedAt : now,
  }
  for (const err of validateDoc(doc, { markdownCompat: false }).errors) {
    errors.push({ file: 'milestones', code: err.code, ...(err.field ? { field: err.field } : {}), message: err.message })
  }
  if (Buffer.byteLength(JSON.stringify(doc), 'utf8') > DOC_BYTES_MAX) {
    errors.push({ file: 'manifest.json', message: `The roadmap exceeds ${DOC_BYTES_MAX} bytes.` })
  }

  const tasks = normalized.has('state/tasks.json') ? validateTasksFile(readJsonFile(normalized, 'state/tasks.json', errors), errors) : []
  const feedbackRows = normalized.has('state/feedback.json') ? validateFeedbackFile(readJsonFile(normalized, 'state/feedback.json', errors), projectId, errors) : []
  const { qaReports, qaEvidence, qaBlobs } = normalized.has('state/qa-reports.json')
    ? validateQaFile(readJsonFile(normalized, 'state/qa-reports.json', errors), projectId, errors)
    : { qaReports: [], qaEvidence: [], qaBlobs: [] }

  if (errors.length > 0) throw rejectBundle(errors)
  return { doc: normalizeDoc(doc), settings, events: synthesizeHydratedEvents(tasks), feedbackRows, qaReports, qaEvidence, qaBlobs, bundleHash: bundleHashOf(normalized) }
}
