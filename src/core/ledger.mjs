/**
 * Event ledger for dsh-pilot-board (SPEC §5, §9; CONTRACTS.md `src/core/ledger.mjs`).
 *
 * Pure functions only: no I/O, no clock — every command carries `at`.
 *
 * `fold` is the single place that encodes the state machine. `applyCommand`
 * validates a command by folding the existing events, checking the actor and
 * the SPEC §5 preconditions, and then folding the candidate event to compare
 * the result with the transition that was requested.
 *
 * @typedef {'todo'|'in_progress'|'blocked'|'review'|'done'} Status
 * @typedef {'claim'|'note'|'submit'|'block'|'unblock'|'approve'|'mark-done'|'feedback'|'release'|'reopen'|'integrate'} EventKind
 * @typedef {'agent'|'human'|'system'} Actor
 * @typedef {{ seq: number, taskId: string, kind: EventKind, actor: Actor, sessionId?: string,
 *             worktree?: string, branch?: string, text?: string, outcome?: string, commit?: string,
 *             detail?: string, needsHumanInput?: true, synced?: true, at: number }} LedgerEvent
 * @typedef {{ sessionId: string, worktree: string|null, branch: string|null, at: number }} Claim
 * @typedef {{ status: Status, claim: Claim|null, lastSummary: string|null,
 *             lastFeedback: string|null, lastClaimant: string|null, blockerReason?: string, needsHumanInput?: true,
 *             synced?: true, updatedAt: number, events: LedgerEvent[], chatSessionIds?: string[] }} TaskState
 * A compact checkpoint (P2.2): the folded state of one task plus `seq`, the
 * high-water mark of events already archived (never replayed), and the
 * last raw claim metadata required by reopen. Other fields are legacy.
 * @typedef {{ taskId: string, seq: number, state: TaskState,
 *             lastClaim?: ClaimMetadata, claims?: ClaimMetadata[],
 *             feedback?: string[], lastEvent?: { kind: string, text?: string } }} Checkpoint
 * @typedef {{ sessionId: string, worktree?: string, branch?: string }} ClaimMetadata
 * @typedef {{ kind: EventKind, taskId: string, actor: Actor, sessionId?: string, worktree?: string,
 *             branch?: string, text?: string, outcome?: string, commit?: string, detail?: string,
 *             needsHumanInput?: boolean, at: number }} Command
 * @typedef {{ taskExists?:(taskId: string) => boolean, dependsOf?:(taskId: string) => string[],
 *             sessionExists?:(sessionId: string) => boolean, checkpoints?:Checkpoint[],
 *             reopenClaim?: ClaimMetadata, sequenceFloor?:number }} CommandContext
 */

import { fail } from './errors.mjs'

/** SPEC §5 states, in lifecycle order. */
export const STATES = Object.freeze(['todo', 'in_progress', 'blocked', 'review', 'done'])

/** A claim exists exactly in these states (SPEC §5: one active claim per session). */
const ACTIVE_STATES = Object.freeze(['in_progress', 'blocked', 'review'])
const ACTIVE = new Set(ACTIVE_STATES)

/** Outcomes of one integration attempt (spec 2026-11-28-integrate-on-approval §3). */
export const INTEGRATION_OUTCOMES = Object.freeze(['merged', 'conflict', 'check-failed', 'blocked'])
/** Longest `detail` kept on an integrate event (the end is kept). */
export const DETAIL_MAX = 4000

/**
 * SPEC §5 transition table. `to: null` means the outcome depends on the event
 * payload (`note` and `integrate` keep the status, `reopen` is encoded by `sessionId`).
 */
const TRANSITIONS = Object.freeze({
  claim: Object.freeze({ from: Object.freeze(['todo']), to: 'in_progress' }),
  submit: Object.freeze({ from: Object.freeze(['in_progress']), to: 'review' }),
  block: Object.freeze({ from: Object.freeze(['in_progress']), to: 'blocked' }),
  unblock: Object.freeze({ from: Object.freeze(['blocked']), to: 'in_progress' }),
  note: Object.freeze({ from: ACTIVE_STATES, to: null }),
  approve: Object.freeze({ from: Object.freeze(['review']), to: 'done' }),
  // A human records work completed outside the board: unclaimed To Do → Done, no merge, no review.
  'mark-done': Object.freeze({ from: Object.freeze(['todo']), to: 'done' }),
  feedback: Object.freeze({ from: Object.freeze(['review']), to: 'in_progress' }),
  release: Object.freeze({ from: ACTIVE_STATES, to: 'todo' }),
  reopen: Object.freeze({ from: Object.freeze(['done']), to: null }),
  integrate: Object.freeze({ from: Object.freeze(['review', 'done']), to: null }),
})

const AGENT_KINDS = new Set(['claim', 'note', 'submit', 'block', 'unblock'])
const HUMAN_KINDS = new Set(['approve', 'mark-done', 'feedback', 'release', 'reopen', 'integrate'])
const SYSTEM_KINDS = new Set(['release'])
const KINDS_BY_ACTOR = Object.freeze({ agent: AGENT_KINDS, human: HUMAN_KINDS, system: SYSTEM_KINDS })

/** @returns {TaskState} */
function emptyState() {
  return {
    status: 'todo',
    claim: null,
    lastSummary: null,
    lastFeedback: null,
    lastClaimant: null,
    updatedAt: 0,
    events: [],
  }
}

/** @param {LedgerEvent} ev @returns {Claim} */
function claimFrom(ev) {
  return { sessionId: ev.sessionId, worktree: ev.worktree ?? null, branch: ev.branch ?? null, at: ev.at }
}

/** @param {TaskState} prev @param {LedgerEvent} ev @param {Partial<TaskState>} patch @returns {TaskState} */
function applied(prev, ev, patch) {
  return {
    ...prev,
    ...patch,
    updatedAt: Number.isFinite(ev.at) ? ev.at : prev.updatedAt,
    events: [...prev.events, ev],
  }
}

/**
 * The state without a human-input marker. The key is removed rather than set
 * to undefined, so a ledger that never used the marker folds exactly as before.
 * @param {TaskState} state @returns {TaskState}
 */
function withoutInputMarker(state) {
  if (!('needsHumanInput' in state)) return state
  const { needsHumanInput: _cleared, ...rest } = state
  return rest
}

/** @param {LedgerEvent} ev @param {string} taskId @returns {boolean} */
function isHolderEvent(ev, taskId) {
  return typeof ev.sessionId === 'string' && ev.sessionId.trim() !== '' && ev.taskId === taskId
}

/** Agent events that operate on a claim that must already exist. */
const HOLDER_KINDS = new Set(['note', 'submit', 'block', 'unblock'])

/**
 * Actor and holder rules that `fold` enforces on its own, so a replayed or
 * hand-written ledger cannot smuggle in a transition `applyCommand` refuses:
 * - the actor must be allowed to use the kind (agents never approve; system
 *   only releases, and never from `review`);
 * - every agent event must name a session (`claim` creates the claim, so it is
 *   not checked against the previous one);
 * - `note`/`submit`/`block`/`unblock` must come from the session that holds
 *   the claim.
 *
 * @param {TaskState} prev @param {LedgerEvent} ev @returns {boolean}
 */
function permits(prev, ev) {
  const kinds = KINDS_BY_ACTOR[ev.actor]
  if (!kinds || !kinds.has(ev.kind)) return false
  if (ev.actor === 'system' && prev.status === 'review') return false
  if (ev.actor !== 'agent') return true
  if (!isHolderEvent(ev, ev.taskId)) return false
  if (HOLDER_KINDS.has(ev.kind)) return prev.claim?.sessionId === ev.sessionId
  return true
}

/**
 * Apply one event to one task state. Returns `null` when the event is not
 * permitted or does not apply to the current state; `fold` keeps such events
 * in the timeline without letting them change the status (a legacy or
 * hand-written ledger can contain one).
 *
 * @param {TaskState} prev @param {LedgerEvent} ev @returns {TaskState|null}
 */
function step(prev, ev) {
  if (!permits(prev, ev)) return null
  switch (ev.kind) {
    case 'claim': {
      if (prev.status !== 'todo' || prev.claim) return null
      if (typeof ev.sessionId !== 'string' || !ev.sessionId) return null
      const chatSessionIds = [ev.sessionId, ...(prev.chatSessionIds ?? []).filter(id => id !== ev.sessionId)]
      const next = applied(prev, ev, {
        status: 'in_progress',
        claim: claimFrom(ev),
        lastClaimant: ev.sessionId,
        chatSessionIds,
        ...(ev.synced === true ? { synced: true } : {}),
      })
      // A session on this machine takes the branch over from the recording one.
      if (ev.synced === true || !('synced' in next)) return next
      const { synced: _synced, ...local } = next
      return local
    }
    case 'note': {
      if (!ACTIVE.has(prev.status)) return null
      return applied(prev, ev, {})
    }
    case 'submit': {
      if (prev.status !== 'in_progress') return null
      return applied(prev, ev, { status: 'review', lastSummary: typeof ev.text === 'string' ? ev.text : prev.lastSummary })
    }
    case 'block': {
      if (prev.status !== 'in_progress') return null
      // Only an explicit `true` on the event marks a human-input block; the reason text never does.
      const marker = ev.needsHumanInput === true ? { needsHumanInput: true } : {}
      return applied(withoutInputMarker(prev), ev, { status: 'blocked', blockerReason: ev.text, ...marker })
    }
    case 'unblock': {
      if (prev.status !== 'blocked') return null
      return applied(withoutInputMarker(prev), ev, { status: 'in_progress', blockerReason: undefined })
    }
    case 'approve': {
      if (prev.status !== 'review') return null
      return applied(prev, ev, { status: 'done', claim: null })
    }
    case 'mark-done': {
      if (prev.status !== 'todo' || prev.claim) return null
      return applied(prev, ev, { status: 'done', claim: null })
    }
    case 'feedback': {
      if (prev.status !== 'review') return null
      return applied(prev, ev, { status: 'in_progress', lastFeedback: typeof ev.text === 'string' ? ev.text : prev.lastFeedback })
    }
    case 'release': {
      if (!ACTIVE.has(prev.status)) return null
      return applied(withoutInputMarker(prev), ev, { status: 'todo', claim: null, blockerReason: undefined })
    }
    case 'reopen': {
      if (prev.status !== 'done') return null
      if (ev.sessionId !== undefined) {
        if (!isHolderEvent(ev, ev.taskId) || ev.sessionId !== prev.lastClaimant) return null
        return applied(prev, ev, { status: 'in_progress', claim: claimFrom(ev) })
      }
      return applied(prev, ev, { status: 'todo', claim: null })
    }
    case 'integrate': {
      if (prev.status !== 'review' && prev.status !== 'done') return null
      return applied(prev, ev, typeof ev.verificationPending === 'boolean' ? { verificationPending: ev.verificationPending } : {})
    }
    default:
      return null
  }
}

/**
 * Replay a timeline on top of compact checkpoints. A task with a checkpoint
 * only replays events beyond its high-water mark, so an archived event that
 * still sits in the retained window is never folded (and never listed) twice.
 * @param {LedgerEvent[]} events @param {Checkpoint[]} [checkpoints] @returns {Map<string, TaskState>}
 */
export function fold(events, checkpoints = []) {
  const list = Array.isArray(events) ? events.slice() : []
  // CONTRACTS: events are ordered by seq. Sorting a copy also tolerates a
  // caller that hands over an unsorted timeline.
  list.sort((a, b) => (Number.isFinite(a?.seq) ? a.seq : 0) - (Number.isFinite(b?.seq) ? b.seq : 0))

  /** @type {Map<string, TaskState>} */
  const marks = new Map()
  const states = new Map()
  if (Array.isArray(checkpoints)) {
    for (const checkpoint of checkpoints) {
      if (!checkpoint || typeof checkpoint.taskId !== 'string' || !checkpoint.taskId || !checkpoint.state) continue
      const { state } = checkpoint
      // Older checkpoints attest only to the last legal claimant, not their raw claims metadata.
      const chatSessionIds = state.chatSessionIds ?? (state.lastClaimant?.trim() ? [state.lastClaimant] : [])
      states.set(checkpoint.taskId, { ...state, chatSessionIds, events: state.events ?? [] })
      marks.set(checkpoint.taskId, Number.isFinite(checkpoint.seq) ? checkpoint.seq : 0)
    }
  }
  for (const ev of list) {
    if (!ev || typeof ev.taskId !== 'string' || !ev.taskId) continue
    if (Number.isFinite(ev.seq) && ev.seq <= (marks.get(ev.taskId) ?? -Infinity)) continue
    const prev = states.get(ev.taskId) ?? emptyState()
    const next = step(prev, ev)
    // Keep every event in the timeline, even one the state machine ignores.
    states.set(ev.taskId, next ?? { ...prev, events: [...prev.events, ev] })
  }
  return states
}

/** @param {LedgerEvent[]} events @returns {number} */
function lastSeq(events) {
  let max = 0
  for (const ev of events) {
    if (ev && Number.isFinite(ev.seq) && ev.seq > max) max = ev.seq
  }
  return max
}

/** @param {TaskState} state @param {string} sessionId @param {string} taskId */
function assertHolder(state, sessionId, taskId) {
  if (!state.claim || state.claim.sessionId !== sessionId) {
    throw fail('not-claim-holder', `session ${sessionId} does not hold the claim on ${taskId}`)
  }
}

/** Reopen searches raw claim events, not reopen events or only accepted transitions. */
export function findRawClaim(events, claimant) {
  return events.findLast(ev => ev.kind === 'claim' && ev.sessionId === claimant)
}

/** Claim metadata can come from either checkpoint shape. */
export function checkpointClaim(checkpoint, claimant) {
  if (checkpoint?.lastClaim?.sessionId === claimant) return checkpoint.lastClaim
  return checkpoint?.claims?.find(claim => claim.sessionId === claimant)
}

/**
 * Validate one transition and return the event to append. A reopen whose last
 * claim is archived takes its worktree/branch from the checkpoint or an explicit archive lookup.
 *
 * @param {LedgerEvent[]} events @param {Command} cmd @param {CommandContext} [ctx]
 * @returns {LedgerEvent}
 */
export function applyCommand(events, cmd, ctx = {}) {
  const list = Array.isArray(events) ? events : []
  const command = cmd && typeof cmd === 'object' ? cmd : {}
  const { kind, actor, taskId } = command

  if (typeof kind !== 'string' || !TRANSITIONS[kind]) {
    throw fail('invalid-transition', `unknown command kind: ${String(kind)}`)
  }
  if (typeof actor !== 'string' || !KINDS_BY_ACTOR[actor]) {
    throw fail('invalid-transition', `unknown actor: ${String(actor)}`)
  }
  if (!KINDS_BY_ACTOR[actor].has(kind)) {
    throw fail('invalid-transition', `${actor} cannot ${kind}`)
  }
  if (typeof taskId !== 'string' || !taskId.trim()) {
    throw fail('unknown-task', 'command has no taskId')
  }
  if (!Number.isFinite(command.at)) {
    throw fail('invalid-transition', 'command.at must be a finite epoch ms')
  }
  if (actor === 'agent' && (typeof command.sessionId !== 'string' || !command.sessionId.trim())) {
    throw fail('invalid-transition', `agent ${kind} requires a sessionId`)
  }

  const taskExists = typeof ctx.taskExists === 'function' ? ctx.taskExists : () => true
  if (!taskExists(taskId)) throw fail('unknown-task', `unknown task: ${taskId}`)

  const { checkpoints } = ctx
  const states = fold(list, checkpoints)
  const state = states.get(taskId) ?? emptyState()
  const text = typeof command.text === 'string' ? command.text : undefined

  /** @param {string} what @returns {string} */
  const requireText = (what) => {
    if (text === undefined || !text.trim()) throw fail('invalid-transition', `${what} must be non-empty`)
    return text
  }

  // A task already in an active state is "claimed"; a done task needs reopen.
  if (kind === 'claim' && (state.claim || ACTIVE.has(state.status))) {
    const by = state.claim ? ` by session ${state.claim.sessionId}` : ''
    throw fail('already-claimed', `task ${taskId} is already claimed${by} (${state.status})`)
  }

  if (!TRANSITIONS[kind].from.includes(state.status)) {
    throw fail('invalid-transition', `cannot ${kind} task ${taskId} in state ${state.status}`)
  }

  /** @type {string|undefined} */
  let sessionId
  /** @type {string|undefined} */
  let worktree
  /** @type {string|undefined} */
  let branch
  /** @type {string|undefined} */
  let outText
  /** @type {{ outcome?: string, commit?: string, detail?: string, needsHumanInput?: true }} */
  const extra = {}

  switch (kind) {
    case 'claim': {
      const deps = typeof ctx.dependsOf === 'function' ? ctx.dependsOf(taskId) : []
      const open = (Array.isArray(deps) ? deps : []).filter((dep) => states.get(dep)?.status !== 'done')
      if (open.length) throw fail('dependencies-open', `task ${taskId} has open dependencies: ${open.join(', ')}`)
      const held = activeClaimOf(states, command.sessionId)
      if (held) throw fail('session-has-claim', `session ${command.sessionId} already holds a claim on ${held}`)
      sessionId = command.sessionId
      if (typeof command.worktree === 'string') worktree = command.worktree
      if (typeof command.branch === 'string') branch = command.branch
      break
    }
    case 'note':
    case 'submit':
    case 'block':
    case 'unblock': {
      assertHolder(state, command.sessionId, taskId)
      if (kind === 'submit') outText = requireText('submit summary')
      else if (kind === 'block') outText = requireText('block reason')
      else if (text !== undefined) outText = text
      if (kind === 'block' && command.needsHumanInput !== undefined) {
        if (typeof command.needsHumanInput !== 'boolean') throw fail('invalid-transition', 'needsHumanInput must be true or false')
        // `false` is the default and is not written, so an unmarked block event stays byte-identical.
        if (command.needsHumanInput) extra.needsHumanInput = true
      }
      // SPEC §9: sessionId identifies the claimant for every agent event.
      sessionId = command.sessionId
      if (typeof command.worktree === 'string') worktree = command.worktree
      if (typeof command.branch === 'string') branch = command.branch
      break
    }
    case 'approve': {
      break
    }
    case 'mark-done': {
      break
    }
    case 'feedback': {
      outText = requireText('feedback text')
      break
    }
    case 'release': {
      if (actor === 'system') {
        // SPEC §5: a task in review is never auto-released; the cause is required.
        if (state.status === 'review') {
          throw fail('invalid-transition', `system cannot release task ${taskId} in review`)
        }
        outText = requireText('system release cause')
      } else if (text !== undefined) {
        outText = text
      }
      break
    }
    case 'reopen': {
      const claimant = typeof state.lastClaimant === 'string' && state.lastClaimant ? state.lastClaimant : null
      const sessionExists = typeof ctx.sessionExists === 'function' ? ctx.sessionExists : null
      // Without a session checker the session cannot be confirmed to exist,
      // so the conservative outcome is todo (SPEC §5: "otherwise moved to todo").
      const reassign = Boolean(
        claimant && sessionExists && sessionExists(claimant) && !activeClaimOf(states, claimant),
      )
      if (reassign) {
        sessionId = claimant
        // The claim may be archived, so fall back to the checkpoint's claim record.
        const lastClaim = findRawClaim(state.events, claimant)
          ?? checkpointClaim(checkpoints?.find((entry) => entry.taskId === taskId), claimant)
          ?? ctx.reopenClaim
        if (typeof lastClaim?.worktree === 'string') worktree = lastClaim.worktree
        if (typeof lastClaim?.branch === 'string') branch = lastClaim.branch
      }
      break
    }
    case 'integrate': {
      if (!INTEGRATION_OUTCOMES.includes(command.outcome)) {
        throw fail('invalid-transition', `integrate outcome must be one of ${INTEGRATION_OUTCOMES.join(', ')}`)
      }
      outText = requireText('integration summary')
      extra.outcome = command.outcome
      if (typeof command.verificationPending === 'boolean') extra.verificationPending = command.verificationPending
      if (command.commit !== undefined) {
        if (typeof command.commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(command.commit)) throw fail('invalid-transition', 'integrate commit must be a full sha')
        extra.commit = command.commit
      }
      if (typeof command.detail === 'string' && command.detail !== '') extra.detail = command.detail.slice(-DETAIL_MAX)
      break
    }
  }

  /** @type {LedgerEvent} */
  const event = { seq: Math.max(lastSeq(list), ctx.sequenceFloor ?? 0) + 1, taskId, kind, actor, at: command.at }
  if (sessionId !== undefined) event.sessionId = sessionId
  if (worktree !== undefined) event.worktree = worktree
  if (branch !== undefined) event.branch = branch
  if (outText !== undefined) event.text = outText
  Object.assign(event, extra)

  // Check what the fold actually did with the candidate event ("folding then
  // comparing" per CONTRACTS.md).
  const after = fold([...list, event], checkpoints).get(taskId) ?? emptyState()
  const expectedStatus =
    kind === 'note' || kind === 'integrate'
      ? state.status
      : kind === 'reopen'
        ? event.sessionId
          ? 'in_progress'
          : 'todo'
        : TRANSITIONS[kind].to
  if (after.status !== expectedStatus) {
    throw fail('invalid-transition', `state machine rejected ${kind} on ${taskId} (${state.status} -> ${after.status})`)
  }
  if (kind === 'claim' && after.claim?.sessionId !== command.sessionId) {
    throw fail('invalid-transition', `state machine did not record the claim on ${taskId}`)
  }
  if (kind === 'reopen') {
    if (event.sessionId && after.claim?.sessionId !== event.sessionId) {
      throw fail('invalid-transition', `state machine did not restore the claim on ${taskId}`)
    }
    if (!event.sessionId && after.claim !== null) {
      throw fail('invalid-transition', `state machine did not clear the claim on ${taskId}`)
    }
  }
  if ((kind === 'approve' || kind === 'mark-done' || kind === 'release') && after.claim !== null) {
    throw fail('invalid-transition', `state machine did not clear the claim on ${taskId}`)
  }
  if (kind === 'submit' && after.lastSummary !== event.text) {
    throw fail('invalid-transition', `state machine did not record the summary on ${taskId}`)
  }
  if (kind === 'block' && (after.needsHumanInput === true) !== (event.needsHumanInput === true)) {
    throw fail('invalid-transition', `state machine did not record the human-input marker on ${taskId}`)
  }
  if (kind === 'feedback' && after.lastFeedback !== event.text) {
    throw fail('invalid-transition', `state machine did not record the feedback on ${taskId}`)
  }
  if (actor === 'agent' && (after.events.at(-1) !== event || after.claim?.sessionId !== command.sessionId)) {
    throw fail('invalid-transition', `state machine did not apply agent ${kind} to ${taskId}`)
  }
  if (after.updatedAt !== event.at) {
    throw fail('invalid-transition', `state machine did not apply ${kind} to ${taskId}`)
  }

  return event
}

/**
 * Soft cap: drop the oldest `note` events (oldest first) until
 * `events.length <= max`, or until only transition events remain.
 *
 * Transition events are never dropped: dropping a `claim` while keeping its
 * `submit` would make the fold derive `todo` from a ledger that was `review`.
 * The result may therefore stay above `max`; callers must treat the cap as an
 * advisory bound on note history, not a hard bound on the ledger size.
 * Seq numbers are never renumbered.
 *
 * @param {LedgerEvent[]} events @param {number} max @returns {LedgerEvent[]}
 */
export function capEvents(events, max) {
  const list = Array.isArray(events) ? events : []
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : list.length
  if (list.length <= limit) return list.slice()
  const notes = list.filter((ev) => ev?.kind === 'note').length
  const keepNotes = Math.max(0, Math.min(notes, limit - (list.length - notes)))
  let dropped = 0
  return list.filter((ev) => ev?.kind !== 'note' || ++dropped > notes - keepNotes)
}

/**
 * The session's active claim (`in_progress` | `blocked` | `review`), or null.
 *
 * @param {Map<string, TaskState>} state folded ledger @param {string} sessionId
 * @returns {string|null}
 */
export function activeClaimOf(state, sessionId) {
  if (!state || typeof state.forEach !== 'function' || typeof sessionId !== 'string') return null
  for (const [taskId, task] of state) {
    if (ACTIVE.has(task?.status) && task.claim?.sessionId === sessionId) return taskId
  }
  return null
}
