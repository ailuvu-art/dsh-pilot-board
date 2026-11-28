# M2.2 — Board question replies

## Scope

Build on approved M2.1 question persistence and session routing. Users start tasks with the existing board action and answer questions without opening chat. Do not change the installed plugin or active profile.

## Board experience

Add a project-scoped **Needs your attention** section. Open questions show their task, prompt, and an inline plain-text reply field. Informational blockers show their task and reason with a separate label and no reply or retry controls. Keep exchanges accessible after reply, including after reload; show the saved reply and its status. Disable duplicate submissions while a request is pending and retain unsaved text if submission fails. Use accessible labels and announce status changes. Use existing theme and localization conventions.

## Delivery and acknowledgment

Use M2.1's question list, reply, and retry interfaces. Merge server state back into the board after a response and refresh it through the board's ordinary refresh flow so agent updates appear without chat. Display a known pre-enqueue failure and offer retry of the immutable saved reply. Distinguish an uncertain outcome; reconciliation must never blindly resend. Delivered means the inbox received the reply, not that the agent read it.

Add a durable, explicit agent-authored acknowledgment tied to the question ID. Only the original authorized task session can acknowledge a delivered reply; replay must not add duplicate acknowledgments. Show acknowledgment text separately from delivery status, including after reload. Do not infer acknowledgment from an unrelated chat message or session activity.

## Acceptance evidence

Independent QA uses a real loopback DSH host with temporary state, a scratch project, and the candidate plugin; the existing installation remains unchanged. Record the live board starting an ordinary task, the question appearing, the human answering without chat, the agent acknowledging an answer it did not know in advance, and the exchange surviving reload. Record a distinct informational blocker beside a question. In the retry case induce a known pre-enqueue refusal in the isolated test host, show the failure and retry surviving reload, restore delivery, and retry from the board without retyping. Correlate sanitized HTTP and destination-log evidence with task/session/question/message IDs; confirm no delivery before retry, one afterward, no duplicate on repeated retry, and none in a second session. A lost response is not the failure injection. QA reports each scenario and the recording path. No fake GUI or HTTP-only evidence substitutes for the recording.
