# qa-reports — QA reports per criterion and tested commit or build

Roadmap task: M5.1 · Code: src/features/qa-reports/ · UI: client/650-qa-reports.js · Design: docs/superpowers/specs/2026-11-30-qa-reports-design.md

## Behaviour

Reports and evidence are immutable; a newer report supersedes, never replaces, an older one.

- An agent files a report with `roadmap_report_qa`. It needs a session that holds the task `in_progress`, or a sub-agent below that session (the live `parentSession` chain from the DSH session header, at most 8 levels; never a tool argument).
- `commit` is a hex sha (≥ 7 characters), resolved in the project repository and stored in full. `branch` is the claim's branch. `at` is strictly after the task's previous report, so "latest" never depends on a clock tie.
- Every input is checked and every file is read before anything is written. The claim is checked again on the project write slot (`kernel.serialize`) just before writing. Write order: blobs, evidence rows, then the report row, so an interrupted write shows nothing.
- Verdict: `fail` if any result fails, else `incomplete` if any is not checked, else `pass`. Within a task the newest report is `latest`; every other report is `supersededBy` the next newer one.
- Limits: 1–50 results. Criterion nonblank, ≤ 1,000. Note and summary ≤ 4,000. Build one line, ≤ 200. 1–10 evidence items per result (a Not checked result says why).
- Evidence: `title` (one line, ≤ 200) and exactly one of:
  - `text`: nonblank, ≤ 200,000 characters;
  - `path`: relative to the session's working directory; after symlinks it must lie inside that directory or the temporary directory. A PNG/JPEG/GIF/WebP (by its first bytes, ≤ 2 MB) is stored as a base64 `image`. Anything else, SVG and HTML included, must be UTF-8 text without NUL, ≤ 200,000 characters, and is kept as `text`.
  - At most 8 MB of raw evidence per report. `length` is bytes for an image and characters for text.
- Board: a task card with reports has **QA reports (n)**. Each report shows its verdict, **Latest** or **Superseded by `<sha>` (`<build>`)**, commit, build, branch, author, time and summary. Each result shows its Pass / Fail / Not checked badge, criterion, note and **Open evidence** buttons. Opened evidence names its report, commit and build, and warns when that report is no longer the latest (current only when both the list and the evidence read say so). Text shows as plain text; images only as PNG/JPEG/GIF/WebP data URLs. Filing a report republishes the BoardView, so open boards re-read the list.

## HTTP routes

All GET only; other methods 405 `Allow: GET`.

| Method | Path | Answer |
|---|---|---|
| GET | `/projects/:projectId/qa-reports` | `{ reports: QaReportSummary[] }`, newest first within a task, no evidence content |
| GET | `/projects/:projectId/qa-reports?taskId=<id>` | `{ reports: QaReportSummary[], branchHead: string\|null }`: that task's reports, plus the full sha of the task's own branch head (`null` when the task has no branch of its own, its branch is the base branch, or the branch does not resolve) |
| GET | `/projects/:projectId/qa-reports/:reportId` | `QaReportSummary` |
| GET | `/projects/:projectId/qa-evidence/:evidenceId` | `QaEvidence & { content, report: { id, taskId, commit, build, at, latest, supersededBy } }` |

- `QaReport` = `{ id, projectId, taskId, commit, build: string|null, branch: string|null, summary: string|null, results: [{ criterion, result: 'pass'|'fail'|'not-checked', note: string|null, evidence: [{ id, title, kind: 'text'|'image', mediaType, length }] }], author, at }`.
- `branchHead` lets the Approve & Merge confirmation compare the latest report's tested commit with the branch it would merge. The board requests it lazily, per task: for the task selected in the drawer, or for the open task chat while that task is in review; never for the whole board.
- `QaReportSummary` = `QaReport & { verdict: 'fail'|'incomplete'|'pass', latest: boolean, supersededBy: { id, commit, build, at }|null }`.

## Agent tools

`roadmap_report_qa(commit, build?, summary?, results[])`, where each result is `{ criterion, result: pass|fail|not-checked, note?, evidence[]: { title, text? | path? } }`. The result text gives the report ID, task, full commit, verdict, count per result, the report it supersedes, and its read route; never evidence content.

## Error codes

| Code | Status | When |
|---|---|---|
| `invalid-qa-report` | 400 | any input check; nothing written |
| `unknown-commit` | 400 | the commit is not in the repository |
| `invalid-qa-report-id` / `unknown-qa-report` | 400 / 404 | GET one report |
| `invalid-evidence-id` / `unknown-evidence` | 400 / 404 | GET evidence (also another project's) |
| `not-claim-holder` (core) | 403 | no in-progress claim in the caller's lineage, or it changed before writing |
| `unavailable` | 503 | storage missing, or evidence content missing |

## Storage

- Active domain `dsh_roadmap_board_v2`: tables `qa_reports` (`QaReport`) and `qa_evidence` (`{ id, projectId, taskId, reportId, title, kind, mediaType, length, blob, at }`, metadata only). New tables; existing rows are unchanged.
- Domain `dsh_roadmap_board_qa_blobs_v1`: table `blobs`, key `sha256-<hex>`, value `{ sha256, content, at }`, one row per distinct content. Opened lazily on the first evidence write or read, so a normal board load never holds evidence in memory. Once opened, it stays loaded until the plugin unloads. **Known limit:** the domain holds all evidence of all projects in memory and has no retention or cleanup yet; this needs a follow-up (idle close, or a size/retention policy).
- Schemas: `src/features/qa-reports/schema.mjs`, wired in `src/domain.mjs`.

## Copy

English only: the `qa.*` and `integrate.qa*` keys and the feature's `error.*` texts in `COPY` (`client/100-copy.js`).
