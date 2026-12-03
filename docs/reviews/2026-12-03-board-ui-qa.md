# Pilot board UI alignment — QA

Branch `board-ui-alignment`, tested at `5a759be`. Approved After mockup:
`docs/reviews/2026-12-03-board-ui-after.html`; findings:
`docs/reviews/2026-12-03-board-ui-review.html`.

## Verdicts

- Independent code review: **APPROVE** at `5a759be` (no Critical/Important findings).
- Independent blind QA: **APPROVE** at `5a759be`. The first QA pass rejected the stacked layout because
  `flex-direction:column` kept the base `flex-wrap:wrap`, pushing the drawer sideways out of the viewport;
  `flex-wrap:nowrap` fixed it and QA re-measured panel and footer containment at 1100/1000/760.

## Environment

- Disposable Git project `/tmp/roadmap-board-qa.pBhW8JT3/project` (three milestones, no user data).
- Isolated DSH 0.2.3-alpha.3 web host on loopback with its own `DSH_HOME`, HOME, mock model provider,
  and a copied plugin snapshot. The live profile and `127.0.0.1:3080` were not changed.
- Real Chromium (Playwright 1.61.1, cached Chrome for Testing) at 1440×960, 1100×900, 1000×900,
  and 760×900, light and dark.

## Results

| Check | Result | Evidence |
|---|---|---|
| Pilot is the only labelled toolbar action; flag glyph, count badge, split options | pass | [01-initial-attention-desktop-light.png](board-ui-qa/01-initial-attention-desktop-light.png), DOM: `aria-label="Pilot — 1 needs your decision"` |
| Other tools icon-only with name + tooltip | pass | `tests/unit/client.test.mjs` toolbar test |
| Project agents under Roadmap settings → Manage, not toolbar | pass | [07-settings-superpowers.png](board-ui-qa/07-settings-superpowers.png) |
| Attention count/strip on first load, before the drawer opens | pass | [01-initial-attention-desktop-light.png](board-ui-qa/01-initial-attention-desktop-light.png); DOM strip read before any Pilot click |
| Each row opens the correct gate | pass | "Open gate for M1" opened the plan gate; review fixture opened the review gate |
| No request during render | pass | reads happen in effect on mount/poll; idle SSE test remains request-free |
| Drawer beside board, full-height and usable | pass | 1440: board 787, drawer 373, 5 columns 168 each, no horizontal scroll |
| Compact/stacked layouts keep the footer reachable | pass | 1100/1000: drawer x within viewport, below board, 65vh, footer y=857; 760: two-column board, drawer below, footer visible |
| Focus restored to Pilot on close | pass | Escape with empty reason → drawer count 0; `activeElement` = Pilot trigger |
| Draft survives Escape; empty field closes | pass | typed reason → Escape kept drawer; cleared reason → Escape closed |
| First focus lands on the gate action | pass | plan gate: `BUTTON` "Approve and continue"; review gate: request-changes textarea |
| Copy branch/worktree | pass | two copy buttons with per-row status text |
| Sticky step-appropriate footer | pass | plan gate: Approve and continue / Request changes; review: Approve and merge; implementing: Pause |
| Disarmed goal offers Resume, not Pause | pass | unit render test `pilot-client.test.mjs` |
| Conflicting actions do not race | pass | one in-flight action lock; lifecycle controls `aria-disabled`; Chat stays usable |
| Spec/plan collapsed by default | pass | disclosures at "Show spec (3 lines)" / "Show plan (3 lines)" |
| Accurate line diff for spec and plan incl. reorder/repeats | pass | Myers diff fuzzed on 20,000 random inputs against LCS; unit cases for reorder/repeat |
| Merge consent shows the exact snapshot and never swaps token | pass | [10-merge-consent.png](board-ui-qa/10-merge-consent.png); unit test covers token/branch/base/worktree/count/commit/command changes |
| Approve and Request changes | pass | plan approved → implementing (`17-implementing` earlier); Request changes with text → planning ([12-request-changes.png](board-ui-qa/12-request-changes.png)) |
| Superpowers read-only status in drawer | pass | "Superpowers · 0 of 8 installed · Disabled" |
| Setup moved to Roadmap settings | pass | [07-settings-superpowers.png](board-ui-qa/07-settings-superpowers.png) |
| Explicit install confirmation: source, pinned version, user/project scope | pass | [08-install-confirm.png](board-ui-qa/08-install-confirm.png); cancel closed with no network/git request |
| Full pilot merge and cleanup | pass | seeded reviewed commit merged in Chromium; main advanced, branch and worktree removed, task moved to Done, pilot done |

## Console and network

Browser console: no errors or warnings from the board. No failed requests after the pilot storage domain
name was corrected. The earlier `503 roadmap-store-unavailable` was board-owned: the domain name
`roadmap-board-pilots` contained hyphens, which DSH rejects. It is now
`dsh_roadmap_board_pilots_v1` and covered by `tests/unit/pilot-schema.test.mjs`.

## Screenshots

Desktop: [initial attention](board-ui-qa/01-initial-attention-desktop-light.png) ·
[plan gate](board-ui-qa/02-plan-gate-desktop.png) ·
[dark](board-ui-qa/03-plan-gate-desktop-dark.png) ·
[review gate](board-ui-qa/09-review-gate.png) ·
[merge consent](board-ui-qa/10-merge-consent.png) ·
[after merge](board-ui-qa/11-after-merge.png) ·
[request changes](board-ui-qa/12-request-changes.png).

Stacked/compact: [1100](board-ui-qa/04-stacked-1100.png) ·
[1000](board-ui-qa/05-stacked-1000.png) · [760](board-ui-qa/06-compact-760.png).

Settings: [Superpowers](board-ui-qa/07-settings-superpowers.png) ·
[install confirmation](board-ui-qa/08-install-confirm.png).

## Commands

- `npm run build` / `npm run check` — clean; generated `client.js` current.
- `node --test tests/unit/*.test.mjs tests/host/*.test.mjs` — 1236 tests, 1221 pass, 0 fail, 15 skipped.
- Service-level end-to-end `/tmp/board-ui-e2e.mjs`: start → claim guard → spec → plan → approve →
  implement → review → blind QA → stale consent 409 → merge → branch/worktree cleanup → goal complete.

## Remaining differences from the mockup

- Below 1100 px the drawer becomes a stacked sheet under the board instead of shrinking five columns
  to unreadable widths. This is deliberate and preserves the mockup's "board stays usable" goal.
- The optional timeline and "Started 2h ago" line are not rendered, as the mockup marks them optional.
- Abort stays in the drawer footer (the mockup leaves its final placement open).
- Project agents copy is roster-neutral ("managed in Roadmap settings") because the drawer does not
  read the agent directory; no numeric roster is invented.

## Follow-up: mockup gaps 3, 5 and 6

A structural comparison against the After mockup (same Chromium, DOM text and geometry) found six gaps.
Fixed here:

| # | Gap | Fix | Browser check |
|---|---|---|---|
| 3 | No "N of M rounds" in the drawer | `GET /pilot/projects/:id` passes the pilot goal's `roundsStarted`/`maxGoalRounds` (only from its own goal) | Drawer: "200 of 200 rounds" from the real sandbox goal |
| 5 | No "Pilot round cap" in Roadmap settings | Read-only row from `pilotConfig.maxGoalRounds` | "Pilot round cap · Automatic continuations before the goal stops · 200" |
| 6 | Drawer header, diff heading, attention wording, agents roster | Header "M1 <title>"; "Changes since revision N"; rows "· review the spec and plan (revision 2)" / "question: …"; `roster: { ready }` drives "none configured · the pilot runs solo" or "N ready", with status dots | All four rendered as listed |

Screenshots: [drawer](board-ui-qa/13-drawer-rounds-roster.png) · [settings](board-ui-qa/14-settings-round-cap.png).

Still open, pending a decision: Pause at human gates (mockup shows it; review finding 14 hides it), the extra
"Roadmap source (Git)" toolbar tool (seven icons vs six), and worktree truncation from the left.
The diff heading says "Changes" rather than the mockup's "Plan changes" because it covers spec and plan.
