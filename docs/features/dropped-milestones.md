# Dropped milestones (M10.1)

A milestone can be archived in place without deleting its tasks: one marker
line in ROADMAP.md marks it **dropped**. Removing the line restores it.

## Marker grammar

```md
## M2: Mobile app
<!-- roadmap-dropped: 2026-12-01 | out of scope for this year -->

### M2.1: Login screen
```

`DROPPED_MARKER` in `src/core/parser.mjs`:

```js
/^ {0,3}<!--[ \t]*roadmap-dropped:[ \t]*(\d{4}-\d{2}-\d{2})[ \t]*\|[ \t]*(\S(?:.*?\S)?)[ \t]*-->[ \t]*$/
```

- The whole line is the HTML comment, indented by at most 3 spaces; spaces or
  tabs may follow `-->`.
- `date` is an ISO-shaped `YYYY-MM-DD` (digits only; the calendar date is not checked).
- Then `|`, then a nonblank `reason`. The reason runs to the closing `-->`, is
  trimmed, and may itself contain `|` (only the first `|` separates it from the date).
- A line that does not match (no reason, bad date, text after `-->`) is
  ordinary text and drops nothing.

## Placement

- The marker counts only under a `## M<n>:` milestone heading, in the
  milestone's description before its first task heading (a descriptive
  `###` subheading in that description does not end it).
- Ignored: markers inside a task's body, inside fenced code blocks, in indented
  code, before the first milestone, or under a level-2 heading that is not a
  milestone.
- The first marker of a milestone wins; later ones are ignored.

## Server

- `MilestoneView.dropped: { date: string, reason: string } | null` (null when
  not dropped). `progress` still counts all tasks of the milestone.
- Status mapping in a dropped milestone (`src/core/dropped.mjs` `dropView`):
  `todo` → `dropped`; `in_progress`, `blocked`, `review` and `done` keep their
  status, so running work and its claims are never broken.
- `TaskView.status` therefore includes `'dropped'`.
- Claiming a `dropped` task fails with `milestone-dropped` (HTTP 409, core
  `STATUS_BY_CODE`): restore the milestone first. Tasks of the milestone that
  are already claimed keep working normally (block, submit, review, merge).

## Board client

- A dropped milestone has no milestone chip and no filter entry.
- `dropped` tasks get no card. In-flight and done tasks of a dropped milestone
  keep their cards, and a session's claim on them stays visible.
- The header progress (`kanbanModel(...).progress`) and the overall progress
  count only milestones that are not dropped; the per-column bar still counts
  every card.
- A card whose dependencies include a `dropped` task shows the warning
  "Depends on dropped {ids}" (`dropped.dependency`, `flags.droppedDeps`).
- Under the board a collapsed **Dropped milestones (n)** group lists each
  dropped milestone with its date and reason (`client/615-dropped.js`).

## Restore

Delete the marker line from ROADMAP.md on the base branch. Its `dropped`
tasks become `todo` again; nothing is stored in the ledger.
