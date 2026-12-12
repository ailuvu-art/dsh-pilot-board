/** Shared PR/MR discovery, CLI creation, snapshots, and session binding. */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { applySnapshot, createArgs, firstUrl, refOf } from './model.mjs'

const signal = () => AbortSignal.timeout(10_000)
const firstLine = text => String(text ?? '').split('\n').map(line => line.trim()).find(Boolean)

export const sameRepo = (a, b) => ['forge', 'host', 'owner', 'name'].every(key =>
  typeof a?.[key] === 'string' && a[key].toLowerCase() === b?.[key]?.toLowerCase())

/** A failed provider read leaves an existing link intact for Retry. */
export async function readSnapshot(ctx, ref) {
  try {
    const result = await ctx.forge.fetchChecks(ref, signal())
    if (!result?.ref) return result ?? { message: 'The host did not return PR/MR status.' }
    if (!sameRepo(result.ref.repository, ctx.repo) || result.ref.number !== ref.number
      || result.headBranch !== ctx.branch || result.baseBranch !== ctx.baseBranch) {
      return { code: 'mismatch', message: `The host PR/MR does not match ${ctx.branch} → ${ctx.baseBranch}.` }
    }
    return result
  } catch (error) {
    return { message: String(error?.message ?? error) }
  }
}

/** Keep the reference even when fetching the host's status fails. */
export function updateSnapshot(ctx, snapshot) {
  if (snapshot.ref) ctx.row = applySnapshot(ctx.row, snapshot, ctx.now())
  else ctx.row = { ...ctx.row, stateError: `${snapshot.code ? `${snapshot.code}: ` : ''}${snapshot.message}`.slice(0, 500) }
}

export async function requireReadiness({ forge, repo }) {
  const status = await forge.readiness({ forge: repo.forge, host: repo.host }, signal())
  if (status.state === 'ready') return null
  const signIn = status.state === 'unauthenticated'
  const reason = status.message ?? `The forge is not ready on ${repo.host}.`
  return {
    reason: signIn && status.signIn?.command ? `${reason} Run: ${status.signIn.command}` : reason,
    signIn,
  }
}

async function runCreate(ctx) {
  let tmp
  try {
    if (ctx.repo.forge === 'github') {
      tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rb-forge-'))
      await fs.writeFile(path.join(tmp, 'body.md'), ctx.text.body, { mode: 0o600 })
    }
    const { command, args } = createArgs({
      forge: ctx.repo.forge, repository: ctx.repo, branch: ctx.branch, baseBranch: ctx.baseBranch,
      ...ctx.text, bodyFile: tmp && path.join(tmp, 'body.md'),
    })
    return { command, ...await ctx.ports.run(command, args, { cwd: ctx.root ?? ctx.commonDir }) }
  } finally {
    if (tmp) await fs.rm(tmp, { recursive: true, force: true })
  }
}

/**
 * The open PR/MR for this branch into this base. `findByHead` lists every open
 * request from the branch, newest first, whatever its target, so each candidate
 * is verified against the board's base before it is used. A candidate that
 * cannot be read is not skipped silently: creating a duplicate beside it would be
 * wrong, so its error is raised instead.
 * @returns {Promise<{ ref: any, snapshot: any }|null>}
 */
async function findByHead(ctx) {
  const candidates = await ctx.forge.findByHead(ctx.repo, ctx.branch, signal())
  let unreadable = null
  for (const ref of Array.isArray(candidates) ? candidates : []) {
    if (!sameRepo(ref?.repository, ctx.repo)) continue
    const snapshot = await readSnapshot(ctx, ref)
    if (snapshot.ref && snapshot.state === 'open') return { ref, snapshot }
    if (!snapshot.ref && snapshot.code !== 'mismatch') unreadable ??= snapshot
  }
  if (unreadable) throw new Error(unreadable.message ?? 'Could not read an open PR/MR for this branch.')
  return null
}

/** Read a known request before pushing, including terminal or uncertain status. */
export async function readKnownRequest(ctx) {
  const ref = refOf(ctx.row)
  if (ref === null) return null
  const snapshot = await readSnapshot(ctx, ref)
  if (snapshot.code === 'mismatch') {
    // A recorded request for another head or base is not this branch's PR/MR:
    // forget it, so this action discovers or creates the right one.
    ctx.row = { ...ctx.row, number: null, url: null, state: 'none', stateError: snapshot.message }
    return null
  }
  return { ref, url: snapshot.url ?? ctx.row.url, snapshot }
}

async function locate(ctx) {
  const saved = refOf(ctx.row)
  if (saved !== null) {
    const snapshot = await readSnapshot(ctx, saved)
    if (snapshot.state === 'open' || (ctx.kind === 'merge' && snapshot.state === 'merged')) {
      return { ref: saved, url: snapshot.url, snapshot }
    }
    // A closed PR/MR cannot be merged: Merge (and its Retry) replaces it with a
    // new one below, as Open does; findByHead finds nothing for a closed head.
  }

  const found = await findByHead(ctx)
  if (found) return { ref: found.ref, url: found.snapshot.url ?? ctx.forge.changeRequestUrl?.(found.ref), snapshot: found.snapshot }
  const { command, exitCode, stdout, stderr } = await runCreate(ctx)
  const output = `${stdout}\n${stderr}`
  if (exitCode !== 0) {
    const again = /already exists/i.test(output) ? await findByHead(ctx) : null
    if (!again) throw new Error(firstLine(stderr) ?? firstLine(stdout) ?? `${command} exited with code ${exitCode}.`)
    return { ref: again.ref, url: again.snapshot.url ?? ctx.forge.changeRequestUrl?.(again.ref), snapshot: again.snapshot }
  }
  const url = firstUrl(output, ctx.repo.forge)
  const ref = url && ctx.forge.changeRequestFromUrl(url)
  if (!ref || !sameRepo(ref.repository, ctx.repo)) throw new Error(`Could not read the PR/MR URL from ${command} output.`)
  const snapshot = await readSnapshot(ctx, ref)
  // The request this run created is ours; a mismatch here means the host disagrees
  // about it, so it is not recorded as this branch's PR/MR.
  if (snapshot.code === 'mismatch') throw new Error(snapshot.message)
  return { ref, url, snapshot }
}

export async function openRequest(ctx, existing) {
  const { ref, url, snapshot } = existing ?? await locate(ctx)
  ctx.row = { ...ctx.row, number: ref.number, url: url ?? null }
  updateSnapshot(ctx, snapshot)
  try {
    const session = ctx.row.sessionId && ctx.ports.session?.(ctx.row.sessionId)
    if (session && ctx.row.url) await ctx.ports.forgeSession?.()?.track(session, ctx.row.url)
  } catch (error) {
    ctx.logger?.warn?.(`roadmap-board: could not track ${ctx.row.label}: ${String(error?.message ?? error)}`)
  }
  return { ref, snapshot }
}
