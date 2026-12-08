/**
 * QA reports feature service (M5.1; docs/features/qa-reports.md).
 *
 * An agent on a task — the claim holder or a sub-agent it delegated to — files
 * an immutable report: the commit it tested (optional build label) and one
 * Pass / Fail / Not checked result per criterion, each with evidence. Reports
 * and evidence are never edited or deleted; a newer report supersedes, never
 * replaces, an older one. Evidence always names the report (and so the commit)
 * it belongs to. Report rows and evidence metadata live in the active domain;
 * evidence content lives in a lazily opened blob domain keyed by sha256.
 *
 * @typedef {import('./model.mjs').QaReport} QaReport
 * @typedef {import('./model.mjs').QaEvidence} QaEvidence
 * @typedef {import('./model.mjs').QaResultRow} QaResultRow
 * @typedef {import('./model.mjs').EvidenceRef} EvidenceRef
 * @typedef {import('./model.mjs').EvidenceKind} EvidenceKind
 * @typedef {import('./model.mjs').ReportRef} ReportRef
 * @typedef {import('./model.mjs').QaReportSummary} QaReportSummary
 * @typedef {import('../../core/service.mjs').RowTable} RowTable
 * @typedef {{ get: (key: string) => Promise<any>, put: (key: string, value: any) => Promise<void> }} BlobTable
 * @typedef {{
 *   projectForCwd: (cwd: string) => Promise<string>,
 *   projectGitDir: (projectId: string) => string,
 *   readView: (projectId: string) => Promise<any>,
 *   republish: (projectId: string) => void,
 *   serialize: <T>(projectId: string, fn: () => Promise<T>) => Promise<T>,
 *   parentOf?: (sessionId: string) => string|undefined,
 *   pilotTarget?: (projectId: string, lineage: string[], taskId: string) => Promise<{ id: string, branch: string|null }|null>,
 * }} QaPort
 */

import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { RoadmapError } from '../../core/errors.mjs'
import { fail } from './errors.mjs'
import {
  CANONICAL_UUID, EVIDENCE_KINDS, LIMITS, MAX_LINEAGE, checkReportInput, compareCreated, compareText, invalid, oneLine, optionalText,
  sniffImage, verdictOf,
} from './model.mjs'

const execFileAsync = promisify(execFile)

/**
 * The full sha of a commit named by a `refs/heads/<branch>` ref, a hex sha,
 * or an unambiguous hex prefix (at least 7 characters), or null when missing
 * or ambiguous. Hex prefixes use `rev-parse --disambiguate` so a branch or tag
 * named like the prefix never wins. Argv only, no shell.
 * @param {string} gitDir @param {string} commit @param {{ timeoutMs?: number }} [opts]
 */
export async function resolveCommit(gitDir, commit, { timeoutMs = 5000 } = {}) {
  const run = async (...args) => {
    try {
      const { stdout } = await execFileAsync('git', ['--git-dir', gitDir, ...args], {
        timeout: timeoutMs, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      })
      return stdout
    } catch (error) {
      if (error?.code === 1 || error?.code === 128) return null
      throw error
    }
  }
  if (typeof commit === 'string' && commit.startsWith('refs/heads/')) {
    const branch = commit.slice('refs/heads/'.length)
    // Git forbids `@{` and a bare `@`, not `@` itself (git-check-ref-format).
    if (branch === '' || branch === 'HEAD' || branch === '@' || branch.startsWith('-') || branch.includes('..') || branch.includes('@{') || /[\^~:?*[\\{\s\0]/.test(branch)) return null
    const sha = (await run('rev-parse', '--verify', '--quiet', `${commit}^{commit}`))?.trim() ?? ''
    return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null
  }
  if (typeof commit !== 'string' || !/^[0-9a-f]{7,64}$/.test(commit)) throw new TypeError('commit must be a hex sha of 7 to 64 characters')
  // Every object whose name starts with the prefix; keep the commits.
  const names = (await run('rev-parse', `--disambiguate=${commit}`) ?? '').split('\n').map(line => line.trim()).filter(line => /^[0-9a-f]{40,64}$/.test(line))
  // A prefix that matches this many objects is too short to name one commit.
  if (names.length === 0 || names.length > 16) return null
  const types = await Promise.all(names.map(name => run('cat-file', '-t', name)))
  const commits = names.filter((_, index) => types[index]?.trim() === 'commit')
  return commits.length === 1 ? commits[0] : null
}

/**
 * The service methods, over a narrow port (the kernel in production, a double in unit tests).
 * @param {object} options
 * @param {RowTable} [options.reports] `qa_reports` rows keyed by report ID
 * @param {RowTable} [options.evidence] `qa_evidence` metadata rows keyed by evidence ID
 * @param {BlobTable} [options.blobs] evidence content by `sha256-<hex>`
 * @param {QaPort} options.port
 * @param {{ gitTimeoutMs: number }} [options.config]
 * @param {{ resolveCommit: typeof resolveCommit }} [options.git]
 * @param {{ warn?: Function }} [options.logger]
 * @param {() => number} [options.now]
 * @param {(file: string) => Promise<{ size: number, isFile: () => boolean }>} [options.stat]
 * @param {(file: string) => Promise<Buffer>} [options.readFile]
 * @param {(file: string) => Promise<string>} [options.realpath]
 * @param {string[]} [options.scratchDirs] temporary directories evidence files may come from, besides the working directory
 */
export function createQaReports({
  reports, evidence, blobs, port: service, config, git = { resolveCommit }, logger, now = Date.now,
  stat = file => fs.stat(file), readFile = file => fs.readFile(file), realpath = file => fs.realpath(file),
  scratchDirs = [os.tmpdir(), '/tmp'],
} = {}) {
  if (service === undefined || service === null) throw new TypeError('createQaReports needs a port')
  const gitOptions = { timeoutMs: config?.gitTimeoutMs ?? 5000 }
  /** IDs reserved by writes in flight. */
  const pendingIds = new Set()
  /** Reports being filed; `close()` waits for them so an unload never cuts one in half. */
  const inFlight = new Set()
  let closed = false
  const closing = () => new RoadmapError('unavailable', 'The roadmap host is closing; file the report again after it restarts.', 503)
  /** Writes run on the project's write slot (kernel.serialize), so `at` keeps submission order. */
  const serialize = service.serialize

  /**
   * The caller, then the sessions it was delegated from: `caller.parent` comes
   * from the DSH session header of the tool call, the rest from `parentOf`.
   * @param {{ sessionId: string, parent?: string }} caller @returns {string[]}
   */
  function lineageOf(caller) {
    const out = [caller.sessionId]
    let next = caller.parent
    while (typeof next === 'string' && next !== '' && out.length <= MAX_LINEAGE && !out.includes(next)) {
      out.push(next)
      next = service.parentOf?.(next)
    }
    return out
  }

  const available = () => reports !== undefined && reports !== null && evidence !== undefined && evidence !== null && blobs !== undefined && blobs !== null
  const requireStorage = () => {
    if (!available()) throw new RoadmapError('unavailable', 'QA report storage is unavailable.', 503)
  }

  /** @param {string} key @param {any} row @param {string} projectId */
  function isReportRow(key, row, projectId) {
    return row?.id === key && row.projectId === projectId && typeof row.taskId === 'string' && typeof row.commit === 'string'
      && Number.isFinite(row.at) && Array.isArray(row.results)
  }

  /** @param {string} key @param {any} row @param {string} projectId */
  function isEvidenceRow(key, row, projectId) {
    return row?.id === key && row.projectId === projectId && typeof row.reportId === 'string' && EVIDENCE_KINDS.includes(row.kind)
      && typeof row.blob === 'string'
  }

  /** Every report of a project, grouped by task, oldest first. @param {string} projectId @returns {Map<string, QaReport[]>} */
  function byTask(projectId) {
    /** @type {Map<string, QaReport[]>} */
    const grouped = new Map()
    if (!available()) return grouped
    for (const [key, row] of reports.entries()) {
      if (!isReportRow(key, row, projectId)) continue
      if (!grouped.has(row.taskId)) grouped.set(row.taskId, [])
      grouped.get(row.taskId).push(row)
    }
    for (const group of grouped.values()) group.sort(compareCreated)
    return grouped
  }

  /** @param {QaReport} row @returns {ReportRef} */
  const refOf = row => ({ id: row.id, commit: row.commit, build: row.build ?? null, at: row.at })

  /**
   * A report with where it stands among its task's reports: the newest is
   * latest; any other is superseded by the next newer one.
   * @param {QaReport} row @param {QaReport[]} group oldest first @returns {QaReportSummary}
   */
  function summaryOf(row, group) {
    const index = group.findIndex(item => item.id === row.id)
    const next = index >= 0 && index < group.length - 1 ? group[index + 1] : null
    return { ...structuredClone(row), verdict: verdictOf(row.results), latest: next === null, supersededBy: next === null ? null : refOf(next) }
  }

  /**
   * The task the caller works on: its own in-progress claim, or one held by a
   * session it was delegated from.
   * @param {any} view @param {string[]} lineage caller first, then its parents
   */
  function taskOfLineage(view, lineage) {
    for (const sessionId of lineage) {
      for (const milestone of view.milestones ?? []) {
        for (const task of milestone.tasks ?? []) {
          if (task.claim?.sessionId === sessionId && task.status === 'in_progress') return task
        }
      }
    }
    return null
  }

  /**
   * Read one evidence item's input into what is stored.
   * @param {any} item @param {string} where @param {string} cwd
   * @returns {Promise<{ title: string, kind: EvidenceKind, mediaType: string, content: string, length: number, bytes: number }>}
   */
  async function readEvidence(item, where, cwd) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) throw invalid(`${where} must be an object with a title and either text or path.`)
    const title = oneLine(item.title, `${where}.title`, LIMITS.title)
    const hasText = item.text !== undefined && item.text !== null
    const hasPath = item.path !== undefined && item.path !== null
    if (hasText === hasPath) throw invalid(`${where} needs exactly one of text or path.`)
    if (hasText) {
      if (typeof item.text !== 'string' || item.text.trim() === '' || item.text.length > LIMITS.text) {
        throw invalid(`${where}.text must be nonblank and at most ${LIMITS.text} characters.`)
      }
      return { title, kind: 'text', mediaType: 'text/plain', content: item.text, length: item.text.length, bytes: Buffer.byteLength(item.text) }
    }
    if (typeof item.path !== 'string' || item.path.trim() === '' || item.path.includes('\0')) throw invalid(`${where}.path must be a file path.`)
    const file = await allowedFile(path.resolve(cwd, item.path), where, cwd)
    let info
    try {
      info = await stat(file)
    } catch (error) {
      throw invalid(`${where}.path ${file} cannot be read: ${String(error?.code ?? error?.message ?? error)}.`)
    }
    if (!info.isFile()) throw invalid(`${where}.path ${file} is not a regular file.`)
    // The largest file kept is an image; text is bounded in characters below (UTF-8 is at most 4 bytes each).
    if (info.size > Math.max(LIMITS.imageBytes, LIMITS.text * 4)) throw invalid(`${where}.path ${file} is too large (${info.size} bytes).`)
    let bytes
    try {
      bytes = await readFile(file)
    } catch (error) {
      throw invalid(`${where}.path ${file} cannot be read: ${String(error?.code ?? error?.message ?? error)}.`)
    }
    const image = sniffImage(bytes)
    if (image !== null) {
      if (bytes.length > LIMITS.imageBytes) throw invalid(`${where}.path ${file} is an image over ${LIMITS.imageBytes} bytes.`)
      return { title, kind: 'image', mediaType: image, content: bytes.toString('base64'), length: bytes.length, bytes: bytes.length }
    }
    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw invalid(`${where}.path ${file} is neither a PNG, JPEG, GIF or WebP image nor UTF-8 text.`)
    }
    if (text.includes('\0')) throw invalid(`${where}.path ${file} is neither a PNG, JPEG, GIF or WebP image nor UTF-8 text.`)
    if (text.trim() === '' || text.length > LIMITS.text) throw invalid(`${where}.path ${file} must hold nonblank text of at most ${LIMITS.text} characters.`)
    return { title, kind: 'text', mediaType: 'text/plain', content: text, length: text.length, bytes: bytes.length }
  }

  /** Real path of `dir`, or null when it does not exist. @param {string} dir */
  const realDir = dir => realpath(dir).catch(() => null)

  /**
   * The real path of an evidence file, which must lie inside the session's
   * working directory or a temporary directory: evidence is copied for good,
   * so a stray path must not copy anything else on the machine.
   * @param {string} file @param {string} where @param {string} cwd
   */
  async function allowedFile(file, where, cwd) {
    let real
    try {
      real = await realpath(file)
    } catch (error) {
      throw invalid(`${where}.path ${file} cannot be read: ${String(error?.code ?? error?.message ?? error)}.`)
    }
    const roots = (await Promise.all([cwd, ...scratchDirs].map(realDir))).filter(dir => typeof dir === 'string')
    if (!roots.some(root => real === root || real.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`))) {
      throw invalid(`${where}.path ${file} is outside the working directory and the temporary directory; evidence files must be inside one of them.`)
    }
    return real
  }

  /** A fresh UUID no stored row or write in flight uses. @param {RowTable} rows @param {string} what */
  function newId(rows, what) {
    const id = randomUUID()
    if (pendingIds.has(id) || rows.get(id) !== undefined) throw new RoadmapError(`${what}-id-collision`, `Could not allocate a unique ${what} ID.`, 500)
    pendingIds.add(id)
    return id
  }

  const api = {
    /**
     * File a QA report on the caller's task (M5.1). Everything is validated and
     * read before anything is written; evidence rows go first, so a report is
     * only listed once all of its evidence exists.
     * @param {{ sessionId: string, cwd: string, parent?: string }} caller `parent`: the session that delegated to the caller
     * @param {{ commit: unknown, build?: unknown, summary?: unknown, results: unknown, taskId?: unknown }} input
     * @returns {Promise<QaReportSummary & { superseded: ReportRef|null }>}
     */
    async report(caller, input = /** @type {any} */ ({})) {
      const sessionId = caller?.sessionId
      if (typeof sessionId !== 'string' || sessionId === '') throw fail('invalid-transition', 'the tool call has no session id')
      const { commit, build: buildLabel, summary: summaryText, results } = checkReportInput(input ?? {})
      let requestedTaskId = null
      if (input?.taskId !== undefined && input?.taskId !== null) {
        if (typeof input.taskId !== 'string') throw invalid('task_id must be a string.')
        if (input.taskId.trim() !== '') requestedTaskId = input.taskId.trim()
      }
      const resolveTarget = async (pid, chain) => {
        const holder = taskOfLineage(await service.readView(pid), chain)
        if (holder !== null) {
          if (requestedTaskId !== null && holder.id !== requestedTaskId) {
            throw fail('not-claim-holder', `This session works on ${holder.id}, not ${requestedTaskId}; nothing was filed.`)
          }
          return { id: holder.id, branch: holder.claim?.branch ?? null }
        }
        if (requestedTaskId !== null && typeof service.pilotTarget === 'function') {
          const piloted = await service.pilotTarget(pid, chain, requestedTaskId)
          if (piloted !== null && piloted !== undefined) return { id: piloted.id, branch: piloted.branch ?? null }
        }
        return null
      }
      const cwd = caller.cwd
      const projectId = await service.projectForCwd(cwd)
      requireStorage()
      const lineage = lineageOf(caller)
      const target = await resolveTarget(projectId, lineage)
      if (target === null) {
        throw fail('not-claim-holder', 'Filing a QA report needs an in-progress task claim held by this session or by the session that delegated to it.')
      }
      const full = await git.resolveCommit(service.projectGitDir(projectId), commit, gitOptions)
      if (full === null) throw fail('unknown-commit', `Commit ${commit} is not in this repository. Commit the tested state and report its sha.`)

      // Read every evidence item before writing anything.
      let total = 0
      const prepared = []
      for (const [index, row] of results.entries()) {
        const items = []
        for (const [position, item] of row.evidence.entries()) {
          const read = await readEvidence(item, `results[${index}].evidence[${position}]`, cwd)
          total += read.bytes
          if (total > LIMITS.reportBytes) throw invalid(`A report's evidence is at most ${LIMITS.reportBytes} bytes in total.`)
          items.push(read)
        }
        prepared.push({ criterion: row.criterion.trim(), result: row.result, note: optionalText(row.note, 'note', LIMITS.note), items })
      }

      return serialize(projectId, async () => {
        if (closed) throw closing()
        requireStorage()
        // The claim may have changed while files were read: check it again, in order.
        const holder = await resolveTarget(projectId, lineage)
        if (holder?.id !== target.id) {
          throw fail('not-claim-holder', holder === null
            ? `Task ${target.id} is no longer in progress for this session; nothing was filed.`
            : `This session now works on ${holder.id}, not ${target.id}; nothing was filed. Report again for ${holder.id} if intended.`)
        }
        const earlier = byTask(projectId).get(target.id) ?? []
        const previous = earlier.at(-1) ?? null
        // Strictly after the previous report, so "latest" never depends on a clock tie.
        const at = Math.max(now(), (previous?.at ?? 0) + 1)
        const reportId = newId(reports, 'qa-report')
        /** @type {string[]} */
        const reserved = [reportId]
        try {
          /** @type {QaResultRow[]} */
          const rows = []
          for (const row of prepared) {
            /** @type {EvidenceRef[]} */
            const refs = []
            for (const item of row.items) {
              const id = newId(evidence, 'evidence')
              reserved.push(id)
              // Content first, stored once per distinct content.
              const sha256 = createHash('sha256').update(item.content).digest('hex')
              const blob = `sha256-${sha256}`
              const known = await blobs.get(blob)
              if (known?.sha256 !== sha256 || typeof known.content !== 'string') await blobs.put(blob, { sha256, content: item.content, at })
              /** @type {QaEvidence} */
              const stored = {
                id, projectId, taskId: target.id, reportId, title: item.title, kind: item.kind, mediaType: item.mediaType,
                length: item.length, blob, at,
              }
              await evidence.put(id, stored)
              refs.push({ id, title: item.title, kind: item.kind, mediaType: item.mediaType, length: item.length })
            }
            rows.push({ criterion: row.criterion, result: row.result, note: row.note, evidence: refs })
          }
          /** @type {QaReport} */
          const stored = {
            id: reportId, projectId, taskId: target.id, commit: full, build: buildLabel, branch: holder.branch ?? null,
            summary: summaryText, results: rows, author: sessionId, at,
          }
          await reports.put(reportId, stored)
          service.republish(projectId)
          const summaryRow = summaryOf(stored, [...earlier, stored])
          return { ...summaryRow, superseded: previous === null ? null : refOf(previous) }
        } finally {
          for (const id of reserved) pendingIds.delete(id)
        }
      })
    },

    /**
     * Every report of a project (or one task), without evidence content;
     * newest first within a task.
     * @param {{ projectId: string, taskId?: string }} query @returns {{ reports: QaReportSummary[] }}
     */
    list({ projectId, taskId }) {
      service.projectGitDir(projectId) // unknown-project 404
      const out = []
      const groups = [...byTask(projectId).entries()].sort(([a], [b]) => compareText(a, b))
      for (const [id, group] of groups) {
        if (taskId !== undefined && id !== taskId) continue
        for (const row of [...group].reverse()) out.push(summaryOf(row, group))
      }
      return { reports: out }
    },

    /**
     * Current commit SHA of a task's own branch, or null when the task has no
     * distinct branch or the branch ref is gone.
     * @param {{ projectId: string, taskId: string }} query @returns {Promise<string|null>}
     */
    async taskBranchHead({ projectId, taskId }) {
      const gitDir = service.projectGitDir(projectId) // unknown-project 404
      if (typeof taskId !== 'string' || taskId === '') return null
      const view = await service.readView(projectId)
      const task = [...(view.milestones?.flatMap(m => m.tasks ?? []) ?? []), ...(view.removedTasks ?? [])].find(item => item.id === taskId) ?? null
      const branch = task?.target?.branch
      if (typeof branch !== 'string' || branch === '' || branch === view.project?.baseBranch) return null
      try {
        return await git.resolveCommit(gitDir, `refs/heads/${branch}`, gitOptions)
      } catch (error) {
        // A git timeout or unexpected exit must not hide the reports; the banner shows no HEAD instead.
        logger?.warn?.(`roadmap-board: cannot resolve ${branch} for ${taskId}: ${String(error?.message ?? error)}`)
        return null
      }
    },

    /** One report with its standing. @param {{ projectId: string, reportId: string }} query @returns {QaReportSummary} */
    get({ projectId, reportId }) {
      if (typeof reportId !== 'string' || !CANONICAL_UUID.test(reportId)) throw fail('invalid-qa-report-id', 'A canonical QA report UUID is required.')
      service.projectGitDir(projectId)
      requireStorage()
      const row = reports.get(reportId)
      if (!isReportRow(reportId, row, projectId)) throw fail('unknown-qa-report', 'QA report not found in this project.')
      return summaryOf(row, byTask(projectId).get(row.taskId) ?? [row])
    },

    /**
     * One evidence item with its content and the report it belongs to, so a
     * reader always sees which commit/build it supports and whether that report
     * is still the latest.
     * @param {{ projectId: string, evidenceId: string }} query
     */
    async evidence({ projectId, evidenceId }) {
      if (typeof evidenceId !== 'string' || !CANONICAL_UUID.test(evidenceId)) throw fail('invalid-evidence-id', 'A canonical evidence UUID is required.')
      service.projectGitDir(projectId)
      requireStorage()
      const row = evidence.get(evidenceId)
      if (!isEvidenceRow(evidenceId, row, projectId)) throw fail('unknown-evidence', 'Evidence not found in this project.')
      const report = reports.get(row.reportId)
      if (!isReportRow(row.reportId, report, projectId)) throw fail('unknown-evidence', 'Evidence not found in this project.')
      const standing = summaryOf(report, byTask(projectId).get(report.taskId) ?? [report])
      if (row.syncedWithoutBlob === true) {
        throw fail('qa-evidence-not-synced', `Evidence "${row.title}" was not synced across machines.`)
      }
      const content = await blobs.get(row.blob)
      if (typeof content?.content !== 'string' || `sha256-${content.sha256}` !== row.blob) {
        throw new RoadmapError('unavailable', `The content of evidence ${row.id} is missing from storage.`, 503)
      }
      return {
        ...structuredClone(row),
        content: content.content,
        report: { ...refOf(report), taskId: report.taskId, latest: standing.latest, supersededBy: standing.supersededBy },
      }
    },
  }

  const file = api.report
  /** File a report unless closing; tracked so `close()` can wait for it. */
  api.report = async (caller, input) => {
    if (closed) throw closing()
    const filing = file(caller, input)
    inFlight.add(filing)
    try {
      return await filing
    } finally {
      inFlight.delete(filing)
    }
  }
  /** Refuse new reports and wait for the ones being filed. */
  api.close = async () => {
    closed = true
    await Promise.allSettled([...inFlight])
  }
  return api
}

/**
 * The feature's `extendService` hook: the QA methods on the RoadmapService
 * facade, built on the kernel port only.
 * @param {import('../../core/service.mjs').Kernel} kernel
 * @param {{ qaReports?: RowTable, qaEvidence?: RowTable, qaBlobs?: BlobTable, sessionParent?: (sessionId: string) => string|undefined, pilotPorts?: Record<string, any>, git?: any }} deps
 */
export function extendService(kernel, { qaReports, qaEvidence, qaBlobs, sessionParent, pilotPorts, git } = {}) {
  const { requireRecord, readRoadmap, viewOf } = kernel
  const qa = createQaReports({
    reports: qaReports, evidence: qaEvidence, blobs: qaBlobs, config: kernel.config, now: kernel.now, logger: kernel.logger,
    ...(typeof git?.resolveCommit === 'function' ? { git } : {}),
    port: {
      projectForCwd: kernel.projectForCwd,
      projectGitDir: projectId => requireRecord(projectId).commonDir,
      readView: async (projectId) => {
        const record = requireRecord(projectId)
        return viewOf(record, await readRoadmap(record))
      },
      republish: kernel.republishShown,
      serialize: kernel.serialize,
      parentOf: sessionParent,
      pilotTarget: (projectId, lineage, taskId) => pilotPorts?.pilotTarget?.(projectId, lineage, taskId) ?? null,
    },
  })
  if (pilotPorts) {
    pilotPorts.listQaReports = projectId => qa.list({ projectId })
    pilotPorts.qaReportsOf = pilotPorts.listQaReports
  }
  return {
    close: qa.close,
    reportQa: qa.report,
    listQaReports: qa.list,
    taskBranchHead: qa.taskBranchHead,
    getQaReport: qa.get,
    getQaEvidence: qa.evidence,
  }
}
