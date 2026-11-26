/**
 * Agent activity on task cards (spec 2026-11-26-start-and-activity §2).
 *
 * An in-memory tracker of the claimant session of every claimed task and its
 * nested sub-agents: name, model (+effort), preset, and working/idle. Live
 * facts come from the global `session/event` feed; after a restart (or on
 * the first view of a claimant) the tree is rebuilt from `sessionQuery`.
 * Nothing is stored: the ledger and the storage schema do not change.
 *
 * `withActivity` wraps the RoadmapService for the HTTP/SSE layer: every
 * BoardView it returns carries `activity` on claimed tasks, and an activity
 * change pushes the project's view at most once per `intervalMs`.
 */

/** Task states that hold a claim (SPEC §5). */
const CLAIMED = new Set(['in_progress', 'blocked', 'review'])
/** Pause before a failed rebuild of one claimant is tried again. */
const RETRY_MS = 30_000
/** Guard against a parent cycle in hand-written or damaged headers. */
const MAX_DEPTH = 32

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => (typeof value === 'string' && value !== '' ? value : undefined)

/**
 * Fold one session's events into its latest activity facts. Unknown or
 * malformed events are skipped.
 * The label is read only from the session's own events (at or after
 * `ownFrom`): a forked child must not show its parent's descriptor label.
 * @param {readonly unknown[]} events
 * @param {{ ownFrom?: number }} [options]
 * @returns {{ provider?: string, model?: string, effort?: string, preset?: string, label?: string, working: boolean }}
 */
export function foldActivity(events, { ownFrom = 0 } = {}) {
  /** @type {Record<string, unknown>} */
  const out = { working: false }
  const list = Array.isArray(events) ? events : []
  const from = Number.isInteger(ownFrom) && ownFrom > 0 ? ownFrom : 0
  for (let i = 0; i < list.length; i += 1) {
    if (i < from && list[i]?.type === 'subagent/descriptor') continue
    applyFact(out, list[i])
  }
  for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key]
  return /** @type {any} */ (out)
}

/**
 * Apply one event to a fact record. Returns the fact group it touched, or null.
 * @param {Record<string, unknown>} facts @param {unknown} event
 * @returns {'model'|'preset'|'label'|'working'|null}
 */
function applyFact(facts, event) {
  if (!isRecord(event)) return null
  const data = isRecord(event.data) ? event.data : {}
  switch (event.type) {
    case 'model/selection': {
      if (!isRecord(event.data) || text(data.model) === undefined) return null
      facts.provider = text(data.provider)
      facts.model = text(data.model)
      facts.effort = text(data.reasoningEffort)
      return 'model'
    }
    case 'request/header': {
      // The route a request actually used: the only record of a default-route
      // session's model (DSH appends model/selection only on an explicit select).
      const config = isRecord(data.header) && isRecord(data.header.config) ? data.header.config : null
      if (config === null || text(config.model) === undefined) return null
      const defaulted = isRecord(data.header.adapterDefaults) && data.header.adapterDefaults.reasoningEffort === true
      facts.provider = text(config.provider)
      facts.model = text(config.model)
      facts.effort = defaulted ? undefined : text(config.reasoningEffort)
      return 'model'
    }
    case 'agent-preset/selected':
      if (text(data.agentPreset) === undefined) return null
      facts.preset = data.agentPreset
      return 'preset'
    case 'subagent/descriptor':
      if (text(data.label) === undefined) return null
      facts.label = data.label
      return 'label'
    case 'turn/start':
      facts.working = true
      return 'working'
    case 'turn/end':
      facts.working = false
      return 'working'
    default:
      return null
  }
}

/** Fields of each fact group, so one group is merged as a whole. */
const GROUPS = { model: ['provider', 'model', 'effort'], preset: ['preset'], label: ['label'], working: ['working'] }

/**
 * @typedef {{ sessionId: string, name: string, provider?: string, model?: string, effort?: string,
 *             preset?: string, state: 'working'|'idle', children: Activity[] }} Activity
 */

/**
 * @param {{
 *   query?: () => any,
 *   isLive?: (sessionId: string) => boolean,
 *   archived?: () => Iterable<string> | undefined,
 *   log?: (message: string) => void,
 *   now?: () => number,
 * }} [deps]
 */
export function createActivityTracker({ query = () => undefined, isLive = () => false, archived = () => undefined, log = () => {}, now = Date.now } = {}) {
  /**
   * @typedef {{ id: string, parent: string|null, createdAt: number, provider?: string, model?: string,
   *             effort?: string, preset?: string, label?: string, working: boolean,
   *             live: Set<string>, hydrated: boolean, failedAt: number|null, logged: boolean }} Node
   */
  /** @type {Map<string, Node>} */
  const nodes = new Map()
  /** @type {Map<string, Set<string>>} parent id → child ids */
  const children = new Map()
  /** @type {Map<string, { state: 'running'|'done'|'failed', at: number }>} claimant → rebuild state */
  const roots = new Map()
  /** @type {Set<() => void>} */
  const listeners = new Set()
  /** @type {Set<Promise<void>>} */
  const pending = new Set()
  /** One corpus listing shared by the rebuilds that start while it runs. */
  let listing = null

  function emit() {
    for (const fn of [...listeners]) {
      try {
        fn()
      } catch (error) {
        log(`roadmap-board: activity listener failed: ${String(error?.message ?? error)}`)
      }
    }
  }

  /** @param {() => Promise<void>} work */
  function track(work) {
    const run = work().catch(error => log(`roadmap-board: activity: ${String(error?.message ?? error)}`))
    pending.add(run)
    void run.finally(() => pending.delete(run))
  }

  /**
   * The node of a session header, created on first sight. A child is linked
   * only when the header marks it a subagent of its `parentSession`.
   * @param {any} header @returns {[Node, boolean]}
   */
  function nodeFor(header) {
    const id = header.id
    let node = nodes.get(id)
    const created = node === undefined
    if (node === undefined) {
      node = { id, parent: null, createdAt: Number(header.createdAt) || 0, working: false, live: new Set(), hydrated: false, failedAt: null, logged: false }
      nodes.set(id, node)
    }
    const parent = header.origin === 'subagent' ? text(header.parentSession) : undefined
    if (node.parent === null && parent !== undefined && parent !== id) {
      node.parent = parent
      let set = children.get(parent)
      if (set === undefined) children.set(parent, set = new Set())
      set.add(id)
    }
    if (Number(header.createdAt) > 0) node.createdAt = Number(header.createdAt)
    if (node.preset === undefined && text(header.agentPreset) !== undefined) node.preset = header.agentPreset
    return [node, created]
  }

  /** Whether the session is a claimant or below one. @param {string} id */
  function tracked(id) {
    let at = id
    for (let depth = 0; depth <= MAX_DEPTH && typeof at === 'string'; depth += 1) {
      if (roots.has(at)) return true
      at = nodes.get(at)?.parent ?? null
    }
    return false
  }

  /**
   * Merge folded log facts into a node; a group already seen live is kept.
   * @param {Node} node @param {ReturnType<typeof foldActivity>} folded
   */
  function merge(node, folded) {
    for (const [group, fields] of Object.entries(GROUPS)) {
      if (node.live.has(group)) continue
      if (group === 'working') {
        // An open turn in a stored log is a crash leftover unless the session is live.
        node.working = folded.working === true && isLive(node.id)
        continue
      }
      if (fields.every(field => folded[field] === undefined)) continue
      for (const field of fields) node[field] = folded[field]
    }
  }

  /** Read one session's facts: inspectSession (no clone) or readSession. @param {any} q @param {string} id */
  async function readFacts(q, id) {
    if (typeof q.inspectSession === 'function') {
      return q.inspectSession(id, (session) => foldActivity(
        typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : [],
        { ownFrom: session?.inheritedEventCount },
      ))
    }
    if (typeof q.readSession === 'function') {
      const read = await q.readSession(id)
      return foldActivity(read?.events, { ownFrom: read?.inheritedEventCount })
    }
    return null
  }

  /** Fill a node from its stored log once; a failed read is retried after a pause. @param {Node} node */
  function hydrate(node) {
    if (node.hydrated && (node.failedAt === null || now() - node.failedAt < RETRY_MS)) return
    const q = query()
    if (typeof q?.inspectSession !== 'function' && typeof q?.readSession !== 'function') return
    node.hydrated = true
    node.failedAt = null
    track(async () => {
      let folded
      try {
        folded = await readFacts(q, node.id)
      } catch (error) {
        node.failedAt = now()
        // Retried after a pause while viewed; logged once per session.
        if (!node.logged) log(`roadmap-board: activity: cannot read session ${node.id}: ${String(error?.message ?? error)}`)
        node.logged = true
        return
      }
      if (folded === null || folded === undefined) return
      merge(node, folded)
      emit()
    })
  }

  /** Rebuild the tree below one claimant from sessionQuery. @param {string} rootId */
  function rebuild(rootId) {
    const q = query()
    const list = typeof q?.filterSessions === 'function'
      ? () => q.filterSessions([])
      : (typeof q?.listSessions === 'function' ? () => q.listSessions() : null)
    if (list === null) return
    roots.set(rootId, { state: 'running', at: now() })
    if (listing === null) {
      // Only rebuilds started in this same synchronous pass (e.g. one board
      // view) join: a later claimant needs a listing taken after it was tracked.
      const run = Promise.resolve().then(list)
      listing = run
      void run.then(() => {}, () => {})
      queueMicrotask(() => { if (listing === run) listing = null })
    }
    const shared = listing
    track(async () => {
      let records
      try {
        records = await shared
      } catch (error) {
        roots.set(rootId, { state: 'failed', at: now() })
        throw new Error(`cannot list sessions for ${rootId}: ${String(error?.message ?? error)}`)
      }
      /** @type {Map<string, any[]>} */
      const byParent = new Map()
      let rootHeader
      for (const record of Array.isArray(records) ? records : []) {
        const h = record?.header
        if (typeof h?.id !== 'string') continue
        if (h.id === rootId) rootHeader = h
        if (h.origin !== 'subagent' || typeof h.parentSession !== 'string') continue
        let list = byParent.get(h.parentSession)
        if (list === undefined) byParent.set(h.parentSession, list = [])
        list.push(h)
      }
      const [root] = nodeFor(rootHeader ?? { id: rootId })
      const subtree = [root]
      const seen = new Set([rootId])
      for (let i = 0; i < subtree.length; i += 1) {
        for (const h of byParent.get(subtree[i].id) ?? []) {
          if (seen.has(h.id)) continue
          seen.add(h.id)
          subtree.push(nodeFor(h)[0])
        }
      }
      roots.set(rootId, { state: 'done', at: now() })
      for (const node of subtree) hydrate(node)
      emit()
    })
  }

  /**
   * @param {string} id @param {Set<string>} hidden @param {Set<string>} path @param {boolean} isRoot
   * @returns {Activity}
   */
  function render(id, hidden, path, isRoot) {
    const node = nodes.get(id)
    if (node !== undefined) hydrate(node)
    /** @type {Activity} */
    const out = { sessionId: id, name: isRoot ? 'main' : (node?.label ?? id.slice(0, 8)) }
    for (const field of ['provider', 'model', 'effort', 'preset']) if (node?.[field] !== undefined) out[field] = node[field]
    out.state = node?.working === true ? 'working' : 'idle'
    path.add(id)
    out.children = path.size > MAX_DEPTH ? [] : [...(children.get(id) ?? [])]
      .filter(child => !hidden.has(child) && !path.has(child))
      .map(child => nodes.get(child))
      .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
      .map(child => render(child.id, hidden, path, false))
    path.delete(id)
    return out
  }

  return {
    /**
     * Fold one `session/event` (global feed).
     * @param {any} session @param {any} event
     */
    onEvent(session, event) {
      const header = isRecord(session?.header) ? session.header : (typeof session?.id === 'string' ? { id: session.id } : undefined)
      if (typeof header?.id !== 'string' || header.id === '') return
      // Unrelated sessions are not kept in memory: a top-level session that is
      // no claimant, or a sub-agent whose parent is not known (it is picked up
      // on its next event, or by its claimant's rebuild).
      if (!nodes.has(header.id) && !roots.has(header.id)) {
        if (header.origin !== 'subagent') return
        const parent = text(header.parentSession)
        if (parent === undefined || (!nodes.has(parent) && !roots.has(parent))) return
      }
      const [node, created] = nodeFor(header)
      const before = JSON.stringify([node.provider, node.model, node.effort, node.preset, node.label, node.working])
      const group = applyFact(node, event)
      if (group !== null) node.live.add(group)
      if (!tracked(node.id)) return
      if (created) hydrate(node)
      const after = JSON.stringify([node.provider, node.model, node.effort, node.preset, node.label, node.working])
      if (created || before !== after) emit()
    },

    /**
     * The activity tree of one claimant. The first call (and a call after a
     * failed rebuild, past a pause) starts a rebuild from sessionQuery.
     * @param {string} rootId @returns {Activity}
     */
    activityOf(rootId) {
      const state = roots.get(rootId)
      if (state === undefined || (state.state === 'failed' && now() - state.at >= RETRY_MS)) {
        rebuild(rootId)
        if (!roots.has(rootId)) {
          // No sessionQuery yet: track live events; rebuild on a later call.
          roots.set(rootId, { state: 'failed', at: -Infinity })
        }
      }
      if (!nodes.has(rootId)) nodeFor({ id: rootId })
      const hidden = new Set()
      try {
        for (const id of archived() ?? []) hidden.add(id)
      } catch {
        // The registry is best-effort.
      }
      return render(rootId, hidden, new Set(), true)
    },

    /** @param {() => void} fn @returns {() => void} */
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },

    /** Announce a change from outside the event feed (archive / unarchive). */
    touch: emit,

    /** Number of sessions held in memory (tests, diagnostics). */
    size: () => nodes.size,

    /** Resolve once every rebuild and log read in flight has finished (tests, diagnostics). */
    async settled() {
      while (pending.size > 0) await Promise.all([...pending])
    },
  }
}

/**
 * A copy of `view` with `activity` on every task: the claimant's tree for a
 * claimed task (in_progress / blocked / review), otherwise null.
 * @template T @param {T} view @param {(sessionId: string) => Activity|null} activityOf @returns {T}
 */
export function decorateView(view, activityOf) {
  if (!isRecord(view)) return view
  const task = (t) => {
    const sessionId = CLAIMED.has(t?.status) ? text(t?.claim?.sessionId) : undefined
    return { ...t, activity: sessionId === undefined ? null : activityOf(sessionId) }
  }
  const v = /** @type {any} */ (view)
  return /** @type {any} */ ({
    ...v,
    milestones: Array.isArray(v.milestones) ? v.milestones.map(m => ({ ...m, tasks: Array.isArray(m?.tasks) ? m.tasks.map(task) : m?.tasks })) : v.milestones,
    removedTasks: Array.isArray(v.removedTasks) ? v.removedTasks.map(task) : v.removedTasks,
  })
}

/** The activity part of a decorated view, for change detection. */
function signature(view) {
  const out = []
  for (const m of view?.milestones ?? []) for (const t of m?.tasks ?? []) out.push([t.id, t.activity])
  for (const t of view?.removedTasks ?? []) out.push([t.id, t.activity])
  return JSON.stringify(out)
}

/** Service methods whose result is a BoardView (sync or async). */
const VIEW_METHODS = ['view', 'refresh', 'setProjectSettings', 'approve', 'feedback', 'release', 'reopen']

/**
 * Wrap the RoadmapService so the HTTP/SSE layer sees `activity` on views.
 * @param {any} service
 * @param {ReturnType<typeof createActivityTracker>} tracker
 * @param {{ intervalMs?: number, now?: () => number, setTimer?: Function, clearTimer?: Function }} [options]
 */
export function withActivity(service, tracker, { intervalMs = 1000, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const decorate = view => decorateView(view, id => tracker.activityOf(id))
  const wrapped = { ...service }
  for (const name of VIEW_METHODS) {
    if (typeof service[name] !== 'function') continue
    wrapped[name] = (...args) => {
      const result = service[name](...args)
      return typeof result?.then === 'function' ? result.then(decorate) : decorate(result)
    }
  }

  wrapped.subscribe = (projectId, fn) => {
    let last = null
    let lastPush = -Infinity
    let timer = null
    const send = (view) => {
      last = signature(view)
      lastPush = now()
      fn(view)
    }
    const offService = service.subscribe(projectId, view => send(decorate(view)))
    const push = () => {
      timer = null
      // A check opens the window even when nothing here changed (or the view
      // cannot be read): tracker changes are global, so a busy tree elsewhere
      // must not re-render this project on every event.
      lastPush = now()
      let view
      try {
        view = decorate(service.view(projectId))
      } catch {
        return
      }
      if (signature(view) !== last) send(view)
    }
    const offTracker = tracker.subscribe(() => {
      if (timer !== null) return
      const wait = lastPush + intervalMs - now()
      if (wait <= 0) push()
      else {
        timer = setTimer(push, wait)
        timer?.unref?.()
      }
    })
    return () => {
      offService?.()
      offTracker()
      if (timer !== null) clearTimer(timer)
      timer = null
    }
  }
  return wrapped
}
