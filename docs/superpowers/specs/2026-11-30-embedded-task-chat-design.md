# Embedded task chat on the roadmap board

## Outcome

Keep the board visible while working with the agent in the original DSH task session. The board remains the source of task status; the DSH conversation remains the source of chat history. Do not install, switch, or upgrade the linked profile as part of this work.

## Interaction

- A task card exposes Chat; the full board opens a right pane, and the compact board opens chat in its own sidebar region with Back. On narrow screens show one surface at a time. Back/close restores the board's task selection, filters, scroll position and focus where possible. Closing the chat does not stop the agent. Update the pane's header with task ID, title and current status.
- A task waiting for a human decision carries a text badge, “Needs your input”, linking directly to its chat. An unrelated technical blocker does not get this badge. A normal send does not by itself clear the badge: the task owner clears the blocker once input is sufficient or work resumes.
- Keep one compact toolbar: Search reveals a labelled query input; Filter opens existing controls and indicates when active; Reload and Open full board use distinct outline glyphs from the same family. Provide accessible names, visible keyboard focus and adequate touch targets; menus close predictably and restore focus. Preserve existing filtering and reload feedback. Reuse DSH theme tokens rather than add a new dependency.
  - Note (after merging `main`): the full board's toolbar also carries main's Subagent configuration button (M7.2), after Reload; the compact sidebar toolbar does not.
- When eligible, show **Approve & Merge** in the sidebar header/actions, using the authorized merge flow and its explicit confirmation. Chat text never triggers a merge. Report integration errors without losing the conversation. Do not duplicate the separate review UI in the pane.

## Integration and lifecycle

Use the native `conversation.content` embedded factory under an explicitly retained target Session, following the pattern in DSH's `ui-subagent` sidebar chat. Verify public Client access to the factory, Session provider and retain lifecycle before implementing. If a public capability is missing, identify the smallest DSH extension as a prerequisite; do not use private DOM, copy the transcript or silently substitute navigation for the normal flow.

Resolve the task chat through project/task identity and an authorized session association. Keep durable links after the active claim is released or completed. Preserve older linked sessions when a task changes owner; if multiple known sessions exist, default to the active owner (otherwise latest linked) and allow selecting earlier sessions, without synthesizing a combined transcript. No session yet means no chat and no implicit session creation. Use native pagination, rendering, streaming and composer with the same target binding. Key the pane by selected session, release its reference on close/switch, and discard late results from a previous selection. If unavailable, show an explicit error, Retry and, when openable, Open in DSH. Never fall back to sending into the surrounding session.

## Compatibility and delivery order

1. Validate the native embedding contract and implement task/session linkage plus the chat pane. Keep the current routes and data intact.
2. Add a dedicated human-input signal and chat-first flow. Keep a legacy access path for existing questions, reviews, diagrams and mockups; in particular, pending questions remain answerable through their original delivery mechanism. Stop presenting separate authoring/review surfaces in the primary workflow only when their replacements are usable. Do not delete legacy records or expose records to new audiences. Keep task acceptance and merge authorization separate from conversational feedback.
3. Compact the toolbar and verify full and compact board layouts. Coordinate with the outstanding Approve & Merge roadmap work and only reuse the actual verified integration contract; do not bypass it or merge a dependency branch on the agent's own authority.

## Verification

- Two task sessions plus an unrelated main conversation: rapidly switch A → B; verify distinct history and that a send goes to B only. Reopen A and navigate to its oldest messages; verify live streaming, closing without interrupting work, and board state restoration.
- Cover tasks without a session, completed and reassigned tasks, inaccessible sessions, retries, and stale async callbacks. Verify native compose behavior and loading/error state in the actual Web GUI.
- Verify human-input status transitions and that legacy pending answers and artifacts remain accessible; ordinary messages do not execute merge or clear blockers. Verify eligibility, cancellation, authorized confirmation and failure for Approve & Merge using disposable test branches.
- Test keyboard and narrow layouts, active filters and reload in both board forms. Run `npm run check` and `npm test`, then branch code review, independent QA and human review under the repository rules.
