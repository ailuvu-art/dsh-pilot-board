# M3.1 — Immutable spec and plan revisions

## Scope

Deliver agent submission and exact-ID retrieval for spec and plan revisions. Build on the completed M2.2 candidate (`949e985`) in the M3.1 worktree without modifying `main`. Decisions, comparisons, presentation on the board, and attachments belong to later tasks.

## Design

An agent tool accepts a revision type (`spec` or `plan`) and nonblank Markdown content. The service resolves the caller's current project and in-progress task claim using trusted session context; the caller cannot supply an author or submit to an arbitrary task. The service validates inputs, preserves valid content exactly, and returns a revision only after durable persistence succeeds.

Store each submission in a separate durable row keyed by a server-generated unique ID. The row contains the ID, project ID, task ID, type, author session ID, and content. v1 and v2 refer to successive submissions, not a mutable slot or a caller-provided version number. Revisions are not task ledger events: ledger compaction cannot prune them. There is no update or delete operation. A read-only HTTP endpoint returns a revision by exact ID using the existing host API boundary; unknown IDs return not found. Retain revisions across restarts and claim changes.

## Acceptance evidence

- Through registered agent tools, submit spec v1 and plan v1/v2 with distinct multiline bodies. Assert three distinct IDs and exact type, author, and content through HTTP. Compare the complete plan v1 record before v2, after v2, and after a fresh process reopens the same durable store. Retrieve all three IDs after restart.
- Reject invalid types, blank content, and callers without the current in-progress claim, including another session in the same checkout and a former claimant after release. Invalid submissions do not create records. Unknown IDs return not found; malformed IDs are rejected. The read endpoint does not support mutation.
- Verify a failed write returns no successful record and leaves prior revisions intact; verify concurrent successful submissions retain both independent IDs and bodies.
- Record check/test results, branch review verdict, and independent QA evidence before roadmap submission. QA uses a disposable store, not the installed profile; no GUI change is required.
