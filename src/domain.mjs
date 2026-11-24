/** Storage domain spec (SPEC §9), built lazily so tests never need DSH packages. */
import { createRequire } from 'node:module'
import { DOMAIN_SPEC } from './store.mjs'

const require = createRequire(import.meta.url)

export function roadmapDomainSpec() {
  const storageDomain = require('@deepseek-ai/dsh-storage-domain')
  const zod = require('zod')
  const z = zod.z ?? zod
  const ledgerEvent = z.object({
    seq: z.number().int(),
    planId: z.string(),
    kind: z.enum(['claim', 'note', 'submit', 'block', 'unblock', 'approve', 'feedback', 'release', 'reopen']),
    actor: z.enum(['agent', 'human', 'system']),
    sessionId: z.string().optional(),
    worktree: z.string().optional(),
    branch: z.string().optional(),
    text: z.string().optional(),
    at: z.number().int(),
  })
  const projectRecord = z.object({
    projectId: z.string(),
    commonDir: z.string(),
    repoName: z.string(),
    baseBranch: z.string(),
    roadmapPath: z.string(),
    events: z.array(ledgerEvent),
    updatedAt: z.number().int(),
  })
  return storageDomain.defineDomain({
    name: DOMAIN_SPEC.name,
    version: DOMAIN_SPEC.version,
    layout: 'per-record',
    tables: { projects: storageDomain.domainTable(projectRecord) },
  })
}
