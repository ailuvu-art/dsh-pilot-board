# forge-sync — open and merge PR/MRs through the DSH forge (M17.2–M17.4)

Roadmap tasks: M17.2, M17.3, M17.4 · Host code: `src/features/forge-sync/`, `src/core/git-forge.mjs`, `src/core/sync-settings.mjs` · Client: `client/665-forge.js`, `client/104-copy-sync-forge.js` · Tests: `tests/unit/forge-sync.test.mjs`, `tests/unit/forge-sync-client.test.mjs`, `tests/host/forge-sync.test.mjs`, `tests/host/forge-sync-actions.test.mjs`, `tests/host/forge-sync-pilot.test.mjs`

`forge-sync` is the second half of M17. [origin-sync](origin-sync.md) adds the per-project setting `syncMode: local | origin` and pushes the base branch. In `origin` mode the board never merges into local `main` itself: after local review and QA the human chooses **Open PR/MR** or **Merge** on the board, the code host performs the merge (checks, reviews and branch protection decide), the board fetches the remote, fast-forwards local `main`, then runs the existing worktree/branch/session cleanup. In `local` mode nothing changes.

```mermaid
flowchart LR
  R[Task in review<br/>or pilot awaiting_review] --> O{Open PR/MR}
  O --> P[push branch<br/>create / reuse PR/MR]
  P --> M{human: Merge}
  M --> H[ctx.forge.merge<br/>checks, reviews, protection]
  H --> F[fetch base]
  F --> FF[fast-forward local main]
  FF --> C[remove worktree<br/>delete branch<br/>archive pilot session]
  C --> D[task done / pilot done]
  H -. refusal .-> E[reason + Retry<br/>never merged locally]
```

## Both modes

| | `local` (default) | `origin` |
|---|---|---|
| Merge | the local integrator / pilot merger (rebase, check, `--no-ff`) | the code host, through `ctx.forge.merge` |
| Local `main` | merged locally | only fast-forwarded from the remote |
| Board actions in review | Approve / Merge | Open PR/MR / Merge |
| Local merge routes | available | `409 forge-merge-required` |
| Forge routes | `409 forge-mode-required` | available |

A project without a remote cannot switch to `origin` (`409 origin-missing`, see origin-sync).

The origin-mode guards run inside each merger's reservation, in the project's write slot: a settings change to `origin` queued before a local approval is seen by that approval, so a local merge can never start in origin mode because of a stale read.

## The setting

The board's settings popover shows **Sync and merge**: a Local/Origin selector, the remote name, the detected remote URL (or "No Git remote named …") and, in origin mode, whether PR/MRs can be opened here. Saving `PUT /projects/:projectId/settings` with `{ syncMode?, remoteName?, baseConfigVersion? }` (origin-sync owns the validation; `remoteName` defaults to `origin`). The popover also states when the forge is unusable: the bundle is missing, the remote is missing, or the host is not GitHub or GitLab.

## The forge prerequisite

PR/MRs need the DSH **"Change requests & worktrees"** bundle (the `forge`, `forge-github`, `forge-gitlab`, `forge-session` and forge panel plugins) and a signed-in CLI for the remote's host: run `gh auth login --hostname <host>` for GitHub or `glab auth login` for GitLab. A missing bundle makes the status answer `forge.available: false, reason: 'bundle-missing'`, and the board disables Open PR/MR and Merge with that explanation. A missing sign-in is `409 forge-sign-in-required`, and the recorded reason includes the sign-in command.

Creation uses the provider's CLI (`gh`, `glab`); the board never talks to a forge API of its own.

DSH 0.2.3-alpha.3 `ctx.forge` has no create method, so the board **creates** PR/MRs with the providers' own CLIs — `gh pr create` / `glab mr create` — run with literal arguments, a scrubbed non-interactive environment, a timeout and no force. Everything else goes through the forge services: `repositoryFromRemote` (host detection), `readiness` (sign-in), `findByHead` (an existing PR/MR for the branch), `changeRequestFromUrl` (the created PR/MR), `fetchChecks` (state, head, checks, review), `merge` (the host merge at an exact head) and `forgeSession.track` (binding to the board Session, so the DSH forge panel lists and polls it).

## Actions

**Open PR/MR** (task in review with a branch of its own, or pilot `awaiting_review`) pushes the task/pilot branch (`git push -- <remote> refs/heads/<b>:refs/heads/<b>`, never forced; a pilot pushes the exact QA-approved commit), reuses the recorded PR/MR or an open one from that branch into the board's base (a PR from the same branch into another base is ignored), creates it otherwise, reads its state and records the row. The answer is `201 { changeRequest, view }`.

**Merge** (task, with its `integrationToken`; pilot, with the pilot confirmation token — the pilot Decides through `pilotDecide`, so the phase becomes `merging`) then:

1. checks the forge readiness, then the recorded PR/MR or `findByHead`, and creates the PR/MR when missing;
2. merges on the host: `ctx.forge.merge(ref, { method, headSha })` with the head the snapshot reported (`merge` when the host accepts it); checks, reviews, branch protection and a stale head all surface as the host's own refusal message;
3. fetches the base into a ref of this action (`git fetch --refmap= -- <remote> +refs/heads/<base>:refs/dsh-forge/<id>/base`, never the tracking ref or `FETCH_HEAD`) and requires that the fetched head contains the merged source commit by ancestry;
4. fast-forwards local `main` (`git merge --ff-only <sha>`), refusing when the main worktree is busy, on another branch or dirty, and verifying the local head is exactly the fetched head before any cleanup;
5. removes the worktree when it is the registered, clean checkout of the branch, and deletes the local branch only while it still points at the merged tip (compare-and-swap);
6. records the merge: a task gets an `integrate` event plus approval (task `done`, claim released); a pilot completes its milestone tasks, records the merge outcome (phase `done`) and the cleanup (worktree/branch/session), then archives the Session as every merged pilot is;
7. runs the post-merge `.roadmap/` auto-sync: when the project's `.roadmap/` bundle is initialized, it commits and (in origin mode) pushes `main`; a project without the bundle or with a failed push keeps its local commit and records the reason.

Two proofs are needed before anything changes locally. First, a host "accepted" counts only once the host's own status reports the PR/MR merged at exactly the confirmed head into the configured base; otherwise nothing changes locally and the reason is offered with Retry. That confirmation is journaled as a receipt on the row; it belongs to that merge run only. A Retry of the run (after a fetch, fast-forward, cleanup or finalize failure) resumes it without calling the host again; an Open, or a merge that stops before the host accepts, drops it, so a later Retry never finalizes an older head. The display `state` and `lastAction`, which the status poll also writes, are never trusted. Second, the local proof below. The base is fetched into a ref of that action (`refs/dsh-forge/<id>/base`), never through the repository-wide `FETCH_HEAD`, and the fetched base must already contain the confirmed source commit by ancestry — a merge commit or a fast-forward — before local `main` moves or anything is cleaned up.

A squash or rebase merge keeps the changes but no ancestry, and the local commit objects cannot prove that what the base received is exactly the merged range. Such a merge is refused after the host merged it, with the task still in review (the pilot in `merging`) and its branch, worktree and PR kept: finish locally or retry once the base carries the commit by ancestry. The board never deletes work it cannot prove was merged. Every step is idempotent: a Retry after a partial run skips what the host and Git already did (a recorded PR/MR that is already merged is never pushed again, so a source branch the host auto-deleted is not recreated).

**Retry** (task or pilot) re-runs the failed action — an Open, a merge the host refused, or a merge run that stopped after the host accepted. A merge that continues an earlier one (a Retry, any merge of a pilot already in `merging`, the bookkeeping of a task already done) is bound to the merge that started it: the same branch, base and repository, the same sync settings and code-host repository (`mergeTarget`), and — when that merge needed consent (a task in review, a pilot awaiting review) — exactly the confirmation it was given. A changed setting, remote or review cycle changes the current confirmation, so Retry answers `409 integration-confirmation-required` and the human confirms again through Merge. A stale token answers `409 integration-confirmation-required`, so the human confirms again. **Send back** (pilot, phase `merging`, a failed merge) records the host's reason (plus optional text) with `pilotRecordMergeOutcome({ outcome: 'blocked' })`, which returns the pilot to `implementing` and resumes its agent. The failed merge's journal (receipt, consent, failed action) is retired; the PR/MR link stays for the next Merge.

### What a merge never does

No force push, no local merge into the base branch in origin mode, no bypass of the host's checks, reviews or protections, and no auto-merge.

## The link and the DSH Session panel

A task card, the task drawer, the Running milestone card and the Done milestone group show the PR/MR link with its state (`open`, `draft`, `merged`, `closed`, plus `checks pending`, `checks failing`, `changes requested`). Clicking it opens the board Session (the task claimant, else the last chat Session; the pilot Session) and the forge changes tab for that PR/MR (`dsh-resource://forge-changes/<session>/change/<url>` via the forge panel's client service). When the Session cannot be shown or the forge panel is not loaded, the link opens the host page in a new browser tab.

A failed push, create or merge shows the code host's reason under the action with **Retry**; the pilot's final review and its Running card also offer **Send back to the agent**.

## Routes

| Method + path | Body | Answer |
|---|---|---|
| `GET /projects/:projectId/change-requests` | — | `{ syncMode, remoteName, remote, configVersion, forge: { available, reason, forge, host }, changeRequests: Row[] }` |
| `POST /tasks/:taskId/change-request` | `{ projectId }` | `201 { changeRequest, view }` |
| `POST /tasks/:taskId/change-request/merge` | `{ projectId, confirmation }` | `200 { changeRequest, view }` |
| `POST /tasks/:taskId/change-request/retry` | `{ projectId, confirmation? }` | `200 { changeRequest, view }` |
| `POST /pilot/runs/:pilotId/change-request` | — | `201 { changeRequest, view, pilot }` |
| `POST /pilot/runs/:pilotId/change-request/merge` | `{ confirmation? }` | `200 { changeRequest, view, pilot }` |
| `POST /pilot/runs/:pilotId/change-request/retry` | `{ confirmation? }` | `200 { changeRequest, view, pilot }` |
| `POST /pilot/runs/:pilotId/change-request/return` | `{ text? }` | `200 { changeRequest, pilot }` — back to the agent |
| `POST /tasks/:taskId/merge`, `POST /tasks/:taskId/approve` (merge), `POST /pilot/runs/:pilotId/decide` (review approve) | — | `409 forge-merge-required` in origin mode |

The `confirmation` field must be a 64-character lowercase hex token when present (otherwise `400 bad-request`); the origin-mode guard runs after that body validation, so a malformed body is always `400`.

## The change-request row

One row per task or pilot, stored in the lazily opened `dsh_roadmap_board_change_requests_v1` domain (table `change_requests`, key `(projectId, subject, subjectId)`, `subject` = `task` | `pilot`):

```json
{
  "projectId": "abc", "subject": "task", "subjectId": "M17.2", "label": "M17.2",
  "url": "https://github.com/owner/repo/pull/12", "forge": "github", "host": "github.com",
  "owner": "owner", "name": "repo", "number": 12, "branch": "task/m17-2-…", "baseBranch": "main",
  "headSha": "<full sha>", "state": "open", "draft": false,
  "checksRollup": "success", "reviewDecision": "approved", "mergeReady": true,
  "sessionId": "<session id or null>",
  "lastAction": { "kind": "merge", "outcome": "failed", "reason": "Required status check \"ci\" is failing", "step": "merge", "at": 1796000000000 },
  "stateError": null, "refreshedAt": 1796000000000, "createdAt": 1796000000000, "updatedAt": 1796000000000, "retryable": true
}
```

`state` is `none | open | merged | closed` (a draft is `open` with `draft: true`); `lastAction.step` names where an action stopped (`readiness`, `sign-in`, `consent`, `status`, `push`, `create`, `merge`, `fetch`, `fast-forward`, `cleanup`, `finalize`). `retryable` is derived: it is true while the last action failed. Open rows with a number are re-read from the host at most every 20 s per project on `GET /change-requests`; a failed read keeps the row and records `stateError`. Rows are journaled before the irreversible host call and after the host accepted the merge, so a crash or storage outage leaves a resumable state instead of a blind retry. On restart, an origin-mode pilot in `merging` stays in `merging` (Retry and Send back remain) only when its row journaled the attempt started under its latest final-review approval (the row records that approval as `mergeApprovalAt`); otherwise it is recovered into `implementing` as a local merge is.

## Errors

| Code | Status | Meaning |
|---|---|---|
| `forge-mode-required` | 409 | a PR/MR action was attempted in `local` mode |
| `forge-target-missing` | 409 | no task in review / pilot at the right phase with a branch of its own, or nothing failed to retry |
| `forge-host-unsupported` | 409 | the remote is missing or not served by GitHub or GitLab |
| `forge-unavailable` | 503 | the DSH change-requests bundle is not loaded |
| `forge-sign-in-required` | 409 | the host has no usable sign-in; the reason names the command |
| `forge-action-failed` | 409 | the push, create, host merge, fetch, fast-forward or finalize failed; the reason is the host's or Git's line and Retry is offered |
| `forge-merge-required` (core) | 409 | origin mode refuses a local merge; use Open PR/MR or Merge |
| `integration-confirmation-required` (core) | 409 | a missing or stale confirmation/consent token (it also changes with the sync mode and the remote, so a settings change needs a fresh confirmation) |
| `integration-running` (core) | 409 | another merge or forge action runs for this project |

## Tests

- `tests/unit/forge-sync.test.mjs`: the pure model (row keys, snapshot/action mapping, public rows, PR/MR text, create arguments, URL extraction) and the domain schema.
- `tests/unit/forge-sync-client.test.mjs`: address minting, state labels, links, origin/local action sets, failure + Retry, unavailable forge, the settings control, the DSH panel link and its browser fallback, the pilot gate, the running card and the Done group link.
- `tests/host/forge-sync.test.mjs`: the status route, refresh throttling and an absent forge.
- `tests/host/forge-sync-actions.test.mjs`: tasks — open, merge (creating or reusing the PR/MR), every refusal (checks, review, protection, stale head, sign-in, rejected push) with the task kept in review and local `main` unchanged, Retry, the stale tracking ref, a diverged local base, a lost finalize write, a follow-up read failure and a host-deleted source branch.
- `tests/host/forge-sync-pilot.test.mjs`: pilots — open, merge (tasks done, cleanup, onMerged), refusal and Retry, Send back, the QA-approved-head binding, the origin-mode guards, local mode, and body validation before the guard.
