# M16 — Group the Done column by milestone (design)

Approved through the M16 milestone pilot (plan revision 1). The behaviour as built is
specified in [docs/features/done-groups.md](../../features/done-groups.md).

## Decisions
- Client only: a pure `doneGroupsOf(cards, needle)` adds `model.doneGroups`, and
  `columns.done` is unchanged, so existing consumers keep working.
- Group order is newest-completed first, using the task timeline that is
  already in the BoardView. No server timestamp was added.
- Collapse is stored per project and milestone in localStorage, following the
  pilot Running card's pattern (`readPilotCardOpen`).
- During a search, the override follows the Running card's `closedFor` rule:
  a group with matches opens, and a toggle during the search lasts only for
  that match set.
- The Done rail stays collapsed by default. A search with done matches shows
  it open (`useDoneColumn`), so search finds done tasks again.
- Structure: new fragments `client/623-kanban-done-groups.js` and
  `client/499-done-groups-styles.js`. `client/635-kanban-board.js` does not
  grow (it was at 599 lines).

## Out of scope
- Grouping other columns, server-side completion timestamps, and changing the
  Done rail's default.
