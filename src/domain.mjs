/** Storage domain specs (SPEC §9, P2.2), built lazily so tests never need DSH packages. */
import { createRequire } from 'node:module'
import { DOMAIN_SPEC, ARCHIVE_DOMAIN_SPEC, FEEDBACK_DOMAIN_SPEC, AGENTS_DOMAIN_SPEC, QA_BLOB_DOMAIN_SPEC, ROADMAPS_DOMAIN_SPEC, PILOTS_DOMAIN_SPEC, CHANGE_REQUESTS_DOMAIN_SPEC } from './core/store.mjs'
import { roadmapDocSchema } from './core/roadmap-doc.mjs'
import { agentDirectoryDocSchema } from './features/agents/schema.mjs'
import { FEEDBACK_CATEGORIES, FEEDBACK_STATUSES } from './features/milestone-feedback/service.mjs'
import { masterProposalSchema, masterSessionSchema } from './features/master/schema.mjs'
import { pilotRowSchema } from './features/pilot/schema.mjs'
import { qaBlobSchema, qaEvidenceSchema, qaReportSchema } from './features/qa-reports/schema.mjs'

const require = createRequire(import.meta.url)
const LEGACY_REPLY_STATES = /** @type {const} */ (['in_progress', 'failed', 'uncertain', 'delivered'])

/** @returns zod's `z` (the runtime module or its default export). */
function zodModule() {
  const zod = require('zod')
  return zod.z ?? zod
}

/**
 * The LedgerEvent shape, shared by the active record and the archive table.
 * The schema builders take `z` so a test can run the real schema without DSH.
 * Storage re-parses every record through these on open and zod strips unknown
 * keys, so every field the ledger persists must be listed here.
 */
export function ledgerEventSchema(z) {
  return z.object({
    seq: z.number().int(),
    taskId: z.string(),
    kind: z.enum(['claim', 'note', 'submit', 'block', 'unblock', 'approve', 'mark-done', 'feedback', 'release', 'reopen', 'integrate']),
    actor: z.enum(['agent', 'human', 'system']),
    sessionId: z.string().optional(),
    worktree: z.string().optional(),
    branch: z.string().optional(),
    text: z.string().optional(),
    outcome: z.enum(['merged', 'conflict', 'check-failed', 'blocked']).optional(),
    commit: z.string().optional(),
    detail: z.string().optional(),
    // A block that waits for a human answer; optional, so older events validate unchanged.
    needsHumanInput: z.literal(true).optional(),
    // Provenance of a synthetic cross-machine claim (`synthesizeHydratedEvents`).
    synced: z.literal(true).optional(),
    verificationPending: z.boolean().optional(),
    at: z.number().int(),
  })
}

/**
 * The active domain: project records. The checkpoint fields are optional, so
 * a record written before them opens and validates unchanged (still version
 * 1: no format break, so no version bump and no restamp on load).
 */
export function projectRecordSchema(z) {
  const ledgerEvent = ledgerEventSchema(z)
  const taskState = z.object({
    status: z.enum(['todo', 'in_progress', 'blocked', 'review', 'done']),
    claim: z.object({
      sessionId: z.string(),
      worktree: z.string().nullable(),
      branch: z.string().nullable(),
      at: z.number().int(),
    }).nullable(),
    lastSummary: z.string().nullable(),
    lastFeedback: z.string().nullable(),
    lastClaimant: z.string().nullable(),
    chatSessionIds: z.array(z.string()).optional(),
    // Folded block state a checkpoint can carry; optional, so older checkpoints validate unchanged.
    blockerReason: z.string().optional(),
    needsHumanInput: z.literal(true).optional(),
    synced: z.literal(true).optional(),
    updatedAt: z.number().int(),
    verificationPending: z.boolean().optional(),
  })
  const claimMetadata = z.object({ sessionId: z.string(), worktree: z.string().optional(), branch: z.string().optional() })
  const checkpoint = z.object({
    taskId: z.string(), seq: z.number().int(), state: taskState,
    lastClaim: claimMetadata.optional(),
    claims: z.array(claimMetadata).optional(),
    feedback: z.array(z.string()).optional(),
    lastEvent: z.object({ kind: z.string(), text: z.string().optional() }).optional(),
  })
  return z.object({
    projectId: z.string(),
    commonDir: z.string(),
    repoName: z.string(),
    baseBranch: z.string(),
    roadmapPath: z.string(),
    events: z.array(ledgerEvent),
    updatedAt: z.number().int(),
    checkpoints: z.array(checkpoint).optional(),
    sequenceFloor: z.number().int().optional(),
    verifyCommand: z.string().optional(),
    pilotConfig: z.object({ superpowers: z.boolean().optional(), superpowersInstall: z.enum(['project']).nullable().optional(), maxGoalRounds: z.number().int().positive().optional() }).optional(),
    // M12.2: where the roadmap lives and the settings version. Optional: undefined reads 'git' and 1.
    roadmapSource: z.enum(['git', 'db']).optional(),
    configVersion: z.number().int().positive().optional(),
    // M17.1: where the board syncs. Undefined reads 'local'; remoteName defaults to 'origin'.
    syncMode: z.enum(['local', 'origin']).optional(),
    remoteName: z.string().optional(),
    originPush: z.object({
      outcome: z.enum(['pushed', 'failed']),
      reason: z.string().nullable(),
      at: z.number().int(),
      commit: z.string().nullable(),
      branch: z.string(),
      remote: z.string(),
    }).optional(),
    bundleSync: z.object({
      bundleHash: z.string(),
      localBundleHash: z.string().optional(),
      treeSha: z.string().nullable(),
      baseCommit: z.string().nullable(),
      at: z.number().int(),
    }).optional(),
    // Passive compatibility for question exchanges already stored on disk.
    questions: z.array(z.object({
      id: z.string(),
      taskId: z.string(),
      sessionId: z.string(),
      text: z.string(),
      at: z.number().int(),
      reply: z.object({
        text: z.string(),
        messageId: z.string(),
        status: z.enum(LEGACY_REPLY_STATES),
        reason: z.string().nullable(),
      }).nullable(),
      acknowledgment: z.object({ text: z.string(), at: z.number().int() }).optional(),
    })).optional(),
  })
}

/** Passive schemas for retired tables; keep their on-disk format unchanged. */
export function legacyRevisionSchemas(z) {
  const revision = z.object({
    id: z.string().uuid(),
    projectId: z.string(),
    taskId: z.string(),
    type: z.enum(['spec', 'plan']),
    author: z.string(),
    content: z.string().refine(content => content.trim() !== ''),
    // M3.3: submission order; optional so M3.1 rows stay valid.
    number: z.number().int().positive().optional(),
    at: z.number().int().optional(),
  })
  // M3.2: one row per decided revision, keyed by the revision UUID.
  const decisionEntry = z.object({
    version: z.number().int().positive(),
    decision: z.enum(['approve', 'request-changes']),
    reason: z.string().nullable(),
    actor: z.string(),
    at: z.number().int(),
  })
  const decision = z.object({
    revisionId: z.string().uuid(),
    projectId: z.string(),
    taskId: z.string(),
    entries: z.array(decisionEntry).min(1),
  })
  // M4.1: immutable artifacts and append-only feedback, each naming one exact
  // revision, keyed by their own UUID. New tables: existing rows are unchanged.
  const artifact = z.object({
    id: z.string().uuid(),
    projectId: z.string(),
    taskId: z.string(),
    revisionId: z.string().uuid(),
    kind: z.enum(['html', 'mermaid']),
    title: z.string().refine(title => title.trim() !== ''),
    content: z.string().refine(content => content.trim() !== ''),
    author: z.string(),
    at: z.number().int(),
  })
  const revisionFeedback = z.object({
    id: z.string().uuid(),
    projectId: z.string(),
    taskId: z.string(),
    revisionId: z.string().uuid(),
    artifactId: z.string().uuid().nullable(),
    text: z.string().refine(text => text.trim() !== ''),
    actor: z.string(),
    at: z.number().int(),
  })
  return { revision, decision, artifact, revisionFeedback }
}

/** The active domain spec built on `projectRecordSchema`. */
export function roadmapDomainSpec() {
  const storageDomain = require('@deepseek-ai/dsh-storage-domain')
  const z = zodModule()
  const projectRecord = projectRecordSchema(z)
  const { revision, decision, artifact, revisionFeedback } = legacyRevisionSchemas(z)
  return storageDomain.defineDomain({
    name: DOMAIN_SPEC.name,
    version: DOMAIN_SPEC.version,
    layout: 'per-record',
    tables: {
      projects: storageDomain.domainTable(projectRecord),
      revisions: storageDomain.domainTable(revision),
      decisions: storageDomain.domainTable(decision),
      artifacts: storageDomain.domainTable(artifact),
      revision_feedback: storageDomain.domainTable(revisionFeedback),
      // M5.1: immutable QA reports and evidence metadata (new tables; existing rows unchanged).
      qa_reports: storageDomain.domainTable(qaReportSchema(z)),
      qa_evidence: storageDomain.domainTable(qaEvidenceSchema(z)),
      // M10: Master sessions and proposals (new tables; existing rows unchanged).
      master_sessions: storageDomain.domainTable(masterSessionSchema(z)),
      master_proposals: storageDomain.domainTable(masterProposalSchema(z)),
    },
  })
}

/**
 * The archive domain: one record per archived event, keyed by the adapter's
 * deterministic encoding of `[projectId, taskId, seq]`. Opened only when the
 * first event is archived or history is explicitly requested (see `store.mjs`),
 * so a normal load never reads it.
 */
export function roadmapArchiveDomainSpec() {
  const storageDomain = require('@deepseek-ai/dsh-storage-domain')
  const z = zodModule()
  return storageDomain.defineDomain({
    name: ARCHIVE_DOMAIN_SPEC.name,
    version: ARCHIVE_DOMAIN_SPEC.version,
    layout: 'per-record',
    tables: { archives: storageDomain.domainTable(ledgerEventSchema(z)) },
  })
}

/**
 * The feedback domain (M6.1): one record per milestone feedback item, keyed by
 * the adapter's encoding of `[projectId, id]` (see `feedbackKey`). Kept apart
 * from the task ledger and opened lazily on the first feedback request.
 */
/** One milestone feedback record (M6.1/M6.2/M6.4). @param {any} z */
export function feedbackRecordSchema(z) {
  const resolution = z.object({
    actor: z.string(),
    at: z.number().int(),
    targetTaskId: z.string().optional(),
    reason: z.string().optional(),
  })
  return z.object({
    id: z.string(),
    projectId: z.string(),
    milestoneId: z.string(),
    sourceTaskId: z.string().nullable(),
    text: z.string(),
    category: z.enum([...FEEDBACK_CATEGORIES]).nullable(),
    actor: z.string(),
    createdAt: z.number().int(),
    version: z.number().int(),
    status: z.enum([...FEEDBACK_STATUSES]),
    resolution: resolution.nullable(),
    // M6.2: the prepared follow-up task. Optional, so M6.1 records validate unchanged.
    conversion: z.object({
      destinationMilestoneId: z.string(),
      title: z.string(),
      criteria: z.string(),
      taskId: z.string(),
      baseCommit: z.string().nullable(),
      actor: z.string(),
      createdAt: z.number().int(),
    }).nullable().optional(),
    // Task ids of cancelled drafts, never reallocated. Optional for older records.
    retiredTaskIds: z.array(z.string()).optional(),
    // M6.4: agent sessions opened from this item, oldest first. Optional for older records.
    sessions: z.array(z.object({ sessionId: z.string(), at: z.number().int() })).optional(),
  })
}

/**
 * The feedback domain (M6.1): one record per milestone feedback item, keyed by
 * the adapter's encoding of `[projectId, id]` (see `feedbackKey`). Kept apart
 * from the task ledger and opened lazily on the first feedback request.
 */
export function roadmapFeedbackDomainSpec() {
  const storageDomain = require('@deepseek-ai/dsh-storage-domain')
  const z = zodModule()
  return storageDomain.defineDomain({
    name: FEEDBACK_DOMAIN_SPEC.name,
    version: FEEDBACK_DOMAIN_SPEC.version,
    layout: 'per-record',
    tables: { feedback: storageDomain.domainTable(feedbackRecordSchema(z)) },
  })
}

/** One agent model mapping row (M7.2). @param {any} z */
export function agentMappingSchema(z) {
  return z.object({
    projectId: z.string(),
    agent: z.string(),
    kind: z.enum(['default', 'route']),
    provider: z.string().optional(),
    model: z.string().optional(),
    reasoningEffort: z.string().optional(),
    updatedAt: z.number().int(),
  })
}

/** One delegation registry row (M7.3). @param {any} z */
export function agentDelegationSchema(z) {
  return z.object({
    projectId: z.string(),
    taskId: z.string(),
    agent: z.string(),
    parentSessionId: z.string(),
    childSessionId: z.string(),
    childName: z.string(),
    provider: z.string(),
    model: z.string(),
    reasoningEffort: z.string().optional(),
    at: z.number().int(),
  })
}

/**
 * The agents domain (M7.2): model mappings per project agent, and the
 * registry of subagents the board started (M7.3). Opened on first use.
 * M12.4 adds `definitions` (one agent directory document per project); a
 * declared table with no records loads empty, so the version stays 1.
 */
export function roadmapAgentsDomainSpec() {
  const storageDomain = require('@deepseek-ai/dsh-storage-domain')
  const z = zodModule()
  return storageDomain.defineDomain({
    name: AGENTS_DOMAIN_SPEC.name,
    version: AGENTS_DOMAIN_SPEC.version,
    layout: 'per-record',
    tables: {
      mappings: storageDomain.domainTable(agentMappingSchema(z)),
      delegations: storageDomain.domainTable(agentDelegationSchema(z)),
      definitions: storageDomain.domainTable(agentDirectoryDocSchema(z)),
    },
  })
}

/**
 * The storage schema's parse of one agent directory document (M12.4 §3.4):
 * the agents service runs it before every put.
 * @returns {((doc: any) => any) | undefined} undefined when zod is not installed (tests)
 */
export function agentDirectoryParser() {
  let schema
  try {
    schema = agentDirectoryDocSchema(zodModule())
  } catch {
    return undefined
  }
  return doc => schema.parse(doc)
}

/**
 * The QA evidence content domain (M5.1): one record per distinct content,
 * keyed by `sha256-<hex>`. Opened lazily on the first evidence write or read,
 * so a normal board load never holds evidence in memory.
 */
export function roadmapQaBlobDomainSpec() {
  const storageDomain = require('@deepseek-ai/dsh-storage-domain')
  return storageDomain.defineDomain({
    name: QA_BLOB_DOMAIN_SPEC.name,
    version: QA_BLOB_DOMAIN_SPEC.version,
    layout: 'per-record',
    tables: { blobs: storageDomain.domainTable(qaBlobSchema(zodModule())) },
  })
}

/**
 * The storage schema's parse of one roadmap document (M12.2 §3.4): the kernel
 * runs it before every put, so a document the next open would reject is never written.
 * @returns {((doc: any) => any) | undefined} undefined when zod is not installed (tests)
 */
export function roadmapDocParser() {
  let schema
  try {
    schema = roadmapDocSchema(zodModule())
  } catch {
    return undefined
  }
  return doc => schema.parse(doc)
}

/**
 * The roadmap documents domain (M12.2; docs/features/roadmap-store.md §2): one
 * `RoadmapDoc` per project, keyed by project id. Opened lazily, so a project on
 * 'git' never holds a document in memory.
 */
export function roadmapStoreDomainSpec() {
  const storageDomain = require('@deepseek-ai/dsh-storage-domain')
  return storageDomain.defineDomain({
    name: ROADMAPS_DOMAIN_SPEC.name,
    version: ROADMAPS_DOMAIN_SPEC.version,
    layout: 'per-record',
    tables: { roadmaps: storageDomain.domainTable(roadmapDocSchema(zodModule())) },
  })
}

export function roadmapPilotsDomainSpec() {
  const storageDomain = require('@deepseek-ai/dsh-storage-domain')
  return storageDomain.defineDomain({
    ...PILOTS_DOMAIN_SPEC,
    layout: 'per-record',
    tables: { pilots: storageDomain.domainTable(pilotRowSchema(zodModule())) },
  })
}

/**
 * One forge-sync row (M17.2; docs/features/forge-sync.md): the PR/MR a task or
 * pilot opened on its code host. `retryable` is derived, never stored.
 */
export function changeRequestRowSchema(z) {
  const text = z.string().nullable()
  return z.object({
    projectId: z.string(),
    subject: z.enum(['task', 'pilot']),
    subjectId: z.string(),
    label: z.string(),
    url: text,
    forge: text,
    host: text,
    owner: text,
    name: text,
    number: z.number().int().nullable(),
    branch: z.string(),
    baseBranch: z.string(),
    headSha: text,
    state: z.enum(['none', 'open', 'merged', 'closed']),
    draft: z.boolean(),
    checksRollup: z.enum(['none', 'pending', 'success', 'failure']),
    reviewDecision: z.enum(['approved', 'changes-requested', 'review-required', 'none']),
    mergeReady: z.boolean(),
    sessionId: text,
    lastAction: z.object({
      kind: z.enum(['open', 'merge']),
      outcome: z.enum(['ok', 'failed']),
      reason: text,
      step: text,
      at: z.number().int(),
    }).nullable(),
    stateError: text,
    // The verified host merge a retry finalizes from (M17.2 review), and the
    // base the host started from; optional so rows written before it validate.
    mergeBaseSha: text.optional(),
    // The confirmation a merge was given; its Retry must still match it (M17.2 review).
    mergeConsent: text.optional(),
    // The sync settings and repository the merge was started for (M17.2 review).
    mergeTarget: text.optional(),
    // The pilot approval (decision time) a merge attempt runs under: its restart identity.
    mergeApprovalAt: z.number().int().optional(),
    mergeReceipt: z.object({
      url: text, headSha: z.string(), baseBranch: z.string(), baseSha: text, at: z.number().int(),
    }).nullable().optional(),
    refreshedAt: z.number().int(),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
}

/** The forge-sync domain (M17.2): opened on the first change-request read or write. */
export function changeRequestsDomainSpec() {
  const storageDomain = require('@deepseek-ai/dsh-storage-domain')
  return storageDomain.defineDomain({
    ...CHANGE_REQUESTS_DOMAIN_SPEC,
    layout: 'per-record',
    tables: { change_requests: storageDomain.domainTable(changeRequestRowSchema(zodModule())) },
  })
}
