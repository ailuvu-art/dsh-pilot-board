# origin-sync — per-project sync mode, remote detection, and push with Retry

Roadmap tasks: M17.1 · Code: `src/features/origin-sync/`, `src/core/git-remote.mjs`, `src/core/sync-settings.mjs`, `src/domain.mjs`, `src/features/project-sync/service.mjs` · Tests: `tests/host/origin-sync.test.mjs`, `tests/host/project-sync.test.mjs`

`origin-sync` lets a project choose where the board syncs:

| Setting | Values | Default | Where it lives |
|---|---|---|---|
| `syncMode` | `local` \| `origin` | `local` | `ProjectRecord` in the project storage domain (M12.4) |
| `remoteName` | a plain Git remote name | `origin` | same record |
| `originPush` | last recorded push outcome | absent | same record |

In `origin` mode the board opens the change itself as a PR/MR and merges it on the code host ([forge-sync](forge-sync.md)); the local merge routes refuse with `forge-merge-required`.

`local` is exactly the pre-M17 behaviour: a `.roadmap/` sync commits on the base branch and never contacts a remote. `origin` commits locally first, then pushes that branch to the configured remote. The push never forces, so a rejected (non-fast-forward) or unreachable remote keeps the local commit and records the reason for Retry.

## Setting and remote detection

`PUT /projects/:projectId/settings` accepts `syncMode` and `remoteName` next to the existing `baseBranch`, `roadmapPath` and `verifyCommand`, with the same optional `baseConfigVersion` optimistic check.

- `syncMode` must be `local` or `origin` (otherwise `400`).
- `remoteName` must be a plain remote name: letters, digits, `.`, `_`, `-`; at most 200 characters (otherwise `400`).
- Switching to `origin`, or changing the remote while already in `origin`, reads `git remote get-url <remoteName>` in the project's Git directory. A missing remote is `409 origin-missing` with `{ remote }`, and nothing is written. `local` does not require a remote.
- The fields are optional for older records: an absent `syncMode` reads `local`, an absent `remoteName` reads `origin`. The storage domain version is unchanged; old records validate as before.

`GET /projects/:projectId/origin` answers the current setting and detection:

```json
{
  "syncMode": "origin",
  "remoteName": "origin",
  "remote": { "name": "origin", "exists": true, "url": "git@example.com:team/repo.git" },
  "push": {
    "outcome": "pushed",
    "reason": null,
    "at": 1796000000000,
    "commit": "<full sha>",
    "branch": "main",
    "remote": "origin"
  },
  "retryable": false,
  "configVersion": 7
}
```

`push` is `null` before the first push. `retryable` is true when the project is in `origin` mode and the last outcome is `failed`; switching back to `local` hides Retry even though the failed outcome stays recorded.

## Push and Retry

`POST /projects/:projectId/origin/push` and `POST /projects/:projectId/origin/retry` push the project's `baseBranch` to the configured remote and record the outcome. They run in the project write slot, refuse with `409 integration-running` while an integration is running, and are `409 origin-mode-required` in `local` mode. `Retry` is the same safe push again: it uses the current base head and never rewrites history.

A push attempt records one `originPush`:

- `pushed` — Git accepted the branch. `reason` is `null`.
- `failed` — the remote is missing, the push was rejected (non-fast-forward/ref protection), credentials are unavailable, or the network failed. `reason` is the first human-facing Git line (bounded to 500 characters). The local branch and commit are untouched.

The helper never uses `--force`, never creates a merge, and never bypasses a host protection.

## `.roadmap/` sync in origin mode

`POST /projects/:projectId/sync/push` (and `migrate`, and post-merge auto-sync) first commits `.roadmap/` to the base branch exactly as in local mode. In `origin` mode it then pushes the base branch and appends `originPush` to the same project-record write that stores `bundleSync`.

The response keeps the local answer and adds `push` (also `null` for a files-only export, which does not commit):

```json
{ "status": "synced", "commit": "<full sha>", "treeSha": "...", "noop": false,
  "filesWritten": 5, "warnings": [], "push": { "outcome": "failed", "reason": "! [rejected] ..." } }
```

A failed remote push is not an HTTP error: the `.roadmap/` commit succeeded, the board is locally synced, and the failure reason is appended to `warnings`, which the existing sync UI renders. `GET /projects/:projectId/sync` still reports `synced`; the full outcome and Retry live in `GET /projects/:projectId/origin`.

## Routes and errors

| Method + path | Body | Answer |
|---|---|---|
| `GET /projects/:projectId/origin` | — | setting, remote, last push, `retryable` |
| `POST /projects/:projectId/origin/push` | — | same fields plus `view` |
| `POST /projects/:projectId/origin/retry` | — | same as push |
| `PUT /projects/:projectId/settings` | `{ syncMode?, remoteName?, ... }` | `BoardView` |

| Code | Status | Meaning |
|---|---|---|
| `origin-missing` | 409 | origin mode was requested but the remote is not configured; the setting is unchanged |
| `origin-probe-failed` | 503 | Git could not be asked about the remote (timeout, missing Git, broken repository) |
| `origin-mode-required` | 409 | a manual push or Retry was attempted in `local` mode |

## Tests

`tests/host/origin-sync.test.mjs` uses a real temporary repository and a real bare origin:

1. the setting persists across a fresh service on the same storage, invalid values are `400`, and origin without a remote is `409`;
2. local mode commits `.roadmap/` without moving the remote;
3. origin mode commits and pushes, including a non-default remote name;
4. a rejected push keeps the local commit, records Git's reason, and Retry succeeds after the divergence is resolved;
5. an offline push keeps the local commit and Retry succeeds after the URL is restored;
6. manual push/Retry are refused in local mode;
7. the remote reader rejects option-like names.

`tests/host/project-sync.test.mjs` keeps the local-mode `.roadmap/` scenarios unchanged.
