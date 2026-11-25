# P1 live verification findings

The P1 verifier confirmed that the only issue found during P1.1–P1.4 was that lower Roadmap cards and their review controls could be clipped in a short sidebar.

Commit `f36ccfb` makes the Roadmap pane scroll within the sidebar. The client unit test guards the required styles. The Chromium layout regression test checks that a short, host-like sidebar clips Approve without the fix and that the fixed Roadmap pane can scroll the button into view without clicking it. It checks programmatic focus, not keyboard navigation in the authenticated DSH GUI.

Run the layout test with `RB_CHROME=/path/to/chromium node --test tests/unit/scroll-layout.test.mjs`. Without a detected browser, it skips.
