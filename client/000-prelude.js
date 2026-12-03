/** @ts-check */
/**
 * Browser half of dsh-roadmap-board (SPEC.md §8–§10).
 *
 * One right-sidebar tab, `roadmap-board`, for the Session in view:
 *  - header — project picker, roadmap title, base branch + short commit,
 *    overall progress bar, Reload, and a settings popover for `baseBranch` /
 *    `roadmapPath` (PUT /projects/:projectId/settings),
 *  - validation errors from ROADMAP.md, with line numbers,
 *  - expandable milestone rows with a done/total bar and in-progress / review /
 *    blocked counts,
 *  - task cards — status badge, branch + worktree, claimant link into the
 *    workspace, relative "updated" age, dependency chips (grey until done),
 *    a collapsible plain-text description, done criteria, per-task timeline,
 *    an actions menu (Release / Reopen) and, for `review`, the agent's
 *    summary with Approve and Feedback,
 *  - "Removed tasks" (ledger state for IDs ROADMAP.md dropped),
 *  - a project-wide timeline, newest first, filterable by milestone.
 *
 * Data flow: GET `/projects` and GET `/view?sessionId=` resolve the current
 * project once, then `GET /stream?projectId=` pushes every BoardView as an SSE
 * frame. Attention also reads its own endpoint while mounted. Reconnect uses exponential backoff and comes
 * back with a resumed stream (the API's first frame is the current view).
 * Task mutations POST to the same API. The body and
 * the tab title are the only surfaces, so the live view is one module store.
 *
 * Every colour is a `--dsw-alias-*` theme token so light and dark follow the
 * host, and UI copy comes from the inline English `COPY` table.
 * The only module-table dependency is `react`; `react-dom` (for portals) is
 * requested optionally.
 */
window.__ModuleLoader__.load({
  id: 'dsh-roadmap-board',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React
    let createPortal
    try {
      createPortal = require('react-dom').createPortal
    } catch {
      createPortal = undefined
    }

    const BASE = '/api/roadmap-board'
