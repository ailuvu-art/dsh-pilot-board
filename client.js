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
 * Every colour is a `--dsw-alias-*` theme token and every string comes from the
 * `roadmapBoard` locale namespace, so light/dark and language follow the host.
 * The only module-table dependency is `react`; `react-dom` (for portals) is
 * requested optionally.
 */
window.__ModuleLoader__.load({
  id: 'dsh-roadmap-board',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React
    let createPortal
    try {
      createPortal = require('react-dom').createPortal
    } catch {
      createPortal = undefined
    }

    const NS = 'roadmapBoard'
    const BASE = '/api/roadmap-board'

    /**
     * The locale namespace, in the bundle: a client cannot load JSON assets.
     * `locale/en.json` and `locale/vi.json` carry the same key sets (plus the
     * `meta` block for the plugin directory) and the unit test pins them equal.
     * Same shape as dsh-working-note/client.js:235.
     */
    const DICT = { en: enDict(), vi: viDict() }

    /* ── copy ─────────────────────────────────────────────────────────────── */

    /** English copy: the `roadmapBoard` namespace (generated from locale/src/en/*.json; edit those, then npm run build). */
    function enDict() {
      return {
        "loading": "Loading the board…",
        "retry": "Try again",
        "reload": "Reload",
        "reloading": "Reloading…",
        "refresh": "Refresh project list",
        "activity.title": "Agents",
        "activity.working": "working",
        "activity.idle": "idle",
        "activity.preset": "preset: {preset}",
        "activity.open": "Open session {name}",
        "actor.agent": "Agent",
        "actor.human": "Human",
        "actor.system": "System",
        "agents.title": "Project agents",
        "agents.count": "{count} agents",
        "agents.hint": "Agents live in .agent/agents of the main working tree. In each task, the main agent delegates work to them.",
        "agents.loading": "Loading agents…",
        "agents.empty": "No agents yet. Add one with New agent.",
        "agents.new": "New agent",
        "agents.edit": "Edit",
        "agents.remove": "Remove",
        "agents.removeConfirm": "Remove the file",
        "agents.removeCancel": "Keep",
        "agents.invalid": "Invalid file: {reason}",
        "agents.reason": "Reason: {reason}",
        "agents.model.label": "Model for {name}",
        "agents.model.loading": "Loading model choices…",
        "agents.model.saving": "Saving model…",
        "agents.model.none": "Not assigned",
        "agents.model.default": "DSH default ({model})",
        "agents.model.defaultMissing": "DSH default (none set)",
        "agents.model.unlisted": "{model} (not available)",
        "agents.status.ready": "ready",
        "agents.status.not-assigned": "no model — cannot be delegated to",
        "agents.status.model-unavailable": "model unavailable",
        "agents.status.invalid": "invalid",
        "agents.form.newTitle": "New agent",
        "agents.form.editTitle": "Edit {name}",
        "agents.form.name": "Name (a-z, 0-9, -)",
        "agents.form.description": "Purpose — when the main agent should use it",
        "agents.form.body": "Instructions",
        "agents.form.save": "Save",
        "agents.form.cancel": "Cancel",
        "agents.links.title": "Codex and Claude Code",
        "agents.links.preview": "Link for Codex and Claude Code",
        "agents.links.apply": "Create links",
        "agents.links.state.missing": "will be created",
        "agents.links.state.linked": "linked",
        "agents.links.state.conflict": "conflict: {detail}",
        "artifact.section": "Artifacts",
        "artifact.none": "No artifacts on this revision.",
        "artifact.listLabel": "Artifacts on {label}",
        "artifact.kind.html": "HTML mockup",
        "artifact.kind.mermaid": "Mermaid diagram",
        "artifact.id": "Artifact ID",
        "artifact.showSource": "Show source of {title}",
        "artifact.hideSource": "Hide source of {title}",
        "artifact.showShort": "Show source",
        "artifact.hideShort": "Hide source",
        "artifact.count": "Artifacts: {count}",
        "attention.title": "Needs your attention",
        "attention.question": "Agent question",
        "attention.blocker": "Blocker",
        "attention.task": "{id} — {title}",
        "attention.replyLabel": "Reply to {task}: {question}",
        "attention.send": "Send reply",
        "attention.sending": "Sending…",
        "attention.retry": "Retry delivery",
        "attention.check": "Check delivery",
        "attention.saved": "Saved reply:",
        "attention.unsent": "Unsent draft (copy to keep)",
        "attention.acknowledgment": "Acknowledgment:",
        "attention.in_progress": "Delivery in progress",
        "attention.failed": "Delivery failed before reaching the agent’s inbox",
        "attention.uncertain": "Delivery uncertain — the inbox could not be verified",
        "attention.delivered": "Delivered to the agent’s inbox (not a read receipt)",
        "attention.noReason": "No blocker reason recorded.",
        "chat.action": "Chat",
        "chat.open": "Open chat for {id}",
        "chat.pane": "Chat for {id}: {title}",
        "chat.close": "Close chat",
        "chat.back": "Back to board",
        "chat.session": "Conversation",
        "chat.sessionLatest": "Latest · {id}",
        "chat.sessionEarlier": "Earlier · {id}",
        "chat.loading": "Opening the task chat…",
        "chat.none": "This task has no linked chat yet.",
        "chat.error.unavailable": "Chat is not available in this DSH window.",
        "chat.error.failed": "The task chat could not be opened ({code}).",
        "chat.error.crashed": "The task chat stopped. Its session may have ended.",
        "chat.openInDsh": "Open in DSH",
        "chat.openFailed": "Could not open the session in DSH ({code}).",
        "chat.approveMerge": "Approve & Merge",
        "chat.approveMergeLabel": "Approve & Merge {id}",
        "chat.approveLabel": "Approve {id}",
        "chat.approvingLabel": "Approving… {id}",
        "chat.approveElsewhere": "Approve without merging is in the task details.",
        "chat.openTaskDetails": "Open task details",
        "connection.live": "Live",
        "connection.reconnecting": "Reconnecting…",
        "connection.offline": "Offline",
        "dropped.title": "Dropped milestones ({count})",
        "dropped.meta": "dropped {date}: {reason}",
        "dropped.dependency": "Depends on dropped {ids}",
        "error.milestone-dropped": "This task's milestone was dropped; restore the milestone first.",
        "error.reply-conflict": "A different reply was already saved.",
        "error.integration-confirmation-required": "The merge details changed. Review the confirmation again.",
        "error.integration-running": "Another task is being merged; wait for it to finish.",
        "error.not-integrable": "This task has no branch of its own to merge.",
        "error.integration-unavailable": "Merging is unavailable while the board shuts down.",
        "error.title": "The board could not load",
        "error.unknown": "Something went wrong ({code}).",
        "error.noProjects": "No roadmap project is known yet. Open a session inside a git repository with a ROADMAP.md, or add one through the roadmap agent tools.",
        "error.not-a-project": "This session’s directory is not inside a git repository with the roadmap on the base branch.",
        "error.unknown-project": "The project is no longer known to the board.",
        "error.missing-session": "This tab needs a Session to resolve its project.",
        "error.unknown-session": "The Host has no working directory for this Session.",
        "error.open-failed": "That session could not be opened; it may no longer exist.",
        "error.open-board-failed": "Could not open the full board.",
        "error.worktree-exists": "A worktree or branch for this task already exists.",
        "error.session-busy": "This session is running; try again when it is idle.",
        "error.session-archived": "This session is archived.",
        "error.start-unavailable": "Starting sessions is not available on this Host.",
        "error.start-failed": "Starting failed; any created worktree or session was kept.",
        "error.roadmap-invalid": "ROADMAP.md has problems; see the list above.",
        "error.unknown-task": "That task is not in the roadmap.",
        "error.already-claimed": "This task is already claimed.",
        "error.dependencies-open": "Dependencies are not done yet.",
        "error.session-has-claim": "That session already holds another claim.",
        "error.not-claim-holder": "Only the claimant can do this.",
        "error.invalid-transition": "This action is not allowed in the current state.",
        "error.missing-project": "No project selected.",
        "error.network": "The Host did not answer.",
        "error.request": "The request failed ({code}).",
        "error.load": "Could not load the board: {message}",
        "error.action": "Could not complete the action: {message}",
        "error.no-working-tree": "This project has no main working tree to open a session in.",
        "error.feedback-unavailable": "Feedback storage could not be reached; try again.",
        "error.roadmap-missing": "The roadmap on the base branch cannot be read right now; try again.",
        "error.feedback-conflict": "This item changed meanwhile and now shows its latest state. Your text is kept.",
        "error.invalid-feedback": "The Host rejected this input.",
        "error.unknown-feedback": "This feedback item no longer exists.",
        "error.unknown-milestone": "That milestone is not in the roadmap.",
        "error.unknown-artifact": "That artifact is not on this revision.",
        "error.invalid-artifact-id": "That artifact ID is not valid.",
        "error.stale-decision": "The decision changed since you loaded it. The latest one is shown; decide again if needed.",
        "error.decision-reason-required": "Requesting changes needs a reason.",
        "error.invalid-decision": "The decision was not accepted; check the reason.",
        "error.unknown-revision": "That revision is no longer known to the board.",
        "error.invalid-revision-id": "That revision ID is not valid.",
        "error.unavailable": "Storage on this Host is not available right now.",
        "error.invalid-model": "The model choice is not valid.",
        "error.model-unavailable": "That model is not available now; pick another.",
        "error.model-not-assigned": "The agent has no model yet.",
        "error.models-unavailable": "The DSH model list is not available.",
        "error.invalid-agent": "The agent is not valid.",
        "error.agent-invalid": "The agent file is invalid.",
        "error.agent-not-found": "The agent no longer exists.",
        "error.agent-conflict": "The file changed on disk or already exists; the board now shows the current file. Review it and try again.",
        "error.agents-unavailable": "Project agents are not available on this Host.",
        "error.link-conflict": "A link path is taken; nothing was changed.",
        "errors.title": "Roadmap problems",
        "errors.line": "line {line}",
        "event.claim": "claimed",
        "event.note": "noted",
        "event.submit": "submitted for review",
        "event.block": "blocked",
        "event.unblock": "unblocked",
        "event.integrate": "merge",
        "event.approve": "approved",
        "event.feedback": "sent feedback",
        "event.release": "released",
        "event.reopen": "reopened",
        "feedback.entry": "Feedback inbox",
        "feedback.pendingCount": "{count} pending",
        "feedback.title": "Feedback inbox — {id}",
        "feedback.hint": "Feedback on accepted work. It is not scheduled until you create or link a task.",
        "feedback.add": "Add feedback",
        "feedback.give": "Give feedback",
        "feedback.giveHint": "Report a bug, an addition or a change for this accepted task",
        "feedback.tabPending": "Pending ({count})",
        "feedback.tabHistory": "History ({count})",
        "feedback.emptyPending": "No pending feedback.",
        "feedback.emptyHistory": "No linked or closed feedback yet.",
        "feedback.loading": "Loading feedback…",
        "feedback.textLabel": "Feedback",
        "feedback.textPlaceholder": "What should change?",
        "feedback.sourceLabel": "Source task",
        "feedback.sourceNone": "None (the whole milestone)",
        "feedback.categoryLabel": "Category (optional)",
        "feedback.categoryNone": "No category",
        "feedback.category.bug": "Bug",
        "feedback.category.addition": "Addition",
        "feedback.category.change": "Change",
        "feedback.save": "Save feedback",
        "feedback.saving": "Saving…",
        "feedback.working": "Working…",
        "feedback.cancelForm": "Cancel",
        "feedback.status.pending": "Pending",
        "feedback.status.linked": "Linked",
        "feedback.status.closed": "Closed",
        "feedback.fromTask": "From {id}",
        "feedback.created": "added {time}",
        "feedback.convert": "Create follow-up",
        "feedback.link": "Link to task",
        "feedback.close": "Close",
        "feedback.linkLabel": "Existing task",
        "feedback.linkPick": "Pick a task…",
        "feedback.linkOption": "{id}: {title} ({status})",
        "feedback.linkSubmit": "Link task",
        "feedback.closeLabel": "Reason for closing",
        "feedback.closeSubmit": "Close item",
        "feedback.reason": "Reason:",
        "feedback.convertHint": "Prepares an ordinary todo task with no dependencies. Nothing is written to the repository: you publish it.",
        "feedback.convertTitle": "Task title (one line)",
        "feedback.convertCriteria": "Done when (one criterion per line)",
        "feedback.convertDestination": "Destination milestone",
        "feedback.convertSubmit": "Prepare task",
        "feedback.draftTitle": "Follow-up task {id} in {milestone}",
        "feedback.draftBase": "Prepared against base commit {commit}",
        "feedback.draftNoBase": "Prepared without a base commit",
        "feedback.draftSteps": "To publish: on a branch from {base}, add this block under milestone {milestone} in {path}, keep the marker line exactly as it is, and merge it into {base} through your normal Git process. Then press Check publication.",
        "feedback.copy": "Copy Markdown",
        "feedback.copied": "Copied.",
        "feedback.copyFailed": "Could not copy; select the text and copy it yourself.",
        "feedback.check": "Check publication",
        "feedback.checked": "Checked the base branch just now.",
        "feedback.regenerate": "Regenerate task id",
        "feedback.cancelDraft": "Cancel draft",
        "feedback.awaiting": "Not on {base} yet — waiting for publication.",
        "feedback.conflict": "Publication conflict ({kind})",
        "feedback.collision": "Task id {id} is already taken on {base}. If that task is this follow-up, add the marker line inside it and check again; otherwise regenerate a new id.",
        "feedback.marker": "Marker line:",
        "feedback.likelySame": "The task on {base} has the same title, so it is probably this follow-up: add the marker line inside it.",
        "feedback.publicationError": "Could not check publication ({code}); try again.",
        "feedback.linkedTo": "Linked to {id}",
        "feedback.targetGone": "Linked to {id}, which is no longer in the roadmap.",
        "feedback.targetUnknown": "Linked to {id} — status unknown while the roadmap cannot be read.",
        "feedback.unsent": "Unsent text (copy to keep)",
        "feedback.openSession": "Open an agent session with this feedback",
        "feedback.saveAndOpen": "Send and open session",
        "feedback.sessionOpen": "Open a session",
        "feedback.sessionChip": "Session {session}",
        "feedback.sessionOpened": "Opened session {session} with this feedback.",
        "feedback.sessionKickoffFailed": "Opened session {session}, but its first prompt was not delivered ({code}).",
        "feedback.sessionFailed": "Feedback saved; the session did not open.",
        "feedback.kind.collision": "Task id collision",
        "feedback.kind.duplicate-marker": "Duplicate marker",
        "feedback.kind.misplaced-marker": "Misplaced marker",
        "feedback.kind.duplicate-task": "Duplicate task id",
        "feedback.keptDrafts": "Unsent feedback drafts are kept for {milestones}; they come back when the roadmap can be read again.",
        "header.project": "Project",
        "header.untitled": "Untitled roadmap",
        "header.baseBranch": "Base branch {branch}",
        "header.commit": "Commit {commit}",
        "header.noCommit": "No base commit",
        "header.overall": "Overall progress",
        "header.milestones": "{done} of {total} tasks done",
        "header.settings": "Roadmap settings",
        "header.settingsTitle": "Roadmap settings",
        "header.settingsHint": "Where the board reads this project’s ROADMAP.md.",
        "header.baseBranchLabel": "Base branch",
        "header.roadmapPathLabel": "Roadmap path",
        "header.settingsSave": "Save",
        "header.settingsClose": "Close",
        "header.projectOption": "{repo} · {id}",
        "header.verifyCommandLabel": "Check command (runs before merging)",
        "input.badge": "Needs your input",
        "input.open": "{id} needs your input: open its chat",
        "input.noChat": "no chat yet — open the task",
        "input.noChatHere": "no linked chat yet",
        "integrate.confirmTitle": "Approve merges the branch",
        "integrate.rebaseAndMerge": "Rebase {branch} onto {base}, then merge it with a merge commit.",
        "integrate.confirmCheck": "Run the check if the rebase changes commits: {command}",
        "integrate.confirmNoCheck": "No check command is set (Settings); no check runs.",
        "integrate.confirmRemove": "Remove worktree {path}.",
        "integrate.confirmDelete": "Delete branch {branch}.",
        "integrate.confirmStop": "On a conflict or a failed check nothing is merged and nothing is removed.",
        "integrate.confirmApprove": "Approve and merge",
        "integrate.confirmMerge": "Merge",
        "integrate.cancel": "Cancel",
        "integrate.approveWithoutMerge": "Approve without merging",
        "integrate.merge": "Merge",
        "integrate.mergeHint": "This branch is not in {base} yet.",
        "integrate.started": "Merging started; the card shows the progress.",
        "integrate.running": "Merging: {step}…",
        "integrate.step.preflight": "checking",
        "integrate.step.rebase": "rebasing",
        "integrate.step.check": "running the check",
        "integrate.step.merge": "merging",
        "integrate.step.cleanup": "cleaning up",
        "integrate.outcome.merged": "Merged as {commit}",
        "integrate.outcome.conflict": "Conflict — not merged",
        "integrate.outcome.check-failed": "Check failed — not merged",
        "integrate.outcome.blocked": "Not merged",
        "integrate.mergeTitle": "Merge the branch",
        "kanban.subagents": "Subagent configuration",
        "kanban.subagentsClose": "Close",
        "kanban.subagentsUnsaved": "Save or cancel the open agent form before closing.",
        "kanban.panel": "Roadmap board",
        "kanban.openFull": "Open full board",
        "kanban.projectTools": "Project tools",
        "kanban.backToBoard": "Back to board",
        "kanban.jumpColumns": "Jump to a column",
        "kanban.column.locked": "Locked",
        "kanban.column.ready": "Ready",
        "kanban.column.running": "Running",
        "kanban.column.review": "Review",
        "kanban.column.done": "Done",
        "kanban.hint.locked": "Waiting for dependencies",
        "kanban.hint.ready": "Can start now",
        "kanban.hint.running": "Agent working or blocked",
        "kanban.hint.review": "Waiting for your review",
        "kanban.hint.done": "Approved",
        "kanban.columnLabel": "{name}, {count} tasks",
        "kanban.empty": "No tasks",
        "kanban.doneShow": "Show the Done column ({count})",
        "kanban.doneHide": "Collapse the Done column",
        "kanban.search": "Search tasks",
        "kanban.searchPlaceholder": "Search id or title… ( / )",
        "kanban.milestones": "Filter by milestone",
        "kanban.chipLabel": "{id} {title}, {done} of {total} done",
        "kanban.filtered": "Showing {shown} of {total} tasks",
        "kanban.clearFilters": "Clear filters",
        "kanban.filters": "Filters",
        "kanban.filtersActive": "Filters, {count} active",
        "kanban.noResults": "No tasks match these filters.",
        "kanban.progress": "{done}/{total} done · {percent}%",
        "kanban.segments": "Tasks by column: {summary}",
        "kanban.cardLabel": "{id}: {title} ({column})",
        "kanban.cardLabelInput": "{id}: {title} ({column}, needs your input)",
        "kanban.flag.questions": "{count} open questions",
        "kanban.flag.revisions": "{count} awaiting decision",
        "kanban.flag.blocked": "Blocked",
        "kanban.flag.waiting": "Waiting for {ids}",
        "kanban.flag.more": "+{count}",
        "kanban.review": "Review",
        "kanban.drawer": "Task {id}: {title}",
        "kanban.close": "Close task details",
        "kanban.attentionQuestions": "{count} open questions",
        "kanban.attentionBlockers": "{count} blocked",
        "master.open": "Master agent",
        "master.title": "Master · {project}",
        "master.pane": "Master agent chat · {project}",
        "master.loading": "Opening the Master…",
        "master.none": "No Master conversation yet.",
        "master.newConversation": "New conversation",
        "master.modelDefault": "DSH default",
        "master.modelPending": "applies after New conversation",
        "master.modelPendingRow": "The running Master keeps its model until New conversation.",
        "master.unavailable": "The Master session is unavailable: {reason}",
        "master.startNew": "Start new",
        "master.error.failed": "The Master chat could not be opened ({code}).",
        "master.error.crashed": "The Master chat stopped. Its session may have ended.",
        "master.pending": "{count} proposal(s) waiting for you",
        "master.history": "Earlier proposals ({count})",
        "master.confirm": "Confirm",
        "master.reject": "Reject",
        "master.cancel": "Cancel",
        "master.rejectReason": "Reason (optional)",
        "master.warnings": "Warnings",
        "master.diff": "Proposed change",
        "master.commit": "Committed as {commit}",
        "master.builtin": "built-in",
        "master.builtinHint": "The Master agent of this board. Only its model can be changed.",
        "master.state.pending": "Waiting for you",
        "master.state.applied": "Applied",
        "master.state.rejected": "Rejected",
        "master.state.stale": "Stale",
        "master.closedList": "Earlier proposals",
        "master.kind.milestone-add": "Add milestone",
        "master.kind.milestone-drop": "Drop milestone",
        "master.kind.milestone-restore": "Restore milestone",
        "master.kind.agent-upsert": "Create or edit agent",
        "master.kind.agent-remove": "Remove agent",
        "master.kind.model-map": "Change model",
        "error.not-master": "Only this project's Master session can do that.",
        "error.invalid-master-model": "That is not a valid model selection for the Master.",
        "error.master-model-unavailable": "That model is not available now; pick another.",
        "error.master-unavailable": "The Master agent is not available on this DSH yet.",
        "error.master-session-unavailable": "The Master session could not be set up; archive it in DSH and try again.",
        "error.proposal-invalid": "The proposal is not valid.",
        "error.proposal-stale": "The board changed since this was proposed, so nothing was applied. Ask the Master to redraft it.",
        "error.proposal-closed": "This proposal was already applied, rejected or marked stale.",
        "error.unknown-proposal": "This proposal no longer exists.",
        "error.base-busy": "The main checkout is busy (uncommitted changes, a merge or rebase, or another commit). Nothing was applied; try again when it is clean.",
        "milestones.empty": "No milestones in ROADMAP.md yet.",
        "milestones.expand": "Expand milestone {id}",
        "milestones.collapse": "Collapse milestone {id}",
        "milestones.progress": "{done} of {total} done",
        "milestones.tasks": "{count} tasks",
        "milestones.noTasks": "No tasks in this milestone.",
        "qa.sectionShow": "QA reports ({count})",
        "qa.sectionHide": "Hide QA reports ({count})",
        "qa.listLabel": "QA reports, newest first",
        "qa.verdict.pass": "Passed",
        "qa.verdict.fail": "Failed",
        "qa.verdict.incomplete": "Incomplete",
        "qa.result.pass": "Pass",
        "qa.result.fail": "Fail",
        "qa.result.not-checked": "Not checked",
        "qa.latest": "Latest",
        "qa.supersededBy": "Superseded by {commit}",
        "qa.supersededByBuild": "Superseded by {commit} ({build})",
        "qa.commit": "Commit {commit}",
        "qa.build": "Build {build}",
        "qa.branch": "Branch {branch}",
        "qa.reportId": "QA report ID",
        "qa.author": "by {author}",
        "qa.resultsLabel": "Results on commit {commit}",
        "qa.kind.text": "Text",
        "qa.kind.image": "Image",
        "qa.evidenceOpen": "Open evidence: {title}",
        "qa.evidenceClose": "Close evidence: {title}",
        "qa.evidenceFrom": "Evidence from report {id} · commit {commit}",
        "qa.evidenceFromBuild": "Evidence from report {id} · commit {commit} · build {build}",
        "qa.evidenceSuperseded": "Superseded — this is not the latest report. The latest is on {commit}.",
        "qa.evidenceCurrent": "From the latest report.",
        "qa.evidenceLoading": "Loading evidence…",
        "qa.imageAlt": "{title} (capture from commit {commit})",
        "error.unknown-evidence": "That evidence was not found.",
        "error.invalid-evidence-id": "That evidence ID is not valid.",
        "error.invalid-qa-report": "The QA report is not valid.",
        "error.unknown-commit": "That commit is not in this repository.",
        "error.invalid-qa-report-id": "That QA report ID is not valid.",
        "error.unknown-qa-report": "That QA report was not found.",
        "removed.title": "Removed tasks",
        "removed.hint": "Tasks the ledger still tracks but ROADMAP.md no longer lists.",
        "removed.release": "Release task {id}",
        "review.summary": "Summary from the agent",
        "review.approve": "Approve",
        "review.approving": "Approving…",
        "review.approved": "Approved",
        "review.feedbackLabel": "Feedback for the agent",
        "review.feedbackSend": "Send feedback",
        "review.feedbackSending": "Sending…",
        "review.feedbackSent": "Feedback sent",
        "review.empty": "Write what needs to change.",
        "revision.sectionShow": "Spec & plan revisions ({count}, {waiting} awaiting decision)",
        "revision.sectionHide": "Hide spec & plan revisions ({count}, {waiting} awaiting decision)",
        "revision.type.spec": "Spec",
        "revision.type.plan": "Plan",
        "revision.label": "{type} v{version}",
        "revision.status.undecided": "Undecided",
        "revision.status.approve": "Approved",
        "revision.status.request-changes": "Changes requested",
        "revision.show": "Show {label}",
        "revision.hide": "Hide {label}",
        "revision.showShort": "Show",
        "revision.hideShort": "Hide",
        "revision.id": "Revision ID",
        "revision.author": "by {author}",
        "revision.loading": "Loading…",
        "revision.history": "Decisions",
        "revision.noDecision": "No decision yet.",
        "revision.noReason": "No reason given.",
        "revision.reasonHint": "Reason: required to request changes, optional to approve",
        "revision.reasonLabel": "Reason for {label}",
        "revision.approve": "Approve {label}",
        "revision.requestChanges": "Request changes to {label}",
        "revision.deciding": "Saving…",
        "revision.decided.approve": "Approved {label}.",
        "revision.decided.request-changes": "Requested changes to {label}.",
        "revision.compare.from": "From",
        "revision.compare.to": "To",
        "revision.compare.show": "Compare",
        "revision.compare.hide": "Hide comparison",
        "revision.compare.same": "Pick two different revisions to compare.",
        "revision.diffSummary": "{added} lines added, {removed} lines removed",
        "revision.diffSame": "No changes between these revisions.",
        "revision.diffTooLarge": "These revisions are too large to compare line by line here.",
        "revision.diffLabel": "Changes from {from} to {to}",
        "revision.diff.add": "added",
        "revision.diff.del": "removed",
        "revision.diff.same": "unchanged",
        "revisionFeedback.section": "Feedback",
        "revisionFeedback.none": "No feedback on this revision yet.",
        "revisionFeedback.listLabel": "Feedback on {label}",
        "revisionFeedback.count": "Feedback: {count}",
        "revisionFeedback.about": "On {title}",
        "revisionFeedback.target": "About",
        "revisionFeedback.targetRevision": "This revision ({label})",
        "revisionFeedback.label": "Feedback on {label}",
        "revisionFeedback.placeholder": "Feedback stays on this revision",
        "revisionFeedback.send": "Send feedback on {label}",
        "revisionFeedback.sending": "Sending…",
        "revisionFeedback.sent": "Feedback saved on {label}.",
        "status.todo": "To do",
        "status.in_progress": "In progress",
        "status.blocked": "Blocked",
        "status.review": "In review",
        "status.done": "Done",
        "status.dropped": "Dropped",
        "tab.title": "Roadmap",
        "tab.guide": "Roadmap board",
        "tab.guideDescription": "Milestones, tasks, claims, and review of this project’s ROADMAP.md",
        "task.updated": "updated {time}",
        "task.branch": "Branch {branch}",
        "task.worktree": "Worktree {path}",
        "task.noBranch": "No branch recorded",
        "task.claimant": "Claimed by {id}",
        "task.claimantOpen": "Open session {id}",
        "task.depends": "Depends on",
        "task.blocks": "Blocks",
        "task.doneWhen": "Done when",
        "task.descriptionShow": "Show description",
        "task.descriptionHide": "Hide description",
        "task.timelineShow": "Show timeline ({count})",
        "task.timelineHide": "Hide timeline ({count})",
        "task.actions": "Actions for {id}",
        "task.release": "Release",
        "task.reopen": "Reopen",
        "task.notes": "Notes",
        "task.start": "Start",
        "task.startHint": "New session in a new worktree, task claimed",
        "task.starting": "Starting…",
        "task.claimHere": "Claim here",
        "task.claimHereHint": "Claim in this session and start the agent",
        "task.claimHereHasClaim": "This session already holds {id}",
        "task.started": "{id} started in session {session}",
        "task.kickoffFailed": "Claimed, but the kickoff message was not delivered ({code})",
        "time.now": "just now",
        "time.minutes": "{count}m ago",
        "time.hours": "{count}h ago",
        "time.days": "{count}d ago",
        "time.date": "{date}",
        "timeline.title": "Project timeline",
        "timeline.empty": "Nothing has happened yet.",
        "timeline.filter": "Filter by milestone",
        "timeline.all": "All milestones",
        "timeline.count": "{count} events",
        "timeline.show": "Show timeline ({count})",
        "timeline.hide": "Hide timeline ({count})",
      }
    }

    /** Vietnamese copy: the `roadmapBoard` namespace (generated from locale/src/vi/*.json; edit those, then npm run build). */
    function viDict() {
      return {
        "loading": "Đang tải bảng…",
        "retry": "Thử lại",
        "reload": "Tải lại",
        "reloading": "Đang tải lại…",
        "refresh": "Làm mới danh sách dự án",
        "activity.title": "Tác tử",
        "activity.working": "đang chạy",
        "activity.idle": "rảnh",
        "activity.preset": "preset: {preset}",
        "activity.open": "Mở phiên {name}",
        "actor.agent": "Agent",
        "actor.human": "Người dùng",
        "actor.system": "Hệ thống",
        "agents.title": "Tác tử của dự án",
        "agents.count": "{count} tác tử",
        "agents.hint": "Tác tử nằm trong .agent/agents của working tree chính. Trong mỗi task, agent chính giao việc cho chúng.",
        "agents.loading": "Đang tải tác tử…",
        "agents.empty": "Chưa có tác tử nào. Thêm bằng nút Tác tử mới.",
        "agents.new": "Tác tử mới",
        "agents.edit": "Sửa",
        "agents.remove": "Xoá",
        "agents.removeConfirm": "Xoá file",
        "agents.removeCancel": "Giữ lại",
        "agents.invalid": "File không hợp lệ: {reason}",
        "agents.reason": "Lý do: {reason}",
        "agents.model.label": "Model cho {name}",
        "agents.model.loading": "Đang tải danh sách model…",
        "agents.model.saving": "Đang lưu model…",
        "agents.model.none": "Chưa gán",
        "agents.model.default": "Mặc định của DSH ({model})",
        "agents.model.defaultMissing": "Mặc định của DSH (chưa đặt)",
        "agents.model.unlisted": "{model} (không khả dụng)",
        "agents.status.ready": "sẵn sàng",
        "agents.status.not-assigned": "chưa gán model — chưa nhận việc được",
        "agents.status.model-unavailable": "model không khả dụng",
        "agents.status.invalid": "không hợp lệ",
        "agents.form.newTitle": "Tác tử mới",
        "agents.form.editTitle": "Sửa {name}",
        "agents.form.name": "Tên (a-z, 0-9, -)",
        "agents.form.description": "Mục đích — khi nào agent chính nên dùng",
        "agents.form.body": "Hướng dẫn",
        "agents.form.save": "Lưu",
        "agents.form.cancel": "Huỷ",
        "agents.links.title": "Codex và Claude Code",
        "agents.links.preview": "Liên kết cho Codex và Claude Code",
        "agents.links.apply": "Tạo liên kết",
        "agents.links.state.missing": "sẽ được tạo",
        "agents.links.state.linked": "đã liên kết",
        "agents.links.state.conflict": "xung đột: {detail}",
        "artifact.section": "Bản thiết kế",
        "artifact.none": "Bản sửa đổi này chưa có bản thiết kế.",
        "artifact.listLabel": "Bản thiết kế của {label}",
        "artifact.kind.html": "Mockup HTML",
        "artifact.kind.mermaid": "Sơ đồ Mermaid",
        "artifact.id": "Mã bản thiết kế",
        "artifact.showSource": "Xem mã nguồn của {title}",
        "artifact.hideSource": "Ẩn mã nguồn của {title}",
        "artifact.showShort": "Xem mã nguồn",
        "artifact.hideShort": "Ẩn mã nguồn",
        "artifact.count": "Bản thiết kế: {count}",
        "attention.title": "Cần bạn xử lý",
        "attention.question": "Câu hỏi của tác nhân",
        "attention.blocker": "Vướng mắc",
        "attention.task": "{id} — {title}",
        "attention.replyLabel": "Trả lời câu hỏi về {task}: {question}",
        "attention.send": "Gửi câu trả lời",
        "attention.sending": "Đang gửi…",
        "attention.retry": "Thử gửi lại",
        "attention.check": "Kiểm tra việc gửi",
        "attention.saved": "Câu trả lời đã lưu:",
        "attention.unsent": "Bản nháp chưa gửi (sao chép để giữ lại)",
        "attention.acknowledgment": "Phản hồi xác nhận:",
        "attention.in_progress": "Đang chuyển câu trả lời",
        "attention.failed": "Không gửi được đến hộp thư của tác nhân",
        "attention.uncertain": "Chưa rõ đã gửi hay chưa — không xác minh được hộp thư",
        "attention.delivered": "Đã gửi đến hộp thư của tác nhân (chưa xác nhận đã đọc)",
        "attention.noReason": "Chưa ghi lý do bị chặn.",
        "chat.action": "Trò chuyện",
        "chat.open": "Mở trò chuyện của {id}",
        "chat.pane": "Trò chuyện của {id}: {title}",
        "chat.close": "Đóng trò chuyện",
        "chat.back": "Quay lại bảng",
        "chat.session": "Cuộc trò chuyện",
        "chat.sessionLatest": "Mới nhất · {id}",
        "chat.sessionEarlier": "Trước đó · {id}",
        "chat.loading": "Đang mở trò chuyện của nhiệm vụ…",
        "chat.none": "Nhiệm vụ này chưa có trò chuyện liên kết.",
        "chat.error.unavailable": "Trò chuyện không khả dụng trong cửa sổ DSH này.",
        "chat.error.failed": "Không mở được trò chuyện của nhiệm vụ ({code}).",
        "chat.error.crashed": "Trò chuyện của nhiệm vụ đã dừng. Phiên có thể đã kết thúc.",
        "chat.openInDsh": "Mở trong DSH",
        "chat.openFailed": "Không mở được phiên trong DSH ({code}).",
        "chat.approveMerge": "Duyệt & Merge",
        "chat.approveMergeLabel": "Duyệt & Merge {id}",
        "chat.approveLabel": "Duyệt {id}",
        "chat.approvingLabel": "Đang duyệt… {id}",
        "chat.approveElsewhere": "Phê duyệt mà không hợp nhất có trong chi tiết nhiệm vụ.",
        "chat.openTaskDetails": "Mở chi tiết nhiệm vụ",
        "connection.live": "Trực tiếp",
        "connection.reconnecting": "Đang kết nối lại…",
        "connection.offline": "Mất kết nối",
        "dropped.title": "Milestone đã bỏ ({count})",
        "dropped.meta": "bỏ ngày {date}: {reason}",
        "dropped.dependency": "Phụ thuộc task đã bỏ {ids}",
        "error.milestone-dropped": "Milestone của task này đã bị bỏ; hãy khôi phục milestone trước.",
        "error.reply-conflict": "Một câu trả lời khác đã được lưu.",
        "error.integration-confirmation-required": "Thông tin merge đã thay đổi. Hãy xem lại bước xác nhận.",
        "error.integration-running": "Đang merge một task khác; hãy chờ xong.",
        "error.not-integrable": "Task này không có branch riêng để merge.",
        "error.integration-unavailable": "Không thể merge khi bảng đang tắt.",
        "error.title": "Chưa tải được bảng",
        "error.unknown": "Đã xảy ra lỗi ({code}).",
        "error.noProjects": "Chưa biết dự án lộ trình nào. Hãy mở phiên trong một kho git có ROADMAP.md, hoặc thêm dự án qua các công cụ lộ trình của agent.",
        "error.not-a-project": "Thư mục của phiên này không nằm trong kho git có lộ trình trên nhánh gốc.",
        "error.unknown-project": "Bảng không còn biết dự án này.",
        "error.missing-session": "Thẻ này cần một phiên để xác định dự án.",
        "error.unknown-session": "Host không có thư mục làm việc cho phiên này.",
        "error.open-failed": "Không mở được phiên này; có thể phiên đã không còn.",
        "error.open-board-failed": "Không thể mở bảng đầy đủ.",
        "error.worktree-exists": "Worktree hoặc nhánh cho nhiệm vụ này đã tồn tại.",
        "error.session-busy": "Phiên này đang chạy; thử lại khi phiên rảnh.",
        "error.session-archived": "Phiên này đã được lưu trữ.",
        "error.start-unavailable": "Host này không hỗ trợ bắt đầu phiên.",
        "error.start-failed": "Bắt đầu thất bại; worktree hoặc phiên đã tạo vẫn được giữ.",
        "error.missing-project": "Chưa chọn dự án.",
        "error.roadmap-invalid": "ROADMAP.md có lỗi; xem danh sách phía trên.",
        "error.unknown-task": "Nhiệm vụ này không có trong lộ trình.",
        "error.already-claimed": "Nhiệm vụ này đã có người nhận.",
        "error.dependencies-open": "Các nhiệm vụ phụ thuộc chưa xong.",
        "error.session-has-claim": "Phiên đó đang giữ một lượt nhận việc khác.",
        "error.not-claim-holder": "Chỉ người nhận việc mới được làm thao tác này.",
        "error.invalid-transition": "Không được phép thao tác này ở trạng thái hiện tại.",
        "error.network": "Host không phản hồi.",
        "error.request": "Yêu cầu thất bại ({code}).",
        "error.load": "Không tải được bảng: {message}",
        "error.action": "Không hoàn tất được thao tác: {message}",
        "error.no-working-tree": "Dự án này không có cây làm việc chính để mở phiên.",
        "error.feedback-unavailable": "Không kết nối được kho lưu phản hồi; hãy thử lại.",
        "error.roadmap-missing": "Hiện không đọc được lộ trình trên nhánh gốc; hãy thử lại.",
        "error.feedback-conflict": "Mục này vừa thay đổi và đang hiển thị trạng thái mới nhất. Nội dung bạn nhập vẫn được giữ.",
        "error.invalid-feedback": "Host từ chối dữ liệu này.",
        "error.unknown-feedback": "Mục phản hồi này không còn tồn tại.",
        "error.unknown-milestone": "Cột mốc đó không có trong lộ trình.",
        "error.unknown-artifact": "Bản thiết kế này không thuộc bản sửa đổi này.",
        "error.invalid-artifact-id": "Mã bản thiết kế không hợp lệ.",
        "error.stale-decision": "Quyết định đã thay đổi kể từ khi bạn tải. Quyết định mới nhất đang được hiển thị; hãy quyết định lại nếu cần.",
        "error.decision-reason-required": "Yêu cầu sửa cần có lý do.",
        "error.invalid-decision": "Quyết định không được chấp nhận; hãy kiểm tra lý do.",
        "error.unknown-revision": "Bảng không còn biết bản sửa đổi này.",
        "error.invalid-revision-id": "Mã bản sửa đổi không hợp lệ.",
        "error.unavailable": "Nơi lưu trữ trên Host này hiện không dùng được.",
        "error.invalid-model": "Lựa chọn model không hợp lệ.",
        "error.model-unavailable": "Model này hiện không khả dụng; hãy chọn model khác.",
        "error.model-not-assigned": "Tác tử chưa được gán model.",
        "error.models-unavailable": "Không đọc được danh sách model của DSH.",
        "error.invalid-agent": "Tác tử không hợp lệ.",
        "error.agent-invalid": "File tác tử không hợp lệ.",
        "error.agent-not-found": "Tác tử không còn tồn tại.",
        "error.agent-conflict": "File đã đổi trên đĩa hoặc đã tồn tại; bảng đang hiển thị file hiện tại. Hãy xem lại rồi thử lại.",
        "error.agents-unavailable": "Host này chưa hỗ trợ tác tử của dự án.",
        "error.link-conflict": "Đường dẫn liên kết đã bị chiếm; không thay đổi gì.",
        "errors.title": "Lỗi lộ trình",
        "errors.line": "dòng {line}",
        "event.claim": "đã nhận việc",
        "event.note": "ghi chú",
        "event.submit": "đã gửi duyệt",
        "event.block": "đã chặn",
        "event.unblock": "đã bỏ chặn",
        "event.integrate": "merge",
        "event.approve": "đã duyệt",
        "event.feedback": "đã gửi phản hồi",
        "event.release": "đã thu hồi",
        "event.reopen": "đã mở lại",
        "feedback.entry": "Hộp phản hồi",
        "feedback.pendingCount": "{count} đang chờ",
        "feedback.title": "Hộp phản hồi — {id}",
        "feedback.hint": "Phản hồi về phần việc đã nghiệm thu. Chưa thành việc cần làm cho đến khi bạn tạo hoặc liên kết một nhiệm vụ.",
        "feedback.add": "Thêm phản hồi",
        "feedback.give": "Gửi phản hồi",
        "feedback.giveHint": "Báo lỗi, bổ sung hoặc thay đổi cho nhiệm vụ đã nghiệm thu này",
        "feedback.tabPending": "Đang chờ ({count})",
        "feedback.tabHistory": "Lịch sử ({count})",
        "feedback.emptyPending": "Không có phản hồi đang chờ.",
        "feedback.emptyHistory": "Chưa có phản hồi nào đã liên kết hoặc đã đóng.",
        "feedback.loading": "Đang tải phản hồi…",
        "feedback.textLabel": "Phản hồi",
        "feedback.textPlaceholder": "Cần thay đổi gì?",
        "feedback.sourceLabel": "Nhiệm vụ nguồn",
        "feedback.sourceNone": "Không có (cả cột mốc)",
        "feedback.categoryLabel": "Loại (không bắt buộc)",
        "feedback.categoryNone": "Không phân loại",
        "feedback.category.bug": "Lỗi",
        "feedback.category.addition": "Bổ sung",
        "feedback.category.change": "Thay đổi",
        "feedback.save": "Lưu phản hồi",
        "feedback.saving": "Đang lưu…",
        "feedback.working": "Đang xử lý…",
        "feedback.cancelForm": "Hủy",
        "feedback.status.pending": "Đang chờ",
        "feedback.status.linked": "Đã liên kết",
        "feedback.status.closed": "Đã đóng",
        "feedback.fromTask": "Từ {id}",
        "feedback.created": "thêm {time}",
        "feedback.convert": "Tạo nhiệm vụ tiếp theo",
        "feedback.link": "Liên kết nhiệm vụ",
        "feedback.close": "Đóng",
        "feedback.linkLabel": "Nhiệm vụ có sẵn",
        "feedback.linkPick": "Chọn một nhiệm vụ…",
        "feedback.linkOption": "{id}: {title} ({status})",
        "feedback.linkSubmit": "Liên kết",
        "feedback.closeLabel": "Lý do đóng",
        "feedback.closeSubmit": "Đóng mục này",
        "feedback.reason": "Lý do:",
        "feedback.convertHint": "Chuẩn bị một nhiệm vụ cần làm bình thường, không có phụ thuộc. Không ghi gì vào kho mã: bạn tự công bố nó.",
        "feedback.convertTitle": "Tên nhiệm vụ (một dòng)",
        "feedback.convertCriteria": "Hoàn thành khi (mỗi dòng một tiêu chí)",
        "feedback.convertDestination": "Cột mốc đích",
        "feedback.convertSubmit": "Chuẩn bị nhiệm vụ",
        "feedback.draftTitle": "Nhiệm vụ tiếp theo {id} trong {milestone}",
        "feedback.draftBase": "Chuẩn bị trên commit gốc {commit}",
        "feedback.draftNoBase": "Chuẩn bị khi chưa có commit gốc",
        "feedback.draftSteps": "Để công bố: trên một nhánh tách từ {base}, thêm khối này dưới cột mốc {milestone} trong {path}, giữ nguyên dòng đánh dấu, rồi gộp vào {base} theo quy trình Git thông thường. Sau đó bấm Kiểm tra công bố.",
        "feedback.copy": "Sao chép Markdown",
        "feedback.copied": "Đã sao chép.",
        "feedback.copyFailed": "Không sao chép được; hãy tự chọn và sao chép văn bản.",
        "feedback.check": "Kiểm tra công bố",
        "feedback.checked": "Vừa kiểm tra nhánh gốc.",
        "feedback.regenerate": "Tạo lại mã nhiệm vụ",
        "feedback.cancelDraft": "Hủy bản nháp",
        "feedback.awaiting": "Chưa có trên {base} — đang chờ công bố.",
        "feedback.conflict": "Xung đột khi công bố ({kind})",
        "feedback.collision": "Mã nhiệm vụ {id} đã được dùng trên {base}. Nếu đó chính là nhiệm vụ này, hãy thêm dòng đánh dấu vào bên trong rồi kiểm tra lại; nếu không, hãy tạo lại mã mới.",
        "feedback.marker": "Dòng đánh dấu:",
        "feedback.likelySame": "Nhiệm vụ trên {base} có cùng tên, nên nhiều khả năng chính là nhiệm vụ này: hãy thêm dòng đánh dấu vào bên trong nó.",
        "feedback.publicationError": "Không kiểm tra được việc công bố ({code}); hãy thử lại.",
        "feedback.linkedTo": "Đã liên kết với {id}",
        "feedback.targetGone": "Đã liên kết với {id}, nhưng nhiệm vụ này không còn trong lộ trình.",
        "feedback.targetUnknown": "Đã liên kết với {id} — chưa rõ trạng thái vì hiện không đọc được lộ trình.",
        "feedback.unsent": "Nội dung chưa gửi (sao chép để giữ lại)",
        "feedback.openSession": "Mở một phiên agent với phản hồi này",
        "feedback.saveAndOpen": "Gửi và mở phiên",
        "feedback.sessionOpen": "Mở phiên",
        "feedback.sessionChip": "Phiên {session}",
        "feedback.sessionOpened": "Đã mở phiên {session} với phản hồi này.",
        "feedback.sessionKickoffFailed": "Đã mở phiên {session}, nhưng chưa gửi được lời nhắc đầu tiên ({code}).",
        "feedback.sessionFailed": "Đã lưu phản hồi; phiên chưa mở được.",
        "feedback.kind.collision": "Trùng mã nhiệm vụ",
        "feedback.kind.duplicate-marker": "Dòng đánh dấu bị trùng",
        "feedback.kind.misplaced-marker": "Dòng đánh dấu sai chỗ",
        "feedback.kind.duplicate-task": "Mã nhiệm vụ bị trùng",
        "feedback.keptDrafts": "Bản nháp phản hồi chưa gửi của {milestones} vẫn được giữ; chúng sẽ hiện lại khi đọc được lộ trình.",
        "header.project": "Dự án",
        "header.untitled": "Lộ trình chưa có tên",
        "header.baseBranch": "Nhánh gốc {branch}",
        "header.commit": "Commit {commit}",
        "header.noCommit": "Chưa có commit gốc",
        "header.overall": "Tiến độ tổng",
        "header.milestones": "{done}/{total} nhiệm vụ đã xong",
        "header.settings": "Cài đặt lộ trình",
        "header.settingsTitle": "Cài đặt lộ trình",
        "header.settingsHint": "Nơi bảng đọc ROADMAP.md của dự án này.",
        "header.baseBranchLabel": "Nhánh gốc",
        "header.roadmapPathLabel": "Đường dẫn lộ trình",
        "header.settingsSave": "Lưu",
        "header.settingsClose": "Đóng",
        "header.projectOption": "{repo} · {id}",
        "header.verifyCommandLabel": "Lệnh kiểm tra (chạy trước khi merge)",
        "input.badge": "Cần bạn phản hồi",
        "input.open": "{id} cần bạn phản hồi: mở trò chuyện của nhiệm vụ",
        "input.noChat": "chưa có trò chuyện — mở nhiệm vụ",
        "input.noChatHere": "chưa có trò chuyện liên kết",
        "integrate.confirmTitle": "Duyệt sẽ merge branch",
        "integrate.rebaseAndMerge": "Rebase {branch} lên {base}, rồi merge bằng một merge commit.",
        "integrate.confirmCheck": "Chạy lệnh kiểm tra nếu rebase đổi commit: {command}",
        "integrate.confirmNoCheck": "Chưa đặt lệnh kiểm tra (Cài đặt); bỏ qua bước kiểm tra.",
        "integrate.confirmRemove": "Xoá worktree {path}.",
        "integrate.confirmDelete": "Xoá branch {branch}.",
        "integrate.confirmStop": "Nếu conflict hoặc kiểm tra lỗi thì không merge và không xoá gì.",
        "integrate.confirmApprove": "Duyệt và merge",
        "integrate.confirmMerge": "Merge",
        "integrate.cancel": "Huỷ",
        "integrate.approveWithoutMerge": "Phê duyệt mà không hợp nhất",
        "integrate.merge": "Merge",
        "integrate.mergeHint": "Branch này chưa vào {base}.",
        "integrate.started": "Đã bắt đầu merge; tiến độ hiện trên card.",
        "integrate.running": "Đang merge: {step}…",
        "integrate.step.preflight": "kiểm tra điều kiện",
        "integrate.step.rebase": "rebase",
        "integrate.step.check": "chạy lệnh kiểm tra",
        "integrate.step.merge": "merge",
        "integrate.step.cleanup": "dọn dẹp",
        "integrate.outcome.merged": "Đã merge: {commit}",
        "integrate.outcome.conflict": "Conflict — chưa merge",
        "integrate.outcome.check-failed": "Kiểm tra lỗi — chưa merge",
        "integrate.outcome.blocked": "Chưa merge",
        "integrate.mergeTitle": "Merge branch",
        "kanban.subagents": "Cấu hình tác tử phụ",
        "kanban.subagentsClose": "Đóng",
        "kanban.subagentsUnsaved": "Hãy lưu hoặc hủy biểu mẫu tác tử đang mở trước khi đóng.",
        "kanban.panel": "Bảng lộ trình",
        "kanban.openFull": "Mở bảng đầy đủ",
        "kanban.projectTools": "Công cụ dự án",
        "kanban.backToBoard": "Quay lại bảng",
        "kanban.jumpColumns": "Chuyển đến cột",
        "kanban.column.locked": "Bị khóa",
        "kanban.column.ready": "Sẵn sàng",
        "kanban.column.running": "Đang chạy",
        "kanban.column.review": "Chờ duyệt",
        "kanban.column.done": "Xong",
        "kanban.hint.locked": "Chờ phụ thuộc",
        "kanban.hint.ready": "Bắt đầu được ngay",
        "kanban.hint.running": "Agent đang làm hoặc bị chặn",
        "kanban.hint.review": "Chờ bạn duyệt",
        "kanban.hint.done": "Đã duyệt",
        "kanban.columnLabel": "{name}, {count} nhiệm vụ",
        "kanban.empty": "Không có nhiệm vụ",
        "kanban.doneShow": "Hiện cột Xong ({count})",
        "kanban.doneHide": "Thu gọn cột Xong",
        "kanban.search": "Tìm nhiệm vụ",
        "kanban.searchPlaceholder": "Tìm mã hoặc tiêu đề… ( / )",
        "kanban.milestones": "Lọc theo cột mốc",
        "kanban.chipLabel": "{id} {title}, đã xong {done}/{total}",
        "kanban.filtered": "Đang hiện {shown}/{total} nhiệm vụ",
        "kanban.clearFilters": "Xóa bộ lọc",
        "kanban.filters": "Bộ lọc",
        "kanban.filtersActive": "Bộ lọc, {count} đang bật",
        "kanban.noResults": "Không có nhiệm vụ nào khớp bộ lọc.",
        "kanban.progress": "{done}/{total} đã xong · {percent}%",
        "kanban.segments": "Nhiệm vụ theo cột: {summary}",
        "kanban.cardLabel": "{id}: {title} ({column})",
        "kanban.cardLabelInput": "{id}: {title} ({column}, cần bạn phản hồi)",
        "kanban.flag.questions": "{count} câu hỏi chưa trả lời",
        "kanban.flag.revisions": "{count} chờ quyết định",
        "kanban.flag.blocked": "Bị chặn",
        "kanban.flag.waiting": "Chờ {ids}",
        "kanban.flag.more": "+{count}",
        "kanban.review": "Duyệt",
        "kanban.drawer": "Nhiệm vụ {id}: {title}",
        "kanban.close": "Đóng chi tiết nhiệm vụ",
        "kanban.attentionQuestions": "{count} câu hỏi chưa trả lời",
        "kanban.attentionBlockers": "{count} bị chặn",
        "master.open": "Master agent",
        "master.title": "Master · {project}",
        "master.pane": "Trò chuyện với Master agent · {project}",
        "master.loading": "Đang mở Master…",
        "master.none": "Chưa có cuộc trò chuyện Master.",
        "master.newConversation": "Cuộc trò chuyện mới",
        "master.modelDefault": "Mặc định của DSH",
        "master.modelPending": "áp dụng sau Cuộc trò chuyện mới",
        "master.modelPendingRow": "Master đang chạy giữ mô hình cũ cho đến Cuộc trò chuyện mới.",
        "master.unavailable": "Phiên Master không khả dụng: {reason}",
        "master.startNew": "Bắt đầu mới",
        "master.error.failed": "Không mở được cuộc trò chuyện Master ({code}).",
        "master.error.crashed": "Cuộc trò chuyện Master đã dừng. Phiên của nó có thể đã kết thúc.",
        "master.pending": "{count} đề xuất đang chờ bạn",
        "master.history": "Đề xuất trước ({count})",
        "master.confirm": "Xác nhận",
        "master.reject": "Từ chối",
        "master.cancel": "Huỷ",
        "master.rejectReason": "Lý do (không bắt buộc)",
        "master.warnings": "Cảnh báo",
        "master.diff": "Thay đổi đề xuất",
        "master.commit": "Đã commit {commit}",
        "master.builtin": "tích hợp sẵn",
        "master.builtinHint": "Master agent của bảng này. Chỉ có thể đổi mô hình của nó.",
        "master.state.pending": "Đang chờ bạn",
        "master.state.applied": "Đã áp dụng",
        "master.state.rejected": "Đã từ chối",
        "master.state.stale": "Hết hiệu lực",
        "master.closedList": "Đề xuất trước",
        "master.kind.milestone-add": "Thêm milestone",
        "master.kind.milestone-drop": "Bỏ milestone",
        "master.kind.milestone-restore": "Khôi phục milestone",
        "master.kind.agent-upsert": "Tạo hoặc sửa agent",
        "master.kind.agent-remove": "Xoá agent",
        "master.kind.model-map": "Đổi model",
        "error.not-master": "Chỉ phiên Master của dự án này mới làm được việc đó.",
        "error.invalid-master-model": "Lựa chọn mô hình cho Master không hợp lệ.",
        "error.master-model-unavailable": "Mô hình đó hiện không khả dụng; hãy chọn mô hình khác.",
        "error.master-unavailable": "Master agent chưa khả dụng trên DSH này.",
        "error.master-session-unavailable": "Không thiết lập được phiên Master; hãy lưu trữ nó trong DSH rồi thử lại.",
        "error.proposal-invalid": "Đề xuất không hợp lệ.",
        "error.proposal-stale": "Bảng đã thay đổi kể từ khi đề xuất, nên không có gì được áp dụng. Hãy nhờ Master soạn lại.",
        "error.proposal-closed": "Đề xuất này đã được áp dụng, từ chối hoặc đánh dấu hết hiệu lực.",
        "error.unknown-proposal": "Đề xuất này không còn tồn tại.",
        "error.base-busy": "Bản checkout chính đang bận (thay đổi chưa commit, đang merge hoặc rebase, hoặc ở commit khác). Không có gì được áp dụng; hãy thử lại khi nó sạch.",
        "milestones.empty": "ROADMAP.md chưa có cột mốc nào.",
        "milestones.expand": "Mở rộng cột mốc {id}",
        "milestones.collapse": "Thu gọn cột mốc {id}",
        "milestones.progress": "{done}/{total} đã xong",
        "milestones.tasks": "{count} nhiệm vụ",
        "milestones.noTasks": "Cột mốc này chưa có nhiệm vụ nào.",
        "qa.sectionShow": "Báo cáo QA ({count})",
        "qa.sectionHide": "Ẩn báo cáo QA ({count})",
        "qa.listLabel": "Báo cáo QA, mới nhất trước",
        "qa.verdict.pass": "Đạt",
        "qa.verdict.fail": "Không đạt",
        "qa.verdict.incomplete": "Chưa đầy đủ",
        "qa.result.pass": "Đạt",
        "qa.result.fail": "Không đạt",
        "qa.result.not-checked": "Chưa kiểm tra",
        "qa.latest": "Mới nhất",
        "qa.supersededBy": "Đã được thay bằng {commit}",
        "qa.supersededByBuild": "Đã được thay bằng {commit} ({build})",
        "qa.commit": "Commit {commit}",
        "qa.build": "Bản build {build}",
        "qa.branch": "Nhánh {branch}",
        "qa.reportId": "Mã báo cáo QA",
        "qa.author": "bởi {author}",
        "qa.resultsLabel": "Kết quả trên commit {commit}",
        "qa.kind.text": "Văn bản",
        "qa.kind.image": "Hình ảnh",
        "qa.evidenceOpen": "Mở bằng chứng: {title}",
        "qa.evidenceClose": "Đóng bằng chứng: {title}",
        "qa.evidenceFrom": "Bằng chứng từ báo cáo {id} · commit {commit}",
        "qa.evidenceFromBuild": "Bằng chứng từ báo cáo {id} · commit {commit} · bản build {build}",
        "qa.evidenceSuperseded": "Đã bị thay thế — đây không phải báo cáo mới nhất. Báo cáo mới nhất là trên {commit}.",
        "qa.evidenceCurrent": "Thuộc báo cáo mới nhất.",
        "qa.evidenceLoading": "Đang tải bằng chứng…",
        "qa.imageAlt": "{title} (ảnh chụp từ commit {commit})",
        "error.unknown-evidence": "Không tìm thấy bằng chứng này.",
        "error.invalid-evidence-id": "Mã bằng chứng không hợp lệ.",
        "error.invalid-qa-report": "Báo cáo QA không hợp lệ.",
        "error.unknown-commit": "Commit này không có trong kho mã.",
        "error.invalid-qa-report-id": "Mã báo cáo QA không hợp lệ.",
        "error.unknown-qa-report": "Không tìm thấy báo cáo QA này.",
        "removed.title": "Nhiệm vụ đã gỡ",
        "removed.hint": "Các nhiệm vụ mà sổ vẫn theo dõi nhưng ROADMAP.md không còn liệt kê.",
        "removed.release": "Thu hồi nhiệm vụ {id}",
        "review.summary": "Tóm tắt từ agent",
        "review.approve": "Duyệt",
        "review.approving": "Đang duyệt…",
        "review.approved": "Đã duyệt",
        "review.feedbackLabel": "Phản hồi cho agent",
        "review.feedbackSend": "Gửi phản hồi",
        "review.feedbackSending": "Đang gửi…",
        "review.feedbackSent": "Đã gửi phản hồi",
        "review.empty": "Ghi rõ cần sửa những gì.",
        "revision.sectionShow": "Bản đặc tả & kế hoạch ({count}, {waiting} chờ quyết định)",
        "revision.sectionHide": "Ẩn bản đặc tả & kế hoạch ({count}, {waiting} chờ quyết định)",
        "revision.type.spec": "Đặc tả",
        "revision.type.plan": "Kế hoạch",
        "revision.label": "{type} v{version}",
        "revision.status.undecided": "Chưa quyết định",
        "revision.status.approve": "Đã duyệt",
        "revision.status.request-changes": "Yêu cầu sửa",
        "revision.show": "Xem {label}",
        "revision.hide": "Ẩn {label}",
        "revision.showShort": "Xem",
        "revision.hideShort": "Ẩn",
        "revision.id": "Mã bản sửa đổi",
        "revision.author": "bởi {author}",
        "revision.loading": "Đang tải…",
        "revision.history": "Các quyết định",
        "revision.noDecision": "Chưa có quyết định.",
        "revision.noReason": "Không có lý do.",
        "revision.reasonHint": "Lý do: bắt buộc khi yêu cầu sửa, không bắt buộc khi duyệt",
        "revision.reasonLabel": "Lý do cho {label}",
        "revision.approve": "Duyệt {label}",
        "revision.requestChanges": "Yêu cầu sửa {label}",
        "revision.deciding": "Đang lưu…",
        "revision.decided.approve": "Đã duyệt {label}.",
        "revision.decided.request-changes": "Đã yêu cầu sửa {label}.",
        "revision.compare.from": "Từ",
        "revision.compare.to": "Đến",
        "revision.compare.show": "So sánh",
        "revision.compare.hide": "Ẩn so sánh",
        "revision.compare.same": "Chọn hai bản khác nhau để so sánh.",
        "revision.diffSummary": "Thêm {added} dòng, bỏ {removed} dòng",
        "revision.diffSame": "Hai bản này không khác nhau.",
        "revision.diffTooLarge": "Hai bản này quá lớn để so sánh từng dòng tại đây.",
        "revision.diffLabel": "Thay đổi từ {from} đến {to}",
        "revision.diff.add": "thêm",
        "revision.diff.del": "bỏ",
        "revision.diff.same": "không đổi",
        "revisionFeedback.section": "Góp ý",
        "revisionFeedback.none": "Chưa có góp ý cho bản sửa đổi này.",
        "revisionFeedback.listLabel": "Góp ý cho {label}",
        "revisionFeedback.count": "Góp ý: {count}",
        "revisionFeedback.about": "Về {title}",
        "revisionFeedback.target": "Về",
        "revisionFeedback.targetRevision": "Bản sửa đổi này ({label})",
        "revisionFeedback.label": "Góp ý cho {label}",
        "revisionFeedback.placeholder": "Góp ý được giữ trên bản sửa đổi này",
        "revisionFeedback.send": "Gửi góp ý cho {label}",
        "revisionFeedback.sending": "Đang gửi…",
        "revisionFeedback.sent": "Đã lưu góp ý cho {label}.",
        "status.todo": "Cần làm",
        "status.in_progress": "Đang làm",
        "status.blocked": "Bị chặn",
        "status.review": "Chờ duyệt",
        "status.done": "Hoàn thành",
        "status.dropped": "Đã bỏ",
        "tab.title": "Lộ trình",
        "tab.guide": "Bảng lộ trình",
        "tab.guideDescription": "Cột mốc, nhiệm vụ, lượt nhận việc và duyệt của ROADMAP.md dự án này",
        "task.updated": "cập nhật {time}",
        "task.branch": "Nhánh {branch}",
        "task.worktree": "Worktree {path}",
        "task.noBranch": "Không ghi nhận nhánh",
        "task.claimant": "Người nhận: {id}",
        "task.claimantOpen": "Mở phiên {id}",
        "task.depends": "Phụ thuộc",
        "task.blocks": "Chặn",
        "task.doneWhen": "Hoàn thành khi",
        "task.descriptionShow": "Hiện mô tả",
        "task.descriptionHide": "Ẩn mô tả",
        "task.timelineShow": "Hiện dòng thời gian ({count})",
        "task.timelineHide": "Ẩn dòng thời gian ({count})",
        "task.actions": "Thao tác cho {id}",
        "task.release": "Thu hồi",
        "task.reopen": "Mở lại",
        "task.notes": "Ghi chú",
        "task.start": "Bắt đầu",
        "task.startHint": "Phiên mới trong worktree mới, đã nhận nhiệm vụ",
        "task.starting": "Đang bắt đầu…",
        "task.claimHere": "Nhận tại đây",
        "task.claimHereHint": "Nhận trong phiên này và cho agent bắt đầu",
        "task.claimHereHasClaim": "Phiên này đang giữ {id}",
        "task.started": "Đã bắt đầu {id} trong phiên {session}",
        "task.kickoffFailed": "Đã nhận, nhưng chưa gửi được tin nhắn bắt đầu ({code})",
        "time.now": "vừa xong",
        "time.minutes": "{count} phút trước",
        "time.hours": "{count} giờ trước",
        "time.days": "{count} ngày trước",
        "time.date": "{date}",
        "timeline.title": "Dòng thời gian dự án",
        "timeline.empty": "Chưa có hoạt động nào.",
        "timeline.filter": "Lọc theo cột mốc",
        "timeline.all": "Tất cả cột mốc",
        "timeline.count": "{count} sự kiện",
        "timeline.show": "Hiện dòng thời gian ({count})",
        "timeline.hide": "Ẩn dòng thời gian ({count})",
      }
    }

    /**
     * Each store schedules on its own task: a cancelled timer chain belongs to
     * the transport. (The browser has one timer set per page; a test runner can
     * only fake the global timers, which is what the transport uses.)
     */
    const scheduleFor = (store) => store.schedule ??= {
      setTimeout: (handler, delay) => globalThis.setTimeout(handler, delay),
      clearTimeout: (handle) => globalThis.clearTimeout(handle),
    }


    /* ── transport ────────────────────────────────────────────────────────── */

    /** A request failure carrying the Host's stable `code` when it sent one. */
    class BoardError extends Error {
      /** @param {string} code @param {string} message @param {number} [status] @param {object | null} [details] the error body (e.g. `feedback` on feedback-conflict) */
      constructor(code, message, status, details = null) {
        super(message)
        this.name = 'BoardError'
        this.code = code
        this.status = status
        this.details = details
      }
    }

    /** @param {unknown} error */
    const errorCode = (error) => (error !== null && typeof error === 'object' && typeof error.code === 'string'
      ? error.code
      : (typeof error === 'string' && error !== '' ? error : 'error'))

    /**
     * JSON request against `/api/roadmap-board`; the browser cookie authenticates
     * it (no auth header, as in dsh-working-note). Mutations always send
     * `content-type: application/json` and a JSON object body — the API's
     * `readBody` requires an object and rejects an empty or non-JSON body.
     */
    async function request(path, { method = 'GET', body, signal = undefined } = {}) {
      const init = { method, credentials: 'same-origin', headers: { accept: 'application/json' } }
      if (signal !== undefined) init.signal = signal
      if (method !== 'GET' || body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify(body ?? {})
      }
      let response
      try {
        response = await fetch(`${BASE}${path}`, init)
      } catch (error) {
        throw new BoardError('network', String(error?.message ?? error))
      }
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new BoardError(
          typeof payload?.code === 'string' ? payload.code : 'request',
          typeof payload?.message === 'string' && payload.message !== '' ? payload.message : response.statusText,
          response.status,
          payload !== null && typeof payload === 'object' ? payload : null,
        )
      }
      return payload
    }

    /* ── pure helpers ─────────────────────────────────────────────────────── */

    /** Every task by ID (with its milestone), then the removed ones. */
    function taskIndex(view) {
      const index = new Map()
      if (view === null || typeof view !== 'object') return index
      for (const milestone of Array.isArray(view.milestones) ? view.milestones : []) {
        for (const task of Array.isArray(milestone?.tasks) ? milestone.tasks : []) {
          if (task !== null && typeof task === 'object' && typeof task.id === 'string') {
            index.set(task.id, { ...task, milestoneId: milestone.id ?? null, milestoneTitle: milestone.title ?? null })
          }
        }
      }
      for (const task of Array.isArray(view.removedTasks) ? view.removedTasks : []) {
        if (task !== null && typeof task === 'object' && typeof task.id === 'string' && !index.has(task.id)) {
          index.set(task.id, { ...task, milestoneId: null, milestoneTitle: null, removed: true })
        }
      }
      return index
    }

    /**
     * The roadmap task this Session holds an open claim on (in progress,
     * blocked or in review), or null. Milestone tasks only, as the Host counts
     * it: removed tasks do not hold the Session's one claim.
     */
    function ownTaskOf(view, sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return null
      for (const milestone of validMilestones(view)) {
        for (const task of Array.isArray(milestone.tasks) ? milestone.tasks : []) {
          if (task?.claim?.sessionId === sessionId && ['in_progress', 'blocked', 'review'].includes(task.status)) return String(task.id)
        }
      }
      return null
    }

    /**
     * Whether Claim here applies to the rendered store, and what this Session
     * already holds. Claim here binds the sidebar Session, so it is offered only
     * on that Session's own project (its store, or a picked store of the same
     * project); the held claim is read from the Session store's view.
     */
    function claimScope(sessionStore, store, sessionId) {
      if (sessionStore === null || sessionStore === undefined || typeof sessionId !== 'string' || sessionId === '') {
        return { allowed: false, ownTaskId: null }
      }
      const ownProject = sessionStore.snapshot?.projectId ?? null
      const allowed = store === sessionStore || (ownProject !== null && store?.snapshot?.projectId === ownProject)
      return { allowed, ownTaskId: ownTaskOf(sessionStore.snapshot?.view, sessionId) }
    }

    /** The notice after a successful start: kickoff delivered or not. */
    function startNotice(t, id, result) {
      if (result?.kickoff?.ok === false) return t('task.kickoffFailed', { code: String(result.kickoff.code ?? 'error') })
      return t('task.started', { id, session: shortSession(typeof result?.sessionId === 'string' ? result.sessionId : '') })
    }

    /** Well-formed milestones, dropped ones included: an object with a string id. For claim and task lookups. */
    function validMilestones(view) {
      return (Array.isArray(view?.milestones) ? view.milestones : []).filter(milestone => (
        milestone !== null && typeof milestone === 'object' && typeof milestone.id === 'string' && milestone.id !== ''
      ))
    }

    /** Valid milestones that are not dropped: chips, progress and the milestone filter. */
    function usableMilestones(view) {
      return validMilestones(view).filter(milestone => milestone.dropped === null || milestone.dropped === undefined)
    }

    /** Milestone id + title in file order, for the timeline filter. */
    function milestoneChoices(view) {
      return usableMilestones(view).map(milestone => ({ id: milestone.id, title: String(milestone.title ?? '') }))
    }

    /** Header bar: every milestone's done ÷ every task. */
    function overallProgress(view) {
      let done = 0
      let total = 0
      for (const milestone of usableMilestones(view)) {
        done += Number(milestone?.progress?.done ?? 0)
        total += Number(milestone?.progress?.total ?? 0)
      }
      return { done, total, percent: total === 0 ? 0 : Math.round((done / total) * 100) }
    }

    /** Status counts of one milestone's tasks. */
    function statusCounts(tasks) {
      const counts = { todo: 0, in_progress: 0, blocked: 0, review: 0, done: 0 }
      for (const task of Array.isArray(tasks) ? tasks : []) {
        if (task !== null && typeof task === 'object' && Object.prototype.hasOwnProperty.call(counts, task.status)) {
          counts[task.status] += 1
        }
      }
      return counts
    }

    /** `a1b2c3d4e5f6…` → `a1b2c3d`. */
    function shortCommit(commit) {
      return typeof commit === 'string' && commit !== '' ? commit.slice(0, 7) : null
    }

    /** A session id long enough to hurt the card is shortened for the link text. */
    function shortSession(sessionId) {
      if (typeof sessionId !== 'string') return ''
      return sessionId.length > 20 ? `${sessionId.slice(0, 8)}…${sessionId.slice(-4)}` : sessionId
    }

    /** `relativeTime(at, now, t)` → copy already rendered ("12m ago"). */
    function relativeTime(at, now, t) {
      if (typeof at !== 'number' || !Number.isFinite(at)) return ''
      const seconds = Math.max(0, Math.round((now - at) / 1000))
      if (seconds < 45) return t('time.now')
      const minutes = Math.round(seconds / 60)
      if (minutes < 60) return t('time.minutes', { count: minutes })
      const hours = Math.round(minutes / 60)
      if (hours < 24) return t('time.hours', { count: hours })
      const days = Math.round(hours / 24)
      if (days < 14) return t('time.days', { count: days })
      try {
        return t('time.date', { date: new Date(at).toLocaleDateString() })
      } catch {
        return t('time.days', { count: days })
      }
    }

    /** The wall clock of one event, in the browser's zone. */
    function clockTime(at) {
      const value = Number(at)
      if (!Number.isFinite(value)) return ''
      try {
        return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      } catch {
        return ''
      }
    }

    /**
     * Markdown → plain text. Descriptions keep their line breaks and words;
     * heading markers, emphasis, code fences/spans, link targets, quote marks
     * and block markers lose their syntax. No renderer, no innerHTML.
     * @param {unknown} source
     */
    function plainText(source) {
      if (typeof source !== 'string' || source.trim() === '') return ''
      return source
        .replace(/\r\n?/g, '\n')
        .replace(/^\s{0,3}#{1,6}\s+/gm, '')
        .replace(/^\s{0,3}(?:>\s*)+/gm, '')
        .replace(/^\s*```[^\n]*$/gm, '')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/`+([^`]*)`+/g, '$1')
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/(^|[^*\w])\*(?!\s)([^*]+?)\*/g, '$1$2')
        .replace(/(^|[^_\w])_(?!\s)([^_]+?)_/g, '$1$2')
        .replace(/^\s*[-*+]\s+/gm, '• ')
        .replace(/^\s*(\d+)[.)]\s+/gm, '$1. ')
        .replace(/^\s*(?:[-*_]\s*){3,}$/gm, '')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    }

    /** TaskView timeline is newest LAST; the card reads newest first. */
    function timelineOfTask(task) {
      const list = Array.isArray(task?.timeline) ? task.timeline : []
      return [...list].reverse()
    }

    /** Every event on the board, newest first, optionally one milestone. */
    function projectTimeline(index, milestoneId) {
      const rows = []
      for (const task of index.values()) {
        if (milestoneId !== null && milestoneId !== '' && task.milestoneId !== milestoneId) continue
        for (const event of Array.isArray(task.timeline) ? task.timeline : []) {
          if (event !== null && typeof event === 'object') rows.push({ event, task })
        }
      }
      rows.sort((a, b) => {
        const delta = Number(b.event.at ?? 0) - Number(a.event.at ?? 0)
        return delta !== 0 ? delta : Number(b.event.seq ?? 0) - Number(a.event.seq ?? 0)
      })
      return rows
    }

    /** A task's "updated" stamp: its newest event, else its claim time. */
    function updatedAtOf(task) {
      const timeline = Array.isArray(task?.timeline) ? task.timeline : []
      const last = timeline[timeline.length - 1]
      if (last !== undefined && typeof last.at === 'number') return last.at
      if (typeof task?.claim?.at === 'number') return task.claim.at
      return undefined
    }

    /** Release / Reopen are allowed by the state, per SPEC §5. */
    const ACTIONS_FOR = {
      todo: [],
      in_progress: ['release'],
      blocked: ['release'],
      review: ['release'],
      done: ['reopen'],
    }

    /** The kinds an actions menu offers for one task. */
    function actionsAllowed(status) {
      return ACTIONS_FOR[status] ?? []
    }

    /** Backoff for the stream: 1s, 2s, 4s … capped at 30s. */
    const RECONNECT_MIN_MS = 1000
    const RECONNECT_MAX_MS = 30_000
    const backoffDelay = (attempt) => Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * (2 ** Math.max(0, attempt)))

    /* ── live store ───────────────────────────────────────────────────────── */

    /**
     * Stores: ONE per Session, kept for the page's lifetime.
     *
     * A keep-mounted tab's body is retained while its Session is not on screen,
     * so two Sessions can hold a board at once; a module-wide store would make
     * them overwrite each other's view, project and errors. `dsh-working-note`
     * solved this with a per-Session store plus an attach refcount; this is the
     * same shape:
     *  - \`mount\`/\`unmount\` are refcounted \`attach\`/\`detach\` (body AND title
     *    each attach, so the title alone can resolve a Session);
     *  - only an attached store talks to the Host — a detached one refuses to
     *    open or reconnect a stream;
     *  - every state transition that starts or abandons work bumps
     *    \`generation\`; a response (REST or SSE) is applied only when its
     *    generation AND projectId are still current.
     *
     * \`useSyncExternalStore\` needs a referentially stable snapshot between
     * publishes: \`snapshot\` is swapped only in \`publish\`.
     */
    /** Key → store. Keys are strings ('s:<id>' / 'picked:<id>'), so a Map (a WeakMap only takes objects). */
    const STORES = new Map()
    /** Long enough that a Host dying after every frame still backs off. */
    const HEALTHY_MS = 10_000

    /** One store per Session key (\`s:…\`), plus \`picked:…\` for a project chosen without a Session. */
    function createStore(key, sessionId) {
      const store = {
        key,
        sessionId,
        attached: 0,
        streamRevision: 0,
        detachTimer: null,
        mode: sessionId === null ? 'project' : 'session',
        projectId: null,
        view: null,
        loadError: null,
        streamError: null,
        connected: false,
        reconnectDelayMs: null,
        source: null,
        onFrame: null,
        retryTimer: null,
        attempt: 0,
        resync: false,
        healthyTimer: null,
        onHealthy: null,
        generation: 0,
        snapshot: null,
        listeners: new Set(),
      }
      store.snapshot = derive(store)
      return store
    }

    function derive(store) {
      return Object.freeze({
        key: store.key,
        sessionId: store.sessionId,
        projectId: store.projectId,
        view: store.view,
        loadError: store.loadError,
        streamError: store.streamError,
        connected: store.connected,
        reconnectDelayMs: store.reconnectDelayMs,
        attached: store.attached > 0,
      })
    }

    function publish(store) {
      store.snapshot = derive(store)
      for (const listener of [...store.listeners]) {
        try {
          listener()
        } catch {
          // One broken listener must not starve the others.
        }
      }
    }

    function subscribeTo(store, listener) {
      store.listeners.add(listener)
      return () => {
        store.listeners.delete(listener)
      }
    }

    /** The store rendered for a Session (created on first use). */
    function storeFor(sessionId) {
      const key = `s:${sessionId}`
      let store = STORES.get(key)
      if (store === undefined) {
        store = createStore(key, sessionId)
        STORES.set(key, store)
      }
      return store
    }

    /** The store rendered for a project picked without its Session. */
    function storeForProject(projectId) {
      const key = `picked:${projectId}`
      let store = STORES.get(key)
      if (store === undefined) {
        store = createStore(key, null)
        // The picked project is the store's identity; attach() resolves it.
        store.projectId = projectId
        store.snapshot = derive(store)
        STORES.set(key, store)
      }
      return store
    }

    /** True while both lookups still name what the request was about. */
    function current(store, generation, projectId) {
      return store.attached > 0 && store.generation === generation && store.projectId === projectId
    }

    function liveSource(store) {
      report(store, false)
    }

    function closeStream(store, { keepBackoff = false } = {}) {
      if (store.retryTimer !== null) scheduleFor(store).clearTimeout(store.retryTimer)
      store.retryTimer = null
      closeHealthTimer(store)
      store.source?.close()
      store.source = null
      store.onFrame = null
      if (!keepBackoff) {
        store.attempt = 0
        store.resync = false
        store.reconnectDelayMs = null
      }
      if (store.connected) {
        store.connected = false
        publish(store)
      }
    }

    function closeHealthTimer(store) {
      if (store.healthyTimer !== null) scheduleFor(store).clearTimeout(store.healthyTimer)
      store.healthyTimer = null
      store.onHealthy = null
    }

    /**
     * Register a work handler. A module-level store cannot bail before React
     * installed this instance's ctx, and a handler that throws would break the
     * test harness; so: set when apply() runs, no-op until then.
     */
    let workHandler = null
    /** A surface's in-flight state, driven by the promise a request returns. */
    const report = (store, busy) => {
      try {
        workHandler?.(store, busy)
      } catch {
        // Reporting never affects the page.
      }
    }

    /** Attach a surface to its store; the first attachment resolves and streams. */
    function attach(store) {
      if (store.detachTimer !== null) {
        clearTimeout(store.detachTimer)
        store.detachTimer = null
      }
      store.attached += 1
      publish(store)
      if (store.attached === 1) {
        if (store.mode === 'session' && store.sessionId !== null && store.view === null && store.loadError === null) {
          void resolveSession(store, store.sessionId)
          return
        }
        // A picked project with no view yet: read it once over REST, then stream.
        if (store.mode === 'project' && store.projectId !== null && store.view === null) {
          void selectProject(store, store.projectId)
          return
        }
        // Nothing to resolve, or a kept view: the stream tells whether the Host
        // still knows the project. An empty answer forces a REST re-read.
        if (store.projectId !== null && !liveSource(store)) openStream(store, { resync: true })
        return
      }
      // A retained sibling tab of the same Session was live: share its stream
      // so every attached surface sees the same frames.
      const source = store.source
      if (source !== null && liveSource(store) && store.onFrame !== null) source.onmessage = store.onFrame
    }

    /**
     * Detach a surface. The last detach bumps the generation (pending responses
     * are refused from here on), stops the stream, and drops a Session-derived
     * project so a remount re-resolves. An explicitly picked project has no
     * Session to resolve from and survives on its store key.
     */
    function detach(store) {
      if (store.attached === 0) return
      store.attached -= 1
      if (store.attached > 0) {
        publish(store)
        return
      }
      store.generation += 1
      closeStream(store)
      if (store.mode === 'session') {
        store.projectId = null
        store.view = null
        store.loadError = null
        store.streamError = null
      }
      publish(store)
    }

    /** After a transport outage every store re-reads once the transport answers. */
    function recoverAll() {
      for (const store of STORES.values()) {
        if (store.attached === 0) continue
        if (store.sessionId !== null) void resolveSession(store, store.sessionId)
        else if (store.projectId !== null) void selectProject(store, store.projectId)
      }
    }

    /**
     * Resolve a Session's project (GET /view?sessionId=) and stream it. `mode`
     * is the resolution the store keeps: a retry repeats THIS, not whatever the
     * store currently holds.
     */
    async function resolveSession(store, sessionId, { mode = 'session', projectId = null } = {}) {
      const generation = ++store.generation
      store.mode = mode
      store.projectId = mode === 'project' ? projectId : null
      closeStream(store)
      if (mode !== 'project') {
        store.view = null
        store.streamError = null
      }
      store.loadError = null
      publish(store)
      const query = mode === 'project' ? `projectId=${encodeURIComponent(projectId)}` : `sessionId=${encodeURIComponent(sessionId)}`
      report(store, true)
      let state
      try {
        state = await request(`/view?${query}`)
      } catch (error) {
        report(store, false)
        if (store.generation !== generation) return
        store.loadError = failure(error)
        publish(store)
        return
      }
      if (!current(store, generation, mode === 'project' ? projectId : null)) return
      applyView(store, state)
      openStream(store)
    }

    /** A project picked from the header, on a project-keyed store. */
    function selectProject(store, projectId) {
      return resolveSession(store, null, { mode: 'project', projectId })
    }

    /** Re-read whatever resolution the store uses (retry, transport recovery). */
    function retry(store) {
      if (store.attached === 0) return
      if (store.mode === 'project' && store.projectId !== null) {
        return selectProject(store, store.projectId)
      }
      if (store.sessionId !== null) return resolveSession(store, store.sessionId)
      return Promise.resolve()
    }

    /**
     * Apply a BoardView to a store. `expected` is the project the request was
     * about; omit it only for a first resolve, which adopts the view's own id
     * (a fresh Session store has no project to compare against yet).
     */
    function applyView(store, state, expected) {
      if (state === null || typeof state !== 'object') return false
      const projectId = state.project?.projectId
      if (expected !== undefined && projectId !== undefined && projectId !== expected) return false
      if (typeof projectId === 'string' && projectId !== '') store.projectId = projectId
      store.view = state
      store.loadError = null
      store.streamError = null
      publish(store)
      return true
    }

    /** A failed request as the store keeps it. */
    const failure = (error) => (error instanceof Error && typeof error.code === 'string' ? error : new BoardError('network', String(error)))

    /**
     * Open the project's SSE stream. Its first frame is the current view. The
     * backoff resets only after the stream stayed healthy for {@link HEALTHY_MS},
     * not on a frame, so a Host that accepts and immediately drops keeps backing off.
     */
    function openStream(store, { resync = false } = {}) {
      closeStream(store, { keepBackoff: true })
      if (store.attached === 0 || store.projectId === null || typeof EventSource === 'undefined') return
      const generation = store.generation
      const projectId = store.projectId
      let source
      try {
        source = new EventSource(`${BASE}/stream?projectId=${encodeURIComponent(projectId)}`)
      } catch (error) {
        store.streamError = new BoardError('network', String(error?.message ?? error))
        publish(store)
        scheduleReconnect(store)
        return
      }
      store.source = source
      let needView = resync === true
      // A resync request is spent by this connection.
      store.resync = false
      const onFrame = (event) => {
        if (store.generation !== generation || store.projectId !== projectId || store.attached === 0) return
        let payload
        try {
          payload = JSON.parse(String(event?.data))
        } catch {
          return
        }
        if (payload === null || typeof payload !== 'object' || payload.v !== 1) return
        if (store.connected !== true) {
          store.connected = true
          publish(store)
        }
        // A complete view arrived: no resync read is needed for this connection.
        if (needView === true && payload.updatedAt !== undefined) needView = false
        if (store.source === source && applyView(store, payload)) store.streamRevision += 1
        closeHealthTimer(store)
        let healthy = false
        store.onHealthy = () => {
          // Once this connection reset the backoff, later frames must not re-arm it.
          if (healthy || store.source !== source) return
          healthy = true
          store.attempt = 0
          store.reconnectDelayMs = null
        }
        store.healthyTimer = scheduleFor(store).setTimeout(store.onHealthy, HEALTHY_MS)
      }
      store.onFrame = onFrame
      source.onmessage = onFrame
      source.onopen = () => {
        if (store.generation !== generation || store.projectId !== projectId) return
        if (!store.connected) {
          store.connected = true
          publish(store)
        }
        if (needView) {
          needView = false
          // Resuming after an outage: one REST read covers a Host that restarted.
          void resyncView(store, generation, projectId)
        }
      }
      source.onerror = () => {
        if (store.generation !== generation || store.projectId !== projectId) return
        // EventSource retries on its own schedule and hides the count; close it
        // and own the backoff so the delay is visible.
        source.close()
        closeHealthTimer(store)
        if (store.source === source) {
          store.source = null
          store.onFrame = null
        }
        store.connected = false
        store.streamError = store.streamError ?? new BoardError('network', 'The live stream was interrupted.')
        publish(store)
        scheduleReconnect(store)
      }
    }

    /** One REST read on a resumed stream; a failure means the project is gone. */
    async function resyncView(store, generation, projectId) {
      report(store, true)
      let state
      try {
        state = await request(`/view?projectId=${encodeURIComponent(projectId)}`)
      } catch (error) {
        report(store, false)
        if (!current(store, generation, projectId)) return
        store.loadError = failure(error)
        store.view = null
        publish(store)
        return
      }
      if (!current(store, generation, projectId)) return
      applyView(store, state)
    }

    function scheduleReconnect(store) {
      if (store.attached === 0 || store.projectId === null) return
      if (store.retryTimer !== null) scheduleFor(store).clearTimeout(store.retryTimer)
      const delay = backoffDelay(store.attempt)
      store.attempt += 1
      store.reconnectDelayMs = delay
      publish(store)
      store.retryTimer = scheduleFor(store).setTimeout(() => {
        store.retryTimer = null
        if (store.attached === 0) return
        if (store.view === null) {
          // Nothing usable on screen: the resolution is the cheapest way back.
          void retry(store)
          return
        }
        openStream(store, { resync: store.resync })
      }, delay)
    }

    /**
     * One mutation on one project. The store is captured BEFORE the request:
     * the answer applies only when the generation and project are still the
     * ones the action was taken on, so a slow answer never lands on another
     * project the user switched to meanwhile.
     */
    async function mutate(store, projectId, path, { method = 'POST', body } = {}) {
      if (store === null || projectId === null || projectId === '') throw new BoardError('missing-project', 'No project selected.')
      const generation = store.generation
      const streamRevision = store.streamRevision
      report(store, true)
      let state
      try {
        state = await request(path, { method, body })
      } finally {
        report(store, false)
      }
      if (current(store, generation, projectId)) {
        if (store.streamRevision === streamRevision || (state?.viewRevision > (store.view?.viewRevision ?? Infinity))) applyView(store, state, projectId)
        return store.view
      }
      return state
    }

    const emptyAttention = () => ({ questions: [], drafts: new Map(), pending: new Set(), errors: new Map(), loadError: null })

    /** Cancel or time out the entire response (including JSON), not just the headers. */
    function boundedAttentionRequest(path, timeoutMs, options = {}) {
      const controller = new AbortController()
      let cancel
      const stopped = new Promise((_, reject) => {
        cancel = () => {
          reject(new BoardError('network', 'Attention request stopped.'))
          controller.abort()
        }
      })
      const timer = setTimeout(cancel, timeoutMs)
      const result = Promise.race([stopped, request(path, { ...options, signal: controller.signal })])
        .finally(() => clearTimeout(timer))
      return { result, cancel }
    }

    /** The lifetime of one mounted project attention section. */
    const canCheckDelivery = reply => reply?.status === 'in_progress' || reply?.status === 'uncertain'

    function createAttention(projectId, onChange, timeoutMs = 10_000) {
      const state = emptyAttention()
      const unconfirmed = new Map()
      let active = true
      let listing = null
      let mutation = null
      let submitting = false
      const publish = () => {
        if (active) onChange({ ...state, drafts: new Map(state.drafts), pending: new Set(state.pending), errors: new Map(state.errors) })
      }

      function stopListing() {
        const old = listing
        listing = null
        old?.cancel()
      }

      function refresh() {
        if (!active || submitting) return
        if (listing !== null) return listing.done
        const read = boundedAttentionRequest(`/questions?projectId=${encodeURIComponent(projectId)}`, timeoutMs)
        listing = read
        read.done = read.result.then((payload) => {
          if (listing !== read) return
          if (!Array.isArray(payload.questions)) throw new BoardError('request', 'Invalid question list.')
          state.questions = payload.questions
          for (const { id, reply } of state.questions) {
            const before = unconfirmed.get(id)
            if (!before || !reply || (before.action === 'retry' && reply.status === 'failed'
              && reply.reason === before.reason)) continue
            unconfirmed.delete(id)
            if (before.action === 'reply' && reply.text !== before.text) {
              state.errors.set(id, new BoardError('reply-conflict', 'A different reply was already saved.'))
              continue
            }
            state.errors.delete(id)
            if (before.action === 'reply' && state.drafts.get(id) === before.text) state.drafts.delete(id)
          }
          state.loadError = null
          publish()
        }).catch((error) => {
          if (listing !== read) return
          state.loadError = error
          publish()
        }).finally(() => {
          if (listing === read) listing = null
        })
        return read.done
      }

      function draft(id, text) {
        if (!active || state.pending.has(id)) return
        state.drafts.set(id, text)
        publish()
      }

      async function submit(id, action) {
        if (!active || submitting) return
        const text = state.drafts.get(id) ?? ''
        const allowed = () => {
          const question = state.questions.find(item => item.id === id)
          return action === 'reply' ? question?.reply === null && text.trim() !== ''
            : action === 'retry' ? question?.reply?.status === 'failed'
              : action === 'reconcile' && canCheckDelivery(question?.reply)
        }
        if (!allowed()) return
        submitting = true
        stopListing()
        const before = state.questions.find(item => item.id === id).reply
        unconfirmed.delete(id)
        state.pending.add(id)
        state.errors.delete(id)
        publish()
        try {
          mutation = boundedAttentionRequest(`/questions/${encodeURIComponent(id)}/${action}`, timeoutMs, {
            method: 'POST', body: action === 'reply' ? { projectId, text } : { projectId },
          })
          const result = await mutation.result
          if (!active) return
          if (result.id !== id || !result.reply) throw new BoardError('request', 'Invalid question reply.')
          state.questions = state.questions.map(item => item.id === id ? result : item)
          if (action === 'reply') {
            if (result.reply.text !== text) throw new BoardError('reply-conflict', 'A different reply was already saved.')
            state.drafts.delete(id)
          }
        } catch (error) {
          if (active) {
            state.errors.set(id, error)
            unconfirmed.set(id, action === 'reply' ? { action, text } : { action, reason: before?.reason })
          }
        } finally {
          mutation = null
          submitting = false
          state.pending.delete(id)
          publish()
          // Also refresh on errors: a response may have been lost after saving.
          await refresh()
        }
      }

      return { refresh, draft, submit, dispose: () => {
        active = false
        stopListing()
        mutation?.cancel()
      } }
    }

    /* ── milestone feedback inbox (SPEC §10.2) ───────────────────────────── */

    /**
     * Pending-count cache of GET /projects/:projectId/feedback, by project:
     * one storage-only request per board view, never one list per milestone.
     * @type {Map<string, Record<string, { pending: number, linked: number, closed: number, prepared: number }>>}
     */
    const FEEDBACK_COUNTS = new Map()

    /** GET /projects/:projectId/feedback → `{ [milestoneId]: counts }`, cached for the board render. */
    async function loadFeedbackCounts(projectId) {
      const payload = await request(`/projects/${encodeURIComponent(projectId)}/feedback`)
      const counts = payload?.counts !== null && typeof payload?.counts === 'object' ? payload.counts : {}
      FEEDBACK_COUNTS.set(projectId, counts)
      return counts
    }

    /**
     * Unsent inbox drafts by `projectId\nmilestoneId`, in page memory: an inbox
     * unmounts when its milestone disappears (e.g. the base branch is briefly
     * unreadable), and the next inbox of that milestone restores its forms and
     * text. `nonce` is the last Give-feedback request already opened, so a
     * remount does not replay it. A save or an explicit cancel forgets a draft.
     * @type {Map<string, { drafts: Map<string, object>, forms: Map<string, string>, filter: string, nonce: number }>}
     */
    const FEEDBACK_DRAFTS = new Map()
    /** Open inboxes per project (`{ [milestoneId]: { nonce, sourceTaskId } }`), kept across a board remount. */
    const OPEN_INBOXES = new Map()
    /** Give-feedback requests, numbered page-wide: closing an inbox never makes a new click look already handled. */
    let captureRequests = 0
    /**
     * The live inbox per draft key: a request that a closed inbox finishes
     * drops the saved draft from the inbox that restored it meanwhile.
     * @type {Map<string, { dropSent: (key: string, formId: string | undefined, sent: string) => void }>}
     */
    const LIVE_INBOXES = new Map()
    const draftKey = (projectId, milestoneId) => `${projectId}\n${milestoneId}`
    /** Whether a saved inbox holds text the user typed. */
    const hasUnsentText = saved => [...(saved?.drafts?.values() ?? [])].some(values => Object.entries(values ?? {})
      .some(([field, value]) => field !== 'sourceTaskId' && field !== 'destinationMilestoneId' && field !== 'category' && nonBlankText(value)))
    const nonBlankText = value => typeof value === 'string' && value.trim() !== ''
    /** Milestones of `projectId` with unsent feedback text, in insertion order. */
    function keptDraftMilestones(projectId) {
      const out = []
      for (const [key, saved] of FEEDBACK_DRAFTS) {
        const cut = key.indexOf('\n')
        if (key.slice(0, cut) === projectId && hasUnsentText(saved)) out.push(key.slice(cut + 1))
      }
      return out
    }

    const FEEDBACK_CATEGORIES = ['bug', 'addition', 'change']
    const nonBlank = value => typeof value === 'string' && value.trim() !== ''
    /** A pending item with a prepared follow-up task: link/close are locked until it resolves. */
    const isConverting = item => item?.status === 'pending' && item.conversion !== undefined && item.conversion !== null
    /** 503s and a silent Host are worth retrying as they are; 4xx answers are not. */
    /** A linked item whose target is its own prepared follow-up task (linked by publication, not by hand). */
    const isPublishedFollowUp = item => item?.status === 'linked' && typeof item.conversion?.taskId === 'string'
      && item.conversion.taskId === item.resolution?.targetTaskId
    const isRetryable = error => error?.code === 'network' || (typeof error?.status === 'number' && error.status >= 500)

    const emptyInbox = () => ({
      items: [], loaded: false, loadError: null, filter: 'pending', busy: null,
      errors: new Map(), drafts: new Map(), forms: new Map(), notices: new Map(),
    })

    /**
     * The lifetime of one open milestone inbox, like `createAttention`: the
     * board renders `FeedbackInboxContent` from the published state. Every
     * draft (capture text, reason, title, criteria) lives here until its
     * request succeeds, so a failure or a 409 never discards the user's text.
     * One request at a time; a listing that started before a mutation is
     * dropped. `onLinked` runs whenever an item became linked (manual link,
     * Check publication, cancel-turned-link, or a listing that reconciled a
     * draft) so the board can force a reload; `onChanged` after every
     * mutation, so the counts refresh. While `sessions()` is true, sending
     * feedback also opens an agent session (unless the capture form's
     * `openSession` is false) and a pending item offers Open a session;
     * `onSession(sessionId)` runs for every session the Host opened (M6.4).
     * @param {string} projectId @param {string} milestoneId
     * @param {(state: ReturnType<typeof emptyInbox>) => void} onChange
     * @param {{ onLinked?: () => void, onChanged?: () => void, sessions?: () => boolean, onSession?: (sessionId: string) => void }} [callbacks]
     */
    function createFeedbackInbox(projectId, milestoneId, onChange, { onLinked, onChanged, sessions = () => false, onSession } = {}) {
      const state = emptyInbox()
      const memoryKey = draftKey(projectId, milestoneId)
      const saved = FEEDBACK_DRAFTS.get(memoryKey)
      if (saved !== undefined) {
        state.drafts = new Map([...saved.drafts].map(([key, values]) => [key, { ...values }]))
        state.forms = new Map(saved.forms)
        state.filter = saved.filter === 'history' ? 'history' : 'pending'
      }
      let handledNonce = saved?.nonce ?? 0
      /** Mirror the drafts into page memory (only while this inbox is the live one). */
      const remember = () => {
        if (state.drafts.size === 0 && state.forms.size === 0 && state.filter === 'pending' && handledNonce === 0) FEEDBACK_DRAFTS.delete(memoryKey)
        else FEEDBACK_DRAFTS.set(memoryKey, { drafts: new Map([...state.drafts].map(([key, values]) => [key, { ...values }])), forms: new Map(state.forms), filter: state.filter, nonce: handledNonce })
      }
      /**
       * A request that finished after this inbox closed still forgets the
       * draft it sent: in page memory and in the live inbox that restored it,
       * unless that copy was edited since (`sent` is the draft as sent).
       */
      const forget = (key, formId, sent) => {
        const live = LIVE_INBOXES.get(memoryKey)
        if (live !== undefined && live !== self) {
          live.dropSent(key, formId, sent)
          return
        }
        const entry = FEEDBACK_DRAFTS.get(memoryKey)
        if (entry === undefined) return
        entry.drafts.delete(key)
        if (formId !== undefined) entry.forms.delete(formId)
      }
      const self = {
        dropSent(key, formId, sent) {
          if (!active || JSON.stringify(state.drafts.get(key) ?? null) !== sent) return
          state.drafts.delete(key)
          if (formId !== undefined) state.forms.delete(formId)
          publish()
        },
      }
      LIVE_INBOXES.set(memoryKey, self)
      const lastAction = new Map()
      let active = true
      let listing = null
      let listingEpoch = -1
      let epoch = 0
      const project = encodeURIComponent(projectId)
      const listPath = `/projects/${project}/milestones/${encodeURIComponent(milestoneId)}/feedback`
      const itemPath = (id, action) => `/projects/${project}/feedback/${encodeURIComponent(id)}/${action}`
      const publish = () => {
        if (active) {
          remember()
          onChange({
            ...state, items: [...state.items], errors: new Map(state.errors), drafts: new Map(state.drafts),
            forms: new Map(state.forms), notices: new Map(state.notices),
          })
        }
      }
      const call = (fn) => {
        try {
          fn?.()
        } catch {
          // A board callback never breaks the inbox.
        }
      }
      const find = id => state.items.find(item => item.id === id)
      const sessionsOn = () => {
        try {
          return sessions() === true
        } catch {
          return false
        }
      }
      /**
       * The `session` part of an answer: a notice on the item for an opened
       * session, or its error with Open a session as the retry.
       */
      const adoptSession = (itemId, session) => {
        if (typeof itemId !== 'string' || session === null || typeof session !== 'object') return
        if (typeof session.sessionId === 'string' && session.sessionId !== '') {
          state.errors.delete(itemId)
          state.notices.set(`session:${itemId}`, session.kickoff?.ok === false
            ? { key: 'sessionKickoffFailed', session: session.sessionId, code: String(session.kickoff.code ?? 'error') }
            : { key: 'sessionOpened', session: session.sessionId })
          call(() => onSession?.(session.sessionId))
        } else if (session.error !== null && typeof session.error === 'object') {
          const error = session.error
          state.errors.set(itemId, new BoardError(String(error.code ?? 'start-failed'), String(error.message ?? ''), typeof error.status === 'number' ? error.status : undefined))
          state.notices.set(`session:${itemId}`, { key: 'sessionFailed' })
          lastAction.set(itemId, { action: 'session', id: itemId })
        }
      }
      /** Swap in the latest record; report a fresh link. */
      const adopt = (record) => {
        if (record === null || typeof record !== 'object' || typeof record.id !== 'string') return false
        const before = find(record.id)
        state.items = before === undefined ? [...state.items, record] : state.items.map(item => (item.id === record.id ? record : item))
        return record.status === 'linked' && before?.status !== 'linked'
      }

      function refresh() {
        if (!active || state.busy !== null) return Promise.resolve()
        // A listing started before a mutation is dropped on arrival: list again after it.
        if (listing !== null) return listingEpoch === epoch ? listing : listing.then(() => refresh())
        const started = epoch
        listingEpoch = started
        listing = request(listPath).then((payload) => {
          if (!active || started !== epoch) return
          if (!Array.isArray(payload?.feedback)) throw new BoardError('request', 'Invalid feedback list.')
          const before = new Map(state.items.map(item => [item.id, item]))
          state.items = payload.feedback.filter(item => item !== null && typeof item === 'object' && typeof item.id === 'string')
          // Listing reconciles prepared drafts on the Host, the first listing too: a follow-up
          // task that became linked here changed the roadmap.
          const linkedNow = state.items.some(item => isPublishedFollowUp(item) && before.get(item.id)?.status !== 'linked')
          state.loaded = true
          state.loadError = null
          publish()
          if (linkedNow) call(onLinked)
          call(onChanged)
        }).catch((error) => {
          if (!active || started !== epoch) return
          state.loadError = failure(error)
          publish()
        }).finally(() => {
          listing = null
        })
        return listing
      }

      function setFilter(filter) {
        if (!active || (filter !== 'pending' && filter !== 'history')) return
        state.filter = filter
        publish()
      }

      /** Open the capture form; from a done task, with that task as the source (text typed so far is kept). */
      function openCapture(sourceTaskId = null) {
        if (!active) return
        const current = state.drafts.get('capture') ?? { text: '', category: '' }
        state.drafts.set('capture', { ...current, sourceTaskId: typeof sourceTaskId === 'string' ? sourceTaskId : '' })
        state.errors.delete('capture')
        publish()
      }

      /** A Give-feedback request (`nonce`), opened once even across remounts. True when it opened now. */
      function captureRequested(nonce, sourceTaskId) {
        if (!active || !(Number(nonce) > handledNonce)) return false
        handledNonce = Number(nonce)
        openCapture(sourceTaskId)
        return true
      }

      function cancelCapture() {
        if (!active || state.busy === 'capture') return
        state.drafts.delete('capture')
        state.errors.delete('capture')
        publish()
      }

      /** Open one item's link / close / convert form. */
      function openForm(id, kind) {
        const item = find(id)
        if (!active || item === undefined || !['link', 'close', 'convert'].includes(kind)) return
        const key = `${kind}:${id}`
        if (!state.drafts.has(key)) {
          state.drafts.set(key, kind === 'link' ? { targetTaskId: '' }
            : kind === 'close' ? { reason: '' }
              : { title: '', criteria: '', destinationMilestoneId: item.milestoneId })
        }
        state.forms.set(id, kind)
        publish()
      }

      /** Close a form and drop what it held (an explicit Cancel). */
      function closeForm(id) {
        if (!active || state.busy === id) return
        const kind = state.forms.get(id)
        if (kind !== undefined) state.drafts.delete(`${kind}:${id}`)
        state.forms.delete(id)
        publish()
      }

      function draft(key, patch) {
        if (!active || state.busy === key || state.busy === key.slice(key.indexOf(':') + 1)) return
        state.drafts.set(key, { ...(state.drafts.get(key) ?? {}), ...patch })
        publish()
      }

      /** The request one action makes, or null when its input is not ready. */
      function requestFor(action, id) {
        if (action === 'add') {
          const capture = state.drafts.get('capture')
          if (!nonBlank(capture?.text)) return null
          const body = { text: capture.text }
          if (FEEDBACK_CATEGORIES.includes(capture.category)) body.category = capture.category
          if (nonBlank(capture.sourceTaskId)) body.sourceTaskId = capture.sourceTaskId
          if (sessionsOn() && capture.openSession !== false) body.openSession = true
          return { key: 'capture', path: listPath, body }
        }
        const item = find(id)
        if (item === undefined || item.status !== 'pending') return null
        if (action === 'session') return sessionsOn() ? { key: id, path: itemPath(id, 'session'), body: {} } : null
        const version = item.version
        if (action === 'link' || action === 'close' || action === 'convert') {
          if (isConverting(item)) return null
          const values = state.drafts.get(`${action}:${id}`)
          if (action === 'link') return nonBlank(values?.targetTaskId) ? { key: id, path: itemPath(id, 'resolve'), body: { version, targetTaskId: values.targetTaskId } } : null
          if (action === 'close') return nonBlank(values?.reason) ? { key: id, path: itemPath(id, 'resolve'), body: { version, reason: values.reason } } : null
          if (!convertReady(values)) return null
          return { key: id, path: itemPath(id, 'conversion'), body: {
            version, title: values.title, criteria: values.criteria,
            destinationMilestoneId: nonBlank(values.destinationMilestoneId) ? values.destinationMilestoneId : item.milestoneId,
          } }
        }
        if (!isConverting(item)) return null
        if (action === 'regenerate') return { key: id, path: itemPath(id, 'conversion'), body: { version, regenerate: true } }
        if (action === 'cancel') return { key: id, path: itemPath(id, 'conversion'), body: { version, cancel: true } }
        if (action === 'reconcile') return { key: id, path: itemPath(id, 'reconcile'), body: {} }
        return null
      }

      /**
       * POST one action. Success adopts the answer and clears that form; a
       * failure keeps every draft, and a 409 adopts the latest record the Host
       * returned so the item shows its real state.
       * @param {'add'|'link'|'close'|'convert'|'regenerate'|'cancel'|'reconcile'|'session'} action
       * @param {string | null} [id]
       */
      async function submit(action, id = null) {
        if (!active || state.busy !== null) return
        const next = requestFor(action, id)
        if (next === null) return
        const { key, path, body } = next
        const formKey = action === 'add' ? 'capture' : `${action}:${id}`
        const sent = JSON.stringify(state.drafts.get(formKey) ?? null)
        lastAction.set(key, { action, id })
        epoch += 1
        state.busy = key
        state.errors.delete(key)
        state.notices.delete(key)
        if (action === 'session') state.notices.delete(`session:${id}`)
        publish()
        let linked = false
        let changed = false
        try {
          const result = await request(path, { method: 'POST', body })
          // A closed inbox still reports what happened: the board reloads and recounts.
          linked = adopt(result?.feedback) || result?.state === 'linked'
          changed = true
          if (result?.session !== undefined) adoptSession(result?.feedback?.id ?? id, result.session)
          if (action === 'add') {
            state.drafts.delete('capture')
            forget('capture', undefined, sent)
          }
          if (action === 'link' || action === 'close' || action === 'convert') {
            state.drafts.delete(`${action}:${id}`)
            state.forms.delete(id)
            forget(`${action}:${id}`, id, sent)
          }
          if (action === 'reconcile') state.notices.set(key, 'checked')
          if (lastAction.get(key)?.action === action) lastAction.delete(key)
        } catch (error) {
          state.errors.set(key, failure(error))
          const latest = error?.details?.feedback
          if (latest !== undefined) {
            linked = adopt(latest)
            changed = true
          }
        } finally {
          state.busy = null
          publish()
        }
        if (linked) call(onLinked)
        if (changed) call(onChanged)
        // A listing dropped by this mutation never loaded the inbox: list now.
        if (active && !state.loaded) void refresh()
      }

      /** Resend the last failed action of `key` ('capture' or an item id) with the text it still holds. */
      function retry(key) {
        const last = lastAction.get(key)
        if (last === undefined) return Promise.resolve()
        return submit(last.action, last.id)
      }

      /** Copy prepared Markdown; the browser may refuse (no clipboard, no permission). */
      async function copy(id, text) {
        let ok = false
        try {
          const clipboard = globalThis.navigator?.clipboard
          if (typeof clipboard?.writeText === 'function') {
            await clipboard.writeText(String(text))
            ok = true
          }
        } catch {
          ok = false
        }
        if (!active) return
        state.notices.set(id, ok ? 'copied' : 'copyFailed')
        publish()
      }

      // A restored inbox shows its drafts before the first listing answers.
      if (saved !== undefined) publish()

      return { refresh, setFilter, openCapture, captureRequested, cancelCapture, openForm, closeForm, draft, submit, retry, copy, dispose: () => {
        active = false
        if (LIVE_INBOXES.get(memoryKey) === self) LIVE_INBOXES.delete(memoryKey)
      } }
    }

    /** A follow-up title is one nonblank line; criteria are nonblank (one or more lines). */
    function convertReady(values) {
      return nonBlank(values?.title) && !/[\r\n]/.test(values.title) && nonBlank(values?.criteria)
    }

    /* ── revisions (M3.3) ─────────────────────────────────────────────────── */

    /** Revision types in board order; also the copy keys `revision.type.*`. */
    const REVISION_TYPES = ['spec', 'plan']
    /** Above this many line pairs the comparison shows a notice instead of a diff. */
    const MAX_DIFF_CELLS = 4_000_000

    const emptyRevisions = (projectId = null) => ({
      projectId, list: [], loaded: false, pendingDecision: null, loadError: null, contents: new Map(), drafts: new Map(), pending: null, errors: new Map(), decided: new Map(),
      // M4.1: artifact sources by artifact ID; feedback drafts, targets, errors and confirmations by revision ID.
      artifacts: new Map(), feedbackDrafts: new Map(), feedbackTargets: new Map(), pendingFeedback: null, feedbackErrors: new Map(), feedbackSent: new Map(),
    })

    /**
     * The lifetime of one project's revision list on the board: the summaries
     * (GET /projects/:id/revisions), each revision's content on demand, the
     * reason drafts, and one decision at a time. A decision carries the
     * decision version its row showed, so a stale row is refused (409) and the
     * list is re-read instead of overwriting a newer decision. Artifacts and
     * feedback (M4.1) belong to the revision row that lists them.
     */
    function createRevisions(projectId, onChange, timeoutMs = 10_000) {
      const state = emptyRevisions(projectId)
      const base = `/projects/${encodeURIComponent(projectId)}/revisions`
      const artifactBase = `/projects/${encodeURIComponent(projectId)}/artifacts`
      const loading = new Map()
      const artifactLoads = new Map()
      let feedbackMutation = null
      let active = true
      let listing = null
      // A refresh asked for while a read is in flight: that read may predate the change.
      let dirty = false
      let mutation = null
      const publish = () => {
        if (active) {
          onChange({
            ...state, contents: new Map(state.contents), drafts: new Map(state.drafts), errors: new Map(state.errors), decided: new Map(state.decided),
            artifacts: new Map(state.artifacts), feedbackDrafts: new Map(state.feedbackDrafts), feedbackTargets: new Map(state.feedbackTargets),
            feedbackErrors: new Map(state.feedbackErrors), feedbackSent: new Map(state.feedbackSent),
          })
        }
      }

      function stopListing() {
        const old = listing
        listing = null
        old?.cancel()
      }

      function refresh() {
        if (!active || state.pending !== null || state.pendingFeedback !== null) return Promise.resolve()
        if (listing !== null) {
          dirty = true
          return listing.done
        }
        dirty = false
        const read = boundedAttentionRequest(base, timeoutMs)
        listing = read
        read.done = read.result.then((payload) => {
          if (listing !== read) return
          if (!Array.isArray(payload?.revisions)) throw new BoardError('request', 'Invalid revision list.')
          state.list = payload.revisions
          state.loaded = true
          state.loadError = null
          publish()
        }).catch((error) => {
          if (listing !== read) return
          state.loadError = error
          publish()
        }).finally(() => {
          if (listing !== read) return
          listing = null
          if (dirty) return refresh()
        })
        return read.done
      }

      /** Read one revision's content once; a failure can be retried by asking again. */
      function load(id) {
        if (!active) return Promise.resolve()
        const known = state.contents.get(id)
        if (typeof known?.content === 'string') return Promise.resolve()
        if (loading.has(id)) return loading.get(id).done
        const read = boundedAttentionRequest(`${base}/${encodeURIComponent(id)}`, timeoutMs)
        loading.set(id, read)
        state.contents.set(id, { loading: true })
        publish()
        read.done = read.result.then((row) => {
          if (!active) return
          if (row?.id !== id || typeof row.content !== 'string') throw new BoardError('request', 'Invalid revision.')
          state.contents.set(id, { content: row.content })
        }).catch((error) => {
          if (active) state.contents.set(id, { error })
        }).finally(() => {
          loading.delete(id)
          publish()
        })
        return read.done
      }

      function draft(id, text) {
        if (!active || state.pending === id) return
        state.drafts.set(id, String(text))
        publish()
      }

      /** Approve or request changes on one exact revision, as its row showed it. */
      async function decide(id, decision) {
        if (!active || state.pending !== null) return
        const row = state.list.find(item => item.id === id)
        const version = row?.decision?.version
        if (!Number.isSafeInteger(version)) return
        const reason = state.drafts.get(id) ?? ''
        if (decision !== 'approve' && (decision !== 'request-changes' || reason.trim() === '')) return
        stopListing()
        state.pending = id
        state.pendingDecision = decision
        state.errors.delete(id)
        state.decided.delete(id)
        publish()
        try {
          mutation = boundedAttentionRequest(`${base}/${encodeURIComponent(id)}/decision`, timeoutMs, {
            method: 'POST',
            body: reason.trim() === '' ? { decision, expectedVersion: version } : { decision, reason, expectedVersion: version },
          })
          const result = await mutation.result
          if (!active) return
          if (result?.revisionId !== id) throw new BoardError('request', 'Invalid decision.')
          state.list = state.list.map(item => item.id === id ? { ...item, decision: result } : item)
          state.decided.set(id, decision)
          if (state.drafts.get(id) === reason) state.drafts.delete(id)
        } catch (error) {
          if (active) state.errors.set(id, error)
        } finally {
          mutation = null
          state.pending = null
          state.pendingDecision = null
          publish()
          // Also after an error: a stale row needs the newer decision; a lost answer may have saved.
          await refresh()
        }
      }

      /** Read one artifact's source once (M4.1); a failure can be retried by asking again. */
      function loadArtifact(id) {
        if (!active) return Promise.resolve()
        const known = state.artifacts.get(id)
        if (typeof known?.content === 'string') return Promise.resolve()
        if (artifactLoads.has(id)) return artifactLoads.get(id).done
        const read = boundedAttentionRequest(`${artifactBase}/${encodeURIComponent(id)}`, timeoutMs)
        artifactLoads.set(id, read)
        state.artifacts.set(id, { loading: true })
        publish()
        read.done = read.result.then((row) => {
          if (!active) return
          if (row?.id !== id || typeof row.content !== 'string') throw new BoardError('request', 'Invalid artifact.')
          state.artifacts.set(id, { content: row.content })
        }).catch((error) => {
          if (active) state.artifacts.set(id, { error })
        }).finally(() => {
          artifactLoads.delete(id)
          publish()
        })
        return read.done
      }

      function draftFeedback(id, text) {
        if (!active || state.pendingFeedback === id) return
        state.feedbackDrafts.set(id, String(text))
        state.feedbackSent.delete(id)
        publish()
      }

      /** Point the feedback draft of a revision at one of its artifacts, or ('') at the revision itself. */
      function targetFeedback(id, artifactId) {
        if (!active || state.pendingFeedback === id) return
        if (artifactId === '' || artifactId === null || artifactId === undefined) state.feedbackTargets.delete(id)
        else state.feedbackTargets.set(id, String(artifactId))
        publish()
      }

      /** Save the feedback draft on exactly this revision (M4.1). */
      async function sendFeedback(id) {
        if (!active || state.pendingFeedback !== null) return
        const row = state.list.find(item => item.id === id)
        if (row === undefined) return
        const text = state.feedbackDrafts.get(id) ?? ''
        if (text.trim() === '') return
        // The target is picked from this row's own artifacts; the Host refuses any other.
        const artifactId = state.feedbackTargets.get(id) ?? ''
        stopListing()
        state.pendingFeedback = id
        state.feedbackErrors.delete(id)
        state.feedbackSent.delete(id)
        publish()
        try {
          feedbackMutation = boundedAttentionRequest(`${base}/${encodeURIComponent(id)}/feedback`, timeoutMs, {
            method: 'POST',
            body: artifactId === '' ? { text } : { text, artifactId },
          })
          const result = await feedbackMutation.result
          if (!active) return
          const entry = result?.feedback
          if (entry?.revisionId !== id || typeof entry.id !== 'string') throw new BoardError('request', 'Invalid feedback.')
          state.list = state.list.map(item => item.id === id
            ? { ...item, feedback: [...(Array.isArray(item.feedback) ? item.feedback : []).filter(other => other?.id !== entry.id), entry] }
            : item)
          state.feedbackSent.set(id, true)
          if (state.feedbackDrafts.get(id) === text) state.feedbackDrafts.delete(id)
        } catch (error) {
          if (active) state.feedbackErrors.set(id, error)
        } finally {
          feedbackMutation = null
          state.pendingFeedback = null
          publish()
          // Also after an error: a lost answer may have saved.
          await refresh()
        }
      }

      return { refresh, load, draft, decide, loadArtifact, draftFeedback, targetFeedback, sendFeedback, dispose: () => {
        active = false
        stopListing()
        mutation?.cancel()
        feedbackMutation?.cancel()
        for (const read of loading.values()) read.cancel()
        loading.clear()
        for (const read of artifactLoads.values()) read.cancel()
        artifactLoads.clear()
      } }
    }

    /** The card handler for a project's revisions, or undefined while the list belongs to another project. */
    function revisionsHandle(projectId, view, revisions) {
      return projectId !== null && view?.project?.projectId === projectId && revisions?.state?.projectId === projectId
        ? { state: revisions.state, controls: revisions.controls } : undefined
    }

    /** One task's revisions, grouped by type in board order (the list arrives sorted by version). */
    function revisionGroups(list, taskId) {
      const rows = (Array.isArray(list) ? list : []).filter(row => row?.taskId === taskId && REVISION_TYPES.includes(row.type))
      return REVISION_TYPES.map(type => ({ type, rows: rows.filter(row => row.type === type) })).filter(group => group.rows.length > 0)
    }

    /** `approve`, `request-changes`, or `undecided` for a summary row. */
    function decisionState(row) {
      const current = row?.decision?.current?.decision
      return current === 'approve' || current === 'request-changes' ? current : 'undecided'
    }

    /**
     * A line diff of two texts (LCS over the lines between the common prefix
     * and suffix). `null` when the middle is too large to compare.
     * @param {string} before @param {string} after
     * @returns {{ kind: 'same'|'add'|'del', text: string }[] | null}
     */
    function lineDiff(before, after) {
      const a = String(before).split('\n')
      const b = String(after).split('\n')
      let start = 0
      while (start < a.length && start < b.length && a[start] === b[start]) start += 1
      let endA = a.length
      let endB = b.length
      while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA -= 1
        endB -= 1
      }
      const n = endA - start
      const m = endB - start
      if (n * m > MAX_DIFF_CELLS) return null
      const width = m + 1
      const table = new Uint32Array((n + 1) * width)
      for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
          table[i * width + j] = a[start + i] === b[start + j]
            ? table[(i + 1) * width + j + 1] + 1
            : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
        }
      }
      const ops = a.slice(0, start).map(text => ({ kind: 'same', text }))
      let i = 0
      let j = 0
      while (i < n && j < m) {
        if (a[start + i] === b[start + j]) {
          ops.push({ kind: 'same', text: a[start + i] })
          i += 1
          j += 1
        } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
          ops.push({ kind: 'del', text: a[start + i] })
          i += 1
        } else {
          ops.push({ kind: 'add', text: b[start + j] })
          j += 1
        }
      }
      for (; i < n; i += 1) ops.push({ kind: 'del', text: a[start + i] })
      for (; j < m; j += 1) ops.push({ kind: 'add', text: b[start + j] })
      for (const text of a.slice(endA)) ops.push({ kind: 'same', text })
      return ops
    }

    /** POST a task action and adopt the returned view (the stream confirms it). */
    function taskRequest(store, taskId, action, body, projectId) {
      return mutate(store, projectId, `/tasks/${encodeURIComponent(taskId)}/${action}`, {
        body: { projectId, ...body },
      })
    }

    /**
     * POST /tasks/:id/start. The answer is `{ sessionId, worktree?, branch?,
     * kickoff }`, not a BoardView, so the store keeps its view (the stream
     * brings the claim). Reports work like `taskRequest`.
     * @param {any} store
     * @param {string} taskId
     * @param {{ mode: 'new' | 'current', sessionId?: string }} body
     * @param {string | null} projectId
     */
    async function startRequest(store, taskId, body, projectId) {
      if (store === null || projectId === null || projectId === '') throw new BoardError('missing-project', 'No project selected.')
      report(store, true)
      try {
        return await request(`/tasks/${encodeURIComponent(taskId)}/start`, { method: 'POST', body: { projectId, ...body } })
      } finally {
        report(store, false)
      }
    }

    /**
     * `{ start: true }` from GET /capabilities, kept for the page load. Only a
     * yes is cached: a no or a failure is asked again on the next mount.
     */
    let CAPABILITIES = null

    /** @param {{ refresh?: boolean }} [options] @returns {Promise<{ start: boolean }>} */
    async function loadCapabilities({ refresh = false } = {}) {
      if (CAPABILITIES !== null && !refresh) return CAPABILITIES
      let start = false
      try {
        const payload = await request('/capabilities')
        start = payload?.start === true
      } catch {
        start = false
      }
      CAPABILITIES = start ? { start: true } : null
      return { start }
    }

    const START_OPEN_ATTEMPTS = 5
    const START_OPEN_DELAY_MS = 400
    const sleep = (ms) => new Promise(resolve => globalThis.setTimeout(resolve, ms))

    /**
     * Open a session the Host just created: the client may not list it yet, so
     * `{ ok: false }` is retried up to five attempts, 400 ms apart. Never rejects.
     * Once `isCancelled()` is true no further attempt is made, and the answer is
     * `{ ok: false, code: 'cancelled' }`, which callers do not report.
     * @param {(sessionId: string) => Promise<{ ok: boolean, code?: string }>} openSession
     * @param {string} sessionId
     * @param {{ wait?: (ms: number) => Promise<unknown>, isCancelled?: () => boolean }} [options]
     */
    async function openWithRetry(openSession, sessionId, { wait = sleep, isCancelled = () => false } = {}) {
      let result = { ok: false, code: 'open-failed' }
      for (let attempt = 1; attempt <= START_OPEN_ATTEMPTS; attempt += 1) {
        if (isCancelled()) return { ok: false, code: 'cancelled' }
        try {
          result = await openSession(sessionId)
        } catch (error) {
          result = { ok: false, code: String(error?.message ?? 'open-failed') }
        }
        if (result?.ok !== false || attempt === START_OPEN_ATTEMPTS) return result
        await wait(START_OPEN_DELAY_MS)
      }
      return result
    }

    /** POST /reload: re-read the base branch now. */
    function reloadProject(store, projectId) {
      return mutate(store, projectId, '/reload', { body: { projectId } })
    }

    /** PUT /projects/:projectId/settings. */
    function saveSettings(store, projectId, settings) {
      return mutate(store, projectId, `/projects/${encodeURIComponent(projectId)}/settings`, {
        method: 'PUT',
        body: settings,
      })
    }

    /** GET /projects. */
    async function loadProjects() {
      const payload = await request('/projects')
      return (Array.isArray(payload?.projects) ? payload.projects : []).filter(project => (
        project !== null && typeof project === 'object' && typeof project.projectId === 'string'
      ))
    }

    /** What a surface with no Session and no picked project reads. */
    const NO_STORE = Object.freeze({
      key: 'none', sessionId: null, projectId: null, view: null,
      loadError: new BoardError('missing-session', 'This tab needs a Session to resolve its project.'),
      streamError: null, connected: false, reconnectDelayMs: null, attached: false,
    })

    /** The React seat over one store; attaches for the component's lifetime. */
    function useBoard(store) {
      const state = useSyncExternalStore(
        (listener) => store === null ? () => {} : subscribeTo(store, listener),
        () => store?.snapshot ?? NO_STORE,
        () => store?.snapshot ?? NO_STORE,
      )
      useEffect(() => {
        if (store === null) return undefined
        attach(store)
        return () => detach(store)
      }, [store])
      return state
    }

    /* ── styles (theme tokens only, one <style> id) ───────────────────────── */

    const STYLE_ID = 'dsh-roadmap-board-style'
    const CSS = `
.rb-root{box-sizing:border-box;display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow-y:auto;gap:10px;padding:12px;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.rb-muted{color:var(--dsw-alias-label-secondary)}
.rb-caption{color:var(--dsw-alias-label-tertiary)}
.rb-grow{flex:1 1 auto;min-width:0}
.rb-row{display:flex;align-items:center;gap:6px;min-width:0}
.rb-wrap{flex-wrap:wrap;row-gap:4px}
.rb-start{margin-top:6px;gap:8px}
.rb-attention,.rb-attention-item,.rb-attention-form{display:flex;flex-direction:column;gap:6px;align-items:stretch}
.rb-attention-item{border-top:1px solid var(--dsw-alias-border-l1);padding-top:6px}
.rb-attention-item .rb-btn{align-self:flex-start}
.rb-attention-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.rb-attention-text:empty{margin:0}
.rb-card{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);padding:10px}
.rb-section-title{margin:0;font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--dsw-alias-label-secondary)}
.rb-title{margin:0;font-size:14px;font-weight:600;line-height:1.3}
.rb-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.rb-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:24px;padding:0 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;font:inherit;font-size:12px;white-space:nowrap}
.rb-btn:hover:not(:disabled):not([aria-disabled=true]){background:var(--dsw-alias-interactive-bg-hover)}
.rb-btn:disabled{cursor:not-allowed;opacity:.45}
.rb-btn:focus-visible,.rb-milestone-head:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:1px}
.rb-btn-primary{background:var(--dsw-alias-button-primary-fill);border-color:transparent;color:var(--dsw-alias-label-primary-foreground);padding:0 10px}
.rb-btn-primary:hover:not(:disabled):not([aria-disabled=true]){background:var(--dsw-alias-button-primary-hover)}
.rb-btn-link{height:auto;padding:0;border:0;background:transparent;color:var(--dsw-alias-link);max-width:100%;overflow:hidden;text-overflow:ellipsis;justify-content:flex-start}
.rb-btn-link:hover:not(:disabled):not([aria-disabled=true]){background:transparent;text-decoration:underline}
.rb-btn-icon{width:24px;padding:0}
.rb-input{box-sizing:border-box;width:100%;min-height:26px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);padding:4px 8px;font:inherit;font-size:12px}
.rb-input:focus{outline:none;border-color:var(--dsw-alias-border-l2)}
textarea.rb-input{min-height:54px;resize:vertical}
.rb-select{box-sizing:border-box;max-width:100%;height:24px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:0 4px}
.rb-label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:var(--dsw-alias-label-secondary);min-width:0}
.rb-bar{position:relative;display:inline-block;height:4px;border-radius:999px;background:var(--dsw-alias-fill-l1);overflow:hidden;flex:1 1 48px;min-width:40px;vertical-align:middle}
.rb-bar-sm{height:3px}
.rb-bar-fill{position:absolute;inset:0 auto 0 0;border-radius:999px;background:var(--dsw-alias-state-success-primary)}
.rb-bar-in_progress .rb-bar-fill{background:var(--dsw-alias-state-business-primary)}
.rb-bar-review .rb-bar-fill{background:var(--dsw-alias-state-warn-primary)}
.rb-bar-blocked .rb-bar-fill{background:var(--dsw-alias-state-error-primary)}
.rb-badge{display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 6px;border-radius:999px;border:1px solid currentColor;background:var(--dsw-alias-bg-base);font-size:10px;font-weight:600;letter-spacing:.03em;text-transform:uppercase;white-space:nowrap;flex:none}
.rb-st-todo{color:var(--dsw-alias-label-secondary)}
.rb-st-in_progress{color:var(--dsw-alias-state-business-primary)}
.rb-st-review{color:var(--dsw-alias-state-warn-primary)}
.rb-st-blocked{color:var(--dsw-alias-state-error-primary)}
.rb-st-done{color:var(--dsw-alias-state-success-primary)}
.rb-st-dropped{color:var(--dsw-alias-label-tertiary)}
.rb-dropped{margin:8px 12px;flex:none}.rb-dropped-list{margin:6px 0 0;padding-left:18px;max-height:200px;overflow:auto}.rb-dropped-open .rb-kb-glyph{transform:rotate(90deg)}.rb-kb-flag-dropped{color:var(--dsw-alias-state-warn-primary)}
.rb-dot{display:inline-block;width:6px;height:6px;border-radius:999px;flex:none;background:currentColor}
.rb-counts{display:inline-flex;gap:6px;flex-wrap:wrap;font-size:11px}
.rb-count{display:inline-flex;align-items:center;gap:3px;white-space:nowrap}
.rb-chip{display:inline-flex;align-items:center;gap:3px;height:18px;padding:0 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-tertiary);font-size:10px;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.rb-chip-done{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-secondary)}
.rb-milestone{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.rb-milestone-head{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;padding:8px 10px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.rb-milestone-head:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rb-milestone-body{display:flex;flex-direction:column;gap:8px;padding:0 10px 10px}
.rb-caret{display:inline-block;width:10px;flex:none;color:var(--dsw-alias-label-secondary)}
.rb-caret-open{transform:rotate(90deg)}
.rb-task{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);padding:8px 9px}
.rb-task-review{border-color:var(--dsw-alias-state-warn-secondary)}
.rb-task-head{display:flex;align-items:flex-start;gap:6px}
.rb-task-title{font-weight:600;min-width:0}
.rb-task-meta{display:flex;flex-wrap:wrap;gap:2px 10px;margin-top:3px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.rb-desc{display:flex;flex-direction:column;align-items:flex-start;gap:2px;margin-top:4px}
.rb-review{margin-top:8px;padding:7px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-state-warn-secondary);background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:6px}
.rb-pre{margin:0;max-height:200px;overflow:auto;white-space:pre-wrap;font:inherit;font-size:12px}
.rb-actions{position:relative;flex:none}
.rb-menu{position:absolute;right:0;top:26px;z-index:5;min-width:140px;padding:4px;border-radius:var(--dsw-radius-md);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);box-shadow:0 8px 24px var(--dsw-alias-bg-mask-1);display:flex;flex-direction:column}
.rb-menu-item{display:flex;align-items:center;box-sizing:border-box;width:100%;height:26px;padding:0 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;text-align:left;cursor:pointer;white-space:nowrap}
.rb-menu-item:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.rb-menu-item:disabled{color:var(--dsw-alias-label-tertiary);cursor:not-allowed}
.rb-menu-item-danger{color:var(--dsw-alias-state-error-primary)}
.rb-menu-item-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.rb-errors{border:1px solid var(--dsw-alias-state-error-primary);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);padding:8px 10px}
.rb-error-list{margin:4px 0 0;padding-left:16px;display:flex;flex-direction:column;gap:2px}
.rb-error-code{color:var(--dsw-alias-state-error-primary);font-weight:600}
.rb-notice{margin:0;padding:6px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}
.rb-notice-error{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.rb-agents{display:flex;flex-direction:column;gap:6px}
.rb-agent-dir{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.rb-agent-dir-row{display:flex;flex-direction:column;gap:2px;padding:6px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.rb-agent-form{display:flex;flex-direction:column;gap:6px}
.rb-agent-status{font-size:11px;color:var(--dsw-alias-label-secondary)}
.rb-agent-status-ready{color:var(--dsw-alias-state-success-primary)}
.rb-agent-model-field{align-self:flex-start;max-width:100%}
.rb-agent-status-not-assigned,.rb-agent-status-model-unavailable{color:var(--dsw-alias-state-warn-primary)}
.rb-agent-status-invalid,.rb-agent-link-conflict{color:var(--dsw-alias-state-error-primary)}
.rb-agent-link-linked{color:var(--dsw-alias-state-success-primary)}
.rb-btn-danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.rb-btn-danger:hover{background:var(--dsw-alias-interactive-bg-hover-danger)}
.rb-integrate{margin-top:6px;padding:6px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1)}
.rb-integrate-head{margin:0;font-weight:600}
.rb-integrate-merged .rb-integrate-head{color:var(--dsw-alias-state-success-primary)}
.rb-integrate-conflict .rb-integrate-head,.rb-integrate-check-failed .rb-integrate-head{color:var(--dsw-alias-state-error-primary)}
.rb-integrate-blocked .rb-integrate-head{color:var(--dsw-alias-state-warn-primary)}
.rb-integrate-detail{max-height:180px;overflow:auto}
.rb-integrate-steps{margin:4px 0;padding-left:18px}
.rb-notice-ok{border-color:var(--dsw-alias-state-success-secondary);color:var(--dsw-alias-label-primary)}
.rb-timeline{list-style:none;margin:6px 0 0;padding:0;display:flex;flex-direction:column;gap:2px;max-height:320px;overflow:auto}
.rb-timeline-row{display:grid;grid-template-columns:auto auto 1fr;gap:1px 6px;align-items:baseline;padding:3px 0;border-top:1px solid var(--dsw-alias-border-l1);font-size:11px}
.rb-timeline-row:first-child{border-top:0}
.rb-timeline-text{grid-column:1 / -1;white-space:pre-wrap;color:var(--dsw-alias-label-secondary);padding-left:2px}
.rb-agents{margin-top:6px;padding:6px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.rb-agent-list{list-style:none;margin:4px 0 0;padding:0;display:flex;flex-direction:column;gap:2px}
.rb-agent{display:flex;align-items:center;gap:6px;min-width:0;font-size:11px}
.rb-agent-name{flex:0 1 auto;min-width:0;font-weight:600}
.rb-agent-model{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-agent-state{flex:none;white-space:nowrap}
.rb-agent-working{color:var(--dsw-alias-state-success-primary)}
.rb-agent-idle{color:var(--dsw-alias-label-tertiary)}
.rb-status{display:inline-flex;align-items:center;gap:4px;font-size:11px;white-space:nowrap;color:var(--dsw-alias-state-success-primary)}
.rb-status-off{color:var(--dsw-alias-label-secondary)}
.rb-status-error{color:var(--dsw-alias-state-error-primary)}
.rb-criteria{flex-direction:column;gap:1px}
.rb-criteria-lines{display:flex;flex-direction:column;min-width:0;color:var(--dsw-alias-label-primary)}
.rb-criteria-line{white-space:pre-wrap}
.rb-feedback-entry{padding:0 10px 8px}
.rb-feedback,.rb-feedback-form,.rb-feedback-draft,.rb-feedback-error{display:flex;flex-direction:column;gap:6px;align-items:stretch}
.rb-feedback-item{display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--dsw-alias-border-l1);padding-top:6px}
.rb-feedback-item .rb-btn,.rb-feedback-error .rb-btn{align-self:flex-start}
.rb-feedback-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.rb-feedback-draft{padding:7px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.rb-feedback-markdown{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);padding:6px}
.rb-revisions{display:flex;flex-direction:column;align-items:stretch;gap:6px;margin-top:4px}
.rb-revisions>.rb-btn-link{align-self:flex-start}
.rb-revision-group{display:flex;flex-direction:column;gap:6px}
.rb-revision-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.rb-revision{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);padding:6px 8px}
.rb-revision-open{display:flex;flex-direction:column;gap:6px;margin-top:6px}
.rb-revision-open .rb-btn{align-self:flex-start}
.rb-revision-body{max-height:320px;padding:6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.rb-compare{display:flex;flex-direction:column;gap:6px}
.rb-qa-results{margin:6px 0 0;padding:0 0 0 18px;display:flex;flex-direction:column;gap:6px}
.rb-qa-result{display:flex;flex-direction:column;gap:4px}
.rb-qa-criterion{white-space:pre-wrap;overflow-wrap:anywhere}
.rb-qa-evidence-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.rb-qa-evidence{display:flex;flex-direction:column;gap:4px;margin-top:4px}
.rb-qa-image{display:block;max-width:100%;height:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base)}
.rb-qa-stale{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.rb-qa-superseded{color:var(--dsw-alias-state-warn-primary)}
.rb-qa-old{opacity:.92}
.rb-diff{list-style:none;margin:0;padding:4px 0;max-height:360px;overflow:auto;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.rb-diff-line{display:grid;grid-template-columns:16px 1fr;padding:0 6px;white-space:pre-wrap}
.rb-diff-mark{user-select:none;color:var(--dsw-alias-label-tertiary)}
.rb-diff-add{color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-fill-l1)}
.rb-diff-del{color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-fill-l1);text-decoration:line-through}
.rb-diff-add .rb-diff-mark,.rb-diff-del .rb-diff-mark{color:inherit}
.rb-kb{position:relative;box-sizing:border-box;display:flex;flex-direction:column;flex:1 1 auto;height:100%;min-height:0;min-width:0;overflow:hidden;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);overflow-wrap:anywhere}
.rb-kb-head{display:flex;flex-direction:column;gap:8px;padding:12px 16px;padding-top:calc(12px + var(--dsh-frame-top-clearance, 0px));border-bottom:1px solid var(--dsw-alias-border-l1)}
.rb-kb-top{position:relative;display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.rb-kb-tools{display:flex;align-items:center;gap:8px;flex:none;margin-left:auto}
.rb-kb-tool{position:relative;width:32px;min-width:32px;height:32px;padding:0;border-radius:var(--dsw-radius-md);color:var(--dsw-alias-label-secondary)}
.rb-kb-tool:hover:not(:disabled):not([aria-disabled=true]){color:var(--dsw-alias-label-primary)}
.rb-kb-tool[aria-disabled=true]{cursor:progress}
.rb-kb-tool[aria-expanded=true],.rb-kb-tool-active{border-color:var(--dsw-alias-border-selected);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.rb-kb .rb-kb-tool:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:2px}
.rb-kb-toolglyph{display:inline-flex}
.rb-kb-badge{position:absolute;top:-6px;right:-6px;box-sizing:border-box;min-width:16px;height:16px;padding:0 4px;border-radius:999px;background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-on-color);font-size:10px;font-weight:700;line-height:16px;text-align:center}
.rb-kb-pop{position:absolute;top:calc(100% + 6px);right:0;z-index:6;box-sizing:border-box;width:min(360px,100%);max-height:min(320px,60vh);overflow:auto;display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:10px;border-radius:var(--dsw-radius-md);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);box-shadow:0 8px 24px var(--dsw-alias-bg-mask-1)}
.rb-kb-noresults{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rb-kb-project{max-width:240px}
.rb-kb-title{margin:0;font-size:15px;font-weight:600;line-height:1.3;min-width:0;max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-kb-ellipsis{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-kb-seg{display:flex;gap:1px;height:6px;flex:0 1 240px;min-width:100px;border-radius:999px;overflow:hidden;background:var(--dsw-alias-interactive-bg-hover)}
.rb-kb-seg>span{display:block;min-width:2px;background:var(--rb-tone)}
.rb-kb-filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rb-kb-search{display:flex;align-items:center;gap:6px;box-sizing:border-box;height:28px;padding:0 8px;flex:1 1 200px;max-width:300px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary)}
.rb-kb-search:focus-within{border-color:var(--dsw-alias-border-selected);outline:2px solid var(--dsw-alias-border-selected);outline-offset:1px}
.rb-kb-search input{flex:1 1 auto;min-width:0;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;outline:none}
.rb-kb-chips{display:flex;gap:4px;flex-wrap:wrap}
.rb-kb-chip{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}
.rb-kb-chip:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rb-kb-chip[aria-pressed=false]{background:transparent;color:var(--dsw-alias-label-tertiary);text-decoration:line-through}
.rb-kb-swatch{width:8px;height:8px;border-radius:2px;flex:none;background:var(--rb-mc)}
.rb-kb-chip[aria-pressed=false] .rb-kb-swatch{background:transparent;box-shadow:inset 0 0 0 1px var(--rb-mc)}
.rb-kb:focus{outline:none}
.rb-kb:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:-2px}
.rb-kb-chip:focus-visible,.rb-kb-card:focus-visible,.rb-kb-expand:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:1px}
.rb-kb-attn{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 10px;border-radius:var(--dsw-radius-md);border:1px solid var(--dsw-alias-state-warn-secondary);background:var(--dsw-alias-bg-layer-1)}
.rb-kb-attn-icon{display:inline-flex;color:var(--dsw-alias-state-warn-primary)}
.rb-kb-notice{margin:8px 16px 0}
.rb-kb-status{padding:16px}
.rb-kb-board{flex:1 1 auto;min-height:0;display:flex;gap:10px;padding:12px 16px;overflow:auto;align-items:flex-start}
.rb-kb-col{--rb-tone:var(--dsw-alias-label-tertiary);box-sizing:border-box;flex:1 1 0;min-width:220px;max-height:100%;display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1)}
.rb-kb-c-locked{--rb-tone:var(--dsw-alias-label-tertiary)}
.rb-kb-c-ready{--rb-tone:var(--dsw-alias-state-success-primary)}
.rb-kb-c-running{--rb-tone:var(--dsw-alias-state-business-primary)}
.rb-kb-c-review{--rb-tone:var(--dsw-alias-state-warn-primary)}
.rb-kb-c-done{--rb-tone:var(--dsw-alias-state-done-primary)}
.rb-kb-colhead{display:flex;align-items:center;gap:6px;padding:8px 10px 2px}
.rb-kb-colname{margin:0;font-size:12px;font-weight:600}
.rb-kb-tone{width:3px;height:14px;border-radius:2px;flex:none;background:var(--rb-tone)}
.rb-kb-colicon{display:inline-flex;color:var(--rb-tone)}
.rb-kb-count{font-size:11px;font-weight:600;padding:0 6px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.rb-kb-hint{margin:0;padding:0 10px 6px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.rb-kb-empty{margin:0;padding:6px 10px 12px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.rb-kb-list{list-style:none;margin:0;padding:2px 8px 10px;display:flex;flex-direction:column;gap:6px;overflow-y:auto;min-height:0}
.rb-kb-collapsed{flex:0 0 44px;min-width:44px;align-self:stretch;max-height:100%}
.rb-kb-expand{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:100%;flex:1 1 auto;padding:10px 0;border:0;border-radius:inherit;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer;writing-mode:vertical-rl}
.rb-kb-expand:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rb-kb-m0{--rb-mc:var(--dsw-alias-state-business-primary)}
.rb-kb-m1{--rb-mc:var(--dsw-alias-state-done-primary)}
.rb-kb-m2{--rb-mc:var(--dsw-alias-state-success-primary)}
.rb-kb-m3{--rb-mc:var(--dsw-alias-state-warn-primary)}
.rb-kb-m4{--rb-mc:var(--dsw-alias-json-tree-property)}
.rb-kb-m5{--rb-mc:var(--dsw-alias-chart-messages)}
.rb-kb-m6{--rb-mc:var(--dsw-alias-state-error-secondary)}
.rb-kb-m7{--rb-mc:var(--dsw-alias-chart-system)}
.rb-kb-card{display:flex;flex-direction:column;gap:6px;padding:8px 9px;border:1px solid var(--dsw-alias-border-l1);border-left:3px solid var(--rb-mc);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);cursor:pointer;transition:border-color .15s,box-shadow .15s}
.rb-kb-card:hover{border-color:var(--dsw-alias-border-l2);border-left-color:var(--rb-mc)}
.rb-kb-card[aria-current=true]{box-shadow:0 0 0 2px var(--dsw-alias-border-selected)}
.rb-kb-cardtop{display:flex;align-items:center;gap:6px;min-width:0}
.rb-kb-tag{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;padding:0 5px;border-radius:4px;border-left:2px solid var(--rb-mc);background:color-mix(in srgb,var(--rb-mc) 16%,transparent);color:var(--dsw-alias-label-primary);white-space:nowrap}
.rb-kb-cardtitle{font-weight:500;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rb-kb-card-done .rb-kb-cardtitle{color:var(--dsw-alias-label-secondary)}
.rb-kb-donemark{display:inline-flex;color:var(--dsw-alias-state-done-primary)}
.rb-kb-avatar{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:50%;flex:none;font-size:9px;font-weight:700;letter-spacing:.02em;background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-on-color)}
.rb-kb-flags{display:flex;flex-wrap:wrap;gap:4px}
.rb-kb-flag{display:inline-flex;align-items:center;gap:3px;height:18px;padding:0 6px;border-radius:999px;border:1px solid currentColor;font-size:11px;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.rb-kb-flag-question{color:var(--dsw-alias-state-business-primary)}
.rb-kb-flag-revision{color:var(--dsw-alias-state-warn-primary)}
.rb-kb-flag-blocked{color:var(--dsw-alias-state-error-primary)}
.rb-kb-flag-waiting{color:var(--dsw-alias-label-secondary);border-color:var(--dsw-alias-border-l2)}
.rb-kb-input{display:inline-flex;align-items:center;gap:4px;color:var(--dsw-alias-state-warn-primary);border-color:currentColor;font-weight:600}
.rb-kb-input-note{font-weight:400;color:var(--dsw-alias-label-secondary)}
.rb-kb-glyph{flex:none}
.rb-kb-drawer{position:absolute;top:0;right:0;bottom:0;z-index:4;box-sizing:border-box;width:min(480px,100%);display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);border-left:1px solid var(--dsw-alias-border-l2);box-shadow:-8px 0 24px var(--dsw-alias-bg-mask-1)}
/* The full board's drawer overlays the board, never the header: the toolbar stays usable beside it. */
.rb-kb-draweropen:not(.rb-kb-compact)>.rb-kb-head{padding-right:calc(16px + min(480px,100%))}
.rb-kb-drawerhead{display:flex;align-items:center;gap:8px;min-width:0;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.rb-kb-colchip{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 7px;border-radius:999px;border:1px solid var(--rb-tone);color:var(--rb-tone);font-size:11px;font-weight:600;white-space:nowrap}
.rb-kb-agents-dialog{box-sizing:border-box;width:min(840px,calc(100% - 32px));max-height:calc(100% - 32px);padding:0;overflow:hidden;color:inherit;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md)}
.rb-kb-agents-dialog[open]{display:flex;flex-direction:column}
.rb-kb-agents-dialog::backdrop{background:var(--dsw-alias-bg-mask-1)}
.rb-kb-drawerbody{flex:1 1 auto;min-height:0;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px}
.rb-kb-sidebar{display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;overflow:clip}
.rb-kb-sidebar-tools{flex:none;display:flex;justify-content:flex-end;padding:4px 10px}
.rb-kb-compact{width:100%;height:auto;overflow:clip auto;overscroll-behavior-x:contain}
.rb-kb-compact .rb-kb-head{padding:8px 10px}
.rb-kb-sidebar .rb-btn,.rb-kb-compact .rb-select,.rb-kb-compact .rb-kb-search,.rb-kb-compact .rb-kb-chip,.rb-kb-compact .rb-kb-expand{min-height:32px}
.rb-kb-jumps{display:flex;flex:none;flex-wrap:wrap;gap:4px;padding:4px 10px}
.rb-kb-compact .rb-kb-jump{min-height:44px;display:inline-flex;align-items:center;gap:4px}
.rb-kb-jump svg{color:var(--rb-tone)}
.rb-kb-compact .rb-kb-board{min-height:min(180px,50vh);padding:8px;overflow-x:auto;overscroll-behavior-x:contain;scroll-snap-type:x mandatory;scroll-padding-inline:8px}
.rb-kb-compact .rb-kb-col{flex:0 0 300px;min-width:0;scroll-snap-align:start}
.rb-kb-compact .rb-kb-collapsed{align-self:flex-start}
/* The compact root scrolls; anchor its drawer to the non-scrolling tab wrapper so it stays in view. */
.rb-kb-sidebar{position:relative}
.rb-kb-sidebar .rb-kb-compact{position:static}
.rb-kb-compact .rb-kb-expand{writing-mode:horizontal-tb;padding:6px 10px}
.rb-kb-compact:focus-visible,.rb-kb-compact .rb-kb-col:focus,.rb-kb-compact button:focus-visible,.rb-kb-sidebar-tools button:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:-2px}
.rb-kb-chatopen:not(.rb-kb-compact)>:not(.rb-kb-chat):not(dialog){margin-right:min(440px,48%)}
.rb-kb-chat{position:absolute;top:0;right:0;bottom:0;z-index:4;box-sizing:border-box;width:min(440px,48%);display:flex;flex-direction:column;min-height:0;min-width:0;background:var(--dsw-alias-bg-base);border-left:1px solid var(--dsw-alias-border-l2)}
.rb-kb-chathead{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;min-width:0;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.rb-kb-chattitle{flex:1 1 120px;min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-kb-chatapprove,.rb-kb-chatintegrate{flex:none;max-height:40%;overflow:auto;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:6px}
.rb-kb-chatintegrate:empty{display:none}
.rb-kb-chatbody{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.rb-kb-chatstate{padding:12px;display:flex;flex-direction:column;gap:8px;align-items:flex-start}
.rb-kb-chat .rb-btn:focus-visible,.rb-kb-chat .rb-select:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:1px}
.rb-master-cards{flex:none;display:flex;flex-direction:column;gap:8px;max-height:45%;overflow:auto;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}.rb-master-card{display:flex;flex-direction:column;gap:6px;padding:8px 10px}.rb-master-pending{border-color:var(--dsw-alias-state-warn-secondary)}.rb-master-state-applied{color:var(--dsw-alias-state-success-primary)}.rb-master-state-stale,.rb-master-state-rejected{color:var(--dsw-alias-label-tertiary)}
.rb-master-warn{margin:0;padding-left:18px;color:var(--dsw-alias-state-warn-primary)}.rb-master-closed{flex:none;padding:4px 12px;max-height:35%;overflow:auto}.rb-master-closed .rb-master-cards{max-height:none;padding:4px 0;border-bottom:0}
.rb-master-diff{margin:0;max-height:240px;overflow:auto;padding:4px 6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;white-space:pre}.rb-master-diff span{display:block}.rb-master-diff .rb-diff-del{text-decoration:none}
.rb-kb-compact.rb-kb-chatopen{flex:1 1 auto;min-height:0;overflow:hidden}
.rb-kb-compact.rb-kb-chatopen>:not(.rb-kb-chat):not(dialog){display:none}
.rb-kb-compact .rb-kb-chat{position:relative;top:auto;right:auto;bottom:auto;width:100%;flex:1 1 auto;min-height:360px;border-left:0}
@media (max-width:900px){.rb-kb-chatopen:not(.rb-kb-compact)>:not(.rb-kb-chat):not(dialog){margin-right:0;visibility:hidden}.rb-kb-chatopen:not(.rb-kb-compact) .rb-kb-chat{width:100%;border-left:0}}
@keyframes rb-kb-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:no-preference){.rb-kb-spin{animation:rb-kb-spin 1s linear infinite}}
@media (prefers-reduced-motion:reduce){.rb-kb *{transition:none!important;animation:none!important}}
`
    let ownsStyle = false

    /** Inject the sheet once per document; a second instance reuses it. */
    function ensureStyles() {
      const head = typeof document === 'undefined' || document === null ? null : document.head
      if (head === null || head === undefined) return
      const existing = typeof document.getElementById === 'function' ? document.getElementById(STYLE_ID) : null
      if (existing !== null && existing !== undefined) {
        if (typeof existing.textContent === 'string' && existing.textContent !== CSS) existing.textContent = CSS
        return
      }
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS
      head.appendChild(style)
      ownsStyle = true
    }

    /** Remove only the sheet this instance added. */
    function removeStyles() {
      if (!ownsStyle) return
      const existing = typeof document?.getElementById === 'function' ? document.getElementById(STYLE_ID) : null
      existing?.remove?.()
      ownsStyle = false
    }

    /* ── components ───────────────────────────────────────────────────────── */

    /** `t`, with a guard for a stubbed locale that echoes keys. */
    function hasCopy(t, key) {
      try {
        return t(key) !== key
      } catch {
        return false
      }
    }

    function ProgressBar({ done, total, status, small, label }) {
      const value = Number(done) || 0
      const max = Number(total) || 0
      const percent = max > 0 ? Math.max(0, Math.min(100, Math.round((value / max) * 100))) : 0
      return h('span', {
        'className': `rb-bar${small === true ? ' rb-bar-sm' : ''}${typeof status === 'string' ? ` rb-bar-${status}` : ''}`,
        'role': 'progressbar',
        'aria-valuemin': 0,
        'aria-valuemax': max,
        'aria-valuenow': value,
        'aria-label': label,
      }, h('span', { className: 'rb-bar-fill', style: { width: `${percent}%` } }))
    }

    function StatusBadge({ status, t }) {
      const known = ['todo', 'in_progress', 'blocked', 'review', 'done', 'dropped'].includes(status) ? status : 'todo'
      return h('span', { className: `rb-badge rb-st-${known}` }, h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), t(`status.${known}`))
    }

    /** in_progress / review / blocked counts next to a milestone bar. */
    function Counts({ tasks, t }) {
      const counts = statusCounts(tasks)
      return h('span', { className: 'rb-counts' }, ['in_progress', 'review', 'blocked'].map(status => h('span', {
        key: status, className: `rb-count rb-st-${status}`, title: t(`status.${status}`),
      },
      h('span', { className: 'rb-dot', 'aria-hidden': 'true' }),
      h('span', { 'aria-label': t(`status.${status}`) }, String(counts[status])))))
    }

    /** The user's copy for a failure code; the Host's message is the tooltip. */
    function ErrorLine({ error, t }) {
      if (error === null || error === undefined) return null
      const code = errorCode(error)
      const message = String(error.message ?? '')
      const key = `error.${code}`
      const text = hasCopy(t, key) ? t(key) : t('error.unknown', { code })
      return h('p', { className: 'rb-notice rb-notice-error', role: 'alert', title: message }, text)
    }

    function SettingsForm({ view, busy, onClose, onSave, onError, t }) {
      const [baseBranch, setBaseBranch] = useState(() => String(view?.project?.baseBranch ?? ''))
      const [roadmapPath, setRoadmapPath] = useState(() => String(view?.project?.roadmapPath ?? ''))
      const [verifyCommand, setVerifyCommand] = useState(() => String(view?.project?.verifyCommand ?? ''))
      const first = useRef(null)
      useEffect(() => {
        if (typeof first.current?.focus === 'function') first.current.focus()
      }, [])
      const submit = (event) => {
        event?.preventDefault?.()
        const patch = {}
        if (baseBranch.trim() !== '' && baseBranch.trim() !== view?.project?.baseBranch) patch.baseBranch = baseBranch.trim()
        if (roadmapPath.trim() !== '' && roadmapPath.trim() !== view?.project?.roadmapPath) patch.roadmapPath = roadmapPath.trim()
        if (verifyCommand.trim() !== String(view?.project?.verifyCommand ?? '')) patch.verifyCommand = verifyCommand.trim()
        if (Object.keys(patch).length === 0) {
          onClose()
          return
        }
        onSave(patch).then(onClose, onError)
      }
      return h('div', {
        className: 'rb-card', id: 'rb-settings', role: 'group', 'aria-label': t('header.settingsTitle'),
      },
      h('div', { className: 'rb-row' },
        h('h3', { className: 'rb-section-title' }, t('header.settingsTitle')),
        h('span', { className: 'rb-grow' }),
        h('button', { type: 'button', className: 'rb-btn', disabled: busy === true, onClick: onClose }, t('header.settingsClose'))),
      h('p', { className: 'rb-caption', style: { margin: '4px 0 6px' } }, t('header.settingsHint')),
      h('form', { onSubmit: submit, style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
        h('label', { className: 'rb-label', htmlFor: 'rb-base-branch' }, t('header.baseBranchLabel'),
          h('input', {
            id: 'rb-base-branch', ref: first, className: 'rb-input', name: 'baseBranch', value: baseBranch,
            autoComplete: 'off', spellCheck: false, disabled: busy === true,
            onChange: (event) => setBaseBranch(String(event.target.value ?? '')),
          })),
        h('label', { className: 'rb-label', htmlFor: 'rb-roadmap-path' }, t('header.roadmapPathLabel'),
          h('input', {
            id: 'rb-roadmap-path', className: 'rb-input', name: 'roadmapPath', value: roadmapPath,
            autoComplete: 'off', spellCheck: false, disabled: busy === true,
            onChange: (event) => setRoadmapPath(String(event.target.value ?? '')),
          })),
        h('label', { className: 'rb-label', htmlFor: 'rb-verify-command' }, t('header.verifyCommandLabel'),
          h('input', {
            id: 'rb-verify-command', className: 'rb-input rb-mono', name: 'verifyCommand', value: verifyCommand,
            autoComplete: 'off', spellCheck: false, disabled: busy === true, maxLength: 1000,
            placeholder: 'npm run check && npm test',
            onChange: (event) => setVerifyCommand(String(event.target.value ?? '')),
          })),
        h('div', { className: 'rb-row', style: { marginTop: '2px' } },
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: busy === true }, t('header.settingsSave')))))
    }

    /** One event line of a timeline (newest first). */
    function TimelineRow({ event, task, t, showTask }) {
      const kind = hasCopy(t, `event.${event.kind}`) ? String(event.kind) : 'note'
      const actor = hasCopy(t, `actor.${event.actor}`) ? String(event.actor) : 'system'
      const text = typeof event.text === 'string' && event.text.trim() !== '' ? event.text : null
      const where = typeof event.worktree === 'string' && event.worktree !== '' ? event.worktree : (typeof event.branch === 'string' ? event.branch : null)
      return h('li', { className: 'rb-timeline-row' },
        h('span', { className: 'rb-mono rb-caption', title: new Date(Number(event.at)).toISOString?.() ?? clockTime(event.at) }, clockTime(event.at)),
        h('span', { className: 'rb-muted' },
          showTask === true ? h('span', null, h('span', { className: 'rb-mono' }, String(task?.id ?? '')), ' · ') : null,
          `${t(`actor.${actor}`)} ${t(`event.${kind}`)}`),
        where === null ? h('span') : h('span', { className: 'rb-caption rb-mono', title: where }, where.split('/').filter(Boolean).slice(-2).join('/')),
        text === null ? null : h('span', { className: 'rb-timeline-text' }, text))
    }

    /** Release / Reopen for one task, shown only where SPEC §5 allows it. */
    function TaskActions({ task, disabled, run, t }) {
      const [open, setOpen] = useState(false)
      const kinds = actionsAllowed(task.status)
      if (kinds.length === 0 || typeof run !== 'function') return null
      const label = t('task.actions', { id: task.id })
      return h('div', { className: 'rb-actions' },
        h('button', {
          type: 'button', className: 'rb-btn rb-btn-icon', 'aria-haspopup': 'menu', 'aria-expanded': open,
          'aria-label': label, title: label, disabled: disabled === true,
          onClick: () => setOpen(value => !value),
        }, '⋯'),
        open === true ? h('div', { className: 'rb-menu', role: 'menu', 'aria-label': label }, kinds.map(kind => h('button', {
          key: kind, type: 'button', role: 'menuitem', disabled: disabled === true,
          className: `rb-menu-item${kind === 'release' ? ' rb-menu-item-danger' : ''}`,
          onClick: () => {
            setOpen(false)
            run(kind, task.id)
          },
        }, t(`task.${kind}`)))) : null)
    }

    /** What Approve or Merge will do; confirming is the human's consent to the deletions (spec §1). */
    function IntegrationConfirmation({ task, project, mode, busy, t, onConfirm, onCancel }) {
      const branch = String(task.target?.branch ?? '')
      const worktree = typeof task.target?.worktree === 'string' && task.target.worktree !== '' ? task.target.worktree : null
      const command = typeof project?.verifyCommand === 'string' ? project.verifyCommand : ''
      const base = String(project?.baseBranch ?? 'main')
      return h('div', { className: 'rb-card rb-integrate-confirm', role: 'group', 'aria-label': t(mode === 'approve' ? 'integrate.confirmTitle' : 'integrate.mergeTitle') },
        h('h4', { className: 'rb-section-title' }, t(mode === 'approve' ? 'integrate.confirmTitle' : 'integrate.mergeTitle')),
        h('ul', { className: 'rb-integrate-steps' },
          h('li', null, t('integrate.rebaseAndMerge', { branch, base })),
          h('li', null, command === '' ? t('integrate.confirmNoCheck') : t('integrate.confirmCheck', { command })),
          worktree === null ? null : h('li', null, t('integrate.confirmRemove', { path: worktree })),
          h('li', null, t('integrate.confirmDelete', { branch }))),
        h('p', { className: 'rb-caption' }, t('integrate.confirmStop')),
        h('div', { className: 'rb-row' },
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', autoFocus: true, onClick: onCancel }, t('integrate.cancel')),
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy === true, onClick: onConfirm },
            mode === 'approve' ? t('integrate.confirmApprove') : t('integrate.confirmMerge'))))
    }

    const INTEGRATION_OUTCOMES = ['merged', 'conflict', 'check-failed', 'blocked']
    const INTEGRATION_STEPS = ['preflight', 'rebase', 'check', 'merge', 'cleanup']
    /** Not-merged outcomes after which the drawer also offers Approve without merging. */
    const FALLBACK_OUTCOMES = ['blocked', 'conflict', 'check-failed']

    /** The running step, or the last outcome with its detail; null when there is neither. */
    function IntegrationStatus({ task, integrating, t }) {
      if (integrating !== null && integrating !== undefined && integrating.taskId === task.id) {
        const step = INTEGRATION_STEPS.includes(integrating.step) ? integrating.step : 'preflight'
        return h('p', { className: 'rb-notice rb-integrate-running', role: 'status' }, t('integrate.running', { step: t(`integrate.step.${step}`) }))
      }
      const last = task.integration
      if (last === null || last === undefined || !INTEGRATION_OUTCOMES.includes(last.outcome)) return null
      const headline = last.outcome === 'merged'
        ? t('integrate.outcome.merged', { commit: String(last.commit ?? '').slice(0, 7) })
        : t(`integrate.outcome.${last.outcome}`)
      return h('div', { className: `rb-integrate rb-integrate-${last.outcome}`, role: last.outcome === 'merged' ? 'status' : 'alert' },
        h('p', { className: 'rb-integrate-head' }, headline),
        h('p', { className: 'rb-caption' }, String(last.text ?? '')),
        typeof last.detail === 'string' && last.detail !== '' ? h('pre', { className: 'rb-pre rb-integrate-detail' }, last.detail) : null)
    }

    /** Review block: the agent's summary, Approve, and a feedback box. */
    function ReviewBox({ task, disabled, onApprove, onFeedback, t, project, integrating }) {
      const [feedback, setFeedback] = useState('')
      const [busy, setBusy] = useState(null)
      const [notice, setNotice] = useState(null)
      const [confirming, setConfirming] = useState(false)
      const running = integrating !== null && integrating !== undefined
      const ownBranch = typeof task.target?.branch === 'string' && task.target.branch !== '' && task.target.branch !== project?.baseBranch
      const locked = disabled === true || busy !== null || running
      const summary = plainText(task.lastSummary)
      const approve = (body = {}) => {
        setNotice(null)
        setConfirming(false)
        setBusy('approve')
        onApprove(task.id, body).then(
          (view) => setNotice(view?.integrating?.taskId === task.id ? t('integrate.started') : ownBranch ? null : t('review.approved')),
          () => setNotice(null),
        ).finally(() => setBusy(null))
      }
      const send = () => {
        const text = feedback.trim()
        if (text === '') return
        setNotice(null)
        setBusy('feedback')
        onFeedback(task.id, text).then(() => {
          setFeedback('')
          setNotice(t('review.feedbackSent'))
        }, () => setNotice(null)).finally(() => setBusy(null))
      }
      return h('div', { className: 'rb-review' },
        h('h4', { className: 'rb-section-title' }, t('review.summary')),
        h('pre', { className: 'rb-pre' }, summary === '' ? '—' : summary),
        h('div', { className: 'rb-row' },
          confirming ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: locked, onClick: ownBranch ? () => setConfirming({ task, project }) : () => approve() },
            busy === 'approve' ? t('review.approving') : t('review.approve')),
          !confirming && ownBranch && FALLBACK_OUTCOMES.includes(task.integration?.outcome)
            ? h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => approve({ merge: false }) }, t('integrate.approveWithoutMerge')) : null,
          notice === null || (notice === t('integrate.started') && integrating?.taskId !== task.id)
            ? null : h('span', { className: 'rb-muted', role: 'status' }, notice)),
        confirming ? h(IntegrationConfirmation, { ...confirming, mode: 'approve', busy: locked, t, onConfirm: () => approve({ confirmation: confirming.task.integrationToken }), onCancel: () => setConfirming(false) }) : null,
        h('label', { className: 'rb-label' }, t('review.feedbackLabel'),
          h('textarea', {
            className: 'rb-input', rows: 3, value: feedback, placeholder: t('review.empty'), disabled: locked,
            'aria-label': t('review.feedbackLabel'),
            onChange: (event) => setFeedback(String(event.target.value ?? '')),
          })),
        h('div', { className: 'rb-row' },
          h('span', { className: 'rb-grow' }),
          h('button', {
            type: 'button', className: 'rb-btn', disabled: locked || feedback.trim() === '', onClick: send,
          }, busy === 'feedback' ? t('review.feedbackSending') : t('review.feedbackSend'))))
    }

    /** Merge for a done task whose branch never reached the base branch. */
    function MergeBox({ task, project, integrating, disabled, onMerge, t }) {
      const [confirming, setConfirming] = useState(false)
      const [busy, setBusy] = useState(false)
      const locked = disabled === true || busy || (integrating !== null && integrating !== undefined)
      const merge = () => {
        setConfirming(false)
        setBusy(true)
        Promise.resolve(onMerge(task.id, { confirmation: confirming.task.integrationToken })).catch(() => {}).finally(() => setBusy(false))
      }
      return h('div', { className: 'rb-merge' },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-caption' }, t('integrate.mergeHint', { base: String(project?.baseBranch ?? 'main') })),
          h('span', { className: 'rb-grow' }),
          confirming ? null : h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => setConfirming({ task, project }) }, t('integrate.merge'))),
        confirming ? h(IntegrationConfirmation, { ...confirming, mode: 'merge', busy: locked, t, onConfirm: merge, onCancel: () => setConfirming(false) }) : null)
    }

    /** Undecided / Approved / Changes requested, as a badge. */
    function DecisionBadge({ row, t }) {
      const known = decisionState(row)
      const tone = known === 'approve' ? 'done' : known === 'request-changes' ? 'review' : 'todo'
      return h('span', { className: `rb-badge rb-st-${tone}` }, h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), t(`revision.status.${known}`))
    }

    /** The type label and version, e.g. `Spec v1`. */
    const revisionLabel = (row, t) => t('revision.label', { type: t(`revision.type.${row.type}`), version: row.version })

    /** A loaded revision body, its loading state, or its load error. */
    function RevisionBody({ entry, t }) {
      if (entry === undefined || entry.loading === true) return h('p', { className: 'rb-caption', role: 'status' }, t('revision.loading'))
      if (entry.error !== undefined) return h(ErrorLine, { error: entry.error, t })
      return h('pre', { className: 'rb-pre rb-revision-body' }, entry.content)
    }

    /** `HTML mockup` / `Mermaid diagram`; an unknown kind shows as stored. */
    const artifactKind = (kind, t) => (kind === 'html' || kind === 'mermaid' ? t(`artifact.kind.${kind}`) : String(kind ?? ''))

    /** M4.1: the artifacts and feedback a summary row lists (never another revision's). */
    const artifactsOf = row => (Array.isArray(row?.artifacts) ? row.artifacts.filter(item => typeof item?.id === 'string') : [])
    const feedbackOf = row => (Array.isArray(row?.feedback) ? row.feedback.filter(item => typeof item?.id === 'string') : [])

    /** One artifact of a revision: kind, title, full ID, author and time; opened, its source as plain text. */
    function ArtifactItemView({ artifact, open, onToggle, state, t }) {
      const title = typeof artifact.title === 'string' ? artifact.title : ''
      const author = typeof artifact.author === 'string' ? artifact.author : ''
      const at = Number.isFinite(artifact.at) ? artifact.at : null
      const entry = state.artifacts?.get(artifact.id)
      return h('li', { className: 'rb-revision rb-artifact', 'data-artifact-id': artifact.id },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-chip' }, artifactKind(artifact.kind, t)),
          h('span', { className: 'rb-task-title' }, title),
          h('span', { className: 'rb-grow' }),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': open,
            'aria-label': open ? t('artifact.hideSource', { title }) : t('artifact.showSource', { title }),
            onClick: onToggle,
          }, open ? t('artifact.hideShort') : t('artifact.showShort'))),
        h('div', { className: 'rb-task-meta' },
          h('span', { className: 'rb-mono', title: t('artifact.id') }, artifact.id),
          author === '' ? null : h('span', { className: 'rb-mono rb-caption', title: author }, t('revision.author', { author: shortSession(author) })),
          at === null ? null : h('span', { className: 'rb-caption', title: new Date(at).toISOString?.() ?? '' }, clockTime(at))),
        open ? h(RevisionBody, { entry, t }) : null)
    }

    function ArtifactItem({ artifact, state, controls, t }) {
      const [open, setOpen] = useState(false)
      return h(ArtifactItemView, {
        artifact, open, state, t,
        onToggle: () => {
          if (!open) void controls?.loadArtifact?.(artifact.id)
          setOpen(value => !value)
        },
      })
    }

    /**
     * M4.1: a revision's artifacts and its feedback (newest first), with the
     * feedback form. Everything here belongs to this revision only.
     */
    function RevisionAttachments({ row, label, state, controls, t }) {
      const artifacts = artifactsOf(row)
      const feedback = [...feedbackOf(row)].reverse()
      const titleOf = id => {
        const artifact = artifacts.find(item => item.id === id)
        return artifact === undefined ? String(id).slice(0, 8) : artifact.title
      }
      const pending = state.pendingFeedback === row.id
      const locked = state.pendingFeedback !== null
      const draft = state.feedbackDrafts?.get(row.id) ?? ''
      const target = state.feedbackTargets?.get(row.id) ?? ''
      return h('div', { className: 'rb-revision-open' },
        h('h5', { className: 'rb-section-title' }, t('artifact.section')),
        artifacts.length === 0
          ? h('p', { className: 'rb-caption' }, t('artifact.none'))
          : h('ul', { className: 'rb-revision-list', 'aria-label': t('artifact.listLabel', { label }) },
              artifacts.map(artifact => h(ArtifactItem, { key: artifact.id, artifact, state, controls, t }))),
        h('h5', { className: 'rb-section-title' }, t('revisionFeedback.section')),
        feedback.length === 0
          ? h('p', { className: 'rb-caption' }, t('revisionFeedback.none'))
          : h('ul', { className: 'rb-timeline', 'aria-label': t('revisionFeedback.listLabel', { label }) }, feedback.map(entry => h('li', {
              key: entry.id, className: 'rb-timeline-row', 'data-feedback-id': entry.id,
            },
              h('span', { className: 'rb-mono rb-caption', title: Number.isFinite(entry.at) ? new Date(entry.at).toISOString() : '' }, clockTime(entry.at)),
              h('span', null, entry.actor === 'human' ? t('actor.human') : String(entry.actor ?? '')),
              h('span', { className: 'rb-caption' }, typeof entry.artifactId === 'string' ? t('revisionFeedback.about', { title: titleOf(entry.artifactId) }) : ''),
              h('span', { className: 'rb-timeline-text' }, String(entry.text ?? ''))))),
        h('form', { className: 'rb-attention-form', onSubmit: (event) => {
          event?.preventDefault?.()
          void controls?.sendFeedback?.(row.id)
        } },
          artifacts.length === 0 ? null : h('label', { className: 'rb-label' }, t('revisionFeedback.target'),
            h('select', {
              className: 'rb-select', value: target, disabled: pending,
              onChange: (event) => controls?.targetFeedback?.(row.id, String(event.target.value ?? '')),
            },
              h('option', { value: '' }, t('revisionFeedback.targetRevision', { label })),
              artifacts.map(artifact => h('option', { key: artifact.id, value: artifact.id }, `${artifactKind(artifact.kind, t)} · ${artifact.title}`)))),
          h('textarea', {
            className: 'rb-input', rows: 2, value: draft, disabled: pending, placeholder: t('revisionFeedback.placeholder'),
            'aria-label': t('revisionFeedback.label', { label }),
            onChange: (event) => controls?.draftFeedback?.(row.id, String(event.target.value ?? '')),
          }),
          h('div', { className: 'rb-row rb-wrap' },
            h('button', { type: 'submit', className: 'rb-btn', disabled: locked || draft.trim() === '' },
              pending ? t('revisionFeedback.sending') : t('revisionFeedback.send', { label })))),
        h('p', { className: 'rb-caption', role: 'status' }, state.feedbackSent?.get(row.id) === true ? t('revisionFeedback.sent', { label }) : ''),
        h(ErrorLine, { error: state.feedbackErrors?.get(row.id) ?? null, t }))
    }

    /**
     * One revision: label, decision, full ID, author and time; opened, its
     * content, artifacts and feedback (M4.1), decision history (newest first)
     * and the decision form.
     */
    function RevisionRowView({ row, expanded, onToggle, state, controls, t }) {
      const pending = state.pending === row.id
      // Without decision storage there is no version to decide against.
      const decidable = Number.isSafeInteger(row.decision?.version)
      const locked = state.pending !== null || !decidable
      const draft = state.drafts.get(row.id) ?? ''
      const label = revisionLabel(row, t)
      const history = Array.isArray(row.decision?.history) ? [...row.decision.history].reverse() : []
      const decided = state.decided.get(row.id)
      const author = typeof row.author === 'string' ? row.author : ''
      const at = Number.isFinite(row.at) ? row.at : null
      const artifactCount = artifactsOf(row).length
      const feedbackCount = feedbackOf(row).length
      return h('li', { className: 'rb-revision', 'data-revision-id': row.id },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-task-title' }, label),
          h(DecisionBadge, { row, t }),
          h('span', { className: 'rb-grow' }),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': expanded,
            'aria-label': expanded ? t('revision.hide', { label }) : t('revision.show', { label }),
            onClick: onToggle,
          }, expanded ? t('revision.hideShort') : t('revision.showShort'))),
        h('div', { className: 'rb-task-meta' },
          h('span', { className: 'rb-mono', title: t('revision.id') }, row.id),
          author === '' ? null : h('span', { className: 'rb-mono rb-caption', title: author }, t('revision.author', { author: shortSession(author) })),
          at === null ? null : h('span', { className: 'rb-caption', title: new Date(at).toISOString?.() ?? '' }, clockTime(at)),
          artifactCount === 0 ? null : h('span', { className: 'rb-chip' }, t('artifact.count', { count: artifactCount })),
          feedbackCount === 0 ? null : h('span', { className: 'rb-chip' }, t('revisionFeedback.count', { count: feedbackCount }))),
        expanded ? h('div', { className: 'rb-revision-open' },
          h(RevisionBody, { entry: state.contents.get(row.id), t }),
          h(RevisionAttachments, { row, label, state, controls, t }),
          h('h5', { className: 'rb-section-title' }, t('revision.history')),
          history.length === 0
            ? h('p', { className: 'rb-caption' }, t('revision.noDecision'))
            : h('ul', { className: 'rb-timeline' }, history.map(entry => h('li', { key: `d-${entry.version}`, className: 'rb-timeline-row' },
                h('span', { className: 'rb-mono rb-caption', title: Number.isFinite(entry.at) ? new Date(entry.at).toISOString() : '' }, clockTime(entry.at)),
                h('span', null, `${t('actor.human')} · ${t(`revision.status.${entry.decision === 'approve' ? 'approve' : 'request-changes'}`)}`),
                h('span'),
                h('span', { className: 'rb-timeline-text' }, typeof entry.reason === 'string' && entry.reason !== '' ? entry.reason : t('revision.noReason'))))),
          h('form', { className: 'rb-attention-form', onSubmit: (event) => {
            event?.preventDefault?.()
            void controls?.decide(row.id, 'request-changes')
          } },
            h('textarea', {
              className: 'rb-input', rows: 2, value: draft, disabled: pending, placeholder: t('revision.reasonHint'),
              'aria-label': t('revision.reasonLabel', { label }),
              onChange: (event) => controls?.draft(row.id, String(event.target.value ?? '')),
            }),
            h('div', { className: 'rb-row rb-wrap' },
              h('button', {
                type: 'button', className: 'rb-btn rb-btn-primary', disabled: locked,
                onClick: () => { void controls?.decide(row.id, 'approve') },
              }, pending && state.pendingDecision === 'approve' ? t('revision.deciding') : t('revision.approve', { label })),
              h('button', { type: 'submit', className: 'rb-btn', disabled: locked || draft.trim() === '' },
                pending && state.pendingDecision === 'request-changes' ? t('revision.deciding') : t('revision.requestChanges', { label })))),
          h('p', { className: 'rb-caption', role: 'status' }, decided === undefined ? '' : t(`revision.decided.${decided}`, { label })),
          h(ErrorLine, { error: state.errors.get(row.id) ?? null, t })) : null)
    }

    function RevisionRow({ row, state, controls, t }) {
      const [expanded, setExpanded] = useState(false)
      return h(RevisionRowView, {
        row, expanded, state, controls, t,
        onToggle: () => {
          if (!expanded) void controls?.load(row.id)
          setExpanded(value => !value)
        },
      })
    }

    /** Revisions never change, so a diff is cached by its two IDs (a few recent pairs). */
    const DIFF_CACHE = new Map()
    function cachedDiff(from, to, before, after) {
      const key = `${from.id}>${to.id}`
      const hit = DIFF_CACHE.get(key)
      if (hit !== undefined && hit.before === before && hit.after === after) return hit.ops
      const ops = lineDiff(before, after)
      DIFF_CACHE.set(key, { before, after, ops })
      if (DIFF_CACHE.size > 8) DIFF_CACHE.delete(DIFF_CACHE.keys().next().value)
      return ops
    }

    /** The changes from one revision to another of the same type. */
    function DiffView({ from, to, state, t }) {
      const before = state.contents.get(from.id)
      const after = state.contents.get(to.id)
      if (typeof before?.content !== 'string' || typeof after?.content !== 'string') {
        const failed = before?.error ?? after?.error
        return failed === undefined ? h('p', { className: 'rb-caption', role: 'status' }, t('revision.loading')) : h(ErrorLine, { error: failed, t })
      }
      const ops = cachedDiff(from, to, before.content, after.content)
      if (ops === null) return h('p', { className: 'rb-notice' }, t('revision.diffTooLarge'))
      const added = ops.filter(op => op.kind === 'add').length
      const removed = ops.filter(op => op.kind === 'del').length
      const mark = { add: '+', del: '−', same: ' ' }
      return h('div', { className: 'rb-diff-wrap' },
        h('p', { className: 'rb-caption', role: 'status' }, added === 0 && removed === 0
          ? t('revision.diffSame') : t('revision.diffSummary', { added, removed })),
        h('ol', { className: 'rb-diff', 'aria-label': t('revision.diffLabel', { from: revisionLabel(from, t), to: revisionLabel(to, t) }) },
          ops.map((op, position) => h('li', { key: `l-${position}`, className: `rb-diff-line rb-diff-${op.kind}` },
            h('span', { className: 'rb-diff-mark', 'aria-label': t(`revision.diff.${op.kind}`) }, mark[op.kind]),
            h('span', null, op.text === '' ? ' ' : op.text)))))
    }

    /** Pick two revisions of one type and show what changed. */
    function CompareView({ rows, fromId, toId, open, onPick, onToggle, state, t }) {
      const from = rows.find(row => row.id === fromId) ?? rows.at(-2)
      const to = rows.find(row => row.id === toId) ?? rows.at(-1)
      const select = (which, value) => h('label', { className: 'rb-label' }, t(`revision.compare.${which}`),
        h('select', {
          className: 'rb-select', value: value.id,
          onChange: (event) => onPick(which, String(event.target.value ?? '')),
        }, rows.map(row => h('option', { key: row.id, value: row.id }, `${revisionLabel(row, t)} · ${row.id.slice(0, 8)}`))))
      return h('div', { className: 'rb-compare' },
        h('div', { className: 'rb-row rb-wrap', style: { alignItems: 'flex-end' } },
          select('from', from),
          select('to', to),
          h('button', { type: 'button', className: 'rb-btn', 'aria-expanded': open, onClick: () => onToggle(from, to) },
            open ? t('revision.compare.hide') : t('revision.compare.show'))),
        open ? (from.id === to.id
          ? h('p', { className: 'rb-caption' }, t('revision.compare.same'))
          : h(DiffView, { from, to, state, t })) : null)
    }

    function CompareBox({ rows, state, controls, t }) {
      const [pick, setPick] = useState({ from: null, to: null, open: false })
      return h(CompareView, {
        rows, state, t, fromId: pick.from, toId: pick.to, open: pick.open,
        onPick: (which, id) => {
          void controls?.load(id)
          setPick(current => ({ ...current, [which]: id }))
        },
        onToggle: (from, to) => {
          if (!pick.open) {
            void controls?.load(from.id)
            void controls?.load(to.id)
          }
          setPick(current => ({ ...current, from: from.id, to: to.id, open: !current.open }))
        },
      })
    }

    /** A task's revisions of every type: collapsed to a count until opened. */
    function RevisionSectionView({ groups, open, onToggle, state, controls, t }) {
      const count = groups.reduce((sum, group) => sum + group.rows.length, 0)
      const waiting = groups.reduce((sum, group) => sum + group.rows.filter(row => decisionState(row) === 'undecided').length, 0)
      return h('div', { className: 'rb-revisions' },
        h('button', { type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': open, onClick: onToggle },
          open ? t('revision.sectionHide', { count, waiting }) : t('revision.sectionShow', { count, waiting })),
        open ? groups.map(group => h('section', { key: group.type, className: 'rb-revision-group', 'aria-label': t(`revision.type.${group.type}`) },
          h('h4', { className: 'rb-section-title' }, t(`revision.type.${group.type}`)),
          h('ul', { className: 'rb-revision-list' }, group.rows.map(row => h(RevisionRow, { key: row.id, row, state, controls, t }))),
          group.rows.length >= 2 ? h(CompareBox, { rows: group.rows, state, controls, t }) : null)) : null,
        open ? h(ErrorLine, { error: state.loadError, t }) : null)
    }

    function RevisionSection({ groups, state, controls, t }) {
      const [open, setOpen] = useState(false)
      return h(RevisionSectionView, { groups, open, state, controls, t, onToggle: () => setOpen(value => !value) })
    }

    /** Bounds for a rendered agent tree (a damaged payload must not hang the card). */
    const AGENT_MAX_DEPTH = 32
    const AGENT_MAX_ROWS = 200

    /**
     * The agent rows of a task's `activity` tree, depth first, each with its
     * depth. A node without a session id is dropped with its subtree.
     * @returns {{ node: object, depth: number }[]}
     */
    function agentRowsOf(activity) {
      const rows = []
      const visit = (node, depth) => {
        if (rows.length >= AGENT_MAX_ROWS || depth > AGENT_MAX_DEPTH) return
        if (node === null || typeof node !== 'object' || typeof node.sessionId !== 'string' || node.sessionId === '') return
        rows.push({ node, depth })
        if (Array.isArray(node.children)) for (const child of node.children) visit(child, depth + 1)
      }
      visit(activity, 0)
      return rows
    }

    /** "provider/model (effort)", or what of it is known. */
    function agentModelText(node) {
      const str = (value) => (typeof value === 'string' && value !== '' ? value : null)
      const model = str(node.model)
      if (model === null) return null
      const provider = str(node.provider)
      const effort = str(node.effort)
      return `${provider === null ? '' : `${provider}/`}${model}${effort === null ? '' : ` (${effort})`}`
    }

    /** One agent: state dot, name (opens its session), model, preset, state. */
    function AgentRow({ node, depth, handlers, t }) {
      const state = node.state === 'working' ? 'working' : 'idle'
      const name = typeof node.name === 'string' && node.name !== '' ? node.name : shortSession(node.sessionId)
      const model = agentModelText(node)
      const preset = typeof node.preset === 'string' && node.preset !== '' ? node.preset : null
      const canOpen = typeof handlers?.openSession === 'function'
      const open = () => {
        void Promise.resolve(handlers.openSession(node.sessionId)).then((result) => {
          if (result !== undefined && result !== null && result.ok !== true) handlers.onFailure?.(result)
        })
      }
      return h('li', {
        className: 'rb-agent', 'data-session': node.sessionId, 'data-depth': depth, 'data-state': state,
        style: { paddingLeft: `${depth * 14}px` },
      },
      depth > 0 ? h('span', { className: 'rb-caption', 'aria-hidden': 'true' }, '└') : null,
      h('span', { className: `rb-dot rb-agent-${state}`, 'aria-hidden': 'true' }),
      canOpen
        ? h('button', { type: 'button', className: 'rb-btn rb-btn-link rb-agent-name', title: t('activity.open', { name }), onClick: open }, name)
        : h('span', { className: 'rb-agent-name', title: node.sessionId }, name),
      model === null ? null : h('span', { className: 'rb-mono rb-caption rb-agent-model', title: model }, model),
      preset === null ? null : h('span', { className: 'rb-caption' }, t('activity.preset', { preset })),
      h('span', { className: 'rb-grow' }),
      h('span', { className: `rb-agent-state rb-agent-${state}` }, t(`activity.${state}`)))
    }

    /** The live tree of agents working on a claimed task. */
    function AgentTree({ activity, handlers, t }) {
      const rows = agentRowsOf(activity)
      if (rows.length === 0) return null
      return h('div', { className: 'rb-agents' },
        h('h4', { className: 'rb-section-title' }, t('activity.title')),
        h('ul', { className: 'rb-agent-list', 'aria-label': t('activity.title') }, rows.map(({ node, depth }) => h(AgentRow, {
          key: `${node.sessionId}-${depth}`, node, depth, handlers, t,
        }))))
    }

    /** One task: ID, title, badge, claim facts, dependencies, text, timeline. */
    function TaskCard({ task, milestoneId, index, now, disabled, handlers, t, expanded }) {
      // The Kanban drawer opens a card with its description and timeline shown.
      const [showDescription, setShowDescription] = useState(expanded === true)
      const [showTimeline, setShowTimeline] = useState(expanded === true)
      const description = plainText(task.description)
      const depends = (Array.isArray(task.depends) ? task.depends : []).filter(id => typeof id === 'string')
      const claimant = typeof task.claim?.sessionId === 'string' && task.claim.sessionId !== '' ? task.claim.sessionId : null
      const timeline = timelineOfTask(task)
      const updated = updatedAtOf(task)
      const worktree = typeof task.claim?.worktree === 'string' && task.claim.worktree !== '' ? task.claim.worktree : null
      const branch = typeof task.claim?.branch === 'string' && task.claim.branch !== '' ? task.claim.branch : null
      const doneWhen = typeof task.doneWhen === 'string' && task.doneWhen.trim() !== '' ? plainText(task.doneWhen) : null
      const title = String(task.title ?? '')
      const canOpen = typeof handlers?.openSession === 'function' && claimant !== null
      const children = []

      children.push(h('div', { key: 'head', className: 'rb-task-head' },
        h('div', { className: 'rb-grow' },
          h('div', { className: 'rb-row rb-wrap' },
            h('span', { className: 'rb-mono rb-caption' }, String(task.id)),
            h('span', { className: 'rb-task-title' }, title),
            h('span', { className: 'rb-grow' }),
            h(StatusBadge, { status: task.status, t })),
          h('div', { className: 'rb-task-meta' },
            branch === null
              ? h('span', { className: 'rb-caption' }, t('task.noBranch'))
              : h('span', { className: 'rb-mono', title: t('task.branch', { branch }) }, `⎇ ${branch}`),
            worktree === null ? null : h('span', {
              className: 'rb-mono rb-caption', title: t('task.worktree', { path: worktree }),
            }, worktree.split('/').filter(Boolean).slice(-2).join('/')),
            claimant === null ? null : (canOpen
              ? h('button', {
                  type: 'button', className: 'rb-btn rb-btn-link rb-mono',
                  title: t('task.claimantOpen', { id: claimant }),
                  onClick: () => {
                    // Closed (deleted, or another device's session): say so inline.
                    void Promise.resolve(handlers.openSession(claimant)).then((result) => {
                      if (result !== undefined && result !== null && result.ok !== true) handlers.onFailure?.(result)
                    })
                  },
                }, shortSession(claimant))
              : h('span', { className: 'rb-mono', title: claimant }, shortSession(claimant))),
            h('span', { className: 'rb-caption' }, t('task.updated', { time: relativeTime(updated, now, t) })))),
        h(TaskActions, { task, disabled, run: handlers?.run, t })))

      // Start / Claim here: only for a todo task with no claim and every dependency done.
      const claimable = task.status === 'todo' && (task.claim === null || task.claim === undefined)
        && depends.every(id => index instanceof Map && index.get(id)?.status === 'done')
      if (claimable && typeof handlers?.start === 'function') {
        const ownTaskId = typeof handlers.ownTaskId === 'string' ? handlers.ownTaskId : null
        children.push(h('div', { key: 'start', className: 'rb-row rb-start' },
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', disabled: disabled === true, title: t('task.startHint'),
            onClick: () => handlers.start(task.id, 'new'),
          }, handlers.startingId === task.id ? t('task.starting') : t('task.start')),
          typeof handlers.claimHere !== 'function' ? null : h('button', {
            type: 'button', className: 'rb-btn rb-btn-link',
            disabled: disabled === true || ownTaskId !== null,
            title: ownTaskId !== null ? t('task.claimHereHasClaim', { id: ownTaskId }) : t('task.claimHereHint'),
            onClick: () => handlers.claimHere(task.id),
          }, t('task.claimHere'))))
      }

      if (task.activity !== null && typeof task.activity === 'object') {
        children.push(h(AgentTree, { key: 'agents', activity: task.activity, handlers, t }))
      }

      if (depends.length > 0) {
        children.push(h('div', { key: 'depends', className: 'rb-row rb-wrap', style: { marginTop: '4px' } },
          h('span', { className: 'rb-caption' }, `${t('task.depends')}:`),
          depends.map((id) => {
            const target = index instanceof Map ? index.get(id) : undefined
            const done = target?.status === 'done'
            return h('span', {
              key: `dep-${id}`,
              className: `rb-chip${done ? ' rb-chip-done' : ''}`,
              title: typeof target?.title === 'string' && target.title !== '' ? `${id}: ${target.title}` : id,
              'data-done': done ? 'true' : 'false',
            }, done ? '✓' : '○', id)
          })))
      }

      if (description !== '') {
        children.push(h('div', { key: 'description', className: 'rb-desc' },
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': showDescription,
            onClick: () => setShowDescription(value => !value),
          }, showDescription ? t('task.descriptionHide') : t('task.descriptionShow')),
          showDescription ? h('pre', { className: 'rb-pre', style: { color: 'inherit' } }, description) : null))
      }

      if (doneWhen !== null) {
        // Multi-line criteria (continuation lines) stack one line per criterion; one line stays inline.
        const lines = doneWhen.split('\n').filter(line => line.trim() !== '')
        children.push(h('div', { key: 'done-when', className: `rb-task-meta${lines.length > 1 ? ' rb-criteria' : ''}` },
          h('span', { className: 'rb-caption' }, `${t('task.doneWhen')}:`),
          lines.length > 1
            ? h('div', { className: 'rb-criteria-lines' }, lines.map((line, position) => h('span', {
                key: `criterion-${position}`, className: 'rb-criteria-line',
              }, line)))
            : h('span', { className: 'rb-criteria-line' }, lines[0] ?? '')))
      }

      // Post-acceptance feedback starts from an accepted task, prefilled with it.
      if (task.status === 'done' && typeof handlers?.openFeedback === 'function' && typeof milestoneId === 'string') {
        children.push(h('div', { key: 'give-feedback', className: 'rb-row', style: { marginTop: '4px' } },
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-link', title: t('feedback.giveHint'),
            onClick: () => handlers.openFeedback(milestoneId, task.id),
          }, t('feedback.give'))))
      }

      const status = h(IntegrationStatus, { key: 'integration', task, integrating: handlers?.integrating ?? null, t })
      children.push(status)

      if (task.status === 'done' && task.mergeable === true && typeof handlers?.merge === 'function') {
        children.push(h(MergeBox, { key: 'merge', task, project: handlers.project, integrating: handlers.integrating ?? null, disabled, onMerge: handlers.merge, t }))
      }

      children.push(h('div', { key: 'timeline', style: { marginTop: '4px' } },
        h('button', {
          type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': showTimeline,
          onClick: () => setShowTimeline(value => !value),
        }, showTimeline
          ? t('task.timelineHide', { count: timeline.length })
          : t('task.timelineShow', { count: timeline.length })),
        showTimeline
          ? (timeline.length === 0
              ? h('p', { className: 'rb-notice', style: { marginTop: '6px' } }, t('timeline.empty'))
              : h('ul', { className: 'rb-timeline' }, timeline.map(event => h(TimelineRow, {
                  key: `evt-${event.seq}`, event, t,
                }))))
          : null))

      const revisions = handlers?.revisions
      const groups = revisions === undefined ? [] : revisionGroups(revisions.state.list, task.id)
      if (groups.length > 0) children.push(h(RevisionSection, { key: 'revisions', groups, state: revisions.state, controls: revisions.controls, t }))
      children.push(...qaCardChildren(handlers, task, t)) // M5.1: client/650-qa-reports.js

      if (task.status === 'review') {
        children.push(h(ReviewBox, {
          key: 'review', task, disabled, t, project: handlers.project, integrating: handlers.integrating,
          onApprove: handlers.approve,
          onFeedback: (id, text) => handlers.feedback(id, text),
        }))
      }

      return h('article', {
        className: `rb-task${task.status === 'review' ? ' rb-task-review' : ''}`,
        'aria-label': `${task.id}: ${title}`,
      }, children)
    }

    /** An expandable milestone row. */
    function MilestoneRow({ milestone, index, now, open, disabled, onToggle, handlers, feedbackCount, inboxOpen, onToggleInbox, inbox, t }) {
      const tasks = Array.isArray(milestone.tasks) ? milestone.tasks : []
      const done = Number(milestone.progress?.done ?? statusCounts(tasks).done)
      const total = Number(milestone.progress?.total ?? tasks.length)
      const label = open ? t('milestones.collapse', { id: milestone.id }) : t('milestones.expand', { id: milestone.id })
      const bodyId = `rb-milestone-${String(milestone.id).replace(/[^\w-]/g, '_')}`
      return h('section', { className: 'rb-milestone' },
        h('button', {
          type: 'button', className: 'rb-milestone-head', 'aria-expanded': open, 'aria-controls': bodyId,
          'aria-label': label, title: label, onClick: () => onToggle(milestone.id),
        },
        h('span', { className: `rb-caret${open ? ' rb-caret-open' : ''}`, 'aria-hidden': 'true' }, '▸'),
        h('span', { className: 'rb-grow' },
          h('span', { className: 'rb-row rb-wrap' },
            h('span', { className: 'rb-mono rb-caption' }, String(milestone.id)),
            h('span', { className: 'rb-task-title' }, String(milestone.title ?? ''))),
          h('span', { className: 'rb-row', style: { marginTop: '4px' } },
            h(ProgressBar, { done, total, small: true, label: t('milestones.progress', { done, total }) }),
            h('span', { className: 'rb-caption' }, t('milestones.progress', { done, total })),
            h(Counts, { tasks, t }))),
        h('span', { className: 'rb-caption' }, t('milestones.tasks', { count: tasks.length }))),
        // Every milestone, 100% ones included, has its inbox entry point and pending count.
        h('div', { className: 'rb-row rb-feedback-entry' },
          h('button', {
            type: 'button', className: 'rb-btn', 'aria-expanded': inboxOpen === true,
            onClick: () => onToggleInbox?.(milestone.id),
          },
          t('feedback.entry'),
          typeof feedbackCount === 'number'
            ? h('span', { className: 'rb-caption' }, t('feedback.pendingCount', { count: feedbackCount }))
            : null)),
        inboxOpen === true && inbox !== null && inbox !== undefined ? h('div', { className: 'rb-milestone-body' }, inbox) : null,
        open
          ? h('div', { className: 'rb-milestone-body', id: bodyId },
              tasks.length === 0
                ? h('p', { className: 'rb-notice' }, t('milestones.noTasks'))
                : tasks.map(task => h(TaskCard, { key: task.id, task, milestoneId: String(milestone.id), index, now, disabled, handlers, t })))
          : null)
    }

    /** ROADMAP.md validation errors (code, message, line). */
    function ErrorsBlock({ errors, t }) {
      const list = Array.isArray(errors) ? errors : []
      if (list.length === 0) return null
      return h('div', { className: 'rb-errors', role: 'alert' },
        h('h3', { className: 'rb-section-title', style: { color: 'inherit' } }, t('errors.title')),
        h('ul', { className: 'rb-error-list' }, list.map((error, position) => h('li', { key: `${error?.code ?? 'error'}-${position}-${error?.line ?? ''}` },
          h('span', { className: 'rb-error-code rb-mono' }, String(error?.code ?? '')),
          error?.line === undefined || error?.line === null
            ? null
            : h('span', { className: 'rb-caption rb-mono' }, ` · ${t('errors.line', { line: error.line })}`),
          h('span', null, ` — ${String(error?.message ?? '')}`)))))
    }

    /** Ledger state for task IDs ROADMAP.md no longer lists (`orphan-state`). */
    /** BoardView does not change when just a question or acknowledgment is saved. */
    const ATTENTION_REFRESH_MS = 5_000

    /**
     * One project's questions while mounted: polled every
     * {@link ATTENTION_REFRESH_MS} and re-read on every BoardView. No project
     * (null) reads nothing.
     */
    function useAttention(projectId, view) {
      const [state, setState] = useState(emptyAttention)
      const control = useRef(null)
      useEffect(() => {
        if (typeof projectId !== 'string' || projectId === '') return undefined
        const active = createAttention(projectId, setState)
        control.current = active
        const timer = setInterval(active.refresh, ATTENTION_REFRESH_MS)
        return () => {
          clearInterval(timer)
          active.dispose()
          if (control.current === active) control.current = null
        }
      }, [projectId])
      // A new BoardView (including a manual reload or SSE frame) also refreshes attention.
      useEffect(() => {
        void control.current?.refresh()
      }, [projectId, view])
      return { state, controls: control.current }
    }

    function AttentionSection({ projectId, view, index, t }) {
      const { state, controls } = useAttention(projectId, view)
      return h(AttentionContent, { index, t, state, controls })
    }

    function AttentionContent({ index, t, state, controls, onChat, inTask = false }) {
      const blockers = [...index.values()].filter(task => task.status === 'blocked' && !task.removed)
      if (blockers.length === 0 && state.questions.length === 0 && state.loadError === null) return null
      const taskLabel = (id) => {
        const title = index.get(id)?.title
        return title ? t('attention.task', { id, title }) : id
      }
      const paragraph = (text) => h('p', { className: 'rb-attention-text' }, text)
      return h('section', { className: 'rb-card rb-attention', 'aria-label': t('attention.title') },
        h('h3', { className: 'rb-section-title' }, t('attention.title')),
        h(ErrorLine, { error: state.loadError, t }),
        state.questions.map(question => {
          const reply = question.reply
          const pending = state.pending.has(question.id)
          const locked = state.pending.size > 0
          const draft = state.drafts.get(question.id) ?? ''
          const task = taskLabel(question.taskId)
          return h('article', { key: question.id, className: 'rb-attention-item' },
            h('h4', { className: 'rb-section-title' }, `${t('attention.question')} · ${task}`),
            paragraph(question.text),
            reply === null ? h('form', { className: 'rb-attention-form', onSubmit: (event) => {
              event.preventDefault()
              void controls?.submit(question.id, 'reply')
            } },
              h('textarea', { className: 'rb-input', rows: 2, disabled: pending, value: draft,
                'aria-label': t('attention.replyLabel', { task, question: question.text }),
                onChange: (event) => controls?.draft(question.id, event.target.value),
              }),
              h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: locked || draft.trim() === '' }, t('attention.send')))
              : paragraph(`${t('attention.saved')} ${reply.text}`),
            reply !== null && draft !== '' && draft !== reply.text ? h('label', { className: 'rb-attention-form' },
              t('attention.unsent'), h('textarea', { className: 'rb-input', rows: 2, readOnly: true, value: draft })) : null,
            h('p', { className: 'rb-attention-text', role: 'status' }, pending ? t('attention.sending')
              : reply === null ? '' : t(`attention.${reply.status}`)),
            h('p', { className: 'rb-attention-text', 'aria-live': 'polite', 'aria-atomic': true },
              question.acknowledgment ? `${t('attention.acknowledgment')} ${question.acknowledgment.text}` : ''),
            reply?.status === 'failed' ? h('button', { type: 'button', className: 'rb-btn', disabled: locked,
              onClick: () => { void controls?.submit(question.id, 'retry') },
            }, t('attention.retry')) : canCheckDelivery(reply) ? h('button', { type: 'button', className: 'rb-btn', disabled: locked,
               onClick: () => { void controls?.submit(question.id, 'reconcile') },
             }, t('attention.check')) : null,
            h(ErrorLine, { error: state.errors.get(question.id) ?? null, t }))
        }),
        blockers.map(task => {
          return h('article', { key: task.id, className: 'rb-attention-item' },
            h('h4', { className: 'rb-section-title' }, `${t('attention.blocker')} · ${taskLabel(task.id)}`),
            // Inside the task drawer the user is already in the task, so the no-chat note says only that.
            inputBadge({ task, onChat, t, noChatKey: inTask ? 'input.noChatHere' : 'input.noChat' }),
            paragraph(task.blockerReason || t('attention.noReason')))
        }))
    }

    /* ── milestone feedback inbox ─────────────────────────────────────────── */

    /** An inline error: our copy, the Host's own message, and Try again when the failure is retryable. */
    function FeedbackError({ error, onRetry, t }) {
      if (error === null || error === undefined) return null
      const code = errorCode(error)
      const key = `error.${code}`
      const message = String(error.message ?? '')
      return h('div', { className: 'rb-notice rb-notice-error rb-feedback-error', role: 'alert' },
        h('span', null, hasCopy(t, key) ? t(key) : t('error.unknown', { code })),
        message === '' ? null : h('span', { className: 'rb-caption rb-feedback-text' }, message),
        isRetryable(error) && typeof onRetry === 'function'
          ? h('button', { type: 'button', className: 'rb-btn', onClick: onRetry }, t('retry'))
          : null)
    }

    /** Pending / Linked / Closed, as a badge (not a roadmap task state). */
    function FeedbackStatus({ status, t }) {
      const known = ['pending', 'linked', 'closed'].includes(status) ? status : 'pending'
      const tone = { pending: 'review', linked: 'done', closed: 'todo' }[known]
      return h('span', { className: `rb-badge rb-st-${tone}` }, h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), t(`feedback.status.${known}`))
    }

    /**
     * The capture form: text (required), optional category, optional done
     * source task, and (while sessions can open) Open an agent session, on by
     * default, so one Send both saves the item and opens its session.
     */
    function CaptureForm({ milestone, state, controls, captureRef, sessions = false, t }) {
      const values = state.drafts.get('capture')
      const busy = state.busy === 'capture'
      const locked = state.busy !== null
      const done = (Array.isArray(milestone.tasks) ? milestone.tasks : []).filter(task => task?.status === 'done')
      const source = typeof values.sourceTaskId === 'string' ? values.sourceTaskId : ''
      const opening = sessions && values.openSession !== false
      return h('form', {
        className: 'rb-feedback-form', 'aria-label': t('feedback.add'),
        onSubmit: (event) => {
          event?.preventDefault?.()
          void controls?.submit('add')
        },
      },
      h('label', { className: 'rb-label' }, t('feedback.sourceLabel'),
        h('select', {
          className: 'rb-select', name: 'sourceTaskId', value: source, disabled: busy,
          onChange: (event) => controls?.draft('capture', { sourceTaskId: String(event.target.value ?? '') }),
        },
        h('option', { value: '' }, t('feedback.sourceNone')),
        done.map(task => h('option', { key: task.id, value: task.id }, `${task.id}: ${String(task.title ?? '')}`)))),
      h('label', { className: 'rb-label' }, t('feedback.categoryLabel'),
        h('select', {
          className: 'rb-select', name: 'category', value: FEEDBACK_CATEGORIES.includes(values.category) ? values.category : '', disabled: busy,
          onChange: (event) => controls?.draft('capture', { category: String(event.target.value ?? '') }),
        },
        h('option', { value: '' }, t('feedback.categoryNone')),
        FEEDBACK_CATEGORIES.map(category => h('option', { key: category, value: category }, t(`feedback.category.${category}`))))),
      h('label', { className: 'rb-label' }, t('feedback.textLabel'),
        h('textarea', {
          className: 'rb-input', name: 'text', rows: 3, value: String(values.text ?? ''), disabled: busy, ref: captureRef,
          placeholder: t('feedback.textPlaceholder'), 'aria-label': t('feedback.textLabel'),
          onChange: (event) => controls?.draft('capture', { text: String(event.target.value ?? '') }),
        })),
      sessions
        ? h('label', { className: 'rb-row rb-feedback-check' },
            h('input', {
              type: 'checkbox', name: 'openSession', checked: opening, disabled: busy,
              onChange: (event) => controls?.draft('capture', { openSession: event.target.checked === true }),
            }),
            h('span', null, t('feedback.openSession')))
        : null,
      h(FeedbackError, { error: state.errors.get('capture') ?? null, t, onRetry: () => { void controls?.retry('capture') } }),
      h('div', { className: 'rb-row' },
        h('span', { className: 'rb-grow' }),
        h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => controls?.cancelCapture() }, t('feedback.cancelForm')),
        h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: locked || !nonBlank(values.text) },
          busy ? t('feedback.saving') : (opening ? t('feedback.saveAndOpen') : t('feedback.save')))))
    }

    /** Link / close / create-follow-up form of one pending item. */
    function ItemForm({ item, kind, milestones, index, state, controls, t }) {
      const key = `${kind}:${item.id}`
      const values = state.drafts.get(key) ?? {}
      const busy = state.busy === item.id
      const locked = state.busy !== null
      const field = (patch) => controls?.draft(key, patch)
      const fields = []
      let ready = false
      let submitLabel = ''
      if (kind === 'link') {
        const tasks = [...index.values()].filter(task => task.removed !== true)
        fields.push(h('label', { key: 'target', className: 'rb-label' }, t('feedback.linkLabel'),
          h('select', {
            className: 'rb-select', name: 'targetTaskId', value: String(values.targetTaskId ?? ''), disabled: busy,
            onChange: (event) => field({ targetTaskId: String(event.target.value ?? '') }),
          },
          h('option', { value: '' }, t('feedback.linkPick')),
          tasks.map(task => h('option', { key: task.id, value: task.id }, t('feedback.linkOption', {
            id: task.id, title: String(task.title ?? ''), status: hasCopy(t, `status.${task.status}`) ? t(`status.${task.status}`) : String(task.status ?? ''),
          }))))))
        ready = nonBlank(values.targetTaskId)
        submitLabel = t('feedback.linkSubmit')
      } else if (kind === 'close') {
        fields.push(h('label', { key: 'reason', className: 'rb-label' }, t('feedback.closeLabel'),
          h('textarea', {
            className: 'rb-input', name: 'reason', rows: 2, value: String(values.reason ?? ''), disabled: busy,
            'aria-label': t('feedback.closeLabel'), onChange: (event) => field({ reason: String(event.target.value ?? '') }),
          })))
        ready = nonBlank(values.reason)
        submitLabel = t('feedback.closeSubmit')
      } else {
        fields.push(
          h('p', { key: 'hint', className: 'rb-caption rb-feedback-text' }, t('feedback.convertHint')),
          h('label', { key: 'title', className: 'rb-label' }, t('feedback.convertTitle'),
            h('input', {
              className: 'rb-input', name: 'title', value: String(values.title ?? ''), disabled: busy, autoComplete: 'off',
              onChange: (event) => field({ title: String(event.target.value ?? '') }),
            })),
          h('label', { key: 'criteria', className: 'rb-label' }, t('feedback.convertCriteria'),
            h('textarea', {
              className: 'rb-input', name: 'criteria', rows: 3, value: String(values.criteria ?? ''), disabled: busy,
              onChange: (event) => field({ criteria: String(event.target.value ?? '') }),
            })),
          h('label', { key: 'destination', className: 'rb-label' }, t('feedback.convertDestination'),
            h('select', {
              className: 'rb-select', name: 'destinationMilestoneId', value: String(values.destinationMilestoneId ?? item.milestoneId), disabled: busy,
              onChange: (event) => field({ destinationMilestoneId: String(event.target.value ?? '') }),
            }, milestones.map(milestone => h('option', { key: milestone.id, value: milestone.id }, `${milestone.id}: ${String(milestone.title ?? '')}`)))))
        ready = convertReady(values)
        submitLabel = t('feedback.convertSubmit')
      }
      return h('form', {
        className: 'rb-feedback-form',
        onSubmit: (event) => {
          event?.preventDefault?.()
          void controls?.submit(kind, item.id)
        },
      },
      fields,
      h('div', { className: 'rb-row' },
        h('span', { className: 'rb-grow' }),
        h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => controls?.closeForm(item.id) }, t('feedback.cancelForm')),
        h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: locked || !ready },
          busy ? t('feedback.working') : submitLabel)))
    }

    /** A prepared follow-up task: what to publish, how, and where publication stands. */
    function DraftPanel({ item, milestones, baseBranch, roadmapPath, state, controls, t }) {
      const preview = item.preview ?? {}
      const conversion = item.conversion ?? {}
      const taskId = String(preview.taskId ?? conversion.taskId ?? '')
      const destinationId = String(preview.destinationMilestoneId ?? conversion.destinationMilestoneId ?? item.milestoneId)
      const destination = milestones.find(milestone => milestone.id === destinationId)
      const milestoneLabel = destination === undefined ? destinationId : `${destinationId}: ${String(destination.title ?? '')}`
      const commit = shortCommit(preview.baseCommit ?? conversion.baseCommit)
      const markdown = typeof preview.markdown === 'string' ? preview.markdown : ''
      const publication = item.publication ?? { state: 'awaiting-publication' }
      const conflict = publication.conflict ?? null
      const locked = state.busy !== null
      const busy = state.busy === item.id
      const base = String(baseBranch ?? 'main')
      const notice = state.notices.get(item.id)
      const status = []
      if (publication.state === 'awaiting-publication') {
        status.push(h('p', { key: 'awaiting', className: 'rb-notice', role: 'status' }, t('feedback.awaiting', { base })))
      } else if (publication.state === 'conflict' && conflict !== null) {
        status.push(h('div', { key: 'conflict', className: 'rb-notice rb-notice-error rb-feedback-error', role: 'status' },
          h('span', null, t('feedback.conflict', {
            kind: hasCopy(t, `feedback.kind.${conflict.kind}`) ? t(`feedback.kind.${conflict.kind}`) : String(conflict.kind ?? ''),
          })),
          h('span', { className: 'rb-feedback-text' }, String(conflict.message ?? '')),
          conflict.kind === 'collision' ? h('span', null, t('feedback.collision', { id: taskId, base })) : null,
          typeof conflict.marker === 'string' && conflict.marker !== ''
            ? h('span', null, t('feedback.marker'), ' ', h('code', { className: 'rb-mono' }, conflict.marker))
            : null,
          conflict.likelySame === true ? h('span', null, t('feedback.likelySame', { base })) : null))
      } else if (publication.state === 'error') {
        status.push(h('div', { key: 'error', className: 'rb-notice rb-notice-error rb-feedback-error', role: 'status' },
          h('span', null, t('feedback.publicationError', { code: String(publication.error?.code ?? 'error') })),
          h('span', { className: 'rb-feedback-text' }, String(publication.error?.message ?? ''))))
      }
      return h('div', { className: 'rb-feedback-draft' },
        h('h5', { className: 'rb-section-title' }, t('feedback.draftTitle', { id: taskId, milestone: milestoneLabel })),
        h('span', { className: 'rb-caption rb-mono' }, commit === null ? t('feedback.draftNoBase') : t('feedback.draftBase', { commit })),
        h('p', { className: 'rb-feedback-text' }, t('feedback.draftSteps', { base, milestone: destinationId, path: String(roadmapPath ?? 'ROADMAP.md') })),
        h('pre', { className: 'rb-pre rb-mono rb-feedback-markdown' }, markdown),
        status,
        notice === undefined ? null : h('p', { className: 'rb-caption', role: 'status' }, t(`feedback.${notice}`)),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn', disabled: markdown === '', onClick: () => { void controls?.copy(item.id, markdown) } }, t('feedback.copy')),
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: locked, onClick: () => { void controls?.submit('reconcile', item.id) } },
            busy ? t('feedback.working') : t('feedback.check')),
          publication.state === 'conflict' && conflict?.kind === 'collision'
            ? h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => { void controls?.submit('regenerate', item.id) } }, t('feedback.regenerate'))
            : null,
          h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => { void controls?.submit('cancel', item.id) } }, t('feedback.cancelDraft'))))
    }

    /** A linked item's target, read from the board's canonical state first. */
    function LinkedTarget({ item, index, t }) {
      const id = String(item.resolution?.targetTaskId ?? item.target?.taskId ?? '')
      if (item.targetAvailable === false) return h('p', { className: 'rb-notice rb-feedback-text' }, t('feedback.targetGone', { id }))
      if (item.targetAvailable === null) return h('p', { className: 'rb-notice rb-feedback-text' }, t('feedback.targetUnknown', { id }))
      const task = index.get(id) ?? (item.target ? { id, title: item.target.title, status: item.target.status } : null)
      return h('div', { className: 'rb-row rb-wrap' },
        h('span', { className: 'rb-caption' }, t('feedback.linkedTo', { id })),
        task === null ? null : h('span', { className: 'rb-task-title' }, String(task.title ?? '')),
        task === null ? null : h(StatusBadge, { status: task.status, t }))
    }

    /** Text the user typed into a form that can no longer be shown (the item moved on): kept, copyable. */
    function unsentText(item, state) {
      if (item.status === 'pending' && !isConverting(item)) return ''
      const close = state.drafts.get(`close:${item.id}`)
      const convert = state.drafts.get(`convert:${item.id}`)
      return [close?.reason, convert?.title, convert?.criteria].filter(nonBlank).join('\n')
    }

    /** The sessions opened from an item (M6.4), newest last; each opens its session when the board can. */
    function FeedbackSessions({ item, openSession, t }) {
      const list = (Array.isArray(item.sessions) ? item.sessions : []).filter(entry => nonBlank(entry?.sessionId))
      if (list.length === 0) return null
      return h('div', { className: 'rb-row rb-wrap rb-feedback-sessions' }, list.map((entry, at) => {
        const label = t('feedback.sessionChip', { session: shortSession(entry.sessionId) })
        return typeof openSession === 'function'
          ? h('button', {
              key: `${entry.sessionId}:${at}`, type: 'button', className: 'rb-chip rb-mono', title: entry.sessionId,
              'data-feedback-session': entry.sessionId, onClick: () => { void openWithRetry(openSession, entry.sessionId) },
            }, label)
          : h('span', { key: `${entry.sessionId}:${at}`, className: 'rb-chip rb-mono', title: entry.sessionId, 'data-feedback-session': entry.sessionId }, label)
      }))
    }

    /** One feedback item card. */
    function FeedbackItem({ item, milestones, index, baseBranch, roadmapPath, state, controls, sessions = false, openSession, t }) {
      const locked = state.busy !== null
      const form = state.forms.get(item.id)
      const converting = isConverting(item)
      const unsent = unsentText(item, state)
      const category = FEEDBACK_CATEGORIES.includes(item.category) ? item.category : null
      const parts = [
        h('div', { key: 'head', className: 'rb-row rb-wrap' },
          h(FeedbackStatus, { status: item.status, t }),
          category === null ? null : h('span', { className: 'rb-chip' }, t(`feedback.category.${category}`)),
          nonBlank(item.sourceTaskId) ? h('span', { className: 'rb-chip' }, t('feedback.fromTask', { id: item.sourceTaskId })) : null,
          h('span', { className: 'rb-grow' }),
          h('span', { className: 'rb-caption' }, t('feedback.created', { time: relativeTime(item.createdAt, Date.now(), t) }))),
        h('p', { key: 'text', className: 'rb-feedback-text' }, String(item.text ?? '')),
        h(FeedbackSessions, { key: 'sessions', item, openSession, t }),
      ]
      const sessionNotice = state.notices.get(`session:${item.id}`)
      if (sessionNotice !== undefined && sessionNotice !== null && typeof sessionNotice === 'object') {
        parts.push(h('p', { key: 'session-notice', className: `rb-notice${sessionNotice.key === 'sessionOpened' ? ' rb-notice-ok' : ''}`, role: 'status' },
          t(`feedback.${sessionNotice.key}`, { session: shortSession(String(sessionNotice.session ?? '')), code: String(sessionNotice.code ?? '') })))
      }
      if (item.status === 'closed') {
        parts.push(h('p', { key: 'reason', className: 'rb-feedback-text' },
          h('span', { className: 'rb-caption' }, `${t('feedback.reason')} `), String(item.resolution?.reason ?? '')))
      }
      if (item.status === 'linked') parts.push(h(LinkedTarget, { key: 'target', item, index, t }))
      if (converting) parts.push(h(DraftPanel, { key: 'draft', item, milestones, baseBranch, roadmapPath, state, controls, t }))
      if (item.status === 'pending' && !converting) {
        if (form === undefined) {
          parts.push(h('div', { key: 'actions', className: 'rb-row rb-wrap' },
            h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: locked, onClick: () => controls?.openForm(item.id, 'convert') }, t('feedback.convert')),
            h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => controls?.openForm(item.id, 'link') }, t('feedback.link')),
            h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => controls?.openForm(item.id, 'close') }, t('feedback.close')),
            sessions
              ? h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => { void controls?.submit('session', item.id) } },
                  state.busy === item.id ? t('feedback.working') : t('feedback.sessionOpen'))
              : null))
        } else {
          parts.push(h(ItemForm, { key: 'form', item, kind: form, milestones, index, state, controls, t }))
        }
      }
      if (unsent !== '') {
        parts.push(h('label', { key: 'unsent', className: 'rb-label' }, t('feedback.unsent'),
          h('textarea', { className: 'rb-input', rows: 2, readOnly: true, value: unsent })))
      }
      parts.push(h(FeedbackError, { key: 'error', error: state.errors.get(item.id) ?? null, t, onRetry: () => { void controls?.retry(item.id) } }))
      return h('article', { className: 'rb-feedback-item', 'aria-label': String(item.id) }, parts)
    }

    /**
     * One milestone's inbox, rendered from a `createFeedbackInbox` state:
     * Pending by default (plus any item whose last action failed, so its
     * error and kept text stay in view), History for linked and closed items.
     * Every user or Host string is a text child; nothing is parsed as HTML.
     */
    function FeedbackInboxContent({ milestone, milestones, index, baseBranch, roadmapPath, state, controls, captureRef, sessions = false, openSession, t }) {
      const items = Array.isArray(state.items) ? state.items : []
      const pending = items.filter(item => item.status === 'pending')
      const history = items.filter(item => item.status !== 'pending')
      const shown = state.filter === 'history' ? history : items.filter(item => item.status === 'pending' || state.errors.has(item.id))
      const tab = (filter, label) => h('button', {
        type: 'button', className: `rb-btn${state.filter === filter ? ' rb-btn-primary' : ''}`, 'aria-pressed': state.filter === filter,
        onClick: () => controls?.setFilter(filter),
      }, label)
      return h('section', { className: 'rb-feedback', 'aria-label': t('feedback.title', { id: milestone.id }) },
        h('div', { className: 'rb-row rb-wrap' },
          h('h4', { className: 'rb-section-title' }, t('feedback.title', { id: milestone.id })),
          h('span', { className: 'rb-grow' }),
          tab('pending', t('feedback.tabPending', { count: pending.length })),
          tab('history', t('feedback.tabHistory', { count: history.length })),
          state.drafts.has('capture') ? null : h('button', {
            type: 'button', className: 'rb-btn', disabled: state.busy !== null, onClick: () => controls?.openCapture(null),
          }, t('feedback.add'))),
        h('p', { className: 'rb-caption rb-feedback-text' }, t('feedback.hint')),
        state.drafts.has('capture') ? h(CaptureForm, { milestone, state, controls, captureRef, sessions, t }) : null,
        state.loadError === null ? null : h(FeedbackError, { error: state.loadError, t, onRetry: () => { void controls?.refresh() } }),
        !state.loaded && state.loadError === null ? h('p', { className: 'rb-caption', role: 'status' }, t('feedback.loading')) : null,
        state.loaded && shown.length === 0
          ? h('p', { className: 'rb-notice' }, state.filter === 'history' ? t('feedback.emptyHistory') : t('feedback.emptyPending'))
          : null,
        shown.map(item => h(FeedbackItem, { key: item.id, item, milestones, index, baseBranch, roadmapPath, state, controls, sessions, openSession, t })))
    }

    /** Focus a field and scroll it into view without jumping the whole sidebar. */
    function focusField(element) {
      try {
        element?.focus?.()
        element?.scrollIntoView?.({ block: 'nearest' })
      } catch {
        // Focus is a convenience; a detached node must not break the inbox.
      }
    }

    /** The mounted inbox of one milestone: owns its controller, like AttentionSection. */
    function FeedbackInbox({ projectId, milestone, milestones, index, baseBranch, roadmapPath, capture: open, onLinked, onChanged, sessions = false, openSession, t }) {
      const [state, setState] = useState(emptyInbox)
      const control = useRef(null)
      const callbacks = useRef({ onLinked, onChanged, sessions, openSession })
      callbacks.current = { onLinked, onChanged, sessions, openSession }
      useEffect(() => {
        const inbox = createFeedbackInbox(projectId, milestone.id, setState, {
          onLinked: () => callbacks.current.onLinked?.(),
          onChanged: () => callbacks.current.onChanged?.(),
          sessions: () => callbacks.current.sessions === true,
          // A session the Host opened from this inbox: show it (the client may not list it yet).
          onSession: (sessionId) => {
            const opener = callbacks.current.openSession
            if (typeof opener === 'function') void openWithRetry(opener, sessionId)
          },
        })
        control.current = inbox
        void inbox.refresh()
        return () => {
          inbox.dispose()
          control.current = null
        }
      }, [projectId, milestone.id])
      const captureRef = useRef(null)
      const wantFocus = useRef(false)
      // "Give feedback" on a done task opens the capture form, prefilled; the field may be far below.
      useEffect(() => {
        if (Number(open?.nonce) > 0 && control.current?.captureRequested(open.nonce, open.sourceTaskId ?? null) === true) {
          wantFocus.current = true
        }
      }, [open?.nonce])
      // Once the field is mounted (the render after openCapture), focus it and bring it into view.
      useEffect(() => {
        if (!wantFocus.current || captureRef.current === null) return
        wantFocus.current = false
        focusField(captureRef.current)
      })
      return h(FeedbackInboxContent, { milestone, milestones, index, baseBranch, roadmapPath, state, controls: control.current, captureRef, sessions, openSession, t })
    }

    function RemovedTasks({ tasks, now, disabled, handlers, t }) {
      const [open, setOpen] = useState(false)
      const list = Array.isArray(tasks) ? tasks : []
      if (list.length === 0) return null
      return h('section', { className: 'rb-card' },
        h('div', { className: 'rb-row rb-wrap' },
          h('h3', { className: 'rb-section-title' }, t('removed.title')),
          h('span', { className: 'rb-caption' }, `(${list.length})`),
          h('span', { className: 'rb-grow' }),
          h('button', {
            type: 'button', className: 'rb-btn', 'aria-expanded': open, title: t('removed.hint'),
            onClick: () => setOpen(value => !value),
          }, t('removed.hint'))),
        open
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' } },
              list.map(task => h('div', { key: task.id, className: 'rb-task' },
                h('div', { className: 'rb-row rb-wrap' },
                  h('span', { className: 'rb-mono rb-caption' }, String(task.id)),
                  h('span', { className: 'rb-task-title' }, String(task.title ?? '')),
                  h('span', { className: 'rb-grow' }),
                  h(StatusBadge, { status: task.status, t }),
                  h(TaskActions, { task, disabled, run: handlers?.run, t })),
                h('div', { className: 'rb-task-meta' },
                  typeof task.claim?.sessionId === 'string'
                    ? h('span', { className: 'rb-mono', title: task.claim.sessionId }, shortSession(task.claim.sessionId))
                    : null,
                  h('span', { className: 'rb-caption' }, t('task.updated', { time: relativeTime(updatedAtOf(task), now, t) }))))))
          : null)
    }

    /** Project-wide timeline: newest first, filter by milestone. */
    function ProjectTimeline({ index, milestones, t }) {
      const [milestoneId, setMilestoneId] = useState('')
      const [open, setOpen] = useState(false)
      const rows = projectTimeline(index, milestoneId)
      return h('section', { className: 'rb-card' },
        h('div', { className: 'rb-row rb-wrap' },
          h('h3', { className: 'rb-section-title' }, t('timeline.title')),
          h('span', { className: 'rb-caption' }, t('timeline.count', { count: rows.length })),
          h('span', { className: 'rb-grow' }),
          h('button', {
            type: 'button', className: 'rb-btn', 'aria-expanded': open,
            onClick: () => setOpen(value => !value),
          }, open ? t('timeline.hide', { count: rows.length }) : t('timeline.show', { count: rows.length }))),
        open
          ? h('div', { style: { marginTop: '6px' } },
              h('label', { className: 'rb-label', style: { maxWidth: '220px' } }, t('timeline.filter'),
                h('select', {
                  className: 'rb-select', value: milestoneId, 'aria-label': t('timeline.filter'),
                  onChange: (event) => setMilestoneId(String(event.target.value ?? '')),
                },
                h('option', { value: '' }, t('timeline.all')),
                milestones.map(milestone => h('option', { key: milestone.id, value: milestone.id }, `${milestone.id}: ${milestone.title}`)))),
              rows.length === 0
                ? h('p', { className: 'rb-notice', style: { marginTop: '6px' } }, t('timeline.empty'))
                : h('ul', { className: 'rb-timeline' }, rows.map(row => h(TimelineRow, {
                    key: `${row.task.id}-${row.event.seq}`, event: row.event, task: row.task, t, showTask: true,
                  }))))
          : null)
    }

    function Header({ state, projects, openSession, busy, settingsOpen, onSelectProject, onReload, onToggleSettings, onSaveSettings, onCloseSettings, onError, t }) {
      const view = state.view
      const projectId = state.projectId
      const overall = overallProgress(view)
      const commit = shortCommit(view?.project?.baseCommit)
      const canOpen = typeof openSession === 'function'
      const known = projects.length > 0
        ? projects
        : (projectId === null ? [] : [{ projectId, repoName: String(view?.project?.repoName ?? '') }])
      const statusClass = state.streamError !== null ? ' rb-status-error' : (state.connected ? '' : ' rb-status-off')
      const statusText = state.streamError !== null ? t('connection.reconnecting') : (state.connected ? t('connection.live') : t('connection.offline'))
      // A Load button is useless on a project that cannot be resolved: say why.
      const loadError = state.view === null && state.loadError !== null ? state.loadError : null
      return h('header', { className: 'rb-card' },
        h('div', { className: 'rb-row rb-wrap' },
          h('label', { className: 'rb-label', style: { flex: '1 1 160px' } }, t('header.project'),
            h('select', {
              className: 'rb-select', value: projectId ?? '', 'aria-label': t('header.project'),
              disabled: busy || known.length <= 1,
              onChange: (event) => onSelectProject(String(event.target.value ?? '')),
            }, known.map(project => h('option', { key: project.projectId, value: project.projectId },
              t('header.projectOption', { repo: String(project.repoName ?? ''), id: project.projectId }))))),
          h('span', {
            className: `rb-status${statusClass}`, role: 'status',
            title: state.streamError === null ? statusText
              : `${statusText}${state.reconnectDelayMs === null ? '' : ` (${Math.round(state.reconnectDelayMs / 1000)}s)`}`,
          }, h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), statusText),
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || projectId === null,
            onClick: () => onReload(),
          }, busy ? t('reloading') : t('reload')),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-icon', 'aria-expanded': settingsOpen,
            'aria-controls': 'rb-settings', 'aria-label': t('header.settings'), title: t('header.settings'),
            disabled: view === null, onClick: onToggleSettings,
          }, '⚙')),
        h('h2', { className: 'rb-title', style: { marginTop: '6px' } }, String(view?.title ?? t('header.untitled'))),
        h('div', { className: 'rb-row rb-wrap', style: { marginTop: '2px' } },
          h('span', { className: 'rb-mono rb-caption' }, t('header.baseBranch', { branch: String(view?.project?.baseBranch ?? '—') })),
          h('span', { className: 'rb-mono rb-caption', title: String(view?.project?.baseCommit ?? '') },
            commit === null ? t('header.noCommit') : t('header.commit', { commit })),
          h('span', { className: 'rb-grow' }),
          h('span', { className: 'rb-caption' }, t('header.milestones', { done: overall.done, total: overall.total }))),
        view === null ? null : h('div', { className: 'rb-row', style: { marginTop: '6px' } },
          h(ProgressBar, { done: overall.done, total: overall.total, label: t('header.overall') }),
          h('span', { className: 'rb-caption rb-mono' }, `${overall.percent}%`)),
        settingsOpen && view !== null
          ? h(SettingsForm, { view, busy, t, onClose: onCloseSettings, onError, onSave: onSaveSettings })
          : null)
    }

    /** One project's revision list while mounted, re-read on every BoardView. No project (null) reads nothing. */
    function useRevisions(projectId, view) {
      const [state, setState] = useState(emptyRevisions)
      const control = useRef(null)
      useEffect(() => {
        if (typeof projectId !== 'string' || projectId === '') return undefined
        const active = createRevisions(projectId, setState)
        control.current = active
        setState(emptyRevisions(projectId))
        return () => {
          active.dispose()
          if (control.current === active) control.current = null
        }
      }, [projectId])
      useEffect(() => {
        void control.current?.refresh()
      }, [projectId, view])
      return { state, controls: control.current }
    }

    /** Whether this Host can start sessions: asked once per mount, cached per page load. */
    function useCapabilities(setCapabilities) {
      useEffect(() => {
        let cancelled = false
        loadCapabilities().then((value) => {
          if (!cancelled) setCapabilities(value)
        })
        return () => {
          cancelled = true
        }
      }, [])
    }

    /** One in-flight request at a time: busy, the notice and the error follow the latest one. */
    function usePerform(setBusy, setActionError, setNotice) {
      return useCallback((work) => {
        setBusy(true)
        setActionError(null)
        setNotice(null)
        const running = Promise.resolve().then(work)
        return running.then(
          (value) => {
            setBusy(false)
            return value
          },
          (error) => {
            setBusy(false)
            setActionError(error)
            throw error
          },
        )
      }, [])
    }

    /**
     * The task handlers a TaskCard reads (open claimant, approve, feedback,
     * release / reopen, Start), shared by the sidebar board and the Kanban
     * panel. `begin` (or null without the start capability) starts a task with
     * a request body, for the sidebar's Claim here.
     */
    function taskHandlers({
      store, projectId, view, perform, t, setNotice, setActionError, openSession, capabilities,
      startingId, setStartingId, startRun, revisions, qaReports, openFeedback,
    }) {
      const canOpen = typeof openSession === 'function'
      const handlers = {
        openSession: canOpen ? (id) => openSession(id) : undefined,
        approve: (id, body) => perform(() => taskRequest(store, id, 'approve', body, projectId)).then((result) => {
          const approved = taskIndex(result).get(id)
          if (approved?.status === 'done' && !approved.integration) setNotice(t('review.approved'))
          return result
        }),
        merge: (id, body) => perform(() => taskRequest(store, id, 'merge', body, projectId)),
        integrating: view?.integrating ?? null,
        project: view?.project ?? null,
        feedback: (id, text) => perform(() => taskRequest(store, id, 'feedback', { text }, projectId)),
        run: (kind, id) => {
          perform(() => taskRequest(store, id, kind, {}, projectId)).catch(() => {}) // the error is rendered from actionError
        },
        onFailure: (failure) => setActionError(new BoardError(failure.code ?? 'open-failed', 'The claimant session could not be opened.')),
        ownTaskId: null,
        startingId,
        openFeedback,
        revisions: revisionsHandle(projectId, view, revisions),
        qaReports: qaHandle(projectId, view, qaReports), // M5.1: client/650-qa-reports.js
      }
      if (capabilities?.start !== true) return { handlers, begin: null }
      /** Start (new session) or Claim here (this session); errors render from actionError. */
      const begin = (id, body) => {
        setStartingId(id)
        const running = perform(() => startRequest(store, id, body, projectId)).then((result) => {
          setNotice(startNotice(t, id, result))
          return typeof result?.sessionId === 'string' ? result.sessionId : ''
        })
        running.catch(() => {}).finally(() => setStartingId(null))
        return running
      }
      handlers.start = (id) => {
        startRun.current.cancelled = true
        const run = { cancelled: false }
        startRun.current = run
        begin(id, { mode: 'new' }).then((session) => {
          if (!canOpen || session === '' || run.cancelled) return
          void openWithRetry(openSession, session, { isCancelled: () => run.cancelled }).then((result) => {
            if (result?.ok === false && result.code !== 'cancelled') handlers.onFailure(result)
          })
        }, () => {})
      }
      return { handlers, begin }
    }

    /**
     * The whole board for the Session's project.
     * @param {{
     *   sessionId?: string,
     *   openSession?: (request: { sessionId: string }) => Promise<{ ok: boolean, code?: string }>,
     *   t: (key: string, params?: Record<string, unknown>) => string,
     * }} props
     */
    function RoadmapBoard({ sessionId, openSession, t, initialProjectId, onProjectChange }) {
      // One store per Session (attach/detach rides useBoard's effect); a project
      // picked from the header lives in its own project-keyed store, remembered here.
      const sessionStore = typeof sessionId === 'string' && sessionId !== '' ? storeFor(sessionId) : null
      const [pickedStore, setPickedStore] = useState(() => (
        typeof initialProjectId === 'string' && initialProjectId !== '' ? storeForProject(initialProjectId) : null))
      const store = pickedStore ?? sessionStore
      const state = useBoard(store)
      const [projects, setProjects] = useState([])
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState(null)
      const [actionError, setActionError] = useState(null)
      const [settingsOpen, setSettingsOpen] = useState(false)
      const [openMilestones, setOpenMilestones] = useState({})
      const [now, setNow] = useState(() => Date.now())
      const [capabilities, setCapabilities] = useState(() => CAPABILITIES ?? { start: false })
      const [startingId, setStartingId] = useState(null)
      // Open feedback inboxes by milestone id: `{ nonce, sourceTaskId }` (nonce > 0 opens the capture form).
      // Open inboxes are remembered per project: another project has its own set.
      // (the open map itself lives in OPEN_INBOXES; this state only re-renders on a change)
      const [, setInboxState] = useState(null)
      const [, setCountsVersion] = useState(0)
      // The navigation retry of the latest Start; cancelled by the next Start or on unmount.
      const startRun = useRef({ cancelled: false })
      const projectId = state.projectId

      useEffect(() => () => {
        startRun.current.cancelled = true
      }, [])

      // M3.3: the project's revisions, re-read on every BoardView
      // (the Host republishes after a submission or a decision).
      const revisions = useRevisions(projectId, state.view), qaReports = useQaReports(projectId, state.view)

      // Whether this Host can start sessions: asked once per mount, cached per page load.
      useCapabilities(setCapabilities)

      /** Explicit pick: switch this surface to the project's store. */
      const chooseProject = useCallback((next) => {
        setPickedStore(storeForProject(next))
        onProjectChange?.(next)
      }, [onProjectChange])

      // The picker lists what the ledger knows; refreshed once a project resolves.
      useEffect(() => {
        if (state.projectId === null) return undefined
        let cancelled = false
        loadProjects().then((list) => {
          if (!cancelled) setProjects(list)
        }).catch(() => {
          if (!cancelled) setProjects([])
        })
        return () => {
          cancelled = true
        }
      }, [state.projectId, state.view?.updatedAt])

      // Inbox counts: one storage-only request per board view, never a list per milestone.
      const refreshCounts = useCallback(() => {
        if (state.projectId === null) return
        loadFeedbackCounts(state.projectId).then(() => setCountsVersion(value => value + 1), () => {})
      }, [state.projectId])
      useEffect(() => {
        refreshCounts()
      }, [refreshCounts, state.view?.updatedAt])

      // Relative ages tick without asking the Host anything.
      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30_000)
        return () => clearInterval(timer)
      }, [])

      /** One in-flight request at a time; every button is disabled meanwhile. */
      const perform = usePerform(setBusy, setActionError, setNotice)

      // Open inboxes live in page memory per project, so a board remount or a
      // project switch and back restores them; the state only re-renders.
      const inboxes = projectId === null ? {} : (OPEN_INBOXES.get(projectId) ?? {})
      /** Change this project's open inboxes. */
      const updateInboxes = (change) => {
        if (projectId === null) return
        const next = change(OPEN_INBOXES.get(projectId) ?? {})
        OPEN_INBOXES.set(projectId, next)
        setInboxState({ projectId, open: next })
      }
      const view = state.view
      const index = taskIndex(view)
      const milestones = usableMilestones(view)
      const { handlers, begin } = taskHandlers({
        store, projectId, view, perform, t, setNotice, setActionError, openSession, capabilities,
        startingId, setStartingId, startRun, revisions, qaReports,
        openFeedback: (milestoneId, taskId) => updateInboxes(current => ({
          ...current, [milestoneId]: { nonce: ++captureRequests, sourceTaskId: taskId ?? null },
        })),
      })
      const scope = claimScope(sessionStore, store, sessionId)
      if (begin !== null && scope.allowed) {
        handlers.ownTaskId = scope.ownTaskId
        handlers.claimHere = (id) => {
          begin(id, { mode: 'current', sessionId }).catch(() => {})
        }
      }

      if (view === null) {
        return h('div', { className: 'rb-root', 'data-roadmap-board': '' },
          h(Header, {
            state, projects, openSession, busy, settingsOpen, t,
            onSelectProject: (next) => {
              if (next === '' || next === projectId) return
              chooseProject(next)
            },
            onReload: () => {
              perform(() => reloadProject(store, projectId)).catch(() => {})
            },
            onToggleSettings: () => setSettingsOpen(value => !value),
            onCloseSettings: () => setSettingsOpen(false),
            onSaveSettings: (patch) => perform(() => saveSettings(store, projectId, patch)),
            onError: (error) => setActionError(error),
          }),
          state.loadError !== null
            ? h('div', { className: 'rb-card' },
                h('h3', { className: 'rb-section-title' }, t('error.title')),
                h(ErrorLine, { error: state.loadError, t }),
                h('button', {
                  type: 'button', className: 'rb-btn', style: { marginTop: '6px' },
                  onClick: () => {
                    // Same resolution as last time: a picked project stays picked.
                    perform(() => retry(store)).catch(() => {})
                  },
                }, t('retry')))
            : h('p', { className: 'rb-notice', role: 'status' }, t('loading')))
      }

      const header = h(Header, {
        state,
        projects,
        openSession,
        busy,
        settingsOpen,
        t,
        onSelectProject: (next) => {
          if (next === '' || next === projectId) return
          chooseProject(next)
        },
        onReload: () => {
          perform(() => reloadProject(store, projectId)).catch(() => {})
        },
        onToggleSettings: () => setSettingsOpen(value => !value),
        onCloseSettings: () => setSettingsOpen(false),
        onSaveSettings: (patch) => perform(() => saveSettings(store, projectId, patch)),
        onError: (error) => setActionError(error),
      })

      const counts = projectId === null ? null : (FEEDBACK_COUNTS.get(projectId) ?? null)
      // Unsent inbox text of milestones the board cannot show right now (kept in memory).
      const keptDrafts = projectId === null ? [] : keptDraftMilestones(projectId).filter(id => !milestones.some(milestone => milestone.id === id))
      /** A feedback link changed the roadmap: re-read it now (GET /view is throttled), then recount. */
      const forceReload = () => {
        reloadProject(store, projectId).catch(() => {})
        refreshCounts()
      }

      const body = [
          h(ErrorLine, { key: 'action-error', error: actionError, t }),
          notice === null ? null : h('p', { key: 'notice', className: 'rb-notice rb-notice-ok', role: 'status' }, notice),
          state.streamError === null ? null : h('p', { key: 'stream-error', className: 'rb-notice', role: 'status' },
            state.reconnectDelayMs === null ? t('connection.reconnecting')
              : `${t('connection.reconnecting')} ${Math.round(state.reconnectDelayMs / 1000)}s`),
          h(ErrorsBlock, { key: 'errors', errors: view.errors, t }),
          projectId === null ? null : h(AgentsPanel, { key: `agents:${projectId}`, projectId, t }),
          projectId === null || view.project?.projectId !== projectId ? null
            : h(AttentionSection, { key: `attention:${projectId}`, projectId, view, index, t }),
          keptDrafts.length === 0 ? null : h('p', { key: 'kept-drafts', className: 'rb-notice', role: 'status' },
            t('feedback.keptDrafts', { milestones: keptDrafts.join(', ') })),
          milestones.length === 0
            ? h('p', { key: 'empty', className: 'rb-notice' }, t('milestones.empty'))
            : h('div', { key: 'milestones', style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, milestones.map(milestone => h(MilestoneRow, {
                key: milestone.id, milestone, index, now, handlers, t,
                open: openMilestones[milestone.id] === true,
                disabled: busy,
                onToggle: (id) => setOpenMilestones(current => ({ ...current, [id]: current[id] !== true })),
                feedbackCount: counts === null ? undefined : Number(counts[milestone.id]?.pending ?? 0),
                inboxOpen: inboxes[milestone.id] !== undefined,
                onToggleInbox: (id) => updateInboxes((current) => {
                  const next = { ...current }
                  if (next[id] === undefined) next[id] = { nonce: 0, sourceTaskId: null }
                  else delete next[id]
                  return next
                }),
                inbox: inboxes[milestone.id] === undefined || projectId === null ? null : h(FeedbackInbox, {
                  key: `inbox:${projectId}:${milestone.id}`, projectId, milestone, milestones, index, t,
                  baseBranch: view.project?.baseBranch, roadmapPath: view.project?.roadmapPath,
                  capture: inboxes[milestone.id], onLinked: forceReload, onChanged: refreshCounts,
                  sessions: capabilities?.start === true, openSession: handlers.openSession,
                }),
              }))),
          h(RemovedTasks, { key: 'removed', tasks: view.removedTasks, now, disabled: busy, handlers, t }),
          h(ProjectTimeline, { key: 'timeline', index, milestones: milestoneChoices(view), t }),
      ]

      return h('div', { className: 'rb-root', 'data-roadmap-board': '' }, header, body)
    }

    /** The sidebar starts on its Session's project. Keep the older project-wide
     * tools accessible without replacing the default Kanban view. */
    function CompactRoadmap({ sessionId, openSession, onOpenFull, chat, t }) {
      const sessionStore = typeof sessionId === 'string' && sessionId !== '' ? storeFor(sessionId) : null
      const [picked, setPicked] = useState(null)
      const [tools, setTools] = useState(false)
      const [projects, setProjects] = useState([])
      const pickedStore = picked === null ? null : storeForProject(picked)
      // The Session store stays attached for the tab's lifetime, so picking
      // another project never resets it (and Claim here keeps its scope).
      const sessionState = useBoard(sessionStore)
      const pickedState = useBoard(pickedStore)
      const store = pickedStore ?? sessionStore
      const state = pickedStore === null ? sessionState : pickedState
      const toolsToggle = useRef(null)
      useEffect(() => {
        if (state.projectId === null) return undefined
        let cancelled = false
        loadProjects().then(list => { if (!cancelled) setProjects(list) }, () => {})
        return () => { cancelled = true }
      }, [state.projectId, state.view?.updatedAt])
      return h('div', { className: 'rb-kb-sidebar', 'data-roadmap-board': '' },
        h('div', { className: 'rb-kb-sidebar-tools' }, h('button', {
          type: 'button', className: 'rb-btn', ref: toolsToggle, 'aria-expanded': tools,
          onClick: () => { setTools(value => !value); toolsToggle.current?.focus() },
        }, t(tools ? 'kanban.backToBoard' : 'kanban.projectTools'))),
        tools ? h(RoadmapBoard, { sessionId, openSession, t, initialProjectId: picked, onProjectChange: setPicked })
          : h(KanbanBoard, { key: store?.key, store, projects, onSelectProject: setPicked,
              sessionStore, sessionId, openSession, onOpenFull, compact: true, chat, t }))
    }

    /* ── dropped milestones (spec 2026-12-01-master-agent §4) ───────────── */

    /** Milestones archived with a `roadmap-dropped` marker, in file order. */
    function droppedMilestones(view) {
      return (Array.isArray(view?.milestones) ? view.milestones : []).filter(milestone => (
        milestone !== null && typeof milestone === 'object' && typeof milestone.id === 'string' && milestone.id !== ''
        && milestone.dropped !== null && typeof milestone.dropped === 'object'
      ))
    }

    /** A collapsed group under the board: one line per dropped milestone with its date and reason. */
    function DroppedGroup({ milestones, t }) {
      const [open, setOpen] = useState(false)
      if (!Array.isArray(milestones) || milestones.length === 0) return null
      return h('section', { className: 'rb-card rb-dropped', 'data-roadmap-dropped': '' },
        h('button', { type: 'button', className: `rb-btn rb-btn-link${open ? ' rb-dropped-open' : ''}`, 'aria-expanded': open, onClick: () => setOpen(value => !value) },
          h(Glyph, { name: 'chevron', size: 12 }), t('dropped.title', { count: milestones.length })),
        !open ? null : h('ul', { className: 'rb-dropped-list' }, milestones.map(milestone => h('li', { key: milestone.id },
          h('span', { className: 'rb-kb-tag' }, milestone.id), ' ', String(milestone.title ?? ''), ' ',
          h('span', { className: 'rb-caption' }, t('dropped.meta', { date: milestone.dropped.date, reason: milestone.dropped.reason }))))))
    }
    /* ── Shared main and compact Kanban board ─────────────────────────────── */

    /**
     * Column ids in board order; also the copy keys `kanban.column.*` /
     * `kanban.hint.*` and the CSS tone classes `rb-kb-c-*`. Columns are derived
     * from the BoardView alone (docs/superpowers/specs/2026-11-29-kanban-board-design.md):
     *  - locked  — `todo` that cannot start: a dependency is not `done` (or,
     *              defensively, a `todo` that already carries a claim);
     *  - ready   — `todo`, no claim, every dependency `done`;
     *  - running — `in_progress` or `blocked` (blocked cards carry a flag);
     *  - review  — `review`;
     *  - done    — `done` (the column is collapsed by default).
     * An unknown status is shown as locked rather than dropped.
     */
    const KANBAN_COLUMNS = ['locked', 'ready', 'running', 'review', 'done']
    /** Milestone colours: a fixed token palette (CSS `rb-kb-m0`…), indexed by milestone order. */
    const MILESTONE_SWATCHES = 8
    /** The main-panel id: the `main` slot key and the `sidebar.panellist` entry id. */
    const PANEL_ID = 'dsh-roadmap-board'
    /** The project the panel showed last, per browser. */
    const KANBAN_PROJECT_KEY = 'dsh-roadmap-board.kanban.project'

    /** The palette class of the milestone at `position` in file order. */
    const milestoneSwatch = (position) => `rb-kb-m${((Math.trunc(Number(position) || 0) % MILESTONE_SWATCHES) + MILESTONE_SWATCHES) % MILESTONE_SWATCHES}`

    /** The dependency ids of `task` that are not `done` (an unknown id is not done). */
    function waitingOn(task, index) {
      const depends = Array.isArray(task?.depends) ? task.depends.filter(id => typeof id === 'string' && id !== '') : []
      return depends.filter(id => !(index instanceof Map) || index.get(id)?.status !== 'done')
    }

    /** The Kanban column of one task, per the design's rules (see {@link KANBAN_COLUMNS}). */
    function kanbanColumn(task, index) {
      const status = task?.status
      if (status === 'done') return 'done'
      if (status === 'review') return 'review'
      if (status === 'in_progress' || status === 'blocked') return 'running'
      if (status === 'todo') {
        const unclaimed = task.claim === null || task.claim === undefined
        return unclaimed && waitingOn(task, index).length === 0 ? 'ready' : 'locked'
      }
      return 'locked'
    }

    /** A question still needs the human: no reply yet, or a reply whose delivery failed. */
    const questionOpen = question => question?.reply === null || question?.reply === undefined || question?.reply?.status === 'failed'

    /** taskId → count of rows matching `keep`. */
    function countByTask(rows, keep) {
      const counts = new Map()
      for (const row of Array.isArray(rows) ? rows : []) {
        if (typeof row?.taskId !== 'string' || !keep(row)) continue
        counts.set(row.taskId, (counts.get(row.taskId) ?? 0) + 1)
      }
      return counts
    }

    /** Search: the needle (already lower case) in the task id or title. */
    function matchesQuery(task, needle) {
      if (needle === '') return true
      return `${String(task?.id ?? '')}\n${String(task?.title ?? '')}`.toLowerCase().includes(needle)
    }

    /**
     * Everything the Kanban board renders, from one BoardView plus the
     * question and revision lists. Removed tasks (ledger state ROADMAP.md no
     * longer lists) are not on the board. Column `totals`, milestone `chips`
     * and `total` ignore the filters; `columns` and `shown` apply them.
     * `progress` counts done/all tasks of milestones that are not dropped.
     * @param {any} view
     * @param {{ query?: string, hidden?: Iterable<string>, questions?: any[], revisions?: any[] }} [filters]
     */
    function kanbanModel(view, { query = '', hidden = [], questions = [], revisions = [] } = {}) {
      const index = taskIndex(view)
      const hiddenSet = new Set(hidden)
      const needle = String(query ?? '').trim().toLowerCase()
      const asked = countByTask(questions, questionOpen)
      const undecided = countByTask(revisions, row => REVISION_TYPES.includes(row?.type) && decisionState(row) === 'undecided')
      const columns = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, []]))
      const totals = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, 0]))
      const chips = []
      const cards = new Map()
      let shown = 0
      let total = 0
      const progress = { done: 0, total: 0 }
      // A dropped milestone has no chip; its in-flight tasks (anything not `dropped`) stay as cards.
      validMilestones(view).forEach((milestone, position) => {
        const dropped = milestone.dropped !== null && milestone.dropped !== undefined
        const tasks = (Array.isArray(milestone.tasks) ? milestone.tasks : [])
          .filter(task => task !== null && typeof task === 'object' && typeof task.id === 'string' && task.id !== '')
          .filter(task => !dropped || task.status !== 'dropped')
        const swatch = milestoneSwatch(position)
        if (!dropped) chips.push({
          id: milestone.id, title: String(milestone.title ?? ''), swatch,
          done: tasks.filter(task => task.status === 'done').length, total: tasks.length,
          hidden: hiddenSet.has(milestone.id),
        })
        if (!dropped) {
          progress.total += tasks.length
          progress.done += tasks.filter(task => task.status === 'done').length
        }
        for (const task of tasks) {
          const column = kanbanColumn(task, index)
          totals[column] += 1
          total += 1
          const card = {
            task, column, swatch, milestoneId: milestone.id, milestoneTitle: String(milestone.title ?? ''),
            flags: {
              questions: asked.get(task.id) ?? 0,
              revisions: undecided.get(task.id) ?? 0,
              blocked: task.status === 'blocked',
              waiting: column === 'locked' ? waitingOn(task, index) : [],
              droppedDeps: (Array.isArray(task.depends) ? task.depends : []).filter(id => index.get(id)?.status === 'dropped'),
            },
          }
          cards.set(task.id, card)
          if ((!dropped && hiddenSet.has(milestone.id)) || !matchesQuery(task, needle)) continue
          shown += 1
          columns[column].push(card)
        }
      })
      return { index, columns, totals, chips, cards, shown, total, progress }
    }

    /** The project to show: the remembered one while it is still known, else the first. */
    function pickProject(projects, remembered) {
      const list = Array.isArray(projects) ? projects : []
      if (typeof remembered === 'string' && list.some(project => project.projectId === remembered)) return remembered
      return list[0]?.projectId ?? null
    }

    function rememberedProject() {
      try {
        const value = globalThis.localStorage?.getItem(KANBAN_PROJECT_KEY)
        return typeof value === 'string' && value !== '' ? value : null
      } catch {
        return null
      }
    }

    function rememberProject(projectId) {
      try {
        globalThis.localStorage?.setItem(KANBAN_PROJECT_KEY, projectId)
      } catch {
        // Private mode or a full quota: the pick holds for this page only.
      }
    }

    /** A keystroke typed into a field is not a board shortcut. */
    function isEditable(target) {
      if (target === null || typeof target !== 'object') return false
      if (target.isContentEditable === true) return true
      const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : ''
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
    }

    /**
     * What one document keystroke does on the Kanban panel:
     *  - `close` — Escape with the drawer open and focus outside a field;
     *  - `blur`  — Escape inside a field of the open drawer (the first Escape
     *              leaves the field, so typed text is never thrown away);
     *  - `search` — `/` outside a field, without modifiers;
     *  - null — anything else, an IME composition, or a key a field already handled.
     */
    function kanbanKeyAction(event, { selected = null } = {}) {
      if (event === null || typeof event !== 'object' || event.isComposing === true || event.keyCode === 229) return null
      if (event.defaultPrevented === true) return null
      if (event.key === 'Escape') {
        if (selected === null || selected === undefined) return null
        return isEditable(event.target) ? 'blur' : 'close'
      }
      if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !isEditable(event.target)) return 'search'
      return null
    }

    /** Two letters of a claimant id for its avatar. */
    const avatarText = sessionId => String(sessionId ?? '').replace(/^session-/, '').replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase() || '··'

    /** Stroke glyphs (24×24, currentColor), shape first: status is never colour alone. */
    const GLYPHS = {
      lock: ['M7 11V7a5 5 0 0 1 10 0v4', 'M5 11h14v10H5z'],
      play: ['M7 4l13 8-13 8z'],
      run: ['M21 12a9 9 0 1 1-3-6.7L21 8', 'M21 3v5h-5'],
      eye: ['M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'],
      check: ['M20 6L9 17l-5-5'],
      msg: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
      // A round speech bubble: the Chat action, distinct from `msg` (open questions).
      chat: ['M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z'],
      doc: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z', 'M14 3v6h6'],
      ban: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M5.7 5.7l12.6 12.6'],
      x: ['M18 6L6 18', 'M6 6l12 12'],
      search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M21 21l-4.3-4.3'],
      chevron: ['M9 6l6 6-6 6'],
      alert: ['M12 3l10 18H2z', 'M12 10v5', 'M12 18h.01'],
      // Toolbar: a funnel (Filter), two chasing arrows (Reload, unlike `run`'s one), outward corners (Open full board).
      filter: ['M3 4h18l-7 8.5V19l-4 2v-8.5z'],
      refresh: ['M20.5 9A8.5 8.5 0 0 0 5.6 6.1L3 8.5', 'M3 3.5v5h5', 'M3.5 15a8.5 8.5 0 0 0 14.9 2.9L21 15.5', 'M21 20.5v-5h-5'],
      expand: ['M14 3h7v7', 'M21 3l-7 7', 'M10 21H3v-7', 'M3 21l7-7'],
      // Two people: Subagent configuration (M7.2).
      agents: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
    }
    const COLUMN_GLYPH = { locked: 'lock', ready: 'play', running: 'run', review: 'eye', done: 'check' }

    function Glyph({ name, size = 14 }) {
      return h('svg', {
        className: 'rb-kb-glyph', width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false',
      }, (GLYPHS[name] ?? []).map((d, position) => h('path', { key: `p${position}`, d })))
    }

    /** The `sidebar.panellist` icon: a board of three columns. The sidebar owns the label. */
    function KanbanIcon({ size }) {
      const edge = Number(size) > 0 ? Number(size) : 16
      return h('svg', {
        width: edge, height: edge, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
      },
      h('rect', { x: 3, y: 3.5, width: 18, height: 17, rx: 2.5 }),
      h('path', { d: 'M9 3.5v17M15 3.5v17' }),
      h('path', { d: 'M5.3 7.5h1.4M11.3 7.5h1.4M17.3 7.5h1.4M11.3 11h1.4M17.3 11h1.4M17.3 14.5h1.4' }))
    }

    /** Blocked by its owner with the explicit human-input marker. */
    function needsInput(task) {
      return task?.status === 'blocked' && task.needsHumanInput === true
    }

    /**
     * "Needs your input" (spec 2026-11-30-embedded-task-chat): only for a task
     * its owner blocked with the explicit human-input marker, never inferred
     * from the reason. With a linked chat and `onChat` it is a button opening
     * that task's chat (default session); without a chat it stays a text badge
     * that says so, and never creates one. Nothing here clears the marker.
     */
    function inputBadge({ task, onChat, t, key, noChatKey = 'input.noChat' }) {
      if (!needsInput(task)) return null
      const id = String(task.id)
      const badge = [h(Glyph, { key: 'g', name: 'alert', size: 11 }), h('span', { key: 'l' }, t('input.badge'))]
      if (chatIdsOf(task).length > 0 && typeof onChat === 'function') {
        const stop = (event) => event?.stopPropagation?.()
        return h('button', {
          key, type: 'button', className: 'rb-btn rb-kb-input', 'data-kanban-input': id,
          'aria-label': t('input.open', { id }), title: t('input.open', { id }),
          onClick: (event) => {
            stop(event)
            onChat(id)
          },
          onKeyDown: stop,
        }, badge)
      }
      const noChat = chatIdsOf(task).length === 0
      return h('span', { key, className: 'rb-kb-flag rb-kb-input', 'data-kanban-input': id },
        badge, noChat ? h('span', { key: 'n', className: 'rb-kb-input-note' }, ` · ${t(noChatKey)}`) : null)
    }

    /** One card: milestone colour + id, two-line title, claimant, flags, one primary action. */
    function KanbanCard({ card, selected, busy, startingId, onOpen, onStart, onChat, t }) {
      const { task, column, flags, swatch } = card
      const title = String(task.title ?? '')
      const claimant = typeof task.claim?.sessionId === 'string' && task.claim.sessionId !== '' ? task.claim.sessionId : null
      const shownWaiting = flags.waiting.slice(0, 2).join(', ')
      const moreWaiting = flags.waiting.length - 2
      const stop = (event) => event?.stopPropagation?.()
      const flagNodes = []
      // Called, not mounted: the badge is plain markup with no state of its own.
      const input = inputBadge({ task, onChat, t, key: 'input' })
      if (input !== null) flagNodes.push(input)
      if (flags.questions > 0) {
        const label = t('kanban.flag.questions', { count: flags.questions })
        flagNodes.push(h('span', { key: 'q', className: 'rb-kb-flag rb-kb-flag-question', title: label, role: 'img', 'aria-label': label },
          h(Glyph, { name: 'msg', size: 11 }), String(flags.questions)))
      }
      if (flags.revisions > 0) {
        const label = t('kanban.flag.revisions', { count: flags.revisions })
        flagNodes.push(h('span', { key: 'r', className: 'rb-kb-flag rb-kb-flag-revision', title: label },
          h(Glyph, { name: 'doc', size: 11 }), label))
      }
      if (flags.blocked) {
        flagNodes.push(h('span', { key: 'b', className: 'rb-kb-flag rb-kb-flag-blocked' },
          h(Glyph, { name: 'ban', size: 11 }), t('kanban.flag.blocked')))
      }
      if (flags.waiting.length > 0) {
        flagNodes.push(h('span', {
          key: 'w', className: 'rb-kb-flag rb-kb-flag-waiting', title: t('kanban.flag.waiting', { ids: flags.waiting.join(', ') }),
        }, h(Glyph, { name: 'lock', size: 11 }),
        t('kanban.flag.waiting', { ids: moreWaiting > 0 ? `${shownWaiting} ${t('kanban.flag.more', { count: moreWaiting })}` : shownWaiting })))
      }
      if (flags.droppedDeps?.length > 0) {
        const label = t('dropped.dependency', { ids: flags.droppedDeps.join(', ') })
        flagNodes.push(h('span', { key: 'd', className: 'rb-kb-flag rb-kb-flag-dropped', title: label }, label))
      }
      let action = null
      if (column === 'ready' && typeof onStart === 'function') {
        action = h('button', {
          type: 'button', className: 'rb-btn', disabled: busy === true, title: t('task.startHint'),
          onClick: (event) => {
            stop(event)
            onStart(task.id)
          },
          onKeyDown: stop,
        }, h(Glyph, { name: 'play', size: 11 }), startingId === task.id ? t('task.starting') : t('task.start'))
      } else if (column === 'review') {
        action = h('button', {
          type: 'button', className: 'rb-btn rb-btn-primary',
          onClick: (event) => {
            stop(event)
            onOpen(task.id)
          },
          onKeyDown: stop,
        }, t('kanban.review'))
      }
      // Chat only for a task with a linked session: no session means no chat, never a new one.
      const chatIds = Array.isArray(task.chatSessionIds) ? task.chatSessionIds.filter(id => typeof id === 'string' && id !== '') : []
      const chat = chatIds.length === 0 || typeof onChat !== 'function' ? null : h('button', {
        type: 'button', className: 'rb-btn', 'data-kanban-chat': task.id,
        'aria-label': t('chat.open', { id: task.id }), title: t('chat.open', { id: task.id }),
        onClick: (event) => {
          stop(event)
          onChat(task.id)
        },
        onKeyDown: stop,
      }, h(Glyph, { name: 'chat', size: 11 }), t('chat.action'))
      return h('article', {
        className: `rb-kb-card ${swatch}${column === 'done' ? ' rb-kb-card-done' : ''}`,
        tabIndex: 0,
        'data-kanban-task': task.id,
        'aria-current': selected === true ? 'true' : undefined,
        'aria-label': t(needsInput(task) ? 'kanban.cardLabelInput' : 'kanban.cardLabel', { id: task.id, title, column: t(`kanban.column.${column}`) }),
        onClick: () => onOpen(task.id),
        onKeyDown: (event) => {
          if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
          event.preventDefault?.()
          onOpen(task.id)
        },
      },
      h('div', { className: 'rb-kb-cardtop' },
        h('span', { className: 'rb-kb-tag', title: `${card.milestoneId}: ${card.milestoneTitle}` }, String(task.id)),
        h('span', { className: 'rb-grow' }),
        claimant === null ? null : h('span', {
          className: 'rb-kb-avatar', title: t('task.claimant', { id: claimant }), role: 'img', 'aria-label': t('task.claimant', { id: claimant }),
        }, avatarText(claimant)),
        column === 'done' ? h('span', { className: 'rb-kb-donemark', title: t('status.done') }, h(Glyph, { name: 'check', size: 14 })) : null),
      h('div', { className: 'rb-kb-cardtitle', title }, title),
      flagNodes.length === 0 ? null : h('div', { className: 'rb-kb-flags' }, flagNodes),
      action === null && chat === null ? null : h('div', { className: 'rb-row' }, action, chat))
    }

    /** One column: tone + glyph + name + count, a hint, and its cards; Done can collapse to a rail. */
    function KanbanColumn({ id, cards, collapsed, onToggle, selectedId, busy, startingId, onOpen, onStart, onChat, compact, t }) {
      const name = t(`kanban.column.${id}`)
      const label = t('kanban.columnLabel', { name, count: cards.length })
      if (collapsed) {
        return h('section', { className: `rb-kb-col rb-kb-c-${id} rb-kb-collapsed`, 'aria-label': label, 'data-kanban-column': id, tabIndex: compact ? -1 : undefined },
          h('button', {
            type: 'button', className: 'rb-kb-expand', 'aria-expanded': false,
            'aria-label': t('kanban.doneShow', { count: cards.length }), title: t('kanban.doneShow', { count: cards.length }),
            onClick: onToggle,
          },
          h('span', { className: 'rb-kb-colicon' }, h(Glyph, { name: COLUMN_GLYPH[id] })),
          h('span', null, name),
          h('span', { className: 'rb-kb-count' }, String(cards.length))))
      }
      return h('section', { className: `rb-kb-col rb-kb-c-${id}`, 'aria-label': label, 'data-kanban-column': id, tabIndex: compact ? -1 : undefined },
        h('div', { className: 'rb-kb-colhead' },
          h('span', { className: 'rb-kb-tone', 'aria-hidden': 'true' }),
          h('span', { className: 'rb-kb-colicon' }, h(Glyph, { name: COLUMN_GLYPH[id] })),
          h('h3', { className: 'rb-kb-colname' }, name),
          h('span', { className: 'rb-kb-count' }, String(cards.length)),
          h('span', { className: 'rb-grow' }),
          typeof onToggle === 'function' ? h('button', {
            type: 'button', className: 'rb-btn rb-btn-icon', 'aria-expanded': true,
            'aria-label': t('kanban.doneHide'), title: t('kanban.doneHide'), onClick: onToggle,
          }, h(Glyph, { name: 'x', size: 12 })) : null),
        h('p', { className: 'rb-kb-hint' }, t(`kanban.hint.${id}`)),
        cards.length === 0
          ? h('p', { className: 'rb-kb-empty' }, t('kanban.empty'))
          : h('ul', { className: 'rb-kb-list' }, cards.map(card => h('li', { key: card.task.id },
              h(KanbanCard, { card, selected: selectedId === card.task.id, busy, startingId, onOpen, onStart, onChat, t })))))
    }

    /**
     * "Needs your attention": open questions and blockers, each a button to its
     * task (drawer); a task waiting for human input also gets its badge, which
     * opens its chat.
     */
    function KanbanAttention({ questions, model, onOpen, onChat, t }) {
      const open = (Array.isArray(questions) ? questions : []).filter(question => questionOpen(question) && model.cards.has(question?.taskId))
      const blockers = [...model.cards.values()].filter(card => card.task.status === 'blocked')
      if (open.length === 0 && blockers.length === 0) return null
      const ids = []
      for (const id of [...open.map(question => question.taskId), ...blockers.map(card => card.task.id)]) {
        if (typeof id === 'string' && model.cards.has(id) && !ids.includes(id)) ids.push(id)
      }
      const parts = []
      if (open.length > 0) parts.push(t('kanban.attentionQuestions', { count: open.length }))
      if (blockers.length > 0) parts.push(t('kanban.attentionBlockers', { count: blockers.length }))
      return h('section', { className: 'rb-kb-attn', 'aria-label': t('attention.title') },
        h('span', { className: 'rb-kb-attn-icon' }, h(Glyph, { name: 'alert', size: 14 })),
        h('strong', null, t('attention.title')),
        h('span', { className: 'rb-muted' }, parts.join(' · ')),
        h('span', { className: 'rb-row rb-wrap' }, ids.map(id => {
          const task = model.cards.get(id)?.task
          const title = String(task?.title ?? '')
          const button = h('button', {
            key: id, type: 'button', className: 'rb-btn', title: t('attention.task', { id, title }),
            onClick: () => onOpen(id),
          }, id)
          const input = inputBadge({ task, onChat, t, key: `input:${id}` })
          return input === null ? button : h('span', { key: id, className: 'rb-row' }, button, input)
        })))
    }

    /**
     * Task detail drawer: the existing reply (AttentionContent for this task),
     * TaskCard (claim facts, Start, Release / Reopen, dependencies, criteria,
     * timeline, revisions with compare and decisions, review with Approve /
     * Feedback, Give feedback) and, once asked, the milestone feedback form.
     */
    function KanbanDrawer({ card, model, view, projectId, now, busy, handlers, attention, feedback, notice, actionError, onClose, onFeedbackLinked, onChat, sessions = false, t }) {
      const closeRef = useRef(null)
      const task = card.task
      useEffect(() => {
        if (typeof closeRef.current?.focus === 'function') closeRef.current.focus()
      }, [task.id])
      // Feedback destinations exclude dropped milestones; the card's own milestone is found among all.
      const milestones = usableMilestones(view)
      const milestone = validMilestones(view).find(item => item.id === card.milestoneId)
      const own = new Map([[task.id, model.index.get(task.id) ?? task]])
      const attentionState = { ...attention.state, questions: attention.state.questions.filter(question => question?.taskId === task.id) }
      const title = String(task.title ?? '')
      return h('aside', {
        className: 'rb-kb-drawer', role: 'dialog', 'aria-modal': 'false',
        'aria-label': t('kanban.drawer', { id: task.id, title }), 'data-kanban-drawer': task.id,
      },
      h('div', { className: `rb-kb-drawerhead ${card.swatch}` },
        h('span', { className: 'rb-kb-tag', title: `${card.milestoneId}: ${card.milestoneTitle}` }, String(task.id)),
        h('span', { className: `rb-kb-colchip rb-kb-c-${card.column}` },
          h(Glyph, { name: COLUMN_GLYPH[card.column], size: 12 }), t(`kanban.column.${card.column}`)),
        h('span', { className: 'rb-caption rb-kb-ellipsis', title: card.milestoneTitle }, `${card.milestoneId} · ${card.milestoneTitle}`),
        h('span', { className: 'rb-grow' }),
        h('button', {
          type: 'button', ref: closeRef, className: 'rb-btn rb-btn-icon', 'aria-label': t('kanban.close'), title: t('kanban.close'),
          onClick: onClose,
        }, h(Glyph, { name: 'x', size: 14 }))),
      h('div', { className: 'rb-kb-drawerbody' },
        h(ErrorLine, { error: actionError, t }),
        notice === null ? null : h('p', { className: 'rb-notice rb-notice-ok', role: 'status' }, notice),
        h(AttentionContent, { index: own, t, state: attentionState, controls: attention.controls, onChat, inTask: true }),
        h(TaskCard, { task, milestoneId: card.milestoneId, index: model.index, now, disabled: busy, handlers, t, expanded: true }),
        feedback === null || milestone === undefined || projectId === null ? null : h(FeedbackInbox, {
          key: `kb-inbox:${projectId}:${milestone.id}`, projectId, milestone, milestones, index: model.index, t,
          baseBranch: view.project?.baseBranch, roadmapPath: view.project?.roadmapPath,
          capture: { nonce: feedback.nonce, sourceTaskId: feedback.taskId }, onLinked: onFeedbackLinked, onChanged: () => {},
          sessions: sessions === true, openSession: handlers?.openSession,
        })))
    }

    /* ── retained chat target (shared by task chat and Master) ── */

    /** Reference-source label for `ctx.sessions.retain` (a free-form consumer id). */
    const CHAT_SOURCE = 'roadmap-task-chat'
    const IDLE_CHAT = Object.freeze({ sessionId: null, status: 'idle', reference: null, code: null })

    /**
     * One pane's retained target Session. `open(id)` releases any previous
     * reference (cancelling its waiter) and retains `id`; a `ready` that
     * settles after another `open`/`close` is discarded. Releasing only drops
     * this page's reference: it never stops the agent. The service is
     * resolved per open, so a shell without `sessions` gets an explicit
     * `unavailable` error instead of a broken activation.
     * @param {() => any} getSessions the `ctx.sessions` face, or undefined
     * @param {(state: object) => void} onChange
     */
    function createChatTarget(getSessions, onChange) {
      let state = IDLE_CHAT
      let held = null
      let generation = 0
      const set = (next, notify = true) => {
        state = next
        if (notify) onChange?.(state)
      }
      const drop = () => {
        if (held === null) return
        const { reference, abort } = held
        held = null
        try { abort?.abort() } catch { /* the waiter is gone either way */ }
        try { reference.release() } catch { /* already released or disposed */ }
      }
      // The raw error is for the console only; the pane shows localized text.
      const failed = (sessionId, error, code) => {
        if (error !== null && error !== undefined) console.warn?.('[roadmap-board] task chat could not open', sessionId, error)
        set({
          sessionId, status: 'error', reference: null,
          code: code ?? (typeof error?.code === 'string' && error.code !== '' ? error.code : 'open-failed'),
        })
      }
      function open(sessionId) {
        drop()
        const mine = ++generation
        if (typeof sessionId !== 'string' || sessionId === '') {
          set(IDLE_CHAT)
          return
        }
        let sessions
        try {
          sessions = getSessions()
        } catch {
          sessions = undefined
        }
        if (typeof sessions?.retain !== 'function') {
          failed(sessionId, null, 'unavailable')
          return
        }
        const abort = typeof AbortController === 'function' ? new AbortController() : null
        let reference
        try {
          reference = sessions.retain(sessionId, abort === null ? { source: CHAT_SOURCE } : { source: CHAT_SOURCE, signal: abort.signal })
        } catch (error) {
          failed(sessionId, error)
          return
        }
        held = { reference, abort }
        set({ sessionId, status: 'loading', reference, code: null })
        Promise.resolve(reference?.ready).then(() => {
          if (mine !== generation) return
          set({ ...state, status: 'ready' })
        }, (error) => {
          if (mine !== generation) return
          // Error state first: the provider must unmount before its reference
          // is released (reading a released binding throws). The pane calls
          // `releaseFailed()` from an effect, after that commit.
          failed(sessionId, error)
        })
      }
      return {
        get state() { return state },
        open,
        retry: () => open(state.sessionId),
        /**
         * The conversation under `reference` crashed: enter the `crashed`
         * error state, which unmounts its provider; `releaseFailed()` then
         * releases it. A crash of a reference no longer current is ignored.
         */
        crashed(reference) {
          if (held === null || held.reference !== reference) return
          generation += 1
          set({ sessionId: state.sessionId, status: 'error', reference: null, code: 'crashed' })
        },
        /** Release a reference whose open failed; call after the error state has rendered. */
        releaseFailed() {
          if (state.status === 'error') drop()
        },
        /** Release the reference; `quiet` skips the notification (an unmounting pane). */
        close({ quiet = false } = {}) {
          generation += 1
          drop()
          set(IDLE_CHAT, !quiet)
        },
      }
    }

    /** The fixed Chat view an embedded conversation renders (no view switcher). */
    function FixedChatView(props) {
      return props.renderSlot('conversation.session', { view: 'chat' })
    }

    /**
     * Child-slot body under the explicit SessionProvider: the native embedded
     * conversation, its shell state and hero derived from the embedded
     * Session as DSH ui-subagent's ConversationSlotPanel does.
     */
    function TaskConversation({ sessionId, useSession, useConversation, useSessions, renderFactorySlot }) {
      const session = useSession(value => value)
      const conversation = useConversation(value => value)
      const active = (conversation?.activeTargets?.size ?? 0) > 0
        || (session?.blank !== true && session?.awaitingFirstTurn !== true)
        || session?.running === true
      const shell = active ? 'active' : session?.promptAttempted === true ? 'engaging' : 'blank'
      const summaryBlank = useSessions(state => state?.byId?.[sessionId]?.blank)
      const settling = shell === 'blank' && session?.openState === 'loading' && summaryBlank !== true
      const hero = shell === 'blank' && (session?.openState === 'open' || summaryBlank === true)
      const mode = settling ? 'settling' : hero ? 'hero' : 'active'
      // DSH's `conversation.content` factory names this prop; it is not board terminology.
      const props = { variant: 'embedded', phase: mode, hero }
      return renderFactorySlot('conversation.content', props, { slots: { views: FixedChatView } })
    }

    /**
     * Keeps a render error in the embedded conversation inside the pane. The
     * Session binding throws once its reference is released or its session
     * ends; without this the slot renderer's boundary would replace the whole
     * board. `onCrash` moves the pane to its error state, which unmounts
     * this boundary; Retry mounts a new one, so it never resets itself.
     */
    class ChatBoundary extends (typeof React.Component === 'function' ? React.Component : class {}) {
      constructor(props) {
        super(props)
        this.props = props
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error: error ?? new Error('chat render failed') }
      }

      componentDidCatch(error) {
        console.warn?.('[roadmap-board] embedded chat stopped rendering', error)
        this.props.onCrash?.(error)
      }

      render() {
        return this.state.error === null ? this.props.children : this.props.fallback()
      }
    }
    /* ── embedded task chat (spec 2026-11-30-embedded-task-chat) ──────────── */

    /** Session-scoped child slots: one per board entry (a slot has exactly one declarer). */
    const CHAT_SLOT_MAIN = 'roadmap.task.conversation'
    const CHAT_SLOT_SIDEBAR = 'roadmap.task.conversation.sidebar'
    /** The viewport below which the full-board chat pane covers the board (the `.rb-kb-chatopen` @media rule). */
    const CHAT_NARROW_QUERY = '(max-width:900px)'

    /** Whether an open chat pane hides the board: always in compact, on the full board only when narrow. */
    function chatHidesBoard(compact) {
      if (compact) return true
      try {
        return globalThis.matchMedia?.(CHAT_NARROW_QUERY)?.matches === true
      } catch {
        return false
      }
    }

    /** A task's linked chat sessions: index 0 is the default, then earlier ones. */
    function chatIdsOf(task) {
      return Array.isArray(task?.chatSessionIds) ? task.chatSessionIds.filter(id => typeof id === 'string' && id !== '') : []
    }

    /**
     * The task chat pane: header (id, title, live status, session selector,
     * close or Back) and the native conversation of the selected linked
     * Session, keyed by that session. Errors never fall back to the
     * surrounding Session: without a seat, a service or an open reference,
     * the pane says so and offers Retry and Open in DSH.
     */
    function TaskChatPane({ task, chat, openSession, compact = false, onClose, t, project = null, integrating = null, onApprove, disabled = false, onOpenTask }) {
      const ids = chatIdsOf(task)
      const [picked, setPicked] = useState(null)
      const selected = picked !== null && ids.includes(picked) ? picked : (ids[0] ?? null)
      const [state, setState] = useState(IDLE_CHAT)
      const [attempt, setAttempt] = useState(0)
      // An Open in DSH failure belongs to one session and attempt; a switch or Retry clears it.
      const [openFailure, setOpenFailure] = useState(null)
      const openKey = `${attempt}:${selected ?? ''}`
      const openError = openFailure !== null && openFailure.key === openKey ? openFailure.code : null
      useEffect(() => {
        setOpenFailure(current => (current === null || current.key === openKey ? current : null))
      }, [openKey])
      const target = useRef(null)
      const firstControl = useRef(null)
      const seat = typeof chat?.SessionProvider === 'function' && typeof chat?.renderSlot === 'function' && typeof chat?.slot === 'string'
      if (target.current === null) target.current = createChatTarget(() => chat?.getSessions?.(), setState)
      useEffect(() => () => target.current?.close({ quiet: true }), [])
      useEffect(() => {
        firstControl.current?.focus?.({ preventScroll: true })
      }, [])
      useEffect(() => {
        if (!seat || selected === null) target.current.close()
        else target.current.open(selected)
      }, [selected, attempt, seat])
      // A failed open is released only after the commit that unmounted its provider.
      useEffect(() => {
        if (state.status === 'error') target.current.releaseFailed()
      }, [state])
      // Approve (& Merge): the drawer's authorized flow, from the header. Pane state only;
      // nothing here touches the retained conversation.
      const [confirming, setConfirming] = useState(null)
      const [approving, setApproving] = useState(false)
      const [approveError, setApproveError] = useState(null)
      const [approveNotice, setApproveNotice] = useState(null)
      const approveRef = useRef(null)
      const refocusApprove = useRef(false)
      const reviewable = task?.status === 'review' && typeof onApprove === 'function'
      const ownBranch = typeof task?.target?.branch === 'string' && task.target.branch !== '' && task.target.branch !== project?.baseBranch
      const running = integrating !== null && integrating !== undefined
      const approveLocked = disabled === true || approving || running
      const showConfirm = confirming !== null && reviewable
      const confirmRef = useRef(null)
      const refocusClose = useRef(false)
      const wasReviewable = useRef(reviewable)
      // Leaving review removes Approve and the confirmation; if focus was on either, it is
      // noted now, while the old nodes are still mounted, and moved to close/Back after commit.
      if (wasReviewable.current && !reviewable) {
        const active = globalThis.document?.activeElement
        if (active !== null && active !== undefined
          && ((approveRef.current !== null && active === approveRef.current)
            || (confirmRef.current !== null && (active === confirmRef.current || confirmRef.current.contains?.(active) === true)))) {
          refocusClose.current = true
        }
      }
      // A confirmation does not outlive the review it was opened for.
      useEffect(() => {
        if (confirming !== null && !reviewable) setConfirming(null)
      }, [reviewable, confirming])
      useEffect(() => {
        wasReviewable.current = reviewable
        if (refocusClose.current) {
          refocusClose.current = false
          refocusApprove.current = false
          firstControl.current?.focus?.({ preventScroll: true })
          return
        }
        if (!refocusApprove.current || showConfirm) return
        refocusApprove.current = false
        approveRef.current?.focus?.({ preventScroll: true })
      })
      // A request error belongs to the state it was made in: leaving review, a new run of
      // this task or a new outcome supersedes it.
      const runOf = integrating !== null && integrating !== undefined && integrating.taskId === task?.id ? 'run' : ''
      const errorEpoch = `${reviewable}|${runOf}|${task?.integration?.outcome ?? ''}:${task?.integration?.at ?? ''}`
      const lastEpoch = useRef(errorEpoch)
      useEffect(() => {
        if (lastEpoch.current === errorEpoch) return
        lastEpoch.current = errorEpoch
        setApproveError(null)
      }, [errorEpoch])
      const approve = (body) => {
        refocusApprove.current = true
        setConfirming(null)
        setApproveError(null)
        setApproveNotice(null)
        setApproving(true)
        let request
        try {
          request = Promise.resolve(onApprove(task.id, body))
        } catch (error) {
          request = Promise.reject(error)
        }
        request.then(
          (view) => setApproveNotice(view?.integrating?.taskId === task.id || ownBranch ? null : t('review.approved')),
          (error) => setApproveError(error ?? new Error('approve failed')),
        ).finally(() => setApproving(false))
      }
      const cancelConfirm = () => {
        refocusApprove.current = true
        setConfirming(null)
      }
      const title = String(task?.title ?? '')
      const id = String(task?.id ?? '')
      const live = seat && state.reference !== null && state.sessionId === selected && (state.status === 'loading' || state.status === 'ready')
      const failure = !seat ? { code: 'unavailable' } : state.status === 'error' && state.sessionId === selected ? state : null
      /** The explicit error UI: localized message, Retry, Open in DSH. */
      const errorBox = (code) => h('div', { className: 'rb-kb-chatstate' },
        h('p', { className: 'rb-notice rb-notice-error', role: 'alert' },
          code === 'unavailable' ? t('chat.error.unavailable') : code === 'crashed' ? t('chat.error.crashed') : t('chat.error.failed', { code })),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn', onClick: () => setAttempt(value => value + 1) }, t('retry')),
          typeof openSession !== 'function' ? null : h('button', {
            type: 'button', className: 'rb-btn',
            onClick: async () => {
              const key = openKey
              setOpenFailure(null)
              try {
                const result = await openSession(selected)
                if (result?.ok === false) setOpenFailure({ key, code: String(result.code ?? 'open-failed') })
              } catch (error) {
                console.warn?.('[roadmap-board] Open in DSH failed', selected, error)
                setOpenFailure({ key, code: 'open-failed' })
              }
            },
          }, t('chat.openInDsh'))),
        openError === null ? null : h('p', { className: 'rb-notice rb-notice-error', role: 'alert' }, t('chat.openFailed', { code: openError })))
      let body
      if (selected === null) {
        body = h('div', { className: 'rb-kb-chatstate' }, h('p', { className: 'rb-notice', role: 'status' }, t('chat.none')))
      } else if (live) {
        const reference = state.reference
        body = h(ChatBoundary, { key: `chat:${selected}`, onCrash: () => target.current.crashed(reference), fallback: () => errorBox('crashed') },
          h('div', { className: 'rb-kb-chatbody', 'data-chat-session': selected },
            h(chat.SessionProvider, { session: state.reference }, chat.renderSlot(chat.slot, {}))))
      } else if (failure !== null) {
        body = errorBox(failure.code)
      } else {
        body = h('div', { className: 'rb-kb-chatstate' }, h('p', { className: 'rb-notice', role: 'status' }, t('chat.loading')))
      }
      return h('section', {
        className: 'rb-kb-chat', role: 'region', 'aria-label': t('chat.pane', { id, title }), 'data-kanban-chat-pane': id,
      },
      h('header', { className: 'rb-kb-chathead' },
        compact ? h('button', { type: 'button', className: 'rb-btn', ref: firstControl, onClick: onClose },
          h('span', { style: { display: 'inline-flex', transform: 'scaleX(-1)' } }, h(Glyph, { name: 'chevron', size: 12 })), t('chat.back')) : null,
        h('span', { className: 'rb-kb-tag' }, id),
        h('span', { className: 'rb-kb-chattitle', title }, title),
        h(StatusBadge, { status: task?.status, t }),
        ids.length > 1 ? h('select', {
          className: 'rb-select', value: selected ?? '', 'aria-label': t('chat.session'), title: t('chat.session'),
          onChange: (event) => setPicked(String(event?.target?.value ?? '')),
        }, ids.map((sessionId, position) => h('option', { key: sessionId, value: sessionId, title: sessionId },
          t(position === 0 ? 'chat.sessionLatest' : 'chat.sessionEarlier', { id: shortSession(sessionId) })))) : null,
        !reviewable || showConfirm ? null : h('button', {
          type: 'button', className: 'rb-btn rb-btn-primary', ref: approveRef, 'data-chat-approve': id,
          // The name follows the visible label, in flight too (WCAG 2.5.3).
          'aria-label': t(approving ? 'chat.approvingLabel' : ownBranch ? 'chat.approveMergeLabel' : 'chat.approveLabel', { id }),
          // Busy stays focusable (aria-disabled) so focus and the Approving… label survive.
          disabled: false, 'aria-disabled': approveLocked ? 'true' : undefined, 'aria-busy': approving ? true : undefined,
          onClick: () => {
            if (approveLocked) return
            if (ownBranch) setConfirming({ task, project })
            else approve({})
          },
        }, approving ? t('review.approving') : t(ownBranch ? 'chat.approveMerge' : 'review.approve')),
        compact ? null : h('button', {
          type: 'button', className: 'rb-btn rb-btn-icon', ref: firstControl,
          'aria-label': t('chat.close'), title: t('chat.close'), onClick: onClose,
        }, h(Glyph, { name: 'x', size: 14 }))),
      // Fixed slots: the conversation below keeps its position and key whatever shows here.
      !showConfirm ? null : h('div', {
        className: 'rb-kb-chatapprove', ref: confirmRef,
        // Escape cancels the confirmation only; the board's pane Escape never sees it.
        onKeyDown: (event) => {
          if (event?.key !== 'Escape' || event.isComposing === true) return
          event.preventDefault?.()
          event.stopPropagation?.()
          cancelConfirm()
        },
      }, h(IntegrationConfirmation, {
        ...confirming, mode: 'approve', busy: approveLocked, t,
        onConfirm: () => {
          if (!approveLocked) approve({ confirmation: confirming.task.integrationToken })
        },
        onCancel: cancelConfirm,
      })),
      task === null || task === undefined ? null : h('div', { className: 'rb-kb-chatintegrate' },
        h(IntegrationStatus, { task, integrating: integrating ?? null, t }),
        h(ErrorLine, { error: approveError, t }),
        approveNotice === null ? null : h('p', { className: 'rb-notice rb-notice-ok', role: 'status' }, approveNotice),
        // After a failed merge the pane retries Approve & Merge only; approving without
        // merging stays in the task details, which this opens.
        reviewable && ownBranch && !running && !showConfirm && FALLBACK_OUTCOMES.includes(task.integration?.outcome)
          ? h('div', { className: 'rb-row rb-wrap' },
            h('span', { className: 'rb-caption' }, t('chat.approveElsewhere')),
            typeof onOpenTask !== 'function' ? null : h('button', { type: 'button', className: 'rb-btn', onClick: () => onOpenTask(task.id) }, t('chat.openTaskDetails')))
          : null),
      body)
    }

    /** Header: project picker, title, base, live status, progress by column, then the toolbar (children). */
    function KanbanHeader({ state, projects, model, onSelectProject, t, children }) {
      const view = state.view
      const projectId = state.projectId
      const known = projectId === null || projects.some(project => project.projectId === projectId) ? projects
        : [{ projectId, repoName: String(view?.project?.repoName ?? '') }, ...projects]
      const statusClass = state.streamError !== null ? ' rb-status-error' : (state.connected ? '' : ' rb-status-off')
      const statusText = state.streamError !== null ? t('connection.reconnecting') : (state.connected ? t('connection.live') : t('connection.offline'))
      const { done, total } = model.progress
      const percent = total === 0 ? 0 : Math.round((done / total) * 100)
      const summary = KANBAN_COLUMNS.map(id => `${t(`kanban.column.${id}`)} ${model.totals[id]}`).join(', ')
      const commit = shortCommit(view?.project?.baseCommit)
      return h('div', { className: 'rb-kb-top' },
        h('select', {
          className: 'rb-select rb-kb-project', value: projectId ?? '', 'aria-label': t('header.project'), title: t('header.project'),
          disabled: known.length <= 1,
          onChange: (event) => onSelectProject(String(event.target.value ?? '')),
        }, known.map(project => h('option', { key: project.projectId, value: project.projectId },
          t('header.projectOption', { repo: String(project.repoName ?? ''), id: project.projectId })))),
        h('h2', { className: 'rb-kb-title', title: String(view?.title ?? '') }, String(view?.title ?? t('header.untitled'))),
        view === null ? null : h('span', { className: 'rb-mono rb-caption', title: String(view.project?.baseCommit ?? '') },
          `${String(view.project?.baseBranch ?? '—')} @ ${commit ?? '—'}`),
        h('span', {
          className: `rb-status${statusClass}`, role: 'status',
          title: state.streamError === null ? statusText
            : `${statusText}${state.reconnectDelayMs === null ? '' : ` (${Math.round(state.reconnectDelayMs / 1000)}s)`}`,
        }, h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), statusText),
        h('span', { className: 'rb-grow' }),
        view === null ? null : h('span', { className: 'rb-kb-seg', role: 'img', 'aria-label': t('kanban.segments', { summary }), title: summary },
          [...KANBAN_COLUMNS].reverse().map(id => (model.totals[id] > 0
            ? h('span', { key: id, className: `rb-kb-c-${id}`, style: { flex: `${model.totals[id]} 1 0` } })
            : null))),
        view === null ? null : h('span', { className: 'rb-caption' }, t('kanban.progress', { done, total, percent })),
        children)
    }

    /** Ids that tie each board's toolbar buttons to what they control (several boards can be mounted). */
    let toolbarIds = 0

    /**
     * The board for one project store: header, filters, five columns, drawer.
     * Live: the store streams BoardViews; questions and revisions are re-read
     * on every view, so cards and flags follow the Host.
     */
    /** Move only the local horizontal scroller; scrollIntoView can move the shell too. */
    function jumpToColumn(scroller, id) {
      const column = scroller?.querySelector(`[data-kanban-column="${id}"]`)
      if (column === null || column === undefined) return
      column.focus({ preventScroll: true })
      scroller.scrollBy({ left: column.getBoundingClientRect().left - scroller.getBoundingClientRect().left - scroller.clientLeft })
    }

    function KanbanBoard({ store, projects, onSelectProject, onRefreshProjects, openSession, t,
      compact = false, onOpenFull, sessionStore, sessionId, focusOnMount = false, chat }) {
      const state = useBoard(store)
      const projectId = state.projectId
      const view = state.view
      const viewProject = view !== null && view?.project?.projectId === projectId ? projectId : null
      const attention = useAttention(viewProject, view)
      const revisions = useRevisions(viewProject, view), qaReports = useQaReports(viewProject, view)
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState(null)
      const [actionError, setActionError] = useState(null)
      const [now, setNow] = useState(() => Date.now())
      const [capabilities, setCapabilities] = useState(() => CAPABILITIES ?? { start: false })
      const [startingId, setStartingId] = useState(null)
      const [query, setQuery] = useState('')
      const [hidden, setHidden] = useState([])
      const [doneOpen, setDoneOpen] = useState(false)
      const [selectedId, setSelectedId] = useState(null)
      // Give feedback from the drawer: `{ taskId, milestoneId, nonce }` opens that milestone's capture form.
      const [feedback, setFeedback] = useState(null)
      const startRun = useRef({ cancelled: false })
      const rootRef = useRef(null)
      const scrollerRef = useRef(null)
      const searchRef = useRef(null)
      const returnFocus = useRef(null)
      const keys = useRef({ selected: null, close: () => {} })
      // The task whose chat pane is open; the drawer selection, filters and scroll survive it.
      const [chatId, setChatId] = useState(null)
      const chatReturn = useRef(null)
      // Toolbar: Search reveals its field, Filter opens a popover of milestone chips.
      const [searchOpen, setSearchOpen] = useState(false)
      const [filterOpen, setFilterOpen] = useState(false)
      const [toolIds] = useState(() => {
        toolbarIds += 1
        return { search: `rb-kb-search-${toolbarIds}`, filter: `rb-kb-filter-${toolbarIds}` }
      })
      const searchButtonRef = useRef(null)
      const filterButtonRef = useRef(null)
      const popoverRef = useRef(null)
      const focusSearch = useRef(false)
      /** Reveal the search field and focus it (now if it is mounted, else once it is). */
      const openSearch = () => {
        setSearchOpen(true)
        if (searchRef.current !== null && searchRef.current !== undefined) searchRef.current.focus?.()
        else focusSearch.current = true
      }
      useEffect(() => {
        if (!focusSearch.current || searchRef.current === null || searchRef.current === undefined) return
        focusSearch.current = false
        searchRef.current.focus?.()
      })
      const closeFilter = (restore) => {
        setFilterOpen(false)
        if (restore) filterButtonRef.current?.focus?.()
      }
      // An open popover closes on a pointer press anywhere outside it and its button.
      useEffect(() => {
        const doc = globalThis.document
        if (!filterOpen || typeof doc?.addEventListener !== 'function') return undefined
        const onDown = (event) => {
          const target = event?.target
          if (popoverRef.current?.contains?.(target) || filterButtonRef.current?.contains?.(target)) return
          setFilterOpen(false)
        }
        doc.addEventListener('pointerdown', onDown, true)
        return () => doc.removeEventListener?.('pointerdown', onDown, true)
      }, [filterOpen])
      const [agentsProjectId, setAgentsProjectId] = useState(null)
      const agentsButtonRef = useRef(null)
      const agentsDialogRef = useRef(null)
      const bindAgentsDialog = useCallback((dialog) => {
        agentsDialogRef.current = dialog
        if (dialog !== null && !dialog.open) dialog.showModal()
      }, [])
      const agentsOpen = projectId !== null && agentsProjectId === projectId
      const agentsDirty = useRef(false)
      const [agentsBlocked, setAgentsBlocked] = useState(false)
      const onAgentsDraft = useCallback((dirty) => {
        agentsDirty.current = dirty
        if (!dirty) setAgentsBlocked(false)
      }, [])
      useEffect(() => {
        if (agentsOpen || agentsProjectId === null) return
        // The project changed under the modal: React removed it without a close event.
        setAgentsProjectId(null)
        agentsDirty.current = false
        setAgentsBlocked(false)
        agentsButtonRef.current?.focus?.()
      }, [projectId, agentsOpen, agentsProjectId])
      /** Close unless an agent form is open; then say why and keep it. */
      const closeAgents = () => {
        if (agentsDirty.current) {
          setAgentsBlocked(true)
          return
        }
        agentsDialogRef.current?.close()
      }

      useEffect(() => () => {
        startRun.current.cancelled = true
      }, [])
      // Opened from the sidebar: the button that had focus is gone, so focus lands here, not on <body>.
      useEffect(() => {
        if (focusOnMount) rootRef.current?.focus?.({ preventScroll: true })
      }, [])
      useCapabilities(setCapabilities)
      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30_000)
        return () => clearInterval(timer)
      }, [])

      const perform = usePerform(setBusy, setActionError, setNotice)
      const open = useCallback((id) => {
        const active = globalThis.document?.activeElement
        returnFocus.current = { id, opener: active !== null && typeof active === 'object' ? active : null }
        // A card clicked while a chat is open closes the chat (scroll restores) and opens its drawer instead.
        if (chatReturn.current !== null) {
          chatReturn.current.focus = false
          setChatId(null)
        }
        setFeedback(current => (current !== null && current.taskId !== id ? null : current))
        setSelectedId(id)
      }, [])
      const close = useCallback(() => {
        setSelectedId(null)
        setFeedback(null)
      }, [])
      /** Open a task's chat, remembering what Back/close restores: scroll positions and the opener. */
      const openChat = useCallback((id) => {
        // Switching chats keeps the snapshot of the first open until the pane finally closes.
        if (chatReturn.current !== null) {
          setChatId(id)
          return
        }
        const active = globalThis.document?.activeElement
        const scrolls = []
        const remember = (element) => {
          if (element === null || typeof element !== 'object' || scrolls.some(entry => entry.element === element)) return
          scrolls.push({ element, top: Number(element.scrollTop) || 0, left: Number(element.scrollLeft) || 0 })
        }
        remember(scrollerRef.current)
        for (let element = rootRef.current, depth = 0; element !== null && element !== undefined && depth < 8; element = element.parentElement, depth += 1) {
          remember(element)
        }
        chatReturn.current = { id, opener: active !== null && typeof active === 'object' ? active : null, scrolls }
        setChatId(id)
      }, [])
      const closeChat = useCallback(() => setChatId(null), [])
      useEffect(() => {
        keys.current = chatId !== null ? { selected: chatId, close: closeChat, chat: true } : { selected: selectedId, close }
      })
      // A closed chat restores the board's scroll if the pane hid the board (compact, narrow);
      // beside a wide pane the board stayed visible, so the user's own scrolling is kept.
      // Focus then goes to its Chat button (else the opener, else the board).
      useEffect(() => {
        if (chatId !== null || chatReturn.current === null) return
        const { id, opener, scrolls, focus = true } = chatReturn.current
        chatReturn.current = null
        if (chatHidesBoard(compact)) {
          for (const { element, top, left } of scrolls) {
            try {
              element.scrollTop = top
              element.scrollLeft = left
            } catch {
              // Scroll is a convenience.
            }
          }
        }
        // A drawer shown in its place (newly opened, or selected underneath and back now) takes focus itself.
        if (!focus || selectedId !== null) return
        try {
          const root = rootRef.current
          const button = [...(root?.querySelectorAll?.('[data-kanban-chat]') ?? [])].find(element => element.getAttribute?.('data-kanban-chat') === id)
          const target = button ?? (opener?.isConnected === true && opener !== globalThis.document?.body ? opener : root)
          target?.focus?.({ preventScroll: true })
        } catch {
          // Focus is a convenience.
        }
      }, [chatId])

      // A compact tab may stay mounted while hidden. Its shortcuts are local;
      // the full board's document listener also leaves compact events alone.
      const onBoardKey = (event) => {
        // The embedded conversation owns its own keys (Escape, '/'); the pane header does not.
        if (event?.target?.closest?.('.rb-kb-chatbody')) return
        let action = kanbanKeyAction(event, { selected: keys.current.selected })
        if (action === null) return
        // '/' typed in the pane is the pane's. While the pane hides the board (compact, narrow),
        // its search is hidden too, so '/' is left alone; beside a wide pane the search stays visible.
        if (action === 'search' && (event?.target?.closest?.('.rb-kb-chat') || (keys.current.chat === true && chatHidesBoard(compact)))) return
        // The header has no text to lose: Escape on its selector closes the pane at once.
        if (action === 'blur' && event?.target?.closest?.('.rb-kb-chat')) action = 'close'
        event.preventDefault?.()
        if (action === 'close') keys.current.close()
        else if (action === 'blur') event.target?.blur?.()
        else openSearch()
      }
      useEffect(() => {
        const doc = globalThis.document
        if (compact || typeof doc?.addEventListener !== 'function') return undefined
        const onKey = (event) => {
          const root = rootRef.current
          if (root == null || root.isConnected === false || event.target?.closest?.('.rb-kb-sidebar')) return
          if (agentsDialogRef.current?.open) return
          onBoardKey(event)
        }
        doc.addEventListener('keydown', onKey)
        return () => doc.removeEventListener?.('keydown', onKey)
      }, [compact])

      // A closed drawer gives focus back to its card, else to what opened it, else to the board.
      useEffect(() => {
        if (selectedId !== null || returnFocus.current === null) return
        const { id, opener } = returnFocus.current
        returnFocus.current = null
        try {
          const root = rootRef.current
          // Never steal focus the user moved elsewhere (e.g. into search) meanwhile.
          const active = globalThis.document?.activeElement
          const drawer = root?.querySelector?.('[data-kanban-drawer]')
          if (active !== null && active !== undefined && active !== globalThis.document?.body && active.isConnected !== false
            && !(drawer?.contains?.(active) ?? false)) return
          const card = [...(root?.querySelectorAll?.('[data-kanban-task]') ?? [])].find(element => element.getAttribute('data-kanban-task') === id)
          const target = card ?? (opener?.isConnected === true && opener !== globalThis.document?.body ? opener : root)
          target?.focus?.()
        } catch {
          // Focus is a convenience.
        }
      }, [selectedId])

      const model = kanbanModel(view, {
        query, hidden,
        questions: viewProject === null ? [] : attention.state.questions,
        revisions: viewProject !== null && revisions.state.projectId === viewProject ? revisions.state.list : [],
      })
      // A task that left the roadmap closes its drawer for good (it does not pop back if it returns).
      const selectionGone = selectedId !== null && view !== null && !model.cards.has(selectedId)
      useEffect(() => {
        if (selectionGone) close()
      }, [selectionGone])
      const masterOpen = chatId === MASTER_CHAT
      const chatTask = chatId === null || masterOpen ? undefined : model.index.get(chatId)
      const chatGone = chatId !== null && !masterOpen && view !== null && chatTask === undefined
      useEffect(() => {
        if (chatGone) closeChat()
      }, [chatGone])
      // The picker follows the projects the Host knows.
      useEffect(() => {
        if (view !== null) onRefreshProjects?.()
      }, [projectId, view?.updatedAt])
      const { handlers, begin } = taskHandlers({
        store, projectId, view, perform, t, setNotice, setActionError, openSession, capabilities,
        startingId, setStartingId, startRun, revisions, qaReports,
        openFeedback: (milestoneId, taskId) => setFeedback({ milestoneId, taskId: taskId ?? null, nonce: ++captureRequests }),
      })
      if (compact && begin !== null) {
        const scope = claimScope(sessionStore, store, sessionId)
        if (scope.allowed) {
          handlers.ownTaskId = scope.ownTaskId
          handlers.claimHere = id => { begin(id, { mode: 'current', sessionId }).catch(() => {}) }
        }
      }
      const reload = () => {
        perform(() => reloadProject(store, projectId)).catch(() => {})
      }
      // Native modal handles focus containment and Escape, even when a task drawer is open.
      // DSH's global shortcut dispatcher listens on window and does not treat a native
      // <dialog> as modal, so keys typed here must not bubble past it.
      const agentsDialog = !agentsOpen ? null : h('dialog', {
        key: `agents:${projectId}`, ref: bindAgentsDialog, className: 'rb-kb-agents-dialog',
        role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'rb-kb-agents-title',
        onKeyDown: (event) => event.stopPropagation?.(),
        onCancel: (event) => {
          if (!agentsDirty.current) return
          event.preventDefault?.()
          setAgentsBlocked(true)
        },
        onClose: () => {
          // A browser may refuse to cancel a repeated Escape; reopen rather than drop the form.
          const dialog = agentsDialogRef.current
          if (agentsDirty.current && dialog !== null && dialog !== undefined && dialog.isConnected !== false) {
            if (!dialog.open) dialog.showModal()
            setAgentsBlocked(true)
            return
          }
          setAgentsProjectId(null)
          agentsDirty.current = false
          setAgentsBlocked(false)
          agentsButtonRef.current?.focus?.()
        },
      },
      h('div', { className: 'rb-kb-drawerhead' },
        h('h2', { id: 'rb-kb-agents-title', className: 'rb-section-title' }, t('kanban.subagents')),
        h('span', { className: 'rb-grow' }),
        h('button', {
          type: 'button', className: 'rb-btn rb-btn-icon', 'aria-label': t('kanban.subagentsClose'), title: t('kanban.subagentsClose'),
          onClick: closeAgents,
        }, h(Glyph, { name: 'x', size: 14 }))),
      h('div', { className: 'rb-kb-drawerbody' },
        agentsBlocked ? h('p', { className: 'rb-notice', role: 'alert' }, t('kanban.subagentsUnsaved')) : null,
        h(AgentsPanel, { projectId, t, embedded: true, onDraftChange: onAgentsDraft })))
      const clearFilters = () => {
        setQuery('')
        setHidden([])
      }
      const searchVisible = searchOpen || query !== ''
      const activeFilters = model.chips.filter(chip => chip.hidden).length + (query.trim() === '' ? 0 : 1)
      // Any active filter is said on the board, even when every task still matches it.
      const filtered = activeFilters > 0
      // Filters that leave nothing: say so (with a way out) instead of five empty columns.
      const noResults = filtered && model.total > 0 && model.shown === 0
      const filterName = activeFilters === 0 ? t('kanban.filters') : t('kanban.filtersActive', { count: activeFilters })
      const reloadName = busy ? t('reloading') : t('reload')
      const onFilterKey = (event) => {
        if (event?.key !== 'Escape' || !filterOpen) return
        event.preventDefault?.()
        event.stopPropagation?.()
        closeFilter(true)
      }
      // The board's Clear filters (status row, no-results line) unmounts itself: hand focus to the Filter button, which stays.
      const clearOnBoard = () => {
        clearFilters()
        filterButtonRef.current?.focus?.()
      }
      const clearButton = () => h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: clearOnBoard }, t('kanban.clearFilters'))
      // The popover's Clear filters unmounts itself: hand focus to a chip that stays, so Escape still closes the popover.
      const clearInPopover = () => {
        clearFilters()
        const chip = popoverRef.current?.querySelector?.('.rb-kb-chip')
        if (chip !== null && chip !== undefined) chip.focus?.()
        else filterButtonRef.current?.focus?.()
      }
      // Focus that leaves both the popover and its button (Tab onto a card) closes it, and stays where it went.
      // A null relatedTarget (a click that focuses nothing) is not a departure; outside presses close it anyway.
      // Nor is focus falling back to an ancestor: a click on popover padding (or, in Safari, on a chip) focuses the board root.
      const onFilterBlur = (event) => {
        const next = event?.relatedTarget
        if (next === null || next === undefined) return
        if (popoverRef.current?.contains?.(next) || filterButtonRef.current?.contains?.(next)) return
        if (popoverRef.current != null && next.contains?.(popoverRef.current)) return
        setFilterOpen(false)
      }
      const tools = h('div', { className: 'rb-kb-tools' },
        view === null ? null : h('button', {
          type: 'button', ref: searchButtonRef, className: `rb-btn rb-kb-tool${searchVisible ? ' rb-kb-tool-active' : ''}`,
          'aria-label': t('kanban.search'), title: t('kanban.search'), 'aria-expanded': searchVisible,
          'aria-controls': searchVisible ? toolIds.search : undefined, 'aria-keyshortcuts': '/',
          // Never hide an active query: with text the toggle only refocuses the field.
          onClick: () => (searchVisible && query === '' ? setSearchOpen(false) : openSearch()),
        }, h(Glyph, { name: 'search', size: 16 })),
        view === null ? null : h('button', {
          type: 'button', ref: filterButtonRef, className: `rb-btn rb-kb-tool${activeFilters > 0 ? ' rb-kb-tool-active' : ''}`,
          'aria-label': filterName, title: filterName, 'aria-expanded': filterOpen, 'aria-haspopup': 'dialog',
          'aria-controls': toolIds.filter, onKeyDown: onFilterKey, onBlur: onFilterBlur,
          onClick: () => setFilterOpen(value => !value),
        }, h(Glyph, { name: 'filter', size: 16 }),
        activeFilters === 0 ? null : h('span', { className: 'rb-kb-badge', 'aria-hidden': 'true' }, String(activeFilters))),
        view === null || !filterOpen ? null : h('div', {
          id: toolIds.filter, ref: popoverRef, className: 'rb-kb-pop', role: 'dialog', 'aria-label': t('kanban.filters'),
          onKeyDown: onFilterKey, onBlur: onFilterBlur,
        },
        h('div', { className: 'rb-kb-chips', role: 'group', 'aria-label': t('kanban.milestones') },
          model.chips.map(chip => h('button', {
            key: chip.id, type: 'button', className: `rb-kb-chip ${chip.swatch}`, 'aria-pressed': !chip.hidden,
            title: `${chip.id}: ${chip.title}`,
            'aria-label': t('kanban.chipLabel', { id: chip.id, title: chip.title, done: chip.done, total: chip.total }),
            onClick: () => setHidden(current => (current.includes(chip.id) ? current.filter(id => id !== chip.id) : [...current, chip.id])),
          },
          h('span', { className: 'rb-kb-swatch', 'aria-hidden': 'true' }),
          h('span', null, chip.id),
          h('span', { className: 'rb-caption' }, `${chip.done}/${chip.total}`)))),
        activeFilters === 0 ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: clearInPopover }, t('kanban.clearFilters'))),
        h('button', {
          // Busy keeps it focusable (aria-disabled, not disabled) so focus is not dropped and Reloading… is announced.
          type: 'button', className: 'rb-btn rb-kb-tool', disabled: projectId === null, 'aria-busy': busy,
          'aria-disabled': busy ? 'true' : undefined,
          'aria-label': reloadName, title: reloadName, onClick: () => { if (!busy) reload() },
        }, h('span', { className: busy ? 'rb-kb-toolglyph rb-kb-spin' : 'rb-kb-toolglyph', 'aria-hidden': 'true' },
          h(Glyph, { name: 'refresh', size: 16 }))),
        compact ? null : h('button', {
          type: 'button', ref: agentsButtonRef, className: 'rb-btn rb-kb-tool', disabled: projectId === null,
          'aria-label': t('kanban.subagents'), title: t('kanban.subagents'), 'aria-haspopup': 'dialog',
          onClick: () => setAgentsProjectId(projectId),
        }, h(Glyph, { name: 'agents', size: 16 })),
        h('button', { type: 'button', className: `rb-btn rb-kb-tool${masterOpen ? ' rb-kb-tool-active' : ''}`, disabled: projectId === null,
          'aria-label': t('master.open'), title: t('master.open'), 'aria-pressed': masterOpen, onClick: () => openChat(MASTER_CHAT) }, h(Glyph, { name: 'chat', size: 16 })),
        compact ? h('button', {
          type: 'button', className: 'rb-btn rb-kb-tool rb-kb-full', disabled: projectId === null,
          'aria-label': t('kanban.openFull'), title: t('kanban.openFull'),
          onClick: () => {
            try { onOpenFull(projectId); setActionError(null) }
            catch { setActionError(new BoardError('open-board-failed', t('error.open-board-failed'))) }
          },
        }, h(Glyph, { name: 'expand', size: 16 })) : null)
      const header = h('header', { className: 'rb-kb-head' },
        h(KanbanHeader, { state, projects, model, onSelectProject, t }, tools),
        view === null || (!searchVisible && !filtered) ? null : h('div', { className: 'rb-kb-filters' },
          !searchVisible ? null : h('label', { className: 'rb-kb-search', id: toolIds.search },
            h(Glyph, { name: 'search', size: 14 }),
            h('input', {
              ref: searchRef, type: 'search', value: query, placeholder: t('kanban.searchPlaceholder'),
              'aria-label': t('kanban.search'), 'aria-keyshortcuts': '/', autoComplete: 'off', spellCheck: false,
              onChange: (event) => setQuery(String(event.target.value ?? '')),
              onKeyDown: (event) => {
                if (event.key !== 'Escape') return
                event.preventDefault?.()
                // Text first; an empty field folds back into its button.
                if (query !== '') {
                  setQuery('')
                  return
                }
                setSearchOpen(false)
                searchButtonRef.current?.focus?.()
              },
            })),
          // The filter state stays on the board, not only inside the popover.
          !filtered ? null : h('span', { className: 'rb-row' },
            h('span', { className: 'rb-caption', role: 'status' }, t('kanban.filtered', { shown: model.shown, total: model.total })),
            clearButton())),
        view === null ? null : h(KanbanAttention, { questions: viewProject === null ? [] : attention.state.questions, model, onOpen: open, onChat: openChat, t }))

      const chatOpen = view !== null && (chatTask !== undefined || masterOpen)
      const rootProps = { className: `${compact ? 'rb-kb rb-kb-compact' : 'rb-kb'}${chatOpen ? ' rb-kb-chatopen' : ''}`, ref: rootRef, tabIndex: -1,
        'data-roadmap-kanban': '', onKeyDown: compact ? onBoardKey : undefined }
      if (view === null) {
        return h('div', rootProps, header, agentsDialog, h(ErrorLine, { error: actionError, t }),
          h('div', { className: 'rb-kb-status' },
            state.loadError !== null
              ? h('div', { className: 'rb-card' },
                  h('h3', { className: 'rb-section-title' }, t('error.title')),
                  h(ErrorLine, { error: state.loadError, t }),
                  h('button', {
                    type: 'button', className: 'rb-btn', style: { marginTop: '6px' },
                    onClick: () => {
                      onRefreshProjects?.()
                      perform(() => retry(store)).catch(() => {})
                    },
                  }, t('retry')))
              : h('p', { className: 'rb-notice', role: 'status' }, t('loading'))))
      }

      const selected = selectedId === null ? undefined : model.cards.get(selectedId)
      // The full board reserves its header beside an open drawer (see .rb-kb-draweropen).
      if (!compact && selected !== undefined && !chatOpen) rootProps.className += ' rb-kb-draweropen'
      return h('div', rootProps,
        header, agentsDialog,
        selected !== undefined ? null : h(ErrorLine, { error: actionError, t }),
        selected !== undefined || notice === null ? null : h('p', { className: 'rb-notice rb-notice-ok rb-kb-notice', role: 'status' }, notice),
        state.streamError === null ? null : h('p', { className: 'rb-notice rb-kb-notice', role: 'status' },
          state.reconnectDelayMs === null ? t('connection.reconnecting')
            : `${t('connection.reconnecting')} ${Math.round(state.reconnectDelayMs / 1000)}s`),
        h(ErrorsBlock, { errors: view.errors, t }),
        !compact || model.chips.length + model.total === 0 || noResults ? null : h('div', { className: 'rb-kb-jumps', role: 'group', 'aria-label': t('kanban.jumpColumns') },
          KANBAN_COLUMNS.map(id => {
            const name = t(`kanban.column.${id}`)
            const count = model.columns[id].length
            return h('button', {
              key: id, type: 'button', className: `rb-btn rb-kb-jump rb-kb-c-${id}`, 'data-kanban-jump': id,
              'aria-label': t('kanban.columnLabel', { name, count }), onClick: () => jumpToColumn(scrollerRef.current, id),
            }, h(Glyph, { name: COLUMN_GLYPH[id], size: 12 }), h('span', null, name), h('span', { className: 'rb-kb-count' }, count))
          })),
        model.chips.length + model.total === 0
          ? h('p', { className: 'rb-notice rb-kb-notice' }, t('milestones.empty'))
          : noResults
            ? h('p', { className: 'rb-notice rb-kb-notice rb-kb-noresults' }, h('span', null, t('kanban.noResults')), clearButton())
            : h('div', { className: 'rb-kb-board', ref: scrollerRef }, KANBAN_COLUMNS.map(id => h(KanbanColumn, {
              key: id, id, cards: model.columns[id], t, busy, startingId, selectedId, compact,
              collapsed: id === 'done' && !doneOpen,
              onToggle: id === 'done' ? () => setDoneOpen(value => !value) : undefined,
              onOpen: open,
              onStart: typeof handlers.start === 'function' ? handlers.start : undefined,
              onChat: openChat,
            }))),
        h(DroppedGroup, { milestones: droppedMilestones(view), t }),
        selected === undefined || chatOpen ? null : h(KanbanDrawer, {
          key: `drawer:${selected.task.id}`, card: selected, model, view, projectId, now, busy, handlers, attention, t,
          feedback: feedback !== null && feedback.taskId === selected.task.id ? feedback : null,
          notice, actionError, onClose: close, onChat: openChat, sessions: capabilities?.start === true,
          onFeedbackLinked: () => { reloadProject(store, projectId).catch(() => {}) },
        }),
        chatOpen && masterOpen ? h(MasterPane, { key: `master:${projectId}`, projectId, projectName: String(view?.project?.repoName || projectId), chat, openSession, compact, onClose: closeChat, t, version: view }) : null,
        chatOpen && !masterOpen ? h(TaskChatPane, {
          key: `chat:${chatTask.id}`, task: chatTask, chat, openSession, compact, onClose: closeChat, t,
          project: handlers.project, integrating: handlers.integrating, onApprove: handlers.approve, disabled: busy,
          // Approve without merging lives in the drawer: open it as a card click does (closes the chat).
          onOpenTask: open,
        }) : null)
    }

    /**
     * The root-scoped main panel (no Session in scope): the project comes from
     * GET /projects, the last pick is remembered per browser, and each project
     * renders on its own project-keyed store.
     */
    function KanbanPanel({ openSession, t, requestedProject = null, onManualProject, chat }) {
      const [projects, setProjects] = useState(null)
      const [loadError, setLoadError] = useState(null)
      const [projectId, setProjectId] = useState(() => requestedProject ?? rememberedProject())
      const [attempt, setAttempt] = useState(0)
      useEffect(() => {
        let cancelled = false
        setLoadError(null)
        loadProjects().then((list) => {
          if (cancelled) return
          setProjects(list)
          if (requestedProject === null) setProjectId(current => pickProject(list, current))
        }, (error) => {
          if (cancelled) return
          setLoadError(failure(error))
        })
        return () => {
          cancelled = true
        }
      }, [attempt])
      const refresh = useCallback(() => setAttempt(value => value + 1), [])
      const choose = useCallback((next) => {
        if (typeof next !== 'string' || next === '') return
        setProjectId(next)
        rememberProject(next)
        onManualProject?.(next)
      }, [onManualProject])
      const known = Array.isArray(projects) ? projects : []
      const active = requestedProject === null ? pickProject(known, projectId) : projectId
      if (active === null) {
        return h('div', { className: 'rb-kb', 'data-roadmap-kanban': '' },
          h('div', { className: 'rb-kb-status' },
            loadError !== null
              ? h('div', { className: 'rb-card' },
                  h('h3', { className: 'rb-section-title' }, t('error.title')),
                  h(ErrorLine, { error: loadError, t }),
                  h('button', { type: 'button', className: 'rb-btn', style: { marginTop: '6px' }, onClick: () => setAttempt(value => value + 1) }, t('retry')))
              : h('p', { className: 'rb-notice', role: 'status' }, projects === null ? t('loading') : t('error.noProjects'))))
      }
      const store = storeForProject(active)
      return h(KanbanBoard, { key: store.key, store, projects: known, onSelectProject: choose, onRefreshProjects: refresh, openSession, t,
        focusOnMount: requestedProject !== null, chat })
    }

    /* ── project agents (spec 2026-11-28-agent-directory §3) ─────────────── */

    const agentsPath = (projectId, suffix = '') => `/projects/${encodeURIComponent(projectId)}/agents${suffix}`

    /** GET /projects/:id/agents. */
    async function loadAgents(projectId) {
      const payload = await request(agentsPath(projectId))
      return Array.isArray(payload?.agents) ? payload.agents : []
    }

    /** POST a new agent (`hash === null`) or PUT an edit; answers the saved agent. */
    async function saveAgent(projectId, draft) {
      const payload = draft.hash === null
        ? await request(agentsPath(projectId), { method: 'POST', body: { name: draft.name, description: draft.description, body: draft.body } })
        : await request(agentsPath(projectId, `/${encodeURIComponent(draft.name)}`), { method: 'PUT', body: { description: draft.description, body: draft.body, hash: draft.hash } })
      return payload?.agent ?? null
    }

    /** POST /projects/:id/agents/:name/remove with the hash the human saw. */
    function removeAgentRequest(projectId, name, hash) {
      return request(agentsPath(projectId, `/${encodeURIComponent(name)}/remove`), { method: 'POST', body: { hash } })
    }

    /** GET /projects/:id/models: the live DSH catalog. */
    async function loadModels(projectId) {
      const payload = await request(`/projects/${encodeURIComponent(projectId)}/models`)
      return payload?.models ?? null
    }

    /** PUT /projects/:id/agents/:name/model. */
    async function setAgentModel(projectId, name, selection) {
      const payload = await request(agentsPath(projectId, `/${encodeURIComponent(name)}/model`), { method: 'PUT', body: { selection } })
      return payload?.agent ?? null
    }

    const routeLabel = route => `${route.provider}/${route.model}${route.reasoningEffort === undefined ? '' : ` · ${route.reasoningEffort}`}`

    /** A selection as a <select> value: '' (none), 'default', or a JSON route. */
    function selectionValue(selection) {
      if (selection === null || selection === undefined) return ''
      if (selection.kind === 'default') return 'default'
      return `route:${JSON.stringify([selection.provider, selection.model, selection.reasoningEffort ?? null])}`
    }

    /** The inverse of {@link selectionValue}. */
    function selectionFromValue(value) {
      if (value === '') return null
      if (value === 'default') return { kind: 'default' }
      const [provider, model, effort] = JSON.parse(value.slice('route:'.length))
      return { kind: 'route', provider, model, ...(effort === null ? {} : { reasoningEffort: effort }) }
    }

    /** Dropdown options; a current route missing from the catalog stays visible as "not available". */
    function modelOptions(models, current, t) {
      const fallback = models?.default ?? null
      const options = [
        { value: 'default', label: fallback === null ? t('agents.model.defaultMissing') : t('agents.model.default', { model: routeLabel(fallback) }) },
      ]
      if (current == null) options.unshift({ value: '', label: t('agents.model.none'), disabled: true })
      for (const choice of Array.isArray(models?.choices) ? models.choices : []) {
        const efforts = Array.isArray(choice.efforts) && choice.efforts.length > 0 ? choice.efforts : [null]
        for (const effort of efforts) {
          const selection = { kind: 'route', provider: choice.provider, model: choice.model, ...(effort === null ? {} : { reasoningEffort: effort.id }) }
          options.push({ value: selectionValue(selection), label: `${choice.providerName} · ${choice.modelName}${effort === null ? '' : ` · ${effort.name}`}` })
        }
      }
      const value = selectionValue(current)
      if (value !== '' && value !== 'default' && !options.some(option => option.value === value)) {
        options.push({ value, label: t('agents.model.unlisted', { model: routeLabel(current) }), disabled: true })
      }
      return options
    }

    /** The model of one agent. */
    function AgentModelSelect({ agent, models, busy, t, onChange }) {
      const options = modelOptions(models, agent.model, t)
      const disabled = busy === true || models == null
      return h('label', { className: 'rb-label rb-agent-model-field' }, t('agents.model.label', { name: String(agent.name) }),
        h('select', {
          className: 'rb-select', value: selectionValue(agent.model), disabled,
          onChange: (event) => {
            const value = String(event.target.value ?? '')
            if (!disabled && options.some(option => option.value === value && !option.disabled)) onChange(selectionFromValue(value))
          },
        }, options.map(option => h('option', { key: option.value, value: option.value, disabled: option.disabled }, option.label))))
    }

    /** GET /projects/:id/agent-links: what the link action would do. */
    async function loadLinks(projectId) {
      const payload = await request(`/projects/${encodeURIComponent(projectId)}/agent-links`)
      return { links: Array.isArray(payload?.links) ? payload.links : [], warning: null }
    }

    /** POST /projects/:id/agent-links: create the missing links. */
    async function applyLinksRequest(projectId) {
      const payload = await request(`/projects/${encodeURIComponent(projectId)}/agent-links`, { method: 'POST', body: {} })
      return { links: Array.isArray(payload?.links) ? payload.links : [], warning: typeof payload?.warning === 'string' ? payload.warning : null }
    }

    const LINK_STATES = ['missing', 'linked', 'conflict']

    /** Preview, then create, the links that let Codex and Claude Code read `.agent/`. */
    function AgentLinks({ projectId, t, initial }) {
      const [links, setLinks] = useState(() => initial ?? null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [warning, setWarning] = useState(null)
      const act = (work) => {
        setBusy(true)
        setError(null)
        setWarning(null)
        return Promise.resolve().then(work).then((value) => {
          setBusy(false)
          setLinks(value.links)
          setWarning(value.warning)
        }, (failure) => {
          setBusy(false)
          setError(failure)
          if (Array.isArray(failure?.details?.links)) setLinks(failure.details.links)
        })
      }
      const list = Array.isArray(links) ? links : []
      const canApply = list.some(link => link.state === 'missing') && !list.some(link => link.state === 'conflict')
      return h('div', { className: 'rb-agent-links' },
        h('div', { className: 'rb-row rb-wrap' },
          h('h4', { className: 'rb-section-title' }, t('agents.links.title')),
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => act(() => loadLinks(projectId)) }, t('agents.links.preview')),
          links === null ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy || !canApply, onClick: () => act(() => applyLinksRequest(projectId)) }, t('agents.links.apply'))),
        h(AgentError, { error, t }),
        warning === null ? null : h('p', { className: 'rb-notice', role: 'status' }, warning),
        links === null ? null : h('ul', { className: 'rb-agent-dir' }, list.map(link => {
          const state = LINK_STATES.includes(link.state) ? link.state : 'conflict'
          return h('li', { key: link.path, className: 'rb-row rb-wrap' },
            h('span', { className: 'rb-mono' }, `${link.path} → ${link.target}`),
            h('span', { className: `rb-agent-status rb-agent-link-${state}` }, t(`agents.links.state.${state}`, { detail: String(link.detail ?? '') })))
        })))
    }

    const AGENT_STATUSES = ['ready', 'not-assigned', 'model-unavailable', 'invalid']

    /** A failure from the agents API: the copy for its code, then the Host's reason. */
    function AgentError({ error, t }) {
      if (error === null || error === undefined) return null
      const code = errorCode(error)
      const key = `error.${code}`
      const copy = hasCopy(t, key) ? t(key) : t('error.unknown', { code })
      const message = String(error.message ?? '')
      return h('p', { className: 'rb-notice rb-notice-error', role: 'alert' }, message === '' ? copy : `${copy} ${message}`)
    }

    /** New or edit form; the name is fixed once the agent exists. */
    function AgentForm({ draft, busy, t, onCancel, onSave }) {
      const [name, setName] = useState(() => draft.name)
      const [description, setDescription] = useState(() => draft.description)
      const [body, setBody] = useState(() => draft.body)
      const isNew = draft.hash === null
      const title = isNew ? t('agents.form.newTitle') : t('agents.form.editTitle', { name: draft.name })
      const submit = (event) => {
        event?.preventDefault?.()
        onSave({ name: name.trim(), description, body, hash: draft.hash })
      }
      return h('form', { className: 'rb-card rb-agent-form', onSubmit: submit, 'aria-label': title },
        h('h4', { className: 'rb-section-title' }, title),
        h('label', { className: 'rb-label' }, t('agents.form.name'),
          h('input', {
            className: 'rb-input rb-mono', name: 'name', value: name, disabled: busy === true || !isNew,
            autoComplete: 'off', spellCheck: false, maxLength: 64,
            onChange: (event) => setName(String(event.target.value ?? '')),
          })),
        h('label', { className: 'rb-label' }, t('agents.form.description'),
          h('input', {
            className: 'rb-input', name: 'description', value: description, disabled: busy === true, maxLength: 1024,
            onChange: (event) => setDescription(String(event.target.value ?? '')),
          })),
        h('label', { className: 'rb-label' }, t('agents.form.body'),
          h('textarea', {
            className: 'rb-input', name: 'body', rows: 8, value: body, disabled: busy === true,
            onChange: (event) => setBody(String(event.target.value ?? '')),
          })),
        h('div', { className: 'rb-row' },
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy === true, onClick: onCancel }, t('agents.form.cancel')),
          h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: busy === true }, t('agents.form.save'))))
    }

    /** One agent: name, status, purpose (or why the file is invalid), actions and model control. */
    function AgentDirRow({ agent, t, busy, confirming, onEdit, onAskRemove, onCancelRemove, onRemove, modelControl = null }) {
      const status = AGENT_STATUSES.includes(agent.status) ? agent.status : 'invalid'
      const locked = busy === true || agent.hash === null
      return h('li', { className: 'rb-agent-dir-row' },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-mono' }, String(agent.name)),
          h('span', { className: `rb-agent-status rb-agent-status-${status}` }, t(`agents.status.${status}`)),
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: onEdit }, t('agents.edit')),
          confirming
            ? [
                h('button', { key: 'yes', type: 'button', className: 'rb-btn rb-btn-danger', disabled: busy === true, onClick: onRemove }, t('agents.removeConfirm')),
                h('button', { key: 'no', type: 'button', className: 'rb-btn', disabled: busy === true, onClick: onCancelRemove }, t('agents.removeCancel')),
              ]
            : h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: onAskRemove }, t('agents.remove'))),
        agent.error === null || agent.error === undefined
          ? h('p', { className: 'rb-caption' }, String(agent.description))
          : h('p', { className: 'rb-notice rb-notice-error' }, t('agents.invalid', { reason: String(agent.error) })),
        typeof agent.reason === 'string' && agent.reason !== '' ? h('p', { className: 'rb-caption' }, t('agents.reason', { reason: agent.reason })) : null,
        modelControl)
    }

    const NEW_DRAFT = Object.freeze({ name: '', description: '', body: '', hash: null })

    /**
     * The project-level agents section. Collapsed by default; opening it loads
     * the agents and live models. `initial` seeds state (tests and snapshots).
     * @param {{ projectId: string|null, t: Function, initial?: { open?: boolean, agents?: any[], models?: any, draft?: any } }} props
     */
    function AgentsPanel({ projectId, t, initial, embedded = false, onDraftChange }) {
      const [open, setOpen] = useState(() => embedded || initial?.open === true)
      const [agents, setAgents] = useState(() => initial?.agents ?? null)
      const [models, setModels] = useState(() => initial?.models ?? null)
      const [modelsLoading, setModelsLoading] = useState(false)
      const [modelSaving, setModelSaving] = useState(false)
      const [modelsError, setModelsError] = useState(null)
      const [draft, setDraft] = useState(() => initial?.draft ?? null)
      const [confirming, setConfirming] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)

      const refreshGeneration = useRef(0)
      // The modal host must not discard an unsaved form (main board, Escape or ✕).
      useEffect(() => {
        if (typeof onDraftChange === 'function') onDraftChange(draft !== null)
      }, [draft, onDraftChange])

      const refresh = useCallback(() => {
        if (typeof projectId !== 'string' || projectId === '') return Promise.resolve()
        const generation = ++refreshGeneration.current
        const latest = handler => value => {
          if (refreshGeneration.current === generation) handler(value)
        }
        setModelsLoading(true)
        setModelsError(null)
        return Promise.all([
          loadAgents(projectId).then(latest(setAgents), latest(failure => {
            setError(failure)
            setAgents(previous => previous ?? [])
          })),
          loadModels(projectId).then(latest(catalog => {
            setModels(catalog)
            setModelsLoading(false)
          }), latest(failure => {
            setModelsLoading(false)
            setModels(null)
            setModelsError(failure)
          })),
        ])
      }, [projectId])
      useEffect(() => {
        if (open) void refresh()
      }, [open, refresh])

      /** One request at a time; a stale save reloads the form with the file as it is now (spec §3). */
      const run = (work, after) => {
        setBusy(true)
        setError(null)
        return Promise.resolve().then(work).then(after).then(
          (value) => {
            setBusy(false)
            return value
          },
          (failure) => {
            setBusy(false)
            setError(failure)
            const current = failure?.details?.agent
            if (failure?.code === 'agent-conflict' && current !== null && typeof current === 'object' && typeof current.hash === 'string' && draft !== null && draft.hash !== null) {
              setDraft({ name: current.name, description: current.description, body: current.body, hash: current.hash })
            }
            // The list is stale: show the files as they are now, so a retry uses the current hash.
            if (failure?.code === 'agent-conflict' || failure?.code === 'agent-not-found') {
              setConfirming(null)
              void refresh()
            }
            throw failure
          },
        )
      }
      const save = (next) => run(() => saveAgent(projectId, next)).then(() => {
        setDraft(null)
        return refresh()
      }).catch(() => {})
      const remove = (agent) => run(() => removeAgentRequest(projectId, agent.name, agent.hash)).then(() => {
        setConfirming(null)
        return refresh()
      }).catch(() => {})

      const changeModel = (agent, selection) => {
        setModelSaving(true)
        return run(() => setAgentModel(projectId, agent.name, selection), refresh).catch(failure => {
          // The route may have retired after the catalog loaded. Keep the error and refresh.
          if (failure?.code === 'model-unavailable') return refresh()
        }).finally(() => setModelSaving(false))
      }

      const list = Array.isArray(agents) ? agents : []
      const rows = list.map(agent => h(AgentDirRow, {
        key: agent.name, agent, t, busy, confirming: confirming === agent.name,
        onEdit: () => setDraft({ name: agent.name, description: agent.description, body: agent.body, hash: agent.hash }),
        onAskRemove: () => setConfirming(agent.name),
        onCancelRemove: () => setConfirming(null),
        onRemove: () => remove(agent),
        modelControl: agent.error == null
          ? h(AgentModelSelect, { agent, models, busy: busy || modelSaving, t, onChange: selection => changeModel(agent, selection) })
          : null,
      }))
      return h('section', { className: 'rb-card rb-agents', 'aria-label': t('agents.title') },
        h('div', { className: 'rb-row' },
          embedded ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': open, onClick: () => setOpen(value => !value) },
            h('h3', { className: 'rb-section-title' }, t('agents.title'))),
          agents === null ? null : h('span', { className: 'rb-caption' }, t('agents.count', { count: list.length })),
          h('span', { className: 'rb-grow' }),
          open ? h('button', { type: 'button', className: 'rb-btn', disabled: busy || draft !== null, onClick: () => setDraft({ ...NEW_DRAFT }) }, t('agents.new')) : null),
        open ? h('p', { className: 'rb-caption' }, t('agents.hint')) : null,
        h('div', { className: 'rb-caption', role: 'status', 'aria-atomic': 'true' },
          !open ? '' : modelSaving ? t('agents.model.saving') : modelsLoading ? t('agents.model.loading') : ''),
        open ? h(AgentError, { error, t }) : null,
        open ? h(AgentError, { error: modelsError, t }) : null,
        open && draft !== null
          ? h(AgentForm, { key: draft.hash ?? 'new', draft, busy, t, onCancel: () => { setDraft(null); setError(null) }, onSave: save })
          : null,
        !open ? null
          : agents === null ? h('p', { className: 'rb-notice', role: 'status' }, t('agents.loading'))
            : [
                h('ul', { key: 'dir', className: 'rb-agent-dir', 'aria-label': t('agents.title') },
                  h(MasterModelRow, { key: 'master', projectId, models, t }), rows),
                list.length === 0 ? h('p', { key: 'empty', className: 'rb-notice' }, t('agents.empty')) : null,
              ],
        open ? h(AgentLinks, { key: `links:${projectId}`, projectId, t }) : null)
    }

    /* ── QA reports (M5.1) ────────────────────────────────────────────────── */

    const emptyQaReports = (projectId = null) => ({ projectId, list: [], loaded: false, loadError: null, evidence: new Map() })

    /**
     * One project's QA reports on the board: the summaries (GET
     * /projects/:id/qa-reports, newest first per task) re-read on every
     * BoardView, and each evidence item's content on demand. Reports and
     * evidence are immutable, so a loaded item is kept.
     */
    function createQaReportStore(projectId, onChange, timeoutMs = 10_000) {
      const state = emptyQaReports(projectId)
      const base = `/projects/${encodeURIComponent(projectId)}`
      const loads = new Map()
      let active = true
      let listing = null
      let dirty = false
      const publish = () => {
        if (active) onChange({ ...state, evidence: new Map(state.evidence) })
      }

      function refresh() {
        if (!active) return Promise.resolve()
        if (listing !== null) {
          dirty = true
          return listing.done
        }
        dirty = false
        const read = boundedAttentionRequest(`${base}/qa-reports`, timeoutMs)
        listing = read
        read.done = read.result.then((payload) => {
          if (listing !== read) return
          if (!Array.isArray(payload?.reports)) throw new BoardError('request', 'Invalid QA report list.')
          state.list = payload.reports
          state.loaded = true
          state.loadError = null
          publish()
        }).catch((error) => {
          if (listing !== read) return
          state.loadError = error
          publish()
        }).finally(() => {
          if (listing !== read) return
          listing = null
          if (dirty) return refresh()
        })
        return read.done
      }

      /** Read one evidence item once; a failure can be retried by asking again. */
      function loadEvidence(id) {
        if (!active) return Promise.resolve()
        const known = state.evidence.get(id)
        if (typeof known?.content === 'string') return Promise.resolve()
        if (loads.has(id)) return loads.get(id).done
        const read = boundedAttentionRequest(`${base}/qa-evidence/${encodeURIComponent(id)}`, timeoutMs)
        loads.set(id, read)
        state.evidence.set(id, { loading: true })
        publish()
        read.done = read.result.then((row) => {
          if (!active) return
          if (row?.id !== id || typeof row.content !== 'string' || typeof row.report?.id !== 'string') throw new BoardError('request', 'Invalid evidence.')
          state.evidence.set(id, row)
        }).catch((error) => {
          if (active) state.evidence.set(id, { error })
        }).finally(() => {
          loads.delete(id)
          publish()
        })
        return read.done
      }

      return { refresh, loadEvidence, dispose: () => {
        active = false
        listing?.cancel()
        listing = null
        for (const read of loads.values()) read.cancel()
        loads.clear()
      } }
    }

    /** One task's reports, newest first (the list arrives that way per task). */
    const qaReportsOf = (list, taskId) => (Array.isArray(list) ? list : []).filter(row => row?.taskId === taskId && typeof row.id === 'string' && Array.isArray(row.results))

    /** The first 7 characters of a commit, for labels (the full sha is in the title). */
    const shortSha = commit => String(commit ?? '').slice(0, 7)
    const QA_TONES = { pass: 'done', fail: 'blocked', 'not-checked': 'todo', incomplete: 'review' }

    /** Pass / Fail / Not checked for a result, or Passed / Failed / Incomplete for a report. */
    function QaBadge({ kind, value, t }) {
      const known = Object.hasOwn(QA_TONES, value) && (kind === 'result' ? value !== 'incomplete' : value !== 'not-checked') ? value : null
      if (known === null) return h('span', { className: 'rb-chip' }, String(value ?? ''))
      return h('span', { className: `rb-badge rb-st-${QA_TONES[known]}`, 'data-qa': `${kind}-${known}` },
        h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), t(`qa.${kind}.${known}`))
    }

    /** Latest, or Superseded by <sha> (<build>). */
    function QaStanding({ report, t }) {
      if (report.latest === true) return h('span', { className: 'rb-chip rb-chip-done', 'data-qa': 'latest' }, t('qa.latest'))
      const next = report.supersededBy
      const commit = shortSha(next?.commit)
      return h('span', { className: 'rb-chip rb-qa-superseded', 'data-qa': 'superseded', title: next?.commit ?? '' },
        typeof next?.build === 'string' && next.build !== '' ? t('qa.supersededByBuild', { commit, build: next.build }) : t('qa.supersededBy', { commit }))
    }

    /**
     * An opened evidence item: which report, commit and build it comes from,
     * whether that report is still the latest (read from the current list, so
     * a newer report marks it superseded at once), then the content — text as
     * plain text, an image only as a PNG/JPEG/GIF/WebP data URL.
     */
    function QaEvidenceBody({ entry, item, reports, t }) {
      if (entry === undefined || entry.loading === true) return h('p', { className: 'rb-caption', role: 'status' }, t('qa.evidenceLoading'))
      if (entry.error !== undefined) return h(ErrorLine, { error: entry.error, t })
      const from = entry.report
      const standing = reports.find(row => row.id === from.id) ?? from
      // Current only if both the list and the evidence's own answer say so: either may be the newer read.
      const latest = standing.latest === true && from.latest === true
      // The newest report known to either read; never this report's own commit.
      const newest = reports.find(row => row.taskId === from.taskId && row.latest === true && row.id !== from.id)
      const latestCommit = latest ? from.commit : (newest?.commit ?? from.supersededBy?.commit ?? standing.supersededBy?.commit)
      const header = typeof from.build === 'string' && from.build !== ''
        ? t('qa.evidenceFromBuild', { id: from.id, commit: from.commit, build: from.build })
        : t('qa.evidenceFrom', { id: from.id, commit: from.commit })
      const image = entry.kind === 'image' && /^image\/(png|jpeg|gif|webp)$/.test(String(entry.mediaType ?? ''))
      return h('div', { className: 'rb-qa-evidence', 'data-evidence-id': entry.id },
        h('p', { className: 'rb-caption rb-mono' }, header),
        latest
          ? h('p', { className: 'rb-caption', 'data-qa': 'evidence-current' }, t('qa.evidenceCurrent'))
          : h('p', { className: 'rb-notice rb-qa-stale', role: 'note', 'data-qa': 'evidence-superseded' }, t('qa.evidenceSuperseded', { commit: shortSha(latestCommit) })),
        image
          ? h('img', { className: 'rb-qa-image', src: `data:${entry.mediaType};base64,${entry.content}`, alt: t('qa.imageAlt', { title: item.title, commit: shortSha(from.commit) }) })
          : h('pre', { className: 'rb-pre rb-revision-body' }, entry.kind === 'image' ? '' : entry.content))
    }

    function QaEvidenceItemView({ item, open, onToggle, state, reports, t }) {
      const title = typeof item.title === 'string' ? item.title : ''
      return h('li', { className: 'rb-qa-evidence-item', 'data-evidence-id': item.id },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-chip' }, item.kind === 'image' ? t('qa.kind.image') : t('qa.kind.text')),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': open, onClick: onToggle,
          }, open ? t('qa.evidenceClose', { title }) : t('qa.evidenceOpen', { title }))),
        open ? h(QaEvidenceBody, { entry: state.evidence?.get(item.id), item, reports, t }) : null)
    }

    function QaEvidenceItem({ item, state, controls, reports, t }) {
      const [open, setOpen] = useState(false)
      return h(QaEvidenceItemView, {
        item, open, state, reports, t,
        onToggle: () => {
          if (!open) void controls?.loadEvidence?.(item.id)
          setOpen(value => !value)
        },
      })
    }

    /** One report: verdict, standing, commit/build/branch, author, time, summary and its results. */
    function QaReportView({ report, state, controls, reports, t }) {
      const at = Number.isFinite(report.at) ? report.at : null
      const author = typeof report.author === 'string' ? report.author : ''
      return h('li', { className: `rb-revision rb-qa-report${report.latest === true ? '' : ' rb-qa-old'}`, 'data-qa-report-id': report.id, 'data-commit': report.commit },
        h('div', { className: 'rb-row rb-wrap' },
          h(QaBadge, { kind: 'verdict', value: report.verdict, t }),
          h(QaStanding, { report, t }),
          h('span', { className: 'rb-chip', title: report.commit }, t('qa.commit', { commit: shortSha(report.commit) })),
          typeof report.build === 'string' && report.build !== '' ? h('span', { className: 'rb-chip' }, t('qa.build', { build: report.build })) : null),
        h('div', { className: 'rb-task-meta' },
          h('span', { className: 'rb-mono', title: t('qa.reportId') }, report.id),
          h('span', { className: 'rb-mono rb-caption' }, report.commit),
          typeof report.branch === 'string' && report.branch !== '' ? h('span', { className: 'rb-caption' }, t('qa.branch', { branch: report.branch })) : null,
          author === '' ? null : h('span', { className: 'rb-mono rb-caption', title: author }, t('qa.author', { author: shortSession(author) })),
          at === null ? null : h('span', { className: 'rb-caption', title: new Date(at).toISOString?.() ?? '' }, clockTime(at))),
        typeof report.summary === 'string' && report.summary !== '' ? h('p', { className: 'rb-feedback-text' }, report.summary) : null,
        h('ol', { className: 'rb-qa-results', 'aria-label': t('qa.resultsLabel', { commit: shortSha(report.commit) }) },
          report.results.map((row, index) => h('li', { key: `r-${index}`, className: 'rb-qa-result', 'data-result': row.result },
            h('div', { className: 'rb-row rb-wrap' },
              h(QaBadge, { kind: 'result', value: row.result, t }),
              h('span', { className: 'rb-qa-criterion' }, String(row.criterion ?? ''))),
            typeof row.note === 'string' && row.note !== '' ? h('p', { className: 'rb-caption rb-feedback-text' }, row.note) : null,
            h('ul', { className: 'rb-qa-evidence-list' }, (Array.isArray(row.evidence) ? row.evidence : []).filter(item => typeof item?.id === 'string')
              .map(item => h(QaEvidenceItem, { key: item.id, item, state, controls, reports, t })))))))
    }

    /** A task's QA reports, newest first: collapsed to a count until opened. */
    function QaSectionView({ reports, open, onToggle, state, controls, t }) {
      const count = reports.length
      return h('div', { className: 'rb-revisions rb-qa' },
        h('button', { type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': open, onClick: onToggle },
          open ? t('qa.sectionHide', { count }) : t('qa.sectionShow', { count })),
        open ? h('ul', { className: 'rb-revision-list', 'aria-label': t('qa.listLabel') },
          reports.map(report => h(QaReportView, { key: report.id, report, state, controls, reports: state.list ?? reports, t }))) : null,
        open ? h(ErrorLine, { error: state.loadError, t }) : null)
    }

    function QaSection({ reports, state, controls, t }) {
      const [open, setOpen] = useState(false)
      return h(QaSectionView, { reports, open, state, controls, t, onToggle: () => setOpen(value => !value) })
    }

    /** One project's QA reports while mounted, re-read on every BoardView (M5.1). */
    function useQaReports(projectId, view) {
      const [state, setState] = useState(emptyQaReports)
      const control = useRef(null)
      useEffect(() => {
        if (typeof projectId !== 'string' || projectId === '') return undefined
        const active = createQaReportStore(projectId, setState)
        control.current = active
        setState(emptyQaReports(projectId))
        return () => {
          active.dispose()
          if (control.current === active) control.current = null
        }
      }, [projectId])
      useEffect(() => {
        void control.current?.refresh()
      }, [projectId, view])
      return { state, controls: control.current }
    }

    /** The card handler for a project's QA reports, or undefined while the list belongs to another project. */
    function qaHandle(projectId, view, qaReports) {
      return projectId !== null && view?.project?.projectId === projectId && qaReports?.state?.projectId === projectId
        ? { state: qaReports.state, controls: qaReports.controls } : undefined
    }

    /** The QA section a task card shows: nothing until the task has a report. */
    function qaCardChildren(handlers, task, t) {
      const qa = handlers?.qaReports
      const reports = qa === undefined ? [] : qaReportsOf(qa.state.list, task.id)
      return reports.length === 0 ? [] : [h(QaSection, { key: 'qa', reports, state: qa.state, controls: qa.controls, t })]
    }
    /* ── Master agent pane (spec 2026-12-01-master-agent §5, docs/features/master.md) ── */

    /** Pseudo chat id: the board's chat seat shows the Master instead of a task chat. */
    const MASTER_CHAT = '@master'

    const masterPath = (projectId, rest = '') => `/projects/${encodeURIComponent(projectId)}/master${rest}`
    const proposalPath = (projectId, id, action) => masterPath(projectId, `/proposals/${encodeURIComponent(id)}/${action}`)

    /** The Master routes; every mutation sends a JSON object body (the API is JSON-only). */
    const masterRequests = {
      info: projectId => request(masterPath(projectId)),
      open: projectId => request(masterPath(projectId, '/open'), { method: 'POST', body: {} }),
      fresh: projectId => request(masterPath(projectId, '/new'), { method: 'POST', body: {} }),
      setModel: (projectId, selection) => request(masterPath(projectId, '/model'), { method: 'PUT', body: { selection } }),
      confirm: (projectId, id) => request(proposalPath(projectId, id, 'confirm'), { method: 'POST', body: {} }),
      reject: (projectId, id, reason) => request(proposalPath(projectId, id, 'reject'), { method: 'POST', body: reason ? { reason } : {} }),
    }

    const PROPOSAL_STATES = ['pending', 'applied', 'rejected', 'stale']
    const PROPOSAL_KINDS = ['milestone-add', 'milestone-drop', 'milestone-restore', 'agent-upsert', 'agent-remove', 'model-map']

    /** A proposal kind as a caption: known kinds localized, anything else as sent. */
    const proposalKindLabel = (kind, t) => (PROPOSAL_KINDS.includes(kind) ? t(`master.kind.${kind}`) : String(kind ?? ''))

    /** The Master's model as the header says it. */
    const masterModelLabel = (model, t) => (model?.kind === 'route' ? routeLabel(model) : t('master.modelDefault'))

    /** A diff line's class: added and removed lines, not the `+++`/`---` file headers. */
    function diffLineClass(line) {
      if (line.startsWith('+') && !line.startsWith('+++')) return 'rb-diff-add'
      if (line.startsWith('-') && !line.startsWith('---')) return 'rb-diff-del'
      return undefined
    }

    /** One proposal: summary, state, warnings, diff; Confirm / Reject (optional reason) only while pending. */
    function ProposalCard({ proposal, projectId, onDone, t }) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [rejecting, setRejecting] = useState(false)
      const [reason, setReason] = useState('')
      // A ref, not `busy`: two clicks in one tick see the same render's state.
      const inFlight = useRef(false)
      const reasonInput = useRef(null)
      useEffect(() => {
        if (rejecting) reasonInput.current?.focus?.()
      }, [rejecting])
      const act = (call) => {
        if (inFlight.current) return
        inFlight.current = true
        setBusy(true)
        setError(null)
        Promise.resolve().then(call).then(() => {
          inFlight.current = false
          setBusy(false)
          setRejecting(false)
          onDone?.(proposal?.id)
        }, (failure) => {
          inFlight.current = false
          setBusy(false)
          setError(failure ?? new Error('proposal action failed'))
          // A stale or closed proposal has moved on: show it where it went.
          if (failure?.code === 'proposal-stale' || failure?.code === 'proposal-closed') onDone?.(proposal?.id)
        })
      }
      const known = PROPOSAL_STATES.includes(proposal?.status)
      const status = known ? proposal.status : 'unknown'
      const pending = status === 'pending'
      const kind = proposal?.kind === undefined || proposal?.kind === null || proposal?.kind === '' ? null : proposalKindLabel(proposal.kind, t)
      const warnings = Array.isArray(proposal?.warnings) ? proposal.warnings : []
      const diff = typeof proposal?.diff === 'string' ? proposal.diff.replace(/\n$/, '') : ''
      const commit = typeof proposal?.commit === 'string' && proposal.commit !== '' ? proposal.commit : null
      return h('article', { className: `rb-card rb-master-card rb-master-${status}`, role: 'listitem', 'data-master-proposal': String(proposal?.id ?? '') },
        h('div', { className: 'rb-row rb-wrap' },
          h('strong', { className: 'rb-grow' }, String(proposal?.summary ?? '')),
          h('span', { className: `rb-caption rb-master-state-${status}` }, known ? t(`master.state.${status}`) : String(proposal?.status ?? ''))),
        kind === null ? null : h('p', { className: 'rb-caption rb-master-kind' }, kind),
        warnings.length === 0 ? null : h('ul', { className: 'rb-master-warn', 'aria-label': t('master.warnings') },
          warnings.map((warning, index) => h('li', { key: index }, String(warning)))),
        diff === '' ? null : h('pre', { className: 'rb-master-diff', tabIndex: 0, 'aria-label': t('master.diff') },
          diff.split('\n').map((line, index) => h('span', { key: index, className: diffLineClass(line) }, `${line}\n`))),
        !pending && typeof proposal?.reason === 'string' && proposal.reason !== '' ? h('p', { className: 'rb-caption' }, proposal.reason) : null,
        !pending && commit !== null ? h('p', { className: 'rb-caption rb-mono', title: commit }, t('master.commit', { commit: commit.slice(0, 7) })) : null,
        h(ErrorLine, { error, t }),
        !pending ? null : rejecting
          ? h('div', { className: 'rb-row rb-wrap' },
            h('input', {
              ref: reasonInput, className: 'rb-input rb-grow', value: reason, maxLength: 500, disabled: busy,
              'aria-label': t('master.rejectReason'), placeholder: t('master.rejectReason'),
              onChange: event => setReason(String(event?.target?.value ?? '')),
              // Escape cancels the reason only; the board's pane Escape never sees it.
              onKeyDown: (event) => {
                if (event?.key !== 'Escape' || event.isComposing === true) return
                event.preventDefault?.()
                event.stopPropagation?.()
                setRejecting(false)
              },
            }),
            h('button', { type: 'button', className: 'rb-btn rb-btn-danger', disabled: busy, 'aria-busy': busy || undefined,
              onClick: () => act(() => masterRequests.reject(projectId, proposal.id, reason.trim())) }, t('master.reject')),
            h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => setRejecting(false) }, t('master.cancel')))
          : h('div', { className: 'rb-row rb-wrap' },
            h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'aria-busy': busy || undefined,
              onClick: () => act(() => masterRequests.confirm(projectId, proposal.id)) }, t('master.confirm')),
            h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => setRejecting(true) }, t('master.reject'))))
    }

    /**
     * The Master pane in the board's chat seat: header (title, model, New
     * conversation, close or Back), pending proposal cards, earlier proposals
     * folded, then the native conversation of the Master session. Mounting
     * opens the Master (the Host creates it only when none is stored); every
     * board frame (`version`) re-reads it, so cards follow the Host.
     */
    function MasterPane({ projectId, projectName, chat, openSession, compact = false, onClose, t, version }) {
      const [info, setInfo] = useState(null)
      const [error, setError] = useState(null)
      const [refreshError, setRefreshError] = useState(null)
      const [openFailure, setOpenFailure] = useState(null)
      const [attempt, setAttempt] = useState(0)
      const [starting, setStarting] = useState(false)
      const [state, setState] = useState(IDLE_CHAT)
      const [showClosed, setShowClosed] = useState(false)
      const target = useRef(null)
      const firstControl = useRef(null)
      const heading = useRef(null)
      const historyToggle = useRef(null)
      // Request ordering: every read or write that answers the Master gets a number; an
      // answer older than the latest applied one (e.g. a frame's GET sent before New
      // conversation or a Confirm answered) is dropped.
      const sent = useRef(0)
      const applied = useRef(0)
      const leaving = useRef(null)
      const project = String(projectName || projectId)
      const seat = typeof chat?.SessionProvider === 'function' && typeof chat?.renderSlot === 'function' && typeof chat?.slot === 'string'
      if (target.current === null) target.current = createChatTarget(() => chat?.getSessions?.(), setState)
      const load = (call, live = () => true) => {
        const number = ++sent.current
        return Promise.resolve().then(call).then((next) => {
          if (!live() || number < applied.current) return false
          applied.current = number
          setInfo(next)
          return true
        })
      }
      useEffect(() => () => target.current?.close({ quiet: true }), [])
      useEffect(() => {
        firstControl.current?.focus?.({ preventScroll: true })
      }, [])
      // Open on mount and on Retry; later frames only re-read.
      useEffect(() => {
        let cancelled = false
        setError(null)
        load(() => masterRequests.open(projectId), () => !cancelled).catch((failure) => { if (!cancelled) setError(failure) })
        return () => { cancelled = true }
      }, [projectId, attempt])
      const loaded = info !== null
      useEffect(() => {
        if (!loaded) return undefined
        let cancelled = false
        load(() => masterRequests.info(projectId), () => !cancelled).then((ok) => { if (ok) setRefreshError(null) }, () => {})
        return () => { cancelled = true }
      }, [version])
      const sessionId = info?.state === 'ready' && typeof info.sessionId === 'string' ? info.sessionId : null
      useEffect(() => {
        if (!seat || sessionId === null) target.current.close()
        else target.current.open(sessionId)
      }, [sessionId, attempt, seat])
      // A failed open is released only after the commit that unmounted its provider.
      useEffect(() => {
        if (state.status === 'error') target.current.releaseFailed()
      }, [state])
      const retry = () => {
        setOpenFailure(null)
        setAttempt(value => value + 1)
      }
      const startNew = () => {
        if (starting) return
        setStarting(true)
        setError(null)
        load(() => masterRequests.fresh(projectId)).catch(setError).finally(() => setStarting(false))
      }
      // A card that closed (or turned out closed) shows its outcome among the earlier
      // proposals. Its answer is newer than any read already on the way, so those are dropped.
      const refresh = (id) => {
        applied.current = ++sent.current
        leaving.current = id ?? null
        setShowClosed(true)
        setRefreshError(null)
        return load(() => masterRequests.info(projectId)).catch(setRefreshError)
      }
      const proposals = Array.isArray(info?.proposals) ? info.proposals : []
      const pending = proposals.filter(proposal => proposal?.status === 'pending')
      const closed = proposals.filter(proposal => proposal?.status !== 'pending').slice(0, 10)
      // The acted-on card left the list: focus goes to the earlier proposals, else the title.
      useEffect(() => {
        const id = leaving.current
        if (id === null || pending.some(proposal => proposal?.id === id)) return
        leaving.current = null
        const next = historyToggle.current ?? heading.current
        next?.focus?.({ preventScroll: true })
      }, [info])
      const openInDsh = async () => {
        setOpenFailure(null)
        try {
          const result = await openSession(sessionId)
          if (result?.ok === false) setOpenFailure(String(result.code ?? 'open-failed'))
        } catch (failure) {
          console.warn?.('[roadmap-board] Open in DSH failed', sessionId, failure)
          setOpenFailure('open-failed')
        }
      }
      const notice = (text, alert = false) => h('p', { className: alert ? 'rb-notice rb-notice-error' : 'rb-notice', role: alert ? 'alert' : 'status' }, text)
      const retryButton = () => h('button', { type: 'button', className: 'rb-btn', onClick: retry }, t('retry'))
      let body
      if (error !== null) {
        body = h('div', { className: 'rb-kb-chatstate' }, h(ErrorLine, { error, t }), retryButton())
      } else if (info === null) {
        body = h('div', { className: 'rb-kb-chatstate' }, notice(t('master.loading')))
      } else if (info.state === 'unavailable') {
        body = h('div', { className: 'rb-kb-chatstate' },
          notice(t('master.unavailable', { reason: String(info.reason ?? '') }), true),
          h('div', { className: 'rb-row rb-wrap' }, retryButton(),
            h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: starting, onClick: startNew }, t('master.startNew'))))
      } else if (sessionId === null) {
        body = h('div', { className: 'rb-kb-chatstate' }, notice(t('master.none')), retryButton())
      } else if (seat && state.reference !== null && state.sessionId === sessionId && (state.status === 'loading' || state.status === 'ready')) {
        const reference = state.reference
        body = h(ChatBoundary, {
          key: `master:${sessionId}`, onCrash: () => target.current.crashed(reference),
          fallback: () => h('div', { className: 'rb-kb-chatstate' }, notice(t('master.error.crashed'), true)),
        }, h('div', { className: 'rb-kb-chatbody', 'data-chat-session': sessionId },
          h(chat.SessionProvider, { session: reference }, chat.renderSlot(chat.slot, {}))))
      } else if (!seat || state.status === 'error') {
        const code = !seat ? 'unavailable' : String(state.code ?? 'open-failed')
        body = h('div', { className: 'rb-kb-chatstate' },
          notice(code === 'unavailable' ? t('chat.error.unavailable') : code === 'crashed' ? t('master.error.crashed') : t('master.error.failed', { code }), true),
          h('div', { className: 'rb-row rb-wrap' }, retryButton(),
            typeof openSession !== 'function' ? null : h('button', {
              type: 'button', className: 'rb-btn',
              onClick: () => { openInDsh() },
            }, t('chat.openInDsh'))),
          openFailure === null ? null : notice(t('chat.openFailed', { code: openFailure }), true))
      } else {
        body = h('div', { className: 'rb-kb-chatstate' }, notice(t('master.loading')))
      }
      return h('section', { className: 'rb-kb-chat rb-master', role: 'region', 'aria-label': t('master.pane', { project }), 'data-kanban-chat-pane': MASTER_CHAT },
        h('header', { className: 'rb-kb-chathead' },
          compact ? h('button', { type: 'button', className: 'rb-btn', ref: firstControl, onClick: onClose },
            h('span', { style: { display: 'inline-flex', transform: 'scaleX(-1)' } }, h(Glyph, { name: 'chevron', size: 12 })), t('chat.back')) : null,
          h('span', { className: 'rb-kb-chattitle', role: 'heading', 'aria-level': 2, tabIndex: -1, ref: heading, title: project },
            t('master.title', { project })),
          info === null ? null : h('span', { className: 'rb-caption', title: info.modelPending ? t('master.modelPending') : undefined },
            masterModelLabel(info.model, t), info.modelPending ? ` · ${t('master.modelPending')}` : ''),
          h('button', { type: 'button', className: 'rb-btn', disabled: info === null || starting, 'aria-busy': starting || undefined, onClick: startNew },
            t('master.newConversation')),
          compact ? null : h('button', {
            type: 'button', className: 'rb-btn rb-btn-icon', ref: firstControl, 'aria-label': t('chat.close'), title: t('chat.close'), onClick: onClose,
          }, h(Glyph, { name: 'x', size: 14 }))),
        pending.length === 0 ? null : h('div', { className: 'rb-master-cards', role: 'list', 'aria-label': t('master.pending', { count: pending.length }) },
          pending.map(proposal => h(ProposalCard, { key: proposal.id, proposal, projectId, onDone: refresh, t }))),
        h(ErrorLine, { error: refreshError, t }),
        closed.length === 0 ? null : h('div', { className: 'rb-master-closed' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-link', ref: historyToggle, 'aria-expanded': showClosed, onClick: () => setShowClosed(value => !value) },
            t('master.history', { count: closed.length })),
          !showClosed ? null : h('div', { className: 'rb-master-cards', role: 'list', 'aria-label': t('master.closedList') },
            closed.map(proposal => h(ProposalCard, { key: proposal.id, proposal, projectId, onDone: refresh, t })))),
        body)
    }

    /** The built-in `master` row in Subagent configuration: its model only, no Edit or Remove. */
    function MasterModelRow({ projectId, models, t }) {
      const [info, setInfo] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      useEffect(() => {
        if (typeof projectId !== 'string' || projectId === '') return undefined
        let cancelled = false
        masterRequests.info(projectId).then((next) => { if (!cancelled) setInfo(next) }, (failure) => { if (!cancelled) setError(failure) })
        return () => { cancelled = true }
      }, [projectId])
      if (info === null) return error === null ? null : h('li', { className: 'rb-agent-dir-row', 'data-agent-row': 'master' }, h(ErrorLine, { error, t }))
      // The Master has no "not assigned": clearing it means the DSH default.
      const change = (selection) => {
        setBusy(true)
        setError(null)
        masterRequests.setModel(projectId, selection ?? { kind: 'default' }).then(setInfo, setError).finally(() => setBusy(false))
      }
      return h('li', { className: 'rb-agent-dir-row', 'data-agent-row': 'master' },
        h('div', { className: 'rb-row rb-wrap' },
          h('span', { className: 'rb-mono' }, 'master'),
          h('span', { className: 'rb-agent-status' }, t('master.builtin'))),
        h('p', { className: 'rb-caption' }, t('master.builtinHint')),
        h(AgentModelSelect, { agent: { name: 'master', model: info.model ?? { kind: 'default' } }, models, busy, t, onChange: change }),
        info.modelPending ? h('p', { className: 'rb-caption' }, t('master.modelPendingRow')) : null,
        h(ErrorLine, { error, t }))
    }
    /* ── registration ─────────────────────────────────────────────────────── */

    /**
     * Bind claimant-session navigation once per apply.
     *
     * `uiWorkspace` is deliberately NOT in `face.inject`: Cordis throws on an
     * undeclared read and holds activation until an injected service exists, so
     * a shell without it would lose the whole tab. It is found through
     * `ctx.get('uiWorkspace')` on every click (a plugin loaded later is still
     * seen); the lookup and the navigation share one try, and the returned
     * promise NEVER rejects — a failure is `{ ok: false, code }`, shown inline.
     *
     * `openSession(target)` takes `SessionTarget = SessionId | SubagentAddress`
     * and resolves `target.childSessionId` when given an address, so a
     * claimant's session id is passed as the plain string id. Its return value
     * is `void`; `retain` throws only for an id this client does not know
     * (deleted, or another device's session).
     * @param {any} ctx client root context
     * @returns {(sessionId: string) => Promise<{ok: true} | {ok: false, code: string}>}
     */
    function bindOpenSession(ctx) {
      return async (sessionId) => {
        try {
          const workspace = typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : undefined
          if (typeof workspace?.openSession !== 'function') return { ok: false, code: 'no-workspace' }
          workspace.openSession(sessionId)
          return { ok: true }
        } catch (error) {
          return { ok: false, code: error?.message === undefined || error.message === '' ? 'open-failed' : String(error.message) }
        }
      }
    }

    /**
     * The module system reads `apply`/`inject` from this bundle's exports, so
     * the plugin face is a module-level object (as dsh-working-note/client.js).
     */
    const face = {
      // Every service this apply REQUIRES is declared: Cordis throws on an
      // undeclared read and waits for an injected one that is missing.
      // `uiWorkspace` is optional, so it is resolved lazily in bindOpenSession.
      inject: ['slots', 'locale', 'sidebarRightTabs', 'layout'],
      apply(ctx) {
        // The module system reports activation failures without the reason.
        try {
          install(ctx)
        } catch (error) {
          console.error('[roadmap-board] activation failed', error)
          throw error
        }
      },
    }

    const TAB_ID = 'dsh-roadmap-board'
    const TAB_KIND = 'roadmap-board'

    /** One registration pass; every resource rides ctx effects. */
    function install(ctx) {
      ensureStyles()
      ctx.effect(() => () => removeStyles(), 'roadmap-board: styles')
      const locale = ctx.locale
      // A duplicate (namespace, locale) throws; during an HMR replacement the
      // previous instance may still hold ours for a few ticks, so a collision
      // means "already registered". Only that is swallowed — the binding below
      // happens either way, so a collision still gets real translations.
      try {
        ctx.effect(() => locale.register(NS, DICT), 'roadmap-board: copy')
      } catch (error) {
        if (!/already has locale/.test(String(error?.message ?? error))) throw error
        console.warn('[roadmap-board] copy already registered by a previous instance; reusing it')
      }
      // Bound translate: reads the active locale at call time. Never a key echo.
      const t = locale.bind(NS)

      if (ctx.sidebarRightTabs?.register !== undefined) ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TAB_ID,
        kind: TAB_KIND,
        keepMounted: true,
        priority: 'extension',
        title: () => t('tab.title'),
        guide: [{
          id: TAB_KIND,
          order: 40,
          title: () => t('tab.guide'),
          description: () => t('tab.guideDescription'),
        }],
      }), 'roadmap-board: tab type')

      // A store's stream, timers and listeners must not outlive the plugin.
      ctx.effect(() => () => {
        for (const store of STORES.values()) {
          store.generation += 1
          closeStream(store)
          store.listeners.clear()
        }
        STORES.clear()
        workHandler = null
        CAPABILITIES = null
        FEEDBACK_COUNTS.clear()
        FEEDBACK_DRAFTS.clear()
        OPEN_INBOXES.clear()
        LIVE_INBOXES.clear()
      }, 'roadmap-board: stores')

      // A Host that was unreachable (fetch throws, streams never open) recovers
      // when the browser says the network is back, without waiting out a timer.
      ctx.effect(() => {
        if (typeof window?.addEventListener !== 'function') return () => {}
        const onOnline = () => recoverAll()
        window.addEventListener('online', onOnline)
        return () => window.removeEventListener?.('online', onOnline)
      }, 'roadmap-board: transport recovery')

      // Resolved per click: a shell without the service answers { ok: false }.
      const openSession = bindOpenSession(ctx)

      // The shell's layout.selectPanel takes only the registered main key. Use
      // an in-memory request shared by both slots (including when already open).
      let panelRequest = { projectId: null, serial: 0 }
      const panelListeners = new Set()
      const subscribePanel = (listener) => {
        panelListeners.add(listener)
        return () => panelListeners.delete(listener)
      }
      const getPanelRequest = () => panelRequest
      const openFullBoard = (projectId) => {
        ctx.layout.selectPanel(PANEL_ID)
        rememberProject(projectId)
        panelRequest = { projectId, serial: panelRequest.serial + 1 }
        for (const notify of panelListeners) notify()
      }
      const recordManualProject = (projectId) => {
        if (panelRequest.projectId === null) return
        panelRequest = { ...panelRequest, projectId }
        for (const notify of panelListeners) notify()
      }
      function MainBoard({ chat }) {
        const { projectId, serial } = useSyncExternalStore(subscribePanel, getPanelRequest, getPanelRequest)
        return h(KanbanPanel, { key: serial, requestedProject: projectId, onManualProject: recordManualProject, openSession, chat, t })
      }

      // Embedded task chat. `sessions` is NOT in `face.inject`: this Cordis has
      // no optional inject, so a required one would hold the whole board in a
      // shell without it. It is resolved per open through `ctx.get`, and a
      // missing one is an explicit error in the pane, never a throw here.
      const getSessions = () => (typeof ctx.get === 'function' ? ctx.get('sessions') : undefined)
      /** The renderer's seat for one entry: its SessionProvider and child-slot renderSlot. */
      const chatSeat = (props, slot) => ({
        SessionProvider: props?.SessionProvider, renderSlot: props?.renderSlot, slot, getSessions,
      })

      ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NS,
        // The renderer injects SessionProvider + renderSlot for a session-scoped child.
        children: { [CHAT_SLOT_SIDEBAR]: { kind: 'single', scope: 'session' } },
      }, (props) => h(CompactRoadmap, {
        key: props?.sessionId, sessionId: props?.sessionId,
        openSession, onOpenFull: openFullBoard, chat: chatSeat(props, CHAT_SLOT_SIDEBAR),
        t,
      })))
      ctx.slots.inject(CHAT_SLOT_SIDEBAR, () => ctx.slots.register({ name: CHAT_SLOT_SIDEBAR }, TaskConversation))

      ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab.title', key: TAB_ID, locale: NS,
      }, (props) => h(TabTitle, { sessionId: props?.sessionId, t })))

      // M9.1: the Kanban board as a root-scoped main panel, opened from its
      // left-sidebar entry (the same id addresses both, as ui-schedule does).
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main', key: PANEL_ID, locale: NS,
        children: { [CHAT_SLOT_MAIN]: { kind: 'single', scope: 'session' } },
      }, (props) => h(MainBoard, { chat: chatSeat(props, CHAT_SLOT_MAIN) })))
      ctx.slots.inject(CHAT_SLOT_MAIN, () => ctx.slots.register({ name: CHAT_SLOT_MAIN }, TaskConversation))

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: PANEL_ID, order: 40, locale: NS, label: () => t('kanban.panel'),
      }, KanbanIcon))
    }

    /** The tab chip's live title: the roadmap title of THIS Session's store. */
    function TabTitle({ sessionId, t }) {
      // Attaching here too is what lets a title-only mount resolve the Session.
      const store = typeof sessionId === 'string' && sessionId !== '' ? storeFor(sessionId) : null
      const state = useBoard(store)
      const title = typeof state.view?.title === 'string' && state.view.title !== '' ? state.view.title : t('tab.title')
      return h('span', { title }, '▦ ', title)
    }

    /* ── one-pass render (the unit test drives it; also usable from a console) ── */

    /**
     * Seed one Session's store with a BoardView (or a failure) and render the
     * board for it, calling each function component once with its props (the
     * hooks return their initial value). Every element reached must build
     * without throwing.
     * @param {object | null} view a BoardView as the HTTP API sends it
     * @param {(key: string, params?: Record<string, unknown>) => string} t
     * @param {string} [sessionId] whose store to seed
     * @param {{ code: string, message: string } | null} [loadError]
     * @param {(sessionId: string) => unknown} [openSession]
     * @param {{ start: boolean }} [capabilities] seeds the page-load capabilities cache
     * @returns {number} how many elements were rendered
     */
    function renderSnapshot(view, t, sessionId = 'render-session', loadError = null, openSession = (id) => id, capabilities = { start: true }) {
      CAPABILITIES = capabilities?.start === true ? { start: true } : null
      const store = storeFor(sessionId)
      if (view === null) {
        store.view = null
        store.loadError = loadError
        if (store.projectId === null && loadError === null) {
          store.loadError = new BoardError('missing-session', 'This tab needs a Session to resolve its project.')
        }
      } else {
        store.view = view
        if (typeof view.project?.projectId === 'string') store.projectId = view.project.projectId
        store.loadError = null
      }
      publish(store)
      let count = 0
      const seen = new Set()
      const visit = (node, depth) => {
        if (node === null || node === undefined || typeof node === 'boolean' || depth > 60) return
        if (Array.isArray(node)) {
          for (const child of node) visit(child, depth)
          return
        }
        if (typeof node !== 'object') return
        count += 1
        if (typeof node.type === 'function') {
          if (seen.has(node.type)) return
          seen.add(node.type)
          visit(node.type(node.props ?? {}), depth + 1)
          return
        }
        visit(node.props?.children, depth + 1)
      }
      visit(RoadmapBoard({ sessionId, openSession, t }), 0)
      return count
    }

    /**
     * Let the tests see the in-flight work state a surface would render:
     * every request start reports (store, start: boolean) to the current handler.
     */
    function watchWork(handler) {
      workHandler = handler
      return () => {
        if (workHandler === handler) workHandler = null
      }
    }

    /** Pieces the unit test drives through `face.testHooks`; `apply` stays the only entry the module system acts on. */
    function testHooks() {
      return {
        /** The project agents section; `initial` seeds open/agents/models/draft. */
        agentLinks: (props) => AgentLinks(props),
        agentsPanel: (props) => AgentsPanel(props),
        agentForm: (props) => AgentForm(props),
        agentModelSelect: AgentModelSelect,
        modelOptions,
        selectionValue,
        selectionFromValue,
        agentRequests: {
          models: loadModels,
          setModel: setAgentModel,
          list: (projectId) => loadAgents(projectId),
          save: (projectId, draft) => saveAgent(projectId, draft),
          remove: (projectId, name, hash) => removeAgentRequest(projectId, name, hash),
        },
        renderSnapshot: (view, t, sessionId, loadError, openSession, capabilities) => renderSnapshot(view, t, sessionId, loadError, openSession, capabilities),
        /** Open a just-started session, retrying while the client does not list it; `wait` replaces the timer. */
        openWithRetry: (openSession, sessionId, options) => openWithRetry(openSession, sessionId, options),
        startNotice: (t, id, result) => startNotice(t, id, result),
        attention: createAttention,
        attentionContent: AttentionContent,
        /** A milestone inbox controller: `(projectId, milestoneId, onChange, { onLinked, onChanged })`. */
        feedbackInbox: createFeedbackInbox,
        /** The inbox body for a controller state (props: milestone, milestones, index, baseBranch, state, controls, t). */
        feedbackContent: (props) => FeedbackInboxContent(props),
        emptyInbox: () => emptyInbox(),
        /** Forget every unsent inbox draft and open inbox (a test's clean slate). */
        clearFeedbackDrafts: () => {
          FEEDBACK_DRAFTS.clear()
          OPEN_INBOXES.clear()
          LIVE_INBOXES.clear()
        },
        /** Call the mounted inbox component itself (for a hook harness). */
        feedbackInboxComponent: (props) => FeedbackInbox(props),
        /** Call the board component itself (for a hook harness). */
        boardComponent: (props) => RoadmapBoard(props),
        revisions: createRevisions,
        emptyRevisions: (projectId) => emptyRevisions(projectId),
        revisionGroups: (list, taskId) => revisionGroups(list, taskId),
        revisionSection: RevisionSectionView,
        revisionRow: RevisionRowView,
        revisionAttachments: RevisionAttachments,
        artifactItem: ArtifactItemView,
        /** M5.1 QA reports: the controller, the task filter and the views. */
        qaReportStore: createQaReportStore,
        emptyQaReports: (projectId) => emptyQaReports(projectId),
        qaReportsOf: (list, taskId) => qaReportsOf(list, taskId),
        qaSection: QaSectionView,
        qaReport: QaReportView,
        qaEvidenceItem: QaEvidenceItemView,
        compareView: CompareView,
        taskCard: TaskCard,
        /** Embedded task chat: the retained-target controller, the pane, and the child-slot body. */
        chatTarget: (getSessions, onChange) => createChatTarget(getSessions, onChange),
        taskChatPane: TaskChatPane,
        /** M10.5 Master pane: requests, the pane, a proposal card, the built-in master model row. */
        masterRequests, MASTER_CHAT, masterPane: MasterPane, proposalCard: ProposalCard, masterModelRow: MasterModelRow,
        chatBoundary: ChatBoundary,
        glyphs: GLYPHS,
        taskConversation: TaskConversation,
        settingsForm: SettingsForm,
        integrationConfirmation: IntegrationConfirmation,
        integrationStatus: IntegrationStatus,
        lineDiff: (before, after) => lineDiff(before, after),
        /** The board element itself; `initialProjectId` opens it on a picked project. */
        board: (props) => h(RoadmapBoard, props),
        /** Seed any store (a picked one too) with a BoardView and publish it. */
        seedView: (store, view) => {
          store.view = view
          if (typeof view?.project?.projectId === 'string') store.projectId = view.project.projectId
          store.loadError = null
          publish(store)
        },
        plainText: (source) => plainText(source),
        /** M9.1 Kanban: the column rule, the whole model, and the components. */
        kanbanColumn: (task, index) => kanbanColumn(task, index),
        kanbanKeyAction: (event, state) => kanbanKeyAction(event, state),
        kanbanModel: (view, filters) => kanbanModel(view, filters),
        kanbanColumns: () => [...KANBAN_COLUMNS],
        pickProject: (projects, remembered) => pickProject(projects, remembered),
        kanbanPanel: KanbanPanel,
        kanbanBoard: KanbanBoard,
        kanbanColumnView: KanbanColumn,
        kanbanCard: KanbanCard,
        kanbanDrawer: KanbanDrawer,
        kanbanAttention: KanbanAttention,
        kanbanIcon: KanbanIcon,
        taskIndex: (view) => taskIndex(view),
        overallProgress: (view) => overallProgress(view),
        droppedMilestones,
        droppedGroup: DroppedGroup,
        claimScope: (sessionStore, store, sessionId) => claimScope(sessionStore, store, sessionId),
        projectTimeline: (index, milestoneId) => projectTimeline(index, milestoneId),
        actionsAllowed: (status) => actionsAllowed(status),
        relativeTime: (at, now, t) => relativeTime(at, now, t),
        timelineOfTask: (task) => timelineOfTask(task),
        /** One Session's store, as the surfaces see it. */
        store: (sessionId) => storeFor(sessionId),
        /** The store a header pick creates (no Session). */
        pickedStore: (projectId) => storeForProject(projectId),
        attachStore: (store) => attach(store),
        detachStore: (store) => detach(store),
        snapshot: (sessionId = 's1') => storeFor(sessionId).snapshot,
        /** Attach/detach like the mount effect (refcounted). */
        attach: (sessionId) => attach(storeFor(sessionId)),
        detach: (sessionId) => detach(storeFor(sessionId)),
        /** The store's own request functions, so a test can assert the wire format. */
        requests: {
          retry: (sessionId = 's1') => retry(storeFor(sessionId)),
          view: (projectId, sessionId = 's1') => selectProject(storeFor(sessionId), projectId),
          reload: (sessionId = 's1') => reloadProject(storeFor(sessionId), storeFor(sessionId).projectId),
          task: (taskId, action, body, sessionId = 's1') => {
            const store = storeFor(sessionId)
            return taskRequest(store, taskId, action, body ?? {}, store.projectId)
          },
          settings: (projectId, patch, sessionId = 's1') => saveSettings(storeFor(sessionId), projectId, patch),
          start: (taskId, body, sessionId = 's1') => {
            const store = storeFor(sessionId)
            return startRequest(store, taskId, body ?? {}, store.projectId)
          },
          /** GET /projects/:projectId/feedback, cached for the next board render. */
          feedbackCounts: (projectId) => loadFeedbackCounts(projectId),
          /** GET /capabilities through the page-load cache; `{ refresh: true }` skips it. */
          capabilities: (options) => loadCapabilities(options),
        },
        /** A store dropped entirely (a test's clean slate). */
        reset: (sessionId = 's1') => {
          const store = storeFor(sessionId)
          store.generation += 1
          closeStream(store)
          store.attached = 0
          store.mode = 'session'
          store.projectId = null
          store.view = null
          store.loadError = null
          store.streamError = null
          store.connected = false
          publish(store)
        },
        watchWork: (handler) => watchWork(handler),
        /** Drop every store (a test's clean slate between applies). */
        clear: () => {
          for (const store of STORES.values()) {
            store.generation += 1
            closeStream(store)
            store.listeners.clear()
            store.attached = 0
          }
          STORES.clear()
          workHandler = null
          CAPABILITIES = null
          FEEDBACK_COUNTS.clear()
          FEEDBACK_DRAFTS.clear()
          OPEN_INBOXES.clear()
          LIVE_INBOXES.clear()
        },
        /** What the transport does after a browser "online" event. */
        recover: () => recoverAll(),
        /** Late frames of a closed stream must not land: the body keeps its own handler. */
        framesOf: (store) => store.onFrame,
      }
    }

    // Attached after the face exists (a module-level const cannot be read early).
    face.testHooks = testHooks

    return face
  },
})
