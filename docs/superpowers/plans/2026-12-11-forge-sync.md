# M17.2–M17.4 forge-sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:test-driven-development. Steps use checkbox (`- [ ]`) syntax. Read `AGENTS.md` and `ARCHITECTURE.md` before writing code; they are binding.

**Goal:** In `origin` sync mode, the board opens and merges PR/MRs through the DSH forge plugins, fast-forwards local `main` from the remote, cleans up, and shows the PR/MR link and state; `local` mode stays exactly as today.

**Architecture:** A new feature folder `src/features/forge-sync/` owns a lazily opened `change_requests` storage table, its HTTP routes, a pure model, and a merger (`merge.mjs`) built in the host composition root (`index.mjs`) from DSH ports (`ctx.forge`, `ctx.forgeSession`, `ctx.sessions`) plus a literal-argv CLI runner for `gh`/`glab`. DSH's `ctx.forge` has **no create method**, so PR/MRs are created with `gh pr create` / `glab mr create`; detection, sign-in readiness, snapshots, merge and Session binding go through `ctx.forge` / `ctx.forgeSession`. The client gets a new fragment `client/665-forge.js` plus the smallest possible wiring edits.

**Tech Stack:** Plain ESM (no build for `src/`), `node:test`, Git CLI via `execFile` (never a shell), React through the board's module factory (`client/*.js` concatenated into the generated `client.js` by `npm run build`).

## Global Constraints

- No file in `src/`, `client/` or `index.mjs` over **600 lines**. Legacy caps: `src/core/service.mjs` ≤ 1201, `src/core/git.mjs` ≤ 687 — do not grow them; put new Git helpers in `src/core/git-forge.mjs`.
- A feature imports only `src/core/**` and its own folder; never another feature. Wiring happens only in composition roots (`index.mjs`, `src/api.mjs`, `src/tools.mjs`, `src/service.mjs`, `src/domain.mjs`, `src/features/index.mjs`).
- Routes via `router.get/post/put` in the feature's `routes.mjs`. Service methods via `extendService(kernel, deps)`; writes only inside `kernel.serialize(projectId, …)`.
- Error codes: feature codes in `src/features/forge-sync/errors.mjs` via `defineErrors`; codes unique across core + features. Core gets `forge-merge-required: 409` (thrown by integration and pilot routes) and `origin-mode-required: 409` moves from origin-sync's catalog to core (shared by origin-sync and forge-sync).
- Never edit `client.js` by hand: edit `client/NNN-*.js`, run `npm run build`. English copy lives in the `COPY` object literal, which `client/100-copy.js` opens and `client/105-copy-pilot.js` closes; fragments in between continue it (see `client/104-copy-project-sync.js`). `client/100-copy.js` is at 544 lines, so forge copy (`forge.*` keys, plus `error.<code>` texts) goes in a new continuation fragment **`client/104-copy-sync-forge.js`** (sorts after `104-copy-project-sync.js`, before `105-copy-pilot.js`; plain `'key': 'text',` lines, no braces).
- `client/635-kanban-board.js` is at **599** lines: any wiring added there must be offset by moving code out (e.g. into `client/665-forge.js`) so it stays ≤ 600. `client/600-components.js` is at 564, `client/620-kanban.js` 549, `client/400-store.js` 550, `client/655-pilot.js` 543 — keep edits there to a few lines and put logic in the forge fragment.
- New test files only: `tests/unit/forge-sync*.test.mjs`, `tests/host/forge-sync*.test.mjs`. Do not append to shared giant test files.
- Safety: never `--force` push, never merge locally into the base branch in `origin` mode, never bypass host checks/reviews/protections, never enable auto-merge.
- Git always via `execFile('git', argv)` with env `GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 LC_ALL=C`; validate remote/branch names (reuse `normalizeRemoteName` from `src/core/git-remote.mjs`; reject branch names starting with `-` or containing `^~:?*[\@{` or whitespace).
- CLI (`gh`/`glab`) via `execFile` with literal argv, no shell, timeout, `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`, `GH_PAGER=''`, `NO_COLOR=1`, `GLAB_NO_PROMPT=1`, and secrets-looking env vars (`*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*KEY*`) removed.
- Commit messages: `M17.2: …`, `M17.3: …`, `M17.4: …`. `npm run check` and `npm test` pass after every task.

## Change-request row (storage)

New storage domain `CHANGE_REQUESTS_DOMAIN_SPEC = { name: 'dsh_roadmap_board_change_requests_v1', version: 1 }`, table `change_requests`, opened lazily (like the pilots/feedback domains). Physical key: `crKey(projectId, subject, subjectId)` = the same base64url tuple encoding as other tables (`cr_<base64url(JSON.stringify([projectId, subject, subjectId]))>`).

Row (zod schema `changeRequestRowSchema(z)` in `src/domain.mjs`):

| Field | Type |
|---|---|
| `projectId` | string |
| `subject` | `'task' \| 'pilot'` |
| `subjectId` | string (task id or pilot id) |
| `label` | string (task id or milestone id, for the UI) |
| `url` | string \| null |
| `forge`, `host` | string \| null |
| `owner`, `name` | string \| null |
| `number` | int \| null |
| `branch`, `baseBranch` | string |
| `headSha` | string \| null |
| `state` | `'none' \| 'open' \| 'merged' \| 'closed'` |
| `draft` | boolean |
| `checksRollup` | `'none' \| 'pending' \| 'success' \| 'failure'` |
| `reviewDecision` | `'approved' \| 'changes-requested' \| 'review-required' \| 'none'` |
| `mergeReady` | boolean |
| `sessionId` | string \| null |
| `lastAction` | `{ kind: 'open' \| 'merge', outcome: 'ok' \| 'failed', reason: string \| null, step: string \| null, at: int }` \| null |
| `stateError` | string \| null |
| `refreshedAt`, `createdAt`, `updatedAt` | int |

`retryable` is derived (not stored): `lastAction?.outcome === 'failed'`.

## Ports (built in `index.mjs`, injected as `forgeSyncPorts`)

```js
/** @typedef {{
 *   forge: () => any | undefined,            // ctx.get('forge')
 *   forgeSession: () => any | undefined,     // ctx.get('forgeSession')
 *   session: (id: string) => any | undefined, // ctx.get('sessions')?.get(id) (a live Session)
 *   run: (command: string, args: string[], opts: { cwd: string, timeoutMs?: number }) => Promise<{ exitCode: number, stdout: string, stderr: string }>,
 *   onMerged?: (projectId: string, label: string) => Promise<void>,
 * }} ForgeSyncPorts */
```

Tests pass a stub object with the same shape. `forge()` returning `undefined` means the DSH "Change requests & worktrees" bundle is not loaded.

---

### Task 1: Foundations, storage, status route (M17.2 part 1)

**Files**
- Create: `src/core/git-forge.mjs`, `src/features/forge-sync/index.mjs`, `errors.mjs`, `model.mjs`, `service.mjs`, `routes.mjs`
- Modify: `src/core/errors.mjs` (add `forge-merge-required: 409`, move `origin-mode-required: 409` here), `src/features/origin-sync/errors.mjs` (drop `origin-mode-required` from its catalog; keep using `fail` which still knows core codes), `src/domain.mjs` (row schema + domain spec factory `changeRequestsDomainSpec()`), `src/core/store.mjs` (`CHANGE_REQUESTS_DOMAIN_SPEC`, `changeRequestsTable(kv)`, `memoryChangeRequestsTable()`, `lazyChangeRequestsTable(opener)`, wire into `fromDomain` and the memory branch of `openTable` in `index.mjs`), `src/features/index.mjs` (register `forgeSync` sorted between `delegate` … — sorted by id: `forge-sync` goes after `delegate`, before `integration`), `src/service.mjs` (pass `forgeSyncPorts` like `originSyncPorts`), `index.mjs` (`openTable` returns `changeRequests`; pass `changeRequests` + `forgeSyncPorts` into `createRoadmapService`)
- Test: `tests/unit/forge-sync.test.mjs`, `tests/host/forge-sync.test.mjs`

**`src/core/git-forge.mjs` interface** (all validate inputs, `execFile` git, never throw for an ordinary Git refusal):
- `fetchRemote(cwd, remote, { timeoutMs }) → Promise<{ ok: boolean, reason: string|null }>` — `git fetch --no-tags --prune -- <remote>`.
- `remoteBranchHead(cwd, remote, branch, opts) → Promise<string|null>` — `rev-parse --verify --quiet refs/remotes/<remote>/<branch>^{commit}`.
- `fastForwardBase(root, baseBranch, target, opts) → Promise<{ ok: boolean, reason: string|null, commit: string|null }>` — requires `root` checked out on `baseBranch` (else `ok:false`, reason); runs `git merge --ff-only <target>` (target is a full sha); returns the new head.
- `deleteBranchAt(root, branch, tip, opts) → Promise<{ ok: boolean, message: string }>` — refuses when the branch is checked out in any worktree (`worktree list --porcelain -z`), else `git update-ref -d refs/heads/<branch> <tip>` (compare-and-swap; a squash/rebase host merge leaves the local branch unmerged, so ancestry cannot be the proof — the confirmed host merge is).

**`model.mjs` (pure)**:
- `SUBJECTS = ['task','pilot']`; `crKey(projectId, subject, subjectId)`.
- `emptyRow({ projectId, subject, subjectId, label, branch, baseBranch, sessionId, now })` → row with `state:'none'`, nulls, `createdAt=updatedAt=now`.
- `applySnapshot(row, snapshot, now)` → copies `url, ref.number, ref.repository.{forge,host,owner,name}, state, draft, headSha, checksRollup, reviewDecision, mergeReady`, sets `refreshedAt=now`, `stateError=null`.
- `applyAction(row, { kind, outcome, reason=null, step=null }, now)` → sets `lastAction`, `updatedAt`. Reason bounded to 500 chars.
- `publicRow(row)` → row plus `retryable: row.lastAction?.outcome === 'failed'`.
- `refOf(row)` → `{ repository: { forge, host, owner, name }, number }` or `null` when `number` is null.
- `mergeMethodOf(snapshot)` → `'merge'` if in `snapshot.mergeMethods`, else first entry, else `'merge'`.
- `changeRequestText({ subject, label, title, description, doneWhen, taskIds })` → `{ title, body }`; title `"<label>: <title>"` (≤ 200 chars); body lists description, done-when (task) or task ids (pilot) and a final line `Opened from the DSH roadmap board for <subject> <label>.`; body ≤ 60 000 chars.
- `createArgs({ forge, repository, branch, baseBranch, title, bodyFile })` → argv for `gh` (`['pr','create','--repo',`${host}/${owner}/${name}`,'--head',branch,'--base',baseBranch,'--title',title,'--body-file',bodyFile]`) or `glab` (`['mr','create','--repo',`${host}/${owner}/${name}`,'--source-branch',branch,'--target-branch',baseBranch,'--title',title,'--description',body,'--yes']` — glab gets the body inline via a `description` arg instead of a file; make the signature take both `body` and `bodyFile`) and the executable name; throws for an unknown forge.
- `firstUrl(text, pathPattern)` → first `https?://…` URL in text whose path matches `/\/pull\/\d+/` (github) or `/\/-\/merge_requests\/\d+/` (gitlab).

**`service.mjs` (`extendService(kernel, deps)`)** — reads `deps.changeRequests` (table; default `memoryChangeRequestsTable()`), `deps.forgeSyncPorts` (default `{}`), `deps.gitRemote` (default core module):
- `forgeRowsOf(projectId) → Promise<row[]>`; `forgeRowOf(projectId, subject, subjectId) → Promise<row|undefined>`; `forgeSaveRow(row) → Promise<row>` (put; caller holds `kernel.serialize`).
- `forgeSyncModeOf(projectId) → 'local'|'origin'` (sync read of the record; absent → `'local'`).
- `forgeAvailability(record) → Promise<{ available, reason, forge, host, remote: { name, exists, url } }>`: remote via `gitRemote.remoteUrl(record.commonDir, remoteName)`; `available=false` with reason `'bundle-missing'` when `ports.forge?.()` is undefined, `'remote-missing'` when no remote URL, `'host-unsupported'` when `forge.repositoryFromRemote(url)` is undefined; otherwise `available=true, forge=repo.forge, host=repo.host`.
- `forgeSyncStatus({ projectId }) → Promise<{ syncMode, remoteName, remote, configVersion, forge: {available, reason, forge, host}, changeRequests: publicRow[] }>`. Before answering, refresh rows with `state === 'open'` and a `number` through `forge.fetchChecks(ref, signal)` (10 s abort timeout) at most once per 20 000 ms per project (in-memory `Map<projectId, at>`); a `ForgeFailure` (object with `code` and `message`, no `ref`) sets `stateError = message`; write refreshed rows inside `kernel.serialize`.
- Methods are named with the `forge` prefix so they cannot collide with other features.

**`routes.mjs`**: `GET /projects/:projectId/change-requests` → `send(200, await deps.service.forgeSyncStatus({ projectId }))`.

**`errors.mjs`**: `defineErrors({ 'forge-unavailable': 503, 'forge-host-unsupported': 409, 'forge-sign-in-required': 409, 'forge-mode-required': 409, 'forge-action-failed': 409, 'forge-target-missing': 409 })`.

**Steps**
- [ ] 1: Unit tests (red) in `tests/unit/forge-sync.test.mjs` for every `model.mjs` helper: `crKey` stable and distinct per tuple; `applySnapshot` maps a sample `ChangeRequestSnapshot`; `applyAction` bounds reason to 500; `publicRow` retryable only after a failed action; `refOf` null before a number; `mergeMethodOf` prefers `merge`, else first, else `merge`; `changeRequestText` for task and pilot; `createArgs` for github/gitlab and throws for `bitbucket`; `firstUrl` picks the PR URL out of noisy CLI output and returns null when absent.
- [ ] 2: Run `node --test tests/unit/forge-sync.test.mjs` → fails (module missing). Implement `model.mjs` → passes.
- [ ] 3: Host test (red) in `tests/host/forge-sync.test.mjs`: temp repo + bare origin (copy helper style from `tests/host/origin-sync.test.mjs`); boot `createRoadmapService({ table, changeRequests: memoryChangeRequestsTable(), forgeSyncPorts: stub, config, logger })` + `createApiHandler({ service })` on an ephemeral HTTP server. Assert: `GET /api/roadmap-board/projects/:id/change-requests` → 200 `{ syncMode: 'local', forge: { available: false, reason: 'bundle-missing' }, changeRequests: [] }` without a forge port; with a stub forge whose `repositoryFromRemote` returns a repo and origin configured → `available: true, forge: 'github'`; a saved open row is refreshed from the stub's `fetchChecks` (state becomes `merged`), and a second read within 20 s does not call `fetchChecks` again.
- [ ] 4: Implement storage + domain + errors + service + routes + registry + composition wiring until green. Add a unit assertion in the same unit test file that `changeRequestRowSchema` parses an `emptyRow` (use `zod` from the repo's peer, as `tests/unit/domain-schema.test.mjs` does; skip that one assertion if `zod` cannot be imported).
- [ ] 5: `npm run check && npm test` → all green. Commit `M17.2: forge-sync storage, model and status route`.

---

### Task 2: Task Open PR/MR, Merge, Retry (M17.2 part 2)

**Files**
- Create: `src/features/forge-sync/merge.mjs` (orchestration, ≤ 600 lines; split into `open.mjs` + `merge.mjs` if needed), `src/features/forge-sync/host.mjs` (`createForgeSyncPorts(ctx, config)` → the ports object; `run` = execFile with scrubbed env as in Global Constraints, default timeout 60 000 ms)
- Modify: `src/features/forge-sync/{service,routes,model}.mjs`; `index.mjs` (build ports with `createForgeSyncPorts(ctx, config)` and pass them; set `ports.onMerged = onMerged` after `onMerged` exists — `onMerged` is `(projectId, label) => service.projectSyncAutoAfterMerge(projectId, label)`)
- Test: `tests/host/forge-sync.test.mjs`

Note on layering: `index.mjs` may import `src/features/forge-sync/host.mjs` (composition root). `merge.mjs` uses the `service` facade methods (kernel + other features' public service methods such as `approve`, `recordIntegration`, `setIntegrating`, `readView`, `refresh`, `view`) — it must not import other feature modules.

**Service methods added** (in `service.mjs`, delegating to the orchestration module):
- `forgeOpen({ projectId, subject:'task', subjectId })` → `{ changeRequest: publicRow, view }` (HTTP 201)
- `forgeMerge({ projectId, subject:'task', subjectId, confirmation })` → `{ changeRequest, view }` (HTTP 200)
- `forgeRetry({ projectId, subject:'task', subjectId, confirmation })` → reruns `lastAction.kind` (`open` → `forgeOpen`; `merge` → `forgeMerge`); `forge-target-missing` when no row or nothing failed.

The orchestration needs the full RoadmapService facade (for `approve`, `recordIntegration`, `setIntegrating`), so build it lazily: in `extendService` keep a reference, and have `src/service.mjs` (composition root) call `featureDeps.forgeSyncPorts.service = api` after `createKernelService` returns — or simpler: give the methods access through a `deps.forgeSyncPorts.facade` getter that `src/service.mjs` fills. Choose one and document it in a comment.

**Target resolution (task)**: from `service.readView(projectId)` (fresh view): task must exist (`unknown-task` otherwise), `status === 'review'`, `task.target.branch` ≠ `baseBranch` (else `forge-target-missing`); `sessionId = task.claim?.sessionId ?? null`; `worktree = task.target.worktree`; label = task id; text from `changeRequestText`.

**Open algorithm** (inside one per-project in-memory lock `running: Map<projectId, Promise>`; a second concurrent action → `integration-running`):
1. `forgeSyncModeOf` must be `origin` → else `forge-mode-required`.
2. `forgeAvailability(record)`; not available → `forge-unavailable` (bundle missing) or `forge-host-unsupported` (remote/host). Then `forge.readiness({ forge, host }, signal)`: `state === 'unauthenticated'` → record failed action (step `sign-in`, reason = `message` + ` Run: <signIn.command>` when given) and throw `forge-sign-in-required` with `{ changeRequest }`; `'unavailable'` → record failed action and throw `forge-action-failed`.
3. Push the branch: `gitRemote.pushBranch(commonDir, remoteName, branch, { timeoutMs: max(gitTimeoutMs, 120000) })`; `ok:false` → record failed action (step `push`) + throw `forge-action-failed` `{ changeRequest }`.
4. Find the change request: if the row has a `number` and its snapshot (`fetchChecks`) is `open` → reuse. Else `forge.findByHead(repo, branch, signal)` → first ref. Else create: write the body to a temp file (`fs.mkdtemp` under `os.tmpdir()`, removed in `finally`), `ports.run(exe, createArgs(...), { cwd: mainWorktreeRoot ?? commonDir })`; exit code ≠ 0 → if stderr/stdout mentions `already exists`, `findByHead` again; otherwise record failed (step `create`, reason first non-empty stderr line) and throw. Parse the URL with `firstUrl`, then `forge.changeRequestFromUrl(url)`; missing → failed (step `create`, reason `Could not read the PR/MR URL from <exe> output.`).
5. `fetchChecks(ref)` → `applySnapshot`; a `ForgeFailure` → keep `url/number` from the ref and set `stateError`.
6. Bind: `const session = ports.session(sessionId)`; if live and `forgeSession()` exists → `forgeSession().track(session, url)` (errors ignored, logged).
7. Save row with `applyAction({ kind:'open', outcome:'ok' })`; return `{ changeRequest: publicRow(row), view: await service.refresh(projectId, { force: true }) }`.

**Merge algorithm** (same lock; `service.setIntegrating(projectId, { taskId, step })` with steps `push`, `merge`, `fetch`, `fast-forward`, `cleanup`, cleared in `finally` with `setIntegrating(projectId, null)`):
1. Mode/availability/readiness as in Open.
2. Consent: `confirmation === task.integrationToken` from a fresh `readView`, else `integration-confirmation-required` (core code). Also refuse `integration-running` when `service.view(projectId).integrating` is set before you set it.
3. Run Open steps 3–6 (push + find/create + snapshot + bind) — reuse the same functions.
4. If snapshot `state === 'closed'` → failed (step `merge`, reason `The PR/MR is closed on <host>.`). If `state !== 'merged'`: `const failure = await forge.merge(ref, { method: mergeMethodOf(snapshot), headSha: snapshot.headSha }, signal)`; a returned `ForgeActionFailure` (`{ code, message }`) → failed action (step `merge`, reason `message`; for `code === 'unauthenticated'` throw `forge-sign-in-required`, else `forge-action-failed`). Then re-read `fetchChecks`; require `state === 'merged'` else failed (`The host did not report the PR/MR as merged yet; retry.`).
5. `fetchRemote(commonDir, remoteName)`; `remoteBranchHead(commonDir, remoteName, baseBranch)` → `target`; `root = git.mainWorktreeRoot(commonDir)`; `git.worktreeStatus(root)` must be on `baseBranch`, clean, no operation → else failed (step `fast-forward`, reason naming the problem). `fastForwardBase(root, baseBranch, target)` → failed when `ok:false` (reason from Git, e.g. local `main` has commits not on the remote).
6. Cleanup (never forced, never fails the merge): if `worktree` is the registered worktree of `branch` (`git.integrationWorktree(root, worktree, commonDir, branch)` returns a path) and `worktreeStatus` is clean → `git.removeWorktree(root, tree)`; else keep with reason. Then `deleteBranchAt(root, branch, tip)` where `tip = git.branchHead(root, branch)`; keep with reason on refusal. Collect notes (`Removed worktree …`, `Deleted branch …`, `Kept … : reason`).
7. Record: `service.recordIntegration({ projectId, taskId, outcome:'merged', text: 'Merged <url> on <host>; fast-forwarded <base> to <sha7>.', commit: newHead, detail: notes.join('\n') })`, then `service.approve({ projectId, taskId, merged: { base: baseBranch, commit: newHead, notes } })`, save row (`state:'merged'`, `applyAction({kind:'merge',outcome:'ok'})`), then `await ports.onMerged?.(projectId, `${taskId} ${title}`)` (errors logged only).
8. Any failure before step 7 leaves the task in `review`, local base untouched (except a completed fast-forward, which is not a merge), and the row with the failed action. On Retry, each step re-checks state (host merged → skip merge; local base already contains target → skip fast-forward).

**Routes** (feature `routes.mjs`; body via `await body()`, `requiredString(input,'projectId')`; `confirmation` must match `/^[a-f0-9]{64}$/` when present, else 400):
- `POST /tasks/:taskId/change-request` → 201 `{ changeRequest, view }`
- `POST /tasks/:taskId/change-request/merge` → 200 `{ changeRequest, view }`
- `POST /tasks/:taskId/change-request/retry` → 200 (or 201 for an open retry) `{ changeRequest, view }`
- A thrown `forge-action-failed` / `forge-sign-in-required` carries `{ changeRequest: publicRow }` as error details (the API puts details into the JSON body).

**Host-test stub** (in the test file): a stub forge whose `repositoryFromRemote(url)` returns `{ forge:'github', host:'github.com', owner:'o', name:'r' }` when url is the bare origin path; `readiness` returns `{ state: 'ready' }` (configurable); `findByHead` returns a recorded ref for a pushed branch; `changeRequestFromUrl('https://github.com/o/r/pull/<n>')` → ref; `fetchChecks(ref)` returns a snapshot whose `state` reflects the stub's state map and whose `headSha` is the bare origin's branch head (`git rev-parse` in the bare repo); `merge(ref, { headSha })` → configurable refusal (`{ code:'failed', message:'Required status check "ci" is failing' }`, `{ code:'stale', message:'Head branch was modified' }`, `{ code:'unauthenticated', message:'gh auth required' }`) or success: performs a real `--no-ff` merge of the branch into `main` inside a scratch clone of the bare origin and pushes `main`, then marks the ref merged. Stub `run('gh', ['pr','create',…])` prints `https://github.com/o/r/pull/7\n` and registers the ref. A stub `forgeSession.track` records calls; `session(id)` returns `{ id }` for the claimant.

**Steps**
- [ ] 1: Red tests: (a) origin mode Open on a task in review pushes the branch to the bare origin (`git rev-parse` in bare repo equals the task tip), calls the create CLI once, records `url: 'https://github.com/o/r/pull/7'`, `state: 'open'`, binds the claimant session via `track`; (b) a second Open reuses the row (no second create); (c) Merge with the token: stub merges on origin, local `main` fast-forwards to origin `main`, worktree directory removed, branch deleted, task `done` with `integration.outcome === 'merged'`, row `state: 'merged'`, `onMerged` called; (d) Merge creates a missing PR when none was opened; (e) local mode → 409 `forge-mode-required`; (f) no forge port → 503 `forge-unavailable`.
- [ ] 2: Implement until green.
- [ ] 3: Red tests for refusals — each keeps the task in `review`, leaves local `main` at its previous sha, and returns 409 with `changeRequest.lastAction.reason` equal to the host message and `retryable: true`: failing checks, required review (`{ code:'failed', message:'Review required' }`), branch protection (`{ code:'failed', message:'Protected branch rules' }`), stale head (`stale`), readiness `unauthenticated` (409 `forge-sign-in-required`), push rejected (make origin diverge: push a conflicting commit to the task branch in the bare repo first). Then Retry after the stub accepts → task done.
- [ ] 4: Implement until green. `npm run check && npm test`. Commit `M17.2: open, merge and retry task PR/MRs through the DSH forge`.

---

### Task 3: Pilot Open/Merge/Retry/Send back and local-merge guards (M17.2 complete)

**Files**
- Modify: `src/features/forge-sync/{merge,service,routes}.mjs`, `src/features/integration/routes.mjs`, `src/features/pilot/routes.mjs`
- Test: `tests/host/forge-sync.test.mjs` (or a second file `tests/host/forge-sync-pilot.test.mjs` if the first nears 600 lines)

**Pilot target**: `service.pilotGetById(pilotId)`; Open requires phase `awaiting_review`; Merge requires `awaiting_review` (fresh) or `merging` with a failed forge row (retry); `branch` ≠ base else `forge-target-missing`; `sessionId = pilot.sessionId`; `worktree = pilot.worktree`; label = `milestoneId`; text from milestone title + `taskIds`. `projectId` comes from the pilot row.

**Pilot merge**:
1. From `awaiting_review`: consent via `service.pilotDecide({ pilotId, gate:'review', decision:'approve', confirmation })` (validates the token; phase → `merging`). From `merging` (retry): no token needed, but the row's last action must be a failed merge.
2. `setIntegrating(projectId, { taskId: milestoneId, step })` during the run.
3. Steps as the task merge (push, find/create, host merge, fetch, fast-forward, cleanup) with the pilot's branch/worktree.
4. Success: `service.completeTasks({ projectId, taskIds, sessionId, branch, worktree, summary, merged: { base, commit, summary, detail } })`, `service.pilotRecordMergeOutcome({ pilotId, outcome:'merged', text, commit, detail })` (phase → `done`), `service.pilotRecordCleanup({ pilotId, cleanup: { worktree: {state,path,message?}, branch: {state,name,message?} } })`, then `ports.onMerged`.
5. Refusal: the pilot stays `merging`; the row records the failed action; 409 with `{ changeRequest }`.
6. **Send back**: `POST /pilot/runs/:pilotId/change-request/return` `{ text? }` — only in `merging` with a failed forge row: `service.pilotRecordMergeOutcome({ pilotId, outcome:'blocked', text: 'The PR/MR could not be merged on <host>: <reason>' + (text ? `\n\n${text}` : '') })` → phase `implementing`, agent resumed with the reason. The row keeps its URL so the next Merge reuses the PR.

**Routes**: `POST /pilot/runs/:pilotId/change-request` (201), `/merge` (body `{ confirmation? }`), `/retry`, `/return`.

**Local-merge guards** (core code `forge-merge-required`, message `This project merges through PR/MRs (origin mode). Use Open PR/MR or Merge.`):
- `src/features/integration/routes.mjs`: `POST /tasks/:taskId/merge` and `POST /tasks/:taskId/approve` when `merge !== false` → refuse when `service.forgeSyncModeOf?.(projectId) === 'origin'`. `approve` with `merge:false` is unchanged.
- `src/features/pilot/routes.mjs`: `decide` with `gate === 'review' && decision === 'approve'` → refuse in origin mode (read projectId from `service.pilotGetById(pilotId)`).
- Use optional chaining on `forgeSyncModeOf` so these routes do not import forge-sync.

**Steps**
- [ ] 1: Red tests: pilot Open records the row (`subject:'pilot'`), pilot Merge with the pilot confirmation merges on origin, fast-forwards local `main`, every pilot task `done`, pilot `done`, cleanup recorded (worktree/branch `removed`), `onMerged` called; a refused pilot merge keeps phase `merging`, Retry then succeeds; Send back moves the pilot to `implementing` with the reason in its history; origin mode refuses `POST /tasks/:id/merge`, `approve` (merge) and pilot `decide` approve with 409 `forge-merge-required`; local mode still merges locally through the existing integrator (one test using `createIntegrator` as `tests/host/integrate.test.mjs` does).
- [ ] 2: Implement until green. Run the whole suite; fix regressions in `tests/host/{pilot-merge,integrate,origin-sync,pilot-routes,api}.test.mjs` without weakening them.
- [ ] 3: `npm run check && npm test`. Commit `M17.2: pilot PR/MRs and origin-mode merge guards`.

---

### Task 4: Client — store, settings, task actions, links (M17.3 part 1)

**Files**
- Create: `client/665-forge.js`
- Modify (small wiring only): `client/400-store.js` or `client/665-forge.js`-owned store helpers, `client/104-copy-sync-forge.js` (`forge.*` keys + `error.forge-*` + `error.origin-*` + `error.forge-merge-required`), `client/600-components.js` (`ReviewBox` delegates to forge actions in origin mode), `client/630-task-chat.js` (chat-pane approve becomes forge actions in origin mode), `client/610-milestone-feedback-ui.js` (`taskHandlers` adds forge handlers), `client/620-kanban.js` (drawer + settings popover gets `syncContent`), `client/635-kanban-board.js` (load forge state; pass it down), `client/900-registration.js` (`setForgePanel(bindForgePanel(ctx))`), `client/950-render.js` (test hooks)
- Test: `tests/unit/forge-sync-client.test.mjs` (use the harness pattern of `tests/unit/done-groups-client.test.mjs`)

**Client state**: `useForgeSync(projectId, viewRevisionKey)` hook in `665-forge.js` → `{ data, error, refresh }` where `data` is the `GET /projects/:projectId/change-requests` answer; refetch on mount, when `view.updatedAt` changes (throttled to once per 5 s), after each forge action, and every 60 s while mounted. `forgeRowFor(data, subject, subjectId)`.

**Requests**: `forgeRequests = { status(projectId), open(projectId, taskId), merge(projectId, taskId, confirmation), retry(projectId, taskId, confirmation), openPilot(pilotId), mergePilot(pilotId, confirmation), retryPilot(pilotId), returnPilot(pilotId, text) }` built on the existing `request()`; a 409 `forge-action-failed` answer keeps `details.changeRequest` so the UI shows the fresh row.

**Session panel link**: `forgeChangesAddress(sessionId, url)` → `dsh-resource://forge-changes/${encodeURIComponent(sessionId)}/change/${encodeURIComponent(url)}`. `bindForgePanel(ctx)` → `{ open(sessionId, url) }`: if a sessionId is given and `ctx.get('uiWorkspace')?.openSession` exists, open the session, then poll (every 100 ms, up to 3 s) until `ctx.get('sidebarRight')?.mounted?.getSnapshot?.() === sessionId` and call `sidebarRight.openResource(address)`; if any step is unavailable or throws, fall back to `window.open(url, '_blank', 'noopener,noreferrer')`. Return `{ ok, mode: 'panel' | 'browser' }`.

**Components** (all in `665-forge.js`):
- `ChangeRequestLink({ row, sessionId, compact, t })` → a button with a PR glyph, `#<number>` (or `PR/MR`), and a state chip: `open`, `draft`, `merged`, `closed`, plus `checks pending` / `checks failing` / `changes requested` when open. `data-forge-link={row.url}`, `title` = url. Click → `forgePanel.open(sessionId, url)`. Renders nothing without a url.
- `ForgeFailure({ row, onRetry, busy, t })` → `role="alert"` notice with `lastAction.reason` and a **Retry** button (`data-forge-retry`) when `retryable`.
- `ForgeTaskReview({ task, project, forge, row, busy, onOpen, onMerge, onRetry, t })` → in origin mode: **Open PR/MR** (`data-forge-open`, hidden once a row has a url and state `open`), **Merge** (`data-forge-merge`) which first shows `ForgeMergeConfirmation` (lists: push `<branch>`, create the PR/MR if missing, merge it on `<host>` (checks, reviews and protections apply), fetch `<remote>` and fast-forward `<base>`, remove worktree `<path>` and delete branch `<branch>`) and confirms with `task.integrationToken`; the link; `ForgeFailure`. When `forge.forge.available === false`, explain why (`forge.unavailable.bundle-missing` → "Install and enable the Change requests & worktrees bundle on the Plugins page.", `remote-missing`, `host-unsupported`) and disable the actions.
- `ForgeSyncSettings({ view, data, busy, onSave, t })` → `<fieldset>` with a Local/Origin `select` (`name="syncMode"`), remote `input` (`name="remoteName"`), the detected remote URL or "No remote <name>", the forge availability line, and Save → `onSave({ syncMode, remoteName, baseConfigVersion })` only for changed fields (PUT settings uses the existing `saveSettings`). Errors `origin-missing`, `origin-probe-failed`, `config-version-conflict` render via `ErrorLine`.

**Wiring rules**: in origin mode (`data?.syncMode === 'origin'`), `ReviewBox` and the chat-pane approve render `ForgeTaskReview` instead of Approve/Approve & Merge; `MergeBox` (done-but-unmerged) is hidden. Local mode renders today's components unchanged (byte-identical behavior). Task cards (Kanban card + `TaskCard` in the drawer) render `ChangeRequestLink` when a task row has a url.

**Steps**
- [ ] 1: Red client tests: `forgeChangesAddress` encoding; `ChangeRequestLink` renders `#7` + `open`/`merged`/`checks failing` chips and nothing without url; origin `ForgeTaskReview` shows Open PR/MR + Merge and no `Approve`/`Merge locally` button; failed row shows reason + Retry; unavailable forge shows the bundle hint with disabled actions; `ForgeSyncSettings` builds the patch with only changed fields; `bindForgePanel` falls back to `window.open` when `uiWorkspace` is missing and opens `sidebarRight.openResource(address)` when the session mounts (stub ctx).
- [ ] 2: Implement + wire; `npm run build`; tests green.
- [ ] 3: `npm run check && npm test`. Commit `M17.3: forge sync setting, task PR/MR actions and links`.

---

### Task 5: Client — pilot gate, Running card, done group (M17.3 complete)

**Files**
- Modify: `client/665-forge.js` (or `client/666-forge-pilot.js` if 665 nears 600 lines), `client/655-pilot.js` (`PilotReviewGate` → forge actions in origin mode; `merging` + failed row → reason, Retry, Send back), `client/658-pilot-running-card.js` (link + failure status), `client/623-kanban-done-groups.js` (pilot link on the done milestone group), `client/635-kanban-board.js` (pass forge data), `client/104-copy-sync-forge.js`
- Test: `tests/unit/forge-sync-client.test.mjs`

**Behavior**
- Origin mode `PilotReviewGate`: **Open PR/MR**, **Merge** (consent panel like the local one but forge wording; sends `pilot.confirmation`), link; no local merge button; "Request changes" stays.
- Pilot in `merging` with a failed forge row: the gate (new `PilotForgeMergeGate`) shows the reason, **Retry** (`data-forge-retry`), and **Send back to agent** (`data-forge-return`, optional text). `pilotCardStatus` shows a `blocked`-kind status "PR/MR merge failed" with the reason and Retry on the Running card.
- Running milestone card and the done milestone group show `ChangeRequestLink` for the pilot row (`subject:'pilot'`, matched by `pilot.id`; done group matches the pilot of that milestone with a merged row).
- Local mode: unchanged.

**Steps**
- [ ] 1: Red client tests for the origin pilot gate action set, the merging-failure gate (reason, Retry, Send back), the Running card status and link, the done group link, and local mode unchanged.
- [ ] 2: Implement; `npm run build`; tests green.
- [ ] 3: `npm run check && npm test`; confirm no file over 600 lines. Commit `M17.3: pilot PR/MR actions, running card and done group links`.

---

### Task 6: Docs (M17.4)

**Files**
- Create: `docs/features/forge-sync.md`
- Modify: `SPEC.md` (one link line next to the origin-sync link, or at the end of the feature list), `docs/features/origin-sync.md` (one line: `origin-mode-required` is now a core code; link to forge-sync)

**Content**: both modes; the setting (UI + PUT fields); Open PR/MR, Merge, Retry, Send back; the link and DSH Session panel (+ browser fallback); the forge prerequisite ("Change requests & worktrees" bundle, `gh auth login --hostname <host>` / `glab auth login`); the creation-through-CLI decision; the row; routes table; error table (all feature codes + `forge-merge-required`); what is never done (force push, local merge in origin mode, bypass, auto-merge); tests list.

**Steps**
- [ ] 1: Write the docs.
- [ ] 2: `git merge main` (with `git config rerere.enabled true`), `npm run build`, `npm run check`, `npm test`; record the test count.
- [ ] 3: Commit `M17.4: document forge sync`.
