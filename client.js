/** @ts-check */
/**
 * Browser half of dsh-pilot-board (SPEC.md §8–§10).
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
  id: 'dsh-pilot-board',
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

    /* ── copy ─────────────────────────────────────────────────────────────── */

    /** English UI copy for the roadmap board (`{name}` placeholders interpolated by `t`). */
    const COPY = Object.freeze({
      'loading': 'Loading the board…',
      'retry': 'Try again',
      'reload': 'Reload',
      'reloading': 'Reloading…',
      'refresh': 'Refresh project list',
      'activity.title': 'Agents',
      'activity.working': 'working',
      'activity.idle': 'idle',
      'activity.preset': 'preset: {preset}',
      'activity.open': 'Open session {name}',
      'activity.adHoc': 'ad hoc',
      'activity.adHocHint': 'Started without roadmap_delegate; its model is not the board\'s mapping.',
      'actor.agent': 'Agent',
      'actor.human': 'Human',
      'actor.system': 'System',
      'agents.title': 'Project agents',
      'agents.count': '{count} agents',
      'agents.hint': 'The board stores project agents. In each task, the main agent delegates work to them. Export writes them to .agent/agents for Codex and Claude Code.',
      'agents.sync.title': 'Files in .agent/agents',
      'agents.sync.synced': 'In sync with .agent/agents.',
      'agents.sync.unsynced': '.agent/agents differs from the board; export to update the files, or import to take the files.',
      'agents.sync.no-worktree': 'This repository has no main working tree, so agents cannot be exported.',
      'agents.sync.import': 'Import from .agent/agents',
      'agents.sync.export': 'Export to .agent/agents',
      'agents.sync.force': 'Overwrite and export',
      'agents.sync.conflict': 'Edited outside the board: {files}. Import them first, or overwrite them.',
      'agents.sync.imported': 'Imported: {added} added, {updated} updated, {kept} kept.',
      'agents.sync.exported': 'Exported; {count} files written.',
      'agents.loading': 'Loading agents…',
      'agents.empty': 'No agents yet. Add one with New agent.',
      'agents.new': 'New agent',
      'agents.edit': 'Edit',
      'agents.remove': 'Remove',
      'agents.removeConfirm': 'Remove the agent',
      'agents.removeCancel': 'Keep',
      'agents.invalid': 'Invalid file in .agent/agents, not imported: {reason}',
      'agents.reason': 'Reason: {reason}',
      'agents.model.label': 'Model for {name}',
      'agents.model.loading': 'Loading model choices…',
      'agents.model.saving': 'Saving model…',
      'agents.model.none': 'Not assigned',
      'agents.model.default': 'DSH default ({model})',
      'agents.model.defaultMissing': 'DSH default (none set)',
      'agents.model.unlisted': '{model} (not available)',
      'agents.status.ready': 'ready',
      'agents.status.not-assigned': 'no model — cannot be delegated to',
      'agents.status.model-unavailable': 'model unavailable',
      'agents.status.invalid': 'invalid',
      'agents.form.newTitle': 'New agent',
      'agents.form.editTitle': 'Edit {name}',
      'agents.form.name': 'Name (a-z, 0-9, -)',
      'agents.form.description': 'Purpose — when the main agent should use it',
      'agents.form.body': 'Instructions',
      'agents.form.save': 'Save',
      'agents.form.cancel': 'Cancel',
      'agents.links.title': 'Codex and Claude Code',
      'agents.links.preview': 'Link for Codex and Claude Code',
      'agents.links.apply': 'Create links',
      'agents.links.state.missing': 'will be created',
      'agents.links.state.linked': 'linked',
      'agents.links.state.conflict': 'conflict: {detail}',
      'attention.title': 'Needs your attention',
      'attention.blocker': 'Blocker',
      'attention.task': '{id} — {title}',
      'attention.noReason': 'No blocker reason recorded.',
      'chat.action': 'Chat',
      'chat.open': 'Open chat for {id}',
      'chat.pane': 'Chat for {id}: {title}',
      'chat.close': 'Close chat',
      'chat.back': 'Back to board',
      'chat.session': 'Conversation',
      'chat.sessionLatest': 'Latest · {id}',
      'chat.sessionEarlier': 'Earlier · {id}',
      'chat.loading': 'Opening the task chat…',
      'chat.none': 'This task has no linked chat yet.',
      'chat.error.unavailable': 'Chat is not available in this DSH window.',
      'chat.error.failed': 'The task chat could not be opened ({code}).',
      'chat.error.crashed': 'The task chat stopped. Its session may have ended.',
      'chat.openInDsh': 'Open in DSH',
      'chat.openFailed': 'Could not open the session in DSH ({code}).',
      'chat.approveMerge': 'Approve & Merge',
      'chat.approveMergeLabel': 'Approve & Merge {id}',
      'chat.approveLabel': 'Approve {id}',
      'chat.approvingLabel': 'Approving… {id}',
      'chat.approveElsewhere': 'Approve without merging is in the task details.',
      'chat.openTaskDetails': 'Open task details',
      'connection.live': 'Live',
      'connection.reconnecting': 'Reconnecting…',
      'connection.offline': 'Offline',
      'dropped.title': 'Dropped milestones ({count})',
      'dropped.meta': 'dropped {date}: {reason}',
      'dropped.dependency': 'Depends on dropped {ids}',
      'error.milestone-dropped': "This task's milestone was dropped; restore the milestone first.",
      'error.integration-confirmation-required': 'The merge details changed. Review the confirmation again.',
      'error.integration-running': 'Another task is being merged; wait for it to finish.',
      'error.not-integrable': 'This task has no branch of its own to merge.',
      'error.integration-unavailable': 'Merging is unavailable while the board shuts down.',
      'error.title': 'The board could not load',
      'error.unknown': 'Something went wrong ({code}).',
      'error.noProjects': 'No roadmap project is known yet. Open a session inside a git repository with a ROADMAP.md, or add one through the roadmap agent tools.',
      'error.not-a-project': 'This session’s directory is not inside a git repository with the roadmap on the base branch.',
      'error.unknown-project': 'The project is no longer known to the board.',
      'error.missing-session': 'This tab needs a Session to resolve its project.',
      'error.unknown-session': 'The Host has no working directory for this Session.',
      'error.open-failed': 'That session could not be opened; it may no longer exist.',
      'error.open-board-failed': 'Could not open the full board.',
      'error.worktree-exists': 'A worktree or branch for this task already exists.',
      'error.session-busy': 'This session is running; try again when it is idle.',
      'error.session-archived': 'This session is archived.',
      'error.start-unavailable': 'Starting sessions is not available on this Host.',
      'error.start-failed': 'Starting failed; any created worktree or session was kept.',
      'error.roadmap-invalid': 'ROADMAP.md has problems; see the list above.',
      'error.unknown-task': 'That task is not in the roadmap.',
      'error.already-claimed': 'This task is already claimed.',
      'error.dependencies-open': 'Dependencies are not done yet.',
      'error.session-has-claim': 'That session already holds another claim.',
      'error.not-claim-holder': 'Only the claimant can do this.',
      'error.invalid-transition': 'This action is not allowed in the current state.',
      'error.missing-project': 'No project selected.',
      'error.network': 'The Host did not answer.',
      'error.request': 'The request failed ({code}).',
      'error.load': 'Could not load the board: {message}',
      'error.action': 'Could not complete the action: {message}',
      'error.no-working-tree': 'This project has no main working tree for this action.',
      'error.feedback-unavailable': 'Feedback storage could not be reached; try again.',
      'error.roadmap-missing': 'The roadmap on the base branch cannot be read right now; try again.',
      'error.feedback-conflict': 'This item changed meanwhile and now shows its latest state. Your text is kept.',
      'error.invalid-feedback': 'The Host rejected this input.',
      'error.unknown-feedback': 'This feedback item no longer exists.',
      'error.unknown-milestone': 'That milestone is not in the roadmap.',
      'error.unavailable': 'Storage on this Host is not available right now.',
      'error.invalid-model': 'The model choice is not valid.',
      'error.model-unavailable': 'That model is not available now; pick another.',
      'error.model-not-assigned': 'The agent has no model yet.',
      'error.models-unavailable': 'The DSH model list is not available.',
      'error.invalid-agent': 'The agent is not valid.',
      'error.agent-invalid': 'An agent file in .agent/agents is invalid; nothing was imported.',
      'error.agent-not-found': 'The agent no longer exists.',
      'error.agent-conflict': 'The agents changed since you opened them, or the name already exists; the board now shows the current agents. Review and try again.',
      'error.agent-file-conflict': 'An agent file was edited outside the board; nothing was exported.',
      'error.config-version-conflict': 'The project settings changed since you opened them; the form shows the current settings. Review and save again.',
      'error.agents-unavailable': 'Project agents are not available on this Host.',
      'error.link-conflict': 'A link path is taken; nothing was changed.',
      'errors.title': 'Roadmap problems',
      'errors.line': 'line {line}',
      'event.claim': 'claimed',
      'event.note': 'noted',
      'event.submit': 'submitted for review',
      'event.block': 'blocked',
      'event.unblock': 'unblocked',
      'event.integrate': 'merge',
      'event.approve': 'approved',
      'event.mark-done': 'marked as done',
      'event.feedback': 'sent feedback',
      'event.release': 'released',
      'event.reopen': 'reopened',
      'feedback.entry': 'Feedback inbox',
      'feedback.pendingCount': '{count} pending',
      'feedback.title': 'Feedback inbox — {id}',
      'feedback.hint': 'Feedback on accepted work. It is not scheduled until you create or link a task.',
      'feedback.add': 'Add feedback',
      'feedback.give': 'Give feedback',
      'feedback.giveHint': 'Report a bug, an addition or a change for this accepted task',
      'feedback.tabPending': 'Pending ({count})',
      'feedback.tabHistory': 'History ({count})',
      'feedback.emptyPending': 'No pending feedback.',
      'feedback.emptyHistory': 'No linked or closed feedback yet.',
      'feedback.loading': 'Loading feedback…',
      'feedback.textLabel': 'Feedback',
      'feedback.textPlaceholder': 'What should change?',
      'feedback.sourceLabel': 'Source task',
      'feedback.sourceNone': 'None (the whole milestone)',
      'feedback.categoryLabel': 'Category (optional)',
      'feedback.categoryNone': 'No category',
      'feedback.category.bug': 'Bug',
      'feedback.category.addition': 'Addition',
      'feedback.category.change': 'Change',
      'feedback.save': 'Save feedback',
      'feedback.saving': 'Saving…',
      'feedback.working': 'Working…',
      'feedback.cancelForm': 'Cancel',
      'feedback.status.pending': 'Pending',
      'feedback.status.linked': 'Linked',
      'feedback.status.closed': 'Closed',
      'feedback.fromTask': 'From {id}',
      'feedback.created': 'added {time}',
      'feedback.convert': 'Create follow-up',
      'feedback.link': 'Link to task',
      'feedback.close': 'Close',
      'feedback.linkLabel': 'Existing task',
      'feedback.linkPick': 'Pick a task…',
      'feedback.linkOption': '{id}: {title} ({status})',
      'feedback.linkSubmit': 'Link task',
      'feedback.closeLabel': 'Reason for closing',
      'feedback.closeSubmit': 'Close item',
      'feedback.reason': 'Reason:',
      'feedback.convertHint': 'Prepares an ordinary todo task with no dependencies. Nothing is written to the repository: you publish it.',
      'feedback.convertTitle': 'Task title (one line)',
      'feedback.convertCriteria': 'Done when (one criterion per line)',
      'feedback.convertDestination': 'Destination milestone',
      'feedback.convertSubmit': 'Prepare task',
      'feedback.addedToRoadmap': 'Added {id} to the roadmap.',
      'feedback.draftStepsDb': 'This follow-up is not in the database roadmap yet. Check again to add it to {milestone}, regenerate on an id collision, or cancel the draft.',
      'feedback.convertHintDb': 'Adds an ordinary todo task with no dependencies to the database roadmap at once, and links this item to it.',
      'feedback.convertSubmitDb': 'Add task to roadmap',
      'feedback.draftTitle': 'Follow-up task {id} in {milestone}',
      'feedback.draftBase': 'Prepared against base commit {commit}',
      'feedback.draftNoBase': 'Prepared without a base commit',
      'feedback.draftSteps': 'To publish: on a branch from {base}, add this block under milestone {milestone} in {path}, keep the marker line exactly as it is, and merge it into {base} through your normal Git process. Then press Check publication.',
      'feedback.copy': 'Copy Markdown',
      'feedback.copied': 'Copied.',
      'feedback.copyFailed': 'Could not copy; select the text and copy it yourself.',
      'feedback.check': 'Check publication',
      'feedback.checked': 'Checked the base branch just now.',
      'feedback.regenerate': 'Regenerate task id',
      'feedback.cancelDraft': 'Cancel draft',
      'feedback.awaiting': 'Not on {base} yet — waiting for publication.',
      'feedback.conflict': 'Publication conflict ({kind})',
      'feedback.collision': 'Task id {id} is already taken on {base}. If that task is this follow-up, add the marker line inside it and check again; otherwise regenerate a new id.',
      'feedback.marker': 'Marker line:',
      'feedback.likelySame': 'The task on {base} has the same title, so it is probably this follow-up: add the marker line inside it.',
      'feedback.publicationError': 'Could not check publication ({code}); try again.',
      'feedback.linkedTo': 'Linked to {id}',
      'feedback.targetGone': 'Linked to {id}, which is no longer in the roadmap.',
      'feedback.targetUnknown': 'Linked to {id} — status unknown while the roadmap cannot be read.',
      'feedback.unsent': 'Unsent text (copy to keep)',
      'feedback.openSession': 'Open an agent session with this feedback',
      'feedback.saveAndOpen': 'Send and open session',
      'feedback.sessionOpen': 'Open a session',
      'feedback.sessionChip': 'Session {session}',
      'feedback.sessionOpened': 'Opened session {session} with this feedback.',
      'feedback.sessionKickoffFailed': 'Opened session {session}, but its first prompt was not delivered ({code}).',
      'feedback.sessionFailed': 'Feedback saved; the session did not open.',
      'feedback.kind.collision': 'Task id collision',
      'feedback.kind.duplicate-marker': 'Duplicate marker',
      'feedback.kind.misplaced-marker': 'Misplaced marker',
      'feedback.kind.duplicate-task': 'Duplicate task id',
      'feedback.keptDrafts': 'Unsent feedback drafts are kept for {milestones}; they come back when the roadmap can be read again.',
      'header.project': 'Project',
      'header.untitled': 'Untitled roadmap',
      'header.baseBranch': 'Base branch {branch}',
      'header.commit': 'Commit {commit}',
      'header.noCommit': 'No base commit',
      'header.overall': 'Overall progress',
      'header.milestones': '{done} of {total} tasks done',
      'header.settings': 'Roadmap settings',
      'header.settingsTitle': 'Roadmap settings',
      'header.settingsHint': 'Where the board reads this project’s ROADMAP.md.',
      'header.baseBranchLabel': 'Base branch',
      'header.roadmapPathLabel': 'Roadmap path',
      'header.settingsSave': 'Save',
      'header.settingsClose': 'Close',
      'header.projectOption': '{repo} · {id}',
      'header.verifyCommandLabel': 'Check command (runs before merging)',
      'input.badge': 'Needs your input',
      'input.open': '{id} needs your input: open its chat',
      'input.noChat': 'no chat yet — open the task',
      'input.noChatHere': 'no linked chat yet',
      'integrate.confirmTitle': 'Approve merges the branch',
      'integrate.rebaseAndMerge': 'Rebase {branch} onto {base}, then merge it with a merge commit.',
      'integrate.confirmCheck': 'Run the check if the rebase changes commits: {command}',
      'integrate.confirmNoCheck': 'No check command is set (Settings); no check runs.',
      'integrate.confirmRemove': 'Remove worktree {path}.',
      'integrate.confirmDelete': 'Delete branch {branch}.',
      'integrate.confirmStop': 'On a conflict or a failed check nothing is merged and nothing is removed.',
      'integrate.confirmApprove': 'Approve and merge',
      'integrate.confirmMerge': 'Merge',
      'integrate.cancel': 'Cancel',
      'integrate.approveWithoutMerge': 'Approve without merging',
      'integrate.syncedBranchHint': 'Branch recorded on another machine. Fetch it (`git fetch origin {branch} && git branch {branch} origin/{branch}`) and retry.',
      'integrate.merge': 'Merge',
      'integrate.mergeHint': 'This branch is not in {base} yet.',
      'integrate.started': 'Merging started; the card shows the progress.',
      'integrate.running': 'Merging: {step}…',
      'integrate.step.preflight': 'checking',
      'integrate.step.rebase': 'rebasing',
      'integrate.step.check': 'running the check',
      'integrate.step.merge': 'merging',
      'integrate.step.cleanup': 'cleaning up',
      'integrate.outcome.merged': 'Merged as {commit}',
      'integrate.outcome.conflict': 'Conflict — not merged',
      'integrate.outcome.check-failed': 'Check failed — not merged',
      'integrate.outcome.blocked': 'Not merged',
      'integrate.mergeTitle': 'Merge the branch',
      'integrate.qaLoading': 'Checking QA reports…',
      'integrate.qaNone': 'No QA report filed for this task yet.',
      'integrate.qaCounts': '{passed}/{total} criteria passed',
      'integrate.qaMatchesHead': 'Commit {commit} matches branch HEAD.',
      'integrate.qaStaleHead': 'Tested commit {commit}; branch HEAD is now {head}.',
      'integrate.qaRetry': 'Retry QA check',
      'kanban.subagents': 'Project agents',
      'kanban.subagentsClose': 'Close',
      'kanban.subagentsUnsaved': 'Save or cancel the open agent form before closing.',
      'kanban.panel': 'Roadmap board',
      'kanban.openFull': 'Open full board',
      'kanban.jumpColumns': 'Jump to a column',
      'kanban.column.locked': 'Locked',
      'kanban.column.ready': 'Ready',
      'kanban.column.running': 'Running',
      'kanban.column.review': 'Review',
      'kanban.column.done': 'Done',
      'kanban.hint.locked': 'Waiting for dependencies',
      'kanban.hint.ready': 'Can start now',
      'kanban.hint.running': 'Agent working or blocked',
      'kanban.hint.review': 'Waiting for your review',
      'kanban.hint.done': 'Approved',
      'kanban.columnLabel': '{name}, {count} tasks',
      'kanban.empty': 'No tasks',
      'kanban.doneShow': 'Show the Done column ({count})',
      'kanban.doneHide': 'Collapse the Done column',
      'kanban.doneGroup.label': '{id} {title}, {count} done tasks',
      'kanban.doneGroup.labelOne': '{id} {title}, 1 done task',
      'kanban.doneGroup.toggle': 'Show or hide the done tasks of {id}',
      'kanban.search': 'Search tasks',
      'kanban.searchPlaceholder': 'Search id or title… ( / )',
      'kanban.milestones': 'Filter by milestone',
      'kanban.chipLabel': '{id} {title}, {done} of {total} done',
      'kanban.filtered': 'Showing {shown} of {total} tasks',
      'kanban.clearFilters': 'Clear filters',
      'kanban.filters': 'Filters',
      'kanban.filtersActive': 'Filters, {count} active',
      'kanban.noResults': 'No tasks match these filters.',
      'kanban.progress': '{done}/{total} done · {percent}%',
      'kanban.segments': 'Tasks by column: {summary}',
      'kanban.cardLabel': '{id}: {title} ({column})',
      'kanban.cardLabelInput': '{id}: {title} ({column}, needs your input)',
      'kanban.flag.blocked': 'Blocked',
      'kanban.flag.waiting': 'Waiting for {ids}',
      'kanban.flag.more': '+{count}',
      'kanban.review': 'Review',
      'kanban.drawer': 'Task {id}: {title}',
      'kanban.close': 'Close task details',
      'kanban.attentionBlockers': '{count} blocked',
      'kanban.settings': 'Roadmap settings',
      'kanban.inboxCount': 'Inbox ({count})',
      'kanban.inboxOpen': 'Inbox ({count}) — open {id} feedback inbox',
      'kanban.inboxClose': 'Close feedback inbox',
      'master.open': 'Master agent',
      'master.title': 'Master · {project}',
      'master.pane': 'Master agent chat · {project}',
      'master.loading': 'Opening the Master…',
      'master.none': 'No Master conversation yet.',
      'master.newConversation': 'New conversation',
      'master.modelDefault': 'DSH default',
      'master.modelPending': 'applies after New conversation',
      'master.modelPendingRow': 'The running Master keeps its model until New conversation.',
      'master.unavailable': 'The Master session is unavailable: {reason}',
      'master.startNew': 'Start new',
      'master.error.failed': 'The Master chat could not be opened ({code}).',
      'master.error.crashed': 'The Master chat stopped. Its session may have ended.',
      'master.pending': '{count} proposal(s) waiting for you',
      'master.history': 'Earlier proposals ({count})',
      'master.confirm': 'Confirm',
      'master.reject': 'Reject',
      'master.cancel': 'Cancel',
      'master.rejectReason': 'Reason (optional)',
      'master.warnings': 'Warnings',
      'master.diff': 'Proposed change',
      'master.commit': 'Committed as {commit}',
      'master.resultVersion': 'Applied to the database roadmap (v{version})',
      'master.builtin': 'built-in',
      'master.builtinHint': 'The Master agent of this board. Only its model can be changed.',
      'master.state.pending': 'Waiting for you',
      'master.state.applied': 'Applied',
      'master.state.rejected': 'Rejected',
      'master.state.stale': 'Stale',
      'master.closedList': 'Earlier proposals',
      'master.kind.milestone-add': 'Add milestone',
      'master.kind.milestone-drop': 'Drop milestone',
      'master.kind.milestone-restore': 'Restore milestone',
      'master.kind.agent-upsert': 'Create or edit agent',
      'master.kind.agent-remove': 'Remove agent',
      'master.kind.model-map': 'Change model',
      'error.not-master': "Only this project's Master session can do that.",
      'error.invalid-master-model': 'That is not a valid model selection for the Master.',
      'error.master-model-unavailable': 'That model is not available now; pick another.',
      'error.master-unavailable': 'The Master agent is not available on this DSH yet.',
      'error.master-session-unavailable': 'The Master session could not be set up; archive it in DSH and try again.',
      'error.proposal-invalid': 'The proposal is not valid.',
      'error.proposal-stale': 'The board changed since this was proposed, so nothing was applied. Ask the Master to redraft it.',
      'error.proposal-closed': 'This proposal was already applied, rejected or marked stale.',
      'error.unknown-proposal': 'This proposal no longer exists.',
      'error.base-busy': 'The main checkout is busy (uncommitted changes, a merge or rebase, or another commit). Nothing was applied; try again when it is clean.',
      'milestones.empty': 'No milestones in ROADMAP.md yet.',
      'onboarding.title': 'Start your roadmap',
      'onboarding.body.db': 'This board is empty. Let the Master agent introduce the board and shape Milestone M1 with you, or add a milestone yourself.',
      'onboarding.body.git': '{path} on {base} has no milestones yet. Let the Master agent introduce the board and propose Milestone M1 with you.',
      'onboarding.body.missing': 'There is no {path} on {base} yet. Keep the roadmap in the database to start from a blank board, or let the Master agent propose Milestone M1 with you.',
      'onboarding.step.milestones': 'A milestone groups tasks; each task says when it is done and what it depends on.',
      'onboarding.step.agents': 'Ready tasks can be claimed by agents, which work on them and submit them.',
      'onboarding.step.review': 'You review each submitted task and approve it to Done, or send feedback.',
      'onboarding.master': 'Open the Master guide',
      'onboarding.addMilestone': 'Add a milestone',
      'onboarding.initDb': 'Use a database roadmap',
      'onboarding.initializing': 'Switching…',
      'milestones.progress': '{done} of {total} done',
      'qa.sectionShow': 'QA reports ({count})',
      'qa.sectionHide': 'Hide QA reports ({count})',
      'qa.listLabel': 'QA reports, newest first',
      'qa.verdict.pass': 'Passed',
      'qa.verdict.fail': 'Failed',
      'qa.verdict.incomplete': 'Incomplete',
      'qa.result.pass': 'Pass',
      'qa.result.fail': 'Fail',
      'qa.result.not-checked': 'Not checked',
      'qa.latest': 'Latest',
      'qa.supersededBy': 'Superseded by {commit}',
      'qa.supersededByBuild': 'Superseded by {commit} ({build})',
      'qa.commit': 'Commit {commit}',
      'qa.build': 'Build {build}',
      'qa.branch': 'Branch {branch}',
      'qa.reportId': 'QA report ID',
      'qa.author': 'by {author}',
      'qa.resultsLabel': 'Results on commit {commit}',
      'qa.kind.text': 'Text',
      'qa.kind.image': 'Image',
      'qa.evidenceOpen': 'Open evidence: {title}',
      'qa.evidenceClose': 'Close evidence: {title}',
      'qa.evidenceFrom': 'Evidence from report {id} · commit {commit}',
      'qa.evidenceFromBuild': 'Evidence from report {id} · commit {commit} · build {build}',
      'qa.evidenceSuperseded': 'Superseded — this is not the latest report. The latest is on {commit}.',
      'qa.evidenceCurrent': 'From the latest report.',
      'qa.evidenceLoading': 'Loading evidence…',
      'qa.imageAlt': '{title} (capture from commit {commit})',
      'error.unknown-evidence': 'That evidence was not found.',
      'error.invalid-evidence-id': 'That evidence ID is not valid.',
      'error.invalid-qa-report': 'The QA report is not valid.',
      'error.unknown-commit': 'That commit is not in this repository.',
      'error.invalid-qa-report-id': 'That QA report ID is not valid.',
      'error.unknown-qa-report': 'That QA report was not found.',
      'review.summary': 'Summary from the agent',
      'review.approve': 'Approve',
      'review.approving': 'Approving…',
      'review.approved': 'Approved',
      'review.feedbackLabel': 'Feedback for the agent',
      'review.feedbackSend': 'Send feedback',
      'review.feedbackSending': 'Sending…',
      'review.feedbackSent': 'Feedback sent',
      'roadmapStore.title': 'Roadmap source and editor',
      'roadmapStore.open': 'Roadmap source (Git)',
      'roadmapStore.openDb': 'Edit roadmap (database v{version})',
      'roadmapStore.close': 'Close the roadmap editor',
      'roadmapStore.source.db': 'Database · v{version}',
      'roadmapStore.editorTitle': 'Roadmap editor',
      'roadmapStore.empty': 'No milestones yet. Add one with New milestone.',
      'roadmapStore.meta.edit': 'Edit title',
      'quickCreate.open': 'Add to the roadmap',
      'quickCreate.milestone': 'New milestone',
      'quickCreate.task': 'New task',
      'quickCreate.pickMilestone': 'New task in…',
      'quickCreate.noMilestones': 'Add a milestone first.',
      'quickCreate.gitHint': 'This board reads {path}. To add milestones and tasks here, migrate it to .roadmap/ first.',
      'roadmapStore.milestone.new': 'New milestone',
      'roadmapStore.milestone.edit': 'Edit',
      'roadmapStore.milestone.delete': 'Delete',
      'roadmapStore.milestone.drop': 'Drop',
      'roadmapStore.milestone.restore': 'Restore',
      'roadmapStore.task.new': 'New task',
      'roadmapStore.task.edit': 'Edit',
      'roadmapStore.task.delete': 'Delete',
      'roadmapStore.order.up': 'Move {id} up',
      'roadmapStore.order.down': 'Move {id} down',
      'roadmapStore.confirmDelete': 'Delete for good',
      'roadmapStore.cancel': 'Cancel',
      'roadmapStore.save': 'Save',
      'roadmapStore.saved': 'Saved.',
      'roadmapStore.taskMilestoneGone': 'Milestone {id} is not in this roadmap; choose a milestone again.',
      'roadmapStore.form.meta': 'Roadmap title and introduction',
      'roadmapStore.form.milestone-new': 'New milestone',
      'roadmapStore.form.milestone-edit': 'Edit milestone',
      'roadmapStore.form.milestone-drop': 'Drop milestone',
      'roadmapStore.form.task-new': 'New task',
      'roadmapStore.form.task-edit': 'Edit task',
      'roadmapStore.field.title': 'Title',
      'roadmapStore.field.preamble': 'Introduction',
      'roadmapStore.field.description': 'Description',
      'roadmapStore.field.doneWhen': 'Done when',
      'roadmapStore.field.depends': 'Depends on (task ids)',
      'roadmapStore.field.reason': 'Reason',
      'roadmapStore.field.dropped': 'Dropped state',
      'roadmapStore.conflict.banner': 'Someone else changed the roadmap (now v{version}). Your draft is kept.',
      'roadmapStore.conflict.changed': 'Changed meanwhile: {fields}.',
      'roadmapStore.conflict.untouched': 'This item itself did not change.',
      'roadmapStore.conflict.removed': 'This item was removed meanwhile.',
      'roadmapStore.conflict.reapply': 'Apply on latest',
      'roadmapStore.conflict.discard': 'Discard',
      'error.roadmap-store-unavailable': 'Roadmap storage is not available right now; try again.',
      'error.roadmap-version-conflict': 'The roadmap changed meanwhile; the latest version is shown. Try again.',
      'error.config-version-conflict': 'Project settings changed meanwhile; reload and try again.',
      'error.roadmap-source-git': 'This project reads its roadmap from Git; switch it to the database to edit here.',
      'error.roadmap-empty': 'There is no database roadmap for that yet.',
      'error.invalid-roadmap-edit': 'That edit is not valid for the roadmap.',
      'error.duplicate-roadmap-id': 'That id is already used in the roadmap or its history.',
      'error.task-has-dependents': 'Other tasks depend on it; change them first.',
      'error.task-active': 'The task is claimed or in review; finish or release it first.',
      'review.empty': 'Write what needs to change.',
      'status.todo': 'To do',
      'status.in_progress': 'In progress',
      'status.blocked': 'Blocked',
      'status.review': 'In review',
      'status.done': 'Done',
      'status.dropped': 'Dropped',
      'tab.title': 'Roadmap',
      'tab.guide': 'Roadmap board',
      'tab.guideDescription': 'Milestones, tasks, claims, and review of this project’s ROADMAP.md',
      'task.updated': 'updated {time}',
      'task.branch': 'Branch {branch}',
      'task.worktree': 'Worktree {path}',
      'task.noBranch': 'No branch recorded',
      'task.claimant': 'Claimed by {id}',
      'task.claimantOpen': 'Open session {id}',
      'task.depends': 'Depends on',
      'task.blocks': 'Blocks',
      'task.doneWhen': 'Done when',
      'task.descriptionShow': 'Show description',
      'task.descriptionHide': 'Hide description',
      'task.timelineShow': 'Show timeline ({count})',
      'task.timelineHide': 'Hide timeline ({count})',
      'task.actions': 'Actions for {id}',
      'task.markDone': 'Mark as done',
      'task.markDoneConfirm': 'Only mark this done if the work is already complete. This unlocks dependent tasks and merges nothing.',
      'task.markDoneYes': 'Mark as done',
      'task.cancel': 'Cancel',
      'task.release': 'Release',
      'task.reopen': 'Reopen',
      'task.notes': 'Notes',
      'task.start': 'Start',
      'task.startHint': 'New session in a new worktree, task claimed',
      'task.starting': 'Starting…',
      'task.claimHere': 'Claim here',
      'task.claimHereHint': 'Claim in this session and start the agent',
      'task.claimHereHasClaim': 'This session already holds {id}',
      'task.started': '{id} started in session {session}',
      'task.kickoffFailed': 'Claimed, but the kickoff message was not delivered ({code})',
      'time.now': 'just now',
      'time.minutes': '{count}m ago',
      'time.hours': '{count}h ago',
      'time.days': '{count}d ago',
      'time.date': '{date}',
      'timeline.empty': 'Nothing has happened yet.',
      /* ── .roadmap/ project bundle sync (2026-12-08) ─────────────────────── */
      'projectSync.title': '.roadmap/ sync',
      'projectSync.toolbar': 'Project sync: {status}',
      'projectSync.loading': 'Reading sync status…',
      'projectSync.status.synced': 'Synced',
      'projectSync.status.ahead': 'Ahead — changes not in git',
      'projectSync.status.behind': 'Behind',
      'projectSync.status.diverged': 'Diverged',
      'projectSync.status.uninitialized': 'Not initialized',
      'projectSync.status.unknown': 'Sync status unavailable',
      'projectSync.hint.synced': 'The board and .roadmap/ on {base} are identical.',
      'projectSync.hint.ahead': 'The board has changes that .roadmap/ on {base} does not have.',
      'projectSync.hint.behind': '.roadmap/ on {base} has changes this board does not have.',
      'projectSync.hint.diverged': 'The board and .roadmap/ changed separately. Choose which version to keep; the other is overwritten.',
      'projectSync.hint.uninitialized': 'No .roadmap/ bundle on {base} yet. Sync to Project creates it.',
      'projectSync.hint.unknown': 'The sync status could not be read; the board still works from its own copy.',
      'projectSync.hint.git': 'This project still reads {path} from {base}. Migrate it to .roadmap/ to sync from here.',
      'projectSync.lastSynced': 'Last synced {time}.',
      'projectSync.sync': 'Sync to Project',
      'projectSync.writeOnly': 'Write files only',
      'projectSync.commitToBase': 'Commit to {base}',
      'projectSync.commitHint': 'Off writes .roadmap/ into the working tree without committing.',
      'projectSync.pull': 'Pull from Project',
      'projectSync.pullConfirm': 'Pull .roadmap/ from {base}? Board changes that are not in Git are replaced.',
      'projectSync.pullConfirmYes': 'Pull and replace the board',
      'projectSync.resolveHint': 'Both sides changed since the last sync. Pick the version to keep.',
      'projectSync.overwriteGit': 'Overwrite .roadmap/ from Board',
      'projectSync.overwriteBoard': 'Overwrite Board from .roadmap/',
      'projectSync.overwriteGitConfirm': 'Overwrite .roadmap/ on {base} with the board and commit it?',
      'projectSync.overwriteBoardConfirm': 'Overwrite the board with .roadmap/ from {base}?',
      'projectSync.confirm': 'Confirm overwrite',
      'projectSync.cancel': 'Cancel',
      'projectSync.pushedCommit': 'Committed .roadmap/ to {base} as {commit}.',
      'projectSync.pushedNoop': '.roadmap/ was already up to date.',
      'projectSync.written': 'Wrote {count} files into .roadmap/.',
      'projectSync.pushWarning': 'Warning: {warning}',
      'projectSync.pulled': 'Loaded .roadmap/ from {base}.',
      'projectSync.migrate': 'Migrate ROADMAP.md to .roadmap/',
      'projectSync.migrateHint': 'Imports {path} once and switches the board to the database roadmap.',
      'projectSync.removeLegacy': 'Delete legacy ROADMAP.md in the same commit',
      'projectSync.migrated': 'Migrated to .roadmap/.',
      'projectSync.migratedRemoved': 'Migrated to .roadmap/ and removed {path}.',
      'error.sync-diverged': 'The board and .roadmap/ both changed since the last sync. Choose which version to keep.',
      'error.bundle-invalid': 'The .roadmap/ bundle in the repository is invalid; fix it there and try again.',
      'error.bundle-missing': 'No .roadmap/manifest.json was found on the base branch.',
      'error.qa-evidence-not-synced': 'This QA evidence was not synced to this machine; open it where the report was filed.',
      /* ── PR/MR through the DSH forge (M17.2) ─────────────────────────────── */
      'forge.sync.title': 'Sync and merge',
      'forge.sync.hint': 'Local merges on this machine. Origin opens and merges PR/MRs on the code host; local main is fast-forwarded from it.',
      'forge.sync.mode': 'Sync mode',
      'forge.sync.local': 'Local — merge on this machine',
      'forge.sync.origin': 'Origin — merge through PR/MRs',
      'forge.sync.remote': 'Remote',
      'forge.sync.detected': 'Remote {name}: {url}',
      'forge.sync.missing': 'No Git remote named {name} on this repository.',
      'forge.sync.save': 'Save sync setting',
      'forge.sync.saved': 'Sync setting saved.',
      'forge.sync.bundle': 'PR/MRs need the Change requests & worktrees bundle on the Plugins page.',
      'forge.sync.ready': 'PR/MRs merge through {forge} on {host}.',
      'forge.sync.unsupported': 'Remote {url} is not served by a supported forge (GitHub or GitLab).',
      'forge.open': 'Open PR/MR',
      'forge.opening': 'Opening…',
      'forge.mergeTitle': 'Merge on {host}',
      'forge.mergeAction': 'Merge PR/MR',
      'forge.merging': 'Merging…',
      'forge.mergeNote': 'The code host decides with its checks, reviews and branch protection. The board then fetches {remote}, fast-forwards {base} and cleans up.',
      'forge.mergeSteps': 'Push {branch} → create the PR/MR on {host} if missing → merge it there → fetch {remote} and fast-forward {base} → remove the worktree {worktree} and delete the branch',
      'forge.noWorktree': '(no task worktree)',
      'forge.cancel': 'Cancel',
      'forge.retry': 'Retry',
      'forge.retrying': 'Retrying…',
      'forge.failed': 'The code host refused: {reason}',
      'forge.link': 'PR/MR #{number}',
      'forge.state.open': 'open',
      'forge.state.draft': 'draft',
      'forge.state.merged': 'merged',
      'forge.state.closed': 'closed',
      'forge.state.pending': 'checks pending',
      'forge.state.failing': 'checks failing',
      'forge.state.changes': 'changes requested',
      'forge.unavailable.bundle-missing': 'The DSH Change requests & worktrees bundle is not enabled, so PR/MRs cannot be opened.',
      'forge.unavailable.remote-missing': 'This repository has no remote {name}, so there is nothing to open PR/MRs on.',
      'forge.unavailable.host-unsupported': 'Remote {url} is not served by GitHub or GitLab.',
      'forge.pilot.open': 'Open PR/MR for {milestone}',
      'forge.pilot.merge': 'Merge on {host}',
      'forge.pilot.waiting': 'Merging the PR/MR on {host}…',
      'forge.pilot.back': 'Send back to the agent',
      'forge.pilot.backPlaceholder': 'What the agent should do next (optional)',
      'forge.pilot.sent': 'Sent back to the agent.',
      'forge.panelOpened': 'Opened in the DSH Session panel.',
      'pilot.card.forgeFailed': 'PR/MR merge failed',
      'error.forge-mode-required': 'Switch this project to origin mode to use PR/MRs.',
      'error.forge-target-missing': 'This task or pilot has no branch to open a PR/MR for.',
      'error.forge-host-unsupported': 'This remote is not served by a supported forge.',
      'error.forge-unavailable': 'The DSH Change requests & worktrees bundle is not enabled.',
      'error.forge-sign-in-required': 'Sign in to the code host first.',
      'error.forge-action-failed': 'The code host refused the PR/MR action; the reason is shown with Retry.',
      'error.forge-merge-required': 'This project merges through PR/MRs (origin mode). Use Open PR/MR or Merge.',
      'error.origin-missing': 'Set a Git remote first, then switch to origin mode.',
      'error.origin-probe-failed': 'Git could not read the remote; try again.',
      /* ── milestone pilot (M14.5) ─────────────────────────────────────────── */
      'pilot.button': 'Pilot',
      'pilot.start': 'Start pilot…',
      'pilot.options': 'Pilot options',
      'pilot.toolbarAttention': 'Pilot — {count} need your decision',
      'pilot.toolbarAttentionOne': 'Pilot — 1 needs your decision',
      'pilot.attentionTitle': '{count} need your decision',
      'pilot.attentionTitleOne': '1 needs your decision',
      'pilot.attentionOpen': 'Open gate',
      'pilot.attentionAnswer': 'Answer',
      'pilot.attentionOpenPilot': 'Open pilot',
      'pilot.attentionAction': '{action} for {id}',
      'pilot.attentionUnavailable': 'Pilot status unavailable',
      'pilot.attentionPlan': 'review the spec and plan (revision {number})',
      'pilot.attentionQuestion': 'question: {question}',
      'pilot.attentionReview': 'review the result and merge',
      'pilot.milestonesProgress': '{done} / {total} done',
      'pilot.milestoneDoneUnmerged': 'Done (unmerged)',
      'pilot.milestonesProvisional': 'The pilot marked this done; the roadmap records it when the pilot merges',
      'pilot.card.label': 'Pilot milestone {id}: {title}',
      'pilot.card.kind': 'Pilot milestone',
      'pilot.card.now': 'Now: {id} {title}',
      'pilot.card.input': 'Needs your input',
      'pilot.card.blocked': 'Blocked',
      'pilot.card.mergeFailed': 'The merge returned the pilot to implementation',
      'pilot.card.stopped': 'Stopped',
      'pilot.card.cleanup': 'Merged · cleanup kept items',
      'pilot.card.toggle': 'Show or hide the tasks of {id}',
      'pilot.card.action.answer': 'Answer',
      'pilot.card.action.review-plan': 'Review plan',
      'pilot.card.action.review-merge': 'Review & merge',
      'pilot.card.action.open': 'Open pilot',
      'pilot.card.action.resume': 'Resume',
      'pilot.card.action.retry': 'Retry cleanup',
      'pilot.card.action.dismiss': 'Dismiss',
      'pilot.card.mergedNotice': '{id}: {text} · {cleanup}',
      'pilot.cleanup.kept.worktree': 'Kept worktree: {reason}',
      'pilot.cleanup.kept.branch': 'Kept branch: {reason}',
      'pilot.cleanup.kept.session': 'Kept session: {reason}',
      'pilot.cleanup.removed.worktree': 'worktree removed',
      'pilot.cleanup.removed.branch': 'branch deleted',
      'pilot.cleanup.removed.session': 'session archived',
      'pilot.cleanup.absent.worktree': 'no worktree',
      'pilot.cleanup.absent.branch': 'no branch',
      'pilot.cleanup.absent.session': 'no session',
      'pilot.agentsNone': 'Project agents · none ready · the pilot runs solo',
      'pilot.agentsReady': 'Project agents · {count} ready',
      'pilot.gate.changesSince': 'Changes since revision {number}',
      'pilot.gate.diffTooLarge': '{label} was largely rewritten, too much to show line by line here; open it above to read the new revision.',
      'pilot.roundCap.title': 'Pilot round cap',
      'pilot.roundCap.hint': 'Automatic continuations before the goal stops',
      'pilot.title': 'Milestone pilot',
      'pilot.dialog.title': 'Pilot {id}: {title}',
      'pilot.dialog.branch': 'Branch: {branch}',
      'pilot.dialog.openTasks': '{count} open tasks run in dependency order',
      'pilot.dialog.openTaskOne': '1 open task runs in dependency order',
      'pilot.dialog.start': 'Start pilot',
      'pilot.dialog.starting': 'Starting pilot…',
      'pilot.dialog.none': 'No milestone can be piloted right now.',
      'pilot.dialog.choose': 'Milestone to pilot',
      'pilot.dialog.close': 'Close',
      'pilot.phase.spec': 'Clear spec',
      'pilot.phase.asking': 'Waiting for your answer',
      'pilot.phase.planning': 'Planning',
      'pilot.phase.awaiting_approval': 'Review spec and plan',
      'pilot.phase.implementing': 'Implementing',
      'pilot.phase.local_review': 'Local code review',
      'pilot.phase.qa': 'Blind QA',
      'pilot.phase.awaiting_review': 'Ready for your review',
      'pilot.phase.merging': 'Merging',
      'pilot.phase.paused': 'Paused',
      'pilot.phase.blocked': 'Blocked',
      'pilot.phase.done': 'Merged',
      'pilot.phase.aborted': 'Aborted',
      'pilot.tasks': '{done} of {total} tasks done',
      'pilot.tasksOne': '{done} of 1 task done',
      'pilot.rounds': '{used} of {max} rounds',
      'pilot.disarmed': 'This session restarted: the goal is not continuing on its own. Resume to re-arm it.',
      'pilot.chat': 'Pilot chat',
      'pilot.pause': 'Pause',
      'pilot.resume': 'Resume',
      'pilot.abort': 'Abort',
      'pilot.abortOpen': 'Abort…',
      'pilot.copy': 'Copy',
      'pilot.copied': 'Copied',
      'pilot.copyFailed': 'Copy failed',
      'pilot.copyFact': 'Copy {label}',
      'pilot.pickRun': 'Choose pilot run',
      'pilot.empty': 'No active milestone pilots.',
      'pilot.abortConfirm': 'Abort this pilot (branch and session are kept)',
      'pilot.abortCancel': 'Keep piloting',
      'pilot.stripLabel': 'Milestone pilot {id}',
      'pilot.gate.question': 'The pilot needs an answer',
      'pilot.gate.answerPlaceholder': 'Answer the pilot',
      'pilot.gate.send': 'Send answer',
      'pilot.gate.plan': 'Review the spec and plan',
      'pilot.gate.revision': 'Revision {number}',
      'pilot.gate.diffShow': 'Show what changed',
      'pilot.gate.diffHide': 'Hide the changes',
      'pilot.gate.spec': 'Spec',
      'pilot.gate.planText': 'Plan',
      'pilot.gate.approve': 'Approve and continue',
      'pilot.gate.changes': 'Request changes',
      'pilot.gate.changesPlaceholder': 'What should change?',
      'pilot.gate.review': 'Final review',
      'pilot.close': 'Close the pilot panel',
      'settings.agentsHint': 'The project’s agents and their mapped models; the pilot delegates to them',
      'settings.agentsManage': 'Manage',
      'pilot.branch': 'Branch',
      'pilot.worktree': 'Worktree',
      'pilot.loading': 'Loading pilots…',
      'pilot.pausing': 'Pausing…',
      'pilot.resuming': 'Resuming…',
      'pilot.aborting': 'Aborting…',
      'pilot.disarmedShort': 'Restarted — Resume re-arms the goal',
      'pilot.gate.showSpec': 'Show spec ({count} lines)',
      'pilot.gate.showSpecOne': 'Show spec (1 line)',
      'pilot.gate.showPlan': 'Show plan ({count} lines)',
      'pilot.gate.showPlanOne': 'Show plan (1 line)',
      'pilot.gate.openSpec': 'Open spec in Preview',
      'pilot.gate.openPlan': 'Open plan in Preview',
      'pilot.gate.specTitle': 'Pilot spec',
      'pilot.gate.planTitle': 'Pilot plan',
      'pilot.gate.noDiff': 'No spec or plan changes since the previous revision.',
      'pilot.gate.showDetail': 'Review details ({count} QA reports)',
      'pilot.gate.showDetailOne': 'Review details (1 QA report)',
      'pilot.gate.noReports': 'No QA report recorded for this run.',
      'pilot.gate.reviewCode': 'Code review: {verdict} at {commit}',
      'pilot.gate.reviewMinor': 'Deferred minors: {text}',
      'pilot.gate.reviewQa': 'Blind QA: {verdict} at {commit}',
      'pilot.gate.reviewQaReports': 'QA reports: {ids}',
      'pilot.gate.confirmTitle': 'Approve and merge',
      'pilot.gate.noToken': 'The merge token has not arrived yet. Reload the board before merging.',
      'pilot.gate.confirm': 'Rebase and merge {branch} into {base}, remove worktree {worktree}, and mark {count} tasks done.',
      'pilot.gate.confirmOne': 'Rebase and merge {branch} into {base}, remove worktree {worktree}, and mark 1 task done.',
      'pilot.gate.merge': 'Approve and merge',
      'pilot.gate.merging': 'Merging…',
      'pilot.gate.mergeCancel': 'Cancel',
      'pilot.gate.stale': 'This review changed. Cancel and reopen to review the current merge details.',
      'pilot.gate.testedCommit': 'Tested commit: {commit}',
      'pilot.gate.verifyCommand': 'Verification command: {command}',
      'pilot.mergeFailed': 'The merge returned the pilot to implementation',
      'pilot.skills.title': 'Superpowers skills',
      'pilot.skills.loading': 'Checking your skills…',
      'pilot.skills.installed': 'All pilot skills installed',
      'pilot.skills.count': '{installed} of {total} installed',
      'pilot.skills.partial': '{count} pilot skills missing',
      'pilot.skills.summary': 'Superpowers · {status}{mode}',
      'pilot.skills.error': 'Superpowers status unavailable · open Roadmap settings to retry',
      'pilot.skills.enabled': 'Enabled',
      'pilot.skills.disabled': 'Disabled',
      'pilot.skills.settings': 'Settings',
      'pilot.skills.enable': 'Use Superpowers skills in pilot runs',
      'pilot.skills.setup': 'Install…',
      'pilot.skills.user': 'For my user — ~/.agents/skills, available to every project',
      'pilot.skills.project': 'For this project — committed on the next pilot branch; main stays clean',
      'pilot.skills.confirmTitle': 'Install Superpowers skills?',
      'pilot.skills.confirmHint': 'Nothing is downloaded until you confirm. Existing skill folders are never overwritten.',
      'pilot.skills.confirmOne': 'Install 1 skill',
      'pilot.skills.confirmMany': 'Install {count} skills',
      'pilot.skills.cancel': 'Cancel',
      'pilot.skills.projectQueued': 'Queued: the skills are committed on the next pilot branch, so main stays clean.',
      'pilot.skills.missing': 'Missing: {names}',
      'pilot.skills.source': 'Source: {repo} · tag {tag}',
      'pilot.skills.failed': 'Could not set up Superpowers: {code}',
      'pilot.agents': 'Project agents · managed in Roadmap settings',
      'error.pilot-goal-unavailable': 'Piloting needs the DSH goal service and session controller.',
      'error.pilot-not-startable': 'This milestone cannot be piloted',
      'error.milestone-piloted': 'A pilot already manages this milestone',
      'error.pilot-wrong-phase': 'The pilot is not at that step any more',
      'error.pilot-gate-unmet': 'A pilot step is not finished',
      'error.pilot-not-owner': 'Only the pilot session may do that',
      'error.pilot-stale-revision': 'That revision is no longer the latest',
      'error.pilot-skills-install-failed': 'Superpowers could not be installed',
      'error.unknown-pilot': 'Pilot not found',
      'error.pilot-start-failed': 'The pilot could not start',
    })

    /** Interpolate `{name}` placeholders against the English `COPY` table. */
    function t(key, params) {
      const template = Object.hasOwn(COPY, key) ? COPY[key] : key
      if (!params || typeof params !== 'object') return template
      return template.replace(/\{(\w+)\}/g, (_, name) => (params[name] === undefined || params[name] === null ? '' : String(params[name])))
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

    /** A task's "updated" stamp: its newest event, else its claim time. */
    function updatedAtOf(task) {
      const timeline = Array.isArray(task?.timeline) ? task.timeline : []
      const last = timeline[timeline.length - 1]
      if (last !== undefined && typeof last.at === 'number') return last.at
      if (typeof task?.claim?.at === 'number') return task.claim.at
      return undefined
    }

    /** Release / Reopen / Mark as done are allowed by the state, per SPEC §5. */
    const ACTIONS_FOR = {
      todo: ['mark-done'],
      in_progress: ['release'],
      blocked: ['release'],
      review: ['release'],
      done: ['reopen'],
    }

    /** The kinds an actions menu offers for one task status (no payload-aware filtering). */
    function actionsAllowed(status) {
      return ACTIONS_FOR[status] ?? []
    }

    /**
     * The kinds the actions menu offers for one task: a To Do task a session
     * already holds (defensively) is not manually completable, because the
     * ledger transition starts from an unclaimed To Do.
     */
    function actionsForTask(task) {
      return actionsAllowed(task?.status).filter(kind => kind !== 'mark-done' || task?.claim === null || task?.claim === undefined)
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
        viewRevision: store.viewRevision ?? 0,
        viewUpdatedAt: store.view?.updatedAt ?? 0,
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
      store.viewRevision = (store.viewRevision ?? 0) + 1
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
          // db mode (M12.3): the follow-up task was written into the stored roadmap and the item linked in place.
          if (typeof result?.task?.id === 'string') state.notices.set(`added:${result.feedback?.id ?? id}`, result.task.id)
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

    const PILOT_MILESTONES_CSS = `
.rb-pilot-card{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-inline-start:4px solid var(--rb-swatch,var(--dsw-alias-state-business-primary));border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.rb-pilot-card-input,.rb-pilot-card-cleanup{border-color:var(--dsw-alias-state-warn-primary)}
.rb-pilot-card-blocked{border-color:var(--dsw-alias-state-error-primary)}
.rb-pilot-card-head{display:flex;flex-direction:column;gap:5px;width:100%;padding:8px 10px;border:0;background:none;color:inherit;font:inherit;text-align:left}
button.rb-pilot-card-head{cursor:pointer}
button.rb-pilot-card-head:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rb-pilot-card-row{display:flex;align-items:center;gap:7px;min-width:0}
.rb-pilot-card-kind{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--dsw-alias-label-tertiary)}
.rb-pilot-card-chev{margin-inline-start:auto;color:var(--dsw-alias-label-tertiary)}
.rb-pilot-card-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-pilot-card-row .rb-pilot-step{display:inline-flex;align-items:center;gap:4px}
.rb-pilot-card-dot{width:6px;height:6px;border-radius:999px;flex:none;background:currentColor}
.rb-pilot-card-prov>span{background:repeating-linear-gradient(45deg,var(--dsw-alias-state-success-primary) 0 4px,transparent 4px 8px)}
.rb-pilot-card-status{display:flex;flex-direction:column;gap:6px;margin:0 10px 8px;padding:7px 9px;border:1px solid;border-radius:var(--dsw-radius-sm,6px)}
.rb-pilot-card-status strong{display:inline-flex;align-items:center;gap:6px}
.rb-pilot-card-status-input,.rb-pilot-card-status-cleanup{border-color:var(--dsw-alias-state-warn-primary)}
.rb-pilot-card-status-input strong,.rb-pilot-card-status-cleanup strong{color:var(--dsw-alias-state-warn-primary)}
.rb-pilot-card-status-blocked{border-color:var(--dsw-alias-state-error-primary)}
.rb-pilot-card-status-blocked strong{color:var(--dsw-alias-state-error-primary)}
.rb-pilot-card-status-stopped{border-color:var(--rb-pilot-stopped,var(--dsw-alias-state-done-primary))}
.rb-pilot-card-status-stopped strong{color:var(--rb-pilot-stopped,var(--dsw-alias-state-done-primary))}
.rb-pilot-card-why{margin:0;white-space:pre-line;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary)}
.rb-pilot-card-tasks{list-style:none;margin:0;padding:0 0 4px;border-top:1px solid var(--dsw-alias-border-l1)}
.rb-pilot-card .rb-pilot-card-taskrow{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:8px;align-items:center;width:100%;height:auto;min-height:32px;padding:4px 10px;border:0;border-radius:0;white-space:nowrap;text-align:left}
.rb-pilot-card-tasktitle{overflow:hidden;text-overflow:ellipsis}
.rb-pilot-card-match{background:var(--dsw-alias-state-warn-secondary)}
.rb-pilot-card-foot{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:7px 10px;border-top:1px solid var(--dsw-alias-border-l1)}
.rb-pilot-card-branch{margin-inline-start:auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rb-pilot-card-head:focus-visible,.rb-pilot-card-taskrow:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
`
    /* ── Done column milestone groups (M16) ─────────────────────────────── */
    const DONE_GROUPS_CSS = `
.rb-kb-done-groups{display:flex;flex-direction:column;gap:8px;padding:2px 8px 10px;overflow-y:auto;min-height:0}
.rb-kb-done-group{display:flex;flex-direction:column;gap:6px}
.rb-kb-done-head{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:100%;min-height:30px;padding:5px 8px;border:1px solid var(--dsw-alias-border-l2);border-inline-start:4px solid var(--rb-mc,var(--dsw-alias-state-business-primary));border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;font-weight:600;text-align:left;cursor:pointer}
.rb-kb-done-head:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rb-kb-done-head:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:1px}
.rb-kb-done-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:400}
.rb-kb-done-list{padding:0 0 0 6px;overflow:visible}
.rb-kb-done-match>.rb-kb-card{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,var(--dsw-alias-bg-base));border-color:var(--dsw-alias-state-warn-primary);border-left-color:var(--rb-mc)}
.rb-kb-compact .rb-kb-done-head{min-height:32px}
`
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
.rb-attention,.rb-attention-item{display:flex;flex-direction:column;gap:6px;align-items:stretch}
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
.rb-btn:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:1px}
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
.rb-bar{position:relative;display:inline-block;height:4px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;flex:1 1 48px;min-width:40px;vertical-align:middle}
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
.rb-chip{display:inline-flex;align-items:center;gap:3px;height:18px;padding:0 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-tertiary);font-size:10px;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.rb-chip-done{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-secondary)}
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
.rb-quick{position:relative;display:inline-flex}
.rb-kb-pop.rb-quick-pop{right:0;top:28px;min-width:200px;padding:6px}
.rb-quick-hint{margin:2px 4px 4px;font-size:11px;line-height:1.4;white-space:normal;max-width:220px}
.rb-menu .rb-confirm{display:flex;flex-direction:column;gap:6px;padding:4px;width:220px;white-space:normal}
.rb-menu .rb-confirm .rb-caption{margin:0;font-size:11px;line-height:1.4}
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
.rb-agent-adhoc{color:var(--dsw-alias-state-warn-primary)}
.rb-status{display:inline-flex;align-items:center;gap:4px;font-size:11px;white-space:nowrap;color:var(--dsw-alias-state-success-primary)}
.rb-status-off{color:var(--dsw-alias-label-secondary)}
.rb-status-error{color:var(--dsw-alias-state-error-primary)}
.rb-criteria{flex-direction:column;gap:1px}
.rb-criteria-lines{display:flex;flex-direction:column;min-width:0;color:var(--dsw-alias-label-primary)}
.rb-criteria-line{white-space:pre-wrap}
.rb-feedback,.rb-feedback-form,.rb-feedback-draft,.rb-feedback-error{display:flex;flex-direction:column;gap:6px;align-items:stretch}
.rb-feedback-item{display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--dsw-alias-border-l1);padding-top:6px}
.rb-feedback-item .rb-btn,.rb-feedback-error .rb-btn{align-self:flex-start}
.rb-feedback-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.rb-feedback-draft{padding:7px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.rb-feedback-markdown{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);padding:6px}
.rb-revisions{display:flex;flex-direction:column;align-items:stretch;gap:6px;margin-top:4px}
.rb-revisions>.rb-btn-link{align-self:flex-start}
.rb-revision-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.rb-revision{border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);padding:6px 8px}
.rb-revision-body{max-height:320px;padding:6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.rb-qa-results{margin:6px 0 0;padding:0 0 0 18px;display:flex;flex-direction:column;gap:6px}
.rb-qa-result{display:flex;flex-direction:column;gap:4px}
.rb-qa-criterion{white-space:pre-wrap;overflow-wrap:anywhere}
.rb-qa-evidence-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.rb-qa-evidence{display:flex;flex-direction:column;gap:4px;margin-top:4px}
.rb-qa-image{display:block;max-width:100%;height:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base)}
.rb-qa-stale{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.rb-qa-banner{display:flex;flex-direction:column;gap:4px;margin:6px 0;padding:6px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
.rb-qa-superseded{color:var(--dsw-alias-state-warn-primary)}
.rb-qa-old{opacity:.92}
.rb-diff-add{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-code-diff-added)}
.rb-diff-del{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-code-diff-deleted)}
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
.rb-kb-settings-pop{width:min(380px,100%);max-height:min(420px,70vh);align-items:stretch}
.rb-kb-settings-pop .rb-card{border:0;padding:0;background:transparent}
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
.rb-kb-chips{display:flex;flex-direction:column;gap:6px;width:100%}
.rb-kb-msrow{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%}
.rb-kb-inbox{height:24px;font-size:11px;padding:0 7px}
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
.rb-onb{margin:16px;max-width:640px;display:flex;flex-direction:column;gap:8px}
.rb-onb p{margin:0}
.rb-onb-steps{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:2px;color:var(--dsw-alias-label-secondary)}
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
.rb-rs-dialog .rb-kb-drawerbody{overflow:auto}
.rb-rs{display:flex;flex-direction:column;gap:10px}
.rb-rs-list,.rb-rs-tasks{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.rb-rs-milestone{border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);padding:8px}
.rb-rs-tasks{margin-top:6px;padding-left:14px}
.rb-rs-task{border-top:1px solid var(--dsw-alias-border-l2);padding-top:4px}
.rb-kb-tool .rb-sync-dot{background:var(--dsw-alias-state-warn-primary)}
.rb-kb-drawerbody{flex:1 1 auto;min-height:0;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px}
.rb-kb-sidebar{display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;overflow:clip}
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
.rb-kb-compact:focus-visible,.rb-kb-compact .rb-kb-col:focus,.rb-kb-compact button:focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:-2px}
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
.rb-pilot-disarmed{border-color:var(--dsw-alias-state-warn-primary)}
.rb-pilot-gate{display:flex;flex-direction:column;gap:8px}
.rb-pilot-question{margin:0;font-weight:500}
.rb-pilot-field{display:flex;flex-direction:column;gap:4px}
.rb-pilot-textarea{width:100%;font:inherit;padding:6px 8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:inherit;resize:vertical}
.rb-pilot-doc{max-height:220px;overflow:auto;margin:0}
.rb-pilot-diff{max-height:200px;overflow:auto;margin:0}
.rb-pilot-confirm{display:flex;flex-direction:column;gap:6px;padding:8px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-bg-layer-1)}
.rb-pilot-skills-summary{justify-content:space-between}
.rb-pilot-start{box-sizing:border-box;width:min(460px,calc(100% - 32px));max-height:calc(100% - 32px);padding:16px;display:flex;flex-direction:column;gap:8px;overflow:auto;color:inherit;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md)}
.rb-pilot-start::backdrop{background:var(--dsw-alias-bg-mask-1)}

.rb-kb-pilotbtn{display:inline-flex;align-items:center;gap:6px;padding:0 10px;height:30px}
.rb-kb-pilotlabel{font-size:12px;font-weight:600}
.rb-kb-nowrap{display:contents}
.rb-kb-pilotwrap{display:flex;flex:1 1 auto;align-items:stretch;align-content:flex-start;flex-wrap:wrap;gap:0;min-width:0;min-height:0;overflow:auto}
.rb-pilot-trigger{display:inline-flex;flex:none}
.rb-pilot-trigger .rb-kb-badge{position:static;background:var(--dsw-alias-label-primary-foreground);color:var(--dsw-alias-button-primary-fill)}
.rb-pilot-trigger:has(.rb-pilot-options) .rb-kb-pilotbtn{border-start-end-radius:0;border-end-end-radius:0}
.rb-pilot-options{height:30px;padding:0 7px;border-start-start-radius:0;border-end-start-radius:0}
.rb-btn-ghost{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}
.rb-pilot-attention{display:grid;gap:6px;margin:0 12px 8px;padding:8px 10px;border:1px solid var(--dsw-alias-state-warn-primary);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-state-warn-tertiary)}
.rb-pilot-attention h3{margin:0;color:var(--dsw-alias-label-primary);font-size:12px;letter-spacing:.05em;text-transform:uppercase}
.rb-pilot-attention-row{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;font-size:13px}
.rb-pilot-attention-row code{border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xs);padding:0 4px}
.rb-pilot-attention-row button{margin-inline-start:auto;color:var(--dsw-alias-label-primary);text-decoration:underline}
.rb-kb-mainboard{display:flex;flex:1 1 640px;flex-direction:column;min-width:0;min-height:0}
.rb-pilot-panel{display:flex;flex:0 0 372px;flex-direction:column;min-height:0;max-width:100%;border-left:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.rb-pilot-panel-compact{flex:1 1 auto;width:auto;border-left:0;border-top:1px solid var(--dsw-alias-border-l2)}
.rb-pilot-panelhead{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.rb-pilot-panelbody{display:flex;flex:1 1 auto;flex-direction:column;gap:10px;padding:10px;overflow:auto;min-height:0}
.rb-pilot-panelfoot{position:sticky;bottom:0;z-index:1;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:9px 10px;border-top:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.rb-pilot-footactions:empty{display:none}
.rb-pilot-footactions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.rb-pilot-fact{display:flex;align-items:center;gap:6px;min-width:0}
.rb-pilot-agents{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary);border-top:1px solid var(--dsw-alias-border-l1);padding-top:8px}
.rb-pilot-agents .rb-btn-link{margin-inline-start:auto}
.rb-pilot-dot{flex:none;width:7px;height:7px;border-radius:50%}
.rb-pilot-dot-ok{background:var(--dsw-alias-state-success-primary)}
.rb-pilot-dot-warn{background:var(--dsw-alias-state-warn-primary)}
.rb-pilot-changes-title{margin:0;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}
.rb-pilot-attention-why{color:var(--dsw-alias-label-secondary)}
.rb-settings-roundcap{margin-top:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2)}
.rb-settings-roundcap p{margin:2px 0 0}
.rb-pilot{display:flex;flex-direction:column;gap:7px;padding:9px 10px;border:1px solid var(--dsw-alias-border-l2);border-left:3px solid var(--dsw-alias-brand-primary);border-radius:var(--dsw-radius-sm)}
.rb-pilot-headtitle{display:flex;align-items:center;gap:8px;min-width:0;margin:0}
.rb-pilot-title{font-size:13px;font-weight:600}
.rb-pilot-status{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rb-pilot-step{border:1px solid var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);border-radius:999px;padding:1px 8px;font-size:11px;font-weight:600}
.rb-pilot-progress{height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.rb-pilot-progress>span{display:block;height:100%;background:var(--dsw-alias-brand-primary)}
.rb-pilot-facts{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 10px;margin:0;font-size:12px}
.rb-pilot-facts dt{color:var(--dsw-alias-label-secondary)}
.rb-pilot-facts dd{margin:0;min-width:0}
.rb-pilot-trunc{display:block;font-family:monospace;font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rb-pilot-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.rb-pilot-danger{color:var(--dsw-alias-state-error-primary)}
.rb-pilot-disclosure{display:inline-flex;align-items:center;gap:6px;border:0;background:none;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;padding:2px 0;text-align:left}
.rb-pilot-disclosure-strong{color:var(--dsw-alias-label-primary);font-weight:600}
.rb-pilot-chev{flex:none}
.rb-pilot-diffs{display:flex;flex-direction:column;gap:8px}
.rb-pilot-diff{border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xs);overflow:auto;max-height:200px;font-family:monospace;font-size:11.5px;line-height:1.6}
.rb-pilot-hunk{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);padding:2px 8px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.rb-pilot-line{display:grid;grid-template-columns:14px minmax(0,1fr);gap:6px;padding:0 8px;white-space:pre-wrap}
.rb-pilot-sign{user-select:none;text-align:center;opacity:.75}
.rb-pilot-add{background:var(--dsw-alias-code-diff-added);color:var(--dsw-alias-label-primary)}
.rb-pilot-del{background:var(--dsw-alias-code-diff-deleted);color:var(--dsw-alias-label-primary)}
.rb-pilot-context{color:var(--dsw-alias-label-secondary)}
.rb-pilot-detail{display:flex;flex-direction:column;gap:4px}
.rb-settings-extra{border-top:1px solid var(--dsw-alias-border-l2);margin-top:8px;padding-top:8px}
.rb-settings-skills{margin-top:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2)}
.rb-settings-skills p{margin:4px 0 0}
.rb-settings-skills-pin{overflow-wrap:anywhere}
.rb-settings-skills-switch{appearance:none;position:relative;width:32px;height:18px;margin:0;border:1px solid currentColor;border-radius:999px;color:inherit;background:transparent;cursor:pointer}
.rb-settings-skills-switch::before{content:"";position:absolute;inset:3px auto 3px 3px;width:10px;border-radius:50%;background:currentColor}
.rb-settings-skills-switch:checked::before{left:auto;right:3px}
.rb-settings-skills-switch:disabled{opacity:.55;cursor:default}
.rb-settings-skills-dialog{box-sizing:border-box;width:min(420px,calc(100% - 32px));max-height:calc(100% - 32px);padding:16px;overflow:auto;color:inherit;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md)}
.rb-settings-skills-dialog::backdrop{background:var(--dsw-alias-bg-mask-1)}
.rb-settings-skills-dialog form,.rb-settings-skills-dialog fieldset{display:grid;gap:8px}
.rb-settings-skills-dialog fieldset{border:0;margin:0;padding:0;min-width:0}
.rb-settings-skills-dialog label{align-items:baseline;font-size:12px}
.rb-settings-skills-dialog input{flex:none}
.rb-settings-skills-source{padding:8px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);overflow-wrap:anywhere;font-size:12px}
.rb-settings-skills-actions{justify-content:flex-end}
@media (max-width:900px){.rb-kb-pilotwrap .rb-kb-board{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:1100px){
  .rb-kb-pilotwrap{flex-direction:column;flex-wrap:nowrap;overflow:auto}
  .rb-kb-mainboard{flex:0 0 auto;min-height:360px}
  .rb-pilot-panel{flex:0 0 auto;width:100%;max-height:65vh;border-left:0;border-top:1px solid var(--dsw-alias-border-l2)}
}
@media (min-width:1101px){.rb-kb-pilotwrap .rb-kb-mainboard .rb-kb-col:not(.rb-kb-collapsed){min-width:0}}
@media (pointer:coarse){.rb-pilot-panel .rb-btn,.rb-pilot-disclosure,.rb-pilot-attention-row .rb-btn{min-height:40px}}

${PILOT_MILESTONES_CSS}
${DONE_GROUPS_CSS}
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

    /** The user's copy for a failure code; the Host's message is the tooltip. */
    function ErrorLine({ error, t }) {
      if (error === null || error === undefined) return null
      const code = errorCode(error)
      const message = String(error.message ?? '')
      const key = `error.${code}`
      const text = hasCopy(t, key) ? t(key) : t('error.unknown', { code })
      return h('p', { className: 'rb-notice rb-notice-error', role: 'alert', title: message }, text)
    }

    function SettingsForm({ view, busy, onClose, onSave, onError, extra = null, t }) {
      const [baseBranch, setBaseBranch] = useState(() => String(view?.project?.baseBranch ?? ''))
      const [roadmapPath, setRoadmapPath] = useState(() => String(view?.project?.roadmapPath ?? ''))
      const [verifyCommand, setVerifyCommand] = useState(() => String(view?.project?.verifyCommand ?? ''))
      // The settings version this form was opened at (M12.4): a save from a stale form is 409, never a silent overwrite.
      const [baseConfigVersion, setBaseConfigVersion] = useState(() => view?.project?.configVersion)
      // The newest view, read when a save fails: the stream may deliver it after this render.
      const latestView = useRef(view)
      latestView.current = view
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
        if (Number.isInteger(baseConfigVersion)) patch.baseConfigVersion = baseConfigVersion
        onSave(patch).then(onClose, (failure) => {
          if (failure?.code === 'config-version-conflict') {
            // Show the settings as they are now; the next save is checked against them.
            const project = latestView.current?.project
            setBaseBranch(String(project?.baseBranch ?? ''))
            setRoadmapPath(String(project?.roadmapPath ?? ''))
            setVerifyCommand(String(project?.verifyCommand ?? ''))
            // Pin the version the shown fields belong to; if the stream has not caught up, the next save answers 409 again.
            setBaseConfigVersion(project?.configVersion)
          }
          onError(failure)
        })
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
          h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: busy === true }, t('header.settingsSave')))),
      // A slot for settings that belong to a feature (M14.5: project agents).
      extra === null || extra === undefined ? null : h('div', { className: 'rb-settings-extra' }, extra))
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

    /**
     * Release / Reopen / Mark as done for one task, shown only where SPEC §5
     * allows it. Manual completion asks once, because it writes Done without a
     * review and unlocks dependents.
     */
    function TaskActions({ task, disabled, run, t }) {
      const [open, setOpen] = useState(false)
      const [confirming, setConfirming] = useState(null)
      const kinds = actionsForTask(task)
      if (kinds.length === 0 || typeof run !== 'function') return null
      const label = t('task.actions', { id: task.id })
      const choose = (kind) => {
        if (kind === 'mark-done') {
          setConfirming(kind)
          return
        }
        setOpen(false)
        run(kind, task.id)
      }
      const close = () => {
        setOpen(false)
        setConfirming(null)
      }
      return h('div', { className: 'rb-actions' },
        h('button', {
          type: 'button', className: 'rb-btn rb-btn-icon', 'aria-haspopup': 'menu', 'aria-expanded': open,
          'aria-label': label, title: label, disabled: disabled === true,
          // With the confirmation open the trigger backs out to the menu; it never writes.
          onClick: () => (open && confirming === null ? close() : open ? setConfirming(null) : setOpen(true)),
        }, '⋯'),
        open === true ? h('div', { className: 'rb-menu', role: confirming === null ? 'menu' : 'group', 'aria-label': label },
          confirming === 'mark-done'
            ? h('div', { className: 'rb-confirm', role: 'group', 'aria-label': t('task.markDone'), 'data-confirm': 'mark-done' },
              h('p', { className: 'rb-caption' }, t('task.markDoneConfirm')),
              h('div', { className: 'rb-row' },
                h('button', { key: 'cancel', type: 'button', className: 'rb-btn', disabled: disabled === true, onClick: close }, t('task.cancel')),
                h('button', {
                  key: 'yes', type: 'button', className: 'rb-btn rb-btn-primary', disabled: disabled === true,
                  onClick: () => {
                    close()
                    run('mark-done', task.id)
                  },
                }, t('task.markDoneYes'))))
            : kinds.map(kind => h('button', {
              key: kind, type: 'button', role: 'menuitem', disabled: disabled === true,
              className: `rb-menu-item${kind === 'release' ? ' rb-menu-item-danger' : ''}`,
              onClick: () => choose(kind),
            }, t(kind === 'mark-done' ? 'task.markDone' : `task.${kind}`)))) : null)
    }

    /** What Approve or Merge will do; confirming is the human's consent to the deletions (spec §1). */
    function IntegrationConfirmation({ task, project, mode, busy, qa, t, onConfirm, onCancel }) {
      const branch = String(task.target?.branch ?? '')
      const worktree = typeof task.target?.worktree === 'string' && task.target.worktree !== '' ? task.target.worktree : null
      const command = typeof project?.verifyCommand === 'string' ? project.verifyCommand : ''
      const base = String(project?.baseBranch ?? 'main')
      // Opening rereads QA once so the HEAD comparison is current; the loaded report stays on screen meanwhile.
      useEffect(() => { void qa?.controls?.refresh?.() }, [])
      return h('div', { className: 'rb-card rb-integrate-confirm', role: 'group', 'aria-label': t(mode === 'approve' ? 'integrate.confirmTitle' : 'integrate.mergeTitle') },
        h('h4', { className: 'rb-section-title' }, t(mode === 'approve' ? 'integrate.confirmTitle' : 'integrate.mergeTitle')),
        qa ? h(QaMergeBanner, { qa, t }) : null,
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
    const FETCHED_FALLBACK_OUTCOMES = ['conflict', 'check-failed']

    /** A synced branch offers Approve without merging only once a local merge attempt ran (`conflict` / `check-failed`). */
    function canApproveWithoutMerge(task) {
      const outcome = task?.integration?.outcome
      return task?.target?.synced === true ? FETCHED_FALLBACK_OUTCOMES.includes(outcome) : FALLBACK_OUTCOMES.includes(outcome)
    }

    /** A synced branch not yet proven fetched (`null` or `blocked` missing-branch attempt) shows the fetch hint instead. */
    function needsSyncedBranchFetch(task) {
      return task?.target?.synced === true && !FETCHED_FALLBACK_OUTCOMES.includes(task?.integration?.outcome)
    }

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
    function ReviewBox({ task, disabled, onApprove, onFeedback, t, project, integrating, qa, forge = null, onForgeOpen, onForgeMerge, onForgeRetry, onOpenPanel }) {
      // M17.2: origin mode merges through PR/MRs only (client/665-forge.js); an unresolved read fails closed.
      const origin = forge !== null && forge !== undefined && (forge.unresolved === true || forge.syncMode === 'origin')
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
        origin ? h(ForgeTaskReview, {
          task, project, data: forge, row: forgeRowFor(forge, 'task', task.id), busy: disabled === true || busy !== null,
          t, openPanel: onOpenPanel,
          onChange: (action, body) => (action === 'open' ? onForgeOpen : action === 'merge' ? onForgeMerge : onForgeRetry)?.(task, body),
        }) : null,
        h('div', { className: 'rb-row' },
          origin ? null : confirming ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: locked, onClick: ownBranch ? () => setConfirming({ task, project }) : () => approve() },
            busy === 'approve' ? t('review.approving') : t('review.approve')),
          !confirming && ownBranch && canApproveWithoutMerge(task)
            ? h('button', { type: 'button', className: 'rb-btn', disabled: locked, onClick: () => approve({ merge: false }) }, t('integrate.approveWithoutMerge')) : null,
          notice === null || (notice === t('integrate.started') && integrating?.taskId !== task.id)
            ? null : h('span', { className: 'rb-muted', role: 'status' }, notice)),
        confirming ? h(IntegrationConfirmation, { ...confirming, mode: 'approve', busy: locked, qa, t, onConfirm: () => approve({ confirmation: confirming.task.integrationToken }), onCancel: () => setConfirming(false) }) : null,
        !confirming && ownBranch && needsSyncedBranchFetch(task)
          ? h('p', { className: 'rb-caption', 'data-synced-branch': task.target.branch }, t('integrate.syncedBranchHint', { branch: task.target.branch }))
          : null,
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
    function MergeBox({ task, project, integrating, disabled, onMerge, qa, t }) {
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
        confirming ? h(IntegrationConfirmation, { ...confirming, mode: 'merge', busy: locked, qa, t, onConfirm: merge, onCancel: () => setConfirming(false) }) : null)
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
      node.delegated === false
        ? h('span', { className: 'rb-caption rb-agent-adhoc', title: t('activity.adHocHint') }, t('activity.adHoc'))
        : null,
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
    function TaskCard({ task, milestoneId, index, now, disabled, handlers, t, expanded, qa }) {
      const taskQa = qa ?? handlers?.qaReports
      // The Kanban drawer opens a card with its description and timeline shown.
      const [showDescription, setShowDescription] = useState(expanded === true)
      const [showTimeline, setShowTimeline] = useState(expanded === true)
      const description = plainText(task.description)
      const depends = (Array.isArray(task.depends) ? task.depends : []).filter(id => typeof id === 'string')
      const claimant = typeof task.claim?.sessionId === 'string' && task.claim.sessionId !== '' ? task.claim.sessionId : null
      const timeline = timelineOfTask(task)
      const updated = updatedAtOf(task)
      const worktree = typeof task.claim?.worktree === 'string' && task.claim.worktree !== '' ? task.claim.worktree : null
      const branch = typeof task.claim?.branch === 'string' && task.claim.branch !== ''
        ? task.claim.branch
        : (typeof task.target?.branch === 'string' && task.target.branch !== '' ? task.target.branch : null)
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
            (handlers?.forge?.syncMode !== 'origin' ? null : (() => {
              const row = forgeRowFor(handlers.forge, 'task', task.id)
              return row === null ? null : h(ChangeRequestLink, { row, sessionId: taskSessionOf(task), openPanel: handlers.openChangeRequestPanel, compact: expanded !== true, t })
            })()),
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
        children.push(h(MergeBox, { key: 'merge', task, project: handlers.project, integrating: handlers.integrating ?? null, disabled, onMerge: handlers.merge, qa: taskQa, t }))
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

      children.push(...qaCardChildren({ ...handlers, qaReports: taskQa }, task, t)) // M5.1: client/650-qa-reports.js

      if (task.status === 'review') {
        children.push(h(ReviewBox, {
          key: 'review', task, disabled, t, project: handlers.project, integrating: handlers.integrating, qa: taskQa,
          onApprove: handlers.approve, forge: handlers.forge, onForgeOpen: handlers.openChangeRequest,
          onForgeMerge: handlers.mergeChangeRequest, onForgeRetry: handlers.retryChangeRequest, onOpenPanel: handlers.openChangeRequestPanel,
          onFeedback: (id, text) => handlers.feedback(id, text),
        }))
      }

      return h('article', {
        className: `rb-task${task.status === 'review' ? ' rb-task-review' : ''}`,
        'aria-label': `${task.id}: ${title}`,
      }, children)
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

    function AttentionContent({ index, t, onChat, inTask = false }) {
      const blockers = [...index.values()].filter(task => task.status === 'blocked' && !task.removed)
      if (blockers.length === 0) return null
      const taskLabel = (id) => {
        const title = index.get(id)?.title
        return title ? t('attention.task', { id, title }) : id
      }
      return h('section', { className: 'rb-card rb-attention', 'aria-label': t('attention.title') },
        h('h3', { className: 'rb-section-title' }, t('attention.title')),
        blockers.map(task => h('article', { key: task.id, className: 'rb-attention-item' },
          h('h4', { className: 'rb-section-title' }, `${t('attention.blocker')} · ${taskLabel(task.id)}`),
          // Inside the task drawer the user is already in the task, so the no-chat note says only that.
          inputBadge({ task, onChat, t, noChatKey: inTask ? 'input.noChatHere' : 'input.noChat' }),
          h('p', { className: 'rb-attention-text' }, task.blockerReason || t('attention.noReason')))))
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
    function ItemForm({ item, kind, milestones, index, stored = false, state, controls, t }) {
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
          h('p', { key: 'hint', className: 'rb-caption rb-feedback-text' }, t(stored ? 'feedback.convertHintDb' : 'feedback.convertHint')),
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
        submitLabel = t(stored ? 'feedback.convertSubmitDb' : 'feedback.convertSubmit')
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
    function DraftPanel({ item, milestones, baseBranch, roadmapPath, stored = false, state, controls, t }) {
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
        // db mode (M12.3): the board writes the task itself, so there is no Markdown to publish by hand.
        h('p', { className: 'rb-feedback-text' }, stored ? t('feedback.draftStepsDb', { milestone: destinationId })
          : t('feedback.draftSteps', { base, milestone: destinationId, path: String(roadmapPath ?? 'ROADMAP.md') })),
        stored ? null : h('pre', { className: 'rb-pre rb-mono rb-feedback-markdown' }, markdown),
        status,
        notice === undefined ? null : h('p', { className: 'rb-caption', role: 'status' }, t(`feedback.${notice}`)),
        h('div', { className: 'rb-row rb-wrap' },
          stored ? null : h('button', { type: 'button', className: 'rb-btn', disabled: markdown === '', onClick: () => { void controls?.copy(item.id, markdown) } }, t('feedback.copy')),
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
    function FeedbackItem({ item, milestones, index, baseBranch, roadmapPath, stored = false, state, controls, sessions = false, openSession, t }) {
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
      const added = state.notices.get(`added:${item.id}`)
      if (item.status === 'linked' && typeof added === 'string') parts.push(h('p', { key: 'added', className: 'rb-notice rb-notice-ok', role: 'status' }, t('feedback.addedToRoadmap', { id: added })))
      if (converting) parts.push(h(DraftPanel, { key: 'draft', item, milestones, baseBranch, roadmapPath, stored, state, controls, t }))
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
          parts.push(h(ItemForm, { key: 'form', item, kind: form, milestones, index, stored, state, controls, t }))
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
    function FeedbackInboxContent({ milestone, milestones, index, baseBranch, roadmapPath, stored = false, state, controls, captureRef, sessions = false, openSession, t }) {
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
        shown.map(item => h(FeedbackItem, { key: item.id, item, milestones, index, baseBranch, roadmapPath, stored, state, controls, sessions, openSession, t })))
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
    function FeedbackInbox({ projectId, milestone, milestones, index, baseBranch, roadmapPath, stored = false, capture: open, onLinked, onChanged, sessions = false, openSession, t }) {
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
      return h(FeedbackInboxContent, { milestone, milestones, index, baseBranch, roadmapPath, stored, state, controls: control.current, captureRef, sessions, openSession, t })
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
      startingId, setStartingId, startRun, qaReports, openFeedback, forge = null, forgePanel = null,
    }) {
      const canOpen = typeof openSession === 'function'
      const forgeTasks = forgeTaskRunner({ project: view?.project ?? null, forge, perform })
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
        qaReports: qaHandle(projectId, view, qaReports), // M5.1: client/650-qa-reports.js
        // M17.2: PR/MRs through the DSH forge (client/665-forge.js).
        // A started read that is not back yet is marked unresolved: the card fails closed.
        forge: forge === null ? null : (forge.ready === false ? { unresolved: true } : forge.data),
        openChangeRequest: forge ? forgeTasks.open : undefined,
        mergeChangeRequest: forge ? forgeTasks.merge : undefined,
        retryChangeRequest: forge ? forgeTasks.retry : undefined,
        openChangeRequestPanel: (sessionId, url) => forgePanel?.(sessionId, url),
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

    /** The sidebar starts on its Session's project and renders the compact Kanban board directly. */
    function CompactRoadmap({ sessionId, openSession, onOpenFull, chat, t }) {
      const sessionStore = typeof sessionId === 'string' && sessionId !== '' ? storeFor(sessionId) : null
      const [picked, setPicked] = useState(null)
      const [projects, setProjects] = useState([])
      const pickedStore = picked === null ? null : storeForProject(picked)
      // The Session store stays attached for the tab's lifetime, so picking
      // another project never resets it (and Claim here keeps its scope).
      const sessionState = useBoard(sessionStore)
      const pickedState = useBoard(pickedStore)
      const store = pickedStore ?? sessionStore
      const state = pickedStore === null ? sessionState : pickedState
      const inFlight = useRef(false)
      const refreshProjects = useCallback(() => {
        if (state.projectId === null || inFlight.current) return undefined
        let cancelled = false
        inFlight.current = true
        loadProjects().then((list) => {
          if (!cancelled) setProjects(list)
        }, () => {}).finally(() => {
          inFlight.current = false
        })
        return () => {
          cancelled = true
        }
      }, [state.projectId])
      useEffect(() => refreshProjects(), [state.projectId])
      return h('div', { className: 'rb-kb-sidebar', 'data-roadmap-board': '' },
        h(KanbanBoard, {
          key: store?.key, store, projects, onSelectProject: setPicked, onRefreshProjects: refreshProjects,
          sessionStore, sessionId, openSession, onOpenFull, compact: true, chat, t,
        }))
    }

    /** Lightweight drawer hosting one milestone's FeedbackInbox (M6) on KanbanBoard. */
    function KanbanMilestoneInboxDrawer({ milestone, swatch, model, view, projectId, openSession, sessions = false, onClose, onFeedbackLinked, onFeedbackChanged, t }) {
      const closeRef = useRef(null)
      useEffect(() => {
        if (typeof closeRef.current?.focus === 'function') closeRef.current.focus()
      }, [milestone.id])
      const title = String(milestone.title ?? '')
      return h('aside', {
        className: 'rb-kb-drawer', role: 'dialog', 'aria-modal': 'false',
        'aria-label': t('feedback.title', { id: milestone.id }), 'data-kanban-inbox-drawer': milestone.id,
      },
      h('div', { className: `rb-kb-drawerhead ${swatch}` },
        h('span', { className: 'rb-kb-tag', title: `${milestone.id}: ${title}` }, String(milestone.id)),
        h('span', { className: 'rb-caption rb-kb-ellipsis', title }, title),
        h('span', { className: 'rb-grow' }),
        h('button', {
          type: 'button', ref: closeRef, className: 'rb-btn rb-btn-icon',
          'aria-label': t('kanban.inboxClose'), title: t('kanban.inboxClose'), onClick: onClose,
        }, h(Glyph, { name: 'x', size: 14 }))),
      h('div', { className: 'rb-kb-drawerbody' },
        h(FeedbackInbox, {
          key: `kb-ms-inbox:${projectId}:${milestone.id}`, projectId, milestone, milestones: usableMilestones(view),
          index: model.index, baseBranch: view.project?.baseBranch, roadmapPath: view.project?.roadmapPath, stored: view.project?.roadmapSource === 'db',
          onLinked: onFeedbackLinked, onChanged: onFeedbackChanged, sessions: sessions === true, openSession, t,
        })))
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
    /* ── add a milestone or task without the Master (quick create) ──────────── */

    /** The milestones a new task can join: active, non-dropped ones in roadmap order. */
    function quickCreateMilestones(view) {
      return validMilestones(view).filter(milestone => milestone.dropped === null || milestone.dropped === undefined)
    }

    /**
     * Toolbar "Add": one question per step (milestone, then task), handing the
     * chosen form to the roadmap dialog. A git-sourced board cannot be edited in
     * place, so the dialog explains the switch and opens the chosen form once
     * the database roadmap is live (the ids survive the import).
     */
    function QuickCreate({ store, projectId, view, t, onOpenForm }) {
      const [open, setOpen] = useState(false)
      const [picking, setPicking] = useState(false)
      const buttonRef = useRef(null)
      const popoverRef = useRef(null)
      const close = () => {
        setOpen(false)
        setPicking(false)
      }
      useOutsidePointerDown(open, popoverRef, buttonRef, close)
      if (projectId === null || view === null || typeof onOpenForm !== 'function') return null
      const db = view?.project?.roadmapSource === 'db'
      const milestones = quickCreateMilestones(view)
      const path = String(view?.project?.roadmapPath ?? 'ROADMAP.md')
      const label = t('quickCreate.open')
      /** Open the form for one milestone (task) or the document (milestone). */
      const openForm = (form, milestoneId) => {
        close()
        onOpenForm({ form, milestoneId })
      }
      const newTask = () => {
        if (milestones.length === 0) return
        if (milestones.length === 1) openForm('task-new', milestones[0].id)
        else setPicking(true)
      }
      const item = (key, text, onClick, disabled) => h('button', {
        key, type: 'button', role: 'menuitem', className: 'rb-menu-item', disabled: disabled === true, onClick,
      }, text)
      return h('div', { className: 'rb-quick', 'data-kanban-new': '' },
        h('button', {
          type: 'button', ref: buttonRef, className: `rb-btn rb-kb-tool${open ? ' rb-kb-tool-active' : ''}`,
          'aria-label': label, title: label, 'aria-haspopup': 'menu', 'aria-expanded': open, disabled: false,
          onClick: () => (open ? close() : setOpen(true)),
        }, h(Glyph, { name: 'plus', size: 16 })),
        !open ? null : h('div', {
          ref: popoverRef, className: 'rb-kb-pop rb-quick-pop', role: 'menu', 'aria-label': label,
          onKeyDown: (event) => {
            if (event?.key !== 'Escape') return
            event.preventDefault?.()
            event.stopPropagation?.()
            close()
            buttonRef.current?.focus?.()
          },
        },
        !db ? h('p', { className: 'rb-caption rb-quick-hint' }, t('quickCreate.gitHint', { path })) : null,
        !picking
          ? [
            item('milestone', t('quickCreate.milestone'), () => openForm('milestone-new')),
            item('task', t('quickCreate.task'), newTask, milestones.length === 0),
            milestones.length === 0 ? h('p', { key: 'none', className: 'rb-caption rb-quick-hint' }, t('quickCreate.noMilestones')) : null,
          ]
          : [
            h('p', { key: 'pick', className: 'rb-caption rb-quick-hint' }, t('quickCreate.pickMilestone')),
            ...milestones.map(milestone => item(milestone.id, `${milestone.id} · ${String(milestone.title ?? '')}`, () => openForm('task-new', milestone.id))),
          ]))
    }

    /**
     * Toolbar entry for human roadmap edits: "Add" (milestone/task) and the
     * roadmap dialog it opens. The dialog also serves the blank board's own
     * request, so a quick create never hides that one.
     */
    function RoadmapCreateTools({ store, projectId, view, t, fallbackRequest = null }) {
      const [request, setRequest] = useState(null)
      // One nonce sequence for both entries: no two requests can share a key.
      const nextNonce = useRef(1)
      const seenFallback = useRef(fallbackRequest?.nonce ?? null)
      useEffect(() => {
        const nonce = fallbackRequest?.nonce ?? null
        if (nonce === null || nonce === seenFallback.current || fallbackRequest?.form === undefined) return
        seenFallback.current = nonce
        setRequest({ nonce: nextNonce.current++, form: fallbackRequest.form })
      }, [fallbackRequest?.nonce])
      return [
        h(QuickCreate, {
          key: 'quick-create', store, projectId, view, t,
          onOpenForm: ({ form, milestoneId }) => setRequest({ nonce: nextNonce.current++, form, milestoneId }),
        }),
        h(RoadmapStoreTool, { key: 'roadmap-store', store, projectId, view, t, openRequest: request ?? fallbackRequest }),
      ]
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

    /** Search: the needle (already lower case) in the task id or title. */
    function matchesQuery(task, needle) {
      if (needle === '') return true
      return `${String(task?.id ?? '')}\n${String(task?.title ?? '')}`.toLowerCase().includes(needle)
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
      flag: ['M5 3v18', 'M5 4h13l-2.5 4 2.5 4H5'], chevronDown: ['M6 9l6 6 6-6'],
      eye: ['M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'],
      check: ['M20 6L9 17l-5-5'],
      msg: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
      // A round speech bubble: the Chat action, distinct from `msg` (open questions).
      chat: ['M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z'],
      doc: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z', 'M14 3v6h6'],
      plus: ['M12 5v14', 'M5 12h14'],
      ban: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M5.7 5.7l12.6 12.6'],
      x: ['M18 6L6 18', 'M6 6l12 12'],
      search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M21 21l-4.3-4.3'],
      chevron: ['M9 6l6 6-6 6'],
      alert: ['M12 3l10 18H2z', 'M12 10v5', 'M12 18h.01'],
      // Toolbar: a funnel (Filter), two chasing arrows (Reload, unlike `run`'s one), gear (Settings), outward corners (Open full board).
      filter: ['M3 4h18l-7 8.5V19l-4 2v-8.5z'],
      refresh: ['M20.5 9A8.5 8.5 0 0 0 5.6 6.1L3 8.5', 'M3 3.5v5h5', 'M3.5 15a8.5 8.5 0 0 0 14.9 2.9L21 15.5', 'M21 20.5v-5h-5'],
      settings: [
        'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
        'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
      ],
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
    function KanbanCard({ card, selected, busy, startingId, onOpen, onStart, onChat, t, forge = null, cardForge = null }) {
      const { task, column, flags, swatch } = card
      const title = String(task.title ?? '')
      const claimant = typeof task.claim?.sessionId === 'string' && task.claim.sessionId !== '' ? task.claim.sessionId : null
      const shownWaiting = flags.waiting.slice(0, 2).join(', ')
      const moreWaiting = flags.waiting.length - 2
      const stop = (event) => event?.stopPropagation?.()
      const flagNodes = []
      // M17.2: the task's PR/MR link (a sibling, never nested in the card button).
      const link = forge?.syncMode !== 'origin' ? null : h(ChangeRequestLink, {
        row: forgeRowFor(forge, 'task', task.id), sessionId: taskSessionOf(task), compact: true, openPanel: cardForge?.openPanel, t,
      })
      // Called, not mounted: the badge is plain markup with no state of its own.
      const input = inputBadge({ task, onChat, t, key: 'input' })
      if (input !== null) flagNodes.push(input)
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
      const cardBody = h('article', {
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
      return link === null ? cardBody : h('div', { className: `rb-kb-cardwrap${column === 'done' ? ' rb-kb-card-done' : ''}` }, cardBody, link)
    }

    /** One column: tone + glyph + name + count, a hint, and its cards; Done can collapse to a rail. */
    function KanbanColumn({ id, cards, collapsed, onToggle, selectedId, busy, startingId, onOpen, onStart, onChat, compact, t, pilotCards = [], pilotActions, doneGroups, projectId = null, kanbanForge = null }) {
      const name = t(`kanban.column.${id}`)
      const count = cards.length + pilotCards.length
      const label = t('kanban.columnLabel', { name, count })
      if (collapsed) {
        return h('section', { className: `rb-kb-col rb-kb-c-${id} rb-kb-collapsed`, 'aria-label': label, 'data-kanban-column': id, tabIndex: compact ? -1 : undefined },
          h('button', {
            type: 'button', className: 'rb-kb-expand', 'aria-expanded': false,
            'aria-label': t('kanban.doneShow', { count }), title: t('kanban.doneShow', { count }),
            onClick: onToggle,
          },
          h('span', { className: 'rb-kb-colicon' }, h(Glyph, { name: COLUMN_GLYPH[id] })),
          h('span', null, name),
          h('span', { className: 'rb-kb-count' }, String(count))))
      }
      return h('section', { className: `rb-kb-col rb-kb-c-${id}`, 'aria-label': label, 'data-kanban-column': id, tabIndex: compact ? -1 : undefined },
        h('div', { className: 'rb-kb-colhead' },
          h('span', { className: 'rb-kb-tone', 'aria-hidden': 'true' }),
          h('span', { className: 'rb-kb-colicon' }, h(Glyph, { name: COLUMN_GLYPH[id] })),
          h('h3', { className: 'rb-kb-colname' }, name),
          h('span', { className: 'rb-kb-count' }, String(count)),
          h('span', { className: 'rb-grow' }),
          typeof onToggle === 'function' ? h('button', {
            type: 'button', className: 'rb-btn rb-btn-icon', 'aria-expanded': true,
            'aria-label': t('kanban.doneHide'), title: t('kanban.doneHide'), onClick: onToggle,
          }, h(Glyph, { name: 'x', size: 12 })) : null),
        h('p', { className: 'rb-kb-hint' }, t(`kanban.hint.${id}`)),
        count === 0
          ? h('p', { className: 'rb-kb-empty' }, t('kanban.empty'))
          : id === 'done'
            ? h(DoneGroups, { groups: doneGroups ?? doneGroupsOf(cards), projectId, selectedId, cardProps: { busy, startingId, onOpen, onStart, onChat, forge: kanbanForge?.data, cardForge: kanbanForge }, t })
            : h('ul', { className: 'rb-kb-list' },
                pilotCards.map(card => h('li', { key: `pilot:${card.id}` },
                  h(PilotRunningCard, { card, selectedId, actions: pilotActions, forge: kanbanForge, openPanel: kanbanForge?.openPanel, t }))),
                cards.map(card => h('li', { key: card.task.id },
                  h(KanbanCard, { card, selected: selectedId === card.task.id, busy, startingId, onOpen, onStart, onChat, t, forge: kanbanForge?.data, cardForge: kanbanForge })))))
    }

    /**
     * "Needs your attention": blockers, each a button to its task (drawer); a
     * task waiting for human input also gets its badge, which opens its chat.
     */
    function KanbanAttention({ model, onOpen, onChat, t }) {
      const blockers = [...model.cards.values()].filter(card => card.task.status === 'blocked')
      if (blockers.length === 0) return null
      return h('section', { className: 'rb-kb-attn', 'aria-label': t('attention.title') },
        h('span', { className: 'rb-kb-attn-icon' }, h(Glyph, { name: 'alert', size: 14 })),
        h('strong', null, t('attention.title')),
        h('span', { className: 'rb-muted' }, t('kanban.attentionBlockers', { count: blockers.length })),
        h('span', { className: 'rb-row rb-wrap' }, blockers.map(card => {
          const task = card.task
          const id = task.id
          const title = String(task.title ?? '')
          const button = h('button', {
            key: id, type: 'button', className: 'rb-btn', title: t('attention.task', { id, title }),
            onClick: () => onOpen(id),
          }, id)
          const input = inputBadge({ task, onChat, t, key: `input:${id}` })
          return input === null ? button : h('span', { key: id, className: 'rb-row' }, button, input)
        })))
    }

    /**
     * Task detail drawer: blocker notice (AttentionContent for this task),
     * TaskCard (claim facts, Start, Release / Reopen, dependencies, criteria,
     * timeline, QA reports, review with Approve / Feedback, Give feedback) and,
     * once asked, the milestone feedback form.
     */
    function KanbanDrawer({ card, model, view, projectId, now, busy, handlers, feedback, notice, actionError, onClose, onFeedbackLinked, onChat, sessions = false, forge = null, t }) {
      const closeRef = useRef(null)
      const task = card.task
      useEffect(() => {
        if (typeof closeRef.current?.focus === 'function') closeRef.current.focus()
      }, [task.id])
      // Feedback destinations exclude dropped milestones; the card's own milestone is found among all.
      const milestones = usableMilestones(view)
      const milestone = validMilestones(view).find(item => item.id === card.milestoneId)
      const own = new Map([[task.id, model.index.get(task.id) ?? task]])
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
        h(AttentionContent, { index: own, t, onChat, inTask: true }),
        forge?.syncMode !== 'origin' ? null : h(ChangeRequestLink, { row: forgeRowFor(forge, 'task', task.id), sessionId: taskSessionOf(task), openPanel: handlers?.openChangeRequestPanel, t }),
        h(TaskCard, { task, milestoneId: card.milestoneId, index: model.index, now, disabled: busy, handlers, t, expanded: true }),
        feedback === null || milestone === undefined || projectId === null ? null : h(FeedbackInbox, {
          key: `kb-inbox:${projectId}:${milestone.id}`, projectId, milestone, milestones, index: model.index, t,
          baseBranch: view.project?.baseBranch, roadmapPath: view.project?.roadmapPath, stored: view.project?.roadmapSource === 'db',
          capture: { nonce: feedback.nonce, sourceTaskId: feedback.taskId }, onLinked: onFeedbackLinked, onChanged: () => {},
          sessions: sessions === true, openSession: handlers?.openSession,
        })))
    }

    /** Header: project picker, title, base, live status, progress by column, then the toolbar (children). */
    function KanbanHeader({ state, projects, model, onSelectProject, t, lead = null, children }) {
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
        lead,
        h('h2', { className: 'rb-kb-title', title: String(view?.title ?? '') }, String(view?.title ?? t('header.untitled'))),
        view === null ? null : view.project?.roadmapSource === 'db'
          ? h('span', { className: 'rb-mono rb-caption', 'data-roadmap-source': 'db' }, t('roadmapStore.source.db', { version: view.project.roadmapVersion ?? 0 }))
          : h('span', { className: 'rb-mono rb-caption', title: String(view.project?.baseCommit ?? '') },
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

    /** Move only the local horizontal scroller; scrollIntoView can move the shell too. */
    function jumpToColumn(scroller, id) {
      const column = scroller?.querySelector(`[data-kanban-column="${id}"]`)
      if (column === null || column === undefined) return
      column.focus({ preventScroll: true })
      scroller.scrollBy({ left: column.getBoundingClientRect().left - scroller.getBoundingClientRect().left - scroller.clientLeft })
    }

    /** Close an open toolbar popover on pointerdown outside both the popover and its button. */
    function useOutsidePointerDown(open, popRef, btnRef, onClose) {
      useEffect(() => {
        const doc = globalThis.document
        if (!open || typeof doc?.addEventListener !== 'function') return undefined
        const onDown = (event) => {
          const target = event?.target
          if (popRef.current?.contains?.(target) || btnRef.current?.contains?.(target)) return
          onClose()
        }
        doc.addEventListener('pointerdown', onDown, true)
        return () => doc.removeEventListener?.('pointerdown', onDown, true)
      }, [open])
    }

    /** Close a popover when focus leaves both it and its trigger (ignoring null or ancestor fallback). */
    function popoverBlurHandler(popRef, btnRef, onClose) {
      return (event) => {
        const next = event?.relatedTarget
        if (next === null || next === undefined) return
        if (popRef.current?.contains?.(next) || btnRef.current?.contains?.(next)) return
        if (popRef.current != null && next.contains?.(popRef.current)) return
        onClose()
      }
    }

    /** Filter popover markup (called, not mounted: no hooks of its own). */
    function kanbanFilterPopover({ id, popoverRef, chips, counts, activeFilters, onToggleChip, onOpenInbox, onClear, onKeyDown, onBlur, t }) {
      return h('div', {
        id, ref: popoverRef, className: 'rb-kb-pop', role: 'dialog', 'aria-label': t('kanban.filters'),
        onKeyDown, onBlur,
      },
      h('div', { className: 'rb-kb-chips', role: 'group', 'aria-label': t('kanban.milestones') },
        chips.map((chip) => {
          const pending = Number(counts?.[chip.id]?.pending ?? 0)
          return h('div', { key: chip.id, className: 'rb-kb-msrow' },
            h('button', {
              type: 'button', className: `rb-kb-chip ${chip.swatch}`, 'aria-pressed': !chip.hidden,
              title: `${chip.id}: ${chip.title}`,
              'aria-label': t('kanban.chipLabel', { id: chip.id, title: chip.title, done: chip.done, total: chip.total }),
              onClick: () => onToggleChip(chip.id),
            },
            h('span', { className: 'rb-kb-swatch', 'aria-hidden': 'true' }),
            h('span', null, chip.id),
            h('span', { className: 'rb-caption' }, `${chip.done}/${chip.total}`)),
            h('button', {
              type: 'button', className: `rb-btn rb-kb-inbox${pending > 0 ? ' rb-btn-primary' : ''}`,
              'data-kanban-inbox': chip.id,
              // The name contains the visible label and count (WCAG 2.5.3).
              'aria-label': t('kanban.inboxOpen', { id: chip.id, count: pending }),
              title: t('kanban.inboxOpen', { id: chip.id, count: pending }),
              onClick: () => onOpenInbox(chip.id),
            }, t('kanban.inboxCount', { count: pending })))
        })),
      activeFilters === 0 ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: onClear }, t('kanban.clearFilters')))
    }

    /** Settings popover markup (called, not mounted: SettingsForm owns the state). */
    function kanbanSettingsPopover({ id, popoverRef, view, busy, onClose, onSave, onAgents = null, skillsContent = null, syncContent = null, onKeyDown, onBlur, t }) {
      const formKey = `${view?.project?.projectId ?? ''}:${view?.project?.baseBranch ?? ''}:${view?.project?.roadmapPath ?? ''}:${view?.project?.verifyCommand ?? ''}`
      return h('div', {
        id, ref: popoverRef, className: 'rb-kb-pop rb-kb-settings-pop', role: 'dialog', 'aria-label': t('kanban.settings'),
        onKeyDown, onBlur,
      }, h(SettingsForm, {
        key: formKey, view, busy, onClose, onSave, onError: () => {}, t,
        extra: h(React.Fragment, null, typeof onAgents !== 'function' ? null : h('div', { className: 'rb-row' },
          h('div', null,
            h('div', { className: 'rb-label' }, t('kanban.subagents')),
            h('p', { className: 'rb-caption', style: { margin: '0' } }, t('settings.agentsHint'))),
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', 'data-settings-agents': '', onClick: () => { onClose?.(); onAgents() } }, t('settings.agentsManage'))), syncContent, skillsContent),
      }))
    }

    /**
     * The root-scoped main panel (no Session in scope): the project comes from
     * GET /projects, the last pick is remembered per browser, and each project
     * renders on its own project-keyed store.
     */
    function KanbanPanel({ openSession, t, requestedProject = null, requestedPilot = null, onManualProject, chat }) {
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
        focusOnMount: requestedProject !== null && requestedPilot === null, requestedPilot, chat })
    }
    /* ── Kanban model (M9.1) and its pilot milestone cards ──────────────── */

    /**
     * Everything the Kanban board renders from one BoardView. Removed tasks
     * are not on the board. Column `totals`, milestone `chips` and `total`
     * ignore the filters; `columns` and `shown` apply them. `progress` counts
     * done/all tasks of milestones that are not dropped.
     *
     * An active pilot (docs/superpowers/specs/2026-12-04-pilot-running-card-design.md)
     * takes its milestone's tasks out of every lane and becomes one entry of
     * `pilotCards`, listed first in Running and counted there as one. A done
     * pilot whose teardown kept something stays as a cleanup-only card while
     * its tasks show in their lanes.
     * `doneGroups` is `columns.done` grouped by milestone (M16, see doneGroupsOf).
     * @param {any} view
     * @param {{ query?: string, hidden?: Iterable<string>, pilotRuns?: any[] }} [filters]
     */
    function kanbanModel(view, { query = '', hidden = [], pilotRuns = [], forge = null } = {}) {
      const index = taskIndex(view)
      const hiddenSet = new Set(hidden)
      const needle = String(query ?? '').trim().toLowerCase()
      const columns = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, []]))
      const totals = Object.fromEntries(KANBAN_COLUMNS.map(id => [id, 0]))
      const chips = []
      const cards = new Map()
      const pilotCards = []
      let shown = 0
      let total = 0
      const progress = { done: 0, total: 0 }
      // The Host lists runs newest first: the first active run per milestone wins.
      const activeBy = new Map()
      const cleanupBy = new Map()
      const doneBy = new Map()
      for (const pilot of Array.isArray(pilotRuns) ? pilotRuns : []) {
        if (pilot === null || typeof pilot !== 'object' || typeof pilot.milestoneId !== 'string') continue
        if (!['done', 'aborted'].includes(pilot.phase)) {
          if (!activeBy.has(pilot.milestoneId)) activeBy.set(pilot.milestoneId, pilot)
        } else if (pilotCleanupPending(pilot) && !cleanupBy.has(pilot.milestoneId)) {
          cleanupBy.set(pilot.milestoneId, pilot)
        } else if (pilot.phase === 'done' && !doneBy.has(pilot.milestoneId)) {
          doneBy.set(pilot.milestoneId, pilot)
        }
      }
      // A dropped milestone has no chip; its in-flight tasks (anything not `dropped`) stay as cards.
      validMilestones(view).forEach((milestone, position) => {
        const dropped = milestone.dropped !== null && milestone.dropped !== undefined
        const tasks = (Array.isArray(milestone.tasks) ? milestone.tasks : [])
          .filter(task => task !== null && typeof task === 'object' && typeof task.id === 'string' && task.id !== '')
          .filter(task => !dropped || task.status !== 'dropped')
        const swatch = milestoneSwatch(position)
        const title = String(milestone.title ?? '')
        const active = dropped ? undefined : activeBy.get(milestone.id)
        const pilot = active ?? (dropped ? undefined : cleanupBy.get(milestone.id))
        const pilotCard = pilot === undefined ? null : {
          pilot, id: milestone.id, title, swatch, done: 0, total: tasks.length,
          // M17.2: the PR/MR row of this pilot, so its card can link it.
          changeRequest: (forge?.changeRequests ?? []).find(row => row.subject === 'pilot' && row.subjectId === pilot.id) ?? null,
          rows: [], matches: [], provisional: [], current: null, cleanupOnly: active === undefined,
        }
        const doneCount = tasks.filter(task => task.status === 'done').length
        const milestoneHidden = !dropped && hiddenSet.has(milestone.id)
        if (!dropped) {
          chips.push({ id: milestone.id, title, swatch, done: doneCount, total: tasks.length, hidden: milestoneHidden })
          progress.total += tasks.length
          progress.done += doneCount
        }
        for (const task of tasks) {
          const column = kanbanColumn(task, index)
          total += 1
          const card = {
            task, column, swatch, milestoneId: milestone.id, milestoneTitle: title,
            flags: {
              blocked: task.status === 'blocked',
              waiting: column === 'locked' ? waitingOn(task, index) : [],
              droppedDeps: (Array.isArray(task.depends) ? task.depends : []).filter(id => index.get(id)?.status === 'dropped'),
            },
          }
          cards.set(task.id, card)
          const matched = matchesQuery(task, needle)
          if (active !== undefined) {
            pilotCard.rows.push(card)
            if (!milestoneHidden && matched) {
              shown += 1
              if (needle !== '') pilotCard.matches.push(task.id)
            }
            continue
          }
          totals[column] += 1
          if (milestoneHidden || !matched) continue
          shown += 1
          columns[column].push(card)
        }
        if (pilotCard === null) return
        // The pilot marks a task done before the merge writes the roadmap; count either mark.
        const live = pilot.taskProgress ?? {}
        const merged = task => task.status === 'done'
        const unmerged = task => !merged(task) && live[task.id]?.done === true
        pilotCard.done = tasks.filter(task => merged(task) || unmerged(task)).length
        pilotCard.provisional = tasks.filter(unmerged).map(task => task.id)
        pilotCard.current = pilot.phase === 'implementing'
          ? pilotCard.rows.find(card => !merged(card.task) && !unmerged(card.task)) ?? null
          : null
        totals.running += 1
        if (!milestoneHidden && (pilotCard.cleanupOnly || needle === '' || pilotCard.matches.length > 0)) pilotCards.push(pilotCard)
      })
      // M17.2: a milestone whose pilot merged through a PR/MR shows its link on the Done group.
      const doneGroups = doneGroupsOf(columns.done, needle).map(group => {
        const pilot = doneBy.get(group.id)
        const changeRequest = pilot === undefined ? null
          : (forge?.changeRequests ?? []).find(row => row.subject === 'pilot' && row.subjectId === pilot.id && row.state === 'merged') ?? null
        return changeRequest === null ? group : { ...group, changeRequest, pilotSessionId: pilot.sessionId ?? null }
      })
      return { index, columns, totals, chips, cards, shown, total, progress, pilotCards, doneGroups }
    }
    /* ── Done column grouped by milestone (M16, docs/features/done-groups.md) ── */

    /** A group's collapsed choice, per project and milestone, in this browser (`'1'` = collapsed). */
    const DONE_GROUP_KEY = 'dsh-roadmap-board.done-group'
    /** Natural id order: M3.2 before M3.10. */
    const compareTaskIds = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true })
    /** List ids for aria-controls; a counter, so a full and a compact board never share one. */
    let doneGroupIds = 0

    /**
     * The Done column's cards (already filtered, roadmap order) grouped by
     * milestone. Newest-completed milestone first: the newest `updatedAtOf`
     * among its tasks (none counts as 0), a tie going to the later milestone.
     * Tasks inside a group are in id order; `matches` lists the ids a non-empty
     * search (`needle`, lower case) matched.
     */
    function doneGroupsOf(cards, needle = '') {
      const groups = new Map()
      for (const card of Array.isArray(cards) ? cards : []) {
        let group = groups.get(card.milestoneId)
        if (group === undefined) {
          group = { id: card.milestoneId, title: card.milestoneTitle, swatch: card.swatch, cards: [], latestAt: 0, matches: [], position: groups.size }
          groups.set(card.milestoneId, group)
        }
        group.cards.push(card)
        const at = updatedAtOf(card.task)
        if (typeof at === 'number' && at > group.latestAt) group.latestAt = at
        if (needle !== '' && matchesQuery(card.task, needle)) group.matches.push(card.task.id)
      }
      return [...groups.values()]
        .sort((a, b) => b.latestAt - a.latestAt || b.position - a.position)
        .map(({ position, ...group }) => ({
          ...group, count: group.cards.length,
          cards: [...group.cards].sort((x, y) => compareTaskIds(x.task.id, y.task.id)),
        }))
    }

    function readDoneGroupCollapsed(projectId, milestoneId) {
      try {
        return globalThis.localStorage?.getItem(`${DONE_GROUP_KEY}.${projectId ?? ''}.${milestoneId}`) === '1'
      } catch {
        return false
      }
    }

    function writeDoneGroupCollapsed(projectId, milestoneId, collapsed) {
      try {
        globalThis.localStorage?.setItem(`${DONE_GROUP_KEY}.${projectId ?? ''}.${milestoneId}`, collapsed ? '1' : '0')
      } catch {
        // Private mode or a full quota: the choice holds for this page only.
      }
    }

    /**
     * The Done column's open state. Collapsed by default; a search that matches
     * a done task shows it open, and its toggle then closes it for that query only.
     */
    function useDoneColumn(query, doneCount) {
      const [open, setOpen] = useState(false)
      const [closedFor, setClosedFor] = useState(null)
      const key = String(query ?? '').trim().toLowerCase()
      const searching = key !== '' && doneCount > 0
      return {
        collapsed: searching ? closedFor === key : !open,
        toggle: () => (searching ? setClosedFor(closedFor === key ? null : key) : setOpen(value => !value)),
      }
    }

    /** One milestone in Done: a header that toggles, then its done cards. */
    function DoneGroup({ group, projectId, selectedId, cardProps, t }) {
      const [stored, setStored] = useState(() => readDoneGroupCollapsed(projectId, group.id))
      // A search opens the group for its matches; closing it then holds only for that same set.
      const [closedFor, setClosedFor] = useState(null)
      const [listId] = useState(() => `rb-kb-done-${++doneGroupIds}`)
      const matchKey = group.matches.join(',')
      const searching = group.matches.length > 0
      const open = searching ? closedFor !== matchKey : !stored
      const toggle = () => {
        if (searching) {
          setClosedFor(closedFor === matchKey ? null : matchKey)
          return
        }
        writeDoneGroupCollapsed(projectId, group.id, !stored)
        setStored(!stored)
      }
      const name = t(group.count === 1 ? 'kanban.doneGroup.labelOne' : 'kanban.doneGroup.label', { id: group.id, title: group.title, count: group.count })
      return h('section', { className: `rb-kb-done-group ${group.swatch}`, 'data-done-group': group.id, 'aria-label': name },
        h('button', {
          type: 'button', className: 'rb-kb-done-head', 'aria-expanded': open, 'aria-controls': open ? listId : undefined,
          'aria-label': name, title: t('kanban.doneGroup.toggle', { id: group.id }), onClick: toggle,
        },
        h(Glyph, { name: open ? 'chevronDown' : 'chevron', size: 12 }),
        h('span', { className: 'rb-kb-tag' }, group.id),
        h('span', { className: 'rb-kb-done-title', title: group.title }, group.title),
        h('span', { className: 'rb-kb-count' }, String(group.count))),
        group.changeRequest === null || group.changeRequest === undefined ? null
          : h(ChangeRequestLink, { row: group.changeRequest, sessionId: group.pilotSessionId ?? null, compact: true, openPanel: cardProps?.cardForge?.openPanel, t }),
        !open ? null : h('ul', { id: listId, className: 'rb-kb-list rb-kb-done-list' }, group.cards.map(card => h('li', {
          key: card.task.id, className: group.matches.includes(card.task.id) ? 'rb-kb-done-match' : undefined,
        }, h(KanbanCard, { ...cardProps, card, selected: selectedId === card.task.id, t })))))
    }

    /** The open Done column's body: one group per milestone. */
    function DoneGroups({ groups, projectId, selectedId, cardProps, t }) {
      return h('div', { className: 'rb-kb-done-groups' }, groups.map(group => h(DoneGroup, {
        key: `${projectId ?? ''}:${group.id}`, group, projectId, selectedId, cardProps, t,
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
    function TaskChatPane({ task, chat, openSession, compact = false, onClose, t, project = null, integrating = null, onApprove, disabled = false, onOpenTask, qa,
      forge = null, onForgeOpen = null, onForgeMerge = null, onForgeRetry = null, onOpenPanel = null }) {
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
        (forge?.syncMode === 'origin' || forge?.unresolved === true) && reviewable ? h(ForgeTaskReview, {
          task, project, data: forge, row: forgeRowFor(forge, 'task', id), busy: disabled === true || running, t, openPanel: onOpenPanel,
          onChange: (action, body) => (action === 'open' ? onForgeOpen : action === 'merge' ? onForgeMerge : onForgeRetry)?.(task, body),
        }) : null,
        forge?.syncMode === 'origin' || forge?.unresolved === true || !reviewable || showConfirm ? null : h('button', {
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
        ...confirming, mode: 'approve', busy: approveLocked, qa, t,
        onConfirm: () => {
          if (!approveLocked) approve({ confirmation: confirming.task.integrationToken })
        },
        onCancel: cancelConfirm,
      })),
      task === null || task === undefined ? null : h('div', { className: 'rb-kb-chatintegrate' },
        h(IntegrationStatus, { task, integrating: integrating ?? null, t }),
        h(ErrorLine, { error: approveError, t }),
        approveNotice === null ? null : h('p', { className: 'rb-notice rb-notice-ok', role: 'status' }, approveNotice),
        reviewable && ownBranch && !running && !showConfirm && needsSyncedBranchFetch(task)
          ? h('p', { className: 'rb-caption', 'data-synced-branch': task.target.branch }, t('integrate.syncedBranchHint', { branch: task.target.branch }))
          : null,
        // After a failed merge the pane retries Approve & Merge only; approving without
        // merging stays in the task details, which this opens.
        reviewable && ownBranch && !running && !showConfirm && canApproveWithoutMerge(task)
          ? h('div', { className: 'rb-row rb-wrap' },
            h('span', { className: 'rb-caption' }, t('chat.approveElsewhere')),
            typeof onOpenTask !== 'function' ? null : h('button', { type: 'button', className: 'rb-btn', onClick: () => onOpenTask(task.id) }, t('chat.openTaskDetails')))
          : null),
      body)
    }
    /* ── shared Kanban board (moved out of 630 so both stay small) ───────── */


    function KanbanBoard({ store, projects, onSelectProject, onRefreshProjects, openSession, t,
      compact = false, onOpenFull, requestedPilot = null, sessionStore, sessionId, focusOnMount = false, chat }) {
      const state = useBoard(store), projectId = state.projectId, view = state.view
      const viewProject = view !== null && view?.project?.projectId === projectId ? projectId : null
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState(null)
      const [actionError, setActionError] = useState(null)
      const [now, setNow] = useState(() => Date.now())
      const [capabilities, setCapabilities] = useState(() => CAPABILITIES ?? { start: false })
      const [startingId, setStartingId] = useState(null)
      const pilotData = usePilots(viewProject)
      const forge = useForgeSync(view)
      const [pilotPanel, setPilotPanel] = useState(() => requestedPilot === null ? null : { projectId, selectedPilotId: requestedPilot.id ?? null, openStart: false })
      const handledPilotRequest = useRef(null)
      const pilotOpen = pilotPanel !== null && pilotPanel.projectId === projectId
      const waitingPilots = pilotData.pilots.filter(pilotNeedsAttention), pilotAttention = waitingPilots.length
      const pilotButtonRef = useRef(null)
      const showPilot = (selectedPilotId = null, openStart = false) => {
        // One side pane at a time: the task drawer, inbox and chat are absolute
        // panes and would otherwise sit over the pilot drawer.
        setSelectedId(null)
        setFeedback(null)
        setMilestoneInbox(null)
        if (chatReturn.current !== null) { chatReturn.current.focus = false; setChatId(null) }
        setPilotPanel({ projectId, selectedPilotId, openStart })
      }
      const closePilot = () => { setPilotPanel(null); pilotButtonRef.current?.focus?.() }
      // The full board resolves its project a beat after mounting; honour the
      // attention jump once the project is known, and once per request.
      useEffect(() => {
        if (requestedPilot === null || projectId === null) return
        if (handledPilotRequest.current === requestedPilot.nonce) return
        handledPilotRequest.current = requestedPilot.nonce
        setPilotPanel({ projectId, selectedPilotId: requestedPilot.id ?? null, openStart: false })
      }, [requestedPilot, projectId])
      const [query, setQuery] = useState('')
      const [hidden, setHidden] = useState([])
      const [selectedId, setSelectedId] = useState(null)
      // Give feedback from the drawer: `{ taskId, milestoneId, nonce }` opens that milestone's capture form.
      const [feedback, setFeedback] = useState(null)
      const [milestoneInbox, setMilestoneInbox] = useState(null)
      const [, setFeedbackCountsTick] = useState(0)
      const startRun = useRef({ cancelled: false })
      const rootRef = useRef(null)
      const scrollerRef = useRef(null)
      const searchRef = useRef(null)
      const returnFocus = useRef(null)
      const keys = useRef({ selected: null, close: () => {} })
      // The task whose chat pane is open; the drawer selection, filters and scroll survive it.
      const [chatId, setChatId] = useState(null)
      const chatReturn = useRef(null)
      // Toolbar: Search reveals its field, Filter opens milestone chips + inbox triggers, Settings opens SettingsForm.
      const [searchOpen, setSearchOpen] = useState(false)
      const [filterOpen, setFilterOpen] = useState(false)
      const [settingsProjectId, setSettingsProjectId] = useState(null)
      const settingsOpen = projectId !== null && settingsProjectId === projectId
      const [toolIds] = useState(() => {
        toolbarIds += 1
        return { search: `rb-kb-search-${toolbarIds}`, filter: `rb-kb-filter-${toolbarIds}`, settings: `rb-kb-settings-${toolbarIds}` }
      })
      const searchButtonRef = useRef(null)
      const filterButtonRef = useRef(null)
      const popoverRef = useRef(null)
      const settingsButtonRef = useRef(null)
      const settingsPopRef = useRef(null)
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
      const closeSettings = (restore) => {
        setSettingsProjectId(null)
        if (restore) settingsButtonRef.current?.focus?.()
      }
      useOutsidePointerDown(filterOpen, popoverRef, filterButtonRef, () => setFilterOpen(false))
      useOutsidePointerDown(settingsOpen, settingsPopRef, settingsButtonRef, () => setSettingsProjectId(null))
      const refreshFeedbackCounts = useCallback(() => {
        if (projectId === null) return
        loadFeedbackCounts(projectId).then(() => setFeedbackCountsTick(value => value + 1), () => {})
      }, [projectId])
      useEffect(() => {
        if (filterOpen && projectId !== null) refreshFeedbackCounts()
      }, [filterOpen, projectId, refreshFeedbackCounts])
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
        settingsButtonRef.current?.focus?.()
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
      const pilotForge = forgePilot(forge, perform)
      const open = useCallback((id) => {
        const active = globalThis.document?.activeElement
        returnFocus.current = { id, opener: active !== null && typeof active === 'object' ? active : null }
        // A card clicked while a chat is open closes the chat (scroll restores) and opens its drawer instead.
        if (chatReturn.current !== null) {
          chatReturn.current.focus = false
          setChatId(null)
        }
        setMilestoneInbox(null)
        setFeedback(current => (current !== null && current.taskId !== id ? null : current))
        setSelectedId(id)
      }, [])
      const close = useCallback(() => {
        setSelectedId(null)
        setFeedback(null)
      }, [])
      const closeMilestoneInbox = useCallback(() => {
        setMilestoneInbox(null)
        filterButtonRef.current?.focus?.()
      }, [])
      const openMilestoneInbox = (milestoneId) => {
        setFilterOpen(false)
        setSettingsProjectId(null)
        setSelectedId(null)
        setFeedback(null)
        if (chatReturn.current !== null) {
          chatReturn.current.focus = false
          setChatId(null)
        }
        setMilestoneInbox({ projectId, milestoneId })
      }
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
      const activeInboxId = projectId !== null && milestoneInbox?.projectId === projectId ? milestoneInbox.milestoneId : null
      useEffect(() => {
        keys.current = chatId !== null
          ? { selected: chatId, close: closeChat, chat: true }
          : selectedId !== null
            ? { selected: selectedId, close }
            : { selected: activeInboxId, close: closeMilestoneInbox }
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
          // A card inside a collapsed column or a closed pilot card is hidden; focus its opener instead.
          const card = [...(root?.querySelectorAll?.('[data-kanban-task]') ?? [])]
            .find(element => element.getAttribute('data-kanban-task') === id && element.getClientRects?.().length > 0)
          const target = card ?? (opener?.isConnected === true && opener !== globalThis.document?.body ? opener : root)
          target?.focus?.()
        } catch {
          // Focus is a convenience.
        }
      }, [selectedId])

      const forgeData = forge.ready === true ? forge.data : null
      const model = kanbanModel(view, { query, hidden, pilotRuns: pilotData.pilots, forge: forgeData })
      const done = useDoneColumn(query, model.columns.done.length)
      const pilotActions = usePilotCardActions({ pilots: pilotData.pilots, compact, projectId, onOpenFull, showPilot, openSession, openTask: open, refresh: pilotData.refresh, setNotice, setActionError, t, forge: pilotForge })
      const selected = selectedId === null ? undefined : model.cards.get(selectedId)
      // A task that left the roadmap closes its drawer for good (it does not pop back if it returns).
      const selectionGone = selectedId !== null && view !== null && selected === undefined
      useEffect(() => {
        if (selectionGone) close()
      }, [selectionGone])
      const masterOpen = chatId === MASTER_CHAT
      const chatTask = chatId === null || masterOpen ? undefined : model.index.get(chatId)
      const chatGone = chatId !== null && !masterOpen && view !== null && chatTask === undefined
      useEffect(() => {
        if (chatGone) closeChat()
      }, [chatGone])
      const chatOpen = view !== null && (chatTask !== undefined || masterOpen)
      const activeQaTask = chatOpen
        ? (chatTask?.status === 'review' ? chatTask : null)
        : (selected?.task ?? null)
      const qaRefreshKey = activeQaTask !== null
        ? `${activeQaTask.status}:${activeQaTask.lastSummary ?? ''}:${updatedAtOf(activeQaTask) ?? ''}`
        : ''
      const qaReports = useTaskQaReports(viewProject, activeQaTask?.id ?? null, qaRefreshKey)
      const onboarding = useOnboarding({ store, projectId, view, chatId, openChat, compact })
      // The picker follows the projects the Host knows.
      useEffect(() => {
        if (projectId !== null) onRefreshProjects?.()
      }, [projectId])
      const { handlers, begin } = taskHandlers({
        store, projectId, view, perform, t, setNotice, setActionError, openSession, capabilities,
        startingId, setStartingId, startRun, qaReports,
        openFeedback: (milestoneId, taskId) => setFeedback({ milestoneId, taskId: taskId ?? null, nonce: ++captureRequests }),
        forge, forgePanel: (session, url) => forgePanelPort?.(session, url),
      })
      if (compact && begin !== null) {
        const scope = claimScope(sessionStore, store, sessionId)
        if (scope.allowed) {
          handlers.ownTaskId = scope.ownTaskId
          handlers.claimHere = id => { begin(id, { mode: 'current', sessionId }).catch(() => {}) }
        }
      }
      // Manual Reload re-reads the board and the projects the Host knows.
      const reload = () => perform(() => { onRefreshProjects?.(); return reloadProject(store, projectId) }).catch(() => {})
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
          settingsButtonRef.current?.focus?.()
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
        h(AgentsPanel, { projectId, t, embedded: true, onDraftChange: onAgentsDraft, agentsRevision: view?.agentsRevision })))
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
      const onSettingsKey = (event) => {
        if (event?.key !== 'Escape' || !settingsOpen) return
        event.preventDefault?.()
        event.stopPropagation?.()
        closeSettings(true)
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
      const onFilterBlur = (event) => {
        const next = event?.relatedTarget
        if (next === null || next === undefined) return
        if (popoverRef.current?.contains?.(next) || filterButtonRef.current?.contains?.(next)) return
        if (popoverRef.current != null && next.contains?.(popoverRef.current)) return
        setFilterOpen(false)
      }
      const onSettingsBlur = popoverBlurHandler(settingsPopRef, settingsButtonRef, () => setSettingsProjectId(null))
      const feedbackCounts = projectId === null ? undefined : FEEDBACK_COUNTS.get(projectId)
      const pilotTrigger = projectId === null ? null : PilotToolbar({
        compact, pilotOpen, pilotStartOpen: pilotPanel?.openStart === true, pilotAttention, pilotButtonRef, showPilot, closePilot, onOpenFull, projectId, t,
      })
      const tools = h('div', { className: 'rb-kb-tools' },
         compact ? null : h(RoadmapCreateTools, { store, projectId, view, t, fallbackRequest: onboarding.editorRequest }),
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
          onClick: () => {
            setSettingsProjectId(null)
            setFilterOpen(value => !value)
          },
        }, h(Glyph, { name: 'filter', size: 16 }),
        activeFilters === 0 ? null : h('span', { className: 'rb-kb-badge', 'aria-hidden': 'true' }, String(activeFilters))),
        view === null || !filterOpen ? null : kanbanFilterPopover({
          id: toolIds.filter, popoverRef, chips: model.chips, counts: feedbackCounts, activeFilters,
          onToggleChip: id => setHidden(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id])),
          onOpenInbox: openMilestoneInbox, onClear: clearInPopover, onKeyDown: onFilterKey, onBlur: onFilterBlur, t,
        }),
        h('button', {
          // Busy keeps it focusable (aria-disabled, not disabled) so focus is not dropped and Reloading… is announced.
          type: 'button', className: 'rb-btn rb-kb-tool', disabled: projectId === null, 'aria-busy': busy,
          'aria-disabled': busy ? 'true' : undefined,
          'aria-label': reloadName, title: reloadName, onClick: () => { if (!busy) reload() },
        }, h('span', { className: busy ? 'rb-kb-toolglyph rb-kb-spin' : 'rb-kb-toolglyph', 'aria-hidden': 'true' },
          h(Glyph, { name: 'refresh', size: 16 }))),
        h('button', {
          type: 'button', ref: settingsButtonRef, className: `rb-btn rb-kb-tool${settingsOpen ? ' rb-kb-tool-active' : ''}`,
          disabled: projectId === null, 'aria-label': t('kanban.settings'), title: t('kanban.settings'),
          'aria-expanded': settingsOpen, 'aria-haspopup': 'dialog', 'aria-controls': settingsOpen ? toolIds.settings : undefined,
          onKeyDown: onSettingsKey, onBlur: onSettingsBlur,
          onClick: () => {
            setFilterOpen(false)
            setSettingsProjectId(current => (current === projectId ? null : projectId))
          },
        }, h(Glyph, { name: 'settings', size: 16 })),
        !settingsOpen ? null : kanbanSettingsPopover({
          id: toolIds.settings, popoverRef: settingsPopRef, view, busy,
          onClose: () => closeSettings(true),
           onSave: patch => perform(() => saveSettings(store, projectId, patch)),
           onAgents: () => setAgentsProjectId(projectId),
           syncContent: h(ForgeSyncSettings, { view, data: forge.data, busy, onSave: saveSettings.bind(null, store), t }),
           skillsContent: h(PilotSkillsSettings, {
             projectId, skills: pilotData.skills, refresh: pilotData.refresh, store, busy,
             configVersion: view?.project?.configVersion ?? 1, loadError: pilotData.skillsError, onRetry: pilotData.refresh,
             roundCap: view?.project?.pilotConfig?.maxGoalRounds ?? null, t,
           }),
          onKeyDown: onSettingsKey, onBlur: onSettingsBlur, t,
        }),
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
        h(KanbanHeader, { state, projects, model, onSelectProject, t, lead: pilotTrigger }, tools),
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
        PilotAttention({ pilots: waitingPilots, error: pilotData.error, onRetry: pilotData.refresh,
          onOpen: compact ? id => onOpenFull?.(projectId, id) : showPilot, t }),
        view === null ? null : h(KanbanAttention, { model, onOpen: open, onChat: openChat, t }))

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

      // Columns and the milestone jumps, so the pilot drawer can sit beside them.
      const mainContent = h('div', { className: 'rb-kb-mainboard' },
          !compact || model.chips.length + model.total === 0 || noResults ? null : h('div', { className: 'rb-kb-jumps', role: 'group', 'aria-label': t('kanban.jumpColumns') },
            KANBAN_COLUMNS.map(id => {
              const name = t(`kanban.column.${id}`)
              const count = model.columns[id].length + (id === 'running' ? model.pilotCards.length : 0)
              return h('button', {
                key: id, type: 'button', className: `rb-btn rb-kb-jump rb-kb-c-${id}`, 'data-kanban-jump': id,
                'aria-label': t('kanban.columnLabel', { name, count }), onClick: () => jumpToColumn(scrollerRef.current, id),
              }, h(Glyph, { name: COLUMN_GLYPH[id], size: 12 }), h('span', null, name), h('span', { className: 'rb-kb-count' }, count))
            })),
          model.chips.length + model.total === 0
            ? h(BlankBoard, { ...onboarding, t })
            : noResults
              ? h('p', { className: 'rb-notice rb-kb-notice rb-kb-noresults' }, h('span', null, t('kanban.noResults')), clearButton())
              : h('div', { className: 'rb-kb-board', ref: scrollerRef }, KANBAN_COLUMNS.map(id => h(KanbanColumn, {
                key: id, id, cards: model.columns[id], t, busy, startingId, selectedId, compact,
                pilotCards: id === 'running' ? model.pilotCards : [], pilotActions, doneGroups: model.doneGroups, projectId, kanbanForge: pilotForge,
                collapsed: id === 'done' && done.collapsed,
                onToggle: id === 'done' ? done.toggle : undefined,
                onOpen: open,
                onStart: typeof handlers.start === 'function' ? handlers.start : undefined,
                onChat: openChat,
              }))),
      )
      const inboxMilestone = activeInboxId === null ? undefined : validMilestones(view).find(item => item.id === activeInboxId)
      const inboxChip = activeInboxId === null ? undefined : model.chips.find(chip => chip.id === activeInboxId)
      // The full board reserves its header beside an open drawer (see .rb-kb-draweropen).
      if (!compact && (selected !== undefined || inboxMilestone !== undefined) && !chatOpen) rootProps.className += ' rb-kb-draweropen'
      return h('div', rootProps,
        header, agentsDialog,
        selected !== undefined ? null : h(ErrorLine, { error: actionError, t }),
        selected !== undefined || notice === null ? null : h('p', { className: 'rb-notice rb-notice-ok rb-kb-notice', role: 'status' }, notice),
        state.streamError === null ? null : h('p', { className: 'rb-notice rb-kb-notice', role: 'status' },
          state.reconnectDelayMs === null ? t('connection.reconnecting')
            : `${t('connection.reconnecting')} ${Math.round(state.reconnectDelayMs / 1000)}s`),
        h(ErrorsBlock, { errors: onboarding.errors, t }),
        // One wrapper for both states: remounting mainContent would reset a collapsed
        // pilot group and the columns' scroll whenever the pilot drawer opens or closes.
        h('div', { className: pilotOpen && projectId !== null ? 'rb-kb-pilotwrap' : 'rb-kb-nowrap' },
          mainContent,
          pilotOpen && projectId !== null ? h(PilotBoardSection, {
             key: projectId, view, projectId, store, compact, t, openChat, openSession, pilotData: { ...pilotData, forge: pilotForge },
             selectedPilotId: pilotPanel.selectedPilotId, onSelectPilot: showPilot,
             onOpenStart: () => showPilot(pilotPanel.selectedPilotId, true),
             openStart: pilotPanel.openStart, onCloseStart: () => showPilot(pilotPanel.selectedPilotId),
             onOpenSettings: () => { setSettingsProjectId(projectId); settingsButtonRef.current?.focus?.() },
             onClose: closePilot,
          }) : null),
        h(DroppedGroup, { milestones: droppedMilestones(view), t }),
        selected === undefined || chatOpen ? null : h(KanbanDrawer, {
          key: `drawer:${selected.task.id}`, card: selected, model, view, projectId, now, busy, handlers, t, forge: handlers.forge,
          feedback: feedback !== null && feedback.taskId === selected.task.id ? feedback : null,
          notice, actionError, onClose: close, onChat: openChat, sessions: capabilities?.start === true,
          onFeedbackLinked: () => { reloadProject(store, projectId).catch(() => {}) },
        }),
        selected !== undefined || chatOpen || inboxMilestone === undefined || projectId === null ? null : h(KanbanMilestoneInboxDrawer, {
          key: `ms-inbox:${projectId}:${inboxMilestone.id}`, milestone: inboxMilestone,
          swatch: inboxChip?.swatch ?? 'rb-kb-m0', model, view, projectId,
          openSession: handlers?.openSession, sessions: capabilities?.start === true,
          onClose: closeMilestoneInbox,
          onFeedbackLinked: () => { reloadProject(store, projectId).catch(() => {}) },
          onFeedbackChanged: refreshFeedbackCounts, t,
        }),
        chatOpen && masterOpen ? h(MasterPane, { key: `master:${projectId}`, projectId, projectName: String(view?.project?.repoName || projectId), chat, openSession, compact, onClose: closeChat, t, version: view }) : null,
        chatOpen && !masterOpen ? h(TaskChatPane, {
          key: `chat:${chatTask.id}`, task: chatTask, chat, openSession, compact, onClose: closeChat, t,
          project: handlers.project, integrating: handlers.integrating, onApprove: handlers.approve, disabled: busy,
          qa: handlers.qaReports, forge: handlers.forge, onOpenPanel: handlers.openChangeRequestPanel,
          onForgeOpen: handlers.openChangeRequest, onForgeMerge: handlers.mergeChangeRequest, onForgeRetry: handlers.retryChangeRequest,
          // Approve without merging lives in the drawer: open it as a card click does (closes the chat).
          onOpenTask: open,
        }) : null)
    }
    /* ── project agents (spec 2026-11-28-agent-directory §3; M12.4 stored definitions) ── */

    const agentsPath = (projectId, suffix = '') => `/projects/${encodeURIComponent(projectId)}/agents${suffix}`

    /** GET /projects/:id/agents: `{ version, agents, invalid, syncStatus }`. */
    async function loadAgents(projectId) {
      const payload = await request(agentsPath(projectId))
      return {
        version: Number.isInteger(payload?.version) ? payload.version : 0,
        agents: Array.isArray(payload?.agents) ? payload.agents : [],
        invalid: Array.isArray(payload?.invalid) ? payload.invalid : [],
        syncStatus: typeof payload?.syncStatus === 'string' ? payload.syncStatus : null,
      }
    }

    /** POST a new agent or PUT an edit at the directory version the human read; answers the saved agent. */
    async function saveAgent(projectId, draft, baseVersion) {
      const payload = draft.isNew === true
        ? await request(agentsPath(projectId), { method: 'POST', body: { name: draft.name, description: draft.description, body: draft.body, baseVersion } })
        : await request(agentsPath(projectId, `/${encodeURIComponent(draft.name)}`), { method: 'PUT', body: { description: draft.description, body: draft.body, baseVersion } })
      return payload?.agent ?? null
    }

    /** POST /projects/:id/agents/:name/remove at the directory version the human saw. */
    function removeAgentRequest(projectId, name, baseVersion) {
      return request(agentsPath(projectId, `/${encodeURIComponent(name)}/remove`), { method: 'POST', body: { baseVersion } })
    }

    /** POST /projects/:id/agents/import (`{ baseVersion, mode }`) or /export (`{ force }`). */
    function syncAgentsRequest(projectId, action, body) {
      return request(agentsPath(projectId, `/${action}`), { method: 'POST', body })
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
      const isNew = draft.isNew === true
      const title = isNew ? t('agents.form.newTitle') : t('agents.form.editTitle', { name: draft.name })
      const submit = (event) => {
        event?.preventDefault?.()
        onSave({ name: name.trim(), description, body, isNew, version: draft.version })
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
      // An invalid file is not a stored agent: fix it on disk, then import it.
      const locked = busy === true || status === 'invalid'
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

    const NEW_DRAFT = Object.freeze({ name: '', description: '', body: '', isNew: true })

    /**
     * Explicit sync with `.agent/agents` (M12.4): status, Import (merge) and
     * Export; an export refused for outside edits offers Overwrite.
     */
    function AgentSync({ syncStatus, busy, notice, conflict, t, onImport, onExport }) {
      const status = ['synced', 'unsynced', 'no-worktree'].includes(syncStatus) ? syncStatus : null
      const noTree = status === 'no-worktree'
      return h('div', { className: 'rb-agent-sync' },
        h('div', { className: 'rb-row rb-wrap' },
          h('h4', { className: 'rb-section-title' }, t('agents.sync.title')),
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy === true || noTree, onClick: onImport }, t('agents.sync.import')),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy === true || noTree, onClick: () => onExport(false) }, t('agents.sync.export'))),
        status === null ? null : h('p', { className: 'rb-caption', 'data-sync-status': status }, t(`agents.sync.${status}`)),
        notice === null ? null : h('p', { className: 'rb-notice', role: 'status' }, notice),
        conflict === null ? null : h('div', { className: 'rb-row rb-wrap', role: 'alert' },
          h('p', { className: 'rb-notice rb-notice-error' }, t('agents.sync.conflict', { files: conflict.join(', ') })),
          h('button', { type: 'button', className: 'rb-btn rb-btn-danger', disabled: busy === true, onClick: () => onExport(true) }, t('agents.sync.force'))))
    }

    /**
     * The project-level agents section. Collapsed by default; opening it loads
     * the agents and live models, and it re-reads them whenever the board's
     * `agentsRevision` moves (another tab or the Master changed them, M12.4).
     * `initial` seeds state (tests and snapshots).
     * @param {{ projectId: string|null, t: Function, agentsRevision?: number, initial?: { open?: boolean, agents?: any[], version?: number, syncStatus?: string, models?: any, draft?: any } }} props
     */
    function AgentsPanel({ projectId, t, initial, embedded = false, onDraftChange, agentsRevision }) {
      const [open, setOpen] = useState(() => embedded || initial?.open === true)
      const [agents, setAgents] = useState(() => initial?.agents ?? null)
      // The stored directory version every write sends as baseVersion (0 before the first write).
      const [version, setVersion] = useState(() => initial?.version ?? 0)
      const [syncStatus, setSyncStatus] = useState(() => initial?.syncStatus ?? null)
      const [syncNotice, setSyncNotice] = useState(null)
      const [fileConflict, setFileConflict] = useState(null)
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
          loadAgents(projectId).then(latest((directory) => {
            setAgents(directory.agents)
            setVersion(directory.version)
            setSyncStatus(directory.syncStatus)
          }), latest(failure => {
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
      // A change made elsewhere (another tab, the Master, a sync) moves agentsRevision on the stream.
      const seenRevision = useRef(agentsRevision)
      useEffect(() => {
        if (seenRevision.current === agentsRevision) return
        seenRevision.current = agentsRevision
        if (open) void refresh()
      }, [agentsRevision, open, refresh])

      /** One request at a time; a stale save reloads the form with the stored agent as it is now. */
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
            const latest = Array.isArray(failure?.details?.agents) ? failure.details.agents : null
            if (failure?.code === 'agent-conflict' && latest !== null) {
              setAgents(latest)
              if (Number.isInteger(failure.details.version)) setVersion(failure.details.version)
              const current = draft !== null && draft.isNew !== true ? latest.find(agent => agent.name === draft.name) : undefined
              if (current !== undefined) setDraft({ name: current.name, description: current.description, body: current.body, isNew: false, version: failure.details.version })
              // A new agent keeps its text; it now sees the current agents, so a retry is checked against them.
              else if (draft !== null && draft.isNew === true && Number.isInteger(failure.details.version)) setDraft({ ...draft, version: failure.details.version })
            }
            // The list is stale: show the agents as they are now, so a retry uses the current version.
            if (failure?.code === 'agent-conflict' || failure?.code === 'agent-not-found') {
              setConfirming(null)
              void refresh()
            }
            throw failure
          },
        )
      }
      // Edits, creates and removes send the version their form or confirmation was opened at, never the
      // latest one a stream refresh loaded: a change made meanwhile elsewhere must answer 409, not be overwritten.
      const save = (next) => run(() => saveAgent(projectId, next, Number.isInteger(next.version) ? next.version : version)).then(() => {
        setDraft(null)
        return refresh()
      }).catch(() => {})
      const remove = (agent) => run(() => removeAgentRequest(projectId, agent.name, confirming?.name === agent.name ? confirming.version : version)).then((answer) => {
        setConfirming(null)
        setSyncNotice(typeof answer?.warning === 'string' ? answer.warning : null)
        return refresh()
      }).catch(() => {})
      const importFiles = () => {
        setSyncNotice(null)
        setFileConflict(null)
        return run(() => syncAgentsRequest(projectId, 'import', { baseVersion: version, mode: 'merge' })).then((answer) => {
          const counts = answer?.counts ?? {}
          setSyncNotice(t('agents.sync.imported', { added: counts.added ?? 0, updated: counts.updated ?? 0, kept: counts.kept ?? 0 }) + (answer?.warning ? ` ${answer.warning}` : ''))
          return refresh()
        }).catch(() => {})
      }
      const exportFiles = (force) => {
        setSyncNotice(null)
        setFileConflict(null)
        return run(() => syncAgentsRequest(projectId, 'export', force ? { force: true } : {})).then((answer) => {
          const count = Array.isArray(answer?.written) ? answer.written.length : 0
          setSyncNotice(t('agents.sync.exported', { count }) + (answer?.warning ? ` ${answer.warning}` : ''))
          return refresh()
        }).catch((failure) => {
          if (failure?.code === 'agent-file-conflict' && Array.isArray(failure?.details?.files)) setFileConflict(failure.details.files.map(file => String(file.path ?? file.name)))
        })
      }

      const changeModel = (agent, selection) => {
        setModelSaving(true)
        return run(() => setAgentModel(projectId, agent.name, selection), refresh).catch(failure => {
          // The route may have retired after the catalog loaded. Keep the error and refresh.
          if (failure?.code === 'model-unavailable') return refresh()
        }).finally(() => setModelSaving(false))
      }

      const list = Array.isArray(agents) ? agents : []
      const rows = list.map(agent => h(AgentDirRow, {
        key: agent.name, agent, t, busy, confirming: confirming?.name === agent.name,
        onEdit: () => setDraft({ name: agent.name, description: agent.description, body: agent.body, isNew: false, version }),
        onAskRemove: () => setConfirming({ name: agent.name, version }),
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
          open ? h('button', { type: 'button', className: 'rb-btn', disabled: busy || draft !== null, onClick: () => setDraft({ ...NEW_DRAFT, version }) }, t('agents.new')) : null),
        open ? h('p', { className: 'rb-caption' }, t('agents.hint')) : null,
        h('div', { className: 'rb-caption', role: 'status', 'aria-atomic': 'true' },
          !open ? '' : modelSaving ? t('agents.model.saving') : modelsLoading ? t('agents.model.loading') : ''),
        open ? h(AgentError, { error, t }) : null,
        open ? h(AgentError, { error: modelsError, t }) : null,
        open && draft !== null
          ? h(AgentForm, { key: draft.isNew === true ? 'new' : `${draft.name}@${draft.version ?? ''}`, draft, busy, t, onCancel: () => { setDraft(null); setError(null) }, onSave: save })
          : null,
        !open ? null
          : agents === null ? h('p', { className: 'rb-notice', role: 'status' }, t('agents.loading'))
            : [
                h('ul', { key: 'dir', className: 'rb-agent-dir', 'aria-label': t('agents.title') },
                  h(MasterModelRow, { key: 'master', projectId, models, t }), rows),
                list.length === 0 ? h('p', { key: 'empty', className: 'rb-notice' }, t('agents.empty')) : null,
              ],
        open ? h(AgentSync, { key: `sync:${projectId}`, syncStatus, busy, notice: syncNotice, conflict: fileConflict, t, onImport: importFiles, onExport: exportFiles }) : null,
        open ? h(AgentLinks, { key: `links:${projectId}`, projectId, t }) : null)
    }
    /* ── QA reports (M5.1) ────────────────────────────────────────────────── */

    const emptyQaReports = (projectId = null) => ({ projectId, list: [], loaded: false, loadError: null, evidence: new Map() })
    const emptyTaskQaReports = (projectId = null, taskId = null) => ({
      projectId, taskId, list: [], branchHead: null, loaded: false, loading: false, loadError: null, evidence: new Map(),
    })

    /** Shared on-demand evidence reader for project-wide and task-scoped QA stores. */
    function createEvidenceLoader(base, state, publish, isActive, timeoutMs) {
      const loads = new Map()
      function loadEvidence(id) {
        if (!isActive()) return Promise.resolve()
        const known = state.evidence.get(id)
        if (typeof known?.content === 'string') return Promise.resolve()
        if (loads.has(id)) return loads.get(id).done
        const read = boundedAttentionRequest(`${base}/qa-evidence/${encodeURIComponent(id)}`, timeoutMs)
        loads.set(id, read)
        state.evidence.set(id, { loading: true })
        publish()
        read.done = read.result.then((row) => {
          if (!isActive()) return
          if (row?.id !== id || typeof row.content !== 'string' || typeof row.report?.id !== 'string') throw new BoardError('request', 'Invalid evidence.')
          state.evidence.set(id, row)
        }).catch((error) => {
          if (isActive()) state.evidence.set(id, { error })
        }).finally(() => {
          loads.delete(id)
          publish()
        })
        return read.done
      }
      function cancelAll() {
        for (const read of loads.values()) read.cancel()
        loads.clear()
      }
      return { loadEvidence, cancelAll }
    }

    /**
     * One project's QA reports on the board: the summaries (GET
     * /projects/:id/qa-reports, newest first per task) and each evidence item's
     * content on demand. Reports and evidence are immutable, so a loaded item is kept.
     */
    function createQaReportStore(projectId, onChange, timeoutMs = 10_000) {
      const state = emptyQaReports(projectId)
      const base = `/projects/${encodeURIComponent(projectId)}`
      let active = true
      let listing = null
      let dirty = false
      const publish = () => {
        if (active) onChange({ ...state, evidence: new Map(state.evidence) })
      }
      const { loadEvidence, cancelAll } = createEvidenceLoader(base, state, publish, () => active, timeoutMs)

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

      return { refresh, loadEvidence, dispose: () => {
        active = false
        listing?.cancel()
        listing = null
        cancelAll()
      } }
    }

    /**
     * Lazy task-scoped QA store: queries `/projects/:id/qa-reports?taskId=:taskId`
     * and records `branchHead` so the merge confirmation can flag stale QA commits.
     */
    function createTaskQaStore(projectId, taskId, onChange, timeoutMs = 10_000) {
      const state = emptyTaskQaReports(projectId, taskId)
      const base = `/projects/${encodeURIComponent(projectId)}`
      const path = `${base}/qa-reports?taskId=${encodeURIComponent(taskId)}`
      let active = true
      let listing = null
      let dirty = false
      const publish = () => {
        if (active) onChange({ ...state, evidence: new Map(state.evidence) })
      }
      const { loadEvidence, cancelAll } = createEvidenceLoader(base, state, publish, () => active, timeoutMs)

      function refresh() {
        if (!active) return Promise.resolve()
        if (listing !== null) {
          dirty = true
          return listing.done
        }
        dirty = false
        // A refresh keeps the loaded report and branchHead on screen; only a first load shows loading.
        state.loading = !state.loaded
        state.loadError = null
        publish()
        const read = boundedAttentionRequest(path, timeoutMs)
        listing = read
        read.done = read.result.then((payload) => {
          if (listing !== read) return
          if (!Array.isArray(payload?.reports)) throw new BoardError('request', 'Invalid QA report list.')
          state.list = payload.reports
          state.branchHead = typeof payload.branchHead === 'string' && payload.branchHead !== '' ? payload.branchHead : null
          state.loaded = true
          state.loading = false
          state.loadError = null
          publish()
        }).catch((error) => {
          if (listing !== read) return
          state.loading = false
          state.loadError = error
          publish()
        }).finally(() => {
          if (listing !== read) return
          listing = null
          if (dirty) return refresh()
        })
        return read.done
      }

      return { refresh, loadEvidence, dispose: () => {
        active = false
        listing?.cancel()
        listing = null
        cancelAll()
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

    /** Compact QA summary banner inside `IntegrationConfirmation` (M8.2 + M5.1). */
    function QaMergeBanner({ qa, t }) {
      if (qa === null || qa === undefined || qa.state === null || qa.state === undefined) return null
      const { state, controls } = qa
      if (state.loadError !== null && state.loadError !== undefined) {
        return h('div', { className: 'rb-qa-banner', 'data-qa': 'banner-error' },
          h(ErrorLine, { error: state.loadError, t }),
          typeof controls?.refresh === 'function'
            ? h('div', { className: 'rb-row' },
                h('button', { type: 'button', className: 'rb-btn', onClick: () => { void controls.refresh() } }, t('integrate.qaRetry')))
            : null)
      }
      if (state.loading === true || !state.loaded) {
        return h('p', { className: 'rb-qa-banner rb-caption', role: 'status', 'data-qa': 'banner-loading' }, t('integrate.qaLoading'))
      }
      const reports = typeof state.taskId === 'string' && state.taskId !== ''
        ? qaReportsOf(state.list, state.taskId)
        : (Array.isArray(state.list) ? state.list : [])
      if (reports.length === 0) {
        return h('p', { className: 'rb-notice rb-qa-banner', role: 'status', 'data-qa': 'banner-none' }, t('integrate.qaNone'))
      }
      const latest = reports.find(row => row?.latest === true) ?? reports[0]
      const results = Array.isArray(latest.results) ? latest.results : []
      const passed = results.filter(row => row?.result === 'pass').length
      const total = results.length
      const commit = shortSha(latest.commit)
      const branchHead = typeof state.branchHead === 'string' && state.branchHead !== '' ? state.branchHead : null
      const stale = branchHead !== null && branchHead !== latest.commit
      const matches = branchHead !== null && branchHead === latest.commit
      return h('div', { className: `rb-qa-banner${stale ? ' rb-qa-stale' : ''}`, 'data-qa': 'banner-report' },
        h('div', { className: 'rb-row rb-wrap' },
          h(QaBadge, { kind: 'verdict', value: latest.verdict, t }),
          h('span', { className: 'rb-caption' }, t('integrate.qaCounts', { passed, total })),
          h('span', { className: 'rb-chip', title: latest.commit }, t('qa.commit', { commit })),
          typeof latest.build === 'string' && latest.build !== '' ? h('span', { className: 'rb-chip' }, t('qa.build', { build: latest.build })) : null),
        matches ? h('p', { className: 'rb-caption', style: { margin: 0 }, 'data-qa': 'head-match' }, t('integrate.qaMatchesHead', { commit })) : null,
        stale ? h('p', { className: 'rb-notice rb-qa-stale', role: 'note', 'data-qa': 'head-stale' }, t('integrate.qaStaleHead', { commit, head: shortSha(branchHead) })) : null)
    }

    /** Lazy task-scoped QA reports: zero network calls while no task is active; refreshes only on `[projectId, taskId, refreshKey]`. */
    function useTaskQaReports(projectId, taskId, refreshKey) {
      const [state, setState] = useState(emptyTaskQaReports)
      const control = useRef(null)
      const active = typeof projectId === 'string' && projectId !== '' && typeof taskId === 'string' && taskId !== ''
      useEffect(() => {
        if (!active) return undefined
        const store = createTaskQaStore(projectId, taskId, setState)
        control.current = store
        setState({ ...emptyTaskQaReports(projectId, taskId), loading: true })
        return () => {
          store.dispose()
          if (control.current === store) control.current = null
        }
      }, [projectId, taskId])
      useEffect(() => {
        if (!active) return
        void control.current?.refresh()
      }, [projectId, taskId, refreshKey])
      if (!active) return undefined
      const currentState = state.projectId === projectId && state.taskId === taskId
        ? state
        : { ...emptyTaskQaReports(projectId, taskId), loading: true }
      return { state: currentState, controls: control.current }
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
    function PilotToolbar({ compact, pilotOpen, pilotStartOpen, pilotAttention, pilotButtonRef, showPilot, closePilot, onOpenFull, projectId, t }) {
      const name = pilotAttention ? pilotTriggerName(pilotAttention, t) : t('pilot.button')
      return h('div', { className: 'rb-pilot-trigger' },
        h('button', {
          type: 'button', ref: pilotButtonRef, className: 'rb-btn rb-btn-primary rb-kb-pilotbtn',
          'aria-label': name, title: name,
          'aria-expanded': compact ? undefined : pilotOpen, 'data-pilot-tool': '',
          'aria-controls': compact || !pilotOpen ? undefined : `pilot-panel-${projectId}`,
          onClick: () => compact ? onOpenFull(projectId, '') : pilotOpen ? closePilot() : showPilot(),
        }, h(Glyph, { name: 'flag', size: 14 }), t('pilot.button'),
          pilotAttention ? h('span', { className: 'rb-kb-badge', 'aria-hidden': 'true' }, String(pilotAttention)) : null),
        !compact ? h('button', {
          type: 'button', className: 'rb-btn rb-btn-primary rb-kb-pilotbtn rb-pilot-options', 'aria-label': t('pilot.options'),
          title: t('pilot.options'), 'aria-haspopup': 'dialog', 'aria-expanded': Boolean(pilotStartOpen),
          'aria-controls': pilotStartOpen ? 'pilot-start-dialog' : undefined,
          onClick: () => showPilot(null, true),
        }, h(Glyph, { name: 'chevronDown', size: 14 })) : null)
    }

    function PilotAttention({ pilots, onOpen, error = null, onRetry = null, t }) {
      if (pilots.length === 0 && error === null) return null
      return h('div', { 'aria-live': 'polite' }, h('section', { className: 'rb-pilot-attention' },
        h('h3', null, pilots.length === 0 ? t('pilot.attentionUnavailable') : pilotAttentionTitle(pilots.length, t)),
        pilots.map(pilot => {
          const gate = PILOT_GATE_STEPS.includes(pilot.phase)
          const action = pilot.phase === 'asking' ? t('pilot.attentionAnswer') : gate ? t('pilot.attentionOpen') : t('pilot.attentionOpenPilot')
          return h('div', { key: pilot.id, className: 'rb-pilot-attention-row' },
            h('code', null, pilot.milestoneId), h('strong', null, pilot.milestoneTitle),
            h('span', { className: 'rb-pilot-attention-why' }, `· ${pilotAttentionWhy(pilot, t)}`),
            h('button', { type: 'button', className: 'rb-btn rb-btn-link', 'aria-label': t('pilot.attentionAction', { action, id: pilot.milestoneId }), onClick: () => onOpen(pilot.id) },
              action))
        }),
        pilots.length === 0 && typeof onRetry === 'function'
          ? h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: () => onRetry() }, t('retry'))
          : null))
    }

    /** What the pilot asks of the human, worded as in the mockup. */
    function pilotAttentionWhy(pilot, t) {
      if (pilot.phase === 'asking' && pilot.pendingQuestion?.question) {
        const question = String(pilot.pendingQuestion.question).replace(/\s+/g, ' ').trim()
        return t('pilot.attentionQuestion', { question: question.length > 80 ? `${question.slice(0, 79)}…` : question })
      }
      const revision = Array.isArray(pilot.revisions) ? pilot.revisions.at(-1)?.number : undefined
      if (pilot.phase === 'awaiting_approval' && Number.isInteger(revision)) return t('pilot.attentionPlan', { number: revision })
      if (pilot.phase === 'awaiting_review') return t('pilot.attentionReview')
      if (PILOT_GATE_STEPS.includes(pilot.phase)) return pilotStepLabel(pilot.phase, t)
      return pilot.phase === 'blocked' ? t('pilot.phase.blocked') : t('pilot.disarmedShort')
    }
    function PilotCopyFact({ value, label, t }) {
      const [status, setStatus] = useState(null)
      const text = String(value ?? '')
      const copy = async () => {
        try {
          await globalThis.navigator.clipboard.writeText(text)
          setStatus({ text, key: 'pilot.copied' })
        } catch {
          setStatus({ text, key: 'pilot.copyFailed' })
        }
      }
      return h('div', { className: 'rb-pilot-fact' },
        h('span', { className: 'rb-pilot-trunc', title: text }, text),
        text === '' ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-ghost', 'aria-label': t('pilot.copyFact', { label: String(label).toLowerCase() }), onClick: copy }, t('pilot.copy')),
        h('span', { className: 'rb-caption', role: 'status' }, status?.text === text ? t(status.key) : ''))
    }

    function pilotFooter(actions, footer) {
      return footer != null && typeof createPortal === 'function' ? createPortal(actions, footer) : actions
    }

    /** The roster the pilot may delegate to: "none configured", "N ready", or unknown. */
    function PilotAgentsLine({ roster, onOpenSettings, t }) {
      const ready = Number.isInteger(roster?.ready) ? roster.ready : null
      const text = ready === null ? t('pilot.agents') : ready === 0 ? t('pilot.agentsNone') : t('pilot.agentsReady', { count: ready })
      return h('div', { className: 'rb-pilot-agents', 'data-pilot-agents': ready === null ? '' : String(ready) },
        ready === null ? null : h('span', { className: `rb-pilot-dot rb-pilot-dot-${ready === 0 ? 'warn' : 'ok'}`, 'aria-hidden': 'true' }),
        h('span', null, text),
        typeof onOpenSettings === 'function' ? h('button', {
          type: 'button', className: 'rb-btn rb-btn-link', 'aria-label': t('kanban.settings'), onClick: onOpenSettings,
        }, t('pilot.skills.settings')) : null)
    }
    /**
     * Myers' O(ND) line diff. A set comparison reports a reordered line as a
     * removal, and a two-ended trim reports repeated lines at the wrong place;
     * this keeps the real longest common subsequence, so both are accurate.
     *
     * Each step keeps only the diagonals its backtrack reads (2d+3 cells, so
     * about D² in total, not D·(N+M)), and the whole trace is capped: past
     * {@link PILOT_DIFF_BUDGET} cells the answer is `null` ("too large to diff
     * here") rather than a memory spike on the board's main thread.
     */
    const PILOT_DIFF_BUDGET = 4_000_000 // Int32 cells: at most 16 MB, and an edit distance of about 2,000 lines
    function pilotDiffOps(before, after) {
      const n = before.length
      const m = after.length
      const max = n + m
      if (max === 0) return []
      const offset = max + 1
      const v = new Int32Array(2 * max + 3).fill(-1)
      v[offset + 1] = 0
      const trace = []
      let stored = 0
      for (let d = 0; d <= max; d += 1) {
        stored += 2 * d + 3
        if (stored > PILOT_DIFF_BUDGET) return null
        // Diagonals -(d+1)..d+1: everything the backtrack of step d reads.
        trace.push(v.slice(offset - d - 1, offset + d + 2))
        for (let k = -d; k <= d; k += 2) {
          const down = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])
          let x = down ? v[offset + k + 1] : v[offset + k - 1] + 1
          let y = x - k
          while (x < n && y < m && before[x] === after[y]) { x += 1; y += 1 }
          v[offset + k] = x
          if (x >= n && y >= m) return pilotDiffBacktrack(trace, before, after, d)
        }
      }
      return []
    }

    function pilotDiffBacktrack(trace, before, after, distance) {
      const ops = []
      let x = before.length
      let y = after.length
      for (let d = distance; d >= 0; d -= 1) {
        const row = trace[d]
        const at = k => row[k + d + 1]
        const k = x - y
        const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
        const previousK = down ? k + 1 : k - 1
        const previousX = at(previousK)
        const previousY = previousX - previousK
        while (x > previousX && y > previousY) {
          ops.push({ kind: 'context', text: before[x - 1] })
          x -= 1
          y -= 1
        }
        if (d === 0) break
        if (x === previousX) { ops.push({ kind: 'add', text: after[y - 1] }); y -= 1 }
        else { ops.push({ kind: 'del', text: before[x - 1] }); x -= 1 }
      }
      return ops.reverse()
    }

    /** Emit unified hunks with two context lines, merging overlapping context. */
    function pilotDiffHunks(before, after, oldOffset = 0, newOffset = 0) {
      const lines = pilotDiffOps(before, after)
      if (lines === null) return null
      const spans = []
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].kind === 'context') continue
        const start = Math.max(0, i - 2)
        const end = Math.min(lines.length, i + 3)
        const previous = spans.at(-1)
        if (previous && start <= previous.end) previous.end = end
        else spans.push({ start, end })
      }
      let oldPosition = 0
      let newPosition = 0
      let cursor = 0
      return spans.map(({ start, end }) => {
        while (cursor < start) {
          if (lines[cursor].kind !== 'add') oldPosition += 1
          if (lines[cursor].kind !== 'del') newPosition += 1
          cursor += 1
        }
        const hunk = lines.slice(start, end)
        const oldCount = hunk.reduce((count, line) => count + Number(line.kind !== 'add'), 0)
        const newCount = hunk.reduce((count, line) => count + Number(line.kind !== 'del'), 0)
        const header = `@@ -${oldOffset + oldPosition + Number(oldCount > 0)},${oldCount} +${newOffset + newPosition + Number(newCount > 0)},${newCount} @@`
        oldPosition += oldCount
        newPosition += newCount
        cursor = end
        return { header, lines: hunk }
      })
    }
    /* ── milestone pilot (M14.5; docs/features/pilot.md) ──────────────────── */

    /** Which milestone steps need a human decision. */
    const PILOT_GATE_STEPS = ['asking', 'awaiting_approval', 'awaiting_review']
    /** Gates plus a pilot that stopped and needs a human to restart or unblock it. */
    const pilotNeedsAttention = pilot => !['done', 'aborted'].includes(pilot.phase)
      && (PILOT_GATE_STEPS.includes(pilot.phase) || pilot.phase === 'blocked' || pilot.goalDisarmed === true)
    /** Steps where the pilot works on its own, so Pause is the meaningful control. */
    const PILOT_AGENT_STEPS = ['spec', 'planning', 'implementing', 'local_review', 'qa', 'merging']

    /** Steps whose drawer has no footer. */
    const PILOT_FOOTLESS_STEPS = ['done', 'aborted', 'merging']

    const PILOT_GATE_PLAN = 'plan'
    const PILOT_GATE_REVIEW = 'review'

    /** `pilot/<milestone-id>-<slug>`, as the Host names the branch (model.mjs). */
    function pilotBranchName(milestoneId, title) {
      // Same rule as the Host (src/features/pilot/model.mjs): one 80-character
      // cap, so a long title promises exactly the branch that will be created.
      const slug = String(title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-|-$/g, '')
      return `pilot/${String(milestoneId ?? '').toLowerCase()}-${slug}`
    }

    /** A milestone a pilot could take: not dropped, with work left, not already piloted. */
    function pilotableMilestone(milestone, pilots) {
      if (milestone === null || typeof milestone !== 'object') return false
      if (milestone.dropped !== null && milestone.dropped !== undefined) return false
      if (!Array.isArray(milestone.tasks) || milestone.tasks.length === 0) return false
      if (pilots.some(pilot => pilot.milestoneId === milestone.id && !['done', 'aborted'].includes(pilot.phase))) return false
      return milestone.tasks.some(task => task.status === 'todo')
    }

    /** The HTTP calls of the pilot feature. */
    const pilotRequests = {
      list: projectId => request(`/pilot/projects/${encodeURIComponent(projectId)}`),
      get: (projectId, milestoneId) => request(`/pilot/projects/${encodeURIComponent(projectId)}/milestones/${encodeURIComponent(milestoneId)}`),
      start: (projectId, milestoneId) => request('/pilot/start', { method: 'POST', body: { projectId, milestoneId } }),
      answer: (pilotId, text) => request(`/pilot/runs/${encodeURIComponent(pilotId)}/answer`, { method: 'POST', body: { text } }),
      decide: (pilotId, body) => request(`/pilot/runs/${encodeURIComponent(pilotId)}/decide`, { method: 'POST', body }),
      pause: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/pause`, { method: 'POST' }),
      resume: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/resume`, { method: 'POST' }),
      abort: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/abort`, { method: 'POST' }),
      skills: projectId => request(`/pilot/skills/${encodeURIComponent(projectId)}`),
      installSkills: (projectId, scope, baseConfigVersion) => request('/pilot/skills/install', { method: 'POST', body: { projectId, scope, baseConfigVersion } }),
      setSkills: (projectId, enabled, baseConfigVersion) => request('/pilot/skills/enabled', { method: 'PUT', body: { projectId, enabled, baseConfigVersion } }),
    }

    /**
     * The project's pilots and Superpowers status. Read after every change and
     * whenever the board view moves, so another tab's pilot appears here too.
     * Read on mount and on a slow timer: an idle board stays request-free
     * between polls, while another tab's gate or an agent tool still arrives.
     */
    function usePilots(projectId) {
      const [state, setState] = useState(null)
      const [attempt, setAttempt] = useState(0)
      useEffect(() => {
        if (projectId === null || projectId === undefined) return undefined
        let cancelled = false
        let timer = null
        // Only the newest read schedules the next one: a visibility read that
        // overlaps a poll must not start a second timer chain.
        let latest = 0
        const load = async () => {
          const mine = ++latest
          const [listed, skills] = await Promise.all([
            pilotRequests.list(projectId).catch(error => ({ pilots: [], error })),
            pilotRequests.skills(projectId).catch(error => ({ skills: null, error })),
          ])
          if (cancelled || mine !== latest) return
          // A failed read keeps the last good list: it decides where tickets show,
          // and emptying it would move an active pilot's tickets back into the lanes.
          const pilots = Array.isArray(listed?.pilots) ? listed.pilots : null
          setState(previous => ({
            projectId,
            pilots: pilots ?? (previous?.projectId === projectId ? previous.pilots : []),
            roster: listed?.roster ?? previous?.roster ?? null,
            skills: skills?.skills ?? previous?.skills ?? null,
            error: listed?.error ?? null,
            skillsError: skills?.error ?? null,
            loading: false,
          }))
          // Gates need a prompt refresh; a pilot that is merely paused or
          // blocked can wait longer, and a hidden tab waits longer still.
          const waiting = pilots === null || pilots.some(pilot => PILOT_GATE_STEPS.includes(pilot.phase) || pilot.phase === 'merging')
          const hidden = globalThis.document?.visibilityState === 'hidden'
          schedule(hidden ? 30000 : waiting ? 8000 : 30000)
        }
        // A failed read still schedules the next one, so polling never stops silently.
        const poll = () => load().catch(() => schedule(30000))
        const schedule = delay => {
          if (cancelled) return
          if (timer !== null) globalThis.clearTimeout(timer)
          timer = globalThis.setTimeout(poll, delay)
        }
        poll()
        // A tab that comes back into view reads at once instead of waiting out a hidden-tab delay.
        const doc = globalThis.document
        const onVisible = () => {
          if (cancelled || doc?.visibilityState !== 'visible') return
          if (timer !== null) globalThis.clearTimeout(timer)
          timer = null
          poll()
        }
        doc?.addEventListener?.('visibilitychange', onVisible)
        return () => {
          cancelled = true
          if (timer !== null) globalThis.clearTimeout(timer)
          doc?.removeEventListener?.('visibilitychange', onVisible)
        }
      }, [projectId, attempt])
      const refresh = useCallback(() => setAttempt(value => value + 1), [])
      return { ...(state?.projectId === projectId ? state : { pilots: [], roster: null, skills: null, error: null, skillsError: null, loading: true }), refresh }
    }

    /** The label of one pilot step, by copy key (an unknown step shows its id). */
    function pilotStepLabel(step, t) {
      const key = `pilot.phase.${String(step ?? '')}`
      const label = t(key)
      return label === key ? String(step ?? '') : label
    }

    /** How many of this pilot's tasks are done. */
    function pilotDoneCount(pilot) {
      return Object.values(pilot?.taskProgress ?? {}).filter(entry => entry?.done === true).length
    }

    function pilotAttentionTitle(count, t) {
      return count === 1 ? t('pilot.attentionTitleOne') : t('pilot.attentionTitle', { count })
    }

    function pilotTriggerName(count, t) {
      return count === 1 ? t('pilot.toolbarAttentionOne') : t('pilot.toolbarAttention', { count })
    }

    /** What changed between two revisions of one document; `null` when the rewrite is too large to diff here. */
    function pilotRevisionDiff(previous, current) {
      const before = String(previous ?? '')
      const after = String(current ?? '')
      if (before === after) return []
      const oldLines = before === '' ? [] : before.split('\n')
      const newLines = after === '' ? [] : after.split('\n')
      // Trim the unchanged ends first: a pilot plan usually changes in one place,
      // and Myers only needs the differing span plus two context lines.
      let prefix = 0
      while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1
      let suffix = 0
      while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix
        && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix += 1
      const from = Math.max(0, prefix - 2)
      const oldEnd = Math.min(oldLines.length, oldLines.length - suffix + 2)
      const newEnd = Math.min(newLines.length, newLines.length - suffix + 2)
      return pilotDiffHunks(oldLines.slice(from, oldEnd), newLines.slice(from, newEnd), from, from)
    }

    /**
     * Whether the panel keeps focus where it is. A poll that only changes the
     * step must not move it, but a focused gate action that unmounted (the
     * merge succeeded) must hand focus to the new step's control.
     * Focus outside the panel stays put: the panel is non-modal, so the user
     * may be typing in the chat composer while a poll changes the step.
     */
    function pilotKeepFocus(previous, { id, withFooter, focusLost }) {
      return !focusLost && previous != null && previous.id === id && (previous.withFooter || !withFooter)
    }

    /** Whether nothing holds focus: the focused node unmounted and focus fell back to the page. */
    function pilotFocusLost(holder, doc = globalThis.document) {
      return holder == null || holder === doc?.body || holder === doc?.documentElement
    }

    /** A disclosure row: label plus a chevron, expanded on demand. */
    function PilotDisclosure({ label, open, onToggle, strong = false }) {
      return h('button', {
        type: 'button', className: `rb-pilot-disclosure${strong ? ' rb-pilot-disclosure-strong' : ''}`,
        'aria-expanded': open, onClick: onToggle,
      },
      h('svg', {
        className: 'rb-pilot-chev', width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, 'aria-hidden': 'true', focusable: 'false',
        style: { transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 150ms ease' },
      }, h('path', { d: 'M9 6l6 6-6 6' })),
      h('span', null, label))
    }

    /** One pilot: step, progress and copyable identity (its id and title head the drawer). */
    function PilotStrip({ pilot, t }) {
      const total = Array.isArray(pilot.taskIds) ? pilot.taskIds.length : 0
      const done = pilotDoneCount(pilot)
      const terminal = pilot.phase === 'done' || pilot.phase === 'aborted'
      return h('section', { className: 'rb-pilot', 'data-pilot': pilot.id, 'aria-label': t('pilot.stripLabel', { id: pilot.milestoneId }) },
        h('div', { className: 'rb-pilot-status' },
          h('span', { className: 'rb-pilot-step', 'data-pilot-step': pilot.phase }, pilotStepLabel(pilot.phase, t)),
          h('span', { className: 'rb-caption' }, t(total === 1 ? 'pilot.tasksOne' : 'pilot.tasks', { done, total })),
          pilot.maxGoalRounds === null || pilot.maxGoalRounds === undefined
            ? null
            : h('span', { className: 'rb-caption' }, t('pilot.rounds', { used: pilot.roundsStarted ?? 0, max: pilot.maxGoalRounds }))),

        h('div', { className: 'rb-pilot-progress', 'aria-hidden': 'true' },
          h('span', { style: { width: `${total === 0 ? 0 : Math.round((done / total) * 100)}%` } })),

        pilot.goalDisarmed === true && !terminal
          ? h('p', { className: 'rb-notice rb-pilot-disarmed', role: 'status' }, t('pilot.disarmed'))
          : null,
        pilot.phase === 'implementing' && pilot.lastMerge !== null && pilot.lastMerge !== undefined && pilot.lastMerge.outcome !== 'merged'
          ? h('p', { className: 'rb-notice rb-notice-error', role: 'alert' }, `${t('pilot.mergeFailed')} (${pilot.lastMerge.outcome})`)
          : null,

        h('dl', { className: 'rb-pilot-facts' },
          h('dt', null, t('pilot.branch')),
          h('dd', null, h(PilotCopyFact, { value: pilot.branch, label: t('pilot.branch'), t })),
          h('dt', null, t('pilot.worktree')),
          h('dd', null, h(PilotCopyFact, { value: pilot.worktree, label: t('pilot.worktree'), t }))))
    }

    function PilotRunActions({ pilot, busyAction, onAction, t }) {
      const [confirming, setConfirming] = useState(false)
      const terminal = ['done', 'aborted'].includes(pilot.phase)
      const agentStep = PILOT_AGENT_STEPS.includes(pilot.phase) && pilot.phase !== 'merging'
      // A disarmed goal is already stopped, so it offers Resume only: Pause
      // beside it would be a second, conflicting request.
      const canPause = agentStep && pilot.goalDisarmed !== true
      const canResume = pilot.phase === 'paused' || pilot.phase === 'blocked' || (agentStep && pilot.goalDisarmed === true)
      // Only the pressed control shows a busy label; Chat never blocks on a
      // lifecycle request, and lifecycle siblings stay focusable but inert.
      const lifecycleBusy = ['pause', 'resume', 'abort'].includes(busyAction)
      const act = action => onAction.run(action, pilot.id)

      return terminal || pilot.phase === 'merging' ? null : h('div', { className: 'rb-pilot-actions' },
          typeof pilot.sessionId === 'string' && (typeof onAction.openSession === 'function' || typeof onAction.openChat === 'function')
            ? h('button', { type: 'button', className: 'rb-btn', onClick: () => (onAction.openSession ?? onAction.openChat)(pilot.sessionId) },
                h(Glyph, { name: 'chat', size: 12 }), t('pilot.chat'))
            : null,
          // Only the action that fits this step: Pause while it works, Resume once stopped.
          canPause ? h('button', {
            type: 'button', className: 'rb-btn', 'aria-disabled': lifecycleBusy ? 'true' : undefined,
            'aria-busy': busyAction === 'pause' ? 'true' : undefined, 'data-pilot-action': 'pause',
            onClick: () => { if (!lifecycleBusy) act('pause') },
          }, busyAction === 'pause' ? t('pilot.pausing') : t('pilot.pause')) : null,
           canResume ? h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', 'aria-disabled': lifecycleBusy ? 'true' : undefined,
            'aria-busy': busyAction === 'resume' ? 'true' : undefined, 'data-pilot-action': 'resume',
            onClick: () => { if (!lifecycleBusy) act('resume') },
          }, busyAction === 'resume' ? t('pilot.resuming') : t('pilot.resume')) : null,
          h('span', { className: 'rb-grow' }),
          confirming
            ? h('span', { className: 'rb-row' },
                h('span', { className: 'rb-caption' }, t('pilot.abortConfirm')),
                h('button', { type: 'button', className: 'rb-btn rb-btn-danger', 'aria-disabled': lifecycleBusy ? 'true' : undefined,
                  'data-pilot-action': 'abort', onClick: () => { if (!lifecycleBusy) act('abort') } },
                  busyAction === 'abort' ? t('pilot.aborting') : t('pilot.abort')),
                h('button', { type: 'button', className: 'rb-btn', onClick: () => setConfirming(false) }, t('pilot.abortCancel')))
            : h('button', { type: 'button', className: 'rb-btn rb-btn-ghost rb-pilot-danger', onClick: () => setConfirming(true) }, t('pilot.abortOpen')))
    }

    /** The question a pilot is waiting on, with a reply box. */
    function PilotQuestionGate({ pilot, busy, onAction, footer, t }) {
      const [text, setText] = useState('')
      const question = pilot.pendingQuestion
      if (question === null || question === undefined) return null
      return h('section', { className: 'rb-card rb-pilot-gate', 'data-pilot-gate': 'question' },
        h('h3', { className: 'rb-section-title' }, t('pilot.gate.question')),
        h('p', { className: 'rb-pilot-question' }, String(question.question ?? '')),
        h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.gate.answerPlaceholder')),
          h('textarea', {
            className: 'rb-pilot-textarea', rows: 3, value: text, 'data-pilot-answer': pilot.id,
            onChange: event => setText(String(event?.target?.value ?? '')),
          })),
        pilotFooter(h('button', {
          type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy || text.trim() === '',
          onClick: () => onAction.run('answer', pilot.id, { text: text.trim() }),
        }, t('pilot.gate.send')), footer))
    }

    /** The final review: what was reviewed, what QA found, and the merge consent. */
    function PilotReviewGate({ pilot, project, busy, busyAction, onAction, footer, t }) {
      const [reason, setReason] = useState('')
      const [showDetail, setShowDetail] = useState(false)
      // What the human opened and therefore saw: the token, branch and worktree
      // at that moment. A board update between opening and confirming must not
      // swap in a newer consent, so the snapshot is compared on every render.
      const [pending, setPending] = useState(null)
      const mergeButton = useRef(null)
      const confirmButton = useRef(null)
      const hadPending = useRef(false)
      const review = Array.isArray(pilot.reviews) ? pilot.reviews.at(-1) : null
      const run = Array.isArray(pilot.qaRuns) ? pilot.qaRuns.at(-1) : null
      const reports = Array.isArray(run?.reportIds) ? run.reportIds : []
      const decide = (decision, extra = {}) => onAction.run('decide', pilot.id, { gate: PILOT_GATE_REVIEW, decision, ...extra })
      const visible = {
        id: pilot.id, phase: pilot.phase, token: pilot.confirmation,
        branch: String(pilot.branch ?? ''), base: String(project?.baseBranch ?? 'main'),
        worktree: String(pilot.worktree ?? ''), count: Array.isArray(pilot.taskIds) ? pilot.taskIds.length : 0,
        commit: String(run?.commit ?? review?.commit ?? ''), command: String(project?.verifyCommand ?? ''),
      }
      const stale = pending !== null && Object.keys(visible).some(key => pending[key] !== visible[key])
      const hasToken = typeof visible.token === 'string' && visible.token.length > 0
      const openConsent = () => { if (!busy && hasToken) setPending(visible) }
      useEffect(() => {
        if (pending !== null) {
          hadPending.current = true
          mergeButton.current?.focus?.()
        } else if (hadPending.current) {
          hadPending.current = false
          confirmButton.current?.focus?.()
        }
      }, [pending])
      const merge = () => {
        if (busy || stale || pending === null || !hasToken) return
        decide('approve', { confirmation: pending.token })
      }
      return h('section', { className: 'rb-card rb-pilot-gate', 'data-pilot-gate': 'review' },
        h('h3', { className: 'rb-section-title' }, t('pilot.gate.review')),
        review === null ? null : h('p', { className: 'rb-caption' }, t('pilot.gate.reviewCode', { verdict: review.verdict, commit: String(review.commit).slice(0, 7) })),
        run === null ? null : h('p', { className: 'rb-caption' }, t('pilot.gate.reviewQa', { verdict: run.verdict, commit: String(run.commit).slice(0, 7) })),
        h(PilotDisclosure, {
          label: t(reports.length === 1 ? 'pilot.gate.showDetailOne' : 'pilot.gate.showDetail', { count: reports.length }), open: showDetail, onToggle: () => setShowDetail(value => !value),
        }),
        showDetail ? h('div', { className: 'rb-pilot-detail' },
          review !== null && Array.isArray(review.deferredMinors) && review.deferredMinors.length > 0
            ? h('p', { className: 'rb-caption' }, t('pilot.gate.reviewMinor', { text: review.deferredMinors.join('; ') }))
            : null,
          reports.length === 0
            ? h('p', { className: 'rb-caption' }, t('pilot.gate.noReports'))
            : h('p', { className: 'rb-caption rb-mono' }, t('pilot.gate.reviewQaReports', { ids: reports.join(', ') }))) : null,
        pending === null ? null : h('div', { className: 'rb-pilot-confirm', role: 'group', 'aria-live': 'polite' },
              h('p', { className: 'rb-caption' }, t('pilot.gate.confirmTitle')),
               stale ? h('p', { className: 'rb-notice rb-notice-error', role: 'alert', 'data-pilot-stale': pilot.id }, t('pilot.gate.stale')) : null,
               h('p', null, t(pending.count === 1 ? 'pilot.gate.confirmOne' : 'pilot.gate.confirm', pending)),
               pending.commit === '' ? null : h('p', { className: 'rb-caption rb-mono' }, t('pilot.gate.testedCommit', { commit: pending.commit })),
               pending.command === '' ? null : h('p', { className: 'rb-caption rb-mono' }, t('pilot.gate.verifyCommand', { command: pending.command }))),
        h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.gate.changesPlaceholder')),
          h('textarea', { className: 'rb-pilot-textarea', rows: 2, value: reason, onChange: event => setReason(String(event?.target?.value ?? '')) })),
        pilotFooter(h('div', { className: 'rb-row rb-wrap' },
          pending === null && !hasToken ? h('p', { className: 'rb-caption', role: 'status' }, t('pilot.gate.noToken')) : null,
          pending === null
            ? h('button', { type: 'button', ref: confirmButton, className: 'rb-btn rb-btn-primary', disabled: busy || !hasToken, 'data-pilot-confirm': pilot.id, onClick: openConsent },
                h(Glyph, { name: 'check', size: 12 }), t('pilot.gate.merge'))
            : h('button', {
                type: 'button', ref: mergeButton, className: 'rb-btn rb-btn-primary', 'data-pilot-merge': pilot.id,
                disabled: busy || stale, onClick: merge,
              }, busyAction === 'decide' ? t('pilot.gate.merging') : t('pilot.gate.merge')),
          pending === null ? null : h('button', { type: 'button', className: 'rb-btn', onClick: () => setPending(null) }, t('pilot.gate.mergeCancel')),
          pending === null ? h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || reason.trim() === '',
            onClick: () => decide('changes', { text: reason.trim() }),
          }, t('pilot.gate.changes')) : null), footer))
    }

    /** Which gate card a pilot needs, if any. */
    function PilotGate({ pilot, project, busy, busyAction, onAction, footer, t, forge = null, openPanel }) {
      if (pilot.phase === 'asking') return h(PilotQuestionGate, { pilot, busy, onAction, footer, t })
      if (pilot.phase === 'awaiting_approval') return h(PilotPlanGate, { pilot, busy, onAction, footer, t })
      // Origin mode reviews through the code host (the forge gate owns `merging` too).
      if (['awaiting_review', 'merging'].includes(pilot.phase) && (forge?.unresolved === true || forge?.syncMode === 'origin')) {
        return h(PilotForgeGate, { pilot, project, data: forge, busy, busyAction, onAction, footer, t, openPanel })
      }
      if (pilot.phase === 'awaiting_review') return h(PilotReviewGate, { pilot, project, busy, busyAction, onAction, footer, t })
      return null
    }

    /** The drawer reports status; only Roadmap settings can change it. */
    function PilotSkillsPanel({ projectId, skills, error = null, onOpenSettings, t }) {
      const tone = skills == null ? null : (skills.missing?.length ?? 0) > 0 ? 'warn' : 'ok'
      return h('div', { className: 'rb-row rb-wrap rb-pilot-skills-summary', 'data-pilot-skills-summary': projectId },
        tone === null ? null : h('span', { className: `rb-pilot-dot rb-pilot-dot-${tone}`, 'aria-hidden': 'true' }),
        h('span', { className: 'rb-caption' }, skills === null && error !== null ? t('pilot.skills.error') : t('pilot.skills.summary', {
          status: pilotSkillsStatusText(skills, t),
          mode: skills == null ? '' : ` · ${t(skills.enabled ? 'pilot.skills.enabled' : 'pilot.skills.disabled')}`,
        })),
        typeof onOpenSettings !== 'function' ? null : h('button', {
          type: 'button', className: 'rb-btn rb-btn-link', 'aria-label': t('kanban.settings'), onClick: onOpenSettings,
        }, t('pilot.skills.settings')))
    }

    /** The milestone to pilot, with its branch and open work. */
    function PilotStartDialog({ view, projectId, pilots, busy, error, onStart, onClose, t }) {
      const milestones = validMilestones(view).filter(milestone => pilotableMilestone(milestone, pilots))
      const [picked, setPicked] = useState(null)
      const chosen = milestones.find(milestone => milestone.id === picked) ?? milestones[0] ?? null
      const dialog = useRef(null)
      useEffect(() => {
        const node = dialog.current
        if (!node) return undefined
        const previousFocus = node.ownerDocument.activeElement
        if (!node.open) node.showModal?.()
        return () => { if (node.open) node.close?.(); if (previousFocus?.isConnected) previousFocus.focus() }
      }, [])
      return h('dialog', {
        ref: dialog, id: 'pilot-start-dialog', className: 'rb-card rb-pilot-start', 'aria-modal': 'true',
        'aria-labelledby': 'pilot-start-title', 'data-pilot-start': projectId,
        onCancel: event => { event.preventDefault(); onClose?.() },
        onKeyDown: event => { event.stopPropagation() },
      },
        h('h3', { id: 'pilot-start-title', className: 'rb-section-title' }, t('pilot.title')),
        milestones.length === 0
          ? h('p', { className: 'rb-notice' }, t('pilot.dialog.none'))
          : h('div', null,
              h('label', { className: 'rb-pilot-field' },
                h('span', { className: 'rb-caption' }, t('pilot.dialog.choose')),
                h('select', {
                  className: 'rb-select', value: chosen?.id ?? '', disabled: busy, autoFocus: true, 'aria-label': t('pilot.dialog.choose'),
                  onChange: event => setPicked(String(event?.target?.value ?? '')),
                }, milestones.map(milestone => h('option', { key: milestone.id, value: milestone.id },
                  t('pilot.dialog.title', { id: milestone.id, title: String(milestone.title ?? '') }))))),
              h('p', { className: 'rb-caption' }, t('pilot.dialog.branch', { branch: pilotBranchName(chosen.id, chosen.title) })),
              h('p', { className: 'rb-caption' }, t(chosen.tasks.filter(task => task.status !== 'done').length === 1
                ? 'pilot.dialog.openTaskOne' : 'pilot.dialog.openTasks', {
                count: chosen.tasks.filter(task => task.status !== 'done').length,
              })),
               h('div', { className: 'rb-row rb-wrap' },
                h('button', {
                  type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-pilot-start-confirm': chosen.id,
                  onClick: () => onStart(chosen.id),
                 }, busy ? t('pilot.dialog.starting') : t('pilot.dialog.start')))),
        busy ? h('p', { className: 'rb-caption', role: 'status' }, t('pilot.dialog.starting')) : null,
        h('button', { type: 'button', className: 'rb-btn', onClick: onClose }, t('pilot.dialog.close')),
        h(ErrorLine, { error, t }))
    }

    /**
     * Everything the pilot feature shows on the board: the start control, the
     * panel of running pilots, the gate the human must answer, and the
     * Superpowers status. Mounted as a right-hand drawer on the full board,
     * reading the project's pilots and refreshing the board after a merge.
     */
    function PilotBoardSection({ view, projectId, store, compact = false, t, openChat, openSession, onClose,
      pilotData, selectedPilotId, onSelectPilot, openStart, onOpenStart, onCloseStart, onOpenSettings }) {
      const { pilots = [], roster = null, skills, error, skillsError, loading, refresh, forge: forgePilot } = pilotData ?? {}
      const [busyAction, setBusyAction] = useState(null)
      const [actionError, setActionError] = useState(null)
      const [footer, setFooter] = useState(null)
      const actionLock = useRef(false)
      const panelRef = useRef(null)
      const closeButton = useRef(null)
      const startsOpen = useRef(openStart)
      const project = view?.project ?? {}
      const working = busyAction !== null
      const after = useCallback(() => {
        if (store != null && projectId != null) reloadProject(store, projectId).catch(() => {})
        return refresh?.()
      }, [refresh, store, projectId])
      async function perform(action, requestAction, success = after) {
        if (actionLock.current) return
        actionLock.current = true
        setBusyAction(action)
        setActionError(null)
        try { await success(await requestAction()) }
        catch (failure) { setActionError(failure) }
        finally { actionLock.current = false; setBusyAction(null) }
      }
      const onAction = {
        openChat,
        openSession,
        run(action, pilotId, body) {
          return perform(action, () => action === 'pause' ? pilotRequests.pause(pilotId)
            : action === 'resume' ? pilotRequests.resume(pilotId)
              : action === 'abort' ? pilotRequests.abort(pilotId)
                : action === 'answer' ? pilotRequests.answer(pilotId, body?.text ?? '')
                  : pilotRequests.decide(pilotId, body))
        },
        // M17.2 origin mode: PR/MR actions (client/665-forge.js).
        forge(kind, pilotId, body) {
          if (typeof forgePilot?.forge !== 'function') return Promise.reject(new Error('PR/MR actions are unavailable.'))
          return forgePilot.forge(kind, pilotId, body).then(after)
        },
      }
      const start = milestoneId => perform('start', () => pilotRequests.start(projectId, milestoneId), result => {
        onCloseStart?.()
        // Opened through ▾: once a pilot starts, its gate may take focus as usual.
        startsOpen.current = false
        if (result?.pilot?.id) onSelectPilot?.(result.pilot.id)
        const sessionId = result?.pilot?.sessionId
        if (typeof sessionId === 'string') {
          if (typeof openSession === 'function') openSession(sessionId)
          else if (typeof openChat === 'function') openChat(sessionId)
        }
        return after()
      })
      const active = pilots.filter(pilot => !['done', 'aborted'].includes(pilot.phase))
      const selected = pilots.find(pilot => pilot.id === selectedPilotId) ?? active[0] ?? null
      useEffect(() => { if (selected === null) setFooter(null) }, [selected?.id])
      // Opening the panel, or selecting another pilot, lands on the gate (or its
      // answer box); the close button is the first stop when there is nothing to
      // act on. A poll that only changes the step never moves focus; a pilot that
      // first appears (just started) does.
      const focused = useRef(null)
      useEffect(() => {
        if (startsOpen.current) return
        const id = selected?.id ?? null
        const root = panelRef.current
        const focusLost = pilotFocusLost(globalThis.document?.activeElement)
        // The gate actions start inline and move into the footer portal once its
        // node exists: refocus that once, after the move, and never again for
        // this pilot (a footer that unmounts on a poll must not pull focus).
        if (pilotKeepFocus(focused.current, { id, withFooter: footer !== null, focusLost })) return
        // Wait for a footer only when this step renders one; otherwise a poll that
        // later mounts it (a failed merge back to implementing) would pull focus.
        focused.current = { id, withFooter: footer !== null || PILOT_FOOTLESS_STEPS.includes(selected?.phase) }
        const ctas = root?.querySelectorAll?.('[data-pilot-confirm], [data-pilot-approve], [data-pilot-action="resume"]') ?? []
        const target = [...ctas].find(node => !node.disabled && node.getAttribute?.('aria-disabled') !== 'true')
          ?? root?.querySelector?.('[data-pilot-gate] textarea')
        ;(target ?? closeButton.current)?.focus?.()
      }, [selected?.id, footer])
      return h('aside', {
        className: `rb-pilot-panel${compact ? ' rb-pilot-panel-compact' : ''}`, 'data-pilot-panel': projectId ?? '',
        id: `pilot-panel-${projectId}`, role: 'dialog', 'aria-modal': 'false', 'aria-label': t('pilot.title'), ref: panelRef,
        onKeyDown: event => {
          // A typed draft survives the first Escape: it closes only when the
          // field is empty or focus is outside an editor.
          const editing = event.target?.tagName === 'TEXTAREA' && String(event.target.value ?? '').trim() !== ''
          if (event.key === 'Escape' && !event.defaultPrevented && !openStart && !editing) { event.stopPropagation(); onClose?.() }
        },
      },
      h('header', { className: 'rb-pilot-panelhead' },
        // The mockup heads the drawer with the pilot itself: "M14 Milestone pilot".
        ...(selected === null
          ? [h('h3', { key: 'title', className: 'rb-section-title' }, t('pilot.title'))]
          // The id sits inside the heading, so its accessible name is "M14 Milestone pilot".
          : [h('h3', { key: 'title', className: 'rb-pilot-title rb-pilot-headtitle', title: String(selected.milestoneTitle ?? '') },
            h('span', { className: 'rb-kb-tag' }, selected.milestoneId),
            h('span', { className: 'rb-kb-ellipsis' }, String(selected.milestoneTitle ?? '') || t('pilot.title')))]),
        h('span', { className: 'rb-grow' }),
        onOpenStart && (selected === null || compact) ? h('button', {
          type: 'button', className: 'rb-btn', disabled: projectId == null || working, 'data-pilot-milestones': '',
          'aria-expanded': Boolean(openStart), onClick: () => { setActionError(null); onOpenStart() },
        }, t('pilot.start')) : null,
        typeof onClose === 'function' ? h('button', {
          ref: closeButton, type: 'button', className: 'rb-btn rb-btn-icon', 'aria-label': t('pilot.close'), title: t('pilot.close'), onClick: onClose,
        }, h(Glyph, { name: 'x', size: 14 })) : null),

      openStart ? h(PilotStartDialog, { view, projectId, pilots, busy: working, error: actionError, onStart: start, onClose: () => { startsOpen.current = false; onCloseStart?.() }, t }) : null,
      h('div', { className: 'rb-pilot-panelbody' },
        active.length > 1 || (active.length > 0 && selected !== null && !active.includes(selected)) ? h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.pickRun')),
          h('select', { className: 'rb-select', value: selected?.id ?? '', disabled: working, onChange: event => { setActionError(null); onSelectPilot?.(event.target.value) } },
            (active.includes(selected) ? active : [selected, ...active]).map(pilot => h('option', { key: pilot.id, value: pilot.id },
              `${pilot.milestoneId} · ${pilot.milestoneTitle ?? ''}`)))) : null,
        loading && pilots.length === 0 ? h('p', { className: 'rb-notice' }, t('pilot.loading')) : null,
        selected === null && !loading ? h('p', { className: 'rb-caption' }, t('pilot.empty')) : null,
        selected === null ? null : h(PilotStrip, { key: selected.id, pilot: selected, t }),
        h(PilotSkillsPanel, { projectId, skills, error: skillsError, onOpenSettings, t }),
        h(PilotAgentsLine, { roster, onOpenSettings, t }),
        selected === null ? null : h(PilotGate, {
          key: `${selected.id}:${selected.phase}`, pilot: selected, project, busy: working, busyAction, onAction, footer, t,
          forge: forgePilot?.data ?? null, openPanel: forgePilot?.openPanel,
        }),
        h(ErrorLine, { error: (!openStart && actionError) || error, t })),
      selected === null || PILOT_FOOTLESS_STEPS.includes(selected.phase) ? null : h('footer', { className: 'rb-pilot-panelfoot' },
        h('div', { ref: setFooter, className: 'rb-pilot-footactions' }),
        h(PilotRunActions, { key: selected.id, pilot: selected, busyAction, onAction, t })))
    }
    /* ── spec and plan in DSH Preview (M18.1; docs/features/pilot.md) ─────── */

    /** The DSH tab type that renders a file as Markdown: the sidebar's Document Preview. */
    const PILOT_PREVIEW_KIND = 'text'
    /** Bound once by `install`; a test may pass its own `preview` prop instead. */
    let pilotPreviewPort = null

    /** Component-encode one address segment, keeping `:` literal for drive letters. */
    const encodePilotSegment = value => encodeURIComponent(value).replace(/%3A/gi, ':')

    function setPilotPreview(port) {
      pilotPreviewPort = port ?? null
    }

    /**
     * The address DSH Preview opens for a file: the pilot Session (it authorizes
     * the Host read) and a path relative to that Session's directory, which is
     * the pilot worktree. Every segment is component-encoded; `:` stays literal
     * for drive letters.
     */
    function pilotPreviewAddress(sessionId, path) {
      const encoded = String(path ?? '').replace(/\\/g, '/').replace(/^(\.\/)+/, '')
        .split('/').map(segment => encodePilotSegment(segment)).join('/')
      return `dsh-resource://file/session/${encodePilotSegment(String(sessionId ?? ''))}/${encoded}`
    }

    /**
     * The board's side of DSH Preview, resolved per click (never injected): a
     * shell without the Preview plugin simply has nothing that claims the file.
     * Both services are read through `ctx.get`, so a plugin enabled later is
     * still found, and nothing here throws at the user.
     * @param {any} ctx client root context
     */
    function bindPilotPreview(ctx) {
      const tabs = () => ctx?.sidebarRightTabs ?? (typeof ctx?.get === 'function' ? ctx.get('sidebarRightTabs') : undefined)
      const sidebar = () => (typeof ctx?.get === 'function' ? ctx.get('sidebarRight') : undefined)
      const available = () => {
        try {
          const right = sidebar()
          return tabs()?.get?.(PILOT_PREVIEW_KIND) !== undefined
            && typeof right?.openResource === 'function'
            // A main panel fills the column without a Session surface; opening
            // there throws, so the gate keeps its plain-text disclosure instead.
            && right.mounted?.getSnapshot?.() !== undefined
        } catch {
          return false
        }
      }
      const open = (sessionId, path) => {
        try {
          if (typeof sessionId !== 'string' || sessionId === '' || typeof path !== 'string' || path === '') return false
          const right = sidebar()
          if (typeof right?.openResource !== 'function' || !available()) return false
          // Naming the kind skips the registry's ranking: the Markdown document
          // preview opens the file even when another type also claims it.
          right.openResource(pilotPreviewAddress(sessionId, path), { kind: PILOT_PREVIEW_KIND })
          return true
        } catch {
          return false
        }
      }
      return { available, open }
    }

    /**
     * One document row of the pilot plan gate: the Preview button when the plugin is
     * registered and the Host named a committed file, otherwise the disclosure
     * that renders the submitted revision as plain text.
     */
    function PilotDocumentRow({ kind, label, text, sessionId, path, open, onToggle, preview, t }) {
      let previewReady = false
      try {
        previewReady = preview?.available?.() === true && typeof preview.open === 'function'
          && typeof path === 'string' && path !== ''
          && typeof sessionId === 'string' && sessionId !== ''
      } catch {
        previewReady = false
      }
      if (previewReady) {
        return h('button', {
          type: 'button', className: 'rb-btn rb-pilot-preview', 'data-pilot-preview': kind,
          title: path, 'aria-label': `${t(kind === 'spec' ? 'pilot.gate.openSpec' : 'pilot.gate.openPlan')} · ${path}`,
          onClick: () => preview.open(sessionId, path),
        }, h(Glyph, { name: 'doc', size: 12 }), t(kind === 'spec' ? 'pilot.gate.openSpec' : 'pilot.gate.openPlan'))
      }
      return [
        h(PilotDisclosure, { key: 'toggle', label, open, onToggle }),
        open ? h('pre', { key: 'document', className: 'rb-pre rb-pilot-doc', 'data-pilot-doc': kind }, text) : null,
      ]
    }

    /** The spec approval gate: documents, the inline change diff, two decisions. */
    function PilotPlanGate({ pilot, busy, onAction, footer, t, preview = pilotPreviewPort }) {
      const [reason, setReason] = useState('')
      const [showSpec, setShowSpec] = useState(false)
      const [showOutline, setShowOutline] = useState(false)
      const revisions = Array.isArray(pilot.revisions) ? pilot.revisions : []
      const latest = revisions.at(-1)
      const previous = revisions.length > 1 ? revisions[revisions.length - 2] : null
      const changes = useMemo(() => previous === null || latest === undefined ? [] : pilotRevisionDiff(previous[PILOT_GATE_PLAN], latest[PILOT_GATE_PLAN]), [previous?.[PILOT_GATE_PLAN], latest?.[PILOT_GATE_PLAN]])
      const specChanges = useMemo(() => previous === null || latest === undefined ? [] : pilotRevisionDiff(previous.spec, latest.spec), [previous?.spec, latest?.spec])
      if (latest === undefined) return null
      const specLines = String(latest.spec ?? '').split('\n').length
      const outlineLines = String(latest[PILOT_GATE_PLAN] ?? '').split('\n').length
      const documents = pilot.documents ?? {}
      const decide = decision => onAction.run('decide', pilot.id, {
        gate: PILOT_GATE_PLAN, revision: latest.number, decision, text: decision === 'changes' ? reason.trim() : null,
      })
      const block = (label, { lines, header }) => h('div', { key: `${label} ${header}`, className: 'rb-pilot-diff' },
        h('div', { className: 'rb-pilot-hunk' }, `${label} · ${header}`),
        lines.map((line, position) => h('div', {
          key: `l${position}`, className: `rb-pilot-line rb-pilot-${line.kind}`,
        }, h('span', { className: 'rb-pilot-sign' }, line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '),
        h('span', null, line.text === '' ? ' ' : line.text))))
      return h('section', { className: 'rb-card rb-pilot-gate', 'data-pilot-gate': 'plan' },
        h('h3', { className: 'rb-section-title' }, t('pilot.gate.plan')),
        h('p', { className: 'rb-caption' }, t('pilot.gate.revision', { number: latest.number })),
        h(PilotDocumentRow, {
          key: 'spec', kind: 'spec',
          label: t(specLines === 1 ? 'pilot.gate.showSpecOne' : 'pilot.gate.showSpec', { count: specLines }),
          text: String(latest.spec ?? ''), sessionId: pilot.sessionId, path: documents.spec,
          open: showSpec, onToggle: () => setShowSpec(value => !value), preview, t,
        }),
        h(PilotDocumentRow, {
          key: 'pilot-plan', kind: 'plan',
          label: t(outlineLines === 1 ? 'pilot.gate.showPlanOne' : 'pilot.gate.showPlan', { count: outlineLines }),
          text: String(latest[PILOT_GATE_PLAN] ?? ''), sessionId: pilot.sessionId, path: documents.plan,
          open: showOutline, onToggle: () => setShowOutline(value => !value), preview, t,
        }),
        previous === null ? null : h('div', { className: 'rb-pilot-diffs' },
          h('h4', { className: 'rb-pilot-changes-title' }, t('pilot.gate.changesSince', { number: previous.number })),
          (specChanges?.length ?? 1) + (changes?.length ?? 1) === 0 ? h('p', { className: 'rb-caption' }, t('pilot.gate.noDiff')) : null,
          // A rewrite too large to diff is said so plainly; the document stays one click away.
          specChanges === null ? h('p', { className: 'rb-caption', 'data-pilot-diff-too-large': 'spec' }, t('pilot.gate.diffTooLarge', { label: t('pilot.gate.specTitle') }))
            : specChanges.map(hunk => block(t('pilot.gate.specTitle'), hunk)),
          changes === null ? h('p', { className: 'rb-caption', 'data-pilot-diff-too-large': 'plan' }, t('pilot.gate.diffTooLarge', { label: t('pilot.gate.planTitle') }))
            : changes.map(hunk => block(t('pilot.gate.planTitle'), hunk))),
        h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.gate.changesPlaceholder')),
          h('textarea', {
            className: 'rb-pilot-textarea', rows: 2, value: reason,
            onChange: event => setReason(String(event?.target?.value ?? '')),
          })),
        pilotFooter(h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-pilot-approve': pilot.id, onClick: () => decide('approve') },
            t('pilot.gate.approve')),
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || reason.trim() === '', 'data-pilot-changes': pilot.id,
            onClick: () => decide('changes'),
          }, t('pilot.gate.changes'))), footer))
    }
    /* ── Superpowers in Roadmap settings ────────────────────────────── */

    function pilotSkillsStatusText(skills, t) {
      if (skills == null) return t('pilot.skills.loading')
      const count = skills.missing?.length ?? 0
      const total = skills.skills?.length ?? 0
      if (total > 0) return t('pilot.skills.count', { installed: total - count, total })
      return count ? t('pilot.skills.partial', { count }) : t('pilot.skills.installed')
    }

    function PilotSkillsSettings({ projectId, skills, configVersion, store = null, refresh, busy = false, loadError = null, onRetry = null, roundCap = null, t }) {
      const dialog = useRef(null)
      const lock = useRef(false)
      const [working, setWorking] = useState(false)
      const [error, setError] = useState(null)
      const disabled = busy || working
      const missing = skills?.missing ?? []
      const source = skills?.source ? t('pilot.skills.source', skills.source) : null
      const run = async call => {
        if (busy || lock.current) return
        lock.current = true
        setWorking(true)
        setError(null)
        try {
          await call()
          dialog.current?.close?.()
        } catch (failure) {
          setError(failure)
        } finally {
          refresh?.()
          if (store !== null) await reloadProject(store, projectId).catch(() => {})
          lock.current = false
          setWorking(false)
        }
      }
      const open = () => {
        if (busy || lock.current || dialog.current?.open) return
        setError(null)
        dialog.current?.querySelector?.('form')?.reset()
        dialog.current?.showModal()
      }
      const cancel = () => dialog.current?.close()
      const install = event => {
        event.preventDefault()
        if (!dialog.current?.open || missing.length === 0) return
        const scope = event.currentTarget.elements.scope.value
        if (scope !== 'user' && scope !== 'project') return
        return run(() => pilotRequests.installSkills(projectId, scope, configVersion))
      }
      return h('section', { className: 'rb-settings-skills', 'data-pilot-skills': projectId },
        h('div', { className: 'rb-row rb-wrap' },
          h('div', { className: 'rb-grow' },
            h('div', { className: 'rb-label' }, t('pilot.skills.title')),
            h('p', { className: 'rb-caption' }, pilotSkillsStatusText(skills, t))),
          skills == null ? null : missing.length === 0
            ? h('input', {
                type: 'checkbox', role: 'switch', className: 'rb-settings-skills-switch', 'aria-label': t('pilot.skills.enable'),
                checked: skills.enabled === true, disabled, 'data-pilot-skills-toggle': projectId,
                onChange: event => {
                  const enabled = event.target.checked
                  return run(() => pilotRequests.setSkills(projectId, enabled, configVersion))
                },
              })
            : h('button', { type: 'button', className: 'rb-btn', disabled, 'aria-haspopup': 'dialog',
                'data-pilot-skills-install-open': '', onClick: open }, t('pilot.skills.setup'))),
        source === null ? null : h('p', { className: 'rb-caption rb-mono rb-settings-skills-pin' }, source),
        skills?.installQueued ? h('p', { className: 'rb-notice', role: 'status' }, t('pilot.skills.projectQueued')) : null,
        h(ErrorLine, { error: error ?? loadError, t }),
        loadError !== null && typeof onRetry === 'function'
          ? h('button', { type: 'button', className: 'rb-btn', onClick: () => onRetry() }, t('retry'))
          : null,
        // Read-only, as in the mockup: a pilot's goal stops after this many automatic rounds.
        Number.isInteger(roundCap) ? h('div', { className: 'rb-row rb-settings-roundcap', 'data-pilot-round-cap': String(roundCap) },
          h('div', { className: 'rb-grow' },
            h('div', { className: 'rb-label' }, t('pilot.roundCap.title')),
            h('p', { className: 'rb-caption' }, t('pilot.roundCap.hint'))),
          h('code', { className: 'rb-mono' }, String(roundCap))) : null,
        h('dialog', {
          ref: dialog, id: 'pilot-skills-install', className: 'rb-settings-skills-dialog', 'aria-labelledby': 'pilot-skills-install-title',
          onBlur: event => event.stopPropagation(),
          onCancel: event => { event.preventDefault(); cancel() },
          onKeyDown: event => { event.stopPropagation() },
        }, h('form', { onSubmit: install },
          h('h4', { id: 'pilot-skills-install-title', className: 'rb-section-title' }, t('pilot.skills.confirmTitle')),
          h('p', { className: 'rb-caption' }, t('pilot.skills.confirmHint')),
          source === null ? null : h('p', { className: 'rb-settings-skills-source rb-mono' }, source),
          h('p', { className: 'rb-caption' }, t('pilot.skills.missing', { names: missing.join(', ') })),
          h('fieldset', { disabled }, ['user', 'project'].map(scope => h('label', { key: scope, className: 'rb-row' },
            h('input', { type: 'radio', name: 'scope', value: scope, defaultChecked: scope === 'user', autoFocus: scope === 'user' }),
            t(`pilot.skills.${scope}`)))),
          h(ErrorLine, { error, t }),
          h('div', { className: 'rb-row rb-settings-skills-actions' },
            h('button', { type: 'button', className: 'rb-btn', onClick: cancel,
              'data-pilot-skills-install-cancel': '' }, t('pilot.skills.cancel')),
            h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: disabled || !missing.length,
              'data-pilot-skills-install-confirm': '' },
            t(missing.length === 1 ? 'pilot.skills.confirmOne' : 'pilot.skills.confirmMany', { count: missing.length }))))))
    }
    /* ── pilot milestone card in Running (docs/superpowers/specs/2026-12-04-pilot-running-card-design.md) ── */

    /** Merge outcomes that send the pilot back to work. */
    const PILOT_FAILED_MERGES = ['conflict', 'check-failed', 'blocked']
    /** What a pilot teardown touches, in report order. */
    const PILOT_CLEANUP_ITEMS = ['worktree', 'branch', 'session']
    /** The card action for each gate step. */
    const PILOT_GATE_ACTION = { asking: 'answer', awaiting_approval: 'review-plan', awaiting_review: 'review-merge' }

    /** Teardown items a done pilot kept. */
    function pilotCleanupKept(pilot) {
      return PILOT_CLEANUP_ITEMS.filter(name => pilot?.cleanup?.[name]?.state === 'kept')
    }

    /** A done pilot whose teardown kept something that the human has not dismissed. */
    function pilotCleanupPending(pilot) {
      return pilot?.phase === 'done' && pilot.cleanup !== null && typeof pilot.cleanup === 'object'
        && (pilot.cleanup.dismissedAt ?? null) === null && pilotCleanupKept(pilot).length > 0
    }

    /**
     * The status block of one pilot card, or null while the pilot works on its own.
     * First match wins: cleanup, input, blocked, failed merge, stopped.
     */
    function pilotCardStatus(pilot, t) {
      if (pilot === null || typeof pilot !== 'object') return null
      if (pilotCleanupPending(pilot)) {
        const why = pilotCleanupKept(pilot)
          .map(name => t(`pilot.cleanup.kept.${name}`, { reason: String(pilot.cleanup[name].message ?? '') }))
          .join('\n')
        return { kind: 'cleanup', title: t('pilot.card.cleanup'), why, action: 'retry', secondary: 'dismiss' }
      }
      if (PILOT_GATE_STEPS.includes(pilot.phase)) {
        return { kind: 'input', title: t('pilot.card.input'), why: pilotAttentionWhy(pilot, t), action: PILOT_GATE_ACTION[pilot.phase], secondary: null }
      }
      if (pilot.phase === 'blocked') {
        return { kind: 'blocked', title: t('pilot.card.blocked'), why: String(pilot.blockerReason ?? ''), action: 'open', secondary: 'resume' }
      }
      if (pilot.phase === 'implementing' && PILOT_FAILED_MERGES.includes(pilot.lastMerge?.outcome)) {
        return { kind: 'blocked', title: t('pilot.card.mergeFailed'), why: String(pilot.lastMerge.text ?? ''), action: 'open', secondary: null }
      }
      if (pilot.phase === 'paused') {
        return { kind: 'stopped', title: t('pilot.card.stopped'), why: t('pilot.phase.paused'), action: 'resume', secondary: 'open' }
      }
      // `merging` is the board's own step: re-arming the goal there would message a session mid-merge.
      if (pilot.goalDisarmed === true && PILOT_AGENT_STEPS.includes(pilot.phase) && pilot.phase !== 'merging') {
        return { kind: 'stopped', title: t('pilot.card.stopped'), why: t('pilot.disarmed'), action: 'resume', secondary: 'open' }
      }
      return null
    }

    /** Cleanup and the merge notice speak through these two calls, separate from the drawer's. */
    const pilotCleanupRequests = {
      retry: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/cleanup`, { method: 'POST' }),
      dismiss: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/cleanup/dismiss`, { method: 'POST' }),
    }

    /** Whether a card's task list is open, per project and milestone, in this browser. */
    const PILOT_CARD_KEY = 'dsh-roadmap-board.pilot-card'
    function readPilotCardOpen(projectId, milestoneId) {
      try {
        return globalThis.localStorage?.getItem(`${PILOT_CARD_KEY}.${projectId}.${milestoneId}`) === '1'
      } catch {
        return false
      }
    }
    function writePilotCardOpen(projectId, milestoneId, open) {
      try {
        globalThis.localStorage?.setItem(`${PILOT_CARD_KEY}.${projectId}.${milestoneId}`, open ? '1' : '0')
      } catch {
        // Private mode or a full quota: the choice holds for this page only.
      }
    }

    const PILOT_CARD_ICON = { input: 'alert', blocked: 'ban', stopped: 'flag', cleanup: 'alert' }

    function PilotCardStatus({ status, busy = false, onAction, t }) {
      const urgent = status.kind === 'input' || status.kind === 'blocked'
      // aria-disabled, not disabled: a pressed button keeps focus while its request runs (as in the drawer).
      const button = (action, primary) => h('button', {
        type: 'button', className: `rb-btn${primary ? ' rb-btn-primary' : ''}`, 'aria-disabled': busy ? 'true' : undefined, 'data-pilot-card-action': action,
        onClick: () => { if (!busy) onAction(action) },
      }, t(`pilot.card.action.${action}`))
      return h('div', { className: `rb-pilot-card-status rb-pilot-card-status-${status.kind}`, role: urgent ? 'alert' : 'status' },
        h('strong', null, h(Glyph, { name: PILOT_CARD_ICON[status.kind], size: 12 }), status.title),
        status.why === '' ? null : h('p', { className: 'rb-pilot-card-why' }, status.why),
        h('span', { className: 'rb-row rb-wrap' },
          button(status.action, status.kind === 'input' || status.kind === 'cleanup'),
          status.secondary === null ? null : button(status.secondary, false)))
    }

    /** One active pilot in Running: header (the expand toggle), status block, task rows, footer. */
    function PilotRunningCard({ card, selectedId = null, actions, forge = null, t }) {
      const { pilot } = card
      const [stored, setStored] = useState(() => readPilotCardOpen(pilot.projectId, card.id))
      // A search opens the card for its matches; closing it then holds only for that same set of matches.
      const [closedFor, setClosedFor] = useState(null)
      const matchKey = card.matches.join(',')
      const searching = card.matches.length > 0
      const open = !card.cleanupOnly && (searching ? closedFor !== matchKey : stored)
      // M17.2: a host-refused PR/MR merge is the pilot's status and its reason.
      const forgeStatus = pilotForgeFailureStatus(pilot, forge?.data ?? null, t)
      const status = pilotCardStatus(pilot, t) ?? forgeStatus
      const percent = card.total === 0 ? 0 : Math.round((card.done / card.total) * 100)
      const listId = `rb-pilot-card-${card.id}`
      const press = action => {
        // A forge failure's Retry or Send back belongs to the forge, not the local cleanup.
        if (forgeStatus !== null && (action === 'retry' || action === 'back')) {
          actions?.forge?.(action, pilot)
          return
        }
        const name = Object.values(PILOT_GATE_ACTION).includes(action) ? 'open' : action
        actions?.[name]?.(pilot)
      }
      const toggle = () => {
        if (searching) {
          setClosedFor(closedFor === matchKey ? null : matchKey)
          return
        }
        const next = !stored
        writePilotCardOpen(pilot.projectId, card.id, next)
        setStored(next)
      }
      const head = [
        h('span', { key: 'top', className: 'rb-pilot-card-row' },
          h('span', { className: 'rb-kb-tag' }, card.id),
          h('span', { className: 'rb-pilot-card-kind' }, t('pilot.card.kind')),
          card.cleanupOnly ? null : h('span', { className: 'rb-pilot-card-chev' }, h(Glyph, { name: open ? 'chevronDown' : 'chevron', size: 12 }))),
        h('span', { key: 'title', className: 'rb-pilot-card-title', title: card.title }, card.title),
        card.cleanupOnly ? null : h('span', { key: 'step', className: 'rb-pilot-card-row' },
          h('span', { className: 'rb-pilot-step', 'data-pilot-step': pilot.phase },
            h('span', { className: 'rb-pilot-card-dot', 'aria-hidden': 'true' }), pilotStepLabel(pilot.phase, t)),
          h('span', { className: 'rb-caption' }, t('pilot.milestonesProgress', { done: card.done, total: card.total }))),
        card.cleanupOnly ? null : h('span', { key: 'bar', className: `rb-pilot-progress${card.provisional.length > 0 ? ' rb-pilot-card-prov' : ''}`, 'aria-hidden': 'true' },
          h('span', { style: { width: `${percent}%` } })),
        card.current === null ? null : h('span', { key: 'now', className: 'rb-caption rb-pilot-card-now' },
          t('pilot.card.now', { id: card.current.task.id, title: String(card.current.task.title ?? '') })),

      ]
      return h('article', {
        className: `rb-pilot-card ${card.swatch}${status === null ? '' : ` rb-pilot-card-${status.kind}`}`,
        'data-pilot-card': card.id, 'aria-label': t('pilot.card.label', { id: card.id, title: card.title }),
      },
      card.cleanupOnly
        ? h('div', { className: 'rb-pilot-card-head' }, head)
        : h('button', {
          type: 'button', className: 'rb-pilot-card-head', 'aria-expanded': open, 'aria-controls': open ? listId : undefined,
          title: t('pilot.card.toggle', { id: card.id }), onClick: toggle,
        }, head),
      // The PR/MR link is a sibling of the toggle button, never inside it.
      card.changeRequest === null || card.changeRequest === undefined ? null
        : h('div', { className: 'rb-pilot-card-row rb-pilot-card-link' }, h(ChangeRequestLink, { row: card.changeRequest, sessionId: pilot.sessionId ?? null, compact: true, openPanel: forge?.openPanel, t })),
      status === null ? null : h(PilotCardStatus, { status, busy: actions?.busy != null, onAction: press, t }),
      !open ? null : h('ul', { id: listId, className: 'rb-pilot-card-tasks' }, card.rows.map(row => {
        const id = row.task.id
        const title = String(row.task.title ?? '')
        return h('li', { key: id, className: card.matches.includes(id) ? 'rb-pilot-card-match' : undefined },
          h('button', {
            type: 'button', className: 'rb-btn rb-pilot-card-taskrow', 'data-kanban-task': id,
            'aria-current': selectedId === id ? 'true' : undefined, onClick: () => actions?.openTask?.(id),
          },
          h('span', { className: 'rb-mono' }, id),
          h('span', { className: 'rb-pilot-card-tasktitle', title }, title),
          card.provisional.includes(id)
            ? h('span', { className: 'rb-badge rb-st-done', title: t('pilot.milestonesProvisional') },
              h('span', { className: 'rb-dot', 'aria-hidden': 'true' }), t('pilot.milestoneDoneUnmerged'))
            : h(StatusBadge, { status: row.task.status, t })))
      })),
      card.cleanupOnly ? null : h('div', { className: 'rb-pilot-card-foot' },
        typeof actions?.chat === 'function'
          ? h('button', { type: 'button', className: 'rb-btn', 'data-pilot-card-action': 'chat', onClick: () => actions.chat(pilot) },
            h(Glyph, { name: 'chat', size: 12 }), t('pilot.chat'))
          : null,
        h('button', { type: 'button', className: 'rb-btn', 'data-pilot-card-action': 'open', onClick: () => actions?.open?.(pilot) }, t('pilot.card.action.open')),
        h('span', { className: 'rb-mono rb-caption rb-pilot-card-branch', title: String(pilot.branch ?? '') }, String(pilot.branch ?? ''))))
    }

    /**
     * One notice per pilot that this board saw active and now reads as done with
     * a clean teardown. A kept item shows the cleanup card instead. Mutates `seen`.
     */
    function pilotMergeNotices(seen, pilots, t) {
      const notices = []
      for (const pilot of Array.isArray(pilots) ? pilots : []) {
        if (!['done', 'aborted'].includes(pilot?.phase)) {
          seen.add(pilot.id)
          continue
        }
        if (!seen.has(pilot.id) || pilot.phase !== 'done' || pilot.cleanup === null || typeof pilot.cleanup !== 'object') continue
        seen.delete(pilot.id)
        if (pilotCleanupKept(pilot).length > 0) continue
        const cleanup = PILOT_CLEANUP_ITEMS.map(name => t(`pilot.cleanup.${pilot.cleanup[name]?.state === 'absent' ? 'absent' : 'removed'}.${name}`)).join(', ')
        notices.push(t('pilot.card.mergedNotice', { id: pilot.milestoneId, text: String(pilot.lastMerge?.text ?? ''), cleanup }))
      }
      return notices
    }

    /** What the Running card's buttons do on this board, plus the one-time merge notice. */
    function usePilotCardActions({ pilots, compact, projectId, onOpenFull, showPilot, openSession, openTask, refresh, setNotice, setActionError, t, forge = null }) {
      const [busy, setBusy] = useState(null)
      const seen = useRef(new Set())
      useEffect(() => {
        const notices = pilotMergeNotices(seen.current, pilots, t)
        if (notices.length > 0) setNotice(notices.join('\n'))
      }, [pilots])
      const call = async (pilot, name, send) => {
        if (busy !== null) return
        setBusy(`${name}:${pilot.id}`)
        setActionError(null)
        try {
          await send(pilot.id)
          refresh()
        } catch (error) {
          setActionError(error)
        } finally {
          setBusy(null)
        }
      }
      return {
        busy,
        open: pilot => (compact ? onOpenFull?.(projectId, pilot.id) : showPilot(pilot.id)),
        openTask,
        chat: typeof openSession === 'function' ? pilot => openSession(pilot.sessionId) : undefined,
        resume: pilot => call(pilot, 'resume', pilotRequests.resume),
        retry: pilot => call(pilot, 'retry', pilotCleanupRequests.retry),
        dismiss: pilot => call(pilot, 'dismiss', pilotCleanupRequests.dismiss),
        // M17.2: the forge's Retry and Send back from the card's status.
        forge: (kind, pilot) => call(pilot, `forge-${kind}`, id => forge?.forge?.(kind, id)),
      }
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
        !pending && commit === null && Number.isInteger(proposal?.resultVersion) ? h('p', { className: 'rb-caption rb-mono' }, t('master.resultVersion', { version: proposal.resultVersion })) : null,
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
    /* ── PR/MR through the DSH forge (M17.2; docs/features/forge-sync.md) ─── */

    /** The DSH Session panel opener, bound once per apply (client/900-registration.js). */
    let forgePanelPort = null
    function setForgePanelPort(port) { forgePanelPort = port }

    /**
     * The project's sync setting and PR/MR rows (`GET /projects/:id/change-requests`).
     * Read on mount, when the board view moved (throttled), after every forge
     * action and on a slow timer; a failed read keeps the last data.
     */
    function useForgeSync(view) {
      const projectId = view?.project?.projectId ?? null
      const updatedAt = Number(view?.updatedAt ?? 0)
      const [state, setState] = useState({ data: null, error: null, ready: false, projectId: null })
      const bump = useRef(null)
      if (bump.current === null) bump.current = { listeners: new Set(), value: 0 }
      const subscribeAttempt = useCallback((listener) => {
        bump.current.listeners.add(listener)
        return () => bump.current.listeners.delete(listener)
      }, [])
      const attempt = useSyncExternalStore(subscribeAttempt, () => bump.current.value, () => bump.current.value)
      const retry = useCallback(() => {
        bump.current.value += 1
        for (const listener of [...bump.current.listeners]) listener()
      }, [])
      const last = useRef({ projectId: null, at: 0, inflight: false })
      const mounted = useRef(true)
      const load = useCallback((force = false) => {
        if (projectId === null) return Promise.resolve()
        const now = Date.now()
        if (!force && last.current.projectId === projectId && now - last.current.at < 5000) return Promise.resolve()
        last.current = { projectId, at: now, inflight: true }
        return request(`/projects/${encodeURIComponent(projectId)}/change-requests`).then(
          (data) => {
            last.current.inflight = false
            if (mounted.current && last.current.projectId === projectId) setState({ data, error: null, ready: true, projectId })
            return data
          },
          (error) => {
            last.current.inflight = false
            if (mounted.current && last.current.projectId === projectId) {
              // Keep the earlier data only when it belongs to this same project.
              setState(current => current.projectId === projectId
                ? { data: current.data, error, ready: current.ready, projectId }
                : { data: null, error, ready: false, projectId })
            }
            return undefined
          },
        )
      }, [projectId])
      useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])
      useEffect(() => {
        if (projectId === null) return undefined
        let cancelled = false
        last.current = { projectId: null, at: 0, inflight: false }
        load(true)
        const timer = setInterval(() => { if (!cancelled) load(true) }, 60_000)
        return () => { cancelled = true; clearInterval(timer) }
      }, [projectId, attempt, load])
      // The board view moves after create/claim/submit and after actions: follow it, throttled.
      useEffect(() => {
        if (projectId !== null) load(false)
      }, [projectId, updatedAt, load])
      return {
        // Until the first read lands, cards get `{ unresolved: true }` from the handlers and fail closed.
        // A result belongs to the project it was read for: another project's data
        // never rides along through a switch (the hook is mounted per board, not re-keyed).
        data: state.projectId === projectId ? state.data : null,
        ready: state.projectId === projectId && state.ready === true,
        error: state.projectId === projectId ? state.error : null,
        refresh: () => load(true),
        // Adopt one row from an action (its view arrives on the stream).
        adopt: (row) => {
          if (row === null || row === undefined) return
          setState(current => (current.projectId !== projectId ? current : { error: current.error, ready: current.ready, projectId: current.projectId, data: (() => {
            const base = current.data ?? { syncMode: 'origin', changeRequests: [] }
            const rows = (base.changeRequests ?? []).filter(entry => !(entry.subject === row.subject && entry.subjectId === row.subjectId))
            return { ...base, changeRequests: [...rows, row] }
          })() }))
        },
        retry,
        setData: data => setState(current => ({ data, error: current.error })),
      }
    }

    /** One stored PR/MR row of a task (`task` + task id) or a pilot (`pilot` + pilot id). */
    function forgeRowFor(data, subject, subjectId) {
      return (data?.changeRequests ?? []).find(row => row.subject === subject && row.subjectId === subjectId) ?? null
    }

    /** Human text for a row's state and checks. */
    function forgeLinkState(row, t) {
      if (row === null || row === undefined) return []
      // DSH reports a draft as `state: 'open'` with `draft: true`.
      const shown = row.state === 'open' && row.draft === true ? 'draft' : row.state === 'none' ? 'open' : row.state
      const states = [t(`forge.state.${shown}`)]
      if (row.state === 'open') {
        if (row.checksRollup === 'pending') states.push(t('forge.state.pending'))
        if (row.checksRollup === 'failure') states.push(t('forge.state.failing'))
        if (row.reviewDecision === 'changes-requested') states.push(t('forge.state.changes'))
      }
      return states
    }

    /** `dsh-resource://forge-changes/<session>/change/<url>` (the forge panel's changes tab). */
    function forgeChangesAddress(sessionId, url) {
      return `dsh-resource://forge-changes/${encodeURIComponent(String(sessionId))}/change/${encodeURIComponent(String(url))}`
    }

    /**
     * Open a PR/MR in the DSH Session panel: show the board Session, wait for the
     * right sidebar to mount it (briefly) and open the forge changes tab; any
     * unavailable service or failure falls back to the host page in a new tab.
     * @param {any} ctx client root context
     * @returns {(sessionId: string|null, url: string) => { mode: 'panel'|'browser' }}
     */
    function bindForgePanel(ctx) {
      const get = name => (typeof ctx?.get === 'function' ? ctx.get(name) : ctx?.[name])
      return (sessionId, url) => {
        const text = String(url ?? '')
        if (text === '') return { mode: 'browser' }
        const fallback = () => {
          globalThis.window?.open?.(text, '_blank', 'noopener,noreferrer')
          return { mode: 'browser' }
        }
        try {
          const workspace = get('uiWorkspace')
          const sidebar = get('sidebarRight')
          if (typeof sessionId !== 'string' || sessionId === '' || typeof workspace?.openSession !== 'function'
            || typeof sidebar?.openResource !== 'function') return fallback()
          workspace.openSession(sessionId)
          const address = forgeChangesAddress(sessionId, text)
          const mounted = sidebar.mounted?.getSnapshot?.()
          if (mounted === sessionId) {
            sidebar.openResource(address)
            return { mode: 'panel' }
          }
          // The panel mounts after the Session shows; retry briefly instead of racing it.
          let tries = 0
          const timer = setInterval(() => {
            tries += 1
            try {
              if (sidebar.mounted?.getSnapshot?.() === sessionId) {
                clearInterval(timer)
                sidebar.openResource(address)
              } else if (tries >= 30) {
                clearInterval(timer)
                globalThis.window?.open?.(text, '_blank', 'noopener,noreferrer')
              }
            } catch {
              clearInterval(timer)
              globalThis.window?.open?.(text, '_blank', 'noopener,noreferrer')
            }
          }, 100)
          return { mode: 'panel' }
        } catch {
          return fallback()
        }
      }
    }

    /** HTTP calls of the forge feature. */
    const forgeRequests = {
      status: projectId => request(`/projects/${encodeURIComponent(projectId)}/change-requests`),
      open: (projectId, taskId) => request(`/tasks/${encodeURIComponent(taskId)}/change-request`, { method: 'POST', body: { projectId } }),
      merge: (projectId, taskId, body) => request(`/tasks/${encodeURIComponent(taskId)}/change-request/merge`, { method: 'POST', body: { projectId, ...(body ?? {}) } }),
      retry: (projectId, taskId, body) => request(`/tasks/${encodeURIComponent(taskId)}/change-request/retry`, { method: 'POST', body: { projectId, ...(body ?? {}) } }),
      openPilot: pilotId => request(`/pilot/runs/${encodeURIComponent(pilotId)}/change-request`, { method: 'POST', body: {} }),
      mergePilot: (pilotId, body) => request(`/pilot/runs/${encodeURIComponent(pilotId)}/change-request/merge`, { method: 'POST', body: { ...(body ?? {}) } }),
      retryPilot: (pilotId, body) => request(`/pilot/runs/${encodeURIComponent(pilotId)}/change-request/retry`, { method: 'POST', body: { ...(body ?? {}) } }),
      returnPilot: (pilotId, text) => request(`/pilot/runs/${encodeURIComponent(pilotId)}/change-request/return`, { method: 'POST', body: { text: String(text ?? '') } }),
    }

    /** The PR/MR link with its state; click opens the DSH Session panel (or the host page). */
    function ChangeRequestLink({ row, sessionId, compact = false, openPanel, t }) {
      if (row === null || row === undefined || typeof row.url !== 'string' || row.url === '') return null
      // A done task has no claimant any more: the Session recorded on the row still opens the panel.
      const session = typeof sessionId === 'string' && sessionId !== '' ? sessionId : row.sessionId ?? null
      const states = forgeLinkState(row, t)
      const label = row.number === null || row.number === undefined ? 'PR/MR' : t('forge.link', { number: row.number })
      return h('button', {
        type: 'button', className: `rb-btn rb-btn-link rb-forge-link${compact ? ' rb-forge-link-compact' : ''}`,
        'data-forge-link': row.url, title: row.url, 'aria-label': `${label} — ${states.join(', ')}`,
        onClick: () => { if (typeof openPanel === 'function') openPanel(session, row.url) },
      },
      h('span', { className: 'rb-mono' }, label),
      states.map(state => h('span', { key: state, className: 'rb-forge-chip', 'data-forge-state': state }, state)))
    }

    /**
     * The Session a task's PR/MR link opens: its claimant, else its most recent
     * chat Session (the ledger lists the newest first), else null so the link
     * falls back to the Session recorded on the PR/MR row.
     */
    function taskSessionOf(task) {
      const chats = Array.isArray(task?.chatSessionIds) ? task.chatSessionIds.filter(id => typeof id === 'string' && id !== '') : []
      return task?.claim?.sessionId ?? chats[0] ?? null
    }

    /** A failed forge action: the code host's reason and Retry. */
    function ForgeFailure({ row, busy = false, onRetry, t }) {
      if (row === null || row === undefined || row.retryable !== true) return null
      const reason = String(row.lastAction?.reason ?? '')
      return h('div', { className: 'rb-notice rb-notice-error rb-forge-failure', role: 'alert', 'data-forge-failure': row.url ?? '' },
        h('p', { className: 'rb-forge-reason' }, t('forge.failed', { reason })),
        h('button', {
          type: 'button', className: 'rb-btn', disabled: busy === true, 'data-forge-retry': row.subjectId,
          onClick: () => { if (typeof onRetry === 'function') onRetry(row) },
        }, busy === true ? t('forge.retrying') : t('forge.retry')))
    }

    /** Why PR/MRs cannot be opened here, or null when they can. */
    function forgeUnavailable(data, t) {
      const forge = data?.forge
      if (data !== null && data !== undefined && forge?.available === true) return null
      const reason = forge?.reason ?? 'bundle-missing'
      return t(`forge.unavailable.${reason}`, { name: data?.remote?.name ?? 'origin', url: data?.remote?.url ?? '' })
    }

    /**
     * Merge consent: the exact PR/MR, remote, host, branch, base, worktree and
     * (for a pilot) tested commit this confirmation merges — what the human saw.
     */
    function ForgeMergeConfirmation({ confirmation, busy = false, onConfirm, onCancel, t }) {
      const row = confirmation?.row ?? {}
      const host = row.host ?? ''
      const worktree = confirmation?.worktree ?? null
      return h('div', { className: 'rb-card rb-forge-confirm', role: 'group', 'aria-label': t('forge.mergeTitle', { host }) },
        h('h4', { className: 'rb-section-title' }, t('forge.mergeTitle', { host })),
        h('p', { className: 'rb-caption' },
          t('forge.mergeSteps', {
            branch: row.branch ?? '', host, remote: confirmation?.remote ?? 'origin', base: confirmation?.baseBranch ?? 'main',
            worktree: worktree ?? t('forge.noWorktree'),
          })),
        row.url ? h('p', { className: 'rb-caption rb-mono', 'data-forge-confirm-url': row.url }, row.url) : null,
        confirmation?.testedAt ? h('p', { className: 'rb-caption rb-mono' }, t('pilot.gate.testedCommit', { commit: String(confirmation.testedAt).slice(0, 7) })) : null,
        h('p', { className: 'rb-caption' }, t('forge.mergeNote', { remote: confirmation?.remote ?? 'origin', base: confirmation?.baseBranch ?? 'main' })),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'data-forge-merge-confirm': row.subjectId ?? '', onClick: onConfirm },
            busy ? t('forge.merging') : t('forge.mergeAction')),
          h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: onCancel }, t('forge.cancel'))))
    }

    /**
     * A task in review, in origin mode: Open PR/MR, Merge through the code host,
     * the link and state, and the code host's reason with Retry. The local merge
     * actions are never rendered here.
     */
    function ForgeTaskReview({ task, project, data, row, busy = false, t, onChange, openPanel }) {
      const [confirming, setConfirming] = useState(false)
      useEffect(() => { if (task?.status !== 'review') setConfirming(false) }, [task?.status])
      const unavailable = forgeUnavailable(data, t)
      // Open PR/MR stays available until an open request exists; a closed one can be
      // replaced (the Host finds nothing for its head and creates a new PR/MR).
      const live = row !== null && row !== undefined && row.number !== null && row.number !== undefined && row.state === 'open'
      const call = (action) => { if (!busy) onChange?.(action) }
      // The human just confirmed this exact state: its current consent token goes with the merge.
      const confirmMerge = () => { if (!busy) onChange?.('merge', { confirmation: task?.integrationToken }) }
      return h('div', { className: 'rb-forge-review', 'data-forge-review': task?.id ?? '' },
        row === null || row === undefined ? null : h('div', { className: 'rb-row rb-wrap' }, h(ChangeRequestLink, { row, sessionId: taskSessionOf(task), openPanel, t })),
        unavailable === null ? null : h('p', { className: 'rb-notice rb-notice-error', 'data-forge-unavailable': data?.forge?.reason ?? '' }, unavailable),
        // A failed Merge's Retry re-merges, so it carries the current consent too.
        h(ForgeFailure, { row, busy, onRetry: () => { if (!busy) onChange?.('retry', { confirmation: task?.integrationToken }) }, t }),
        row?.stateError === null || row?.stateError === undefined ? null : h('p', { className: 'rb-caption rb-forge-state-error', 'data-forge-state-error': '' }, row.stateError),
        confirming ? h(ForgeMergeConfirmation, {
          confirmation: {
            row: { ...row, branch: row?.branch ?? task?.target?.branch, host: row?.host ?? data?.forge?.host, subjectId: task?.id },
            remote: data?.remoteName ?? 'origin', baseBranch: project?.baseBranch ?? 'main', worktree: task?.target?.worktree ?? null,
          },
          busy, onConfirm: () => { setConfirming(false); confirmMerge() }, onCancel: () => setConfirming(false), t,
        }) : null,
        h('div', { className: 'rb-row rb-wrap' },
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy === true || unavailable !== null || live,
            'data-forge-open': task?.id ?? '', onClick: () => call('open'),
          }, busy ? t('forge.opening') : t('forge.open')),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy === true || unavailable !== null || confirming,
            'data-forge-merge': task?.id ?? '', onClick: () => setConfirming(true),
          }, busy ? t('forge.merging') : t('forge.mergeAction'))))
    }

    /**
     * A milestone pilot's final review in origin mode: Open PR/MR, Merge through
     * the code host (the pilot's own confirmation token), the link, Request
     * changes, and — while the host holds the merge — its reason with Retry or
     * Send back.
     */
    function ForgePilotReview({ pilot, project, data, busy = false, busyAction = null, t, onAction, openPanel }) {
      const row = forgeRowFor(data, 'pilot', pilot?.id)
      return pilot?.phase === 'merging'
        ? h(ForgePilotMerging, { pilot, data, row, busy, t, onAction, openPanel })
        : h(ForgePilotConsent, { pilot, project, data, row, busy, busyAction, t, onAction, openPanel })
    }

    function ForgePilotConsent({ pilot, project, data, row, busy, busyAction, t, onAction, openPanel }) {
      const [confirming, setConfirming] = useState(false)
      const [reason, setReason] = useState('')
      const review = Array.isArray(pilot?.reviews) ? pilot.reviews.at(-1) : null
      const run = Array.isArray(pilot?.qaRuns) ? pilot.qaRuns.at(-1) : null
      const unavailable = forgeUnavailable(data, t)
      const hasToken = typeof pilot?.confirmation === 'string' && pilot.confirmation.length > 0
      const live = row?.state === 'open'
      const runAction = (kind, body) => { if (!busy) onAction?.(kind, pilot?.id, body) }
      return h('section', { className: 'rb-card rb-pilot-gate rb-forge-pilot-gate', 'data-forge-pilot-gate': 'review' },
        h('h3', { className: 'rb-section-title' }, t('pilot.gate.review')),
        review === null ? null : h('p', { className: 'rb-caption' }, t('pilot.gate.reviewCode', { verdict: review.verdict, commit: String(review.commit).slice(0, 7) })),
        run === null ? null : h('p', { className: 'rb-caption' }, t('pilot.gate.reviewQa', { verdict: run.verdict, commit: String(run.commit).slice(0, 7) })),
        row === null ? null : h('div', { className: 'rb-row rb-wrap' }, h(ChangeRequestLink, { row, sessionId: pilot?.sessionId ?? null, openPanel, t })),
        unavailable === null ? null : h('p', { className: 'rb-notice rb-notice-error', 'data-forge-unavailable': data?.forge?.reason ?? '' }, unavailable),
        // Awaiting review, only a failed Open is retryable: any merge failure left on
        // the row belongs to an earlier attempt (a merge that starts moves the pilot to
        // `merging`), and its Retry would be refused, so it is not offered.
        h(ForgeFailure, { row: row?.lastAction?.kind === 'open' ? row : null, busy, onRetry: () => runAction('retry', { confirmation: pilot?.confirmation }), t }),
        confirming ? h(ForgeMergeConfirmation, {
          confirmation: {
            row: { ...row, branch: row?.branch ?? pilot?.branch, host: row?.host ?? data?.forge?.host, subjectId: pilot?.id },
            remote: data?.remoteName ?? 'origin', baseBranch: project?.baseBranch ?? 'main', worktree: pilot?.worktree ?? null,
            testedAt: run?.commit ?? null,
          },
          busy, token: pilot?.confirmation, onConfirm: () => runAction('merge', { confirmation: pilot?.confirmation }), onCancel: () => setConfirming(false), t,
        }) : null,
        h('label', { className: 'rb-pilot-field' },
          h('span', { className: 'rb-caption' }, t('pilot.gate.changesPlaceholder')),
          h('textarea', { className: 'rb-pilot-textarea', rows: 2, value: reason, onChange: event => setReason(String(event?.target?.value ?? '')) })),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || unavailable !== null || live || pilot?.phase !== 'awaiting_review',
            'data-forge-open-pilot': pilot?.id ?? '', onClick: () => runAction('open'),
          }, busyAction === 'open' ? t('forge.opening') : t('forge.pilot.open', { milestone: pilot?.milestoneId ?? '' })),
          h('button', {
            type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy || unavailable !== null || confirming || !hasToken || pilot?.phase !== 'awaiting_review',
            'data-forge-merge-pilot': pilot?.id ?? '', onClick: () => setConfirming(true),
          }, busyAction === 'merge' ? t('forge.merging') : t('forge.pilot.merge', { host: row?.host ?? data?.forge?.host ?? '' })),
          h('button', {
            type: 'button', className: 'rb-btn', disabled: busy || reason.trim() === '',
            'data-forge-changes': pilot?.id ?? '', onClick: () => runAction('changes', { text: reason.trim() }),
          }, t('pilot.gate.changes'))))
    }

    function ForgePilotMerging({ pilot, data, row, busy, t, onAction, openPanel }) {
      const [reason, setReason] = useState('')
      const [askBack, setAskBack] = useState(false)
      const runAction = kind => { if (!busy) onAction?.(kind, pilot?.id, kind === 'return' ? { text: reason.trim() } : undefined) }
      return h('section', { className: 'rb-card rb-pilot-gate rb-forge-pilot-gate', 'data-forge-pilot-gate': 'merging' },
        h('h3', { className: 'rb-section-title' }, t('forge.pilot.waiting', { host: row?.host ?? data?.forge?.host ?? '' })),
        row === null ? null : h('div', { className: 'rb-row rb-wrap' }, h(ChangeRequestLink, { row, sessionId: pilot?.sessionId ?? null, openPanel, t })),
        h(ForgeFailure, { row, busy, onRetry: () => runAction('retry'), t }),
        row?.retryable !== true ? null : (askBack ? h('div', { className: 'rb-forge-return' },
          h('label', { className: 'rb-pilot-field' },
            h('span', { className: 'rb-caption' }, t('forge.pilot.backPlaceholder')),
            h('textarea', { className: 'rb-pilot-textarea', rows: 2, value: reason, onChange: event => setReason(String(event?.target?.value ?? '')) })),
          h('div', { className: 'rb-row' },
            h('button', { type: 'button', className: 'rb-btn', disabled: busy, 'data-forge-return-send': pilot.id, onClick: () => runAction('return') }, t('forge.pilot.back')),
            h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: () => setAskBack(false) }, t('forge.cancel'))))
          : h('button', { type: 'button', className: 'rb-btn', 'data-forge-return': pilot.id, onClick: () => setAskBack(true) }, t('forge.pilot.back'))))
    }

    /** The pilot gate wrapper: the forge gate in origin mode, the local one otherwise. */
    function PilotForgeGate({ pilot, project, data, busy, busyAction, t, onAction, footer, openPanel }) {
      // Origin, or not known yet (unresolved): the local merge gate only shows once the setting says local.
      if (data !== null && data !== undefined && data.unresolved !== true && data.syncMode !== 'origin') {
        return h(PilotReviewGate, { pilot, project, busy, busyAction, onAction, footer, t })
      }
      const forge = h(ForgePilotReview, {
        pilot, project, data, busy, busyAction, t, openPanel,
        onAction: (kind, pilotId, body) => (kind === 'changes'
          ? onAction?.run?.('decide', pilotId, { gate: 'review', decision: 'changes', text: body?.text })
          : onAction?.forge?.(kind, pilotId, body)),
      })
      return footer != null && typeof createPortal === 'function' ? h(React.Fragment, null, forge, footer) : forge
    }

    /** A failure status for a pilot whose PR/MR merge the host refused. */
    function pilotForgeFailureStatus(pilot, forge, t) {
      if (pilot?.phase !== 'merging') return null
      const row = forgeRowFor(forge, 'pilot', pilot.id)
      if (row?.retryable !== true) return null
      return { kind: 'blocked', title: t('pilot.card.forgeFailed'), why: String(row.lastAction?.reason ?? ''), action: 'retry', secondary: 'back' }
    }

    /**
     * The sync setting in the board's settings popover. It saves through
     * `onSave(projectId, patch)` (the board's own settings request) and keeps
     * the fields it saved, so the reload after the save does not revert them.
     */
    function ForgeSyncSettings({ view, data, busy = false, onSave = null, t }) {
      const [error, setError] = useState(null)
      const current = data?.syncMode ?? 'local'
      const [syncMode, setSyncMode] = useState(current)
      const [remoteName, setRemoteName] = useState(data?.remoteName ?? 'origin')
      const [saving, setSaving] = useState(false)
      const [notice, setNotice] = useState(null)
      useEffect(() => {
        setSyncMode(current)
        setRemoteName(data?.remoteName ?? 'origin')
      }, [current, data?.remoteName])
      const save = (event) => {
        event?.preventDefault?.()
        const projectId = view?.project?.projectId
        if (projectId === undefined || typeof onSave !== 'function') return
        const patch = {}
        if (syncMode !== current) patch.syncMode = syncMode
        const remote = remoteName.trim()
        if (remote !== '' && remote !== (data?.remoteName ?? 'origin')) patch.remoteName = remote
        if (Object.keys(patch).length === 0) return
        patch.baseConfigVersion = view?.project?.configVersion
        setSaving(true)
        setNotice(null)
        setError(null)
        Promise.resolve(onSave(projectId, patch)).then(
          () => {
            setSaving(false)
            setNotice(t('forge.sync.saved'))
            setSyncMode(patch.syncMode ?? current)
            if (patch.remoteName !== undefined) setRemoteName(patch.remoteName)
          },
          (failure) => { setSaving(false); setError(failure) },
        )
      }
      const unavailable = forgeUnavailable(data, t)
      return h('div', { className: 'rb-forge-settings', 'data-forge-settings': '', role: 'group', 'aria-label': t('forge.sync.title') },
        h('div', { className: 'rb-label' }, t('forge.sync.title')),
        h('p', { className: 'rb-caption', style: { margin: '0' } }, t('forge.sync.hint')),
        h('form', { onSubmit: save, className: 'rb-forge-settings-form' },
          h('label', { className: 'rb-row' },
            h('span', { className: 'rb-caption' }, t('forge.sync.mode')),
            h('select', { className: 'rb-select', name: 'syncMode', value: syncMode, disabled: busy || saving, onChange: event => setSyncMode(String(event.target.value)) },
              h('option', { value: 'local' }, t('forge.sync.local')),
              h('option', { value: 'origin' }, t('forge.sync.origin')))),
          h('label', { className: 'rb-row' },
            h('span', { className: 'rb-caption' }, t('forge.sync.remote')),
            h('input', {
              className: 'rb-input rb-mono', name: 'remoteName', value: remoteName, autoComplete: 'off', spellCheck: false,
              disabled: busy || saving, maxLength: 200, onChange: event => setRemoteName(String(event.target.value)),
            })),
          data?.remote?.exists === true
            ? h('p', { className: 'rb-caption rb-mono', style: { margin: '0' } }, t('forge.sync.detected', { name: data.remote.name, url: data.remote.url }))
            : h('p', { className: 'rb-caption', style: { margin: '0' } }, t('forge.sync.missing', { name: remoteName.trim() || 'origin' })),
          h('div', { className: 'rb-row' },
            h('button', { type: 'submit', className: 'rb-btn', disabled: busy || saving, 'data-forge-sync-save': '' },
              saving ? t('forge.opening') : t('forge.sync.save')))),
        h(ErrorLine, { error, t }),
        notice === null ? null : h('p', { className: 'rb-caption', role: 'status' }, notice),
        unavailable === null ? null : h('p', { className: 'rb-caption rb-forge-note', 'data-forge-settings-note': '' }, unavailable))
    }

    /** Task PR/MR actions for the drawer, chat and cards: `perform` owns busy and errors. */
    function forgeTaskRunner({ project, forge, perform }) {
      return forgeTaskAction({ project, forge, perform })
    }

    /**
     * Run one forge request for a task or pilot and adopt the row it changed:
     * on success `{ changeRequest }` replaces the stored row; on a refusal the
     * error body's `changeRequest` is adopted the same way, so the reason and
     * Retry show at once without another read.
     */
    function forgeAction(forge, send) {
      return () => Promise.resolve().then(send).then(
        (result) => { forge?.adopt?.(result?.changeRequest); return result },
        (error) => {
          if (error?.details?.changeRequest !== undefined) { forge?.adopt?.(error.details.changeRequest); forge?.refresh?.() }
          throw error
        },
      )
    }

    /** A board click on a task's Open PR/MR / Merge / Retry; Retry re-runs whatever failed. */
    function forgeTaskAction({ project, forge, perform }) {
      const send = (action, task, body) => request(`/tasks/${encodeURIComponent(task.id)}/change-request${action}`, {
        method: 'POST', body: { projectId: project?.projectId, ...(body ?? {}) },
      })
      return {
        open: task => perform(forgeAction(forge, () => send('', task))),
        merge: (task, body) => perform(forgeAction(forge, () => send('/merge', task, body))),
        // The Host re-runs the action that failed (Open or Merge) with its own consent.
        retry: (task, body) => perform(forgeAction(forge, () => send('/retry', task, body ?? { confirmation: task?.integrationToken }))),
      }
    }

    /** One pilot PR/MR request by action kind. */
    function forgePilotRequest(kind, pilotId, body) {
      return kind === 'return' || kind === 'back' ? forgeRequests.returnPilot(pilotId, body?.text ?? '')
        : kind === 'retry' ? forgeRequests.retryPilot(pilotId, body)
          : kind === 'merge' ? forgeRequests.mergePilot(pilotId, body) : forgeRequests.openPilot(pilotId)
    }


    /** The pilot face of `forge` state for the board and its drawer: rows, actions, panel. */
    function forgePilot(forge, perform) {
      return {
        data: forge.ready === false ? { unresolved: true } : forge.data,
        forge: (kind, pilotId, body) => perform(forgeAction(forge, () => forgePilotRequest(kind, pilotId, body))),
        openPanel: (session, url) => forgePanelPort?.(session, url),
      }
    }
    /* ── stored roadmap: source switch, import/export, editor (M12.3; docs/features/roadmap-store.md §8.4) ── */

    const roadmapStorePath = (projectId, rest = '') => `/projects/${encodeURIComponent(projectId)}/roadmap${rest}`
    const enc = id => encodeURIComponent(String(id))

    /** "M1.2, M1.3" → ['M1.2', 'M1.3']; blanks and repeats dropped. */
    function parseDepends(text) {
      return [...new Set(String(text ?? '').split(/[\s,]+/).map(id => id.trim()).filter(id => id !== '' && id !== '—'))]
    }

    /** The ids of `list` with the one at `index` moved by `delta`, or null when it cannot move. */
    function movedIds(list, index, delta) {
      const ids = list.map(item => item.id)
      const to = index + delta
      if (index < 0 || index >= ids.length || to < 0 || to >= ids.length) return null
      const [id] = ids.splice(index, 1)
      ids.splice(to, 0, id)
      return ids
    }

    /**
     * The request of one editor action: `{ method, path, body }` against
     * `/projects/:id/roadmap…`. Every body carries `baseVersion`, the document
     * version the human saw (409 roadmap-version-conflict when it moved).
     */
    function roadmapEditRequest(kind, { milestoneId, taskId, ids } = {}, values = {}, baseVersion) {
      const body = { baseVersion }
      const text = key => String(values[key] ?? '')
      switch (kind) {
        case 'meta': return { method: 'PUT', path: '/meta', body: { ...body, title: text('title').trim() === '' ? null : text('title'), preamble: text('preamble') } }
        case 'milestone-new': return { method: 'POST', path: '/milestones', body: { ...body, title: text('title'), description: text('description') } }
        case 'milestone-edit': return { method: 'PUT', path: `/milestones/${enc(milestoneId)}`, body: { ...body, title: text('title'), description: text('description') } }
        case 'milestone-drop': return { method: 'PUT', path: `/milestones/${enc(milestoneId)}`, body: { ...body, dropped: { reason: text('reason') } } }
        case 'milestone-restore': return { method: 'PUT', path: `/milestones/${enc(milestoneId)}`, body: { ...body, dropped: null } }
        case 'milestone-delete': return { method: 'DELETE', path: `/milestones/${enc(milestoneId)}`, body }
        case 'milestone-order': return { method: 'PUT', path: '/order/milestones', body: { ...body, milestoneIds: ids } }
        case 'task-new': return { method: 'POST', path: `/milestones/${enc(milestoneId)}/tasks`, body: { ...body, ...taskFields(values) } }
        case 'task-edit': return { method: 'PUT', path: `/tasks/${enc(taskId)}`, body: { ...body, ...taskFields(values) } }
        case 'task-delete': return { method: 'DELETE', path: `/tasks/${enc(taskId)}`, body }
        case 'task-order': return { method: 'PUT', path: `/order/milestones/${enc(milestoneId)}/tasks`, body: { ...body, taskIds: ids } }
        default: throw new BoardError('invalid-roadmap-edit', `Unknown roadmap edit ${String(kind)}.`)
      }
    }

    /** Task form values as the API takes them. */
    function taskFields(values) {
      const doneWhen = String(values.doneWhen ?? '')
      return { title: String(values.title ?? ''), description: String(values.description ?? ''), doneWhen: doneWhen.trim() === '' ? null : doneWhen, depends: parseDepends(values.depends) }
    }

    /** The item a form edits, found in a document: `{ title, description, … }`, or null. */
    function roadmapTarget(doc, kind, { milestoneId, taskId } = {}) {
      if (doc === null || doc === undefined) return null
      if (kind === 'meta') return { title: doc.title ?? '', preamble: doc.preamble ?? '' }
      if (kind === 'milestone-new') return {}
      const milestone = (doc.milestones ?? []).find(m => m.id === milestoneId)
      if (kind.startsWith('milestone')) return milestone === undefined ? null : { title: milestone.title, description: milestone.description, dropped: milestone.dropped }
      if (kind === 'task-new') return milestone === undefined ? null : {}
      const task = (doc.milestones ?? []).flatMap(m => m.tasks ?? []).find(item => item.id === taskId)
      return task === undefined ? null : { title: task.title, description: task.description, doneWhen: task.doneWhen ?? '', depends: (task.depends ?? []).join(', ') }
    }

    /**
     * What changed in the edited item between the version a form opened on
     * and the latest document of a 409: `['removed']`, or the field names.
     */
    function roadmapConflictChanges(original, latestDoc, kind, target) {
      const latest = roadmapTarget(latestDoc, kind, target)
      if (latest === null) return ['removed']
      return Object.keys(original ?? {}).filter(key => JSON.stringify(original[key] ?? null) !== JSON.stringify(latest[key] ?? null))
    }

    /** Form fields per kind (labels are `roadmapStore.field.<name>`). */
    const ROADMAP_FORM_FIELDS = {
      'meta': [['title', 'input'], ['preamble', 'area']],
      'milestone-new': [['title', 'input'], ['description', 'area']],
      'milestone-edit': [['title', 'input'], ['description', 'area']],
      'milestone-drop': [['reason', 'input']],
      'task-new': [['title', 'input'], ['description', 'area'], ['doneWhen', 'area'], ['depends', 'input']],
      'task-edit': [['title', 'input'], ['description', 'area'], ['doneWhen', 'area'], ['depends', 'input']],
    }

    /** One open editor form; the draft survives a 409 until the human applies it on the latest version or discards it. */
    function RoadmapForm({ form, busy, onChange, onSubmit, onCancel, t }) {
      const fields = ROADMAP_FORM_FIELDS[form.kind] ?? []
      const ready = fields.length === 0 || form.kind === 'meta' || String(form.values[fields[0][0]] ?? '').trim() !== ''
      const conflict = form.conflict
      return h('form', {
        className: 'rb-feedback-form rb-rs-form', 'data-roadmap-form': form.kind, 'aria-label': t(`roadmapStore.form.${form.kind}`),
        onSubmit: (event) => { event?.preventDefault?.(); if (ready && !busy) onSubmit() },
        // Escape closes this form only, never the whole dialog under it.
        onKeyDown: (event) => {
          if (event?.key !== 'Escape' || event.isComposing === true) return
          event.preventDefault?.()
          event.stopPropagation?.()
          if (!busy) onCancel()
        },
      },
      h('h5', { className: 'rb-section-title' }, t(`roadmapStore.form.${form.kind}`), form.targetId ? ` · ${form.targetId}` : ''),
      fields.map(([name, type]) => h('label', { key: name, className: 'rb-label' }, t(`roadmapStore.field.${name}`),
        h(type === 'area' ? 'textarea' : 'input', {
          className: `rb-input${name === 'depends' ? ' rb-mono' : ''}`, name, rows: type === 'area' ? 3 : undefined, autoComplete: 'off',
          value: String(form.values[name] ?? ''), disabled: busy, placeholder: name === 'depends' ? 'M1.1, M1.2' : undefined,
          onChange: event => onChange({ [name]: String(event.target.value ?? '') }),
        }))),
      conflict === null || conflict === undefined ? null : h('div', { className: 'rb-notice rb-notice-error rb-feedback-error', role: 'alert', 'data-roadmap-conflict': String(conflict.version) },
        h('span', null, t('roadmapStore.conflict.banner', { version: conflict.version })),
        h('span', null, conflict.changes.includes('removed') ? t('roadmapStore.conflict.removed')
          : conflict.changes.length === 0 ? t('roadmapStore.conflict.untouched')
            : t('roadmapStore.conflict.changed', { fields: conflict.changes.map(key => t(`roadmapStore.field.${key}`)).join(', ') }))),
      form.error ? h(ErrorLine, { error: form.error, t }) : null,
      h('div', { className: 'rb-row' },
        h('span', { className: 'rb-grow' }),
        h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: onCancel }, conflict ? t('roadmapStore.conflict.discard') : t('roadmapStore.cancel')),
        h('button', { type: 'submit', className: 'rb-btn rb-btn-primary', disabled: busy || !ready || (conflict && conflict.changes.includes('removed') && form.kind !== 'milestone-new' && form.kind !== 'meta') },
          conflict ? t('roadmapStore.conflict.reapply') : t('roadmapStore.save'))))
    }

    /** A small icon-less action button. */
    const rsButton = (key, label, onClick, disabled, extra = {}) => h('button', { key, type: 'button', className: 'rb-btn', disabled, onClick, ...extra }, label)

    /** Delete with a second click to confirm. */
    function confirmable(armed, setArmed, key, label, run, disabled, t) {
      if (armed !== key) return rsButton(key, label, () => setArmed(key), disabled)
      return h('span', { key, className: 'rb-row' },
        rsButton('yes', t('roadmapStore.confirmDelete'), () => { setArmed(null); run() }, disabled, { className: 'rb-btn rb-btn-danger' }),
        rsButton('no', t('roadmapStore.cancel'), () => setArmed(null), disabled))
    }

    /**
     * The roadmap panel: the `.roadmap/` sync card and — in db mode — the editor.
     * File export and the source switch are gone: the bundle is the only
     * repository format, and a legacy git project migrates instead.
     */
    function RoadmapStorePanel({ store, projectId, view, t, initialForm = null, syncState = null, syncError = null, reloadSync = () => {} }) {
      const project = view?.project ?? {}
      const db = project.roadmapSource === 'db'
      const [doc, setDoc] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [notice, setNotice] = useState(null)
      const [form, setForm] = useState(null)
      const [armed, setArmed] = useState(null)
      // In db mode `doc` is the edited document; a pending form needs it too while a migration flips the source.
      const version = doc?.version ?? (db ? project.roadmapVersion ?? 0 : 0)
      // Every published version (this tab's or another's, via SSE) re-reads the document.
      useEffect(() => {
        let cancelled = false
        // A legacy git board has no editor and migrate reads ROADMAP.md on the server:
        // only a pending form needs the stored document before the source flips.
        if (projectId === null || (!db && pendingForm.current === null)) { setDoc(null); return undefined }
        request(roadmapStorePath(projectId)).then((answer) => { if (!cancelled) setDoc(answer?.roadmap ?? null) }, (failed) => {
          // The pending-form path tolerates an unavailable store; the editor must show the failure.
          if (!cancelled && db) setError(failed)
        })
        return () => { cancelled = true }
      }, [projectId, db, project.roadmapVersion])
      // Opened by a quick action (the blank board's Add a milestone, or the
      // toolbar's Add): start in that form. A git board cannot edit, so the form
      // waits until the human switched to a database roadmap; the ids survive
      // the import, so the target milestone is still the one they picked.
      const pendingForm = useRef(initialForm)
      useEffect(() => {
        if (!db || pendingForm.current === null) return
        const pending = pendingForm.current
        const form = typeof pending === 'string' ? { form: pending } : pending
        const kind = form.form ?? form.kind
        // A task form needs its milestone in this document; wait for the document,
        // then say so instead of opening a form that would post to a missing id.
        if (kind === 'task-new' && form.milestoneId !== undefined) {
          // Wait for the document the view names: right after a switch, `doc` is still the
          // stored document the board no longer shows, and its milestones are not the target's.
          if (doc === null || (Number.isInteger(project.roadmapVersion) && doc.version !== project.roadmapVersion)) return
          if (!(Array.isArray(doc.milestones) ? doc.milestones : []).some(item => item.id === form.milestoneId)) {
            pendingForm.current = null
            setNotice(t('roadmapStore.taskMilestoneGone', { id: form.milestoneId }))
            return
          }
        }
        pendingForm.current = null
        openForm(kind, form.milestoneId === undefined ? {} : { milestoneId: form.milestoneId })
      }, [db, doc?.version, project.roadmapVersion])

      const run = (call, done) => {
        if (busy) return Promise.resolve()
        setBusy(true)
        setError(null)
        setNotice(null)
        return Promise.resolve().then(call).then((answer) => {
          if (answer?.roadmap !== undefined && answer.roadmap !== null) setDoc(answer.roadmap)
          done?.(answer)
        }, (failed) => {
          if (failed?.code === 'roadmap-version-conflict' && failed.details?.roadmap !== undefined) setDoc(failed.details.roadmap)
          setError(failed)
        }).finally(() => setBusy(false))
      }
      const edit = (kind, target, values, base) => {
        const { method, path, body } = roadmapEditRequest(kind, target, values, base)
        return mutate(store, projectId, roadmapStorePath(projectId, path), { method, body })
      }
      const quick = (kind, target) => run(() => edit(kind, target, {}, version))
      const openForm = (kind, target = {}) => {
        const original = roadmapTarget(doc, kind, target) ?? {}
        setArmed(null)
        setForm({ kind, target, targetId: target.taskId ?? target.milestoneId ?? null, values: { ...original }, original, baseVersion: version, conflict: null, error: null })
      }
      const submitForm = () => {
        const current = form
        if (current === null || busy) return
        const base = current.conflict?.version ?? current.baseVersion
        setBusy(true)
        edit(current.kind, current.target, current.values, base).then(() => {
          setForm(null)
          setNotice(t('roadmapStore.saved'))
        }, (failed) => {
          if (failed?.code === 'roadmap-version-conflict' && Number.isInteger(failed.details?.version)) {
            const latest = failed.details.roadmap ?? null
            setDoc(latest)
            setForm({ ...current, conflict: { version: failed.details.version, changes: roadmapConflictChanges(current.original, latest, current.kind, current.target) }, error: null })
          } else setForm({ ...current, error: failed })
        }).finally(() => setBusy(false))
      }
      const formFor = (kind, target = {}) => form !== null && form.kind === kind && (form.target.taskId ?? form.target.milestoneId ?? null) === (target.taskId ?? target.milestoneId ?? null)
        ? h(RoadmapForm, { key: `form:${kind}`, form, busy, t, onChange: patch => setForm(f => ({ ...f, values: { ...f.values, ...patch } })), onSubmit: submitForm, onCancel: () => setForm(null) })
        : null

      const syncPart = h(ProjectSyncSection, { store, projectId, view, syncState, syncError, reloadSync, t })

      const milestones = Array.isArray(doc?.milestones) ? doc.milestones : []
      const editor = !db ? null : h('section', { className: 'rb-rs-editor', 'aria-label': t('roadmapStore.editorTitle') },
        h('div', { className: 'rb-row rb-wrap' },
          h('h4', { className: 'rb-section-title rb-grow' }, String(doc?.title ?? t('header.untitled'))),
          rsButton('meta', t('roadmapStore.meta.edit'), () => openForm('meta'), busy),
          rsButton('new-ms', t('roadmapStore.milestone.new'), () => openForm('milestone-new'), busy, { className: 'rb-btn rb-btn-primary' })),
        formFor('meta'), formFor('milestone-new'),
        milestones.length === 0 ? h('p', { className: 'rb-notice' }, t('roadmapStore.empty')) : null,
        h('ol', { className: 'rb-rs-list' }, milestones.map((milestone, mi) => {
          const target = { milestoneId: milestone.id }
          const tasks = Array.isArray(milestone.tasks) ? milestone.tasks : []
          return h('li', { key: milestone.id, className: 'rb-rs-milestone', 'data-roadmap-milestone': milestone.id },
            h('div', { className: 'rb-row rb-wrap' },
              h('span', { className: 'rb-mono rb-caption' }, milestone.id),
              h('strong', { className: 'rb-grow' }, String(milestone.title ?? '')),
              milestone.dropped ? h('span', { className: 'rb-badge rb-st-dropped' }, t('status.dropped')) : null,
              rsButton('up', '↑', () => quick('milestone-order', { ids: movedIds(milestones, mi, -1) }), busy || mi === 0, { 'aria-label': t('roadmapStore.order.up', { id: milestone.id }), title: t('roadmapStore.order.up', { id: milestone.id }) }),
              rsButton('down', '↓', () => quick('milestone-order', { ids: movedIds(milestones, mi, 1) }), busy || mi === milestones.length - 1, { 'aria-label': t('roadmapStore.order.down', { id: milestone.id }), title: t('roadmapStore.order.down', { id: milestone.id }) }),
              rsButton('edit', t('roadmapStore.milestone.edit'), () => openForm('milestone-edit', target), busy),
              milestone.dropped
                ? rsButton('restore', t('roadmapStore.milestone.restore'), () => quick('milestone-restore', target), busy)
                : rsButton('drop', t('roadmapStore.milestone.drop'), () => openForm('milestone-drop', target), busy),
              confirmable(armed, setArmed, `del:${milestone.id}`, t('roadmapStore.milestone.delete'), () => quick('milestone-delete', target), busy, t),
              rsButton('new-task', t('roadmapStore.task.new'), () => openForm('task-new', target), busy)),
            formFor('milestone-edit', target), formFor('milestone-drop', target), formFor('task-new', target),
            h('ol', { className: 'rb-rs-tasks' }, tasks.map((task, ti) => {
              const taskTarget = { milestoneId: milestone.id, taskId: task.id }
              return h('li', { key: task.id, className: 'rb-rs-task', 'data-roadmap-task': task.id },
                h('div', { className: 'rb-row rb-wrap' },
                  h('span', { className: 'rb-mono rb-caption' }, task.id),
                  h('span', { className: 'rb-grow' }, String(task.title ?? '')),
                  rsButton('up', '↑', () => quick('task-order', { milestoneId: milestone.id, ids: movedIds(tasks, ti, -1) }), busy || ti === 0, { 'aria-label': t('roadmapStore.order.up', { id: task.id }), title: t('roadmapStore.order.up', { id: task.id }) }),
                  rsButton('down', '↓', () => quick('task-order', { milestoneId: milestone.id, ids: movedIds(tasks, ti, 1) }), busy || ti === tasks.length - 1, { 'aria-label': t('roadmapStore.order.down', { id: task.id }), title: t('roadmapStore.order.down', { id: task.id }) }),
                  rsButton('edit', t('roadmapStore.task.edit'), () => openForm('task-edit', taskTarget), busy),
                  confirmable(armed, setArmed, `del:${task.id}`, t('roadmapStore.task.delete'), () => quick('task-delete', taskTarget), busy, t)),
                formFor('task-edit', taskTarget))
            })))
        })))

      return h('div', { className: 'rb-rs', 'data-roadmap-store': db ? 'db' : 'git' },
        h(ErrorLine, { error, t }),
        notice === null ? null : h('p', { className: 'rb-notice rb-notice-ok', role: 'status' }, notice),
        syncPart, editor)
    }

    /**
     * Toolbar button + modal dialog for the roadmap source and editor. Escape
     * inside a form closes that form; elsewhere it closes the dialog.
     */
    function RoadmapStoreTool({ store, projectId, view, t, openRequest = null }) {
      const [openFor, setOpenFor] = useState(null)
      const [initialForm, setInitialForm] = useState(null)
      const buttonRef = useRef(null)
      const sync = useProjectSync(projectId, view)
      const open = projectId !== null && openFor === projectId
      // Each new request (`{ nonce, form }`) opens the dialog on that form.
      useEffect(() => {
        if (openRequest === null || projectId === null) return
        setInitialForm(openRequest)
        setOpenFor(projectId)
      }, [openRequest?.nonce])
      const bind = useCallback((dialog) => { if (dialog !== null && !dialog.open) dialog.showModal?.() }, [])
      const label = view?.project?.roadmapSource === 'db' ? t('roadmapStore.openDb', { version: view.project.roadmapVersion ?? 0 }) : t('roadmapStore.open')
      return [
        h('button', {
          key: 'rs-button', type: 'button', ref: buttonRef, className: `rb-btn rb-kb-tool${open ? ' rb-kb-tool-active' : ''}`, disabled: projectId === null || view === null,
          'aria-label': label, title: `${label} · ${t('projectSync.toolbar', { status: projectSyncStatusLabel(sync.state?.status, t) })}`,
          'aria-haspopup': 'dialog', 'data-roadmap-store-open': '', 'data-sync-status': sync.state?.status ?? 'unknown',
          onClick: () => { setInitialForm(null); setOpenFor(projectId) },
        }, h(Glyph, { name: 'doc', size: 16 }), h(ProjectSyncDot, { status: sync.state?.status })),
        !open ? null : h('dialog', {
          key: `rs:${projectId}`, ref: bind, className: 'rb-kb-agents-dialog rb-rs-dialog', 'aria-labelledby': 'rb-rs-title',
          onKeyDown: event => event.stopPropagation?.(),
          onClose: () => { setOpenFor(null); buttonRef.current?.focus?.() },
        },
        h('div', { className: 'rb-kb-drawerhead' },
          h('h2', { id: 'rb-rs-title', className: 'rb-section-title' }, t('roadmapStore.title')),
          h('span', { className: 'rb-grow' }),
          h('button', { type: 'button', className: 'rb-btn rb-btn-icon', 'aria-label': t('roadmapStore.close'), title: t('roadmapStore.close'), onClick: () => setOpenFor(null) },
            h(Glyph, { name: 'x', size: 14 }))),
        h('div', { className: 'rb-kb-drawerbody' }, h(RoadmapStorePanel, { store, projectId, view, t, initialForm, syncState: sync.state, syncError: sync.error, reloadSync: sync.reload }))),
      ]
    }
    /* ── .roadmap/ project sync: status, push, pull, migrate (2026-12-08) ──── */

    const projectSyncPath = (projectId, rest = '') => `/projects/${encodeURIComponent(projectId)}/sync${rest}`
    const PROJECT_SYNC_STATUSES = ['synced', 'ahead', 'behind', 'diverged', 'uninitialized']
    /** Statuses that need the human's attention on the toolbar. */
    const PROJECT_SYNC_ATTENTION = new Set(['ahead', 'behind', 'diverged'])
    /** One GET /sync shared by the toolbar and the dialog, so opening it does not repeat the read. */
    let syncInFlight = null
    function fetchProjectSync(projectId, key) {
      if (syncInFlight !== null && syncInFlight.key === key) return syncInFlight.promise
      const promise = request(projectSyncPath(projectId)).finally(() => {
        if (syncInFlight !== null && syncInFlight.key === key) syncInFlight = null
      })
      syncInFlight = { key, promise }
      return promise
    }

    /**
     * The project's live `.roadmap/` status. Re-read whenever the project or a
     * field the Host updates on sync/roadmap writes changes — including the
     * `bundleSyncedAt` of an SSE frame, so every open board converges.
     */
    function useProjectSync(projectId, view) {
      const [state, setState] = useState(null)
      const [error, setError] = useState(null)
      const [loading, setLoading] = useState(false)
      const ticket = useRef(0)
      const lastProject = useRef(null)
      const updatedAt = view?.updatedAt ?? null
      const roadmapVersion = view?.project?.roadmapVersion ?? null
      const bundleSyncedAt = view?.project?.bundleSyncedAt ?? null
      const load = useCallback(() => {
        const mine = ++ticket.current
        // A different project never shows the previous project's badge while its read is in flight.
        if (lastProject.current !== projectId) {
          lastProject.current = projectId
          setState(null); setError(null)
        }
        if (projectId === null || projectId === undefined || projectId === '') {
          setState(null); setError(null); setLoading(false)
          return Promise.resolve(null)
        }
        setLoading(true)
        const key = `${projectId}|${updatedAt}|${roadmapVersion}|${bundleSyncedAt}`
        return fetchProjectSync(projectId, key).then((answer) => {
          if (ticket.current !== mine) return null
          setState(answer); setError(null)
          return answer
        }, (failed) => {
          if (ticket.current === mine) setError(failed)
          return null
        }).finally(() => {
          if (ticket.current === mine) setLoading(false)
        })
      }, [projectId, updatedAt, roadmapVersion, bundleSyncedAt])
      useEffect(() => { load() }, [load])
      return { state, error, loading, reload: load }
    }

    /** "Ahead — changes not in git" and the other four, from the route's status. */
    function projectSyncStatusLabel(status, t) {
      return t(`projectSync.status.${status ?? 'unknown'}`)
    }

    /** The toolbar dot: only a state the human must resolve shows it. */
    function ProjectSyncDot({ status }) {
      return PROJECT_SYNC_ATTENTION.has(status)
        ? h('span', { className: 'rb-dot rb-sync-dot', 'data-sync-attention': status, 'aria-hidden': 'true' })
        : null
    }

    /**
     * The sync card inside the roadmap dialog: the status badge, Sync to Project
     * (commit or files only), Pull from Project, the diverged overwrite choice,
     * and the one-way legacy `ROADMAP.md` migration. The old file export and
     * source switch are gone: `.roadmap/` is the repository format.
     */
    function ProjectSyncSection({ store, projectId, view, syncState = null, syncError = null, reloadSync = () => {}, t }) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [notice, setNotice] = useState(null)
      const [commitToBase, setCommitToBase] = useState(true)
      const [removeLegacy, setRemoveLegacy] = useState(true)
      const [confirm, setConfirm] = useState(null)
      const [failureStatus, setFailureStatus] = useState(null)
      const project = view?.project ?? {}
      const base = String(project.baseBranch ?? 'main')
      const path = String(project.roadmapPath ?? 'ROADMAP.md')
      const legacy = project.roadmapSource !== 'db'
      const propStatus = PROJECT_SYNC_STATUSES.includes(syncState?.status) ? syncState.status : null
      // A refused push/pull carries the status it saw; show it until the prop catches up.
      const status = failureStatus !== null && failureStatus.from === propStatus ? failureStatus.status : propStatus
      const known = status !== null
      const hasLegacyFile = syncState?.hasLegacyMarkdown === true

      const run = (call, done) => {
        if (busy) return Promise.resolve(null)
        setBusy(true); setError(null); setNotice(null)
        return Promise.resolve().then(call).then((answer) => {
          if (answer?.view !== undefined && answer.view !== null) applyView(store, answer.view, projectId)
          else if (answer?.project !== undefined) applyView(store, answer, projectId)
          setConfirm(null)
          setFailureStatus(null)
          const text = done?.(answer)
          if (typeof text === 'string' && text !== '') setNotice(text)
          else if (Array.isArray(text) && text.length > 0) setNotice(text)
          reloadSync?.()
          return answer
        }, (failed) => {
          setError(failed)
          setConfirm(null)
          // A stale "synced/ahead" badge would hide the recovery controls: adopt the
          // diverged status the Host refused with, then refetch to confirm it.
          if (failed?.code === 'sync-diverged' && PROJECT_SYNC_STATUSES.includes(failed?.details?.status)) {
            setFailureStatus({ from: propStatus, status: failed.details.status })
          }
          if (failed?.code === 'sync-diverged') reloadSync?.()
          return null
        }).finally(() => setBusy(false))
      }
      const warningNotices = answer => (Array.isArray(answer?.warnings) ? answer.warnings : [])
        .filter(warning => typeof warning === 'string' && warning !== '')
        .map(warning => t('projectSync.pushWarning', { warning }))
      const pushed = (answer) => {
        const summary = answer?.noop === true
        ? t('projectSync.pushedNoop')
        : typeof answer?.commit === 'string' && answer.commit !== ''
          ? t('projectSync.pushedCommit', { base, commit: shortCommit(answer.commit) })
          : t('projectSync.written', { count: Number(answer?.filesWritten ?? 0) })
        // A commit that could not fast-forward the checkout is not a clean commit.
        const warnings = warningNotices(answer)
        return warnings.length === 0 ? summary : [summary, ...warnings]
      }
      const push = (force, commit = commitToBase) => run(
        () => request(projectSyncPath(projectId, '/push'), { method: 'POST', body: { commitToBase: commit, ...(force === true ? { force: true } : {}) } }),
        pushed)
      const pull = force => run(
        () => request(projectSyncPath(projectId, '/pull'), { method: 'POST', body: { force: force === true } }),
        () => t('projectSync.pulled', { base }))
      const migrate = () => run(
        () => request(projectSyncPath(projectId, '/migrate'), { method: 'POST', body: { commitToBase, removeLegacyMarkdown: removeLegacy } }),
        (answer) => {
          const summary = answer?.removedLegacyMarkdown === true ? t('projectSync.migratedRemoved', { path }) : t('projectSync.migrated')
          const warnings = warningNotices(answer)
          return warnings.length === 0 ? summary : [summary, ...warnings]
        })

      const commitBox = h('label', { className: 'rb-row' },
        h('input', {
          type: 'checkbox', checked: commitToBase, disabled: busy, 'data-sync-commit': '',
          onChange: event => setCommitToBase(event.target.checked === true),
        }),
        h('span', null, t('projectSync.commitToBase', { base })))
      const syncBlock = h('div', { className: 'rb-rs-sync-actions' },
        commitBox,
        h('p', { className: 'rb-caption' }, t('projectSync.commitHint')),
        h('div', { className: 'rb-row rb-wrap' },
          rsButton('push', t('projectSync.sync'), () => push(false), busy, { className: 'rb-btn rb-btn-primary', 'data-sync-action': 'push' }),
          rsButton('push-files', t('projectSync.writeOnly'), () => push(false, false), busy, { 'data-sync-action': 'push-files' })))
      const pullBlock = h('div', { className: 'rb-row rb-wrap' },
        rsButton('pull', t('projectSync.pull'), () => setConfirm({ kind: 'pull' }), busy, { className: 'rb-btn rb-btn-primary', 'data-sync-action': 'pull' }))
      const divergedBlock = h('div', { className: 'rb-rs-diverged', 'data-sync-diverged': '' },
        h('p', { className: 'rb-caption' }, t('projectSync.resolveHint')),
        h('div', { className: 'rb-row rb-wrap' },
          rsButton('overwrite-git', t('projectSync.overwriteGit'), () => setConfirm({ kind: 'push-force' }), busy, { 'data-sync-action': 'push-force' }),
          rsButton('overwrite-board', t('projectSync.overwriteBoard'), () => setConfirm({ kind: 'pull-force' }), busy, { 'data-sync-action': 'pull-force' })))
      const migrateBlock = h('div', { className: 'rb-rs-migrate', 'data-sync-migrate': '' },
        h('p', { className: 'rb-caption' }, t('projectSync.migrateHint', { path, base })),
        h('label', { className: 'rb-row' },
          h('input', {
            type: 'checkbox', checked: removeLegacy, disabled: busy, 'data-sync-remove-legacy': '',
            onChange: event => setRemoveLegacy(event.target.checked === true),
          }),
          h('span', null, t('projectSync.removeLegacy'))),
        h('div', { className: 'rb-row' },
          rsButton('migrate', t('projectSync.migrate'), migrate, busy, { className: 'rb-btn rb-btn-primary', 'data-sync-action': 'migrate' })))
      const confirmText = confirm === null
        ? null
        : t(confirm.kind === 'pull' ? 'projectSync.pullConfirm'
          : confirm.kind === 'push-force' ? 'projectSync.overwriteGitConfirm' : 'projectSync.overwriteBoardConfirm', { base })
      const confirmBlock = confirm === null ? null : h('div', { className: 'rb-card rb-rs-confirm', role: 'group', 'data-sync-confirm': confirm.kind },
        h('p', { className: 'rb-caption' }, confirmText),
        h('div', { className: 'rb-row' },
          rsButton('cancel', t('projectSync.cancel'), () => setConfirm(null), busy, { 'data-sync-action': 'cancel' }),
          rsButton('confirm', t(confirm.kind === 'pull' ? 'projectSync.pullConfirmYes' : 'projectSync.confirm'), () => {
            if (confirm.kind === 'pull') pull(false)
            // Overwriting the repository always commits: the commit toggle is not
            // rendered while diverged, so it must not silently send files only.
            else if (confirm.kind === 'push-force') push(true, true)
            else pull(true)
          }, busy, { className: 'rb-btn rb-btn-primary', 'data-sync-action': 'confirm' })))

      const hintKey = legacy ? 'projectSync.hint.git' : `projectSync.hint.${status ?? 'unknown'}`
      const synced = typeof syncState?.syncedAt === 'number' && syncState.syncedAt > 0
        ? h('p', { className: 'rb-caption', 'data-sync-synced-at': String(syncState.syncedAt) }, t('projectSync.lastSynced', { time: relativeTime(syncState.syncedAt, Date.now(), t) }))
        : null
      const notices = notice === null ? [] : Array.isArray(notice) ? notice : [notice]
      const actions = legacy
        ? (hasLegacyFile ? migrateBlock : null)
        : !known ? null
          : status === 'diverged' ? divergedBlock
            : status === 'behind' ? pullBlock
              : syncBlock

      return h('section', { className: 'rb-card rb-rs-sync', 'data-project-sync': status ?? 'unknown', 'aria-label': t('projectSync.title') },
        h('div', { className: 'rb-row rb-wrap' },
          h('strong', { className: 'rb-grow' }, t('projectSync.title')),
          h('span', { className: `rb-chip rb-sync-${status ?? 'unknown'}`, 'data-sync-status': status ?? 'unknown' }, projectSyncStatusLabel(status, t))),
        h('p', { className: 'rb-caption' }, t(hintKey, { base, path })),
        syncError !== null ? h(ErrorLine, { error: syncError, t }) : null,
        !known && syncState === null && syncError === null ? h('p', { className: 'rb-caption' }, t('projectSync.loading')) : null,
        synced,
        h(ErrorLine, { error, t }),
        notices.length === 0 ? null : h('div', { className: 'rb-rs-notices', 'data-sync-notices': '' },
          notices.map((line, index) => h('p', {
            key: `notice-${index}`, className: `rb-notice ${index === 0 ? 'rb-notice-ok' : ''}`, role: 'status',
          }, line))),
        confirmBlock, actions)
    }
    /* ── blank-board onboarding (M13.2, docs/features/onboarding.md) ──────── */

    /** Per browser: the Master pane was opened automatically once for this project. */
    const ONBOARDING_KEY = 'dsh-roadmap-board.onboarding.master'
    /** Per page: projects whose automatic open is claimed (or done), so a frame or a second board never repeats it. */
    const ONBOARDING_CLAIMED = new Set()

    /**
     * Whether a BoardView is a blank board (as the Host's `isBlankBoard`): no
     * milestones, no removed tasks, and no error other than `roadmap-missing`.
     * Answers `{ db, missing }` (`missing`: a git project whose roadmap file is
     * absent, the legacy case the database switch fixes), or null.
     */
    function blankBoard(view) {
      if (view === null || typeof view !== 'object') return null
      const errors = Array.isArray(view.errors) ? view.errors : []
      if ((view.milestones?.length ?? 0) > 0 || (view.removedTasks?.length ?? 0) > 0) return null
      if (errors.some(error => error?.code !== 'roadmap-missing')) return null
      const db = view.project?.roadmapSource === 'db'
      return { db, missing: !db && errors.length > 0 }
    }

    function onboardedBefore(projectId) {
      try {
        return globalThis.localStorage?.getItem(`${ONBOARDING_KEY}.${projectId}`) === '1'
      } catch {
        return false
      }
    }

    function rememberOnboarded(projectId) {
      try {
        globalThis.localStorage?.setItem(`${ONBOARDING_KEY}.${projectId}`, '1')
      } catch {
        // Private mode or a full quota: the page-level claim still holds.
      }
    }

    /**
     * The board's onboarding state. On a blank board of a project with no
     * Master session yet, the Master pane opens once (per browser and project):
     * closing it, later frames and other boards never open it again. Answers
     * the props of {@link BlankBoard}, the errors the board still lists (the
     * blank card explains `roadmap-missing` itself) and the roadmap editor
     * request a quick action raises.
     */
    function useOnboarding({ store, projectId, view, chatId, openChat, compact }) {
      const blank = projectId !== null && view?.project?.projectId === projectId ? blankBoard(view) : null
      const [editorRequest, setEditorRequest] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const live = useRef({ chatId })
      live.current.chatId = chatId
      // The in-flight read of this board: `{ projectId, cancelled }`.
      const pending = useRef(null)
      const isBlank = blank !== null
      useEffect(() => {
        if (!isBlank) return undefined
        // An effect re-run (React's development double run) resumes this board's own read.
        const own = pending.current !== null && pending.current.projectId === projectId ? pending.current : null
        if (own === null && (ONBOARDING_CLAIMED.has(projectId) || onboardedBefore(projectId))) return undefined
        const attempt = own ?? { projectId, cancelled: false }
        attempt.cancelled = false
        // The board switched project, stopped being blank, or unmounted before the answer: this project was not shown.
        const cancel = () => { attempt.cancelled = true }
        if (own !== null) return cancel
        pending.current = attempt
        // Claimed before the request: frames that land meanwhile see it.
        ONBOARDING_CLAIMED.add(projectId)
        const settle = () => { if (pending.current === attempt) pending.current = null }
        masterRequests.info(projectId).then((info) => {
          settle()
          if (attempt.cancelled) {
            ONBOARDING_CLAIMED.delete(projectId)
            return
          }
          // A Master conversation exists already: the human has met it.
          if (typeof info?.sessionId === 'string' && info.sessionId !== '') return
          rememberOnboarded(projectId)
          // Never take the seat from a chat the human opened meanwhile.
          if (live.current.chatId === null) openChat(MASTER_CHAT)
        }, () => {
          settle()
          ONBOARDING_CLAIMED.delete(projectId)
        })
        return cancel
      }, [isBlank, projectId])
      const missing = blank?.missing === true
      const errors = missing ? view.errors.filter(item => item?.code !== 'roadmap-missing') : view?.errors
      const initDb = () => {
        if (busy) return
        setBusy(true)
        setError(null)
        mutate(store, projectId, roadmapStorePath(projectId, '/source'), {
          body: { source: 'db', mode: 'empty', baseConfigVersion: view?.project?.configVersion ?? 1 },
        }).catch(setError).finally(() => setBusy(false))
      }
      return {
        blank, errors, editorRequest, busy, error,
        project: view?.project ?? {},
        onOpenMaster: () => openChat(MASTER_CHAT),
        // The roadmap editor lives in the full board's toolbar only.
        onAddMilestone: blank?.db === true && !compact ? () => setEditorRequest(current => ({ nonce: (current?.nonce ?? 0) + 1, form: 'milestone-new' })) : null,
        onInitDb: missing ? initDb : null,
      }
    }

    /**
     * The blank board: what the board is for and how to start M1, with quick
     * actions (Master guide, New milestone in the roadmap editor, or the
     * database switch for a git project without its roadmap file). Any other
     * empty board keeps the plain notice.
     */
    function BlankBoard({ blank, project, busy, error, onOpenMaster, onAddMilestone, onInitDb, t }) {
      if (blank === null || blank === undefined) return h('p', { className: 'rb-notice rb-kb-notice' }, t('milestones.empty'))
      const kind = blank.db ? 'db' : blank.missing ? 'missing' : 'git'
      const params = { path: String(project?.roadmapPath ?? 'ROADMAP.md'), base: String(project?.baseBranch ?? 'main') }
      return h('section', { className: 'rb-card rb-onb', 'aria-labelledby': 'rb-onb-title', 'data-roadmap-blank': kind },
        h('h3', { id: 'rb-onb-title', className: 'rb-section-title' }, t('onboarding.title')),
        h('p', null, t(`onboarding.body.${kind}`, params)),
        h('ol', { className: 'rb-onb-steps' },
          ['milestones', 'agents', 'review'].map(step => h('li', { key: step }, t(`onboarding.step.${step}`)))),
        h('div', { className: 'rb-row rb-wrap' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-primary', 'data-onboarding-action': 'master', onClick: onOpenMaster },
            h(Glyph, { name: 'chat', size: 12 }), t('onboarding.master')),
          typeof onAddMilestone !== 'function' ? null : h('button', {
            type: 'button', className: 'rb-btn', 'data-onboarding-action': 'milestone', onClick: onAddMilestone,
          }, t('onboarding.addMilestone')),
          typeof onInitDb !== 'function' ? null : h('button', {
            type: 'button', className: 'rb-btn', 'data-onboarding-action': 'init-db', disabled: busy, 'aria-busy': busy || undefined, onClick: onInitDb,
          }, busy ? t('onboarding.initializing') : t('onboarding.initDb'))),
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
      inject: ['slots', 'sidebarRightTabs', 'layout'],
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
      setPilotPreview(bindPilotPreview(ctx))
      ctx.effect(() => () => setPilotPreview(null), 'roadmap-board: pilot preview')
      // M17.2: PR/MR links open the DSH Session panel (client/665-forge.js).
      setForgePanelPort(bindForgePanel(ctx))
      ctx.effect(() => () => setForgePanelPort(null), 'roadmap-board: forge panel')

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
      let pilotRequestSerial = 0
      const openFullBoard = (projectId, pilotId) => {
        ctx.layout.selectPanel(PANEL_ID)
        rememberProject(projectId)
        panelRequest = {
          projectId,
          requestedPilot: pilotId === undefined ? null : { id: pilotId === '' ? null : pilotId, nonce: ++pilotRequestSerial },
          serial: panelRequest.serial + 1,
        }
        for (const notify of panelListeners) notify()
      }
      const recordManualProject = (projectId) => {
        if (panelRequest.projectId === null) return
        panelRequest = { ...panelRequest, projectId, requestedPilot: null }
        for (const notify of panelListeners) notify()
      }
      function MainBoard({ chat }) {
        const { projectId, requestedPilot, serial } = useSyncExternalStore(subscribePanel, getPanelRequest, getPanelRequest)
        return h(KanbanPanel, { key: serial, requestedProject: projectId, requestedPilot, onManualProject: recordManualProject, openSession, chat, t })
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
        name: 'sidebar.right.pane.tab', key: TAB_ID,
        // The renderer injects SessionProvider + renderSlot for a session-scoped child.
        children: { [CHAT_SLOT_SIDEBAR]: { kind: 'single', scope: 'session' } },
      }, (props) => h(CompactRoadmap, {
        key: props?.sessionId, sessionId: props?.sessionId,
        openSession, onOpenFull: openFullBoard, chat: chatSeat(props, CHAT_SLOT_SIDEBAR),
        t,
      })))
      ctx.slots.inject(CHAT_SLOT_SIDEBAR, () => ctx.slots.register({ name: CHAT_SLOT_SIDEBAR }, TaskConversation))

      ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab.title', key: TAB_ID,
      }, (props) => h(TabTitle, { sessionId: props?.sessionId, t })))

      // M9.1: the Kanban board as a root-scoped main panel, opened from its
      // left-sidebar entry (the same id addresses both, as ui-schedule does).
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main', key: PANEL_ID,
        children: { [CHAT_SLOT_MAIN]: { kind: 'single', scope: 'session' } },
      }, (props) => h(MainBoard, { chat: chatSeat(props, CHAT_SLOT_MAIN) })))
      ctx.slots.inject(CHAT_SLOT_MAIN, () => ctx.slots.register({ name: CHAT_SLOT_MAIN }, TaskConversation))

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: PANEL_ID, order: 40, label: () => t('kanban.panel'),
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
     * @param {(key: string, params?: Record<string, unknown>) => string} [customT]
     * @param {string} [sessionId] whose store to seed
     * @param {{ code: string, message: string } | null} [loadError]
     * @param {(sessionId: string) => unknown} [openSession]
     * @param {{ start: boolean }} [capabilities] seeds the page-load capabilities cache
     * @returns {number} how many elements were rendered
     */
    function renderSnapshot(view, customT = t, sessionId = 'render-session', loadError = null, openSession = (id) => id, capabilities = { start: true }) {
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
      visit(KanbanBoard({ store, projects: [], onSelectProject: () => {}, sessionStore: store, sessionId, openSession, t: customT }), 0)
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
        copy: COPY,
        t,
        /** The project agents section; `initial` seeds open/agents/models/draft. */
        agentLinks: (props) => AgentLinks(props),
        agentsPanel: (props) => AgentsPanel(props),
        /** One activity row (M7.3 labels it delegated or ad hoc). */
        agentRow: (props) => AgentRow(props),
        agentForm: (props) => AgentForm(props),
        agentModelSelect: AgentModelSelect,
        modelOptions,
        selectionValue,
        selectionFromValue,
        agentRequests: {
          models: loadModels,
          setModel: setAgentModel,
          list: (projectId) => loadAgents(projectId),
          save: (projectId, draft, baseVersion) => saveAgent(projectId, draft, baseVersion),
          remove: (projectId, name, baseVersion) => removeAgentRequest(projectId, name, baseVersion),
          sync: (projectId, action, body) => syncAgentsRequest(projectId, action, body),
        },
        renderSnapshot: (view, customT, sessionId, loadError, openSession, capabilities) => renderSnapshot(view, customT, sessionId, loadError, openSession, capabilities),
        /** Open a just-started session, retrying while the client does not list it; `wait` replaces the timer. */
        openWithRetry: (openSession, sessionId, options) => openWithRetry(openSession, sessionId, options),
        startNotice: (t, id, result) => startNotice(t, id, result),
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
        compactRoadmap: CompactRoadmap,
        /** M12.3 stored roadmap: request builder, conflict diff, reorder, panel, tool. */
        /** M13.2 blank-board onboarding: the blank rule, the hook, the card and the per-page claims. */
        onboarding: { blankBoard, useOnboarding, blankCard: BlankBoard, claimed: ONBOARDING_CLAIMED, key: ONBOARDING_KEY },
        roadmapStore: { roadmapEditRequest, roadmapConflictChanges, roadmapTarget, movedIds, parseDepends, panel: RoadmapStorePanel, form: RoadmapForm, tool: RoadmapStoreTool, path: roadmapStorePath },
        /** 2026-12-08 `.roadmap/` sync: the status hook and the dialog card. */
        projectSync: { use: useProjectSync, section: ProjectSyncSection, statusLabel: projectSyncStatusLabel, path: projectSyncPath },
        /** Toolbar Add (manual milestone/task creation) and Mark as done's action filter. */
        quickCreate: QuickCreate,
        roadmapCreateTools: RoadmapCreateTools,
        quickCreateMilestones: (view) => quickCreateMilestones(view),
        actionsForTask: (task) => actionsForTask(task),
        /** M5.1 QA reports: the controller, the task filter and the views. */
        qaReportStore: createQaReportStore,
        taskQaStore: createTaskQaStore,
        emptyQaReports: (projectId) => emptyQaReports(projectId),
        emptyTaskQaReports: (projectId, taskId) => emptyTaskQaReports(projectId, taskId),
        qaReportsOf: (list, taskId) => qaReportsOf(list, taskId),
        qaMergeBanner: QaMergeBanner,
        qaSection: QaSectionView,
        qaReport: QaReportView,
        qaEvidenceItem: QaEvidenceItemView,
        taskCard: TaskCard,
        taskActions: TaskActions,
        /** Embedded task chat: the retained-target controller, the pane, and the child-slot body. */
        chatTarget: (getSessions, onChange) => createChatTarget(getSessions, onChange),
        taskChatPane: TaskChatPane,
        /** M10.5 Master pane: requests, the pane, a proposal card, the built-in master model row. */
        masterRequests, MASTER_CHAT, masterPane: MasterPane, proposalCard: ProposalCard, masterModelRow: MasterModelRow,
        /** M14.5 milestone pilot: requests, the board section, gates, strip and helpers. */
        pilotRequests, pilotStrip: PilotStrip, pilotGate: PilotGate,
        pilotPlanGate: PilotPlanGate, pilotReviewGate: PilotReviewGate, pilotQuestionGate: PilotQuestionGate,
        /** M17.2 PR/MRs through the DSH forge (client/665-forge.js). */
        forgeChangesAddress, forgeLinkState, forgeRowFor, forgeRequests, bindForgePanel, setForgePanelPort, forgeAction, forgePilot, usePilotCardActions,
        reviewBox: props => ReviewBox(props), forgeTaskRunner, taskSessionOf,
        kanbanCard: props => KanbanCard(props), kanbanModel, doneGroup: props => DoneGroup(props),
        changeRequestLink: props => ChangeRequestLink(props), forgeFailure: props => ForgeFailure(props),
        forgeTaskReview: props => ForgeTaskReview(props), forgeSyncSettings: props => ForgeSyncSettings(props),
        forgeMergeConfirmation: props => ForgeMergeConfirmation(props),
        pilotForgeGate: props => PilotForgeGate(props), pilotForgeFailureStatus: (pilot, forge, tr) => pilotForgeFailureStatus(pilot, forge, tr),
        pilotToolbar: PilotToolbar, pilotAttention: PilotAttention, pilotRunActions: PilotRunActions,
        pilotAgentsLine: PilotAgentsLine, pilotAttentionWhy, pilotSection: PilotBoardSection,
        pilotRunningCard: PilotRunningCard, pilotMergeNotices: (seen, pilots, t) => pilotMergeNotices(seen, pilots, t),
        pilotCardStatus: (pilot, t) => pilotCardStatus(pilot, t),
        pilotCleanupPending: pilot => pilotCleanupPending(pilot),
        pilotSkillsPanel: PilotSkillsPanel, pilotSkillsSettings: PilotSkillsSettings, pilotStartDialog: PilotStartDialog, pilotBranchName, pilotableMilestone, pilotRevisionDiff, pilotKeepFocus, pilotFocusLost,
        pilotPreviewAddress, bindPilotPreview, PilotDocumentRow,
        chatBoundary: ChatBoundary,
        glyphs: GLYPHS,
        taskConversation: TaskConversation,
        settingsForm: SettingsForm,
        integrationConfirmation: IntegrationConfirmation,
        integrationStatus: IntegrationStatus,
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
        /** M16: the Done column grouped by milestone. */
        doneGroupsOf: (cards, needle) => doneGroupsOf(cards, needle),
        useDoneColumn: (query, doneCount) => useDoneColumn(query, doneCount),
        doneGroup: (props) => DoneGroup(props),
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
          ONBOARDING_CLAIMED.clear()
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
