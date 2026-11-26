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
