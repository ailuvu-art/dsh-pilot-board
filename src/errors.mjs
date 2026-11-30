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

export const STATUS_BY_CODE = Object.freeze({
  'not-a-project': 400,
  'roadmap-invalid': 422,
  'unknown-task': 404,
  'unknown-project': 404,
  'already-claimed': 409,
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
  'unknown-milestone': 404,
  'invalid-feedback': 400,
  'unknown-feedback': 404,
  'feedback-conflict': 409,
  'feedback-unavailable': 503,
  'roadmap-missing': 503,
  'integration-running': 409,
  'integration-confirmation-required': 409,
  'not-integrable': 409,
  'integration-unavailable': 503,
  'invalid-agent': 400,
  'agent-not-found': 404,
  'agent-invalid': 422,
  'agent-conflict': 409,
  'link-conflict': 409,
  'agents-unavailable': 503,
  'invalid-model': 400,
  'model-unavailable': 409,
  'model-not-assigned': 409,
  'models-unavailable': 503,
})

/** @param {keyof typeof STATUS_BY_CODE} code @param {string} message @param {Record<string, unknown>} [details] */
export const fail = (code, message, details) => new RoadmapError(code, message, STATUS_BY_CODE[code] ?? 400, details)
