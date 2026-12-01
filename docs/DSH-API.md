# DSH Host/Client API facts for `dsh-roadmap-board`

Research pass answering SPEC §12's open questions. Sources: the DSH source checkout at
`/home/openclaw/deepseek-harness` (paths below are relative to it) and the installed runtime
`/home/openclaw/.dsh-repo/profiles/node_modules/@deepseek-ai/*` (**version `0.2.2-rc.5`**, checked in the
package.json of every package cited). Every "Verified" item was read in **both** the source and the
installed `lib/`/`lib/types/` copy unless stated otherwise.

Status vocabulary: **Verified** = read in source + installed runtime, with the exact access path;
**Unverified** = stated with the reason it could not be proven read-only.

---

## 1. Observing turn end for every session, with the end reason

**Verified.**

There is no `turn/end` Cordis *event*. `turn/end` is a **session log event** (`SessionEventMap` member) that
reaches Host plugins through the `session/event` feed.

- Declaration: `packages/core/session/src/types.ts:303`
  ```ts
  'turn/end': { turn: number; reason: TurnEndReason }
  ```
- Reason union: `packages/core/session/src/types.ts:206-236` (`TurnEndReasonMap`). Members:
  `completed`, `aborted` (`{ kind: 'aborted'; reason: TurnEndCancelCause }`), `blocked`,
  `error` (`{ kind: 'error'; error: LlmFailure }`), `'max-tokens'`, `interrupted`, `forked`.
  **Important:** "interrupted" is *not* what a user cancel produces — a user cancel is `aborted` with
  `reason: { kind: 'user' }` (`AgentCancelCause` `types.ts:194`, `TurnEndCancelCause` `types.ts:201`;
  see `packages/core/agent-loop/tests/request-freeze.spec.ts:233`). `interrupted` is the
  crash-orphaned closer appended after the fact (`types.ts:227-234`), and it is also synthesized on cold
  reads by session-query. `forked` closes a turn at a fork boundary. Both are written by non-loop code.
- Feed: `packages/core/session/src/index.ts:66-80`
  ```ts
  'session/event'(this: Scoped<Session>, session: Session, event: SessionEvent): void
  ```
  Post-commit, fire-and-forget; observer failures are logged and contained. The **payload is two positional
  arguments** — `session` and `event` — not an object, and **`sessionId` is not a payload field**: read
  `session.header.id` (`packages/core/session/src/index.ts:580`, `get id() { return this.header.id }`).
- Scope: the dispatch is scope-filtered. A plugin mounted at profile root already receives every session,
  but the shipped pattern for "every session" is the explicit `{ global: true }` option
  (`vendor/cordis/src/events.ts:115`, `packages/core/scope/src/index.ts:158-172`), used by
  `packages/api/session-controller/src/state/listener.ts:42-47`:
  ```ts
  ctx.on('session/event', (session) => { notify(session.id) }, { global: true })
  ```
- The alternative is a session projection registered through `ctx.sessionProjections.register({ key, stateSchema,
  init, apply, stateVersion })` (`packages/session/session-projection/src/index.ts:83-133`, drive at `:292-296`).
  For a *side effect* (releasing a claim) the event listener is the right seam: projections are pure folds
  with no side-effect hook. Use the projection only if the board needs durable per-session derived state.

Minimal usage:

```js
// index.mjs (Host half)
export const inject = ['agents', 'sessionController', 'workingDirectory', 'storageDomain']

export function apply(ctx, config) {
  const events = []
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return
    const sessionId = session.header.id
    const reason = event.data.reason.kind          // 'completed' | 'aborted' | 'error' | ...
    // §5: auto-release only on a genuine failure, never on a user cancel or a normal end.
    if (reason === 'error') events.push({ sessionId, kind: 'error', at: Date.now() })
    else if (reason === 'aborted' && event.data.reason.reason.kind !== 'user') events.push({ sessionId, kind: 'error' })
  }, { global: true }), 'roadmap-board: turn end')
  host.ready = Promise.resolve()
  host.events = events
}
```

`agent/error` (`packages/core/agent/src/runtime-types.ts:430`,
`{ agent, turn, step, error }`) also fires for a failed step, but it is *not* the turn outcome and does not
fire for a cancel; use `turn/end` only.

---

## 2. Delivering a follow-up into a session that may not be live

**Verified** (service path, call form, message fields, failure modes).

- Service: `ctx.sessionController` (`packages/api/session-controller/src/index.ts:197`,
  `super(ctx, 'sessionController', …)`; Context member declared `packages/api/session-controller/src/index.ts`
  `declare module '@deepseek-ai/cordis' { interface Context { sessionController: SessionController } }`).
  It is mounted by the `web` composition (`@deepseek-ai/dsh-web-app`), so in a Host-only composition
  `ctx.get('sessionController') === undefined` — guard it, as `dsh-working-note` guards `webServer`/`connection`.
- Resume: `SessionController.resolveAgent(sessionId)` is a public method
  (`packages/api/session-controller/src/index.ts:78` of the installed `lib/types/index.d.ts`; source
  `src/agent.ts:151`). It delegates to `ApiSessionAgentController`, which is **not** on `ctx` — do not try to
  construct or import it.
  - Returns `{ agent } | { error }` where `error` is a `RemoteError` with code
    `'session/not-found' | 'session/agent-busy' | 'session/writer-held' | 'gateway/internal'`
    (`src/agent.ts:88-93`). `'session/agent-busy'` means subagent-owned (`src/agent.ts:100-106`) —
    a roadmap claimant is never a subagent, so treat it as "cannot resume".
  - A live session resolves its existing agent; a cold one is resumed (`src/agent.ts:284-320`) and
    `'session/not-found'` is produced when `sessionQuery.observeSession` reports the stored session absent
    (`src/agent.ts:287-295`). That is exactly SPEC §7's "cannot be resumed" branch.
  - The same call is what `dsh-schedule` uses for "deliver into a possibly cold session"
    (`packages/schedule/schedule/src/index.ts:248-256`).
  - Caution: an **archived** session still resolves, and the resumed agent's first `agent/pre-step` is
    rejected by `ArchivedSessionGate` (`packages/api/session-controller/src/archived-session-gate.ts:33-40`,
    rejection becomes a `blocked` turn). Check `ctx.workspaceRegistry.archivedSessionIds` before delivering.
- Delivery: `agent.followup(message)` (`packages/core/agent/src/runtime-types.ts:246-252`, implementation
  `packages/core/agent-loop/src/agent.ts:180-182` → `send(message, 'next-turn', true)`). It queues an
  ordinary follow-up turn and wakes the driver; it returns `void` (delivery is asynchronous, so SPEC §7 step 3
  must be proven by "no error thrown + the message appears in the log", not by an awaited result).
- Message fields. `followup` takes a full `UserMessage`; build it with `createUserMessage` so `id` and `role`
  are minted (`packages/llm/llm/src/message.ts:246-253`, `createMessage` at `:210-216` adds
  `id: brandString(randomUUID())` and freezes). Required fields (`packages/llm/llm/src/message.ts:138-164`):
  - `content: readonly ContentBlock[]` — `[{ type: 'text', text }]`
  - `source: MessageSource` — `{ kind: 'user' }` is the plain-prompt form
    (`packages/sdk/server/src/server.ts:274-280`).
  The shape `{ content, source: { kind: 'user' } }` is exactly what the SDK's `prompt` sends
  (`server.ts:274-279`); `dsh-schedule` uses `{ kind: 'schedule' }` (`schedule/src/runtime.ts:349`).
  A custom `kind` needs module augmentation of `MessageSourceMap`; **do not** invent one — use
  `{ kind: 'user' }` so the message reads as an ordinary user turn (SPEC §7's requirement).

Minimal usage:

```js
import { createUserMessage } from '@deepseek-ai/dsh-llm'

/**
 * Deliver one feedback message to a possibly cold claimant session.
 * @param {object} ctx Host context.
 * @param {string} sessionId Claimant session.
 * @param {string} text Feedback body.
 * @returns {Promise<{ ok: true, messageId: string } | { ok: false, code: string }>}
 */
async function deliverFeedback(ctx, sessionId, text) {
  const controller = ctx.get('sessionController')
  if (controller === undefined) return { ok: false, code: 'not-a-web-composition' }
  if (ctx.get('workspaceRegistry')?.archivedSessionIds.includes(sessionId) === true) {
    return { ok: false, code: 'session-archived' }
  }
  const found = await controller.resolveAgent(sessionId)
  if ('error' in found) return { ok: false, code: found.error.code }   // 'session/not-found' → release per §7
  const message = createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  })
  found.agent.followup(message)
  return { ok: true, messageId: message.id }
}
```

Constraints and gotchas (all verified):
- A disposed/retained agent **accepts `followup` silently** (`packages/sdk/server/src/server.ts:265-269`).
  Always go through `resolveAgent`, never cache an `Agent` across turns.
- Readiness of the claim message is asynchronous. If the caller must know the message is durable, mirror
  `dsh-schedule`: `agent.followup(...)` then `await ctx.sessions.flush(agent.session)` (returns `boolean`) —
  `packages/schedule/schedule/src/runtime.ts:349-356`.
- `sessionController` injects `agentPresets`/`permissionPresets`/`agentDefaultModel` transitively
  (`src/index.ts:134-150`); the resumed agent runs the session's recorded preset. No roster → resolveAgent
  still resumes with the deployment default.

---

## 3. Archive and deletion events

**Archive: Verified. Deletion: Verified absent, with a recommendation.**

Archive family, all declared in `packages/workspace/workspace/src/index.ts:119-168`, service
`ctx.workspaceRegistry` (`super(ctx, 'workspaceRegistry')` at `:211`; Context member declared `:116-118`);
every payload is `SessionActivityRequest = { sessionId: SessionId }` (`:97-100`):

| Event | Payload | Mode | Fired from |
|---|---|---|---|
| `workspace/session-activity` | `({ sessionId }, next) → SessionActivity[]` | waterfall | `:391` (admission *before* the write) |
| `workspace/session-stop` | `{ sessionId }` | parallel | `:506` (only when `stopActivity: true`) |
| `workspace/session-archived` | `{ sessionId }` | parallel | `:403`, after the archive set is durable |
| `workspace/session-unarchiving` | `{ sessionId }` | parallel | `:426`, before the id leaves the set |

`archiveSession` (`:378-410`) skips an already-archived id, so `session-archived` never repeats for the same
archive. `stopActivity` archives are the ones that also stop running work.

**Deletion.** There is no durable session-deletion event, and no deletion path at all in the installed
runtime:
- `SessionPersistence` exposes only `create`, `open`, `flush`, `stat`, `list`
  (`packages/session/session-persistence/src/index.ts:159-210`).
- The `sessionController` Remote surface has no delete method
  (`packages/api/session-controller/src/index.ts`, `@Remote` methods listed at `:307-621`).
- `workspaceRegistry` deletes *Workspaces*, not Sessions (`packages/workspace/workspace/src/index.ts:326`,
  `:607-668`).

Related events that exist but are **not** deletion:
- `session/disposed` (`packages/core/session/src/index.ts:65`) fires on idle eviction, publication
  rollback, or unload — `dsh-working-note`'s recipe already warns it is not deletion
  (`references/dsh-plugin-recipes.md` §D, and `src/host.mjs:134-139`, which only drops the in-memory view).
- `api-session/removed` (`packages/api/session-controller/src/types.ts:686-691`) fires when a session leaves
  the live registry.
- `session/event` with `turn/end` reason `interrupted` is a crash closer, not a deletion.

**Recommendation for SPEC §5.** Treat "deleted" as out of scope: release claims on `workspace/session-archived`,
plus a liveness check when a claim is read back — `ctx.sessionController.resolveAgent(sessionId)` returning
`session/not-found` (or `ctx.sessionQuery.observeSession` throwing `SESSION_QUERY_SESSION_NOT_FOUND`,
`packages/api/session-controller/src/agent.ts:287-295`) proves the session no longer exists. If SPEC keeps the
word "deleted", document it as "gone or unresumable", which is the observable fact.

Minimal usage:

```js
ctx.effect(() => {
  const archived = ctx.on('workspace/session-archived', ({ sessionId }) => {
    void service.onSessionArchived(sessionId)     // release every claim held by sessionId, actor: 'system'
  })
  const unarchiving = ctx.on('workspace/session-unarchiving', ({ sessionId }) => {
    service.onSessionRestored(sessionId)
  })
  return () => { archived(); unarchiving() }
}, 'roadmap-board: archive lifecycle')
```

---

## 4. Calling session id and working directory inside `execute(args, exec)`

**Verified.**

- **Session id**: `exec.agent.session.header.id` (`exec` is a `ToolExecution`; `agent?: Agent` at
  `packages/core/tools/src/contracts.ts:186-187`). This is the path `dsh-working-note` uses
  (`src/tool.mjs:54`). Add the `exec.agent.id` fallback only for tool calls outside an agent.
- **Working directory**: there is **no `dsh-working-directory` texture/symbol**; the access path is the
  service `ctx.workingDirectory`:
  - Service name: `packages/session/working-directory/src/index.ts:20-34`
    (`interface Context { workingDirectory: WorkingDirectoryService }`), constructor
    `super(ctx, 'workingDirectory')` at `:85`.
  - Installed runtime: `@deepseek-ai/dsh-working-directory@0.2.2-rc.5`, nested at
    `profiles/node_modules/@deepseek-ai/dsh-base/node_modules/@deepseek-ai/dsh-working-directory/` —
    it is **not** hoisted to the top level of `profiles/node_modules/@deepseek-ai/`, which is why a plain
    `ls` misses it. Mounted by `dsh-base` (`packages/bundle/base/cordis.patch.yml:166-167`), so present in
    `web`, `headless`, and `sdk`.
  - Method: `get(session: Session): string` — synchronous, no I/O, falls back to the deployment default
    (`packages/session/working-directory/src/index.ts:141-143`;
    installed `lib/index.js:99`). Real call sites: `packages/api/terminal-controller/src/index.ts:155-156`,
    `packages/experimental/worktree/src/archive.ts:78`.
  - The projection is `workingDirectory: string | null` (`SessionProjectionMap`, `:62-65`; registered
    `key: 'workingDirectory'` at `:104-110`). Reading it directly needs a projection handle; use
    `ctx.workingDirectory.get(session)` instead of touching the registry.
- `ctx.workingDirectory.get` needs a `Session`, so pass `exec.agent.session`. `ensure(agent, signal)` is the
  validating variant (filesystem I/O, may restore a deleted directory) — use it only when the directory must
  exist right now.

Minimal usage:

```js
export const inject = ['tools', 'workingDirectory']

function registerRoadmapStatus(ctx, host) {
  ctx.effect(() => ctx.tools.register({
    name: 'roadmap_claim',
    description: 'Claim one roadmap plan for this session.',
    parameters: { type: 'object', additionalProperties: false, required: ['plan_id'],
      properties: { plan_id: { type: 'string' } } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    presentCall: (args) => `Claim plan ${String(args?.plan_id ?? '')}`,
    async execute(args, exec) {
      const sessionId = exec?.agent?.session?.header?.id
      if (typeof sessionId !== 'string') throw new Error('roadmap_claim needs a session')
      const cwd = ctx.workingDirectory.get(exec.agent.session)   // absolute, synchronous
      return host.service.claim({ sessionId, cwd, planId: String(args?.plan_id) })
    },
  }), 'roadmap-board: tools')
}
```

Tool registration contract: `ctx.tools.register(definition, options)` returns the disposer and requires
`output: { schema, render }` (`packages/core/tools/src/index.ts:121-153`).

---

## 5. `ctx.storageDomain.open` spec and table API

**Verified.**

- Import: `require('@deepseek-ai/dsh-storage-domain')` at runtime gives `defineDomain` / `domainTable`
  (what `dsh-working-note` does, `src/domain.mjs:144-156`) — a plain-ESM Host plugin resolves it from the
  installation; no dependency entry needed.
- Spec (`packages/storage/storage-domain/src/spec.ts:23-72`):
  ```ts
  interface DomainSpec {
    name: string                      // must match UNIT_NAME_RE
    version: number                   // non-negative integer
    layout?: 'single' | 'per-record'  // default 'single'
    compatibleVersions?: number[]
    invalidRecords?: 'backup-and-skip'
    global?: { schema: ZodType<G>; initial: G }   // schema must reject null
    tables: Record<string, { valueSchema: ZodType<V> }>   // built with domainTable(schema)
  }
  ```
  `defineDomain(spec)` validates and throws at module load on a bad name, version, layout, table name, or a
  global schema that accepts `null` (`spec.ts:107-147`). Records are validated with **zod**, not schemastery
  (`defineDomain` returns the spec unchanged; validation happens at open, `index.ts:117-141`).
- Open: `ctx.storageDomain.open(spec): Promise<Domain<S>>` (`packages/storage/storage-domain/src/index.ts:104`,
  doc block `:87-103`). Rejects `already-open` if the name is open in the same profile (concurrent *or*
  already-completed opens: `reserved` set, `:71-73`, `:105-107`), `facet-unsupported` for a backend without
  kv, and `invalid-record` on a stored record failing its schema. The **caller** owns `domain.close()`.
- Table API (`packages/storage/storage-domain/src/domain.ts:38-112`, `Domain.table()` at `:123-125` — handles are
  stable, repeated calls return the same instance):
  - **Reads are synchronous from memory**: `get(key): V | undefined`, `entries(): IterableIterator<[K, V]>`
    (snapshot), `keys()`, `size`.
  - **Writes are async and durable before they resolve**: `put(key, value): Promise<void>`,
    `delete(key): Promise<boolean>`, `deleteMany(keys): Promise<number>`, `update(key, fn): Promise<V>`
    (atomic read-modify-write on the domain write chain).
  - Every write queues on **one** write chain per domain; `domain/changed` is emitted after durability
    (`packages/storage/storage-domain/src/events.ts:36-51`, payload `{ domain, table, key, operation: 'put' |
    'deleted', value? }`). That is the natural SSE fan-out trigger for SPEC §8 "every mutation pushes a new view".
- Consequence for SPEC §9: `ProjectRecord.events` is one array inside one record, so `update(projectId, …)` is
  the atomic append; there is no per-event key and no transaction across two tables.

Minimal usage:

```js
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { defineDomain, domainTable } = require('@deepseek-ai/dsh-storage-domain')
const { z } = require('zod')

const ledgerEvent = z.object({
  seq: z.number().int(), planId: z.string(),
  kind: z.enum(['claim', 'note', 'submit', 'block', 'unblock', 'approve', 'feedback', 'release', 'reopen']),
  actor: z.enum(['agent', 'human', 'system']),
  sessionId: z.string().optional(), worktree: z.string().optional(), branch: z.string().optional(),
  text: z.string().optional(), at: z.number().int(),
})
const projectRecord = z.object({
  projectId: z.string(), commonDir: z.string(), repoName: z.string(),
  baseBranch: z.string(), roadmapPath: z.string(), events: z.array(ledgerEvent), updatedAt: z.number().int(),
})

export const roadmapBoardDomain = defineDomain({
  name: 'dsh_roadmap_board_v2', version: 1, layout: 'per-record',
  tables: { projects: domainTable(projectRecord) },
})

/** @returns {Promise<import('@deepseek-ai/dsh-storage-domain').Domain<any>>} */
export async function openBoard(ctx) {
  const domain = await ctx.storageDomain.open(roadmapBoardDomain)
  ctx.effect(() => () => domain.close(), 'roadmap-board: storage')
  const table = domain.table('projects')
  return {
    view: async (projectId) => table.get(projectId),
    append: (projectId, event) => table.update(projectId, record => ({
      ...record, events: [...record.events, event], updatedAt: Date.now(),
    })),
  }
}
```

(`update` rejects `missing-key` for an absent record — create with `put` on first sight.)

---

## 6. `ctx.webServer` routes with SSE, Peer admission (DSH ≥ 0.2.3), and legacy `requestRejection` (DSH ≤ 0.2.2)

**Verified** against `packages/host/webserver/src/index.ts`, `packages/host/open-in-app/src/index.ts`, and upgrade guide `v0.2.2-rc.2/connection-page-peer`.

- Service: `ctx.webServer` (`packages/host/webserver/src/index.ts:41-44`).
- Register: `register(route: WebRoute | WebResourceRoute): () => void`, `WebRoute` (`packages/host/webserver/src/index.ts:119-127`):
  ```ts
  interface WebRoute {
    kind: 'exact' | 'prefix'
    path: string   // absolute, no trailing slash
    handler: (req: IncomingMessage, res: ServerResponse, peer?: PeerScope) => void | Promise<void>   // owns the full response, may stay open (SSE)
    auth?: 'anonymous' | 'required' | 'deny' | ((request: WebAuthRequest) => WebAuthPolicy)   // defaults to 'required' on DSH >= 0.2.3; ignored on DSH <= 0.2.2
  }
  ```
  Duplicate `(kind, path)` **throws**. The disposer removes the route.
- Admission across Host generations (`src/core/admission.mjs`):
  - **DSH ≥ 0.2.3** (`v0.2.2-rc.2/connection-page-peer`): `ctx.connection.requestRejection` is removed. Routes registered with `auth: 'required'` are admitted by `webServer` (`webserver/authorize`) and receive the authenticated `PeerScope` as the handler's trailing `peer` argument (`packages/host/open-in-app/src/index.ts:189-195`). Administrative board actions require a live `owner` Peer (`peer !== undefined && !peer.signal?.aborted` → else `401`; `peer.principal?.kind === 'owner'` → else `403`). When a Peer logs out or disposes, `peer.signal` (`AbortSignal`) aborts (`packages/client/connection/src/peer.ts:46`), so open SSE streams listen on `peer.signal` and end the response immediately.
  - **DSH ≤ 0.2.2**: `webServer` ignores `auth` and passes no `peer`; when `typeof ctx.connection?.requestRejection === 'function'`, the guard calls `connection.requestRejection(req)` (`401 | 403 | undefined`), combining the Host/Origin trust check with browser cookie auth (`dsh-auth-<authority>`).
  - **Fail-closed**: never write `connection?.requestRejection?.(req)` alone — on DSH ≥ 0.2.3 that optional call returns `undefined` and silently admits unauthenticated traffic if `peer` is unchecked. When neither `requestRejection` nor a live `Peer` is present, return `401`. Always send `Cache-Control: no-store` on admission refusals.
  - **Browser requests succeed with no header work**: same-origin `fetch('/api/roadmap-board/...')` and `new EventSource('/api/roadmap-board/stream?...')` carry the signed cookie automatically.

Minimal usage (SPEC §10's `/stream` + dual-Host guard):

```js
export const inject = ['connection', 'webServer']
export const BASE_PATH = '/api/roadmap-board'
const PING_MS = 15_000

export function createRequestGuard(connection) {
  return (req, peer) => {
    const legacy = connection?.requestRejection
    if (typeof legacy === 'function') return legacy.call(connection, req) ?? undefined
    if (peer === undefined || peer === null || peer.signal?.aborted === true) return 401
    if (peer.principal?.kind !== 'owner') return 403
    return undefined
  }
}

export function installApi(ctx, host) {
  const webServer = ctx.get('webServer')
  const guard = createRequestGuard(ctx.get('connection'))
  /** @type {Map<string, Set<(text: string) => void>>} */
  const streams = new Map()

  const rejected = (req, res, peer) => {
    const status = guard(req, peer)
    if (status === undefined) return false
    res.statusCode = status
    res.setHeader('cache-control', 'no-store')
    res.end()
    return true
  }
  const sendJson = (res, status, body) => {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify(body))
  }

  const openStream = (res, projectId, signal) => {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    let set = streams.get(projectId)
    if (set === undefined) {
      set = new Set()
      streams.set(projectId, set)
      host.unsubscribe.set(projectId, host.service.subscribe(projectId, (view) => {
        const frame = `data: ${JSON.stringify(view)}\n\n`
        for (const sink of [...(streams.get(projectId) ?? [])]) { try { sink(frame) } catch {} }
      }))
    }
    const write = (text) => { res.write(text) }
    set.add(write)
    write(`data: ${JSON.stringify(host.service.view(projectId))}\n\n`)
    const ping = setInterval(() => { try { res.write(': ping\n\n') } catch { clearInterval(ping) } }, PING_MS)
    ping.unref?.()
    let closed = false
    const onAbort = () => { close(); try { res.end() } catch {} }
    const close = () => {
      if (closed) return
      closed = true
      clearInterval(ping)
      signal?.removeEventListener?.('abort', onAbort)
      const current = streams.get(projectId)
      if (current === undefined) return
      current.delete(write)
      if (current.size > 0) return
      streams.delete(projectId)
      host.unsubscribe.get(projectId)?.()
      host.unsubscribe.delete(projectId)
    }
    res.on('close', close)
    res.on('error', close)
    signal?.addEventListener?.('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
  }

  const handler = async (req, res, peer) => {
    if (rejected(req, res, peer)) return
    const url = new URL(String(req.url), 'http://localhost')
    const rest = url.pathname.startsWith(BASE_PATH) ? url.pathname.slice(BASE_PATH.length) : url.pathname
    try {
      if (req.method === 'GET' && rest === '/stream') {
        const projectId = url.searchParams.get('projectId')
        if (projectId === null) return sendJson(res, 400, { code: 'missing-project' })
        return openStream(res, projectId, peer?.signal)
      }
      if (req.method === 'GET' && rest === '/view') {
        return sendJson(res, 200, host.service.viewBy(url.searchParams))
      }
      return sendJson(res, 404, { code: 'roadmap-board/not-found', message: `No route ${rest}.` })
    } catch (error) {
      return sendJson(res, error.status ?? 500, { code: error.code ?? 'roadmap-board/internal', message: String(error.message ?? error) })
    }
  }

  ctx.effect(() => webServer.register({ kind: 'prefix', path: BASE_PATH, auth: 'required', handler }), 'roadmap-board: HTTP API')
}
```

---

## 7. Right sidebar tab on the client

**Verified** (registration contract, React, sessionId, HTTP, locale) / **partly Unverified** (opening a
session link — see the note).

Register the tab **type** in `ctx.sidebarRightTabs`, the **body** in slot `sidebar.right.pane.tab`, and
optionally the live **title** in `sidebar.right.pane.tab.title`:

- `ctx.sidebarRightTabs.register(definition: SidebarRightTabDefinition): () => void`
  (`packages/client/ui-sidebar-right/src/client/tab-registry.ts:253-281`, type at `:94-139`). Fields:
  `id` (unique implementation identity, also the slot key; a second registration of the same `id` throws),
  `kind` (open discriminator, `ctx.sidebarRight.openTab(kind)`), `title(address) => string`,
  `guide?: [{ id, order, title(), description() }]`, `priority?: 'builtin' | 'extension'` (default
  `extension`), `keepMounted?`, `multiple?`, `patterns?`, `canOpen?`.
- Slots: `packages/client/ui-sidebar-right/src/client/contract/slots.ts:59-78` — both keyed,
  `scope: 'session'`. Body props include `sessionId: SessionId` and `useSession` (`SessionStandardProps`,
  `packages/client/ui-session/src/client/index.ts:166-175`), which is what `dsh-working-note/client.js:902`
  and `:931` read.
- React: `client.js` is a plain module-loader factory; React comes from the loader's `require`:
  `client.js:21-25` — `const React = require('react')`, `const h = React.createElement`. The bundle is
  exported as a module-level `face = { inject: [...], apply(ctx) {...} }` (`client.js:800-813`) because the
  loader reads `apply`/`inject` from the bundle exports.
- Locale: `ctx.locale.register(ns, { en: {...}, vi: {...} })` then `const t = ctx.locale.bind(ns)`
  (`client.js:821-826`; API `packages/client/locale/src/client/index.ts:395-424`). A duplicate registration
  for a namespace+locale **throws** — `client.js:821-826` deliberately swallows
  `/already has locale/` so an HMR replacement does not fail.
- HTTP from the client: plain `fetch(`${BASE}${path}`, { method, headers: { 'content-type':
  'application/json' }, body })` with the same-origin cookie, and `new EventSource(`${BASE}/stream?...`)`
  (`client.js:244-256`, `:260-268`). **No auth header is added by the plugin**; the browser cookie does it
  (§6).
- Opening a session link: the shipped navigation service is `ctx.uiWorkspace.openSession(sessionId)`
  (`UiWorkspace`, `packages/client/ui-workspace/src/client/navigation.ts:40-45`; reachable from a plugin as
  `ctx.uiWorkspace`, declared in the client `inject` list e.g.
  `packages/client/ui-schedule/src/client/index.ts:80`). **Unverified: `<why>`** — `dsh-working-note` performs
  no session navigation (`client.js` has no `openSession`), so there is no third-party precedent in this
  workspace; the call is verified in source only and must be exercised in a browser during P1.

Minimal usage:

```js
window.__ModuleLoader__.load({
  id: 'dsh-roadmap-board',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React
    const NS = 'roadmapBoard'
    const BASE = '/api/roadmap-board'

    const DICT = {
      en: { 'tab.title': 'Roadmap', 'tab.guide': 'Roadmap board', 'tab.guideDescription': 'Plans, claims, and review' },
      vi: { 'tab.title': 'Lộ trình', 'tab.guide': 'Bảng lộ trình', 'tab.guideDescription': 'Kế hoạch, nhận việc và duyệt' },
    }

    const face = {
      inject: ['slots', 'locale', 'sidebarRightTabs', 'uiWorkspace'],
      apply(ctx) {
        try { ctx.effect(() => ctx.locale.register(NS, DICT), 'roadmap-board: copy') } catch (error) {
          if (!/already has locale/.test(String(error?.message ?? error))) throw error
        }
        const t = ctx.locale.bind(NS)
        const tabId = 'dsh-roadmap-board'
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: tabId, kind: 'roadmap-board', keepMounted: true, priority: 'extension',
          title: () => t('tab.title'),
          guide: [{ id: 'roadmap', order: 30, title: () => t('tab.guide'), description: () => t('tab.guideDescription') }],
        }), 'roadmap-board: tab type')

        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab', key: tabId, locale: NS,
        }, (props) => {
          const sessionId = props.sessionId
          const [view, setView] = useState(null)
          useEffect(() => {
            const source = new EventSource(`${BASE}/stream?projectId=${encodeURIComponent(sessionId)}`)
            source.onmessage = (event) => setView(JSON.parse(event.data))
            return () => source.close()
          }, [sessionId])
          const openClaimant = (claimSessionId) => { ctx.uiWorkspace.openSession(claimSessionId) }
          return h(RoadmapBoard, { view, t, openClaimant })
        }))
      },
    }
    return face
  },
})
```

`ctx.sidebarRight.openTab(kind)` opens the page itself (`tab-registry.ts` README §"the type";
`dsh-working-note/client.js:887-897` calls it as `ctx.sidebarRight.openTab('working-note')`).

---

## 8. Installing a local bundle into the `web` profile and reloading

**Verified.**

- Profile: `/home/openclaw/.dsh-repo/profiles/web`, manifest `package.json` with
  `"dsh": { "profile": { "bundles": [...], "patchReload": "live" } }`. Existing local plugins are plain
  `link:` dependencies, e.g. `"dsh-working-note": "link:/home/openclaw/Projects/dsh-working-note"`, and the
  package is symlinked into `node_modules/dsh-working-note`.
- **Install spec**: `installBundle(spec)` accepts an **absolute local directory** or `file:`/`link:` +
  absolute path (`packages/boot/plugin-manager/src/install-spec.ts:71-75`: a relative path is refused —
  "a local path must be absolute"); a directory resolves to a `link:` dependency
  (`packages/boot/plugin-manager/README.md:52`: "development targets retain the ordinary `link:`
  dependency"). With HMR mounted, re-installing an already-installed package fails `already-installed`
  (`src/index.ts:983-988`) — remove the bundle first (`remove_bundle` or
  `dsh plugin --profile web remove dsh-roadmap-board`), then install.
- Ways to run it:
  - Agent tool `plugin_manager` with `action: "install_bundle"`, `target: "/home/openclaw/Projects/dsh-roadmap-board"`
    (tool schema `packages/boot/plugin-manager/src/tools.ts:89-100`; `install_bundle` branch `:148-154` sets
    `enabled` default true). Requires danger-full-access permission or approval for that call.
  - CLI: `dsh plugin --profile web add /home/openclaw/Projects/dsh-roadmap-board`
    (`apps/cli/src/args.ts:99` help example: `dsh plugin --profile tui add <package>`; `add` is pnpm `add`
    under the profile lock, `packages/boot/plugin-manager/src/operations.ts:597-610`). Stop the running
    `dsh web` first, or use the tool form which goes through the live manager.
- The package must declare the bundle: `package.json` `dsh.bundle.patch = "./cordis.patch.yml"` (else
  `not-bundle`, `tools.ts:28-32`), plus `dsh.client` for the browser half (`dsh-working-note/package.json`
  reference shape: `"dsh": { "bundle": { "patch": "./cordis.patch.yml" }, "client": { "platform": "web",
  "immediately": true, "inject": [...] } }`). Host modules resolve `@deepseek-ai/*` from the installation;
  no dependency list is needed for shipped packages (`references/dsh-plugin-recipes.md` §A).
- **Reload**, three different cases:
  1. `cordis.patch.yml` / config edits: the `web` profile is `patchReload: "live"`
     (`.agents/notes/implemented/architecture/2026-08-22-single-dsh-application-launcher.md:27-37`), so the
     launcher's config watcher recomposes rows without a restart.
  2. A newly installed bundle: the manager applies it (HMR present, `installBundle` reports
     `application: "applied"`); no restart. Without HMR the result is `restart-required`.
  3. Changes to the plugin's own `index.mjs`/`src/*.mjs`: **module HMR is disabled in `dsh-base`**
     (same note, `:35`) — edit the source, then reload the plugin entry: `plugin_manager`
     `set_plugin`/`set_bundle` off+on, or restart `dsh web`. `client.js` changes need a browser page reload
     (`references/dsh-plugin-recipes.md` §I: "Client code changes need a page refresh; core-slot changes need
     the Web bundle rebuilt").
- Verify live state: `plugin_manager` `list_plugins` (row id `roadmap-board`), `list_bundles`
  (`dsh-roadmap-board`), and the client's sidebar guide card in the running GUI at
  `http://127.0.0.1:3080`.

---

## Blockers and SPEC corrections

1. **SPEC §5 / §12 "session deletion" has no DSH surface.** No deletion event and no deletion API exist
   (§3). Blocked pending a SPEC decision: either drop "deleted" or define it as
   "unresumable", proven by `resolveAgent → session/not-found`. Archive already covers the realistic path.
2. **SPEC §12 "turn end reasons: `TurnEndReasonMap` includes `error` and `interrupted`"** is incomplete:
   a *user cancel* is `aborted` + `reason.kind === 'user'`; `interrupted` is a crash-orphaned closer and
   `forked` a fork boundary. Auto-release must key on `error`, and on `aborted` only for non-`user` causes
   (§1).
3. **SPEC §12 "Resume a non-live session: `ApiSessionAgentController.resolveAgent`"** — the class is not on
   `ctx`; use `ctx.sessionController.resolveAgent` (§2).
4. **`agent.followup` returns `void`** — SPEC §7 step 3 cannot detect "cannot be resumed" from the call;
   it must come from `resolveAgent`'s `session/not-found` before delivery, and (optionally)
   `ctx.sessions.flush` to confirm durability (§2).
5. **Opening a session link from the client uses `ctx.uiWorkspace.openSession`**, which has no third-party
   precedent here — needs a browser check in P1 (§7).
6. Everything else in SPEC §12 is confirmed: storage domain, tools + `exec.agent.session.header.id`,
   `ctx.webServer` (`auth: 'required'` + owner `Peer` on DSH ≥ 0.2.3, `ctx.connection.requestRejection` fallback on DSH ≤ 0.2.2), `ctx.workingDirectory.get` (not
   "`dsh-working-directory`"), `workspace/session-archived`, `sidebar.right.pane.tab` +
   `ctx.sidebarRightTabs.register`.

---

## 9. Working directory by session id

**Verified.** The one production precedent for exactly this problem (a Host owner holding only a
`sessionId`, needing the directory of a possibly cold session) is
`packages/experimental/worktree/src/archive.ts:200-225`. It uses **two paths, live and cold**, and both
land on `ctx.workingDirectory`:

| Candidate | Verdict |
|---|---|
| `ctx.workingDirectory.get(session)` | The only correct reader — but needs a **`Session`**, not an id (`packages/session/working-directory/src/index.ts:141-143`). |
| `ctx.sessions` | Live-only registry: `get(id)` returns `undefined` for a cold session (`packages/core/session/src/index.ts:1455-1457`). Correct as the *fast path*. |
| `ctx.sessionQuery.inspectSession(id, read, signal)` | The cold path: prepares the stored session **without attaching or resuming it**, then runs a synchronous getter. Exact answer to this question. |
| `ctx.sessionProjectionCache.cachedSnapshot(header, ['workingDirectory'])` | Optional zero-log-read fast path; needs a **`SessionHeader`**, not a bare id, and may be stale. |
| `ctx.sessionController.resolveAgent(id)` | Correct but **expensive and side-effecting**: it resumes (publishes) the session and composes an Agent. Use only when you must deliver a turn (see §2). |
| `ctx.sessionQuery.observeSession(id)` | Works but returns a full event array and a lease you must dispose; `inspectSession` is the narrow form. |

Evidence:
- **Live**: `ctx.sessions.get(sessionId)` → `Session`, then `ctx.workingDirectory.get(session)` returns the
  effective absolute directory with no filesystem I/O (`packages/session/working-directory/src/index.ts:141-143`,
  installed `lib/index.js:99`), falling back to the deployment `defaultDirectory` when the projection holds
  `null`. Projection: `workingDirectory: string | null`, `init: header => header.cwd ?? null`,
  `apply` reads `working-directory/change` (`:104-110`; declared `:62-65`) — so `cd` changes are honored.
- **Cold**: `inspectSession(sessionId, session => ctx.workingDirectory.get(session), signal)`
  (`packages/session-query/session-query/src/index.ts:158-160`; implementation
  `src/observation.ts:99-106`). Its `acquire()` prefers the live session and otherwise prepares a persisted
  one without publishing it (`src/observation.ts:131-177`). Call sites: `worktree/src/archive.ts:217`, `:224`,
  `:235`.
- **Why the projection still works on a prepared Session**: `inspect` passes `projectionMode: 'none'`, which
  only suppresses `observation.projections` (a snapshot of *client* wire values, `observation.ts:181`,
  `:313-315`). The working-directory unit folds lazily per `Session` through
  `ProjectionHandle.stateOf` → `cellFor`, which builds a cell by replaying `session.snapshotEvents()`
  (`packages/session/session-projection/src/index.ts:839-853`) — for an unpublished prepared session too.
  That is exactly how `worktree` reads a cold session's directory.
- **Failure mode**: a session that is neither live nor stored throws `SessionQueryError` with code
  `SESSION_QUERY_SESSION_NOT_FOUND` (`packages/session-query/session-query/src/config.ts:44`,
  constructors `corpus.ts:318` / `observation.ts:133-134`, `:385-390`). Catch it and return `undefined`
  instead of letting a stale browser id 500 the route.
- **Optional fast path** (`worktree/src/archive.ts:221-224`): the projection cache answers from a durable
  checkpoint with no log read — `ctx.sessionProjectionCache.cachedSnapshot(header, ['workingDirectory'])`
  (`packages/session/session-projection-cache/src/index.ts:162-170`, service `:114`, Context member `:64-66`),
  and returns `undefined` when there is no usable row. Its doc says the view "is as stale as the last durable
  checkpoint but never wrong" (`:150-153`). It needs a `SessionHeader`, which costs the same listing you were
  trying to avoid; skip it unless you already hold the header.

Snippet (drop-in for a Host HTTP handler):

```js
/**
 * The effective working directory of one Session, live or cold, without resuming it.
 * @param {object} ctx Host context with `sessions`, `sessionQuery`, and `workingDirectory`.
 * @param {string} sessionId Session identity from the request.
 * @returns {Promise<string|undefined>} the directory, or undefined when the session is unknown.
 */
export async function cwdOfSession(ctx, sessionId) {
  const live = ctx.sessions?.get?.(sessionId)
  if (live !== undefined) return ctx.workingDirectory.get(live)      // fast path, no I/O
  try {
    return await ctx.sessionQuery.inspectSession(
      sessionId,
      session => ctx.workingDirectory.get(session),                  // cold path, no resume
    )
  } catch (error) {
    if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return undefined
    throw error
  }
}
```

Injection: add `'sessions'`, `'sessionQuery'`, and `'workingDirectory'` to the plugin's `inject` array — all
three are mounted by `dsh-base` (`packages/bundle/base/cordis.patch.yml:157-158` mounts
`session-query-sqlite`, which provides `ctx.sessionQuery`; `:166-167` mounts `working-directory`;
`ctx.sessions` comes from the Session layer the same bundle mounts). Reading them through the declared
`ctx.<name>` properties is correct only because they are injected; `ctx.get('sessionProjectionCache')` stays
the optional form (`packages/AGENTS.md`: optional services use `ctx.get`).

Caution for SPEC §6/§10: this answer is the **directory**, not a git repository. `cwdOfSession` may return a
subdirectory of the checkout; resolve the worktree/toplevel yourself (`git rev-parse --show-toplevel` in that
directory) before comparing projects — a session that ran `cd` keeps the same project but not the same string.

### Sidebar tab body: is `props.sessionId` always present?

**Verified: yes — it is statically non-optional and always supplied for the tab body.**

1. The tab kind is declared `scope: 'session'` for both seats
   (`packages/client/ui-sidebar-right/src/client/contract/slots.ts:59-64`, `:73-78`).
2. Slot props are derived from that scope: `PropsRuntime` includes
   `ScopeStandardProps<ScopeOf<K>>`, and `'session'` selects `SessionStandardProps`
   (`packages/client/ui-slots/src/index.ts:246-250`, `:255-262`; `SlotScope` union `:104`).
3. `SessionStandardProps` declares `sessionId: SessionId` **non-optional**, unlike the
   `SessionMaybeStandardProps` variant whose `sessionId: SessionId | undefined` is for `'session-maybe'`
   (`packages/client/ui-session/src/client/index.ts:166-175` vs `:177-186`).
4. Runtime: `BUILTIN_SOURCE` materializes `props: { sessionId: binding.sessionId }`
   (`packages/client/ui-session/src/client/index.ts:266-276`), and `SessionBinding.sessionId` is
   `readonly sessionId: SessionId` (`packages/api/session-controller/src/client/sessions/service.ts:105-112`).
5. The seat that hosts the tab body is itself a `scope: 'session'` registration whose inject receives the id:
   `'rightbar.session': { kind: 'single', scope: 'session' }` and `inject: (sessionId) => ({ … })`
   (`packages/client/ui-sidebar-right/src/client/index.ts:236`, `:244-263`).

Practical consequence: read `props.sessionId` directly in the tab body (as `dsh-working-note/client.js:902`,
`:931` does). The `'session-maybe'` care is only needed for seats outside a Session — the
`conversation.input.dock` strip in that plugin reads the same prop from a session-scoped seat, not a maybe one.
Scope gating is a **type-level** guarantee plus the framework's binding; a defensive
`if (props.sessionId === undefined) return null` is dead code, and an absent Session renders no tab body at all.
