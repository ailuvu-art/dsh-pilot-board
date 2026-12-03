# Roadmap Pane Scrolling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every Roadmap card and its review controls reachable in a short sidebar.

**Architecture:** The sidebar supplies a height-constrained column flex container that clips overflow. Make its Roadmap root child the scroll container; keep the header and cards in normal document flow.

**Tech Stack:** CSS in the JavaScript client bundle, Node.js test runner, DSH Web.

## Global Constraints

Apply the change only to the Roadmap tab; do not change other tabs, roadmap state, or review permissions. Keep the existing card order and controls.

---

### Task 1: Make the Roadmap root scroll within its tab

**Files:** Modify `client.js:1006`; test in `tests/unit/client.test.mjs`.

**Interfaces:** Consumes the sidebar’s height-constrained column flex tab body; produces vertical overflow scrolling on the existing `.rb-root`, with no changes to the tab registration or review API.

- [ ] **Write a regression test.** Add this test using the existing `read` helper:

```js
test('roadmap root can shrink and scroll inside the sidebar tab', () => {
  const css = read('client.js').match(/\.rb-root\{([^}]*)\}/)?.[1] ?? ''
  assert.match(css, /(?:^|;)flex:1 1 auto(?:;|$)/)
  assert.match(css, /(?:^|;)min-height:0(?:;|$)/)
  assert.match(css, /(?:^|;)overflow-y:auto(?:;|$)/)
})
```

- [ ] **Confirm the regression test fails.** Run `node --test --test-name-pattern='roadmap root can shrink' tests/unit/client.test.mjs`. Expect the assertion for the missing flex declaration to fail.
- [ ] **Update the root style.** Replace its existing rule with:

```css
.rb-root{box-sizing:border-box;display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow-y:auto;gap:10px;padding:12px;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
```

- [ ] **Run automated checks.** Run `node --test tests/unit/client.test.mjs`, `npm run check`, and `git diff --check`. Expect all to pass. The CSS assertion is not a browser layout test.
- [ ] **Check the existing GUI.** Refresh the authenticated DSH page and open the Roadmap tab with the phase containing P1.4 expanded. Shorten the browser window until P1.4 is below the initial viewport. Scroll the Roadmap pane to the card and confirm Approve is visible; tab to it with the keyboard without activating it. Check the console for new errors. If browser access is unavailable, report manual verification as pending. Do not restart or replace the server to run this check.
- [ ] **Commit the fix.** Run `git add -- client.js tests/unit/client.test.mjs && git commit -m 'Fix Roadmap pane scrolling'`.
