import { spawn } from 'node:child_process'

import * as gitModule from './git.mjs'
import { DETAIL_MAX } from './ledger.mjs'

/** Most output a check may print before it is stopped. */
const CHECK_OUTPUT_MAX = 16 * 1024 * 1024

/** A failure reason followed by as much of the output's end as fits. @param {string} reason @param {string} output */
const failure = (reason, output) => ({ ok: false, output: `${reason}\n${rawTail(output, DETAIL_MAX - reason.length - 1)}` })

/** The end of a long text, at most `max` characters. */
function rawTail(text, max = DETAIL_MAX) {
  const value = String(text ?? '')
  if (max <= 0) return ''
  if (max === 1 && value.length > 1) return '…'
  return value.length <= max ? value : `…${value.slice(-(max - 1))}`
}

/**
 * Run the project's check in a shell in `cwd`. Never throws.
 * @param {string} command @param {string} cwd @param {{ timeoutMs: number, signal?: AbortSignal }} options
 * @returns {Promise<{ ok: boolean, output: string }>}
 */
export function runCheck(command, cwd, { timeoutMs, signal }) {
  return new Promise((resolve) => {
    /** @type {string|null} why the run was stopped early */
    let stopped = null
    let settled = false
    let size = 0
    let stdout = ''
    let stderr = ''
    const finish = (/** @type {{ ok: boolean, output: string }} */ result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }
    let child
    try {
      // Own process group, so a timeout also stops anything the check started.
      child = spawn('/bin/sh', ['-c', command], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      return resolve(failure(`could not start: ${String(error?.message ?? error)}`, ''))
    }
    const stop = (/** @type {string} */ reason) => {
      if (stopped !== null) return
      stopped = reason
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch (error) {
        if (error?.code !== 'ESRCH') child.kill('SIGKILL')
      }
    }
    const timer = setTimeout(() => stop(`timed out after ${timeoutMs} ms`), timeoutMs)
    const onAbort = () => stop('stopped')
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    // Decoded streams keep a multi-byte character split across chunks whole;
    // the cap therefore counts characters (UTF-16 code units).
    const collect = (/** @type {'out'|'err'} */ stream) => (/** @type {string} */ chunk) => {
      if (stopped !== null) return
      size += chunk.length
      if (size > CHECK_OUTPUT_MAX) return stop('output exceeded 16 MB')
      if (stream === 'out') stdout += chunk
      else stderr += chunk
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', collect('out'))
    child.stderr.on('data', collect('err'))
    child.on('error', error => finish(failure(`could not start: ${String(error?.message ?? error)}`, `${stdout}${stderr}`)))
    child.on('close', (code, signal) => {
      const output = `${stdout}${stderr}`
      if (stopped !== null) return finish(failure(stopped, output))
      if (code === 0) return finish({ ok: true, output: rawTail(output) })
      finish(failure(code === null ? `killed by ${signal}` : `exit code ${code}`, output))
    })
  })
}

/** @param {{ message?: string, conflicts: string[] }} result */
const conflictDetail = result => [result.message, ...result.conflicts.map(file => `conflict: ${file}`)].filter(Boolean).join('\n')

/** @param {{ exists: boolean, branch: string|null, dirty: string[], operation: string|null }} status @param {string} branch */
function notReady(status, branch) {
  if (status.operation !== null) return `a ${status.operation} is in progress`
  if (status.branch !== branch) return `it is on ${status.branch ?? 'a detached HEAD'}, not ${branch}`
  if (status.dirty.length > 0) return `it has uncommitted changes: ${status.dirty.slice(0, 10).join(', ')}`
  return null
}

/** Normalize line endings and trim the retained output. */
export function tail(text, max = DETAIL_MAX) {
  return rawTail(String(text ?? '').replace(/\r\n?/g, '\n').trim(), max)
}

/**
 * Integrate a confirmed branch. Persistence callbacks default to no-ops: callers
 * can record verification debt before rebase and the verified merge before cleanup.
 * The missing-branch recovery via `mergedEarlier` returns `already-merged` directly,
 * without calling `onVerifiedMerge` again.
 */
export async function runMergePipeline({
  project, target, verificationPending = false, config, git = gitModule, check = runCheck, checks = new Set(),
  halted = () => false, onStep: step = () => {}, onPendingVerification = async () => {},
  mergedEarlier = async () => null, missingBranchMessage, revalidate, onVerifiedMerge = async () => true,
}) {
  const gitOptions = { timeoutMs: config.gitTimeoutMs }
  const { branch, worktree, mergeTitle } = target
  const base = project.baseBranch
  const record = (outcome, text, extra = {}) => ({ outcome, text, ...extra })

  if (halted('preflight')) return { outcome: 'halted' }

  const root = git.mainWorktreeRoot(project.commonDir)
  if (root === null) return record('blocked', 'The repository has no main working tree (bare repository). Nothing was changed.')
  const main = await git.worktreeStatus(root, gitOptions)
  const mainProblem = notReady(main, base)
  if (mainProblem !== null) return record('blocked', `The main working tree ${root} is not ready: ${mainProblem}. Nothing was changed.`)
  const baseTip = await git.branchHead(root, base, gitOptions)
  const baseMatches = tip => tip !== null && git.checkoutMatches(root, project.commonDir, base, tip, gitOptions)
  if (!(await baseMatches(baseTip))) return record('blocked', 'The base checkout or commit changed. Nothing was merged.')
  let taskTip = await git.branchHead(root, branch, gitOptions)
  const wantedTree = () => worktree ? git.integrationWorktree(root, worktree, project.commonDir, branch, gitOptions) : null
  const tree = await wantedTree()
  if (tree === false) return record('blocked', `Path ${worktree} is not the registered task worktree. Nothing was changed.`)
  const taskMatches = async () => (await git.branchHead(root, branch, gitOptions)) === taskTip &&
    (await wantedTree()) === tree && (tree === null || await git.checkoutMatches(tree, project.commonDir, branch, taskTip, gitOptions))
  if (taskTip === null) {
    const prior = !verificationPending && await mergedEarlier(root, base)
    if (prior && await baseMatches(baseTip)) {
      return { outcome: 'already-merged', base, commit: prior.commit, notes: ['Already merged earlier; nothing else to clean up.'],
        cleanup: { worktree: { state: 'absent', path: worktree || null }, branch: { state: 'removed', name: branch } } }
    }
    return record('blocked', missingBranchMessage ?? `Branch ${branch} does not exist. Nothing was changed.`)
  }
  if (tree !== null) {
    const problem = notReady(await git.worktreeStatus(tree, gitOptions), branch)
    if (problem !== null) return record('blocked', `The task worktree ${worktree} is not ready: ${problem}. Nothing was changed.`)
  }

  const already = await git.commitInBranch(root, taskTip, base, gitOptions)
  if (!already && tree !== null) {
    if (halted('rebase')) return { outcome: 'halted' }
    step('rebase')
    if (!(await baseMatches(baseTip)) || !(await taskMatches())) return record('blocked', 'The base or task checkout changed before rebase.')
    // Persist the debt before Git may rewrite the branch (including unload or an uncertain Git failure).
    const mayRewrite = !(await git.commitInBranch(root, baseTip, branch, gitOptions))
    if (mayRewrite && project.verifyCommand !== '' && !verificationPending) {
      await onPendingVerification()
    }
    if (halted('rebase')) return { outcome: 'halted' }
    if (!(await baseMatches(baseTip)) || !(await taskMatches())) return record('blocked', 'The base or task checkout changed before rebase.')
    const result = await git.rebaseOnto(tree, base, { ...gitOptions, commonDir: project.commonDir, baseTip, taskTip, taskBranch: branch })
    if (!result.ok) return record('conflict', `Rebasing ${branch} onto ${base} stopped; it was aborted and nothing changed.`, { detail: conflictDetail(result), verificationPending: Boolean(verificationPending) })
    verificationPending ||= result.changed && project.verifyCommand !== ''
    taskTip = result.tip
  }
  if (verificationPending && project.verifyCommand !== '') {
    if (tree === null || !(await taskMatches())) return record('blocked', 'Verification is owed, but the registered task worktree or tip is unavailable.')
    if (halted('check')) return { outcome: 'halted' }
    step('check')
    const controller = new AbortController()
    checks.add(controller)
    let checked
    try {
      checked = await check(project.verifyCommand, tree, { timeoutMs: config.verifyTimeoutMs, signal: controller.signal })
    } finally {
      checks.delete(controller)
    }
    if (halted('the merge')) return { outcome: 'halted' }
    if (!checked.ok) return record('check-failed', `The check failed after rebasing ${branch} onto ${base}; nothing was merged. The branch keeps the rebase.`, { detail: checked.output, verificationPending: true })
  }

  if (halted('the merge')) return { outcome: 'halted' }
  if (!(await revalidate()) || !(await baseMatches(baseTip)) || !(await taskMatches()) ||
      (tree !== null && notReady(await git.worktreeStatus(tree, gitOptions), branch) !== null)) {
    return record('blocked', 'The confirmed settings, base checkout, or task checkout changed. Nothing was merged.')
  }
  if (halted('the merge')) return { outcome: 'halted' }

  let commit = baseTip
  let notes = []
  let checkoutRepairRequired = false
  if (!already) {
    step('merge')
    const merged = await git.mergeNoFf(root, branch, mergeTitle, { ...gitOptions, commonDir: project.commonDir, baseBranch: base, baseTip, taskTip })
    if (!merged.ok) return record('conflict', `Merging ${branch} into ${base} stopped; it was aborted.`, { detail: conflictDetail(merged) })
    commit = merged.commit
    notes = merged.warnings ?? []
    checkoutRepairRequired = merged.checkoutRepairRequired === true
  }
  if (!(await baseMatches(commit)) || !(await git.commitInBranch(root, taskTip, base, gitOptions))) {
    return record('blocked', 'Could not verify that the base checkout contains the exact task tip; cleanup was skipped.')
  }

  const summary = already ? `${branch} was already in ${base}.` : `Merged ${branch} into ${base} as ${String(commit).slice(0, 7)}.`
  if (!(await onVerifiedMerge({ commit, summary, notes: [...notes], already }))) return { outcome: 'halted' }
  // Per-item cleanup state for callers that must show what was left behind.
  const NOT_RUN = 'Cleanup did not run.'
  const cleanup = {
    worktree: tree === null ? { state: 'absent', path: worktree || null } : { state: 'kept', path: worktree, message: NOT_RUN },
    branch: { state: 'kept', name: branch, message: NOT_RUN },
  }
  const result = { outcome: already ? 'already-merged' : 'merged', base, commit, notes, text: summary, verificationPending: false, cleanup }
  if (checkoutRepairRequired) {
    for (const item of Object.values(cleanup)) if (item.message === NOT_RUN) item.message = 'Skipped: the base checkout needs repair.'
    return result
  }
  try {
    step('cleanup')
    if (!(await baseMatches(commit)) || !(await taskMatches()) || !(await git.commitInBranch(root, taskTip, base, gitOptions))) {
      throw new Error('The base or task checkout changed after merge.')
    }
    if (tree !== null) {
      const removed = await git.removeWorktree(root, tree, gitOptions)
      notes.push(removed.ok ? `Removed worktree ${worktree}.` : `Kept worktree ${worktree}: ${removed.message}`)
      cleanup.worktree = removed.ok ? { state: 'removed', path: worktree } : { state: 'kept', path: worktree, message: removed.message }
    }
    const deleted = await git.deleteBranch(root, branch, { ...gitOptions, commonDir: project.commonDir, baseBranch: base, baseTip: commit, taskTip })
    notes.push(deleted.ok ? `Deleted branch ${branch}.` : `Kept branch ${branch}: ${deleted.message}`)
    cleanup.branch = deleted.ok ? { state: 'removed', name: branch } : { state: 'kept', name: branch, message: deleted.message }
  } catch (error) {
    const message = `Cleanup stopped: ${String(error?.message ?? error)}`
    notes.push(message)
    for (const item of Object.values(cleanup)) if (item.message === NOT_RUN) item.message = message
  }
  return { ...result, detail: notes.join('\n') }
}
