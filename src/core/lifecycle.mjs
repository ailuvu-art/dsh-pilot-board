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

/** @returns {import('../features/questions/model.mjs').QuestionDelivery} */
export function createQuestionDelivery(ctx, isDisposed = () => false) {
  const get = name => ctx.get?.(name)
  const archived = id => [...(get('workspaceRegistry')?.archivedSessionIds ?? [])].includes(id)
  const persistence = () => get('sessionPersistence')
  const canVerify = () => typeof persistence()?.open === 'function' && typeof get('sessions')?.flush === 'function'
  const ownsSession = (agent, id) => (agent?.session?.header?.id ?? agent?.session?.id) === id

  return {
    async prepare(sessionId) {
      const controller = get('sessionController')
      if (isDisposed() || archived(sessionId) || !canVerify() || typeof controller?.resolveAgent !== 'function') return { ok: false }
      const found = await controller.resolveAgent(sessionId)
      const agent = found?.agent
      const available = () => !isDisposed() && !archived(sessionId) && canVerify()
        && typeof get('sessionController')?.resolveAgent === 'function' && ownsSession(agent, sessionId)
        && get('sessions')?.get?.(sessionId) === agent.session && typeof agent.followup === 'function'
      if (!available()) return { ok: false }
      return {
        ok: true,
        send({ messageId, text }) {
          // Nothing asynchronous may happen between this check and followup.
          if (!available()) return { notEnqueued: true }
          // DSH's createUserMessage generates a fresh ID; pass the previously
          // persisted identity in the ordinary UserMessage shape instead.
          agent.followup({ id: messageId, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
        },
      }
    },
    async hasMessage(sessionId, messageId) {
      const store = persistence()
      const sessions = get('sessions')
      if (isDisposed() || typeof store?.open !== 'function' || typeof sessions?.get !== 'function') return false
      // Live writers may expose unflushed events. Flush only this session;
      // a cold JSONL session can be read directly (its writer is absent).
      const live = sessions.get(sessionId)
      if (live !== undefined && (typeof sessions.flush !== 'function' || await sessions.flush(live) !== true)) return false
      if (isDisposed()) return false
      const handle = await store.open(sessionId, 'read')
      try {
        const { events } = await handle.read()
        return events.some(event => event.type === 'agent/inbox/spliced'
          && event.data.target === 'next-turn'
          && event.data.inserted.some(message => message.role === 'user' && message.id === messageId))
      } finally {
        await handle.close()
      }
    },
  }
}

/** Sessions with a running turn, from `turn/start` / `turn/end` (best effort: unknown after a restart = idle). */
export function createTurnTracker() {
  const running = new Set()
  return {
    onEvent(session, event) {
      const id = session?.header?.id ?? session?.id
      if (typeof id !== 'string') return
      if (event?.type === 'turn/start') running.add(id)
      else if (event?.type === 'turn/end') running.delete(id)
    },
    isBusy: (id) => running.has(id),
  }
}

/**
 * The sessions port for src/features/start/service.mjs, built from DSH services (docs/DSH-API.md).
 * A new session joins the workspace of the repository root (created or reused,
 * so it is listed with the project), then moves into the task worktree.
 */
export function createSessionsPort(ctx, { tracker, deliver, cwdOf }) {
  const controller = () => ctx.get?.('sessionController')
  return {
    // workingDirectory.set is required too: without it a new session could be
    // created but never moved into the worktree (an orphan).
    available: () => typeof controller()?.create === 'function' && typeof controller()?.resolveAgent === 'function'
      && typeof ctx.get?.('workingDirectory')?.set === 'function',
    async create(root) {
      const registry = ctx.get?.('workspaceRegistry')
      const workspace = typeof registry?.create === 'function' ? await registry.create(root) : undefined
      const created = await controller().create(workspace === undefined ? { cwd: root } : { workspaceId: workspace.id })
      return created.sessionId
    },
    async setCwd(sessionId, dir) {
      const found = await controller().resolveAgent(sessionId)
      if (found === undefined || 'error' in found) throw new Error(`cannot resolve session ${sessionId}: ${String(found?.error?.code ?? 'session/not-found')}`)
      const wd = ctx.get?.('workingDirectory')
      if (typeof wd?.set !== 'function') throw new Error('the workingDirectory service is unavailable')
      await wd.set(found.agent, dir)
    },
    isArchived: (id) => [...(ctx.get?.('workspaceRegistry')?.archivedSessionIds ?? [])].includes(id),
    isBusy: (id) => tracker.isBusy(id),
    cwdOf,
    deliver,
    /** Live or cold: true unless sessionQuery reports it missing (same call shape as cwdOfSession). */
    async exists(id) {
      if (ctx.get?.('sessions')?.get?.(id) !== undefined) return true
      const query = ctx.get?.('sessionQuery')
      if (query?.inspectSession === undefined) return true
      try {
        await query.inspectSession(id, () => undefined)
        return true
      } catch (error) {
        return error?.code !== 'SESSION_QUERY_SESSION_NOT_FOUND'
      }
    },
    /** Pin a model on one session only (agent.model.select does not save the DSH default). */
    async selectModel(sessionId, route) {
      const found = await controller().resolveAgent(sessionId)
      if (found === undefined || 'error' in found) throw new Error(`cannot resolve session ${sessionId}: ${String(found?.error?.code ?? 'session/not-found')}`)
      await found.agent.model.select(route)
    },
    /** Stop the session's running turn; its inbox is kept. */
    async cancel(sessionId) {
      await controller().cancel({ sessionId })
    },
  }
}

/**
 * Wire DSH events to the service.
 * @param {object} ctx
 * @param {{ service: object, config: object, log: (m: string) => void, tracker?: ReturnType<typeof createTurnTracker>,
 *           activity?: { onEvent: (session: unknown, event: unknown) => void, touch: () => void } }} deps
 */
export function wireLifecycle(ctx, { service, config, log, tracker, activity }) {
  if (config.autoReleaseOnError) {
    ctx.on('session/event', (session, event) => {
      const cause = releaseCauseForTurnEnd(event)
      if (cause === null) return
      const sessionId = session?.header?.id ?? session?.id
      if (typeof sessionId !== 'string') return
      service.releaseSession(sessionId, cause).catch(e => log(`roadmap-board: auto-release failed: ${String(e)}`))
    }, { global: true })
  }
  if (tracker !== undefined) ctx.on('session/event', (session, event) => tracker.onEvent(session, event), { global: true })
  if (activity !== undefined) {
    ctx.on('session/event', (session, event) => {
      try {
        activity.onEvent(session, event)
      } catch (error) {
        log(`roadmap-board: activity event failed: ${String(error?.message ?? error)}`)
      }
    }, { global: true })
    // Archived sub-agents leave the tree; an unarchived one comes back once the
    // registry has dropped its id (it fires this event before that write).
    ctx.on('workspace/session-unarchiving', ({ sessionId } = {}) => {
      let tries = 0
      const check = () => {
        try {
          const ids = ctx.get?.('workspaceRegistry')?.archivedSessionIds
          if (ids === undefined || ![...ids].includes(sessionId) || ++tries >= 50) activity.touch()
          else setTimeout(check, 100).unref?.()
        } catch (error) {
          // The registry can be unloading; the next event refreshes the tree.
          log(`roadmap-board: activity unarchive check failed: ${String(error?.message ?? error)}`)
        }
      }
      setTimeout(check, 0).unref?.()
    })
  }
  ctx.on('workspace/session-archived', ({ sessionId }) => {
    activity?.touch()
    service.releaseSession(sessionId, 'session archived').catch(e => log(`roadmap-board: archive release failed: ${String(e)}`))
  })
}
