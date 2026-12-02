/** Error codes of the agents feature (stable; documented in SPEC §10). */
import { defineErrors } from '../../core/errors.mjs'

export const fail = defineErrors({
  'invalid-agent': 400,
  'agent-not-found': 404,
  'agent-invalid': 422,
  'agent-conflict': 409,
  // M12.4: an export would overwrite a .agent/agents file edited outside the board.
  'agent-file-conflict': 409,
  'link-conflict': 409,
  'invalid-model': 400,
  'model-unavailable': 409,
  'model-not-assigned': 409,
  'models-unavailable': 503,
})

export const errors = fail.codes
