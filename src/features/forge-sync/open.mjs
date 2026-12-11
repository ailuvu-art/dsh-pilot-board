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
      return { message: `The host PR/MR does not match ${ctx.branch} → ${ctx.baseBranch}.` }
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

const findByHead = async ctx => (await ctx.forge.findByHead(ctx.repo, ctx.branch, signal()))[0]

/** Read a known request before pushing, including terminal or uncertain status. */
export async function readKnownRequest(ctx) {
  const ref = refOf(ctx.row)
  if (ref === null) return null
  const snapshot = await readSnapshot(ctx, ref)
  return { ref, url: snapshot.url ?? ctx.row.url, snapshot }
}

async function locate(ctx) {
  const saved = refOf(ctx.row)
  if (saved !== null) {
    const snapshot = await readSnapshot(ctx, saved)
    if (snapshot.state === 'open' || (ctx.kind === 'merge' && snapshot.state === 'merged')) {
      return { ref: saved, url: snapshot.url, snapshot }
    }
    // findByHead lists open requests only. Keep a known closed one for Merge's
    // refusal (Open is the explicit way to replace it).
    if (ctx.kind === 'merge' && snapshot.state === 'closed') return { ref: saved, url: snapshot.url, snapshot }
  }

  let ref = await findByHead(ctx)
  let url = null
  if (!ref) {
    const { command, exitCode, stdout, stderr } = await runCreate(ctx)
    const output = `${stdout}\n${stderr}`
    if (exitCode !== 0) {
      if (/already exists/i.test(output)) ref = await findByHead(ctx)
      if (!ref) throw new Error(firstLine(stderr) ?? firstLine(stdout) ?? `${command} exited with code ${exitCode}.`)
    } else {
      url = firstUrl(output, ctx.repo.forge)
      ref = url && ctx.forge.changeRequestFromUrl(url)
      if (!ref || !sameRepo(ref.repository, ctx.repo)) {
        throw new Error(`Could not read the PR/MR URL from ${command} output.`)
      }
    }
  }
  if (!sameRepo(ref.repository, ctx.repo)) throw new Error('The host returned a PR/MR for a different repository.')
  url ??= ctx.forge.changeRequestUrl?.(ref)
  return { ref, url, snapshot: await readSnapshot(ctx, ref) }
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
