/** Error codes of the delegate feature (docs/features/delegate.md). */
import { defineErrors } from '../../core/errors.mjs'

export const fail = defineErrors({
  'not-claimant': 403,
  'delegate-unavailable': 503,
  'invalid-delegation': 400,
})

export const errors = fail.codes
