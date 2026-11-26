/** Typed failures shared by the service, tools, and HTTP API (SPEC §6, §10). */
export class RoadmapError extends Error {
  /** @param {string} code stable code from SPEC §6 @param {string} message @param {number} [status] */
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'RoadmapError'
    this.code = code
    this.status = status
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
})

/** @param {keyof typeof STATUS_BY_CODE} code @param {string} message */
export const fail = (code, message) => new RoadmapError(code, message, STATUS_BY_CODE[code] ?? 400)
