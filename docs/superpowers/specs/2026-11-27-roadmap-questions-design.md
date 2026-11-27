# M2.1 — Durable roadmap questions and replies

## Scope

A task claimant calls `roadmap_ask` to record a question. The roadmap service checks claim ownership and derives the task and originating session from trusted execution context. A durable question ID identifies the exchange. The board HTTP API reads exchanges, accepts a human reply, and retries failed delivery. M2.2 owns presentation and interaction in the GUI; this change does not modify the installed plugin or active profile.

`roadmap_ask` accepts questions only from an ordinary session holding the claim. It rejects a child session whose trusted DSH session header has `origin: subagent`: DSH's child delivery API cannot preserve the stable reply ID, and bypassing it would skip child input admission checks. Other roadmap tools are unchanged. A reply never falls back to the parent or any other session.

## Persistence and routing

Store question ID, task ID, originating session ID, question text, creation time, and an optional reply in the roadmap ledger. Store reply text, a stable destination message ID, and delivery state before attempting delivery. Once accepted, reply text and destination are immutable; repeated submissions of the same reply return its current state, and attempts to overwrite it conflict. Resolve only the stored session, never whichever session happens to hold the task on retry. Use ordinary user follow-up delivery and include the question context in the message. Expose delivery state and a useful failure reason without leaking internal errors.

## Delivery states

Serialize attempts for each exchange. Persist an in-progress attempt before invoking the session follow-up. Mark success only when the stable message ID is verified in the durable destination session log; enqueuing or returning from follow-up is not proof. A failure known to precede enqueue is retryable. After a restart or an ambiguous result, check the destination log using the same message ID. If present, record delivered without sending again. If the outcome cannot be established, expose it as uncertain and do not resend; a later retry may reconcile it again. A repeated request after delivery is a no-op. No automatic resends at startup.

## Acceptance and evidence

Use an isolated test host with real HTTP, agent tool and session delivery paths, persistent state across restarts, and two simultaneously open task sessions. QA records task, session, question and reply/message IDs, sanitized HTTP and tool results, and destination log counts for each scenario:

1. Ask in session A and reply over HTTP; one input in A and none in B.
2. Restart against the same state; verify identical question/reply text, IDs and status, and no redelivery.
3. Make the destination temporarily unavailable before enqueue; verify failed status and zero copies. Restore it, retry, then replay the retry; verify exactly one copy.
4. Interrupt after the destination message is durable but before the ledger records success, using a test-only fault at the success-write boundary. Restart and reconcile; verify delivered status and exactly one copy. Also verify an unresolved outcome does not trigger a resend.
