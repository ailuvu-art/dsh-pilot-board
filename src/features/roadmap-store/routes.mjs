/**
 * Stored roadmap routes (M12.2; docs/features/roadmap-store.md §8.1). Every
 * mutating document route answers the published BoardView at the top level
 * plus `roadmap` (and `milestone`/`task`/`removed`), so the board's `mutate()`
 * can apply it as a view. Reordering lives under `order/…` so no literal
 * segment overlaps a parameter of the same method.
 */
import { badRequest, optionalString } from '../../core/http.mjs'

/** A required non-negative integer version. @param {Record<string, unknown>} body @param {string} field */
function version(body, field) {
  const value = body[field]
  if (!Number.isInteger(value) || value < 0) throw badRequest(`"${field}" must be a non-negative integer.`)
  return value
}

/** An optional integer version (absent or null → undefined). */
function optionalVersion(body, field) {
  return body[field] === undefined || body[field] === null ? undefined : version(body, field)
}

/** An optional string or null, kept as given (absent → undefined). */
function stringOrNull(body, field) {
  const value = body[field]
  if (value === undefined) return undefined
  if (value !== null && typeof value !== 'string') throw badRequest(`"${field}" must be a string or null.`)
  return value
}

/** An optional array of strings. */
function stringList(body, field, required = false) {
  const value = body[field]
  if (value === undefined && !required) return undefined
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw badRequest(`"${field}" must be an array of strings.`)
  return value
}

/** An optional boolean. */
function flag(body, field) {
  const value = body[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw badRequest(`"${field}" must be a boolean.`)
  return value
}

/** Only the fields a body actually carries, so an absent field never overwrites. */
const defined = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined))

/**
 * @param {ReturnType<import('../../core/http.mjs').createRouter>} router
 * @param {import('../../api.mjs').ApiDeps} deps
 */
export function routes(router, { service }) {
  const base = '/projects/:projectId/roadmap'

  router.get(base, async ({ params, send }) => send(200, await service.roadmapDocument(params.projectId)))

  router.post(`${base}/source`, async ({ params, body, send }) => {
    const { projectId } = params
    const input = await body()
    if (input.source !== 'git' && input.source !== 'db') throw badRequest('"source" must be "git" or "db".')
    const mode = optionalString(input, 'mode')
    send(200, await service.roadmapSetSource(projectId, defined({
      source: input.source,
      // Required (§8.1): a switch without a known config version would skip the conflict check.
      baseConfigVersion: version(input, 'baseConfigVersion'),
      mode,
      baseVersion: optionalVersion(input, 'baseVersion'),
      allowOverwrite: flag(input, 'allowOverwrite'),
      exportToFile: flag(input, 'exportToFile'),
      commitToBase: flag(input, 'commitToBase'),
    })))
  })

  router.post(`${base}/import`, async ({ params, body, send }) => {
    const { projectId } = params
    const input = await body()
    send(200, await service.roadmapImport(projectId, defined({
      baseVersion: version(input, 'baseVersion'),
      from: optionalString(input, 'from'),
      markdown: optionalString(input, 'markdown'),
    })))
  })

  router.get(`${base}/export`, async ({ params, url, send }) => {
    const { projectId } = params
    const source = url.searchParams.get('source')
    if (source !== null && source !== 'db' && source !== 'git') throw badRequest('Query parameter "source" must be "db" or "git".')
    send(200, await service.roadmapExport(projectId, { source: source ?? undefined }))
  })

  router.post(`${base}/export-file`, async ({ params, body, send }) => {
    const { projectId } = params
    const input = await body()
    send(200, await service.roadmapExportFile(projectId, { commitToBase: flag(input, 'commitToBase') === true }))
  })

  router.put(`${base}/meta`, async ({ params, body, send }) => {
    const { projectId } = params
    const input = await body()
    send(200, await service.roadmapSetMeta(projectId, defined({
      baseVersion: version(input, 'baseVersion'), title: stringOrNull(input, 'title'), preamble: optionalString(input, 'preamble'),
    })))
  })

  router.post(`${base}/milestones`, async ({ params, body, send }) => {
    const { projectId } = params
    const input = await body()
    send(201, await service.roadmapAddMilestone(projectId, defined({
      baseVersion: version(input, 'baseVersion'),
      id: optionalString(input, 'id'),
      title: input.title,
      description: optionalString(input, 'description'),
      afterMilestoneId: stringOrNull(input, 'afterMilestoneId'),
    })))
  })

  router.put(`${base}/order/milestones`, async ({ params, body, send }) => {
    const { projectId } = params
    const input = await body()
    send(200, await service.roadmapOrderMilestones(projectId, { baseVersion: version(input, 'baseVersion'), milestoneIds: stringList(input, 'milestoneIds', true) }))
  })

  router.put(`${base}/milestones/:milestoneId`, async ({ params, body, send }) => {
    const { projectId, milestoneId } = params
    const input = await body()
    const dropped = input.dropped
    if (dropped !== undefined && dropped !== null && (typeof dropped !== 'object' || Array.isArray(dropped))) throw badRequest('"dropped" must be an object or null.')
    send(200, await service.roadmapUpdateMilestone(projectId, milestoneId, defined({
      baseVersion: version(input, 'baseVersion'),
      title: input.title,
      description: optionalString(input, 'description'),
      dropped: dropped === undefined || dropped === null ? dropped : defined({ date: optionalString(dropped, 'date'), reason: dropped.reason }),
    })))
  })

  router.delete(`${base}/milestones/:milestoneId`, async ({ params, body, send }) => {
    const { projectId, milestoneId } = params
    const input = await body()
    send(200, await service.roadmapRemoveMilestone(projectId, milestoneId, { baseVersion: version(input, 'baseVersion') }))
  })

  router.post(`${base}/milestones/:milestoneId/tasks`, async ({ params, body, send }) => {
    const { projectId, milestoneId } = params
    const input = await body()
    send(201, await service.roadmapAddTask(projectId, milestoneId, defined({
      baseVersion: version(input, 'baseVersion'),
      id: optionalString(input, 'id'),
      title: input.title,
      description: optionalString(input, 'description'),
      doneWhen: stringOrNull(input, 'doneWhen'),
      depends: stringList(input, 'depends'),
      afterTaskId: stringOrNull(input, 'afterTaskId'),
    })))
  })

  router.put(`${base}/order/milestones/:milestoneId/tasks`, async ({ params, body, send }) => {
    const { projectId, milestoneId } = params
    const input = await body()
    send(200, await service.roadmapOrderTasks(projectId, milestoneId, { baseVersion: version(input, 'baseVersion'), taskIds: stringList(input, 'taskIds', true) }))
  })

  router.put(`${base}/tasks/:taskId`, async ({ params, body, send }) => {
    const { projectId, taskId } = params
    const input = await body()
    send(200, await service.roadmapUpdateTask(projectId, taskId, defined({
      baseVersion: version(input, 'baseVersion'),
      title: input.title,
      description: optionalString(input, 'description'),
      doneWhen: stringOrNull(input, 'doneWhen'),
      depends: stringList(input, 'depends'),
    })))
  })

  router.delete(`${base}/tasks/:taskId`, async ({ params, body, send }) => {
    const { projectId, taskId } = params
    const input = await body()
    send(200, await service.roadmapRemoveTask(projectId, taskId, { baseVersion: version(input, 'baseVersion') }))
  })
}
