# M3.3 — Compare and review revisions on the board

## Scope

A human reviews a task's spec and plan revisions on the board: reads each one, approves it or requests changes with a reason, and compares two revisions of the same type. Decisions use the M3.2 API (one exact revision ID, `expectedVersion`). Artifacts, attachments and delivering a decision to the agent are later work (M4, M5).

## Revision order

v1, v2 … are successive submissions of one type on one task. New revision rows also store:

- `number` — 1 + the count of earlier revisions of that task and type, assigned inside the project write slot, so concurrent submissions get distinct numbers.
- `at` — submission time (ms).

Both fields are optional in the domain schema, so M3.1 rows without them stay valid (no domain version bump; older readers strip unknown keys). Listing sorts by `(number ?? 0, at ?? 0, id)` within a task and type and reports the position as the version, so old rows come before new ones (several old rows of one task and type are ordered by ID, since they carry no submission order; the live profile has none).

## Listing

`listRevisions({ projectId, taskId? })` → `{ revisions: RevisionSummary[] }`, sorted by task, type (`spec` before `plan`), then version. A summary is the revision without its content plus `version`, `length` (characters) and `decision` (the M3.2 `DecisionView`, or `null` without decision storage). Content is read on demand with the existing `GET /projects/:projectId/revisions/:revisionId`.

HTTP: `GET /projects/:projectId/revisions[?taskId=]` (other methods 405 `Allow: GET`). Unknown project → `unknown-project` 404; no revision storage → `unavailable` 503.

## Live updates

After a revision is stored, and after a decision is recorded, the service republishes the project's current BoardView. An open board receives an SSE frame and re-reads the revision list, so a new submission or a decision from another tab appears without a manual reload.

## Board

- A task card with revisions shows a collapsed "Spec & plan" section with the count and how many await a decision.
- Revisions are grouped by type. Each row shows `Spec v1`/`Plan v2`, the full revision ID, author session, submission time and the current decision (Undecided, Approved, Changes requested).
- Opening a row loads its content (plain text, never HTML) and shows the decision history: each entry with decision, reason and time, newest first.
- The decision form has one reason box, **Approve** (reason optional) and **Request changes** (disabled until the reason is nonblank). The request carries the version the row showed; `409 stale-decision` shows an inline message and reloads the list so the human sees the newer decision before deciding again. Drafts survive list refreshes.
- **Compare** (a type with at least two revisions): pick two versions (default: the previous and the latest) and see a line diff (removed / added / unchanged lines). Inputs above 4,000,000 line pairs show a notice instead of a diff.
- All copy exists in en and vi.

## Acceptance evidence

- Service/host tests: numbering and `at`, numbering under concurrent submissions, listing order with legacy rows, decisions in summaries, project isolation, 404/405/503, and republish after submit and decide.
- Client tests: list/content/decision wire format (`expectedVersion` from the listed summary), stale-decision handling, draft retention, rendering of statuses/history/IDs in en and vi, the line diff.
- QA: live GUI on an isolated host — approve spec v1, request changes to plan v1 with a reason, compare plan v1/v2, approve plan v2; reload; every decision and reason sits on the right revision ID. Recording plus the HTTP read of each revision's decision.
