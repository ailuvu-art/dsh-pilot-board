/**
 * Storage schemas of the QA reports feature (M5.1), wired into the domain
 * specs by `src/domain.mjs`. Builders take `z`, so tests need no DSH packages.
 * Report rows and evidence metadata are small and live in the active domain;
 * evidence content lives in its own lazily opened blob domain.
 */

/** @param {any} z */
export function qaReportSchema(z) {
  const evidenceRef = z.object({
    id: z.string().uuid(),
    title: z.string(),
    kind: z.enum(['text', 'image']),
    mediaType: z.string(),
    length: z.number().int().nonnegative(),
  })
  return z.object({
    id: z.string().uuid(),
    projectId: z.string(),
    taskId: z.string(),
    commit: z.string().regex(/^[0-9a-f]{40,64}$/),
    build: z.string().nullable(),
    branch: z.string().nullable(),
    summary: z.string().nullable(),
    results: z.array(z.object({
      criterion: z.string().refine(text => text.trim() !== ''),
      result: z.enum(['pass', 'fail', 'not-checked']),
      note: z.string().nullable(),
      evidence: z.array(evidenceRef).min(1),
    })).min(1),
    author: z.string(),
    at: z.number().int(),
  })
}

/** Evidence metadata; the content is in the blob domain under `blob`. @param {any} z */
export function qaEvidenceSchema(z) {
  return z.object({
    id: z.string().uuid(),
    projectId: z.string(),
    taskId: z.string(),
    reportId: z.string().uuid(),
    title: z.string(),
    kind: z.enum(['text', 'image']),
    mediaType: z.string(),
    length: z.number().int().nonnegative(),
    blob: z.string().regex(/^sha256-[0-9a-f]{64}$/),
    at: z.number().int(),
    syncedWithoutBlob: z.literal(true).optional(),
  })
}

/** One record per distinct content, keyed by `sha256-<hex>`. @param {any} z */
export function qaBlobSchema(z) {
  return z.object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    content: z.string(),
    at: z.number().int(),
  })
}
