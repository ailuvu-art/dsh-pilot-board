/**
 * One persistent Master session per project (spec 2026-12-01-master-agent §1–2):
 * created on first open at the project root, reused, replaced by New
 * conversation; the `master` model selection applies to new sessions only.
 */
import { fail } from './errors.mjs'
import { isBlankBoard, masterKickoff } from './prompt.mjs'

const DEFAULT = Object.freeze({ kind: 'default' })
/** MasterInfo carries every pending proposal and only this many of the most recent closed ones (the pane shows exactly that). */
export const CLOSED_PROPOSALS_SHOWN = 10
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

export function createSessionManager({ table, proposals, ports, port, now }) {
  const sessions = () => {
    const s = ports.sessions
    if (s === undefined || s.available?.() !== true) throw fail('master-unavailable', 'DSH sessions are not available on this Host yet; retry.')
    return s
  }
  const row = projectId => table.get(projectId) ?? { projectId, sessionId: null, previous: [], model: DEFAULT, sessionModel: null, updatedAt: 0 }
  const routeOf = selection => (selection.kind === 'route'
    ? { provider: selection.provider, model: selection.model, ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) }
    : null)

  async function info(projectId) {
    const current = row(projectId)
    let state = 'none'
    let reason = null
    if (current.sessionId !== null) {
      const s = ports.sessions
      if (s === undefined) [state, reason] = ['unavailable', 'DSH sessions are not available on this Host yet.']
      else if (s.isArchived(current.sessionId)) [state, reason] = ['unavailable', 'The Master session is archived.']
      else if (!(await s.exists(current.sessionId))) [state, reason] = ['unavailable', 'The Master session no longer exists.']
      else state = 'ready'
    }
    return {
      sessionId: current.sessionId, previous: [...current.previous], state, reason, model: current.model,
      modelPending: current.sessionId !== null && !same(current.model, current.sessionModel ?? DEFAULT),
      proposals: shownProposals(projectId),
    }
  }

  /** Newest first: all pending proposals, then the most recent closed ones. */
  function shownProposals(projectId) {
    const all = proposals.list(projectId)
    const closed = all.filter(p => p.status !== 'pending').slice(0, CLOSED_PROPOSALS_SHOWN)
    const keep = new Set(closed)
    return all.filter(p => p.status === 'pending' || keep.has(p))
  }

  /** A session that exists in DSH but is not stored as the Master: name it so the human can find it. */
  const orphaned = (sessionId, why, cause) => Object.assign(
    fail('master-session-unavailable', `Master session ${sessionId} was created but could not be set up (${why}); it is not the Master and can be archived.`),
    cause === undefined ? {} : { cause },
  )

  async function create(projectId, current) {
    const s = sessions()
    const root = port.rootOf(projectId)
    if (root === null) throw fail('master-unavailable', 'The project has no main working tree.')
    const sessionId = await s.create(root)
    let delivered
    try {
      const route = routeOf(current.model)
      if (route !== null) await s.selectModel(sessionId, route)
      const view = await port.readView(projectId)
      delivered = await s.deliver(sessionId, masterKickoff({ repoName: view?.project?.repoName ?? projectId, empty: isBlankBoard(view) }))
    } catch (error) {
      throw orphaned(sessionId, String(error?.message ?? error), error)
    }
    if (delivered?.ok !== true) throw orphaned(sessionId, `rules not delivered: ${String(delivered?.code ?? 'unknown')}`)
    const previous = current.sessionId === null ? current.previous : [...current.previous, current.sessionId]
    await table.put(projectId, { ...current, sessionId, previous, sessionModel: current.model, updatedAt: now() })
    return sessionId
  }

  async function validSelection(projectId, selection) {
    if (selection?.kind === 'default') return DEFAULT
    if (selection?.kind !== 'route' || typeof selection.provider !== 'string' || typeof selection.model !== 'string') {
      throw fail('invalid-master-model', 'A model selection is { kind: "default" } or { kind: "route", provider, model, reasoningEffort? }.')
    }
    if (ports.agents === undefined) throw fail('master-unavailable', 'The model catalog is not available on this Host yet; retry.')
    const catalog = await ports.agents.models?.(projectId)
    const choice = catalog?.choices?.find(entry => entry.provider === selection.provider && entry.model === selection.model)
    const effort = selection.reasoningEffort
    const refused = choice === undefined
      ? 'not in the live catalog'
      : effort !== undefined && (typeof effort !== 'string' || !(choice.efforts ?? []).some(e => e.id === effort))
        ? `reasoning effort ${JSON.stringify(effort)} is not offered`
        : await ports.modelsPort?.check?.(routeOf(selection))
    if (refused) throw fail('master-model-unavailable', `${selection.provider}/${selection.model} is unavailable: ${refused}`)
    return { kind: 'route', ...routeOf(selection) }
  }

  async function writeModel(projectId, selection) {
    const model = await validSelection(projectId, selection)
    await table.put(projectId, { ...row(projectId), model, updatedAt: now() })
  }

  return {
    info,
    open: projectId => port.serialize(projectId, async () => {
      const current = row(projectId)
      if (current.sessionId === null) {
        await create(projectId, current)
        port.republish(projectId)
      }
      return info(projectId)
    }),
    newConversation: projectId => port.serialize(projectId, async () => {
      const current = row(projectId)
      await create(projectId, current)
      if (current.sessionId !== null) await proposals.staleAllOf(projectId, current.sessionId, 'A new Master conversation started.')
      port.republish(projectId)
      return info(projectId)
    }),
    setModel: (projectId, selection) => port.serialize(projectId, async () => {
      await writeModel(projectId, selection)
      return info(projectId)
    }),
    /** Unserialized: for callers already on the project's write slot (a confirmed model-map proposal). */
    writeModel,
    validSelection,
    modelOf: projectId => row(projectId).model,
    /**
     * Inside a write slot: the gate ran before the slot, so New conversation may
     * have replaced the caller meanwhile. not-master unless it is still the Master.
     */
    requireCurrent(projectId, sessionId) {
      if (row(projectId).sessionId !== sessionId) throw fail('not-master', 'This session is no longer the Master of the project: a new Master conversation started.')
    },
    /** The caller's project, when the caller is that project's Master session; otherwise not-master. */
    async gate(caller) {
      let projectId
      try {
        projectId = await port.projectForCwd(caller?.cwd)
      } catch (error) {
        if (error?.code !== 'not-a-project') throw error
        projectId = null
      }
      const current = projectId === null || projectId === undefined ? undefined : table.get(projectId)
      if (typeof current?.sessionId !== 'string' || current.sessionId !== caller?.sessionId) {
        throw fail('not-master', 'Only the Master session of this project can use master_* tools. Open the Master chat on the board.')
      }
      return { projectId, sessionId: caller.sessionId }
    },
  }
}
