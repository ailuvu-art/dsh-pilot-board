/** Storage rows of the master feature (spec 2026-12-01-master-agent §4, §5). */
export const PROPOSAL_KINDS = Object.freeze(['milestone-add', 'milestone-drop', 'milestone-restore', 'agent-upsert', 'agent-remove', 'model-map'])
export const PROPOSAL_STATES = Object.freeze(['pending', 'applied', 'rejected', 'stale'])

function selection(z) {
  return z.union([
    z.object({ kind: z.literal('default') }),
    z.object({ kind: z.literal('route'), provider: z.string(), model: z.string(), reasoningEffort: z.string().optional() }),
  ])
}

export function masterSessionSchema(z) {
  return z.object({
    projectId: z.string(),
    sessionId: z.string().nullable(),
    previous: z.array(z.string()),
    model: selection(z),
    sessionModel: selection(z).nullable(),
    updatedAt: z.number().int(),
  })
}

export function masterProposalSchema(z) {
  return z.object({
    id: z.string().uuid(),
    projectId: z.string(),
    sessionId: z.string(),
    kind: z.enum(PROPOSAL_KINDS),
    payload: z.string(),
    summary: z.string(),
    diff: z.string(),
    baseCommit: z.string().nullable(),
    fileHash: z.string().nullable(),
    afterHash: z.string().nullable(),
    warnings: z.array(z.string()),
    status: z.enum(PROPOSAL_STATES),
    reason: z.string().nullable(),
    commit: z.string().nullable(),
    // M12.3 db-mode Confirm: the roadmap document version written and the hash of its rendered Markdown.
    resultVersion: z.number().int().positive().nullable().optional(),
    resultHash: z.string().nullable().optional(),
    createdAt: z.number().int(),
    closedAt: z.number().int().nullable(),
  })
}
