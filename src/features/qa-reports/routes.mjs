/** QA reports and their evidence on the board (M5.1; docs/features/qa-reports.md). Read-only: agents file reports through the tool. */

/**
 * @param {ReturnType<import('../../core/http.mjs').createRouter>} router
 * @param {import('../../api.mjs').ApiDeps} deps
 */
export function routes(router, { service }) {
  // Newest first within a task; no evidence content. Task-scoped queries include branchHead.
  router.get('/projects/:projectId/qa-reports', async ({ params, url, send }) => {
    const taskId = url.searchParams.get('taskId')
    if (taskId === null || taskId === '') {
      send(200, service.listQaReports({ projectId: params.projectId }))
      return
    }
    const { reports } = service.listQaReports({ projectId: params.projectId, taskId })
    let branchHead = null
    try {
      if (typeof service.taskBranchHead === 'function') branchHead = await service.taskBranchHead({ projectId: params.projectId, taskId })
    } catch {
      // The service logs git failures; the reports still matter more than the HEAD comparison.
      branchHead = null
    }
    send(200, { reports, branchHead })
  })

  router.get('/projects/:projectId/qa-reports/:reportId', ({ params, send }) => {
    send(200, service.getQaReport({ projectId: params.projectId, reportId: params.reportId }))
  })

  // One evidence item with its content and the report (commit, build, standing) it belongs to.
  router.get('/projects/:projectId/qa-evidence/:evidenceId', async ({ params, send }) => {
    send(200, await service.getQaEvidence({ projectId: params.projectId, evidenceId: params.evidenceId }))
  })
}
