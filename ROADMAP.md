# Roadmap: dsh-roadmap-board

MVP (SPEC P0–P5) is implemented and installed. This roadmap tracks what is left.

## P1: Verify MVP in the live GUI
Goal: prove the installed plugin works end to end in the browser.

### P1.1: Board tab renders
Open the Roadmap tab on this repository and check header, phases, plan cards, and colours.
- Done when: the tab shows this ROADMAP with correct progress and no console errors
- Depends: —

### P1.2: Agent tool flow
From a new session in this repo: roadmap_status, claim, note, block/unblock, submit.
- Done when: every transition appears live on the board without a reload
- Depends: P1.1

### P1.3: Review flow
Approve one plan; send feedback on another and check it arrives in the claimant session.
- Done when: approve moves to done; feedback reaches the agent and the plan returns to in_progress
- Depends: P1.2

### P1.4: Claimant link and auto-release
Check the session link opens the claimant session; archive a claimant session and confirm its claim is released.
- Done when: link opens the right session; archived claim returns to todo with a system event
- Depends: P1.2

## P2: Hardening
### P2.1: Fix issues found in P1
- Done when: every P1 issue is fixed with a test
- Depends: P1.3, P1.4

### P2.2: Ledger compaction
Soft cap keeps every transition; add archiving of finished plan histories so a long project stays bounded.
- Done when: a project with 10k events loads under 100 ms and status is unchanged
- Depends: —

## P3: v2 features
### P3.1: Start a session for a plan from the board
- Done when: a "Start" button on a todo plan opens a new session in a new worktree with the plan claimed
- Depends: P2.1

### P3.2: Publish package
- Done when: README screenshots added and the package installs from npm into a clean profile
- Depends: P2.1
