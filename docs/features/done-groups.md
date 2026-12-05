# done-groups — the Done column grouped by milestone

Roadmap task: M16.1 · Code: client only · UI: client/623-kanban-done-groups.js, client/499-done-groups-styles.js

## Behaviour

The Kanban Done column (full and compact board) lists done tasks under one
header per milestone instead of one flat list.

- **Groups.** When the Done column is open, it shows one group for each
  milestone that has at least one *visible* done task. Visible means the task
  passes the milestone-chip filter and the search. The group header is a
  button with the milestone swatch, id, title (ellipsised, full title as
  tooltip), the group's task count, and a chevron. The milestone's done cards
  sit beneath it, as ordinary Kanban cards: clicking a card opens the drawer.
- **Group order.** Newest-completed milestone first. A milestone's completion
  time is the newest `updatedAtOf(task)` among its done tasks, which is the
  last timeline event (for a done task, its approval or mark-done). A task with
  no stamp counts as 0. When two milestones tie, the later one in roadmap order
  comes first.
- **Task order.** Tasks inside a group are in natural id order (`M3.2` before `M3.10`).
- **Collapse.** Clicking a header collapses or expands its group. Groups are
  expanded by default. The choice is stored per project and milestone in this
  browser, so it survives a reload and applies on the full and compact boards
  alike.
- **Counts.** The column header and the compact jump button still count tasks,
  not groups. Totals, chips and progress do not change.
- **Search.**
  - When a query matches a done task, the Done column shows open even if it was
    collapsed. Its collapse button then closes it for that query only.
  - Every group with a match shows open, even if its stored choice is
    collapsed. Toggling it during the search closes it for that same set of
    matches and never rewrites the stored choice.
  - Matching rows are highlighted: a light warn tint mixed into the theme
    background (`color-mix`, so the theme's text stays readable in light and
    dark) plus a warn-coloured border (the milestone swatch edge and the
    selected-card ring stay), so the mark is not tint alone.
  - Clearing the query restores the stored choices.
- **Accessibility.**
  - Each header has `aria-expanded` and an `aria-controls` that points at its
    list. The list ids are unique per mounted board.
  - Its name reads "M3 Parser, 4 done tasks" (or "M2 Board, 1 done task").
  - Each group is a `<section aria-label>`.
- **Theming.** The styles use only `--dsw-*` tokens and the milestone swatch
  variable `--rb-mc`, so light and dark both work.

Model: `kanbanModel(view, filters).doneGroups` is
`Array<{ id, title, swatch, cards, count, latestAt, matches }>`, built from the
filtered `columns.done` by `doneGroupsOf(cards, needle)`. `columns.done` itself
is unchanged.

## HTTP routes

None.

## Agent tools

None.

## Error codes

None.

## Storage

Browser `localStorage` only: `dsh-roadmap-board.done-group.<projectId>.<milestoneId>`.
`'1'` means collapsed and `'0'` means expanded; a missing key means expanded.
If storage fails (private mode, full quota), the choice lasts for the current
page only.

## Copy

- `kanban.doneGroup.label`: `{id} {title}, {count} done tasks`
- `kanban.doneGroup.labelOne`: `{id} {title}, 1 done task`
- `kanban.doneGroup.toggle`: `Show or hide the done tasks of {id}`
