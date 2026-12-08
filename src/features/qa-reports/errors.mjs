/** Error codes of the QA reports feature (M5.1; docs/features/qa-reports.md). */
import { defineErrors } from '../../core/errors.mjs'

export const fail = defineErrors({
  'invalid-qa-report': 400,
  'unknown-commit': 400,
  'invalid-qa-report-id': 400,
  'unknown-qa-report': 404,
  'invalid-evidence-id': 400,
  'unknown-evidence': 404,
  'qa-evidence-not-synced': 404,
})

export const errors = fail.codes
