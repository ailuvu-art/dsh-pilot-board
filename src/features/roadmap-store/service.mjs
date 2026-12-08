/**
 * Stored roadmaps (M12.2; docs/features/roadmap-store.md §3, §5, §6, §8).
 *
 * Every write runs inside `kernel.serialize(projectId, …)`: read the stored
 * document, compare `baseVersion` (409 on a stale write, nothing written),
 * apply one pure edit from `src/core/roadmap-doc.mjs`, verify the whole
 * document (structure, dependencies, caps, Markdown round-trip), write it with
 * `version + 1`, then publish the recomputed view to every open board.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { atomicWriteFile } from '../../core/atomic-write.mjs'
import { RoadmapError } from '../../core/errors.mjs'
import { commitFileToBase as commitFileToBaseDefault } from '../../core/git-commit.mjs'
import * as gitModule from '../../core/git.mjs'
import { fold } from '../../core/ledger.mjs'
import { normalizeFreeText } from '../../core/roadmap-text.mjs'
import {
  DOC_BYTES_MAX, addMilestoneDoc, addTaskDoc, emptyRoadmapDoc, removeMilestoneDoc, removeTaskDoc, reorderMilestones, reorderTasks,
  updateMilestoneDoc, updateTaskDoc, validateDoc,
} from '../../core/roadmap-doc.mjs'
import { importRoadmapMarkdown, renderRoadmapMarkdown } from '../../core/roadmap-markdown.mjs'
import { sourceOf } from '../../core/view.mjs'
import { fail } from './errors.mjs'

const sha = text => createHash('sha256').update(text, 'utf8').digest('hex')
/** Codes a verification error keeps; any other (dependency rules) is an invalid edit. */
const KEPT_CODES = new Set(['duplicate-roadmap-id', 'roadmap-invalid', 'task-active', 'task-has-dependents', 'invalid-roadmap-edit'])

/** The host's local calendar day, `YYYY-MM-DD`. @param {number} at */
function localDay(at) {
  const date = new Date(at)
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * @param {import('../../core/service.mjs').Kernel} kernel
 * @param {{ git?: typeof gitModule, commitFileToBase?: typeof commitFileToBaseDefault }} [deps]
 */
export function extendService(kernel, deps = {}) {
  const git = deps.git ?? gitModule
  const commitFileToBase = deps.commitFileToBase ?? commitFileToBaseDefault
  const gitOptions = { timeoutMs: kernel.config.gitTimeoutMs }

  /** Throw the first verification error of a document about to be written. */
  function assertValid(doc, taskStates) {
    const { errors } = validateDoc(doc, { taskStates, markdownCompat: false })
    const bytes = Buffer.byteLength(JSON.stringify(doc), 'utf8')
    if (errors.length === 0 && bytes <= DOC_BYTES_MAX) return
    if (errors.length === 0) {
      throw fail('invalid-roadmap-edit', `The stored roadmap is ${bytes} bytes; the limit is ${DOC_BYTES_MAX}.`)
    }
    const first = errors[0]
    const code = KEPT_CODES.has(first.code) ? first.code : 'invalid-roadmap-edit'
    throw fail(code, first.message, { errors })
  }

  /** `409 roadmap-version-conflict` unless `base` is the stored version (0 when none). */
  function assertBaseVersion(current, base) {
    const version = current?.version ?? 0
    if (base !== version) {
      throw fail('roadmap-version-conflict', `The roadmap changed (version ${version}); reload it and try again.`, { version, roadmap: current })
    }
  }

  /** Ledger states by task id, and every id an allocation must skip. */
  async function contextOf(projectId, record) {
    const folded = fold(record.events, record.checkpoints)
    const taskStates = new Map([...folded].map(([id, state]) => [id, state.status]))
    const reserved = new Set([...folded.keys(), ...await kernel.feedbackReservations(projectId)])
    return { taskStates, reserved }
  }

  /** Store a new document version and publish the recomputed view. Inside the slot. */
  async function store(projectId, current, doc, taskStates) {
    const next = { ...doc, projectId, version: (current?.version ?? 0) + 1, updatedAt: kernel.now() }
    assertValid(next, taskStates)
    await kernel.writeRoadmapDoc(projectId, next)
    return next
  }

  /** Recompute and publish the project's view (no git head throttle). */
  const publishNow = projectId => kernel.refresh(projectId, { force: true })

  /**
   * One db-mode document edit: source guard, version check, the pure edit, verify, write, publish.
   * @param {string} projectId @param {unknown} baseVersion
   * @param {(doc: any, context: { taskStates: Map<string, string>, reserved: Set<string>, record: any }) => { doc: any } & Record<string, unknown>} change
   */
  function edit(projectId, baseVersion, change) {
    kernel.requireRecord(projectId)
    return kernel.serialize(projectId, async () => {
      const record = kernel.requireRecord(projectId)
      if (sourceOf(record) !== 'db') throw fail('roadmap-source-git', 'This project reads its roadmap from git; switch it to the database to edit it here.')
      const current = await kernel.readRoadmapDoc(projectId)
      assertBaseVersion(current, baseVersion)
      const context = await contextOf(projectId, record)
      const base = current ?? emptyRoadmapDoc({ projectId, title: record.repoName, now: kernel.now() })
      const { doc, ...extra } = change(base, { ...context, record })
      const roadmap = await store(projectId, current, doc, context.taskStates)
      const view = await publishNow(projectId)
      return { ...view, roadmap, ...extra }
    })
  }

  /** The base-branch roadmap file, or `503 roadmap-missing`. */
  async function readGitFile(record) {
    let file = null
    try {
      file = await git.readBaseFile(record.commonDir, record.baseBranch, record.roadmapPath, gitOptions)
    } catch (error) {
      kernel.logger?.warn?.(`roadmap-board: cannot read ${record.roadmapPath} on ${record.baseBranch}: ${String(error?.message ?? error)}`)
    }
    if (file === null || file === undefined || typeof file.text !== 'string') {
      throw fail('roadmap-missing', `No ${record.roadmapPath} on branch ${record.baseBranch}.`)
    }
    return file
  }

  /** `<main worktree>/<roadmapPath>`, refusing an escaping path or a symlink on the way. */
  async function exportTarget(record) {
    const root = (typeof git.mainWorktreeRoot === 'function' ? git : gitModule).mainWorktreeRoot(record.commonDir)
    if (root === null) throw fail('no-working-tree', 'The project has no main working tree to write into.')
    const target = path.resolve(root, record.roadmapPath)
    const relative = path.relative(root, target)
    if (relative === '' || relative.split(path.sep)[0] === '..' || path.isAbsolute(relative)) {
      throw fail('roadmap-invalid', `${record.roadmapPath} is outside the working tree.`)
    }
    let walked = root
    for (const part of relative.split(path.sep)) {
      walked = path.join(walked, part)
      const info = await fs.lstat(walked).catch(() => null)
      if (info === null) break
      if (info.isSymbolicLink()) throw fail('roadmap-invalid', `${record.roadmapPath} crosses a symbolic link; export refused.`)
    }
    return { root, target }
  }

  /** Render the document to the working tree, or commit it to the base branch first (§5.3 step 2). Inside the slot. */
  async function exportToTree(record, doc, commitToBase) {
    const text = renderRoadmapMarkdown(doc)
    const { root, target } = await exportTarget(record)
    let commit = null
    let warnings = []
    if (commitToBase) {
      const expected = await git.baseHead(record.commonDir, record.baseBranch, gitOptions)
      const result = await commitFileToBase(root, {
        commonDir: record.commonDir, baseBranch: record.baseBranch, filePath: record.roadmapPath, text, expected,
        message: `roadmap: export ${record.roadmapPath} from the database (v${doc.version})`,
      }, gitOptions)
      if (!result.ok) throw fail('base-busy', `Cannot commit to ${record.baseBranch}: ${result.reason}.`)
      commit = result.commit
      warnings = result.warnings ?? []
    } else {
      await fs.mkdir(path.dirname(target), { recursive: true })
      await atomicWriteFile(target, text)
    }
    return { path: target, bytes: Buffer.byteLength(text, 'utf8'), commit, warnings }
  }

  /** Import Markdown into a new document version (both modes). Inside the slot. */
  async function importInto(projectId, record, current, { from = 'git', markdown } = {}) {
    let text
    let meta
    if (from === 'git') {
      const file = await readGitFile(record)
      text = file.text
      meta = { source: 'git', commit: file.commit ?? null, path: record.roadmapPath }
    } else if (from === 'worktree') {
      const { target } = await exportTarget(record)
      text = await fs.readFile(target, 'utf8').catch(() => null)
      if (text === null) throw fail('roadmap-missing', `No ${record.roadmapPath} in the main working tree.`)
      meta = { source: 'worktree', commit: null, path: record.roadmapPath }
    } else if (from === 'markdown') {
      if (typeof markdown !== 'string') throw new RoadmapError('bad-request', '"markdown" must be a string when from is "markdown".', 400)
      text = markdown
      meta = { source: 'markdown', commit: null, path: record.roadmapPath }
    } else {
      throw new RoadmapError('bad-request', '"from" must be "git", "worktree" or "markdown".', 400)
    }
    const imported = importRoadmapMarkdown(text, { projectId, now: kernel.now(), fileHash: sha(text), title: record.repoName, ...meta })
    const { taskStates } = await contextOf(projectId, record)
    return store(projectId, current, imported, taskStates)
  }

  /** Write the project record's source and bump its config version. Inside the slot. */
  async function setSource(record, source) {
    const next = { ...record, roadmapSource: source, configVersion: (record.configVersion ?? 1) + 1, updatedAt: kernel.now() }
    await kernel.table.put(record.projectId, next)
    kernel.setWatchEnabled(record.projectId, source === 'git')
  }

  return {
    /** `GET /roadmap`: the stored document, read-only. */
    async roadmapDocument(projectId) {
      const record = kernel.requireRecord(projectId)
      const roadmap = await kernel.readRoadmapDoc(projectId)
      return { source: sourceOf(record), version: roadmap?.version ?? 0, roadmap }
    },

    /** Switch the project between 'git' and 'db' (§5.2, §5.3). */
    roadmapSetSource(projectId, input) {
      kernel.requireRecord(projectId)
      return kernel.serialize(projectId, async () => {
        const record = kernel.requireRecord(projectId)
        const current = await kernel.readRoadmapDoc(projectId)
        if (input.source === sourceOf(record)) return { ...await publishNow(projectId), roadmap: current }
        kernel.assertNotIntegrating(projectId)
        kernel.assertConfigVersion(record, input.baseConfigVersion)
        let roadmap = current
        let warnings = []
        if (input.source === 'db') {
          const mode = input.mode ?? (current === null ? 'import' : 'existing')
          if (mode === 'existing') {
            if (current === null) throw fail('roadmap-empty', 'No database roadmap exists yet; import ROADMAP.md or start empty.')
          } else if (mode === 'import') {
            if (current !== null || input.baseVersion !== undefined) assertBaseVersion(current, input.baseVersion)
            roadmap = await importInto(projectId, record, current, { from: 'git' })
          } else if (mode === 'empty') {
            if (current !== null && input.allowOverwrite !== true) {
              throw fail('roadmap-empty', 'A database roadmap already exists; pass allowOverwrite and its baseVersion to replace it.', { version: current.version })
            }
            if (current !== null) assertBaseVersion(current, input.baseVersion)
            roadmap = await store(projectId, current, emptyRoadmapDoc({ projectId, title: record.repoName, now: kernel.now() }), new Map())
          } else {
            throw new RoadmapError('bad-request', '"mode" must be "import", "existing" or "empty".', 400)
          }
        } else if (input.exportToFile === true || input.commitToBase === true) {
          if (current === null) throw fail('roadmap-empty', 'No database roadmap to export.')
          warnings = (await exportToTree(record, current, input.commitToBase === true)).warnings
        }
        // Document (or file) first, then the record: a crash between them leaves the source unchanged.
        await setSource(record, input.source)
        return { ...await publishNow(projectId), roadmap, ...(warnings.length > 0 ? { warnings } : {}) }
      })
    },

    /** Import Markdown into the stored document, in either mode (§8.1). */
    roadmapImport(projectId, { baseVersion, from, markdown }) {
      kernel.requireRecord(projectId)
      return kernel.serialize(projectId, async () => {
        const record = kernel.requireRecord(projectId)
        const current = await kernel.readRoadmapDoc(projectId)
        assertBaseVersion(current, baseVersion)
        const roadmap = await importInto(projectId, record, current, { from, markdown })
        return { ...await publishNow(projectId), roadmap }
      })
    },

    /** Canonical Markdown of the stored document, or the base-branch file. */
    async roadmapExport(projectId, { source } = {}) {
      const record = kernel.requireRecord(projectId)
      const from = source ?? sourceOf(record)
      const filename = path.posix.basename(record.roadmapPath)
      if (from === 'git') return { markdown: (await readGitFile(record)).text, version: null, filename }
      const doc = await kernel.readRoadmapDoc(projectId)
      if (doc === null) throw fail('roadmap-empty', 'No database roadmap to export.')
      return { markdown: renderRoadmapMarkdown(doc), version: doc.version, filename }
    },

    /** Write the stored document to `<main worktree>/<roadmapPath>`, optionally as a base-branch commit. */
    roadmapExportFile(projectId, { commitToBase = false } = {}) {
      kernel.requireRecord(projectId)
      return kernel.serialize(projectId, async () => {
        const record = kernel.requireRecord(projectId)
        const doc = await kernel.readRoadmapDoc(projectId)
        if (doc === null) throw fail('roadmap-empty', 'No database roadmap to export.')
        const written = await exportToTree(record, doc, commitToBase === true)
        return { ...written, view: await publishNow(projectId) }
      })
    },

    roadmapSetMeta: (projectId, { baseVersion, title, preamble }) => edit(projectId, baseVersion, doc => ({
      doc: {
        ...doc,
        // Same normalization as every other edit: a form value may end in a newline; a blank title is no title.
        title: title === undefined ? doc.title : title === null ? null : (title.trim() || null),
        preamble: preamble === undefined ? doc.preamble : normalizeFreeText(preamble),
      },
    })),

    roadmapAddMilestone: (projectId, { baseVersion, ...input }) => edit(projectId, baseVersion, (doc, { reserved }) => addMilestoneDoc(doc, input, { reserved })),

    roadmapUpdateMilestone: (projectId, milestoneId, { baseVersion, ...patch }) =>
      edit(projectId, baseVersion, doc => updateMilestoneDoc(doc, milestoneId, patch, { today: localDay(kernel.now()) })),

    roadmapRemoveMilestone: (projectId, milestoneId, { baseVersion }) => edit(projectId, baseVersion, (doc, { taskStates }) => {
      // A running merge is checked first, matching the kernel's precedence.
      for (const task of doc.milestones.find(entry => entry.id === milestoneId)?.tasks ?? []) kernel.assertNotIntegrating(projectId, task.id)
      return removeMilestoneDoc(doc, milestoneId, { taskStates })
    }),

    roadmapOrderMilestones: (projectId, { baseVersion, milestoneIds }) => edit(projectId, baseVersion, doc => reorderMilestones(doc, milestoneIds)),

    roadmapAddTask: (projectId, milestoneId, { baseVersion, ...input }) =>
      edit(projectId, baseVersion, (doc, { reserved }) => addTaskDoc(doc, milestoneId, input, { reserved })),

    roadmapUpdateTask: (projectId, taskId, { baseVersion, ...patch }) => edit(projectId, baseVersion, doc => updateTaskDoc(doc, taskId, patch)),

    roadmapRemoveTask: (projectId, taskId, { baseVersion }) => edit(projectId, baseVersion, (doc, { taskStates }) => {
      kernel.assertNotIntegrating(projectId, taskId)
      return removeTaskDoc(doc, taskId, { taskStates })
    }),

    roadmapOrderTasks: (projectId, milestoneId, { baseVersion, taskIds }) =>
      edit(projectId, baseVersion, doc => reorderTasks(doc, milestoneId, taskIds)),
  }
}
