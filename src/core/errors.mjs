/** Typed failures shared by the service, tools, and HTTP API (SPEC §6, §10). */
export class RoadmapError extends Error {
  /**
   * @param {string} code stable code from SPEC §6 @param {string} message @param {number} [status]
   * @param {Record<string, unknown>} [details] extra JSON fields for the HTTP error body (e.g. the latest record on a conflict)
   */
  constructor(code, message, status = 400, details) {
    super(message)
    this.name = 'RoadmapError'
    this.code = code
    this.status = status
    if (details !== undefined) this.details = details
  }
}

/**
 * Codes the kernel throws or that more than one feature shares. A code only
 * one feature uses belongs in that feature's `errors.mjs` (`defineErrors`).
 */
export const STATUS_BY_CODE = Object.freeze({
  'not-a-project': 400,
  'roadmap-invalid': 422,
  'unknown-task': 404,
  'unknown-project': 404,
  'already-claimed': 409,
  'milestone-dropped': 409,
  'milestone-piloted': 409,
  'dependencies-open': 409,
  'session-has-claim': 409,
  'not-claim-holder': 403,
  'invalid-transition': 409,
  'worktree-exists': 409,
  'session-busy': 409,
  'session-archived': 409,
  'start-unavailable': 503,
  'unknown-session': 404,
  'start-failed': 500,
  'no-working-tree': 409,
  'roadmap-missing': 503,
  // Milestone feedback (the retired revision feedback used it too).
  'invalid-feedback': 400,
  // Lazily opened feature storage (src/core/store.mjs) and the feature's routes.
  'feedback-unavailable': 503,
  'agents-unavailable': 503,
  'integration-running': 409,
  'integration-confirmation-required': 409,
  'not-integrable': 409,
  'integration-unavailable': 503,
  // Stored roadmaps (M12.2): the lazy domain, settings versions, and codes several features throw.
  'roadmap-store-unavailable': 503,
  'config-version-conflict': 409,
  'unknown-milestone': 404,
  'base-busy': 409,
  // The `.roadmap/` codec and tree reader throw it; the project-sync feature reports it.
  'bundle-invalid': 422,
  // M17.1: a project cannot switch to origin mode without a configured remote.
  'origin-missing': 409,
  'origin-probe-failed': 503,
  // Shared by origin-sync and forge-sync: the action needs origin sync mode.
  'origin-mode-required': 409,
  // M17.2: integration and pilot routes refuse a local merge while a PR/MR must merge on the host.
  'forge-merge-required': 409,
})

/** @param {keyof typeof STATUS_BY_CODE} code @param {string} message @param {Record<string, unknown>} [details] */
export const fail = (code, message, details) => new RoadmapError(code, message, STATUS_BY_CODE[code] ?? 400, details)

/**
 * A feature's own error catalog: `code → HTTP status`. Returns a `fail`
 * that knows these codes and the core codes, so a feature never edits this
 * file to add one. Codes must be unique across core and every feature
 * (tests/unit/architecture.test.mjs checks it).
 * @template {Record<string, number>} T
 * @param {T} statuses
 * @returns {((code: keyof T | keyof typeof STATUS_BY_CODE, message: string, details?: Record<string, unknown>) => RoadmapError) & { codes: Readonly<T> }}
 */
export function defineErrors(statuses) {
  const codes = Object.freeze({ ...statuses })
  for (const code of Object.keys(codes)) {
    if (code in STATUS_BY_CODE) throw new Error(`roadmap-board: error code ${code} is already a core code`)
  }
  const featureFail = (code, message, details) => new RoadmapError(code, message, codes[code] ?? STATUS_BY_CODE[code] ?? 400, details)
  return Object.assign(featureFail, { codes })
}
