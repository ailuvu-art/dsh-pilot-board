/** Error codes of the milestone feedback feature (stable; documented in SPEC §10). */
import { defineErrors } from '../../core/errors.mjs'

export const fail = defineErrors({
  'unknown-milestone': 404,
  'unknown-feedback': 404,
  'feedback-conflict': 409,
})

export const errors = fail.codes
