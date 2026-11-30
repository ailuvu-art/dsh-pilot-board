/**
 * QA reports, pure rules (M5.1; docs/features/qa-reports.md): limits, results,
 * verdicts, image sniffing and input checks. No I/O.
 *
 * @typedef {'pass'|'fail'|'not-checked'} QaResult
 * @typedef {'text'|'image'} EvidenceKind
 * @typedef {{ id: string, title: string, kind: EvidenceKind, mediaType: string, length: number }} EvidenceRef
 * @typedef {{ criterion: string, result: QaResult, note: string|null, evidence: EvidenceRef[] }} QaResultRow
 * @typedef {{ id: string, projectId: string, taskId: string, commit: string, build: string|null, branch: string|null,
 *             summary: string|null, results: QaResultRow[], author: string, at: number }} QaReport
 * @typedef {{ id: string, projectId: string, taskId: string, reportId: string, title: string, kind: EvidenceKind,
 *             mediaType: string, length: number, blob: string, at: number }} QaEvidence
 *   `length` is bytes for an image and UTF-16 characters for text; the content
 *   lives in the lazily opened blob domain under `blob` (`sha256-<hex>`).
 * @typedef {{ id: string, commit: string, build: string|null, at: number }} ReportRef
 * @typedef {QaReport & { verdict: 'pass'|'fail'|'incomplete', latest: boolean, supersededBy: ReportRef|null }} QaReportSummary
 */

import { fail } from './errors.mjs'

export const QA_RESULTS = Object.freeze(['pass', 'fail', 'not-checked'])
export const EVIDENCE_KINDS = Object.freeze(['text', 'image'])
export const LIMITS = Object.freeze({
  results: 50,
  evidencePerResult: 10,
  criterion: 1000,
  note: 4000,
  summary: 4000,
  build: 200,
  title: 200,
  text: 200_000,
  imageBytes: 2 * 1024 * 1024,
  reportBytes: 8 * 1024 * 1024,
})

export const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** Most sub-agent levels walked up to find the claim holder. */
export const MAX_LINEAGE = 8

/** Code-unit order, locale independent. @param {string} a @param {string} b */
export const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
/** Report order within a task: time, then ID. @param {{ at: number, id: string }} a @param {{ at: number, id: string }} b */
export const compareCreated = (a, b) => a.at - b.at || compareText(a.id, b.id)

/** @param {string} message */
export const invalid = message => fail('invalid-qa-report', message)

/** One nonblank line of at most `max` characters, trimmed. @param {unknown} value @param {string} name @param {number} max */
export function oneLine(value, name, max) {
  if (typeof value !== 'string' || value.trim() === '' || /[\r\n]/.test(value.trim()) || value.trim().length > max) {
    throw invalid(`${name} must be one nonblank line of at most ${max} characters.`)
  }
  return value.trim()
}

/** Optional text: absent/blank → null, else at most `max` characters. @param {unknown} value @param {string} name @param {number} max */
export function optionalText(value, name, max) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length > max) throw invalid(`${name} must be text of at most ${max} characters.`)
  return value.trim() === '' ? null : value
}

/**
 * The image type of a file from its first bytes, or null. SVG and HTML are
 * never images here: they can carry script.
 * @param {Buffer} bytes @returns {string|null}
 */
export function sniffImage(bytes) {
  const starts = (/** @type {number[]} */ magic, offset = 0) => bytes.length >= offset + magic.length && magic.every((b, i) => bytes[offset + i] === b)
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (starts([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || starts([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return 'image/gif'
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp'
  return null
}

/** The verdict a report's results add up to. @param {{ result: QaResult }[]} results */
export function verdictOf(results) {
  if (results.some(row => row.result === 'fail')) return 'fail'
  if (results.some(row => row.result === 'not-checked')) return 'incomplete'
  return 'pass'
}

/**
 * Check a report's shape before anything is read or written; returns the
 * normalized commit, build and summary.
 * @param {{ commit: unknown, build?: unknown, summary?: unknown, results: unknown }} input
 */
export function checkReportInput({ commit, build, summary, results } = /** @type {any} */ ({})) {
  if (typeof commit !== 'string' || !/^[0-9a-fA-F]{7,64}$/.test(commit.trim())) {
    throw invalid('commit must be the tested commit as a hex sha (at least 7 characters), for example the output of git rev-parse HEAD.')
  }
  const buildLabel = build === undefined || build === null || (typeof build === 'string' && build.trim() === '') ? null : oneLine(build, 'build', LIMITS.build)
  const summaryText = optionalText(summary, 'summary', LIMITS.summary)
  if (!Array.isArray(results) || results.length === 0 || results.length > LIMITS.results) {
    throw invalid(`results must list 1 to ${LIMITS.results} criteria.`)
  }
  for (const [index, row] of results.entries()) {
    const where = `results[${index}]`
    if (row === null || typeof row !== 'object' || Array.isArray(row)) throw invalid(`${where} must be an object.`)
    if (typeof row.criterion !== 'string' || row.criterion.trim() === '' || row.criterion.length > LIMITS.criterion) {
      throw invalid(`${where}.criterion must be nonblank and at most ${LIMITS.criterion} characters.`)
    }
    if (!QA_RESULTS.includes(row.result)) throw invalid(`${where}.result must be one of ${QA_RESULTS.join(', ')}.`)
    optionalText(row.note, `${where}.note`, LIMITS.note)
    if (!Array.isArray(row.evidence) || row.evidence.length === 0 || row.evidence.length > LIMITS.evidencePerResult) {
      throw invalid(`${where}.evidence must list 1 to ${LIMITS.evidencePerResult} items: every Pass, Fail or Not checked result needs evidence (for Not checked, say why).`)
    }
  }
  return { commit: commit.trim().toLowerCase(), build: buildLabel, summary: summaryText, results }
}
