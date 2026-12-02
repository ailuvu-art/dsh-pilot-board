/**
 * Storage schema of the per-project agent directory (M12.4;
 * docs/features/roadmap-store.md §2.4): one `AgentDirectoryDoc` per project in
 * table `definitions` of `dsh_roadmap_board_agents_v1`. The builders take `z`
 * so `src/domain.mjs` wires them and tests run them without DSH.
 */
import { BODY_MAX_BYTES, DESCRIPTION_MAX, NAME_MAX } from '../../core/agent-fields.mjs'

/** Most agents one project stores. */
export const AGENTS_MAX = 100
/** Unmanaged frontmatter lines kept per agent, and the longest one. */
export const EXTRA_LINES_MAX = 50
export const EXTRA_LINE_MAX = 1024

/** @param {any} z */
export function agentDefinitionEntrySchema(z) {
  return z.object({
    name: z.string().min(1).max(NAME_MAX),
    description: z.string().min(1).max(DESCRIPTION_MAX),
    body: z.string().min(1).refine(text => Buffer.byteLength(text, 'utf8') <= BODY_MAX_BYTES, `body exceeds ${BODY_MAX_BYTES} bytes`),
    extra: z.array(z.string().max(EXTRA_LINE_MAX)).max(EXTRA_LINES_MAX),
    // sha256 of .agent/agents/<name>.md as last imported or exported; null when never on disk.
    fileHash: z.string().nullable(),
    updatedAt: z.number().int(),
  })
}

/** @param {any} z */
export function agentDirectoryDocSchema(z) {
  return z.object({
    projectId: z.string().min(1),
    version: z.number().int().positive(),
    agents: z.array(agentDefinitionEntrySchema(z)).max(AGENTS_MAX),
    importedAt: z.number().int().nullable(),
    exportedAt: z.number().int().nullable(),
    updatedAt: z.number().int(),
  })
}
