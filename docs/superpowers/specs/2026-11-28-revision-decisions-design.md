# M3.2 — Human decisions against exact revisions

## Scope

Record a human decision (approve or request changes) on one exact spec/plan revision ID, over the service and the authenticated board HTTP API. Board presentation and comparison belong to M3.3; delivering a decision to the agent and attachments are later work.

## Design

- **Keyed by revision ID.** A new `decisions` table in the active domain holds one row per revision, keyed by that revision's UUID: `{ revisionId, projectId, taskId, entries: [{ version, decision, reason, actor, at }] }`. A decision names exactly one revision; nothing looks up "the latest revision of a task", so approving v1 can never touch v2. Revisions stay immutable; decisions never live on the revision row.
- **Values.** `decision` is `approve` or `request-changes`. `request-changes` needs a nonblank `reason` string (at most 10,000 characters), stored exactly; `approve` takes an optional reason (blank → `null`). The actor is always the board actor `human`, never read from the payload.
- **Stale views (optimistic concurrency).** The decision version of a revision is the number of entries (0 = undecided). Every decision request carries `expectedVersion`, the version the client's view showed. Inside the project write slot the service compares it with the stored version; a mismatch is `409 stale-decision` (with `currentVersion`) and writes nothing. A stale view of v2's decision therefore cannot overwrite it, and a stale view that only knows v1 can only address v1.
- **History.** A newer, non-stale decision appends an entry; earlier entries stay readable. The current decision is the last entry.
- **Reads.** `getDecision` returns `{ revisionId, projectId, taskId, version, current, history }`; an undecided revision returns version 0, `current: null`, `history: []`.

## HTTP

- `GET  /projects/:projectId/revisions/:revisionId/decision` → decision view.
- `POST /projects/:projectId/revisions/:revisionId/decision` with `{ decision, reason?, expectedVersion }` → 200 decision view.
- Errors: `invalid-revision-id` 400, `unknown-revision` 404 (also another project's revision), `invalid-decision` 400 (bad decision or `expectedVersion`), `decision-reason-required` 400, `stale-decision` 409, `unavailable` 503 (no decision storage). Other methods → 405 with `Allow: GET, POST`. Unauthenticated requests are rejected by the host before routing.

## Acceptance evidence

- Service tests: approving plan v1 leaves v2 undecided, and a later v2 decision leaves v1 unchanged; request changes without/blank/non-string reason is rejected with no write; a stale `expectedVersion` (including two concurrent decisions on the same version) is rejected and keeps the newer decision; invalid inputs, unknown/foreign/malformed IDs and a failed write leave prior decisions intact.
- Host HTTP tests through the registered revision tool and the real handler: the same scenarios over HTTP, plus 401 without credentials, 405/415 handling, and (with DSH storage peers) the decisions surviving a fresh process.
