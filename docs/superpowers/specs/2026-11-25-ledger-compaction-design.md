# P2.2: Ledger compaction

Keep compact checkpoints for completed plans in the active project record and move their older ledger events into separate archive records. Normal board loads must not read or replay the archive. Active plans retain their existing event histories and transition rules; the existing note cap remains in place.

Build checkpoints from the existing ledger reducer, preserving the state required to render completed plans and to reopen them with the same claimant and transition semantics. Keep recent timeline entries available on the board and preserve the sequence high-water mark so subsequent events never reuse archived sequence numbers. Retain the older events in storage; this change does not add a historical archive browser.

Read legacy project records without requiring checkpoints. Persist archive records before publishing a checkpoint that removes their events from the active record. Make archive writes idempotent, so retrying after an interrupted write does not lose or duplicate events. A failed archive write must leave the original active record readable.

Verify legacy loading, state parity after compaction, reopening, sequence continuity, interrupted writes, and that normal loads never read the archive. Benchmark a cold board load from persisted project data representing 10,000 events, including archive history. Record the fixture mix and measured time, with a target below 100 ms and identical plan statuses before and after compaction.
