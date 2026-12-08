/** Error codes of the project-sync feature (spec 2026-12-08 §4, §5). */
import { defineErrors } from '../../core/errors.mjs'

export const fail = defineErrors({
  'sync-diverged': 409,
  'bundle-invalid': 422,
  'bundle-missing': 404,
})

export const errors = fail.codes
