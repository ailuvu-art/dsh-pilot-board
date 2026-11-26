# Roadmap: dsh-roadmap-board

MVP, hardening, and the Milestone/Task rename are done (history: git log and docs/). This roadmap tracks what is left.

## M1: v2 features
Design: docs/superpowers/specs/2026-11-26-milestone-task-start-design.md

### M1.1: Start a task from the board
A "Start ▾" button on a claimable todo task: "New session" creates a git worktree (branch `task/<id>-<slug>`, path `<repo>-worktrees/<id>`) and a session in it; "This session" uses the sidebar session. Both claim the task and send a kickoff message so the agent starts working. Nothing is deleted on failure.
- Done when: both Start options work in the live GUI with the task claimed and the agent working; unit tests cover success, not-claimable, conflict, and post-worktree failure
- Depends: —

### M1.2: Publish package
- Done when: README screenshots added and the package installs from npm into a clean profile
- Depends: M1.1
