import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'

import { RoadmapError, fail as coreFail } from '../../core/errors.mjs'
import { memoryPilotsTable } from '../../core/store.mjs'
import { fail } from './errors.mjs'
import {
  HUMAN_WAIT_PHASES,
  TERMINAL_PHASES,
  applyAbort,
  applyAnswer,
  applyAsk,
  applyBlock,
  applyFinishImplementation,
  applyMergeOutcome,
  applyPause,
  applyPlanDecision,
  applyRecordQa,
  applyRecordReview,
  applyResume,
  applyReviewDecision,
  applyStartBlindQa,
  applySubmitPlan,
  applySubmitSpec,
  applyTaskDone,
  isPilotActive,
  pilotConfirmationToken,
} from './model.mjs'
import { blindQaPrompt, gateResumeMessage, pilotPhaseInstructions } from './prompts.mjs'
import { pilotRowParser } from './schema.mjs'
import { createPilotSkills } from './skills-service.mjs'

const execFileAsync = promisify(execFile)
const messageOf = error => String(error?.message ?? error)

async function resolveGitCommit(gitDir, commit, timeoutMs = 5000) {
  if (typeof commit !== 'string' || !/^[0-9a-fA-F]{7,64}$/.test(commit.trim())) {
    throw fail('pilot-gate-unmet', 'commit must be a 7–64 character hex SHA.')
  }
  const normalized = commit.trim().toLowerCase()
  try {
    const { stdout } = await execFileAsync('git', ['--git-dir', gitDir, 'rev-parse', `--disambiguate=${normalized}`], {
      timeout: timeoutMs,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    })
    const names = stdout.split('\n').map(line => line.trim()).filter(line => /^[0-9a-f]{40,64}$/.test(line))
    if (names.length === 0 || names.length > 16) throw fail('pilot-gate-unmet', `Commit ${commit} is not in this repository.`)
    const checks = await Promise.all(names.map(async (sha) => {
      try {
        const res = await execFileAsync('git', ['--git-dir', gitDir, 'cat-file', '-t', sha], {
          timeout: timeoutMs,
          env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
        })
        return res.stdout.trim() === 'commit' ? sha : null
      } catch {
        return null
      }
    }))
    const commits = checks.filter(Boolean)
    if (commits.length !== 1) throw fail('pilot-gate-unmet', `Commit ${commit} does not unambiguously name one commit.`)
    return commits[0]
  } catch (error) {
    if (error instanceof RoadmapError) throw error
    if (error?.code === 1 || error?.code === 128) throw fail('pilot-gate-unmet', `Commit ${commit} is not in this repository.`)
    throw error
  }
}

/**
 * @param {import('../../core/service.mjs').Kernel} kernel
 * @param {{ pilots?: any, pilotPorts?: Record<string, any>, git?: any }} deps
 */
export function extendService(kernel, deps = {}) {
  const pilots = deps.pilots ?? memoryPilotsTable()
  const pilotPorts = deps.pilotPorts ?? {}
  const pilotSkills = createPilotSkills({ kernel, pilotPorts })
  const validate = pilotRowParser()
  const gitTimeoutMs = kernel.config?.gitTimeoutMs ?? 5000

  /** Synchronous active-pilot cache keyed by pilot.id so addClaimGuard stays sync. */
  const activeById = new Map()

  function syncActive(row) {
    if (!row || typeof row.id !== 'string') return
    if (isPilotActive(row)) activeById.set(row.id, row)
    else activeById.delete(row.id)
  }

  function activeRowsForProject(projectId) {
    const map = new Map()
    if (typeof pilots.entriesSync === 'function') {
      for (const [, row] of pilots.entriesSync()) {
        if (row?.projectId !== projectId) continue
        if (isPilotActive(row)) map.set(row.id, row)
        else if (row?.id) activeById.delete(row.id)
      }
    }
    for (const row of activeById.values()) {
      if (row?.projectId === projectId && isPilotActive(row)) map.set(row.id, row)
      else if (row?.id) map.delete(row.id)
    }
    return [...map.values()]
  }

  kernel.addClaimGuard(({ projectId, milestone }) => {
    if (!milestone?.id) return
    const active = activeRowsForProject(projectId).find(row => row.milestoneId === milestone.id)
    if (active) throw coreFail('milestone-piloted', `Milestone ${milestone.id} is managed by an active pilot.`)
  })

  async function readAllRows() {
    const rows = typeof pilots.all === 'function'
      ? await pilots.all()
      : Array.from(pilots.entries(), ([, row]) => row)
    for (const row of rows) syncActive(row)
    return rows
  }

  async function readProjectRows(projectId) {
    const rows = typeof pilots.listByProject === 'function'
      ? await pilots.listByProject(projectId)
      : (await readAllRows()).filter(row => row?.projectId === projectId)
    for (const row of rows) syncActive(row)
    return rows
  }

  async function requirePilot(pilotId) {
    if (typeof pilotId !== 'string' || pilotId.trim() === '') throw fail('unknown-pilot', 'Pilot not found.')
    const row = await pilots.get(pilotId)
    if (!row) throw fail('unknown-pilot', `Pilot ${pilotId} not found.`)
    syncActive(row)
    return row
  }

  async function saveRow(row) {
    const checked = validate ? validate(row) : row
    await pilots.put(checked)
    syncActive(checked)
    kernel.republishShown(checked.projectId)
    return structuredClone(checked)
  }

  async function readProjectView(projectId) {
    const record = kernel.requireRecord(projectId)
    return kernel.viewOf(record, await kernel.readRoadmap(record))
  }

  async function resolveOwnedPilot(projectId, sessionId, { allowTerminal = false } = {}) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      throw fail('pilot-not-owner', 'Only the pilot session may call pilot_* tools.')
    }
    const rows = await readProjectRows(projectId)
    const owned = rows.find(row => isPilotActive(row) && row.sessionId === sessionId)
    if (owned) return owned
    if (allowTerminal) {
      const terminalOwned = rows
        .filter(row => row.sessionId === sessionId)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (terminalOwned) return terminalOwned
    }
    throw fail('pilot-not-owner', 'This session does not own an active pilot in this project.')
  }

  async function resolveCommitInProject(projectId, rawCommit) {
    if (typeof rawCommit !== 'string' || rawCommit.trim() === '') {
      throw fail('pilot-gate-unmet', 'commit is required.')
    }
    if (!/^[0-9a-fA-F]{7,64}$/.test(rawCommit.trim())) {
      throw fail('pilot-gate-unmet', 'commit must be a 7–64 character hex SHA.')
    }
    const gitDir = kernel.requireRecord(projectId).commonDir
    if (typeof deps.git?.resolveCommit === 'function') {
      const full = await deps.git.resolveCommit(gitDir, rawCommit.trim().toLowerCase(), { timeoutMs: gitTimeoutMs })
      if (!full) throw fail('pilot-gate-unmet', `Commit ${rawCommit} is not in this repository.`)
      return full
    }
    return resolveGitCommit(gitDir, rawCommit, gitTimeoutMs)
  }

  async function pauseIfHumanWait(row) {
    if (!HUMAN_WAIT_PHASES.has(row.phase)) return
    try {
      await pilotPorts.goals?.pause?.(row.sessionId, row.goalId)
    } catch (error) {
      await noteUndelivered(row, `goal pause failed (${messageOf(error)})`)
    }
  }

  /**
   * A gate message or a goal transition that did not reach DSH is never
   * dropped silently: the failure lands on the pilot timeline as a system
   * entry the board shows, while the stored step stays authoritative (M14.3).
   */
  async function noteUndelivered(row, why) {
    kernel.logger?.warn?.(`roadmap-board: pilot ${row.id} ${why}`)
    try {
      await kernel.serialize(row.projectId, async () => {
        const current = await requirePilot(row.id)
        const at = kernel.now()
        return saveRow({ ...current, history: [...current.history, { phase: current.phase, actor: 'system', text: `Undelivered: ${why}`, at }], updatedAt: at })
      })
    } catch (error) {
      kernel.logger?.warn?.(`roadmap-board: pilot ${row.id} could not record an undelivered message: ${messageOf(error)}`)
    }
  }

  async function resumeAndDeliver(row, message) {
    try {
      await pilotPorts.goals?.resume?.(row.sessionId, row.goalId)
    } catch (error) {
      await noteUndelivered(row, `goal resume failed (${messageOf(error)})`)
      return
    }
    if (!message) return
    try {
      const result = await pilotPorts.sessions?.deliver?.(row.sessionId, message)
      if (result !== undefined && result !== null && result.ok === false) await noteUndelivered(row, `delivery refused (${String(result.code ?? 'unknown')})`)
    } catch (error) {
      await noteUndelivered(row, `delivery failed (${messageOf(error)})`)
    }
  }

  pilotPorts.pilotTarget = async (projectId, lineage, taskId) => {
    const rows = await readProjectRows(projectId)
    const active = rows.find(row =>
      row.phase === 'qa' && lineage[0] !== row.sessionId && lineage.slice(1).includes(row.sessionId))
    if (!active) return null
    if (!active.taskIds.includes(taskId)) {
      throw fail('pilot-gate-unmet', `Task ${taskId} is not part of milestone pilot ${active.milestoneId}.`)
    }
    return { id: active.taskIds.find(id => id === taskId), branch: active.branch }
  }

  async function pilotHydrate() {
    const rows = await readAllRows()
    return rows.map(row => structuredClone(row))
  }

  function pilotProject(projectId) {
    const { commonDir, repoName, baseBranch, verifyCommand, pilotConfig } = kernel.requireRecord(projectId)
    return { projectId, commonDir, repoName, baseBranch, verifyCommand, pilotConfig: { ...pilotConfig } }
  }

  async function pilotCreateRow({
    id,
    projectId,
    milestoneId,
    milestoneTitle,
    taskIds,
    sessionId,
    goalId = null,
    branch,
    worktree,
    superpowers = false,
  }) {
    kernel.requireRecord(projectId)
    return kernel.serialize(projectId, async () => {
      const rows = await readProjectRows(projectId)
      if (rows.some(row => row.milestoneId === milestoneId && isPilotActive(row))) {
        throw coreFail('milestone-piloted', `${milestoneId} already has an active pilot.`)
      }
      const at = kernel.now()
      const row = {
        id: id ?? randomUUID(),
        projectId,
        milestoneId,
        milestoneTitle,
        taskIds: [...taskIds],
        sessionId,
        goalId,
        branch,
        worktree,
        phase: 'spec',
        resumePhase: null,
        blockerReason: null,
        draftSpec: null,
        pendingQuestion: null,
        revisions: [],
        reviews: [],
        qaRuns: [],
        decisions: [],
        taskProgress: {},
        lastMerge: null,
        superpowers: Boolean(superpowers),
        history: [{ phase: 'spec', actor: 'human', text: 'Pilot started', at }],
        createdAt: at,
        updatedAt: at,
      }
      return saveRow(row)
    })
  }

  async function pilotAttachGoal(pilotId, goalId) {
    const current = await requirePilot(pilotId)
    return kernel.serialize(current.projectId, async () => {
      const row = await requirePilot(pilotId)
      return saveRow({ ...row, goalId, updatedAt: kernel.now() })
    })
  }

  async function pilotGet({ projectId, milestoneId }) {
    kernel.requireRecord(projectId)
    const rows = (await readProjectRows(projectId)).filter(row => row.milestoneId === milestoneId)
    const active = rows.find(isPilotActive)
    if (active) return publicPilot(active)
    const latest = rows.sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null
    return latest ? structuredClone(latest) : null
  }

  async function publicPilot(row, includeGoal = true) {
    const copy = structuredClone(row)
    if (copy.phase === 'awaiting_review') copy.confirmation = pilotConfirmationToken(pilotProject(copy.projectId), copy)
    if (includeGoal && isPilotActive(row)) {
      copy.goalDisarmed = false
      try {
        const goal = await pilotPorts.goals?.get?.(row.sessionId)
        copy.goalDisarmed = Boolean(goal && goal.id === row.goalId && goal.phase === 'active' && goal.activation === 'disarmed')
      } catch { /* Goal availability must not prevent reading the pilot. */ }
    }
    return copy
  }

  async function pilotGetById(pilotId) {
    return structuredClone(await requirePilot(pilotId))
  }

  async function pilotList({ projectId, includeGoal = true }) {
    kernel.requireRecord(projectId)
    const rows = (await readProjectRows(projectId)).sort((a, b) => b.updatedAt - a.updatedAt)
    const listed = await Promise.all(rows.map(row => publicPilot(row, includeGoal)))
    return { active: listed.filter(isPilotActive), pilots: listed }
  }

  async function pilotStatus({ sessionId, cwd }) {
    const projectId = await kernel.projectForCwd(cwd)
    const row = await resolveOwnedPilot(projectId, sessionId, { allowTerminal: true })
    const view = await readProjectView(projectId)
    const milestone = view.milestones.find(item => item.id === row.milestoneId) ?? {
      id: row.milestoneId,
      title: row.milestoneTitle,
      tasks: [],
    }
    return {
      pilot: structuredClone(row),
      milestone,
      instructions: pilotPhaseInstructions(row, milestone, { superpowers: row.superpowers }),
    }
  }

  async function agentStep({ sessionId, cwd }, applyFn) {
    const projectId = await kernel.projectForCwd(cwd)
    await resolveOwnedPilot(projectId, sessionId)
    const saved = await kernel.serialize(projectId, async () => {
      const current = await resolveOwnedPilot(projectId, sessionId)
      const next = await applyFn(current, projectId)
      return saveRow(next)
    })
    await pauseIfHumanWait(saved)
    const view = await readProjectView(projectId)
    const milestone = view.milestones.find(item => item.id === saved.milestoneId) ?? { id: saved.milestoneId, title: saved.milestoneTitle, tasks: [] }
    return {
      pilot: saved,
      instructions: pilotPhaseInstructions(saved, milestone, { superpowers: saved.superpowers }),
    }
  }

  const pilotAsk = ({ sessionId, cwd, question }) =>
    agentStep({ sessionId, cwd }, row => applyAsk(row, { id: randomUUID(), question }, kernel.now()))

  const pilotSubmitSpec = ({ sessionId, cwd, spec }) =>
    agentStep({ sessionId, cwd }, row => applySubmitSpec(row, { spec }, kernel.now()))

  const pilotSubmitPlan = ({ sessionId, cwd, plan, spec, summary }) =>
    agentStep({ sessionId, cwd }, row => applySubmitPlan(row, { spec: spec ?? row.draftSpec, plan, summary: summary ?? null }, kernel.now()))

  async function pilotTaskDone({ sessionId, cwd, taskId, note, commit = null }) {
    const projectId = await kernel.projectForCwd(cwd)
    await resolveOwnedPilot(projectId, sessionId)
    const resolvedCommit = commit === undefined || commit === null || String(commit).trim() === ''
      ? null
      : await resolveCommitInProject(projectId, String(commit))
    return agentStep({ sessionId, cwd }, row => applyTaskDone(row, { taskId, note, commit: resolvedCommit }, kernel.now()))
  }

  const pilotFinishImplementation = ({ sessionId, cwd, summary }) =>
    agentStep({ sessionId, cwd }, row => applyFinishImplementation(row, { summary }, kernel.now()))

  async function pilotRecordReview({ sessionId, cwd, commit, verdict, summary, deferredMinors = [] }) {
    const projectId = await kernel.projectForCwd(cwd)
    await resolveOwnedPilot(projectId, sessionId)
    const fullCommit = await resolveCommitInProject(projectId, commit)
    const minors = Array.isArray(deferredMinors) ? deferredMinors.map(item => String(item)) : []
    return agentStep({ sessionId, cwd }, row => applyRecordReview(row, { commit: fullCommit, verdict, summary, deferredMinors: minors }, kernel.now()))
  }

  async function pilotStartBlindQa({ sessionId, cwd, commit, parent, signal }) {
    const projectId = await kernel.projectForCwd(cwd)
    const initial = await resolveOwnedPilot(projectId, sessionId)
    const fullCommit = await resolveCommitInProject(projectId, commit)
    const record = kernel.requireRecord(projectId)
    const view = await readProjectView(projectId)
    const milestone = view.milestones.find(item => item.id === initial.milestoneId) ?? {
      id: initial.milestoneId,
      title: initial.milestoneTitle,
      tasks: [],
    }
    const taskMap = new Map((milestone.tasks ?? []).map(task => [task.id, task]))
    const openTasks = initial.taskIds.map(id => taskMap.get(id) ?? { id, title: id, doneWhen: null })

    // Validate phase and reviewed commit inside serialize before spawning any subagent.
    await kernel.serialize(projectId, async () => {
      const current = await resolveOwnedPilot(projectId, sessionId)
      applyStartBlindQa(current, { commit: fullCommit, subagentSessionId: null }, kernel.now())
    })

    const prompt = blindQaPrompt({
      pilot: initial,
      milestone,
      openTasks,
      headCommit: fullCommit,
      verifyCommand: record.verifyCommand ?? '',
    })

    let spawned = null
    if (pilotPorts.spawner?.available?.() === true) {
      let route = pilotPorts.blindQaRoute ?? null
      if (!route && typeof pilotPorts.resolveBlindQaRoute === 'function') {
        route = await pilotPorts.resolveBlindQaRoute(projectId)
      }
      spawned = await pilotPorts.spawner.start({
        parent,
        cwd: initial.worktree || cwd,
        label: `blind-qa-${initial.milestoneId.toLowerCase()}`,
        ...(route ? { route } : { route: {} }),
        prompt,
        signal,
      })
    }

    const saved = await kernel.serialize(projectId, async () => {
      const current = await resolveOwnedPilot(projectId, sessionId)
      return saveRow(applyStartBlindQa(current, { commit: fullCommit, subagentSessionId: spawned?.childId ?? null }, kernel.now()))
    })
    return {
      pilot: saved,
      commit: fullCommit,
      spawned,
      prompt,
      instructions: pilotPhaseInstructions(saved, milestone, { superpowers: saved.superpowers }),
    }
  }

  async function pilotRecordQa({ sessionId, cwd, commit, verdict, summary }) {
    const projectId = await kernel.projectForCwd(cwd)
    await resolveOwnedPilot(projectId, sessionId)
    const fullCommit = await resolveCommitInProject(projectId, commit)
    return agentStep({ sessionId, cwd }, (row, pid) => {
      const listed = pilotPorts.listQaReports?.(pid) ?? pilotPorts.qaReportsOf?.(pid) ?? { reports: [] }
      const reports = Array.isArray(listed) ? listed : (listed.reports ?? [])
      return applyRecordQa(row, { commit: fullCommit, verdict, summary, reports }, kernel.now())
    })
  }

  const pilotBlock = ({ sessionId, cwd, reason }) =>
    agentStep({ sessionId, cwd }, row => applyBlock(row, { reason }, kernel.now()))

  async function pilotAnswer({ pilotId, text }) {
    const initial = await requirePilot(pilotId)
    const saved = await kernel.serialize(initial.projectId, async () => {
      const current = await requirePilot(pilotId)
      return saveRow(applyAnswer(current, { text }, kernel.now()))
    })
    await resumeAndDeliver(saved, gateResumeMessage('question', { answer: text }))
    return saved
  }

  async function pilotDecide({ pilotId, gate, revision = null, decision, text = null, confirmation }) {
    if (!['plan', 'review'].includes(gate)) throw fail('pilot-gate-unmet', 'Gate must be plan or review.')
    const initial = await requirePilot(pilotId)
    const saved = await kernel.serialize(initial.projectId, async () => {
      const current = await requirePilot(pilotId)
      // Consent for the merge is bound to the exact reviewed state, and checked
      // here so a direct service call cannot skip the human confirmation (M14.3).
      if (gate === 'review' && decision === 'approve' &&
          confirmation !== pilotConfirmationToken(pilotProject(current.projectId), current)) {
        throw coreFail('integration-confirmation-required', 'The confirmation is missing or outdated. Open the final review again.')
      }
      const next = gate === 'plan'
        ? applyPlanDecision(current, { revision, decision, text }, kernel.now())
        : applyReviewDecision(current, { revision, decision, text }, kernel.now())
      return saveRow(next)
    })
    if (HUMAN_WAIT_PHASES.has(saved.phase)) {
      await pauseIfHumanWait(saved)
    } else {
      await resumeAndDeliver(saved, gateResumeMessage(gate, { decision, text }))
    }
    return saved
  }

  async function pilotRecordMergeOutcome({ pilotId, outcome, text, commit = null, detail = null, verificationPending }) {
    const initial = await requirePilot(pilotId)
    const saved = await kernel.serialize(initial.projectId, async () => {
      const current = await requirePilot(pilotId)
      return saveRow(applyMergeOutcome(current, { outcome, text, commit, detail, verificationPending }, kernel.now()))
    })
    if (saved.phase === 'done') {
      await pilotPorts.goals?.complete?.(saved.sessionId, saved.goalId)
    } else {
      await resumeAndDeliver(saved, gateResumeMessage('merge', { decision: outcome, text: [text, detail].filter(Boolean).join('\n\n') }))
    }
    return saved
  }

  async function pilotPause({ pilotId }) {
    const initial = await requirePilot(pilotId)
    const saved = await kernel.serialize(initial.projectId, async () => {
      const current = await requirePilot(pilotId)
      if (current.phase === 'merging') kernel.assertNotIntegrating(current.projectId)
      return saveRow(applyPause(current, {}, kernel.now()))
    })
    await pauseIfHumanWait(saved)
    return saved
  }

  async function pilotRearm({ pilotId }) {
    const row = await requirePilot(pilotId)
    if (TERMINAL_PHASES.has(row.phase) || HUMAN_WAIT_PHASES.has(row.phase)) {
      throw fail('pilot-wrong-phase', `Pilot in ${row.phase} cannot re-arm its goal directly.`)
    }
    await resumeAndDeliver(row, gateResumeMessage('resume', {}))
    return structuredClone(row)
  }

  async function pilotResume({ pilotId }) {
    const initial = await requirePilot(pilotId)
    const saved = await kernel.serialize(initial.projectId, async () => {
      const current = await requirePilot(pilotId)
      return saveRow(applyResume(current, {}, kernel.now()))
    })
    if (HUMAN_WAIT_PHASES.has(saved.phase)) {
      await pauseIfHumanWait(saved)
    } else {
      await resumeAndDeliver(saved, gateResumeMessage('resume', {}))
    }
    return saved
  }

  async function pilotAbort({ pilotId }) {
    const initial = await requirePilot(pilotId)
    const saved = await kernel.serialize(initial.projectId, async () => {
      const current = await requirePilot(pilotId)
      if (current.phase === 'merging') kernel.assertNotIntegrating(current.projectId)
      return saveRow(applyAbort(current, {}, kernel.now()))
    })
    await pilotPorts.goals?.clear?.(saved.sessionId, saved.goalId)
    return saved
  }

  return {
    ...pilotSkills,
    pilotHydrate,
    pilotProject,
    pilotCreateRow,
    pilotAttachGoal,
    pilotGet,
    pilotGetById,
    pilotList,
    pilotStatus,
    pilotAsk,
    pilotAnswer,
    pilotSubmitSpec,
    pilotSubmitPlan,
    pilotDecide,
    pilotRecordMergeOutcome,
    pilotTaskDone,
    pilotFinishImplementation,
    pilotRecordReview,
    pilotStartBlindQa,
    pilotRecordQa,
    pilotPause,
    pilotResume,
    pilotRearm,
    pilotBlock,
    pilotAbort,
  }
}
