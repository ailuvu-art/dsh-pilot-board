# Kanban board — design

Status: direction approved by the human on 2026-11-29 (chat). Mockups:
`docs/superpowers/mockups/2026-11-29-kanban-board.html` (approved) and
`docs/superpowers/mockups/2026-11-29-board-ux-spike.html` (earlier list-style spike, superseded).

## Problem

The board is a single-column list in the right sidebar. To see what needs the
human (review, questions, claimable work) one opens every milestone; every task
card stacks 3–5 "Show …" toggles; status is text plus emoji glyphs; 100%
milestones take as much room as active ones.

## Decision

A Kanban view whose columns are derived from existing task state. No ledger,
API or ROADMAP.md format change: the view reads the same `BoardView` from
`GET /stream` and mutates through the existing task endpoints.

| Column | Rule (from `BoardView`) |
|---|---|
| Locked | `todo` and some dependency not `done` |
| Ready | `todo`, no claim, every dependency `done` |
| Running | `in_progress` or `blocked` (blocked cards carry a red flag) |
| Review | `review` |
| Done | `done`; collapsed by default, count visible |

### Card
Milestone colour bar and task id, title clamped to two lines, claimant avatar
(pulses while the agent session is running, from M1.2 activity), flags: open
question, revision awaiting decision, blocked, "waiting for <dep>" on Locked.
One primary action by column: Start (Ready), Review (Review). Everything else
lives in the detail drawer.

### Detail drawer
Opens on card click or Enter, closes on Escape. Reuses existing parts:
attention reply, ReviewBox, RevisionSection / CompareBox, done criteria,
dependencies, per-task timeline, Release / Reopen actions, Give feedback.

### Header
Project picker, live status, segmented progress bar by column, search (`/`),
milestone filter chips (`M1 2/3` …), and the "Needs your attention" strip when
questions or blockers exist. Optional swimlanes group cards by milestone.

### Drag and drop — legal transitions only
| From → To | Action | Guard |
|---|---|---|
| Ready → Running | Start (new session + worktree) | existing Start rules |
| Review → Done | Approve (merge once M8.2 ships) | confirmation dialog |
| Review → Running | Send feedback | non-empty text required |

Any other target shows an invalid drop zone and does nothing. Every drag has a
button equivalent; keyboard users never need drag.

### Where it renders
- **Main panel** (primary): a root-scoped page registered on slot `main` with
  key `dsh-roadmap-board` plus an icon on `sidebar.panellist`, the same pattern
  as the shipped schedule and plugin-manager panels. With no Session in scope,
  the project comes from the project picker (`GET /projects`), remembered per
  browser.
- **Right sidebar tab** (existing `sidebar.right.pane.tab`): the same columns at
  300 px each, horizontal scroll with snap, a row of column chips with counts
  to jump, and an "Open full board" button that opens the main panel.

## Constraints
- Colours only from `--dsw-alias-*` tokens; milestone colours from a fixed
  token-derived palette indexed by milestone order.
- All strings in the `roadmapBoard` locale (en + vi, key sets equal).
- Status conveyed by shape + colour + text, never colour alone; SVG icons, no
  emoji glyphs.
- Targets ≥ 32 px in the sidebar, ≥ 44 px for column chips; visible focus;
  `prefers-reduced-motion` disables the pulse and transitions.
- `client.js` stays a single module-loader bundle depending only on `react`.

## Out of scope
Reordering cards within a column, editing ROADMAP.md from the board, WIP limits.
