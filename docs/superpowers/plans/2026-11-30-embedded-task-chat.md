# Embedded Task Chat Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Embed native task-session chat without leaving the roadmap board.

**Architecture:** Board owns authorization, task-to-session linkage and pane state; DSH owns transcript, streaming and composer. Validate the platform boundary first; do not replace it with a copied transcript.

**Tech Stack:** DSH Cordis client slots, React supplied by the runtime, JavaScript ESM, Node test runner.

## Global Constraints

- Do not install, switch, or upgrade the linked profile as part of this work.
- Do not delete legacy records or expose records to new audiences.
- Chat text never triggers a merge.
- Never fall back to sending into the surrounding session.

## Phase 1 — Validate the native integration boundary

**Reference files:** DSH `packages/client/ui-subagent/src/client/sidebar-chat/index.tsx` (native pattern); board `client.js` (panel and sidebar registration); board `package.json` (Client injection and external dependencies).

- [ ] Inspect live `factory:conversation.content`, `main` and `sidebar.right.pane.tab`; cross-check whether an installed Client bundle receives `SessionProvider` and `renderFactorySlot` through those registered slots. Inspect the runtime renderer contract rather than inferring availability from dynamic-package Builtins.
- [ ] Use a scratch probe outside the linked profile to exercise a target distinct from the ambient conversation. It must retain the target, bind a `SessionProvider` with that reference, and render the factory with `{ variant: 'embedded', phase: 'active', hero: false }`. Compare displayed session and composer destination with the requested ID. Release the retain reference on teardown. Record exact signatures and runtime/version used.
- [ ] If a public capability is missing, document the exact missing capability and scope a separate DSH change rather than relying on internals. If the live profile cannot display branch code, verify with an approved isolated test mechanism; do not mutate the installed profile to make the probe pass.

## Verified source contract

Declare a session-scoped child slot on the board entry. The renderer injects `SessionProvider` and `renderSlot` on that entry; the child receives `renderFactorySlot`. Retain the target with `ctx.sessions.retain(sessionId, { source: 'roadmap-task-chat' })`, handle `ready`, and release the reference when its pane closes or changes target. Only render the child beneath `SessionProvider` with the explicit reference. Render `conversation.content` with the embedded variant and session-derived phase, supplying a local `views` adapter for `conversation.session` with `{ view: 'chat' }`. Declare the Client dependency on `@deepseek-ai/dsh-api-session-controller` and inject `sessions`. Source feasibility is confirmed; browser verification remains outstanding.

## Follow-on increments

Phase 1 is a prerequisite to the code-level plan for these increments; exact Client calls and implementation steps depend on its verified contract.

1. Durable task-session linkage and sidebar. Cover session persistence across completion and reassignment, isolation between tasks, stale selections, unavailable and missing sessions, native history and compose, and return-to-board state.
2. Chat-first human input and approval. Keep legacy pending questions answerable and old records reachable; distinguish technical blockers, and reuse verified Approve & Merge authorization and confirmation. Built after `main` gained M8.2 (merged at `117aa9f`): the chat pane header shows **Approve & Merge** (own branch) or **Approve** for a task in review. It reuses `IntegrationConfirmation` (mode `approve`) inside the pane and the board's `handlers.approve`, sending `{ confirmation: task.integrationToken }` exactly as `ReviewBox` does (a task without its own branch sends `{}` with no confirmation, as the drawer does). `IntegrationStatus`, request errors and the approved notice render in the pane without touching the retained conversation. Escape in the confirmation cancels it only. No new endpoint; no bare approval for a task with its own branch; no feedback or revision UI in the pane.
3. Compact accessible toolbar. Update full and compact views together; verify active filters, reload status, keyboard focus and narrow layouts.
4. Run branch checks and tests, whole-branch code review and independent end-to-end QA before human review. Never submit as an unrelated roadmap task.
