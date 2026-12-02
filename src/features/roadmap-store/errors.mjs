/** Error codes of the roadmap-store feature (M12.2; docs/features/roadmap-store.md §8.3). */
import { defineErrors } from '../../core/errors.mjs'

export const fail = defineErrors({
  'roadmap-version-conflict': 409,
  'roadmap-source-git': 409,
  'roadmap-empty': 409,
  'invalid-roadmap-edit': 400,
  'duplicate-roadmap-id': 409,
  'task-has-dependents': 409,
  'task-active': 409,
})

export const errors = fail.codes
