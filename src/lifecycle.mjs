/**
 * Session lifecycle → ledger (SPEC §5 auto-release, §7 feedback delivery).
 * Pure decision helpers are exported for tests; `wireLifecycle` binds them to ctx.
 */

/** @returns {string|null} release cause for a `turn/end` session event, or null when it must not release. */
export function releaseCauseForTurnEnd(event) {
  if (event?.type !== 'turn/end') return null
  const reason = event.data?.reason
  if (reason?.kind !== 'error') return null
  const detail = reason.error?.message ?? reason.error?.kind ?? reason.error?.code
  return detail ? `turn ended with error: ${String(detail).slice(0, 200)}` : 'turn ended with error'
}

/** SPEC §7 follow-up text. */
export function feedbackMessage(task, text) {
  return `[Roadmap review] Feedback on ${task.id} "${task.title}":\n${text}\nAddress it, then call roadmap_submit again.`
}

/**
 * Build the deliverFeedback port for the service.
 * @param {object} ctx Cordis context (needs sessionController in the web composition).
 * @param {(m: string) => void} log
 */
export function createFeedbackDelivery(ctx, log) {
  return async (sessionId, message) => {
    const controller = ctx.get?.('sessionController')
    if (controller?.resolveAgent === undefined) return { ok: false, code: 'no-session-controller' }
    const archived = ctx.get?.('workspaceRegistry')?.archivedSessionIds
    if (archived !== undefined && [...archived].includes(sessionId)) return { ok: false, code: 'session-archived' }
    let found
    try {
      found = await controller.resolveAgent(sessionId)
    } catch (error) {
      log(`roadmap-board: resolveAgent failed for ${sessionId}: ${String(error)}`)
      return { ok: false, code: 'resolve-failed' }
    }
    if (found === undefined || 'error' in found) return { ok: false, code: String(found?.error?.code ?? 'session/not-found') }
    let createUserMessage
    try {
      ;({ createUserMessage } = await import('@deepseek-ai/dsh-llm'))
    } catch {
      createUserMessage = (m) => Object.freeze({ id: crypto.randomUUID(), role: 'user', ...m })
    }
    found.agent.followup(createUserMessage({ content: [{ type: 'text', text: message }], source: { kind: 'user' } }))
    return { ok: true }
  }
}

/**
 * Wire DSH events to the service.
 * @param {object} ctx
 * @param {{ service: object, config: object, log: (m: string) => void }} deps
 */
export function wireLifecycle(ctx, { service, config, log }) {
  if (config.autoReleaseOnError) {
    ctx.on('session/event', (session, event) => {
      const cause = releaseCauseForTurnEnd(event)
      if (cause === null) return
      const sessionId = session?.header?.id ?? session?.id
      if (typeof sessionId !== 'string') return
      service.releaseSession(sessionId, cause).catch(e => log(`roadmap-board: auto-release failed: ${String(e)}`))
    }, { global: true })
  }
  ctx.on('workspace/session-archived', ({ sessionId }) => {
    service.releaseSession(sessionId, 'session archived').catch(e => log(`roadmap-board: archive release failed: ${String(e)}`))
  })
}
