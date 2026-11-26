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
- Done when: README screenshots added and the package installs from npm into a clean profile
- Depends: M1.2

## M2: Run tasks on the board
Keep ideation and roadmap decisions in chat; do day-to-day task work on the board.

### M2.1: Answer agent questions from the board
Show open questions and blockers in a Needs your attention queue. Route replies to the correct task session and keep the exchange on the task.
- Done when: in the live GUI, a user starts a task, finds an agent question, answers it, and verifies the agent receives the reply without opening chat; the question and answer remain visible after reopening the board; delivery failures are visible and retryable
- Depends: M1.2

## M3: Review versioned specs and plans

### M3.1: Approve or request changes to specs and plans
Agents submit reviewable revisions on the task. Reviewers can compare revisions, approve a revision, or request changes with a reason.
- Done when: a reviewer approves spec v1, requests changes to plan v1, then approves plan v2 from the board; decisions remain attached to their exact revisions and new revisions never inherit approval
- Depends: M2.1

## M4: Review visual design artifacts

### M4.1: Preview HTML mockups and technical diagrams
Attach UI/UX HTML mockups and Mermaid diagrams for database models, sequences, and system architecture to the spec or plan revision they illustrate.
- Done when: a reviewer opens both kinds of preview and leaves feedback tied to the revision being viewed; HTML previews are isolated from board data and privileges
- Depends: M3.1

## M5: Verify QA and accept work with evidence

### M5.1: Review evidence and accept a task on the board
Report Pass, Fail, or Not checked per acceptance criterion, with supporting screenshots, logs, test results, or reproduction steps and the commit or build tested.
- Done when: a reviewer can trace a result to its evidence, request a fix for a failure, and review a retest without losing history; evidence for an older build is not presented as verification of the new build
- Done when: after agreeing on the roadmap in chat, a user takes a real task from Start through an agent question, spec and plan approval, visual review, QA evidence, and final acceptance without reopening chat
- Depends: M4.1
