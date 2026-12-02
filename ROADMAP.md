# Roadmap: dsh-roadmap-board

MVP, hardening, and the Milestone/Task rename are done (history: git log and docs/). This roadmap tracks what is left.

## M1: v2 features
Design: docs/superpowers/specs/2026-11-26-start-and-activity-design.md. Every task follows AGENTS.md: code → code review → QA → human review.

### M1.1: Start a task from the board
On a claimable todo task: a primary "Start" button creates a git worktree (branch `task/<id>-<slug>`, path `<repo>-worktrees/<id>`) and a new session, claims the task, and sends a kickoff message; a secondary "Claim here" claims it in the sidebar session (disabled with a reason when that session holds a claim, is archived, or is busy). Nothing is deleted on failure.
- Done when: both controls work in the live GUI with the task claimed and the agent working; unit tests cover success, not-claimable, worktree-exists, post-worktree failure, and kickoff failure; QA approves
- Depends: —

### M1.2: Agent activity on task cards
Each claimed task card shows a live tree: the claimant agent and nested sub-agents with name, model (+effort), preset, working/idle, and a link to each session. In-memory only; rebuilt from sessionQuery after restart.
- Done when: in the live GUI a running agent and its sub-agents appear on the card and switch working/idle live; unit tests cover the tracker, rebuild, and rendering in en/vi; QA approves
- Depends: M1.1

### M1.3: Publish package
- Done when: README screenshots match the release; install the exact published npm package version in a clean profile without a local checkout link, open the board, and smoke-test Start on a disposable repo. Record the version, install command, and smoke-test result.
- Depends: M1.2

## M2: Run tasks on the board
<!-- roadmap-dropped: 2026-12-01 | Superseded by embedded task chat and Needs your input -->
Keep ideation and roadmap decisions in chat; do day-to-day task work on the board.

For M2–M5, before implementation the task owner, QA reviewer, and human decision-maker agree on scope, success/failure scenarios, and the evidence to collect. QA records each scenario's result and evidence; the human makes the final decision. Package publication is not a dependency for M2.

### M2.1: Persist agent questions and route replies
- Done when: with two task sessions open, a reply reaches only the session that asked the question; question, reply and delivery status survive a host restart; failed delivery is distinguishable from success and retry does not deliver the same reply twice. Evidence: integration results with task and session IDs.
- Depends: M1.2

### M2.2: Resolve questions in Needs your attention
- Done when: in the live GUI, start a task, find an open question, answer it without opening chat, and see confirmation from the agent; a delivery failure can be retried on the board. Reloading preserves the exchange. Informational blockers are visibly distinct from questions requiring a reply. Evidence: GUI recording covering success and retry.
- Depends: M2.1

## M3: Review versioned specs and plans
<!-- roadmap-dropped: 2026-12-01 | Out of scope: questions, mockups, diagrams and reviews happen in the board chat (embedded task chat and Master agent) -->

### M3.1: Submit immutable spec and plan revisions
- Done when: an agent submits spec v1 and plan v1/v2; each is retrievable with its own ID, type, author and content; v1 is unchanged after v2 and a restart. Evidence: integration assertions on revision IDs and content.
- Depends: M2.2

### M3.2: Record human decisions against exact revisions
- Done when: approving v1 never approves v2; a change request without a reason is rejected; a submission from a stale view cannot modify the decision on the newer revision. Evidence: service/API tests for authorized and rejected decisions.
- Depends: M3.1

### M3.3: Compare and review revisions on the board
- Done when: in the GUI, approve spec v1, request changes to plan v1, compare plan v1/v2, and approve plan v2. After reload, all decisions and reasons are on the correct revisions. Evidence: recording with revision IDs.
- Depends: M3.2

## M4: Review visual design artifacts
<!-- roadmap-dropped: 2026-12-01 | Out of scope: questions, mockups, diagrams and reviews happen in the board chat (embedded task chat and Master agent) -->

### M4.1: Attach artifacts and feedback to a revision
- Done when: an artifact and feedback on v1 remain visible on v1 after publishing v2 and reloading; neither is silently moved to v2. Evidence: integration assertions plus GUI captures of both revisions.
- Depends: M3.3

### M4.2: Preview isolated HTML mockups
- Done when: a valid mockup opens from the revision, an unavailable artifact shows a clear error, and isolation tests confirm the preview cannot access board data or use board privileges. Evidence: GUI capture and isolation test results.
- Depends: M4.1

### M4.3: Preview technical diagrams
- Done when: Mermaid examples for a data model, sequence and architecture render in the GUI; malformed input shows a local error without disrupting the board. Evidence: captures of all three examples and the error state.
- Depends: M4.1

## M5: Verify QA and accept work with evidence

### M5.1: Report QA per criterion and tested commit or build
- Done when: the reviewer can open supporting evidence from each Pass, Fail, or Not checked result and identify the tested commit/build. Reporting on build B does not overwrite build A or present its evidence as current. Evidence: two-build integration test and GUI captures.
- Depends: M3.3

## M6: Milestone feedback inbox

Design: `docs/superpowers/specs/2026-11-28-milestone-feedback-design.md`. Plan: `docs/superpowers/plans/2026-11-28-milestone-feedback.md`. Feedback after acceptance does not reopen completed tasks.

### M6.1: Persist and triage milestone feedback
- Done when: the board API captures feedback from a milestone or a done task, survives restart, links an existing task or closes with a reason, and rejects stale resolutions without changing task states or counts. Evidence: service and HTTP integration results.
- Depends: —

### M6.2: Prepare and reconcile feedback follow-up tasks
- Done when: a human can prepare a follow-up for the source or another milestone, publish it through Git, and reconcile exactly one claimable task after interruption or retry. A draft does not change progress. Evidence: real-Git fixture tests, including collision and restart.
- Depends: M6.1

### M6.3: Deliver and verify the milestone feedback inbox on the board
- Done when: from a 100% milestone or done task, a human can capture feedback, triage it, and track the linked task from the inbox after reload. Independent QA verifies same- and cross-milestone follow-ups, errors and retries in the live GUI. Evidence: captures and feedback/task IDs.
- Depends: M6.2

### M6.4: Open a new session when feedback is sent
- Done when: sending feedback opens a new agent session in one step. Its first prompt recaps the milestone (goal, tasks and their status) and includes the feedback text and source task. Evidence: GUI capture plus the session's first prompt and the feedback ID.
- Depends: —
<!-- roadmap-feedback:fb_a8fd518b-a182-4007-9c2e-74a2e68a7291 -->

## M7: Agent directory and role-based delegation

Design: `docs/superpowers/specs/2026-11-28-agent-directory-design.md`. Plan: `docs/superpowers/plans/2026-11-28-agent-directory.md`. The main agent in a task delegates to project agents defined in `.agent/`, each on the model the human mapped on the board.

### M7.1: Manage project agents in `.agent/agents` on the board
- Done when: in the live GUI a human creates, edits and removes an agent; the file has valid frontmatter and body; an invalid file is listed with its error and left unchanged; a save after an outside edit is rejected with `agent-conflict`. Evidence: GUI captures and file contents before and after.
- Depends: —

### M7.2: Map agents to available models
- Done when: the dropdown offers exactly the live catalog plus "DSH default"; a mapping survives a host restart; a new agent is "not assigned"; a mapping to a route that no longer resolves shows "model unavailable" with its reason. Evidence: service tests and GUI captures.
- Depends: M7.1

### M7.3: Main agent delegates work to mapped agents
Needs M1.2's activity tree merged into `main` (branch `task/m1-2-agent-activity-on-task-cards`) for the card labels.
- Done when: after Start, the main agent runs on the DSH default model, receives the roster, and delegates to two different agents; each subagent runs in the task worktree on its mapped model, and the card shows both with agent name and model; delegation is refused for an unassigned, unavailable or unknown agent and for a session without a claim; the claim stays with the main agent. Evidence: live GUI recording plus integration results with session IDs and model routes.
- Depends: M7.2

### M7.4: Confirm `.agent` agents work in Codex and Claude Code
- Done when: in a fresh clone of a fixture repository with committed links and a generated Codex TOML, Codex CLI 0.159.2 and Claude Code 2.1.252 each discover the same `.agent` agent and skill; a conflicting existing path stops the link action with `link-conflict` and leaves it unchanged. Evidence: discovery output from both CLIs and the link action results.
- Depends: M7.1

## M8: Merge approved work

Design: `docs/superpowers/specs/2026-11-28-integrate-on-approval-design.md`. Plan: `docs/superpowers/plans/2026-11-28-integrate-on-approval.md`. Approving a task merges its branch into the base branch and removes its worktree and branch.

### M8.1: Rebase, check, merge and clean up on approval
- Done when: on real-Git fixtures, approving a task in review rebases its branch, runs the check only when the rebase changed commits, merges with --no-ff, removes the worktree and deletes the branch, then records `integrate` (merged) and `approve`; a rebase or merge conflict, a failed check, and a dirty or busy main tree leave the task in review with the reason recorded and nothing else changed; an already merged branch is only cleaned up; a refused cleanup is reported and kept. Evidence: integration test results.
- Depends: —

### M8.2: Approve and merge from the board
- Done when: in the live GUI, Approve shows the confirmation, progress and the merged result; a conflict shows its files; Merge on a done task integrates its branch (tried on M1.2: merged, or its conflict shown with nothing changed); the check command is set in settings; everything survives a reload. Evidence: GUI captures, the merge commits, and `git worktree list` / `git branch` before and after.
- Depends: M8.1

## M9: Kanban board
<!-- roadmap-dropped: 2026-12-01 | M9.2 (drag cards through legal transitions) is not needed — the Kanban panels (M9.1, M9.3) already ship without drag interaction. Archived with M9.2 as the only open task; no work is in flight. -->

Design: `docs/superpowers/specs/2026-11-29-kanban-board-design.md`. Mockup: `docs/superpowers/mockups/2026-11-29-kanban-board.html`. Columns are derived from existing task state (Locked, Ready, Running, Review, Done); no API, ledger or ROADMAP.md format change.

### M9.1: Kanban board in a main panel
- Done when: in the live GUI a `sidebar.panellist` icon opens a root-scoped main panel showing the picked project's tasks in five columns that follow the design's rules and update live from the stream; cards show milestone colour, id, two-line title, claimant and the question / revision / blocked / waiting flags; search, milestone chips and the collapsed Done column filter as specified; clicking a card opens a drawer with the existing reply, review, revision, criteria, dependency, timeline and action controls, and Escape closes it; colours are theme tokens and strings exist in en and vi. Evidence: GUI captures in light and dark, and unit tests for the column rules.
- Depends: —

### M9.2: Drag cards through legal transitions
- Done when: dragging Ready → Running starts the task, Review → Done approves after a confirmation, and Review → Running sends feedback only with non-empty text; every other drop target is marked invalid and changes nothing; each transition also works from buttons and the keyboard alone; a refused action (for example `dependencies-open` or `already-claimed`) leaves the card in place with the error shown. Evidence: GUI recording and API results for each transition.
- Depends: M9.1

### M9.3: Compact Kanban in the right-sidebar tab
- Done when: the existing Roadmap tab shows the same columns at sidebar width with horizontal snap scrolling, column chips with counts that jump to a column, and an "Open full board" button that opens the M9.1 panel on the same project; nothing scrolls the page sideways and focus stays visible. Evidence: GUI captures at 380 px and the jump and open flows.
- Depends: M9.1

## M10: Master agent

Design: `docs/superpowers/specs/2026-12-01-master-agent-design.md`. Plan: `docs/superpowers/plans/2026-12-01-master-agent.md`. One project-level Master chat reports board status and proposes milestone and agent changes; a human Confirm on the board applies them.

### M10.1: Dropped milestones
- Done when: a `<!-- roadmap-dropped: YYYY-MM-DD | reason -->` line under a milestone heading marks it dropped; its todo tasks show `dropped` and a claim is refused with `milestone-dropped`; claimed, review and done tasks keep their status; the milestone leaves overall progress, Kanban columns and chips and shows in a collapsed Dropped group with date and reason. Evidence: unit tests and GUI captures.
- Depends: —

### M10.2: Master session and read tools
- Done when: opening the Master creates one persistent session per project (reused after reload, New conversation replaces it, an unavailable session shows Retry / Start new and is never replaced silently); the `master` model mapping applies to new sessions; `master_board_status`, `master_activity` and `master_list_agents` answer in the Master session and every other session gets `not-master`. Evidence: host tests with session ids.
- Depends: M7.2

### M10.3: Roadmap proposals and confirmed commit
- Done when: add, drop and restore proposals are validated by re-parsing and shown with their exact diff; Confirm commits exactly that diff to the base branch; a moved base, changed file, dirty tree or running merge refuses with nothing changed; proposals survive a restart and New conversation stales the old ones. Evidence: real-Git fixture tests and commit ids.
- Depends: M10.1, M10.2, M8.1

### M10.4: Agent and model proposals and supervision
- Done when: agent upsert/remove and model mapping (including `master`) apply through the M7 services only after Confirm, and an outside edit marks the proposal stale; message and stop work only on sessions in the project's activity tree. Evidence: host tests and agent files before and after.
- Depends: M10.2, M1.2

### M10.5: Master pane on the board
- Done when: the Master button opens the pane on full and compact boards with header, model, New conversation, proposal cards (Confirm / Reject with reason) and error states; the `master` row shows in Subagent configuration; independent QA runs the full flow in en and vi, light and dark, and after a reload. Evidence: recording with proposal, commit and session ids.
- Depends: M10.3, M10.4

## M11: DSH 0.2.3 compatibility and HTTP admission

Land the DSH 0.2.3 HTTP admission fix from fix/connection-auth onto current main, close remaining peer-abort and doc gaps, and verify the full board (including M10 Master pane and React 19 slots) on DSH >= 0.2.3 and Node 26 LTS.

### M11.1: HTTP admission and peer stream lifecycle for DSH 0.2.3
Port fix/connection-auth (../dsh-roadmap-board-worktrees/fix-connection-auth, commits 0b60446 and 2db5938) onto current main while keeping M10 Master wiring and English-only rules intact. Register the HTTP prefix with auth: 'required', admit only owner Peers on DSH >= 0.2.3 while keeping connection.requestRejection on DSH <= 0.2.2, fail closed with 401/403 and Cache-Control: no-store, close open SSE streams when peer.signal aborts on logout, and update stale requestRejection snippets in docs/DSH-API.md, SPEC.md, and CONTRACTS.md.
- Done when: unit and host tests cover DSH <= 0.2.2 requestRejection, DSH >= 0.2.3 owner vs non-owner vs aborted Peer, fail-closed 401 with Cache-Control: no-store, and SSE stream close on peer.signal abort; npm run check and npm test pass on current main and QA approves
- Depends: —

### M11.2: Verify DSH 0.2.3, Node 26, and React 19 compatibility
Verify the rebased plugin against DSH >= 0.2.3-alpha.3 on Node 26 LTS and React 19 in an isolated profile without modifying ~/.dsh or the live port 3080 host. Check [data-slot-item] list-slot wrappers, main and compact Kanban panels, Master pane, task drawer, SSE live updates, and package engines/peer metadata, fixing any React 19 or CSS slot regressions.
- Done when: on an isolated DSH >= 0.2.3 and Node 26 profile, unauthenticated API calls return 401, authenticated Kanban panels, task drawer, and Master pane render on React 19 with zero console errors or slot layout regressions, and a QA report records captures and HTTP status evidence
- Depends: M11.1

## M12: Storage-domain roadmap, agents, and project config

Migrate roadmap definitions, project agents, and per-project config from git-polled files to DSH storage domains (Approach A) with baseVersion optimistic concurrency, instant multi-client SSE sync, and lossless ROADMAP.md / .agent import and export.

### M12.1: Storage-domain architecture spec and migration contract
Write docs/features/roadmap-store.md defining the DSH storage-domain zod schemas in src/domain.mjs, per-project atomic record layout (accounting for full-table RAM load at open and no cross-table transactions), monotonic version + baseVersion 409 conflict checks inside kernel.serialize, multi-client SSE broadcast replacing 5s git polling, per-project roadmapSource ('git' | 'db') cutover and rollback, lossless ROADMAP.md import/export, and transition rules for M6.2 feedback follow-ups, M7.4 Codex/Claude Code .agent sync, and M10.3 Master proposals. Link the spec from SPEC.md and CONTRACTS.md per ARCHITECTURE.md.
- Done when: docs/features/roadmap-store.md covers schemas, concurrency, SSE sync, cutover, Markdown/CLI round-trip, and M6.2/M7.4/M10.3 rules with zero open design gaps; architecture and check scripts pass and QA approves
- Depends: —

### M12.2: Roadmap storage domain, versioned API, and Markdown import/export
Implement the lazy storage domain in src/domain.mjs and src/core/store.mjs plus src/features/roadmap-store/ (service, HTTP routes, tools, errors) per docs/features/roadmap-store.md. Support milestone and task CRUD, ordering, drop/restore, and dependency validation inside kernel.serialize with baseVersion (409 on stale writes), immediate SSE view updates, one-shot import from ROADMAP.md, deterministic Markdown export, and per-project roadmapSource ('git' | 'db') switching.
- Done when: unit and host tests verify CRUD, dependency rules, 409 stale-version rejection, restart persistence, SSE push across two clients, ROADMAP.md import/export round-trip, and git/db source switching; npm run check and npm test pass and QA approves
- Depends: M12.1

### M12.3: Board roadmap editor and Master/feedback cutover on DB roadmaps
Add client fragments (client/NNN-*.js and COPY keys in client/100-copy.js) to switch roadmapSource, import/export ROADMAP.md, and create, edit, and reorder milestones and tasks on the board with live multi-client SSE updates and 409 conflict recovery. Update M10.3 Master roadmap proposals and M6.2 milestone feedback follow-ups to apply atomically against the storage domain when roadmapSource is 'db' while preserving git commits when roadmapSource is 'git'.
- Done when: in the live GUI two browser tabs stay in sync via SSE across task/milestone edits, a stale edit surfaces 409 cleanly, Master Confirm and feedback follow-up creation work in db mode and survive restart, and QA records captures and integration evidence
- Depends: M12.2

### M12.4: Per-project agent definitions and config in storage domain
Store project agent definitions and per-project board config (roadmapSource, verifyCommand, project defaults) in DSH storage-domain tables with baseVersion concurrency and SSE sync so updates take effect without repo commits, and provide explicit import/export sync to .agent/agents/*.md and CLI link artifacts so M7.4 Codex and Claude Code agent discovery stays intact.
- Done when: agent definitions and per-project config persist across host restarts, sync live across clients, reject stale baseVersion writes with 409, and export valid .agent/agents/*.md files compatible with M7.4 CLI discovery; npm run check, npm test, and QA pass
- Depends: M12.2

## M13: Zero-friction new-repo onboarding and Master walkthrough

Let any new git repository without ROADMAP.md on main (including a fresh git init with zero commits) open directly onto a clean blank DB-backed board without roadmap-missing errors, automatically open the Master agent on first visit, introduce the board workflow, and walk the user through confirming Milestone M1.

### M13.1: DB-first blank-repo bootstrap and Master M1 onboarding kickoff
Update first-sight project creation (projectForCwd and view derivation) so a repository with no ROADMAP.md on its base branch (including an unborn branch right after git init or a repo with commits and no ROADMAP.md) defaults to roadmapSource 'db' and renders an error-free blank board (milestones: [], roadmapVersion: 0) while preserving 'git' mode when ROADMAP.md exists on the base branch and keeping roadmap-missing when a git-backed project with ledger history loses ROADMAP.md. Update dbRoadmapProposal and applyDbProposal in src/features/master/db-roadmap.mjs (plus git-mode propose/apply when ROADMAP.md is absent on an existing base branch) so master_propose_milestone_add and Confirm bootstrap M1 from an empty/uninitialized roadmap (baseVersion 0 -> version 1), and extend masterKickoff in src/features/master/prompt.mjs with an empty-board onboarding prompt that introduces the board and walks the user through shaping and confirming M1. Document in docs/features/onboarding.md.
- Done when: unit and host tests verify a fresh git init repo (0 commits) and a repo with commits but no ROADMAP.md both open on a clean blank 'db' board with no roadmap-missing error, existing ROADMAP.md repos stay on 'git', Master proposes and confirms M1 from baseVersion 0, and masterKickoff includes onboarding guidance when milestones are empty; npm run check, npm test, and QA pass
- Depends: M12.3

### M13.2: Blank-board UI and automatic Master walkthrough on first open
Add client onboarding UI in a new fragment (client/680-onboarding.js and COPY keys in client/100-copy.js): render a clean blank board state when a project has zero milestones (with quick actions to open the Master guide, add a milestone directly via the roadmap editor, or initialize DB mode on a legacy git-missing project), and automatically open the Master pane once on a blank project that has no Master session yet without forcing it back open after the user closes it or on SSE updates.
- Done when: in the live GUI opening a brand-new git init repo with no ROADMAP.md shows a blank board with zero error banners, automatically opens the Master pane once, delivers the board intro and M1 walkthrough, and confirming the proposed M1 card populates Ready on the board and survives reload; QA records captures and session/proposal IDs
- Depends: M13.1, M12.4

## M14: Milestone pilot

Design: `docs/superpowers/specs/2026-12-02-milestone-pilot-design.md`. Plan: `docs/superpowers/plans/2026-12-02-milestone-pilot.md`. One goal-driven pilot session per milestone carries all open tasks on a single `pilot/<id>-<slug>` branch through spec, plan approval, implementation, local review, blind QA, human review, and merge.

### M14.1: Core merge pipeline and kernel hooks
Extract the generic rebase, check, merge, and worktree/branch cleanup pipeline into `src/core/integrate.mjs` so task integration and milestone pilot share one implementation, and add `addClaimGuard` and `completeTasks` to the `Kernel` port while lowering the `src/core/service.mjs` line cap.
- Done when: `src/core/integrate.mjs` drives `src/features/integration/service.mjs` with all existing integration tests green; `kernel.addClaimGuard` blocks claims and hides guarded tasks from `claimable`; `kernel.completeTasks` atomically completes milestone tasks in dependency order with session links and merge commit metadata; `npm run check` and `npm test` pass
- Depends: —

### M14.2: Pilot state machine, storage and tools
Implement `src/features/pilot/` (`errors`, `schema`, `model`, `prompts`, `service`, `tools`, `index`), the lazy `roadmap-board-pilots` storage domain, the claim guard for piloted milestones, and optional `task_id` pilot support on `roadmap_report_qa` so blind QA files immutable M5 reports per task.
- Done when: unit and host tests cover every legal and illegal transition in `model.mjs`, `pilot_*` tool ownership and preconditions, M5 QA report verification on `HEAD` before `qa -> awaiting_review`, and `milestone-piloted` claim refusal; `npm run check` and `npm test` pass
- Depends: M14.1

### M14.3: Start, goal and gate decisions
Implement `goal-port.mjs`, `starter.mjs`, `merge.mjs`, `routes.mjs`, and Host wiring in `index.mjs`: create worktree + session + DSH goal on start, pause/resume the goal across human gates, reconcile active pilots on restart without auto-resuming disarmed goals, and run M8 merge + `completeTasks` on final review approval (returning to `implementing` on conflict or check failure).
- Done when: host tests against a fake goal port and real temporary Git repos verify start order, kept-on-failure error reporting, goal pause/resume at `asking`/`awaiting_approval`/`awaiting_review`, restart reconciliation, clean merge + worktree cleanup + all tasks marked `done`, and merge conflict fallback to `implementing`; `npm run check` and `npm test` pass
- Depends: M14.2

### M14.4: Superpowers detection and setup
Implement `src/features/pilot/skills.mjs` and its `/pilot/skills/*` routes to detect Superpowers skills across user (`~/.agents/skills`, `~/.claude/skills`) and project (`.agent/skills`) directories, toggle `pilotConfig.superpowers` with `baseConfigVersion` optimistic concurrency, install missing skills immediately at user level from pinned `obra/superpowers`, or queue project-level installation as the first commit on the next pilot branch without dirtying `main`.
- Done when: unit and host tests verify `installed`, `partial`, and `missing` detection, non-overwriting user install, temp cleanup on clone failure, 409 `config-version-conflict` on stale toggle writes, and project-level skill commit on pilot start; `npm run check` and `npm test` pass
- Depends: M14.2

### M14.5: Board UI and end-to-end pilot verification
Add `client/655-pilot.js`, `client/105-copy-pilot.js`, `.rb-pilot-*` styles, `client/635-kanban-board.js` split, and `docs/features/pilot.md`: render the `Pilot ▶` start action and dialog, active pilot strip (stage, task progress, goal rounds, Pause/Resume/Abort, session chat), human gate cards (Question, Spec+Plan diff approval, Final Review & Merge), and Superpowers setup dialog on full and compact boards.
- Done when: unit client tests and live GUI QA verify starting a milestone pilot, answering a question or approving spec+plan, viewing blind QA evidence, approving & merging to mark all tasks `done` and clean up the worktree, and toggling/setting up Superpowers in light and dark themes; `npm run build`, `npm run check`, and `npm test` pass
- Depends: M14.3, M14.4
