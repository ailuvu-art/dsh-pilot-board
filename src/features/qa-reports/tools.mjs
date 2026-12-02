/** Agent tool of the QA reports feature: file a QA report on the tested commit (M5.1; docs/features/qa-reports.md). */

import { BASE_PATH } from '../../core/http.mjs'

/** Human words for a QA result id. */
const RESULT_WORDS = Object.freeze({ pass: 'Pass', fail: 'Fail', 'not-checked': 'Not checked' })

/**
 * A filed QA report as bounded text: identity, task, commit, verdict and the
 * count per result; never the evidence content (M5.1).
 * @param {import('./model.mjs').QaReportSummary & { superseded: import('./model.mjs').ReportRef|null }} report
 * @returns {string}
 */
export function renderQaReport(report) {
  const counts = ['pass', 'fail', 'not-checked']
    .map(result => [result, report.results.filter(row => row.result === result).length])
    .filter(([, count]) => count > 0)
    .map(([result, count]) => `${RESULT_WORDS[result]} ${count}`)
  const items = report.results.reduce((sum, row) => sum + row.evidence.length, 0)
  const lines = [
    `Filed QA report ${report.id} on ${report.taskId} for commit ${report.commit}${report.build === null ? '' : ` (build ${report.build})`} by ${report.author}.`,
    `Verdict: ${report.verdict}. Results: ${counts.join(', ')} across ${report.results.length} criteria, with ${items} evidence item${items === 1 ? '' : 's'} stored.`,
    report.superseded === null
      ? 'It is the first report on this task.'
      : `It supersedes report ${report.superseded.id} on commit ${report.superseded.commit}; that report and its evidence stay readable unchanged.`,
    'Reports are immutable: after a fix, test the new commit and file a new report.',
    `Board HTTP read route (needs the board's connection, not for agent calls): GET ${BASE_PATH}/projects/${report.projectId}/qa-reports?taskId=${encodeURIComponent(report.taskId)}`,
  ]
  return lines.join('\n')
}

/**
 * @param {import('../../core/tool-kit.mjs').ToolKit} kit
 * @returns {import('../../core/tool-kit.mjs').ToolDefinition[]}
 */
export function tools({ service, run, output }) {
  return [
    {
      name: 'roadmap_report_qa',
      description:
        'File an immutable QA report on the task this session (or the session that delegated to this sub-agent) holds in progress: '
        + 'the tested commit, an optional build label, and one result per done criterion — pass, fail, or not-checked — each with at least one evidence item. '
        + 'Evidence is either inline text (command output, logs, reasons) or a file path (PNG/JPEG/GIF/WebP capture, or a UTF-8 text file), copied into the board. '
        + 'A later report supersedes, never overwrites, an earlier one. Returns the report ID and verdict.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['commit', 'results'],
        properties: {
          commit: { type: 'string', description: 'Hex sha of the tested commit (git rev-parse HEAD); must exist in this repository.' },
          task_id: { type: 'string', description: 'Optional task ID (such as "M1.1") when filing independent QA for an active milestone pilot.' },
          build: { type: 'string', description: 'Optional one-line build label, such as a package version or build ID.' },
          summary: { type: 'string', description: 'Optional overall summary of the QA run.' },
          results: {
            type: 'array',
            description: 'One entry per criterion (1–50).',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['criterion', 'result', 'evidence'],
              properties: {
                criterion: { type: 'string', description: 'The done criterion checked, in words.' },
                result: { type: 'string', enum: ['pass', 'fail', 'not-checked'] },
                note: { type: 'string', description: 'Optional short explanation.' },
                evidence: {
                  type: 'array',
                  description: '1–10 items. For not-checked, give the reason as text evidence.',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['title'],
                    properties: {
                      title: { type: 'string', description: 'One-line title shown on the board.' },
                      text: { type: 'string', description: 'Inline evidence text. Give exactly one of text or path.' },
                      path: { type: 'string', description: 'File to copy permanently, inside the working directory or the temporary directory: a PNG/JPEG/GIF/WebP image (≤ 2 MB) or a UTF-8 text file.' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      output,
      presentCall: (args) => `Report QA on ${String(args?.commit ?? '').slice(0, 7)}`,
      async execute(args, exec) {
        return run(exec, async (caller) => {
          // The session that delegated to this sub-agent (DSH header; never a tool argument).
          const header = exec?.agent?.session?.header
          const parent = header?.origin === 'subagent' && typeof header.parentSession === 'string' ? header.parentSession : undefined
          const report = await service.reportQa({ ...caller, parent }, {
            commit: args?.commit, build: args?.build, summary: args?.summary, results: args?.results, taskId: args?.task_id,
          })
          return renderQaReport(report)
        }, true)
      },
    },
  ]
}
