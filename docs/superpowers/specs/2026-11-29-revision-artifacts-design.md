# M4.1 — Attach artifacts and feedback to a revision

## Scope

An agent attaches visual design artifacts (an HTML mockup or a Mermaid diagram) to one exact spec/plan revision of the task it holds. A human leaves feedback on one exact revision, optionally pointing at one of its artifacts. Both stay on the revision they were written for: publishing v2 never moves, copies or hides anything from v1. Previews (isolated HTML, rendered Mermaid) are M4.2/M4.3; here an artifact's source is shown as plain text. Delivering feedback to the agent is later work (M5).

## Storage

Two new tables in the active domain (`dsh_roadmap_board_v2`, version unchanged — like `decisions` in M3.2, a new table does not change existing rows):

- `artifacts`, keyed by a server UUID: `{ id, projectId, taskId, revisionId, kind: 'html'|'mermaid', title, content, author, at }`. Immutable; no update or delete.
- `revision_feedback`, keyed by a server UUID: `{ id, projectId, taskId, revisionId, artifactId: string|null, text, actor, at }`. Append-only; no update or delete.

Both rows name exactly one `revisionId`. Nothing looks up "the latest revision of a task", so a new revision cannot inherit or capture them.

## Service

- `attachArtifact(caller, { revisionId, kind, title, content })` — the caller must hold an in-progress claim, and the revision must belong to that task in this project (`not-claim-holder` 403 otherwise). Kind is `html` or `mermaid`; title is one nonblank line of at most 200 characters; content is nonblank and at most 200,000 characters (`invalid-artifact` 400). Unknown/foreign revision → `unknown-revision` 404, malformed ID → `invalid-revision-id` 400. Storage missing → `unavailable` 503.
- `getArtifact({ projectId, artifactId })` → the full row. `invalid-artifact-id` 400, `unknown-artifact` 404 (also another project's).
- `addRevisionFeedback({ projectId, revisionId, artifactId?, text }, actor)` — text nonblank, at most 10,000 characters (`invalid-feedback` 400). An `artifactId` must name an artifact of the same revision (`unknown-artifact` 404 otherwise, including an artifact of v2 on v1's feedback).
- `listRevisions` summaries gain `artifacts` (each artifact without `content`, plus `length`) and `feedback` (full entries), each sorted by `at`, then ID. Both are `[]` when their storage is missing.
- After an attach or feedback the service republishes the board view, so open boards re-read the list.

## Tool and HTTP

- Tool `roadmap_attach_artifact(revision_id, kind, title, content)` → artifact ID, revision, kind, length and its read route; never the content.
- `GET /projects/:projectId/artifacts/:artifactId` → the artifact row.
- `GET|POST /projects/:projectId/revisions/:revisionId/feedback` → `{ feedback: [...] }` / 201 `{ feedback: entry }` with body `{ text, artifactId? }`. Actor is always `human`.

## Board

Inside an opened revision row, below the content:

- **Artifacts** — each with kind, title, full ID, author and time; **Show source** loads the content as plain text. "No artifacts on this revision." when empty.
- **Feedback** — entries newest first, each with time, actor, the artifact it points to (if any) and the text; a form with a target select (this revision or one of its artifacts), a text box and **Send feedback** (disabled while blank). Drafts survive list refreshes.
- The collapsed row shows count chips (`Artifacts: 1`, `Feedback: 1`) when nonzero, so v1's attachments are visible next to v2 at a glance.
- All copy in en and vi.

## Acceptance evidence

- Host integration test: spec v1 → artifact + feedback on v1 → publish v2 → list and reads show both on v1 only, v2 has none; the same after a fresh process on durable DSH storage. Rejections: wrong task, foreign artifact on feedback, blank input, 404/405/503.
- Client tests: wire format, rendering of artifacts/feedback per revision in en and vi.
- QA: GUI captures of v1 (artifact + feedback) and v2 (none) after reload.
