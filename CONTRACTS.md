# CONTRACTS — module interfaces (binding for every agent)

Plain ESM (`.mjs`), Node ≥ 22, no dependencies, tests with `node --test` + `node:assert/strict`.
Errors: core code uses `import { fail, RoadmapError } from './errors.mjs'` → `throw fail('code', 'message')`; a feature defines its own codes in `src/features/<id>/errors.mjs` with `defineErrors` and throws its own `fail`.
Structure and the rules for adding code: [ARCHITECTURE.md](ARCHITECTURE.md). New feature contracts go in `docs/features/<id>.md`, not in this file.
SPEC.md is the source of truth for behaviour; this file fixes the function signatures.
- `.roadmap/` project bundle sync (2026-12-08): [docs/features/project-sync.md](docs/features/project-sync.md) (routes under `/projects/:projectId/sync`, tool `roadmap_sync_status`, `ProjectRecord.bundleSync`).

## src/core/parser.mjs  (owner: agent `parser`)

```js
/** @param {string} text  ROADMAP.md content */
export function parseRoadmap(text) → {
  title: string | null,
  milestones: Array<{ id, title, description: string, line: number,
                      tasks: Array<{ id, title, description: string, doneWhen: string|null,
                                     depends: string[], line: number }> }>,
  errors: Array<{ code: 'duplicate-id'|'task-outside-milestone'|'unknown-dependency'|'dependency-cycle'|'legacy-id',
                  message: string, line?: number, id?: string /* duplicate-id */ }>,
  feedbackMarkers: Array<{ feedbackId: string, milestoneId: string|null, taskId: string|null, duplicateTaskId?: string, line: number }>
}
export function taskIndex(parsed) → Map<taskId, task & { milestoneId }>
```
- Lines are 1-based. Description = trimmed Markdown under the heading excluding the `- Done when:` / `- Depends:` bullets.
- `Depends: —`, `-`, `none`, or empty → `[]`. IDs split on `,` and whitespace.
- Never throws on bad input; problems go into `errors`. `orphan-state` is NOT the parser's job.
- `<!-- roadmap-feedback:<id> -->` on its own line (≤ 3 spaces, outside code) is a feedback marker (`FEEDBACK_MARKER`): recorded in `feedbackMarkers` with the enclosing milestone/task (null outside one, or after a duplicate task heading) and excluded from descriptions; `duplicateTaskId` is set when it sits under an ignored duplicate task heading.
- Non-blank lines right after a `- Done when:` bullet, indented ≥ 2 columns past the bullet's indent, continue `doneWhen` (trimmed, joined with `\n`).
- Tests: `tests/unit/parser.test.mjs` (fixture `tests/fixtures/ROADMAP.md` + inline strings).

## src/core/ledger.mjs  (owner: agent `ledger`)

Pure functions, no I/O, no clock (caller passes `at`).

```js
export const STATES = ['todo','in_progress','blocked','review','done']
/** Fold events (ordered by seq) into per-task state. */
export function fold(events) → Map<taskId, {
  status, claim: { sessionId, worktree, branch, at } | null,
  lastSummary: string|null, lastFeedback: string|null, lastClaimant: string|null,
  updatedAt: number, events: LedgerEvent[] }>
/** Validate one transition; returns the event to append (with seq = last+1) or throws fail(code). */
export function applyCommand(events, cmd, ctx) → LedgerEvent
//   cmd = { kind, taskId, actor, sessionId?, worktree?, branch?, text?, at }
//   ctx = { taskExists(taskId): boolean, dependsOf(taskId): string[], sessionExists?(sessionId): boolean }
/** Drop oldest `note` events first, then oldest of any kind, until length ≤ max. Never renumbers seq. */
export function capEvents(events, max) → LedgerEvent[]
/** Session's active claim (in_progress|blocked|review) or null. */
export function activeClaimOf(state, sessionId) → taskId | null
```
- Transition table, preconditions, error codes: SPEC §5 exactly. Agents (`actor:'agent'`) may only claim/note/submit/block/unblock. Humans: approve/mark-done/feedback/release/reopen. `system`: release only (auto-release; rejected if task is `review`).
- `reopen`: if `ctx.sessionExists?.(lastClaimant)` and that session has no other active claim → task goes `in_progress` with claim restored to lastClaimant; else `todo`. Encode the outcome in the event (`sessionId` set ⇒ reassigned).
- `fold` must be the ONLY place encoding the state machine; `applyCommand` checks by folding then comparing.
- Tests: `tests/unit/ledger.test.mjs` — every row of SPEC §5 table, every error code, cap behaviour.

## src/core/git.mjs  (owner: agent `git`)

All functions async, take `{ timeoutMs }`, use `child_process.execFile('git', …)` (never a shell).

```js
export async function resolveProject(cwd, opts) → { projectId, commonDir, repoName, toplevel } | null   // null = not a git repo
export async function readBaseFile(commonDirOrCwd, baseBranch, path, opts) → { commit: string, text: string } | null  // null = branch or file missing
export async function baseHead(cwdOrCommonDir, baseBranch, opts) → string | null
export async function currentBranch(cwd, opts) → string   // 'HEAD@<sha7>' when detached
/** Pure. Branch `task/<id>-<slug>` (`task/<id>` when the slug is empty); path `<parent of main worktree>/<repoName>-worktrees/<id>`. */
export function worktreeTarget({ commonDir, repoName, taskId, title }) → { root, branch, path }
/** `git worktree add -b <branch> -- <path> refs/heads/<baseBranch>` from `root`. Never overwrites, never prunes. */
export async function addWorktree({ root, branch, path, baseBranch }, opts) → { branch, path }
```
- `<id>` is the task ID lower-cased with `.` → `-`; the slug is the lower-cased title, non-alphanumerics → `-`, at most 40 chars.
- `addWorktree` throws `fail('worktree-exists')` and creates nothing when the branch exists, the path exists (`lstat`, so a broken symlink counts), or the path is already a registered worktree.
- projectId = first 16 hex of sha256(realpath(git rev-parse --path-format=absolute --git-common-dir)).
- repoName = basename of the main worktree (dirname of commonDir when it ends in `.git`).
- Tests: `tests/host/git.test.mjs` create temp repos with `git init -b main`, a second worktree, detached HEAD.

Merging approved work (SPEC §10.6):

```js
export function mainWorktreeRoot(commonDir) → string | null   // dirname of commonDir ending in `.git`; null = bare
export async function worktreeStatus(dir, opts) → { exists, branch: string|null, dirty: string[], operation: 'merge'|'rebase'|'cherry-pick'|null }
export async function branchHead(dir, branch, opts) → string | null       // full sha
export async function isAncestor(dir, branch, baseBranch, opts) → boolean  // branch already in base
export async function commitInBranch(dir, commit, baseBranch, opts) → boolean
export async function unmergedBranches(dir, baseBranch, opts) → string[]   // throws on git failure
export async function rebaseOnto(worktree, baseBranch, opts) → { ok, changed, conflicts: string[], message? }
export async function mergeNoFf(root, branch, message, opts) → { ok, commit: string|null, conflicts: string[], message? }
export async function removeWorktree(root, dir, opts) → { ok, message }    // no --force
export async function deleteBranch(root, branch, opts) → { ok, message }   // -d only
```
- `rebaseOnto` and `mergeNoFf` refuse without acting while a merge, rebase or cherry-pick is in progress; `mergeNoFf` also refuses a dirty tree. They abort only their own stopped operation, also when git throws.
- Tests: `tests/host/git-integrate.test.mjs`.

## src/core/store.mjs  (lead)
`memoryTable()` and `fromDomain(domain)` like dsh-working-note; table `projects`, key projectId, value `ProjectRecord` (SPEC §9).
- `fromDomain(domain, archives?, feedbackDomain?, agentsDomain?, qaBlobDomain?, roadmapsDomain?)`: the archive (`dsh_roadmap_board_archive_v2`), feedback (`dsh_roadmap_board_feedback_v1`, table `feedback`, key `feedbackKey(projectId, id)`), agents, QA evidence and roadmap documents (`dsh_roadmap_board_roadmaps_v1`, table `roadmaps`, key projectId; M12.2, see docs/features/roadmap-store.md) domains open lazily on first use.
- `feedbackTable(kv)` → `{ list(projectId), get(projectId, id), put(row) }` (async) over a key/value table; `lazyFeedbackTable(opener)` adds lazy open. Every open or table failure becomes `feedback-unavailable` (503); a `closed` or `unknown-state` failure closes and drops the handle so the next call reopens.

## src/features/milestone-feedback/service.mjs  (lead)

```js
export function createFeedbackService({ table, readView, now = Date.now, createId, knowsProject? }) → {
  counts(projectId): Promise<Record<milestoneId, { pending, linked, closed, prepared }>>   // storage only, never readView;
                                                           // unknown-project when knowsProject(projectId) is false
  list(projectId, milestoneId): Promise<FeedbackItem[]>   // unknown milestone → [] / its stored history, never 404;
                                                           // linked target: targetAvailable true | false (left roadmap) | null (roadmap unreadable)
  add(projectId, { milestoneId, sourceTaskId?, text, category? }, actor): Promise<FeedbackRecord>
  resolve(projectId, id, { version, targetTaskId?, reason? }, actor): Promise<FeedbackItem>   // 409 while a conversion is prepared
  prepareConversion(projectId, id, { version, title, criteria, destinationMilestoneId?, regenerate? }, actor)
    : Promise<{ feedback: FeedbackItem, preview: { taskId, baseCommit, markdown, destinationMilestoneId } }>
  reconcileConversion(projectId, id)
    : Promise<{ state: 'linked'|'awaiting-publication'|'conflict', feedback: FeedbackItem, conflict?: { kind, message, marker?, likelySame? } }>
  cancelConversion(projectId, id, { version })
    : Promise<{ state: 'cancelled'|'linked', feedback: FeedbackItem }>   // links instead when the marker is published; 409 when it is misplaced;
                                                                        // a cancelled task id goes to retiredTaskIds and is never reallocated
}
// knowsProject(projectId) → boolean, sync (index.mjs: service.listProjects()) ; table: feedbackTable(...) ; readView(projectId) → BoardView & { feedbackMarkers } (RoadmapService.readView: fresh read, not published)
```
- Validation, codes and shapes: SPEC §6 (feedback codes), §9 `FeedbackRecord`, §10.2. Add and link need a readable roadmap (`roadmap-missing` otherwise); close does not.
- Mutations run on a per-project promise chain and re-read the stored record inside it. Never writes the task ledger.
- Conversion rules (SPEC §10.2): `src/features/milestone-feedback/roadmap.mjs` exports the pure helpers `normalizeDraft`, `nextTaskId`, `renderTaskMarkdown`, `verifyTaskMarkdown` and `markerLine(feedbackId)`, and `checkPublication(row, view)` → `{ state: 'published'|'awaiting-publication' } | { state: 'conflict', conflict: { kind: 'collision'|'duplicate-marker'|'misplaced-marker'|'duplicate-task', message, marker?, likelySame? } }` (a view's `duplicate-id` errors keep their `id`). `list` reconciles prepared items on the project queue and turns any per-item failure into `publication.state: 'error'`. Nothing here writes the repository or the task ledger.
- `FEEDBACK_CATEGORIES` / `FEEDBACK_STATUSES` are the single source; the domain schema in `src/domain.mjs` derives its enums from them.

## src/features/agents/directory.mjs + src/features/agents/service.mjs  (lead)

```js
// src/features/agents/directory.mjs — files under .agent/ (pure format + safe disk access)
export const AGENTS_DIR, NAME_MAX, DESCRIPTION_MAX, BODY_MAX_BYTES, FILE_MAX_BYTES
export function nameError(name) → string|null ; fieldsError({ name, description, body }) → string|null
export function normalizeBody(text) → string ; hashOf(text) → sha256 hex
export function parseAgentFile(fileName, text) → AgentFile   // never throws; AgentFile = { name, description, body, extra, hash, error }
export function serializeAgent({ name, description, body, extra? }) → string
export async function listAgents(root) → AgentFile[] ; readAgent(root, name) → AgentFile|null
export async function writeAgent(root, { name, description, body, hash }) → AgentFile   // hash null = create
export async function removeAgent(root, name, hash) → void
export async function projectDir(root, parts, { create }) → string|null ; atomicWrite(dir, fileName, text) /* re-export of core/atomic-write */ ; readRegular(file) → string|null

// src/features/agents/schema.mjs — agentDefinitionEntrySchema(z), agentDirectoryDocSchema(z) (wired in src/domain.mjs, table `definitions`)
// src/features/agents/directory-doc.mjs — pure: derivedDirectory, nextDirectory, syncStatusOf, importFiles, sameContent
// src/features/agents/sync.mjs — createAgentSync(internals) → { exportUnlocked, importUnlocked, applyLinksUnlocked }

// src/features/agents/service.mjs
export function createAgentService({ rootOf, mappings?, models?, now?, serialize?, revision?, republish?, parseDirectory? }) → {
  list(projectId) → AgentView[] ; directory(projectId) → { version, agents, invalid, syncStatus }   // reads; never write, never lock
  create(projectId, { name, description, body, baseVersion }) → AgentView
  update(projectId, name, { description, body, baseVersion }) → AgentView ; remove(projectId, name, { baseVersion }) → { removed, version }
  createUnlocked / updateUnlocked / removeUnlocked / setModelUnlocked   // same, for callers already on the write slot (Master Confirm)
  exportFiles(projectId, { force? }) ; importFiles(projectId, { baseVersion, mode? }) ; links(projectId) ; applyLinks(projectId)
  setModel(projectId, name, { selection }) → AgentView ; models(projectId) → Catalog
  roster(projectId) → { name, description, route }[]   // ready only (M7.3)
  resolveForDelegation(projectId, name) → { agent, route }   // throws agent-not-found / agent-invalid / model-not-assigned / model-unavailable
}   // rootOf = RoadmapService.projectRoot (main working tree, null for bare); `serialize` = the kernel's write slot
    // (private chain when omitted); `revision`/`republish` = bumpAgentsRevision/republishShown; `mappings` = agentTables
    // with getDirectory/putDirectory (store.mjs). M12.4: docs/features/roadmap-store.md §7.3, §11.
```
- Shapes and codes: SPEC §10.7. `git.mainWorktreeRoot(commonDir)` → string|null.

## src/features/delegate/  (lead)

```js
// model.mjs — pure text and labels
export const ASSIGNMENT_MAX_BYTES = 8192
export function delegationPrompt({ agent, task, assignment }) → string
export function renderRoster(roster) → string     // roster = [{ name, description, route }]
export function markDelegated(activity, agentOf) → Activity   // delegated: boolean, agent?

// registry.mjs — the subagents the board started, by child session
export function createDelegationRegistry({ listDelegations, putDelegation }, { onChange?, log? }) → {
  record(row) ; delegationOf(childSessionId) → string|null|undefined   // delegated | ad hoc | not loaded yet
  agentOf(childSessionId) ; load() ; isLoaded() ; isFailed()
}

// spawner.mjs — DSH `subagents` adapter
export function createSpawner(ctx) → { available(): boolean, start({ parent, cwd, label, route, prompt, signal }) → { childId, name } }

// service.mjs — extendService adds to the RoadmapService facade
rosterText(projectId) → Promise<string>
delegate({ sessionId, cwd, parent, name, assignment, signal })
  → Promise<{ text: string, taskId: string, note: string, warning: string|null }>   // codes → docs/features/delegate.md
```
- The feature reads the agents service, spawner and registry through `deps.delegate` (late-bound by `index.mjs`); it never imports the agents feature.
- Details, roster shape, refusal codes and card labels: [docs/features/delegate.md](docs/features/delegate.md).

## src/core/service.mjs, tools.mjs, api.mjs, lifecycle.mjs, client.js
Built after build step S1 against the contracts above (see later briefs).

---

# S2–S4 contracts (build steps)

Verified DSH API facts: `docs/DSH-API.md` (read the relevant section before using any DSH API).

## src/core/service.mjs  (owner: agent `service`)

The kernel. The public factory is `createRoadmapService` in `src/service.mjs`: the kernel plus every feature's `extendService` (for example the QA report methods in `src/features/qa-reports/service.mjs`).

```js
export function createRoadmapService({
  table,                 // store table (memoryTable() in tests): get/entries sync, put async
  archives,              // optional { put(key, event), readTask(projectId, taskId, through) → Promise<LedgerEvent[]> };
                         //   without it no task is compacted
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
  readView(projectId): Promise<BoardView & { feedbackMarkers }>   // fresh base-branch read, not published (milestone feedback)
  listProjects(): { projectId, repoName }[]
  subscribe(projectId, fn: (view: BoardView) => void): () => void   // fn called after every mutation / refresh that changed the view
  setProjectSettings(projectId, { baseBranch?, roadmapPath? }): Promise<BoardView>

  // agent ops — resolve project from cwd, refresh first, record worktree (git toplevel) + branch
  claim({ sessionId, cwd, taskId }): Promise<{ view, task: TaskView, feedback: string[] }>
  note({ sessionId, cwd, taskId, text }): Promise<{ view, task }>
  submit({ sessionId, cwd, taskId, text }): Promise<{ view, task }>
  block({ sessionId, cwd, taskId, text }): Promise<{ view, task }>
  unblock({ sessionId, cwd, taskId, text? }): Promise<{ view, task }>
  status({ sessionId, cwd, milestoneId? }): Promise<{ view, ownTaskId: string|null, claimable: string[] }>

  // human ops (board) — return BoardView
  approve({ projectId, taskId }), feedback({ projectId, taskId, text }),
  release({ projectId, taskId, text? }), reopen({ projectId, taskId })

  // system
  releaseSession(sessionId, cause: string): Promise<number>   // auto-release every active non-review claim of that session; returns count
  close(): void
}
```
- BoardView / TaskView exactly as SPEC §9. `errors` = parser errors + `orphan-state` for ledger task ids missing from the roadmap (those tasks appear in `removedTasks`). If base branch or roadmap file is missing → `errors: [{code:'roadmap-missing', …}]`, `milestones: []`. Agent ops on a project with parser errors still work for valid tasks (reject unknown ids with `unknown-task`).
- Writes serialised per project (a promise chain). Append = `applyCommand` → push → `capEvents(maxEventsPerProject)` → `table.put`. Then recompute view and notify subscribers.
- `feedback`: after recording, call `deliverFeedback(claimSessionId, text)` with the SPEC §7 message. If missing or `{ok:false}` → append system `release` with text `feedback undeliverable: <code>`. Return the final view.
- `release` by system must not touch `review` tasks (ledger already enforces).
- Timeline in TaskView bounded to the last 50 events of that task. A completed task's checkpoint (`{ taskId, seq, state, lastClaim? }`) is constant size: it adds only the raw claim metadata (`sessionId`, `worktree`, `branch`) of `state.lastClaimant`. `claims`, `feedback` and `lastEvent` are the legacy shape (read, never written).
- The archive is read only by `claim` (feedback for the new claimant: archived events with `seq ≤ checkpoint.seq`, in seq order, appended to the retained window) and, for a reducer-legal reopen whose session's raw claim is archived but is not the checkpoint's `lastClaim`, by the reopen mutation. Board refresh/view never reads it.
- Head check: `refresh` without force calls `git.baseHead` at most once per `pollIntervalMs` per project.

## src/tools.mjs  (owner: agent `service`)

```js
export function createTools({ service, config, cwdOf, agents? }) → ToolDefinition[]
// cwdOf(exec) → string   (Host passes exec => ctx.workingDirectory.get(exec.agent.session))
// agents = createAgentService(...) only in the Host: its roster is repeated to a claimant
```
Six tools per SPEC §6 (`roadmap_status`, `roadmap_claim`, `roadmap_note`, `roadmap_submit`, `roadmap_block`, `roadmap_unblock`), plus the feature tools (`roadmap_delegate`, docs/features/delegate.md; `roadmap_report_qa`, SPEC §10.9; the Master `master_*` tools, docs/features/master.md). Shape like docs/DSH-API.md §4: `{ name, description, parameters (JSON schema, snake_case), output: { schema: {type:'string'}, render }, presentCall, execute(args, exec) }`. Session id from `exec.agent.session.header.id`. Results plain text, truncated to `config.toolResultMaxChars`. A `RoadmapError` becomes text `Error <code>: <message>` (returned, not thrown).

## src/api.mjs  (owner: agent `api`)

```js
export const BASE_PATH = '/api/roadmap-board'
export function createApiHandler({ service, rejection, cwdOfSession }) → (req, res, peer?) => Promise<void>
// rejection(req, peer?) → 401|403|undefined, built by createRequestGuard(connection) in src/core/admission.mjs (refusals set Cache-Control: no-store)
// cwdOfSession(sessionId) → string|undefined (Host-provided)
```
Routes exactly SPEC §10 (including the §10.2 feedback routes) plus `PUT /projects/:projectId/settings {baseBranch?, roadmapPath?}`, and the feature routes, for example `GET /projects/:projectId/qa-reports[?taskId=]` (`{ reports }`, plus `branchHead: string|null` when `taskId` is given; docs/features/qa-reports.md). `createApiHandler` also takes `feedback` (the feedback service); without it the feedback routes answer `feedback-unavailable`. Feedback mutations pass the board actor `BOARD_ACTOR` (`'human'`), never a payload field. GET on an unknown milestone's feedback is 200 (history stays readable); POST is `unknown-milestone` 404. `GET /view?sessionId=` resolves the session's cwd → `service.projectForCwd` → `refresh`. SSE per docs/DSH-API.md §6 (initial frame, `: ping` every 15s, cleanup on close or `peer.signal` abort). Errors `{ code, message }` with `RoadmapError.status` (plus `RoadmapError.details` fields, e.g. `feedback` on `feedback-conflict`); unknown → 500. Body limit 64 KiB, JSON only. Tests: `tests/host/api.test.mjs` and `tests/host/admission-boot.test.mjs` with a real `http.createServer`.

## client.js + icon.svg  (owner: agent `ui`)
`client.js` is generated by `npm run build` from `client/*.js`; English-only copy lives in `client/100-copy.js` (`COPY` + `t(key, params)`). Tab per SPEC §8 and docs/DSH-API.md §7. Talks only to the HTTP API above; renders BoardView. Opens claimant session via `ctx.uiWorkspace?.openSession?.(id)` (guarded).

## src/core/lifecycle.mjs + index.mjs wiring  (lead)

```js
/** Sessions with a running turn, from session/event `turn/start` / `turn/end`. */
export function createTurnTracker() → { onEvent(session, event), isBusy(sessionId): boolean }
/** The sessions port for src/features/start/service.mjs, built from DSH services. */
export function createSessionsPort(ctx, { tracker, deliver, cwdOf }) → {
  available(): boolean,                        // sessionController.create + resolveAgent and workingDirectory.set
  create(root): Promise<sessionId>,            // in the workspace of `root` (workspaceRegistry.create), else { cwd: root }
  setCwd(sessionId, dir): Promise<void>,       // resolveAgent → workingDirectory.set
  isArchived(sessionId): boolean, isBusy(sessionId): boolean,
  cwdOf(sessionId), deliver(sessionId, message) // deliver = createFeedbackDelivery(ctx, log)
}
```
- The tracker is best-effort: a turn still running across a Host restart counts as idle.

## src/features/start/service.mjs  (lead)

```js
export function kickoffMessage(task, feedback = []) → string   // task id + title, description, done criteria, earlier review feedback (if any), the AGENTS.md gate
export function createStarter({ service, git, sessions, gitOptions, rosterText? }) → {
  start({ projectId, taskId, mode: 'new'|'current', sessionId? }):
    Promise<{ sessionId, worktree?, branch?, kickoff: { ok: true } | { ok: false, code } }>
}
// service: { checkClaimable({ projectId, taskId, sessionId? }) → { task, record }, claim(op) }
// git: { resolveProject, worktreeTarget, addWorktree }; sessions: createSessionsPort(...)
```
- Step order and error codes: SPEC §10.1 and §6. `start-unavailable` when `sessions.available()` is false; `bad-request` for a bad `mode` or a missing `sessionId` in mode `current`.
- Never deletes. A failure after the worktree exists keeps a `RoadmapError`'s code (anything else → `start-failed`/500) and appends the kept worktree and session to the message.
- The kickoff carries the `feedback` that `service.claim` returns, as `roadmap_claim` does: after "Done when:", a block `Earlier review feedback on this task (<n>) — address all of it:` with numbered items, each clamped to 400 characters with a trailing "…". With no feedback the block is omitted.
- Kickoff delivery never throws: a failure becomes `kickoff: { ok: false, code }` and the claim stays.
- `rosterText(projectId)` (the Host's `agents.roster` rendered as text) is placed before the closing AGENTS.md rule; a read failure is said in the kickoff, never thrown (docs/features/delegate.md).
- `createApiHandler` also takes `starter` and `startAvailable()` for `GET /capabilities` and `POST /tasks/:taskId/start`; without `starter` the start route answers `start-unavailable`.

## src/features/activity/service.mjs  (lead)

```js
export function foldActivity(events, { ownFrom = 0 }) → { provider?, model?, effort?, preset?, label?, working: boolean }
// label only from events[ownFrom..]; model from request/header or model/selection, latest wins
export function createActivityTracker({ query, isLive, archived, log, now }) → {
  onEvent(session, event),          // global session/event feed
  activityOf(claimantSessionId): Activity,   // SPEC §9; the first call starts a rebuild from sessionQuery
  subscribe(fn: () => void): () => void,     // fired when a tracked tree changes
  touch(),                          // archive / unarchive
  settled(): Promise<void>,         // tests: every rebuild and log read in flight has finished
}
export function decorateView(view, activityOf) → BoardView   // copy with `activity` on every task (null unless claimed)
export function withActivity(service, tracker, { intervalMs = 1000, now, setTimer, clearTimer }) → RoadmapService
```
- `query()` is `ctx.get('sessionQuery')` (read per call): `filterSessions([])` (else `listSessions()`), then per session `inspectSession(id, read)` (else `readSession(id)`).
- Only `origin: 'subagent'` sessions are children of their `parentSession`. Unrelated top-level sessions are never kept.
- One corpus listing is shared by the rebuilds started in one synchronous pass (e.g. one board view). A failed log read is retried after 30 s on a later view and logged once per session. Sub-agent events whose parent is unknown are dropped (picked up on the next event, or by the claimant's rebuild).
- Live facts win over the log per group (model+provider+effort, preset, label, working). An open turn in a log is working only when `isLive(id)`.
- `withActivity` decorates every BoardView-returning method and `subscribe`; a tracker change re-sends `service.view(projectId)` at most once per `intervalMs`, only when the activity signature changed; every check (changed or not) opens the window. Only the HTTP/SSE layer gets the wrapped service; the tools keep the plain one.

## src/features/integration/service.mjs  (lead)

```js
export function runCheck(command, cwd, { timeoutMs }) → Promise<{ ok: boolean, output: string }>   // never throws
export function createIntegrator({ service, config, git = gitModule, check = runCheck, logger }) → {
  approve({ projectId, taskId, confirmation? }): Promise<boolean>   // false: no own branch, the caller approves directly
  merge({ projectId, taskId, confirmation }): Promise<void>        // done task; not-integrable without its own branch
  settled(projectId): Promise<void>                  // resolves when the running integration has finished
}
// service: { integrationTarget, setIntegrating, recordIntegration, approve({ projectId, taskId, merged }) }
```
- Steps, outcomes and codes: SPEC §10.6. Own-branch requests require the displayed task’s `integrationToken` as `confirmation`; missing or stale confirmation fails before Git. `approve`/`merge` check the board side, then run in the background; one run per project (`integration-running`).
- `runCheck`: `/bin/sh -c` in the task worktree, its own process group killed on timeout, output capped at 16 MB; on failure the output is the reason first, then the output's end, ≤ 4000 chars.
- Verification owed by a changed rebase persists across retries and checkpoints, independent of the latest attempt outcome.
- A retry after a partial success (merged and recorded, approve failed) only approves.
- Tests: `tests/host/integrate.test.mjs`.
- Storage-domain roadmap, project agents, and config (M12): [docs/features/roadmap-store.md](docs/features/roadmap-store.md) (M12.2 Kernel port additions: §1.3; `createRoadmapService` options `roadmaps`, `reservationsOf`, `parseRoadmapDoc`: §1.3, §10).
