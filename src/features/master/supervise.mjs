/**
 * Message or stop a session working on this project's tasks — only on the
 * human's request (spec 2026-12-01-master-agent §3). A target must be in the
 * activity tree of a claimed task; the Master itself is never a target.
 */
import { fail } from './errors.mjs'
import { supervisable } from './read.mjs'

const PREFIX = '[Roadmap master]'

export function createSupervisor({ port, ports }) {
  async function target(projectId, masterId, sessionId) {
    const ids = supervisable(await port.readView(projectId), id => ports.activityOf?.(id) ?? null)
    if (typeof sessionId !== 'string' || sessionId === masterId || !ids.has(sessionId)) {
      throw fail('session-not-supervisable', `Session ${String(sessionId)} is not working on a task of this project; see master_activity.`)
    }
    return sessionId
  }
  return {
    async message({ projectId, sessionId: masterId }, { sessionId, text }) {
      if (typeof text !== 'string' || text.trim() === '') throw fail('invalid-master-message', 'text must be nonblank.')
      const id = await target(projectId, masterId, sessionId)
      if (typeof ports.sessions?.deliver !== 'function') throw fail('master-unavailable', 'DSH sessions are not available on this Host yet; retry.')
      const result = await ports.sessions.deliver(id, `${PREFIX} ${text.trim()}`)
      return result?.ok === true ? `Delivered to ${id}.` : `Not delivered to ${id}: ${String(result?.code ?? 'unknown')}.`
    },
    async stop({ projectId, sessionId: masterId }, { sessionId }) {
      const id = await target(projectId, masterId, sessionId)
      if (typeof ports.sessions?.cancel !== 'function') throw fail('master-unavailable', 'Stopping sessions is not available on this Host yet; retry.')
      if (typeof ports.sessions.available === 'function' && !ports.sessions.available()) throw fail('master-unavailable', 'DSH sessions are not available on this Host yet; retry.')
      // The turn tracker is best effort (unknown after a restart counts as idle), so the
      // cancel is always sent; only the answer depends on what the tracker last saw.
      const running = typeof ports.sessions.isBusy === 'function' ? ports.sessions.isBusy(id) : true
      try {
        await ports.sessions.cancel(id)
      } catch (error) {
        // DSH answers not-found for any session that is not loaded (idle after a restart, or
        // gone), and agent-busy for a sub-agent session its parent's routing owns.
        if (error?.code === 'session/not-found') return `Nothing to stop: ${id} has no running turn (not loaded).`
        if (error?.code === 'session/agent-busy') return `Not stopped: ${id} is a sub-agent session owned by its parent; stop the parent session instead.`
        throw error
      }
      return running === false ? `Asked ${id} to stop; it did not look busy.` : `Stopped the running turn of ${id}.`
    },
  }
}
