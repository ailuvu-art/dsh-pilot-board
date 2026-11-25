# CONTRACTS — module interfaces (binding for every agent)

Plain ESM (`.mjs`), Node ≥ 22, no dependencies, tests with `node --test` + `node:assert/strict`.
Errors: `import { fail, RoadmapError } from './errors.mjs'` → `throw fail('code', 'message')`.
SPEC.md is the source of truth for behaviour; this file fixes the function signatures.

## src/parser.mjs  (owner: agent `parser`)

```js
/** @param {string} text  ROADMAP.md content */
export function parseRoadmap(text) → {
  title: string | null,
  phases: Array<{ id, title, description: string, line: number,
                  plans: Array<{ id, title, description: string, doneWhen: string|null,
                                 depends: string[], line: number }> }>,
  errors: Array<{ code: 'duplicate-id'|'plan-outside-phase'|'unknown-dependency'|'dependency-cycle',
                  message: string, line?: number }>
}
export function planIndex(parsed) → Map<planId, plan & { phaseId }>
```
- Lines are 1-based. Description = trimmed Markdown under the heading excluding the `- Done when:` / `- Depends:` bullets.
- `Depends: —`, `-`, `none`, or empty → `[]`. IDs split on `,` and whitespace.
- Never throws on bad input; problems go into `errors`. `orphan-state` is NOT the parser's job.
- Tests: `tests/unit/parser.test.mjs` (fixture `tests/fixtures/ROADMAP.md` + inline strings).

## src/ledger.mjs  (owner: agent `ledger`)

Pure functions, no I/O, no clock (caller passes `at`).

```js
export const STATES = ['todo','in_progress','blocked','review','done']
/** Fold events (ordered by seq) into per-plan state. */
export function fold(events) → Map<planId, {
  status, claim: { sessionId, worktree, branch, at } | null,
  lastSummary: string|null, lastFeedback: string|null, lastClaimant: string|null,
  updatedAt: number, events: LedgerEvent[] }>
/** Validate one transition; returns the event to append (with seq = last+1) or throws fail(code). */
export function applyCommand(events, cmd, ctx) → LedgerEvent
//   cmd = { kind, planId, actor, sessionId?, worktree?, branch?, text?, at }
//   ctx = { planExists(planId): boolean, dependsOf(planId): string[], sessionExists?(sessionId): boolean }
/** Drop oldest `note` events first, then oldest of any kind, until length ≤ max. Never renumbers seq. */
export function capEvents(events, max) → LedgerEvent[]
/** Session's active claim (in_progress|blocked|review) or null. */
export function activeClaimOf(state, sessionId) → planId | null
```
- Transition table, preconditions, error codes: SPEC §5 exactly. Agents (`actor:'agent'`) may only claim/note/submit/block/unblock. Humans: approve/feedback/release/reopen. `system`: release only (auto-release; rejected if plan is `review`).
- `reopen`: if `ctx.sessionExists?.(lastClaimant)` and that session has no other active claim → plan goes `in_progress` with claim restored to lastClaimant; else `todo`. Encode the outcome in the event (`sessionId` set ⇒ reassigned).
- `fold` must be the ONLY place encoding the state machine; `applyCommand` checks by folding then comparing.
- Tests: `tests/unit/ledger.test.mjs` — every row of SPEC §5 table, every error code, cap behaviour.

## src/git.mjs  (owner: agent `git`)

All functions async, take `{ timeoutMs }`, use `child_process.execFile('git', …)` (never a shell).

```js
export async function resolveProject(cwd, opts) → { projectId, commonDir, repoName, toplevel } | null   // null = not a git repo
export async function readBaseFile(commonDirOrCwd, baseBranch, path, opts) → { commit: string, text: string } | null  // null = branch or file missing
export async function baseHead(cwdOrCommonDir, baseBranch, opts) → string | null
export async function currentBranch(cwd, opts) → string   // 'HEAD@<sha7>' when detached
```
- projectId = first 16 hex of sha256(realpath(git rev-parse --path-format=absolute --git-common-dir)).
- repoName = basename of the main worktree (dirname of commonDir when it ends in `.git`).
- Tests: `tests/host/git.test.mjs` create temp repos with `git init -b main`, a second worktree, detached HEAD.

## src/store.mjs  (lead)
`memoryTable()` and `fromDomain(domain)` like dsh-working-note; table `projects`, key projectId, value `ProjectRecord` (SPEC §9).

## src/service.mjs, tools.mjs, api.mjs, lifecycle.mjs, client.js
Built after P1 against the contracts above (see later briefs).

---

# P2–P4 contracts

Verified DSH API facts: `docs/DSH-API.md` (read the relevant section before using any DSH API).

## src/service.mjs  (owner: agent `service`)

```js
export function createRoadmapService({
  table,                 // store table (memoryTable() in tests): get/entries sync, put async
  archives,              // optional { put(key, event), readPlan(projectId, planId, through) → Promise<LedgerEvent[]> };
                         //   without it no plan is compacted
  config,                // resolveConfig() result
  git = gitModule,       // { resolveProject, readBaseFile, baseHead, currentBranch } — injectable for tests
  now = Date.now,
  sessionExists,         // optional (sessionId) => boolean, passed to ledger reopen
  deliverFeedback,       // optional async (sessionId, message: string) => { ok: true } | { ok: false, code }
  logger,                // optional { info, warn }
}) → RoadmapService

interface RoadmapService {
  // project resolution / views
  projectForCwd(cwd): Promise<string>                      // projectId; creates ProjectRecord on first sight; throws fail('not-a-project')
  refresh(projectId, { force? }): Promise<BoardView>       // re-reads base branch roadmap when head changed (or force)
  view(projectId): BoardView                               // last computed view; throws fail('unknown-project')
  listProjects(): { projectId, repoName }[]
  subscribe(projectId, fn: (view: BoardView) => void): () => void   // fn called after every mutation / refresh that changed the view
  setProjectSettings(projectId, { baseBranch?, roadmapPath? }): Promise<BoardView>

  // agent ops — resolve project from cwd, refresh first, record worktree (git toplevel) + branch
  claim({ sessionId, cwd, planId }): Promise<{ view, plan: PlanView, feedback: string[] }>
  note({ sessionId, cwd, planId, text }): Promise<{ view, plan }>
  submit({ sessionId, cwd, planId, text }): Promise<{ view, plan }>
  block({ sessionId, cwd, planId, text }): Promise<{ view, plan }>
  unblock({ sessionId, cwd, planId, text? }): Promise<{ view, plan }>
  status({ sessionId, cwd, phaseId? }): Promise<{ view, ownPlanId: string|null, claimable: string[] }>

  // human ops (board) — return BoardView
  approve({ projectId, planId }), feedback({ projectId, planId, text }),
  release({ projectId, planId, text? }), reopen({ projectId, planId })

  // system
  releaseSession(sessionId, cause: string): Promise<number>   // auto-release every active non-review claim of that session; returns count
  close(): void
}
```
- BoardView / PlanView exactly as SPEC §9. `errors` = parser errors + `orphan-state` for ledger plan ids missing from the roadmap (those plans appear in `removedPlans`). If base branch or roadmap file is missing → `errors: [{code:'roadmap-missing', …}]`, `phases: []`. Agent ops on a project with parser errors still work for valid plans (reject unknown ids with `unknown-plan`).
- Writes serialised per project (a promise chain). Append = `applyCommand` → push → `capEvents(maxEventsPerProject)` → `table.put`. Then recompute view and notify subscribers.
- `feedback`: after recording, call `deliverFeedback(claimSessionId, text)` with the SPEC §7 message. If missing or `{ok:false}` → append system `release` with text `feedback undeliverable: <code>`. Return the final view.
- `release` by system must not touch `review` plans (ledger already enforces).
- Timeline in PlanView bounded to the last 50 events of that plan. A completed plan's checkpoint (`{ planId, seq, state, lastClaim? }`) is constant size: it adds only the raw claim metadata (`sessionId`, `worktree`, `branch`) of `state.lastClaimant`. `claims`, `feedback` and `lastEvent` are the legacy shape (read, never written).
- The archive is read only by `claim` (feedback for the new claimant: archived events with `seq ≤ checkpoint.seq`, in seq order, appended to the retained window) and, for a reducer-legal reopen whose session's raw claim is archived but is not the checkpoint's `lastClaim`, by the reopen mutation. Board refresh/view never reads it.
- Head check: `refresh` without force calls `git.baseHead` at most once per `pollIntervalMs` per project.

## src/tools.mjs  (owner: agent `service`)

```js
export function createTools({ service, config, cwdOf }) → ToolDefinition[]
// cwdOf(exec) → string   (Host passes exec => ctx.workingDirectory.get(exec.agent.session))
```
Six tools per SPEC §6 (`roadmap_status`, `roadmap_claim`, `roadmap_note`, `roadmap_submit`, `roadmap_block`, `roadmap_unblock`). Shape like docs/DSH-API.md §4: `{ name, description, parameters (JSON schema, snake_case), output: { schema: {type:'string'}, render }, presentCall, execute(args, exec) }`. Session id from `exec.agent.session.header.id`. Results plain text, truncated to `config.toolResultMaxChars`. A `RoadmapError` becomes text `Error <code>: <message>` (returned, not thrown).

## src/api.mjs  (owner: agent `api`)

```js
export const BASE_PATH = '/api/roadmap-board'
export function createApiHandler({ service, rejection, cwdOfSession }) → (req, res) => Promise<void>
// rejection(req) → 401|403|undefined ; cwdOfSession(sessionId) → string|undefined (Host-provided)
```
Routes exactly SPEC §10 plus `PUT /projects/:projectId/settings {baseBranch?, roadmapPath?}`. `GET /view?sessionId=` resolves the session's cwd → `service.projectForCwd` → `refresh`. SSE per docs/DSH-API.md §6 (initial frame, `: ping` every 15s, cleanup on close). Errors `{ code, message }` with `RoadmapError.status`; unknown → 500. Body limit 64 KiB, JSON only. Tests: `tests/host/api.test.mjs` with a real `http.createServer` + a fake service object.

## client.js + locale/*.json + icon.svg  (owner: agent `ui`)
Tab per SPEC §8 and docs/DSH-API.md §7. Talks only to the HTTP API above; renders BoardView. Opens claimant session via `ctx.uiWorkspace?.openSession?.(id)` (guarded).

## src/lifecycle.mjs + index.mjs wiring  (lead)
