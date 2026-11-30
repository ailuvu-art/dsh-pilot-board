# M5.1 — Report QA per criterion and tested commit or build

## Scope

An agent working on a task files an immutable **QA report** for it: the commit it tested (plus an optional build label) and one result per criterion — **Pass**, **Fail** or **Not checked** — each backed by at least one piece of evidence. The board lists every report of the task, newest first. The newest is marked **Latest**; every earlier one is marked **Superseded by** the next report (its commit/build). Evidence opens from the result it supports and always names the report, commit and build it came from, so evidence of build A is never shown as current once build B is reported.

Out of scope (M5.2): requesting a fix from a report, accepting a task against a report, and rejecting acceptance on a stale report or by an agent. The report does not compare its commit with the branch head.

```mermaid
flowchart LR
  A[QA agent: roadmap_report_qa<br/>commit A, results + evidence] --> RA[(report A)]
  B[QA agent: roadmap_report_qa<br/>commit B] --> RB[(report B)]
  RA -. superseded by .-> RB
  RB --> Board[Board: report B = Latest<br/>report A = Superseded by B]
  Board --> E[Open evidence → shows its own report, commit, build]
```

## Who may report

The calling session, or a session it was delegated from (the `parentSession` chain of sub-agents, at most 8 levels), must hold an **in-progress** claim in this project; the report goes on that task. So the task's own agent and the QA sub-agent it dispatches can both report; another task's session cannot (`not-claim-holder`). Reports are never edited or deleted.

## Storage

Two new tables in the active domain (`dsh_roadmap_board_v2`, version unchanged — like `artifacts`, a new table does not change existing rows):

- `qa_reports`, keyed by a server UUID: `{ id, projectId, taskId, commit, build: string|null, branch: string|null, summary: string|null, results: [{ criterion, result: 'pass'|'fail'|'not-checked', note: string|null, evidence: [{ id, title, kind: 'text'|'image', mediaType, length }] }], author, at }`.
- `qa_evidence`, keyed by a server UUID: `{ id, projectId, taskId, reportId, title, kind, mediaType, length, blob, at }` — metadata only.
- The content (text, or the image as base64) lives in its own domain `dsh_roadmap_board_qa_blobs_v1`, table `blobs`, keyed by `sha256-<hex>`: identical captures are stored once, and the domain opens only when evidence is written or read, so a normal board load never holds evidence in memory.

Blobs and evidence rows are written first, then the report row. Nothing lists evidence without its report, so an interrupted write leaves nothing visible.

## Service

- `reportQa(caller, { commit, build?, summary?, results })`:
  - `commit` resolves with `git rev-parse --verify <commit>^{commit}` in the project repository and is stored as the full SHA (`unknown-commit` 400 when git does not know it). `branch` is the claim's branch.
  - `build`: optional, one line, at most 200 characters. `summary`: optional, at most 4,000 characters.
  - `results`: 1–50 entries. `criterion`: nonblank, at most 1,000 characters. `result`: `pass`, `fail` or `not-checked`. `note`: optional, at most 4,000 characters. `evidence`: 1–10 items for every result (a Not checked result's evidence says why it was not checked).
  - Evidence item: `title` (one nonblank line, at most 200 characters) and exactly one of `text` (nonblank, at most 200,000 characters) or `path` (a file, relative to the session's working directory; it must resolve inside that directory or the temporary directory). A PNG, JPEG, GIF or WebP file (by its first bytes, at most 2 MB) is stored as an image; any other file — SVG and HTML included — must be UTF-8 text without NUL bytes and at most 200,000 characters, and is kept and shown as text. A report's evidence is at most 8 MB in total.
  - Any invalid input → `invalid-qa-report` 400 naming the field; nothing is written. Storage missing → `unavailable` 503.
- `listQaReports({ projectId, taskId? })` → `{ reports }` without evidence content, newest first within a task. Each report also carries `verdict` (`fail` if any result fails, otherwise `incomplete` if any is not checked, otherwise `pass`), `latest: boolean` and `supersededBy: { id, commit, build, at } | null` (the next newer report of the same task).
- `getQaEvidence({ projectId, evidenceId })` → the evidence row with its content plus `report: { id, commit, build, at, latest, supersededBy }`. `invalid-evidence-id` 400, `unknown-evidence` 404 (also for another project's evidence).
- After a report, the service republishes the board view, so open boards re-read the list.

## Tool and HTTP

- Tool `roadmap_report_qa(commit, build?, summary?, results)` → report ID, task, full commit, verdict, count per result, and that it supersedes the previous report (if any); never the evidence content.
- `GET /projects/:projectId/qa-reports[?taskId=]` → `{ reports }`.
- `GET /projects/:projectId/qa-evidence/:evidenceId` → the evidence row.

## Board

On a task card / drawer, below the revisions: **QA reports (n)**, collapsed until opened.

- Each report: verdict chip, **Latest** or **Superseded by `<short sha>` (`<build>`)**, the short commit (full SHA on hover and in the report ID line), build, branch, author, time and summary.
- Each result: a Pass / Fail / Not checked chip, the criterion, the note, and one **Open evidence: `<title>`** button per evidence item.
- Opened evidence shows a header "Evidence from report `<id>` · commit `<sha>` · build `<label>`" and, on a superseded report, a warning "Superseded — the latest report is on `<sha>`". Text shows in a `<pre>` as plain text; an image shows as `<img>` from a data URL of its stored PNG/JPEG/GIF/WebP bytes (never SVG or HTML).
- All copy in en and vi.

## Success and failure scenarios (agreed evidence)

| # | Scenario | Expected | Evidence |
|---|---|---|---|
| 1 | Report A on commit A: criterion 1 Pass (text log), criterion 2 Fail (PNG capture), criterion 3 Not checked (reason) | Stored with full SHA A; verdict `fail`; each result opens its evidence | host integration test; GUI capture |
| 2 | New commit B; report B on commit B, all Pass | B is Latest, A is Superseded by B; A's results and evidence unchanged and still open, labelled commit A and "Superseded" | two-build host integration test; GUI captures of A and B |
| 3 | Same after a fresh process on durable DSH storage and a page reload | Unchanged | durable host test; GUI capture after reload |
| 4 | Unknown commit, no claim, another task's session, a result without evidence, bad result value, oversize/non-text file, file outside the working/temporary directory | Rejected with the stated code; nothing written (an SVG file is kept as text, never as an image) | unit + host tests |
| 5 | QA sub-agent of the claim holder reports | Accepted on the parent's task | tool test |
