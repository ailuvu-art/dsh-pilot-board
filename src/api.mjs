/**
 * The browser transport: authenticated HTTP + SSE (SPEC §10).
 *
 * Every request passes `rejection(req)` (the Host's
 * `ctx.connection.requestRejection`) before a route is read. Mutations go
 * through the RoadmapService and answer with the resulting BoardView; the
 * board's live view arrives on one SSE stream per project, shared by every
 * open tab and ended by `close()` when the plugin unloads.
 */

import { RoadmapError, fail } from './core/errors.mjs'

export const BASE_PATH = '/api/roadmap-board'
/** Keep-alive interval inside an open SSE response. */
export const PING_MS = 15_000
/** Hard bound on a request body (SPEC §10, CONTRACTS). */
export const MAX_BODY_BYTES = 64 * 1024

const JSON_TYPE = 'application/json; charset=utf-8'
const SSE_TYPE = 'text/event-stream; charset=utf-8'

/**
 * The actor of every board action. The Host authenticates the board through
 * `requestRejection` but identifies no individual user, so board actions are
 * recorded as the ledger records them: `human`. Never read from the payload.
 */
export const BOARD_ACTOR = 'human'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** One service subscription shared by every stream watching `projectId`. */
const channelFor = (channels, service, projectId) => {
  let channel = channels.get(projectId)
  if (channel !== undefined) return channel
  /** @type {Set<(view: object) => void>} */
  const listeners = new Set()
  const unsubscribe = service.subscribe(projectId, (view) => {
    for (const listener of [...listeners]) {
      try {
        listener(view)
      } catch {
        // A dropped socket unregisters through its own close handler.
      }
    }
  })
  channel = { listeners, unsubscribe }
  channels.set(projectId, channel)
  return channel
}

/** Drop the service subscription once the last listener on a project leaves. */
const releaseChannel = (channels, projectId, channel) => {
  if (channels.get(projectId) !== channel || channel.listeners.size > 0) return
  channels.delete(projectId)
  try {
    channel.unsubscribe?.()
  } catch {
    // Unsubscribe is best-effort during teardown.
  }
}

/**
 * Mount the routes.
 * @param {{
 *   service: import('./core/service.mjs').RoadmapService,
 *   rejection?: (req: import('node:http').IncomingMessage) => 401 | 403 | undefined,
 *   cwdOfSession?: (sessionId: string) => string | undefined | Promise<string | undefined>,
 *   starter?: { start: (input: { projectId: string, taskId: string, mode: string, sessionId?: string }) => Promise<object> } | null,
 *   startAvailable?: () => boolean,
 *   feedback?: ReturnType<typeof import('./features/milestone-feedback/service.mjs').createFeedbackService> | null,
 *   feedbackSessions?: ReturnType<typeof import('./features/milestone-feedback/sessions.mjs').createFeedbackSessions> | null,
 *   agents?: ReturnType<typeof import('./features/agents/service.mjs').createAgentService> | null,
 *   integrator?: ReturnType<typeof import('./features/integration/service.mjs').createIntegrator> | null,
 * }} options
 * @returns {((req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>) & { close: () => void }}
 */
export function createApiHandler({ service, rejection, cwdOfSession, starter, startAvailable, feedback, feedbackSessions, integrator, agents } = {}) {
  if (service === undefined || service === null) throw new TypeError('createApiHandler needs a service')
  /** @type {Map<string, { listeners: Set<(view: object) => void>, unsubscribe?: () => void }>} */
  const channels = new Map()
  /** @type {Set<{ end: () => void }>} */
  const open = new Set()

  const rejected = (req, res) => {
    const status = rejection?.(req)
    if (status === undefined || status === null) return false
    res.statusCode = status
    res.end()
    return true
  }

  const sendJson = (res, status, body, allow) => {
    res.statusCode = status
    res.setHeader('content-type', JSON_TYPE)
    res.setHeader('cache-control', 'no-store')
    if (allow !== undefined) res.setHeader('allow', allow)
    res.end(JSON.stringify(body))
  }

  const badRequest = message => new RoadmapError('bad-request', message, 400)

  /**
   * Open an agent session for one feedback item (M6.4). The answer is
   * `{ feedback?, session: { sessionId, kickoff } | { error: { code, message } } }`;
   * `strict` throws the failure instead (the retry route), so its status is the HTTP status.
   * @param {string} projectId @param {string} id @param {{ strict?: boolean }} [options]
   */
  const openFeedbackSession = async (projectId, id, { strict = false } = {}) => {
    try {
      if (feedbackSessions === undefined || feedbackSessions === null) throw fail('start-unavailable', 'Opening a session is not available on this Host.')
      const { sessionId, kickoff, feedback: record } = await feedbackSessions.open(projectId, id)
      return { feedback: record, session: { sessionId, kickoff } }
    } catch (error) {
      if (strict) throw error
      const known = error instanceof RoadmapError
      return { session: { error: { code: known ? error.code : 'start-failed', message: String(error?.message ?? error), status: known ? error.status : 500 } } }
    }
  }

  /**
   * Read a JSON request body: JSON content type (parameters such as charset
   * allowed), at most {@link MAX_BODY_BYTES}, an object.
   */
  const readBody = async req => {
    const contentType = String(req.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    if (contentType !== 'application/json') {
      req.resume?.()
      throw new RoadmapError(
        'unsupported-media-type',
        contentType === '' ? 'A request body needs "content-type: application/json".' : `Unsupported content type "${contentType}"; send application/json.`,
        415,
      )
    }
    const declared = Number(req.headers?.['content-length'])
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      req.resume?.()
      throw new RoadmapError('bad-request', `Request body exceeds ${MAX_BODY_BYTES} bytes.`, 413)
    }
    const chunks = []
    let size = 0
    let tooLarge = false
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        tooLarge = true
        continue
      }
      chunks.push(chunk)
    }
    if (tooLarge) throw new RoadmapError('bad-request', `Request body exceeds ${MAX_BODY_BYTES} bytes.`, 413)
    const text = Buffer.concat(chunks).toString('utf8')
    if (text.trim() === '') throw badRequest('Request body must be a JSON object.')
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      throw badRequest('Request body is not valid JSON.')
    }
    if (!isObject(parsed)) throw badRequest('Request body must be a JSON object.')
    return parsed
  }

  /** A required non-empty string field. */
  const requiredString = (body, field) => {
    const value = body[field]
    if (typeof value !== 'string' || value.trim() === '') {
      throw badRequest(`"${field}" must be a non-empty string.`)
    }
    return value
  }

  /** An optional string field: absent or null → undefined, not a string → 400. */
  const optionalString = (body, field) => {
    const value = body[field]
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'string') throw badRequest(`"${field}" must be a string.`)
    return value
  }

  /** Decode one path parameter; a malformed escape is the client's fault (400). */
  const pathParam = (raw) => {
    try {
      return decodeURIComponent(raw)
    } catch {
      throw badRequest(`Malformed percent-encoding in path parameter "${raw}".`)
    }
  }

  const requiredQuery = (url, name) => {
    const value = url.searchParams.get(name)
    if (value === null || value.trim() === '') {
      throw badRequest(`Query parameter "${name}" is required.`)
    }
    return value
  }

  /**
   * Open one SSE response; the service subscription is shared per project.
   *
   * Cleanup (unsubscribe, entry removal, ping) is registered before any
   * fallible work, and a failure while setting the stream up rolls it back.
   * The first thing set up is the current view, so a service failure still
   * gets an ordinary JSON error response.
   * @returns {{ responded: boolean, error?: unknown }}
   */
  const openStream = (req, res, projectId) => {
    const channel = channelFor(channels, service, projectId)
    const sink = (view) => {
      res.write(`data: ${JSON.stringify(view)}\n\n`)
    }
    let ping
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      if (ping !== undefined) clearInterval(ping)
      ping = undefined
      channel.listeners.delete(sink)
      open.delete(entry)
      releaseChannel(channels, projectId, channel)
    }
    const entry = {
      end() {
        close()
        res.end()
      },
    }
    channel.listeners.add(sink)
    open.add(entry)
    res.on?.('close', close)
    res.on?.('error', close)
    let initial
    try {
      // The initial frame is the last known view: resolve it before any byte is sent.
      initial = service.view(projectId)
      res.writeHead(200, {
        'content-type': SSE_TYPE,
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.flushHeaders?.()
      sink(initial)
      ping = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch {
          close()
        }
      }, PING_MS)
      ping.unref?.()
    } catch (error) {
      close()
      // Decide before ending: the response may still be writable as JSON.
      const responded = res.headersSent === true
      if (responded) {
        try {
          res.end()
        } catch {
          // The socket is already gone.
        }
      }
      return { responded, error }
    }
    return { responded: true }
  }

  /**
   * Route one authenticated request.
   * @param {string} method
   * @param {string} rest - path after {@link BASE_PATH}.
   * @param {URL} url
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {(allow?: string) => void} methodNotAllowed
   */
  const dispatch = async (method, rest, url, req, res, methodNotAllowed) => {
    if (rest === '/projects') {
      if (method !== 'GET') return methodNotAllowed('GET')
      return sendJson(res, 200, { projects: service.listProjects() ?? [] })
    }

    if (rest === '/view') {
      if (method !== 'GET') return methodNotAllowed('GET')
      const projectId = url.searchParams.get('projectId')
      const sessionId = url.searchParams.get('sessionId')
      if (projectId !== null && projectId !== '') return sendJson(res, 200, await service.refresh(projectId))
      if (sessionId !== null && sessionId !== '') {
        const cwd = await cwdOfSession?.(sessionId)
        if (typeof cwd !== 'string' || cwd === '') {
          throw new RoadmapError('unknown-session', `No working directory for session ${sessionId}.`, 404)
        }
        const resolved = await service.projectForCwd(cwd)
        return sendJson(res, 200, await service.refresh(resolved))
      }
      throw badRequest('Query parameter "projectId" or "sessionId" is required.')
    }

    if (rest === '/stream') {
      if (method !== 'GET') return methodNotAllowed('GET')
      const projectId = requiredQuery(url, 'projectId')
      const opened = openStream(req, res, projectId)
      if (opened.error !== undefined) throw opened.error
      return
    }

    if (rest === '/reload') {
      if (method !== 'POST') return methodNotAllowed('POST')
      const body = await readBody(req)
      return sendJson(res, 200, await service.refresh(requiredString(body, 'projectId'), { force: true }))
    }

    if (rest === '/projects/settings') {
      return methodNotAllowed('PUT')
    }
    const settings = /^\/projects\/([^/]+)\/settings$/.exec(rest)
    if (settings !== null) {
      if (method !== 'PUT') return methodNotAllowed('PUT')
      const projectId = pathParam(settings[1])
      const body = await readBody(req)
      const patch = {
        baseBranch: optionalString(body, 'baseBranch'),
        roadmapPath: optionalString(body, 'roadmapPath'),
        verifyCommand: optionalString(body, 'verifyCommand'),
      }
      if (patch.baseBranch === undefined && patch.roadmapPath === undefined && patch.verifyCommand === undefined) {
        throw badRequest('Provide "baseBranch", "roadmapPath" or "verifyCommand".')
      }
      for (const field of ['baseBranch', 'roadmapPath']) {
        if (patch[field] !== undefined && patch[field].trim() === '') throw badRequest(`"${field}" must not be empty.`)
      }
      return sendJson(res, 200, await service.setProjectSettings(projectId, patch))
    }

    const projectFeedback = /^\/projects\/([^/]+)\/feedback$/.exec(rest)
    if (projectFeedback !== null) {
      if (method !== 'GET') return methodNotAllowed('GET')
      const projectId = pathParam(projectFeedback[1])
      if (feedback === undefined || feedback === null) throw fail('feedback-unavailable', 'Milestone feedback is not available on this Host.')
      return sendJson(res, 200, { counts: await feedback.counts(projectId) })
    }
    const milestoneFeedback = /^\/projects\/([^/]+)\/milestones\/([^/]+)\/feedback$/.exec(rest)
    const resolveFeedback = /^\/projects\/([^/]+)\/feedback\/([^/]+)\/(resolve|conversion|reconcile|session)$/.exec(rest)
    if (milestoneFeedback !== null || resolveFeedback !== null) {
      const allow = milestoneFeedback !== null ? 'GET, POST' : 'POST'
      if (!allow.split(', ').includes(method)) return methodNotAllowed(allow)
      const [, rawProject, rawItem] = milestoneFeedback ?? resolveFeedback
      const projectId = pathParam(rawProject)
      const itemId = pathParam(rawItem)
      if (feedback === undefined || feedback === null) throw fail('feedback-unavailable', 'Milestone feedback is not available on this Host.')
      if (milestoneFeedback !== null && method === 'GET') {
        return sendJson(res, 200, { feedback: await feedback.list(projectId, itemId) })
      }
      const body = await readBody(req)
      if (milestoneFeedback !== null) {
        const { text, sourceTaskId, category, openSession } = body
        if (openSession !== undefined && openSession !== null && typeof openSession !== 'boolean') throw fail('invalid-feedback', 'openSession must be a boolean.')
        const created = await feedback.add(projectId, { milestoneId: itemId, text, sourceTaskId, category }, BOARD_ACTOR)
        if (openSession !== true) return sendJson(res, 201, { feedback: created })
        // Saved first: a session that cannot open is reported beside the kept item (M6.4).
        const opened = await openFeedbackSession(projectId, created.id)
        return sendJson(res, 201, { feedback: opened.feedback ?? created, session: opened.session })
      }
      const action = resolveFeedback[3]
      if (action === 'session') {
        const opened = await openFeedbackSession(projectId, itemId, { strict: true })
        return sendJson(res, 200, opened)
      }
      if (action === 'conversion') {
        const { version, destinationMilestoneId, title, criteria, regenerate, cancel } = body
        if (cancel !== undefined && cancel !== null) {
          if (typeof cancel !== 'boolean') throw fail('invalid-feedback', 'cancel must be a boolean.')
          if (cancel && regenerate !== undefined && regenerate !== null && regenerate !== false) throw fail('invalid-feedback', 'Give at most one of cancel and regenerate.')
          if (cancel) return sendJson(res, 200, await feedback.cancelConversion(projectId, itemId, { version }))
        }
        return sendJson(res, 200, await feedback.prepareConversion(projectId, itemId, { version, destinationMilestoneId, title, criteria, regenerate }, BOARD_ACTOR))
      }
      if (action === 'reconcile') return sendJson(res, 200, await feedback.reconcileConversion(projectId, itemId))
      const { version, targetTaskId, reason } = body
      return sendJson(res, 200, { feedback: await feedback.resolve(projectId, itemId, { version, targetTaskId, reason }, BOARD_ACTOR) })
    }

    if (rest === '/questions') {
      if (method !== 'GET') return methodNotAllowed('GET')
      const projectId = requiredQuery(url, 'projectId')
      return sendJson(res, 200, { questions: service.listQuestions({ projectId }) })
    }
    const question = /^\/questions\/([^/]+)\/(reply|retry|reconcile)$/.exec(rest)
    if (question !== null) {
      if (method !== 'POST') return methodNotAllowed('POST')
      const questionId = pathParam(question[1])
      const body = await readBody(req)
      const projectId = requiredString(body, 'projectId')
      const result = question[2] === 'reply'
        ? await service.replyQuestion({ projectId }, { questionId, text: requiredString(body, 'text') })
        : question[2] === 'retry'
          ? await service.retryQuestion({ projectId }, { questionId })
          : await service.reconcileQuestion({ projectId }, { questionId })
      return sendJson(res, 200, result)
    }

    // M3.3: the board's revision list (summaries without content).
    const revisionList = /^\/projects\/([^/]+)\/revisions$/.exec(rest)
    if (revisionList !== null) {
      if (method !== 'GET') return methodNotAllowed('GET')
      const taskId = url.searchParams.get('taskId')
      return sendJson(res, 200, service.listRevisions({
        projectId: pathParam(revisionList[1]),
        ...(taskId === null || taskId === '' ? {} : { taskId }),
      }))
    }

    // M3.2: the human decision on one exact revision. `expectedVersion` is the
    // decision version the board showed; a stale one is refused with 409.
    const decision = /^\/projects\/([^/]+)\/revisions\/([^/]+)\/decision$/.exec(rest)
    if (decision !== null) {
      if (method !== 'GET' && method !== 'POST') return methodNotAllowed('GET, POST')
      const query = { projectId: pathParam(decision[1]), revisionId: pathParam(decision[2]) }
      if (method === 'GET') return sendJson(res, 200, service.getDecision(query))
      const body = await readBody(req)
      return sendJson(res, 200, await service.decideRevision({
        ...query, decision: body.decision, reason: body.reason, expectedVersion: body.expectedVersion,
      }, BOARD_ACTOR))
    }

    // M4.1: feedback on one exact revision (optionally about one of its artifacts).
    const revisionFeedback = /^\/projects\/([^/]+)\/revisions\/([^/]+)\/feedback$/.exec(rest)
    if (revisionFeedback !== null) {
      if (method !== 'GET' && method !== 'POST') return methodNotAllowed('GET, POST')
      const query = { projectId: pathParam(revisionFeedback[1]), revisionId: pathParam(revisionFeedback[2]) }
      if (method === 'GET') return sendJson(res, 200, service.listRevisionFeedback(query))
      const body = await readBody(req)
      return sendJson(res, 201, { feedback: await service.addRevisionFeedback({ ...query, artifactId: body.artifactId, text: body.text }, BOARD_ACTOR) })
    }

    // M4.1: one artifact with its source.
    const artifact = /^\/projects\/([^/]+)\/artifacts\/([^/]+)$/.exec(rest)
    if (artifact !== null) {
      if (method !== 'GET') return methodNotAllowed('GET')
      return sendJson(res, 200, service.getArtifact({ projectId: pathParam(artifact[1]), artifactId: pathParam(artifact[2]) }))
    }

    const revision = /^\/projects\/([^/]+)\/revisions\/([^/]+)$/.exec(rest)
    if (revision !== null) {
      if (method !== 'GET') return methodNotAllowed('GET')
      return sendJson(res, 200, service.getRevision({ projectId: pathParam(revision[1]), revisionId: pathParam(revision[2]) }))
    }

    const modelsRoute = /^\/projects\/([^/]+)\/models$/.exec(rest)
    if (modelsRoute !== null) {
      if (method !== 'GET') return methodNotAllowed('GET')
      if (agents === undefined || agents === null) throw fail('agents-unavailable', 'Project agents are not available on this Host.')
      return sendJson(res, 200, { models: await agents.models(pathParam(modelsRoute[1])) })
    }
    const linksRoute = /^\/projects\/([^/]+)\/agent-links$/.exec(rest)
    if (linksRoute !== null) {
      if (method !== 'GET' && method !== 'POST') return methodNotAllowed('GET, POST')
      if (agents === undefined || agents === null) throw fail('agents-unavailable', 'Project agents are not available on this Host.')
      const projectId = pathParam(linksRoute[1])
      if (method === 'GET') return sendJson(res, 200, { links: await agents.links(projectId) })
      await readBody(req)
      return sendJson(res, 200, await agents.applyLinks(projectId))
    }

    const agentsRoute = /^\/projects\/([^/]+)\/agents(?:\/([^/]+)(?:\/(remove|model))?)?$/.exec(rest)
    if (agentsRoute !== null) {
      const [, rawProject, rawName, action] = agentsRoute
      const allow = rawName === undefined ? 'GET, POST' : action === 'remove' ? 'POST' : 'PUT'
      if (!allow.split(', ').includes(method)) return methodNotAllowed(allow)
      if (agents === undefined || agents === null) throw fail('agents-unavailable', 'Project agents are not available on this Host.')
      const projectId = pathParam(rawProject)
      if (rawName === undefined) {
        if (method === 'GET') return sendJson(res, 200, { agents: await agents.list(projectId) })
        return sendJson(res, 201, { agent: await agents.create(projectId, await readBody(req)) })
      }
      const name = pathParam(rawName)
      if (action === undefined) return sendJson(res, 200, { agent: await agents.update(projectId, name, await readBody(req)) })
      if (action === 'model') return sendJson(res, 200, { agent: await agents.setModel(projectId, name, await readBody(req)) })
      return sendJson(res, 200, await agents.remove(projectId, name, await readBody(req)))
    }
    if (rest === '/capabilities') {
      if (method !== 'GET') return methodNotAllowed('GET')
      return sendJson(res, 200, { start: startAvailable?.() ?? Boolean(starter) })
    }
    const startRoute = /^\/tasks\/([^/]+)\/start$/.exec(rest)
    if (startRoute !== null) {
      if (method !== 'POST') return methodNotAllowed('POST')
      if (starter === undefined || starter === null) throw new RoadmapError('start-unavailable', 'Starting a session is not available on this Host.', 503)
      const taskId = pathParam(startRoute[1])
      const body = await readBody(req)
      const projectId = requiredString(body, 'projectId')
      const mode = requiredString(body, 'mode')
      const sessionId = optionalString(body, 'sessionId')
      return sendJson(res, 200, await starter.start({ projectId, taskId, mode, sessionId }))
    }

    const task = /^\/tasks\/([^/]+)\/(approve|feedback|release|reopen|merge)$/.exec(rest)
    if (task !== null) {
      if (method !== 'POST') return methodNotAllowed('POST')
      const taskId = pathParam(task[1])
      const action = task[2]
      const body = await readBody(req)
      const projectId = requiredString(body, 'projectId')
      if (action === 'approve' || action === 'merge') {
        if (body.confirmation !== undefined && (typeof body.confirmation !== 'string' || !/^[a-f0-9]{64}$/.test(body.confirmation))) throw badRequest('confirmation must be the integration confirmation token.')
      }
      if (action === 'approve') {
        // `merge: false`: the human approves without merging, e.g. a branch merged by hand.
        if (body.merge !== undefined && typeof body.merge !== 'boolean') throw badRequest('merge must be a boolean.')
        const merge = body.merge !== false
        if (!merge && service.view(projectId).integrating?.taskId === taskId) {
          throw fail('integration-running', `Task ${taskId} is being merged; wait for it to finish.`)
        }
        if (merge && integrator !== undefined && integrator !== null && await integrator.approve({ projectId, taskId, confirmation: body.confirmation })) {
          return sendJson(res, 202, service.view(projectId))
        }
        if (merge && body.confirmation !== undefined) throw fail('integration-confirmation-required', 'The confirmed integration is no longer available.')
        return sendJson(res, 200, await service.approve({ projectId, taskId, directOnly: merge }))
      }
      if (action === 'merge') {
        if (integrator === undefined || integrator === null) throw fail('not-integrable', 'Merging is not available on this Host.')
        await integrator.merge({ projectId, taskId, confirmation: body.confirmation })
        return sendJson(res, 202, service.view(projectId))
      }
      if (action === 'reopen') return sendJson(res, 200, await service.reopen({ projectId, taskId }))
      if (action === 'feedback') {
        const text = requiredString(body, 'text')
        return sendJson(res, 200, await service.feedback({ projectId, taskId, text }))
      }
      const reason = optionalString(body, 'reason')
      return sendJson(res, 200, await service.release({ projectId, taskId, text: reason }))
    }

    return sendJson(res, 404, { code: 'not-found', message: `No route ${method} ${rest}.` })
  }

  const handler = async (req, res) => {
    if (rejected(req, res)) return
    const method = (req.method ?? 'GET').toUpperCase()
    let rest = ''
    const methodNotAllowed = (allow) => sendJson(res, 405, { code: 'method-not-allowed', message: `Method ${method} is not allowed on ${rest}.` }, allow)
    try {
      let url
      try {
        url = new URL(String(req.url ?? '/'), 'http://localhost')
      } catch {
        throw badRequest('Request URL is not valid.')
      }
      const path = url.pathname
      rest = path === BASE_PATH || path.startsWith(`${BASE_PATH}/`) ? path.slice(BASE_PATH.length) : path
      if (rest === '' || rest === '/') {
        throw new RoadmapError('not-found', `No route ${method} ${rest}.`, 404)
      }
      await dispatch(method, rest.replace(/\/+$/, '') || '/', url, req, res, methodNotAllowed)
    } catch (error) {
      if (res.headersSent) {
        // An SSE stream (or a partially written response) owns the socket now.
        try {
          res.end()
        } catch {
          // The socket is already gone.
        }
        return
      }
      if (error instanceof RoadmapError) {
        return sendJson(res, error.status, { ...(isObject(error.details) ? error.details : {}), code: error.code, message: error.message })
      }
      return sendJson(res, 500, { code: 'internal', message: 'Internal server error.' })
    }
  }

  /** End every open SSE response and drop every service subscription. */
  handler.close = () => {
    for (const entry of [...open]) {
      try {
        entry.end()
      } catch {
        // The socket is already gone.
      }
    }
    open.clear()
    for (const [projectId, channel] of [...channels]) {
      channel.listeners.clear()
      try {
        channel.unsubscribe?.()
      } catch {
        // Unsubscribe is best-effort during unload.
      }
      channels.delete(projectId)
    }
  }
  /** Number of open SSE responses (tests and diagnostics). */
  handler.openStreams = () => open.size

  return handler
}
