/**
 * HTTP + SSE contract (SPEC §10, CONTRACTS `src/api.mjs`).
 *
 * A real `http.createServer` on port 0 serves `createApiHandler` with a fake
 * RoadmapService, so the tests exercise real sockets: status/code matrix,
 * request rejection, body validation, error mapping, the SSE initial frame,
 * pushed frames, one shared subscription per project, per-stream unsubscribe
 * on disconnect, and close() on plugin unload.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, mock, test } from 'node:test'

import { createAgentService } from '../../src/features/agents/service.mjs'
import { BASE_PATH, MAX_BODY_BYTES, createApiHandler } from '../../src/api.mjs'
import { RoadmapError, fail } from '../../src/core/errors.mjs'
import { createFeedbackService } from '../../src/features/milestone-feedback/service.mjs'
import { createFeedbackSessions } from '../../src/features/milestone-feedback/sessions.mjs'
import { agentTables, feedbackTable, memoryTable } from '../../src/core/store.mjs'

const view = (projectId, revision = 0) => ({
  v: 1,
  project: { projectId, repoName: `repo-${projectId}`, baseBranch: 'main', roadmapPath: 'ROADMAP.md', baseCommit: 'abc1234' },
  title: `Roadmap ${projectId}`,
  errors: [],
  milestones: [],
  removedTasks: [],
  updatedAt: 1_700_000_000_000 + revision,
})

/**
 * A fake RoadmapService: every method records its call and answers with
 * `view(projectId, revision)`. `subscribe` keeps one listener set per project
 * and counts subscribe/unsubscribe so sharing is observable.
 */
function fakeService() {
  const service = new EventEmitter()
  const calls = []
  const revision = new Map()
  const listeners = new Map()
  const counts = { subscribe: 0, unsubscribe: 0, subscribeCalls: [] }
  const record = (name, ...args) => {
    calls.push({ name, args })
  }
  const nextView = (projectId) => {
    revision.set(projectId, (revision.get(projectId) ?? 0) + 1)
    return view(projectId, revision.get(projectId))
  }
  const push = (projectId, payload = nextView(projectId)) => {
    for (const listener of [...(listeners.get(projectId) ?? [])]) listener(payload)
  }
  Object.assign(service, {
    calls,
    push,
    counts,
    listenerCount: projectId => listeners.get(projectId)?.size ?? 0,
    lastCall: name => [...calls].reverse().find(call => call.name === name),
    projectForCwd: async (cwd) => {
      record('projectForCwd', cwd)
      if (cwd === '/not-a-repo') throw fail('not-a-project', 'Not a git repository.')
      return 'proj-a'
    },
    refresh: async (projectId, options) => {
      options === undefined ? record('refresh', projectId) : record('refresh', projectId, options)
      if (projectId === 'missing') throw fail('unknown-project', `Unknown project ${projectId}.`)
      return nextView(projectId)
    },
    view: (projectId) => {
      record('view', projectId)
      if (projectId === 'missing') throw fail('unknown-project', `Unknown project ${projectId}.`)
      return view(projectId, revision.get(projectId) ?? 0)
    },
    listProjects: () => {
      record('listProjects')
      return [{ projectId: 'proj-a', repoName: 'repo-a' }, { projectId: 'proj-b', repoName: 'repo-b' }]
    },
    subscribe: (projectId, fn) => {
      record('subscribe', projectId)
      counts.subscribe += 1
      counts.subscribeCalls.push(projectId)
      const set = listeners.get(projectId) ?? new Set()
      set.add(fn)
      listeners.set(projectId, set)
      let active = true
      return () => {
        if (!active) return
        active = false
        counts.unsubscribe += 1
        record('unsubscribe', projectId)
        set.delete(fn)
        if (set.size === 0) listeners.delete(projectId)
      }
    },
    setProjectSettings: async (projectId, patch) => {
      record('setProjectSettings', projectId, patch)
      if (projectId === 'missing') throw fail('unknown-project', `Unknown project ${projectId}.`)
      return nextView(projectId)
    },
    approve: async (input) => {
      record('approve', input)
      return nextView(input.projectId)
    },
    feedback: async (input) => {
      record('feedback', input)
      if (input.taskId === 'M9') throw fail('invalid-transition', 'Task M9 is not in review.')
      return nextView(input.projectId)
    },
    release: async (input) => {
      record('release', input)
      return nextView(input.projectId)
    },
    reopen: async (input) => {
      record('reopen', input)
      return nextView(input.projectId)
    },
    close: () => {},
  })
  return service
}

/** Start a real server for one handler; returns helpers and closes it after the test. */
async function startServer({ rejection, cwdOfSession = () => '/work/proj-a', starter, startAvailable, feedback, feedbackSessions, integrator, agents } = {}) {
  const service = fakeService()
  const handler = createApiHandler({ service, rejection, cwdOfSession, starter, startAvailable, feedback, feedbackSessions, integrator, agents })
  /** Live sockets, so a hung SSE response cannot keep a test file open. */
  const sockets = new Set()
  const server = http.createServer(handler)
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  return {
    service,
    handler,
    server,
    origin,
    async stop() {
      handler.close()
      for (const socket of sockets) socket.destroy()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

/** One JSON request through a real socket. */
async function request(origin, method, path, body, headers = {}) {
  const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  const response = await fetch(`${origin}${BASE_PATH}${path}`, {
    method,
    headers: payload === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: payload,
  })
  const text = await response.text()
  return { status: response.status, headers: response.headers, body: text === '' ? undefined : JSON.parse(text) }
}

/**
 * An SSE reader: collects complete `data:` frames and `: ping` comments, and
 * can `close()` the socket the way a browser tab would.
 */
function sseReader(response, abort) {
  const decoder = new TextDecoder()
  const frames = []
  const comments = []
  let raw = ''
  let finished = false
  let waiters = []
  const notify = () => {
    for (const waiter of waiters.splice(0)) waiter()
  }
  const finishedPromise = (async () => {
    try {
      for await (const chunk of response.body) {
        const text = decoder.decode(chunk, { stream: true })
        raw += text
        let index
        while ((index = raw.indexOf('\n\n')) >= 0) {
          const block = raw.slice(0, index)
          raw = raw.slice(index + 2)
          if (block.startsWith('data: ')) frames.push(JSON.parse(block.slice(6)))
          else if (block.startsWith(': ')) comments.push(block.slice(2))
        }
        notify()
      }
    } catch {
      // The reader aborted the socket.
    } finally {
      finished = true
      notify()
    }
  })()
  const waitFor = async (predicate, label) => {
    for (let i = 0; i < 500; i += 1) {
      if (predicate()) return
      await new Promise((resolve) => {
        waiters.push(resolve)
        setTimeout(resolve, 10)
      })
    }
    assert.fail(`timed out waiting for ${label}`)
  }
  return {
    frames: () => [...frames],
    comments: () => [...comments],
    finished: () => finishedPromise,
    async nextFrame(index) {
      await waitFor(() => frames.length > index, `SSE frame ${index}`)
      return frames[index]
    },
    async pushed(count) {
      await waitFor(() => frames.length >= count, `${count} SSE frames`)
      return [...frames]
    },
    async ended() {
      await waitFor(() => finished, 'the stream to end')
    },
    close() {
      abort()
    },
  }
}

const openStream = async (origin, path) => {
  const controller = new AbortController()
  const response = await fetch(`${origin}${BASE_PATH}${path}`, { headers: { accept: 'text/event-stream' }, signal: controller.signal })
  return { response, reader: sseReader(response, () => controller.abort()) }
}

/** Wait until `predicate` holds (real sockets settle asynchronously). */
const waitUntil = async (predicate, label = 'condition') => {
  for (let i = 0; i < 500; i += 1) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${label}`)
}

/** Every server a test started; each is closed (and its sockets destroyed) afterwards. */
const running = new Set()
afterEach(async () => {
  for (const handle of running) await handle.stop()
  running.clear()
})

const server = async (options) => {
  const handle = await startServer(options)
  running.add(handle)
  return handle
}

test('every route answers 401 or 403 from rejection before it is read', async () => {
  let status = 401
  const { service, origin } = await server({ rejection: () => status })
  const attempts = [
    ['GET', '/projects'],
    ['GET', '/view?projectId=proj-a'],
    ['GET', '/stream?projectId=proj-a'],
    ['POST', '/reload', { projectId: 'proj-a' }],
    ['POST', '/tasks/M1/approve', { projectId: 'proj-a' }],
    ['PUT', '/projects/proj-a/settings', { baseBranch: 'main' }],
    ['GET', '/projects/proj-a/agents'],
    ['GET', '/nope'],
  ]
  for (const [method, path, body] of attempts) {
    const result = await request(origin, method, path, body)
    assert.equal(result.status, 401, `${method} ${path}`)
    assert.equal(result.body, undefined)
  }
  status = 403
  const forbidden = await request(origin, 'POST', '/reload', { projectId: 'proj-a' })
  assert.equal(forbidden.status, 403)
  assert.deepEqual(service.calls, [], 'rejected requests never reach the service')
})

test('GET /projects lists the known projects', async () => {
  const { origin } = await server()
  const result = await request(origin, 'GET', '/projects')
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, { projects: [{ projectId: 'proj-a', repoName: 'repo-a' }, { projectId: 'proj-b', repoName: 'repo-b' }] })
  assert.match(result.headers.get('content-type'), /application\/json/)
  assert.equal(result.headers.get('cache-control'), 'no-store')
})

test('GET /view resolves a project by id, refreshing it first', async () => {
  const { service, origin } = await server()
  const result = await request(origin, 'GET', '/view?projectId=proj-a')
  assert.equal(result.status, 200)
  assert.equal(result.body.v, 1)
  assert.equal(result.body.project.projectId, 'proj-a')
  assert.deepEqual(service.calls.map(call => call.name), ['refresh'])
  assert.equal(service.lastCall('refresh').args[0], 'proj-a')
  assert.equal(service.lastCall('refresh').args.length, 1, 'a plain view read does not force')
})

test('GET /view resolves a session through its cwd and projectForCwd', async () => {
  const sessionCwds = { s1: '/work/proj-a' }
  const { service, origin } = await server({ cwdOfSession: sessionId => sessionCwds[sessionId] })
  const result = await request(origin, 'GET', '/view?sessionId=s1')
  assert.equal(result.status, 200)
  assert.equal(result.body.project.projectId, 'proj-a')
  assert.deepEqual(service.calls.map(call => call.name), ['projectForCwd', 'refresh'])
  assert.deepEqual(service.lastCall('projectForCwd').args, ['/work/proj-a'])

  const unknown = await request(origin, 'GET', '/view?sessionId=nope')
  assert.equal(unknown.status, 404)
  assert.equal(unknown.body.code, 'unknown-session')

  const notRepo = await server({ cwdOfSession: () => '/not-a-repo' })
  const notAProject = await request(notRepo.origin, 'GET', '/view?sessionId=s9')
  assert.equal(notAProject.status, 400)
  assert.equal(notAProject.body.code, 'not-a-project')
})

test('GET /view awaits an async cwdOfSession', async () => {
  const { service, origin } = await server({ cwdOfSession: async sessionId => (sessionId === 'ready' ? '/work/proj-a' : undefined) })
  const ready = await request(origin, 'GET', '/view?sessionId=ready')
  assert.equal(ready.status, 200)
  assert.equal(ready.body.project.projectId, 'proj-a')
  assert.equal(service.lastCall('projectForCwd').args[0], '/work/proj-a')

  const unresolved = await request(origin, 'GET', '/view?sessionId=gone')
  assert.equal(unresolved.status, 404)
  assert.equal(unresolved.body.code, 'unknown-session')
  assert.equal(service.lastCall('projectForCwd').args[0], '/work/proj-a', 'an unknown session never resolves a project')
})

test('GET /view needs projectId or sessionId and maps service errors', async () => {
  const { origin } = await server()
  const missing = await request(origin, 'GET', '/view')
  assert.equal(missing.status, 400)
  assert.equal(missing.body.code, 'bad-request')

  const unknown = await request(origin, 'GET', '/view?projectId=missing')
  assert.equal(unknown.status, 404)
  assert.equal(unknown.body.code, 'unknown-project')
  assert.equal(typeof unknown.body.message, 'string')
})

test('POST /reload forces a refresh and answers with the view', async () => {
  const { service, origin } = await server()
  const result = await request(origin, 'POST', '/reload', { projectId: 'proj-a' })
  assert.equal(result.status, 200)
  assert.equal(result.body.project.projectId, 'proj-a')
  assert.deepEqual(service.lastCall('refresh').args, ['proj-a', { force: true }])
})

test('POST /tasks/:taskId/:action dispatches approve, feedback, release and reopen', async () => {
  const { service, origin } = await server()
  const approve = await request(origin, 'POST', '/tasks/M1/approve', { projectId: 'proj-a' })
  assert.equal(approve.status, 200)
  assert.deepEqual(service.lastCall('approve').args, [{ projectId: 'proj-a', taskId: 'M1', directOnly: true }])

  const feedback = await request(origin, 'POST', '/tasks/M1.2/feedback', { projectId: 'proj-a', text: 'Add the index.' })
  assert.equal(feedback.status, 200)
  assert.deepEqual(service.lastCall('feedback').args, [{ projectId: 'proj-a', taskId: 'M1.2', text: 'Add the index.' }])

  const release = await request(origin, 'POST', '/tasks/M1/release', { projectId: 'proj-a', reason: 'done elsewhere' })
  assert.equal(release.status, 200)
  assert.deepEqual(service.lastCall('release').args, [{ projectId: 'proj-a', taskId: 'M1', text: 'done elsewhere' }])

  const bareRelease = await request(origin, 'POST', '/tasks/M1/release', { projectId: 'proj-a' })
  assert.equal(bareRelease.status, 200)
  assert.deepEqual(service.lastCall('release').args, [{ projectId: 'proj-a', taskId: 'M1', text: undefined }])

  const reopen = await request(origin, 'POST', '/tasks/M1/reopen', { projectId: 'proj-a' })
  assert.equal(reopen.status, 200)
  assert.deepEqual(service.lastCall('reopen').args, [{ projectId: 'proj-a', taskId: 'M1' }])
  assert.equal(reopen.body.v, 1)
})

test('malformed percent-encoding in a path parameter is a 400', async () => {
  const { service, origin } = await server()
  const badTask = await request(origin, 'POST', '/tasks/%E0%A4%A/approve', { projectId: 'proj-a' })
  assert.equal(badTask.status, 400)
  assert.equal(badTask.body.code, 'bad-request')

  const badProject = await request(origin, 'PUT', '/projects/%E0%A4%A/settings', { baseBranch: 'main' })
  assert.equal(badProject.status, 400)
  assert.equal(badProject.body.code, 'bad-request')

  const badEscape = await request(origin, 'POST', '/tasks/%ZZ/reopen', { projectId: 'proj-a' })
  assert.equal(badEscape.status, 400)
  assert.equal(badEscape.body.code, 'bad-request')

  assert.deepEqual(service.calls, [], 'a malformed path never reaches the service')
})

test('task ids are URL-decoded before reaching the service', async () => {
  const { service, origin } = await server()
  await request(origin, 'POST', `/tasks/${encodeURIComponent('P 1/x')}/approve`, { projectId: 'proj-a' })
  assert.equal(service.lastCall('approve').args[0].taskId, 'P 1/x')
})

test('a service RoadmapError keeps its status and code', async () => {
  const { origin } = await server()
  const result = await request(origin, 'POST', '/tasks/M9/feedback', { projectId: 'proj-a', text: 'nope' })
  assert.equal(result.status, 409)
  assert.deepEqual(result.body, { code: 'invalid-transition', message: 'Task M9 is not in review.' })
})

test('a JSON body is required: missing or non-JSON content type is 415 before reading', async () => {
  const { service, origin } = await server()
  const send = async (method, path, contentType, payload) => {
    const headers = contentType === undefined ? {} : { 'content-type': contentType }
    const response = await fetch(`${origin}${BASE_PATH}${path}`, { method, headers, body: payload })
    const text = await response.text()
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text) }
  }
  const cases = [
    ['POST', '/reload', undefined, '{"projectId":"proj-a"}'],
    ['POST', '/reload', 'text/plain', '{"projectId":"proj-a"}'],
    ['POST', '/reload', 'application/json-patch+json', '{"projectId":"proj-a"}'],
    ['POST', '/reload', 'application/x-www-form-urlencoded', 'projectId=proj-a'],
    ['POST', '/tasks/M1/approve', 'text/plain', '{"projectId":"proj-a"}'],
    ['PUT', '/projects/proj-a/settings', 'text/plain', '{"baseBranch":"main"}'],
  ]
  for (const [method, path, contentType, payload] of cases) {
    const result = await send(method, path, contentType, payload)
    assert.equal(result.status, 415, `${method} ${path} ${contentType}`)
    assert.equal(result.body.code, 'unsupported-media-type', `${method} ${path} ${contentType}`)
  }
  const noBody = await send('POST', '/reload', undefined, undefined)
  assert.equal(noBody.status, 415, 'a POST without a declared body is still JSON-only')
  assert.deepEqual(service.calls, [], 'a rejected content type never reaches the service')

  const charset = await send('POST', '/reload', 'application/json; charset=utf-8', '{"projectId":"proj-a"}')
  assert.equal(charset.status, 200)
  const casing = await send('POST', '/reload', 'Application/JSON', '{"projectId":"proj-a"}')
  assert.equal(casing.status, 200)
})

test('json bodies are validated: 64 KiB, an object, required strings', async () => {
  const { service, origin } = await server()
  const expectBad = async (method, path, body, label) => {
    const result = await request(origin, method, path, body)
    assert.equal(result.status, 400, label)
    assert.equal(result.body.code, 'bad-request', label)
    assert.equal(typeof result.body.message, 'string', label)
  }

  await expectBad('POST', '/reload', '', 'empty body')
  await expectBad('POST', '/reload', '{not json', 'malformed JSON')
  await expectBad('POST', '/reload', '[]', 'array body')
  await expectBad('POST', '/reload', '"proj-a"', 'string body')
  await expectBad('POST', '/reload', {}, 'missing projectId')
  await expectBad('POST', '/reload', { projectId: 42 }, 'non-string projectId')
  await expectBad('POST', '/reload', { projectId: '   ' }, 'blank projectId')
  await expectBad('POST', '/tasks/M1/feedback', { projectId: 'proj-a' }, 'feedback without text')
  await expectBad('POST', '/tasks/M1/feedback', { projectId: 'proj-a', text: '' }, 'feedback with empty text')
  await expectBad('POST', '/tasks/M1/release', { projectId: 'proj-a', reason: 7 }, 'non-string reason')
  await expectBad('PUT', '/projects/proj-a/settings', {}, 'settings without fields')
  await expectBad('PUT', '/projects/proj-a/settings', { baseBranch: '' }, 'blank baseBranch')
  await expectBad('PUT', '/projects/proj-a/settings', { roadmapPath: null, baseBranch: 3 }, 'non-string baseBranch')

  const oversized = JSON.stringify({ projectId: 'proj-a', text: 'x'.repeat(MAX_BODY_BYTES + 10) })
  const tooLarge = await request(origin, 'POST', '/tasks/M1/feedback', oversized)
  assert.equal(tooLarge.status, 413)
  assert.equal(tooLarge.body.code, 'bad-request')

  assert.deepEqual(service.calls, [], 'invalid bodies never reach the service')
})

test('PUT /projects/:projectId/settings passes the overrides through', async () => {
  const { service, origin } = await server()
  const result = await request(origin, 'PUT', '/projects/proj-a/settings', { baseBranch: 'develop', roadmapPath: 'docs/ROADMAP.md' })
  assert.equal(result.status, 200)
  assert.equal(result.body.project.projectId, 'proj-a')
  assert.deepEqual(service.lastCall('setProjectSettings').args, ['proj-a', { baseBranch: 'develop', roadmapPath: 'docs/ROADMAP.md', verifyCommand: undefined }])

  const partial = await request(origin, 'PUT', '/projects/proj-b/settings', { roadmapPath: 'ROADMAP.md' })
  assert.equal(partial.status, 200)
  assert.deepEqual(service.lastCall('setProjectSettings').args, ['proj-b', { baseBranch: undefined, roadmapPath: 'ROADMAP.md', verifyCommand: undefined }])

  const unknown = await request(origin, 'PUT', '/projects/missing/settings', { baseBranch: 'main' })
  assert.equal(unknown.status, 404)
  assert.equal(unknown.body.code, 'unknown-project')
})

test('unknown routes are 404 and known paths with the wrong method are 405', async () => {
  const { origin } = await server()
  const notFound = await request(origin, 'GET', '/nope')
  assert.equal(notFound.status, 404)
  assert.equal(notFound.body.code, 'not-found')

  const unknownAction = await request(origin, 'POST', '/tasks/M1/explode', { projectId: 'proj-a' })
  assert.equal(unknownAction.status, 404)
  assert.equal(unknownAction.body.code, 'not-found')

  const outsideBase = await fetch(`${origin}/elsewhere`)
  assert.equal(outsideBase.status, 404)
  await outsideBase.text()

  const methodCases = [
    ['POST', '/projects', 'GET'],
    ['POST', '/view?projectId=proj-a', 'GET'],
    ['POST', '/stream?projectId=proj-a', 'GET'],
    ['GET', '/reload', 'POST'],
    ['GET', '/tasks/M1/approve', 'POST'],
    ['DELETE', '/tasks/M1/feedback', 'POST'],
    ['POST', '/projects/proj-a/settings', 'PUT'],
  ]
  for (const [method, path, allow] of methodCases) {
    const result = await request(origin, method, path, method === 'GET' || method === 'DELETE' ? undefined : { projectId: 'proj-a' })
    assert.equal(result.status, 405, `${method} ${path}`)
    assert.equal(result.body.code, 'method-not-allowed', `${method} ${path}`)
    assert.equal(result.headers.get('allow'), allow, `${method} ${path}`)
  }
})

test('an unexpected service error is a 500 internal that leaks no stack', async () => {
  const { service, origin } = await server()
  service.refresh = async () => {
    throw new Error('boom at /secret/path.mjs:12:3')
  }
  const result = await request(origin, 'POST', '/reload', { projectId: 'proj-a' })
  assert.equal(result.status, 500)
  assert.equal(result.body.code, 'internal')
  assert.doesNotMatch(result.body.message, /secret\/path|boom/)
  assert.doesNotMatch(result.body.message, /\bat\s+\S+\s+\(/)
  assert.equal(Object.keys(result.body).sort().join(','), 'code,message')
})

test('SSE: initial frame, then each pushed view on the shared subscription', async () => {
  const { service, origin } = await server()
  const { response, reader } = await openStream(origin, '/stream?projectId=proj-a')
  try {
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /text\/event-stream/)
    assert.match(response.headers.get('cache-control'), /no-cache/)
    const initial = await reader.nextFrame(0)
    assert.equal(initial.v, 1)
    assert.equal(initial.project.projectId, 'proj-a')

    service.push('proj-a', view('proj-a', 5))
    service.push('proj-a', view('proj-a', 6))
    const frames = await reader.pushed(3)
    assert.deepEqual(frames.map(frame => frame.updatedAt), [initial.updatedAt, view('proj-a', 5).updatedAt, view('proj-a', 6).updatedAt])
    assert.equal(service.counts.subscribe, 1)
    assert.equal(service.listenerCount('proj-a'), 1)
  } finally {
    reader.close()
  }
})

test('SSE: two streams on one project share a single service subscription', async () => {
  const { service, origin, handler } = await server()
  const first = await openStream(origin, '/stream?projectId=proj-a')
  const second = await openStream(origin, '/stream?projectId=proj-a')
  const other = await openStream(origin, '/stream?projectId=proj-b')
  try {
    await first.reader.nextFrame(0)
    await second.reader.nextFrame(0)
    await other.reader.nextFrame(0)
    assert.equal(service.counts.subscribe, 2, 'one subscription per project')
    assert.deepEqual(service.counts.subscribeCalls, ['proj-a', 'proj-b'])
    assert.equal(handler.openStreams(), 3)

    service.push('proj-a', view('proj-a', 7))
    assert.equal((await first.reader.pushed(2)).at(-1).updatedAt, view('proj-a', 7).updatedAt)
    assert.equal((await second.reader.pushed(2)).at(-1).updatedAt, view('proj-a', 7).updatedAt)
    assert.equal(other.reader.frames().length, 1, 'a project stream ignores other projects')

    // Disconnecting one stream keeps the shared subscription for the other.
    first.reader.close()
    await waitUntil(() => handler.openStreams() === 2, 'first stream cleanup')
    assert.equal(service.counts.unsubscribe, 0)
    assert.equal(service.listenerCount('proj-a'), 1)

    service.push('proj-a', view('proj-a', 8))
    assert.equal((await second.reader.pushed(3)).at(-1).updatedAt, view('proj-a', 8).updatedAt)

    // The last listener on a project unsubscribes.
    second.reader.close()
    other.reader.close()
    await waitUntil(() => service.counts.unsubscribe === 2, 'per-project unsubscribe')
    assert.deepEqual(service.calls.filter(call => call.name === 'unsubscribe').map(call => call.args[0]).sort(), ['proj-a', 'proj-b'])
    assert.equal(service.listenerCount('proj-a'), 0)
    await waitUntil(() => handler.openStreams() === 0, 'all streams cleaned up')
  } finally {
    first.reader.close()
    second.reader.close()
    other.reader.close()
  }
})

test('SSE: a second subscriber after the first left starts a new subscription', async () => {
  const { service, origin, handler } = await server()
  const first = await openStream(origin, '/stream?projectId=proj-a')
  await first.reader.nextFrame(0)
  first.reader.close()
  await waitUntil(() => service.counts.unsubscribe === 1, 'unsubscribe after the last listener left')

  const again = await openStream(origin, '/stream?projectId=proj-a')
  try {
    await again.reader.nextFrame(0)
    assert.equal(service.counts.subscribe, 2)
    service.push('proj-a', view('proj-a', 9))
    assert.equal((await again.reader.pushed(2)).at(-1).updatedAt, view('proj-a', 9).updatedAt)
  } finally {
    again.reader.close()
  }
  await waitUntil(() => handler.openStreams() === 0, 'cleanup')
})

test('SSE: a failure setting the stream up leaves no subscription and no open stream', async () => {
  const { service, origin, handler } = await server()
  const normalView = service.view
  service.view = (projectId) => {
    if (projectId === 'broken') throw new Error('view exploded')
    return normalView(projectId)
  }
  const failed = await request(origin, 'GET', '/stream?projectId=broken')
  assert.equal(failed.status, 500)
  assert.equal(failed.body.code, 'internal')
  assert.equal(handler.openStreams(), 0, 'no stream remains open')
  assert.equal(service.counts.subscribe, 1)
  assert.equal(service.counts.unsubscribe, 1, 'the subscription is rolled back')
  assert.equal(service.listenerCount('broken'), 0)

  // The handler still serves the next stream cleanly.
  const live = await openStream(origin, '/stream?projectId=proj-a')
  try {
    await live.reader.nextFrame(0)
    assert.equal(handler.openStreams(), 1)
  } finally {
    live.reader.close()
  }
})

test('SSE: /stream needs projectId', async () => {
  const { service, origin } = await server()
  const result = await request(origin, 'GET', '/stream')
  assert.equal(result.status, 400)
  assert.equal(result.body.code, 'bad-request')
  assert.equal(service.counts.subscribe, 0)
})

test('close() ends every open stream and drops every subscription', async () => {
  const { service, origin, handler } = await server()
  const first = await openStream(origin, '/stream?projectId=proj-a')
  const second = await openStream(origin, '/stream?projectId=proj-b')
  const shared = await openStream(origin, '/stream?projectId=proj-a')
  await first.reader.nextFrame(0)
  await second.reader.nextFrame(0)
  await shared.reader.nextFrame(0)
  assert.equal(handler.openStreams(), 3)

  handler.close()
  assert.equal(handler.openStreams(), 0)
  assert.equal(service.counts.unsubscribe, 2)
  assert.equal(service.listenerCount('proj-a'), 0)

  // Every response body reaches its end.
  await Promise.all([first, second, shared].map(({ reader }) => reader.ended()))
  assert.equal(service.listenerCount('proj-b'), 0)

  // The ended streams can still be closed from the client side; closing twice is harmless.
  await Promise.all([first, second, shared].map(({ reader }) => reader.close()))
  handler.close()
  assert.equal(service.counts.unsubscribe, 2)
  assert.equal(handler.openStreams(), 0)
})

test('a pending SSE response is ended cleanly when close() runs', async () => {
  const { service, origin, handler } = await server()
  const live = await openStream(origin, '/stream?projectId=proj-a')
  await live.reader.nextFrame(0)
  handler.close()
  await live.reader.ended()
  live.reader.close()
  assert.equal(service.counts.unsubscribe, 1)
  // The server keeps serving ordinary requests after the streams ended.
  const after = await request(origin, 'GET', '/projects')
  assert.equal(after.status, 200)
})

test('an open stream sends a : ping every 15 seconds', async (t) => {
  mock.timers.enable({ apis: ['setInterval'] })
  t.after(() => mock.timers.reset())
  const { origin } = await server()
  const live = await openStream(origin, '/stream?projectId=proj-a')
  try {
    await live.reader.nextFrame(0)
    for (let i = 1; i <= 3; i += 1) {
      mock.timers.tick(15_000)
      const expected = i
      for (let spin = 0; spin < 500 && live.reader.comments().length < expected; spin += 1) {
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      assert.equal(live.reader.comments().length, expected)
    }
    assert.ok(live.reader.comments().every(comment => comment === 'ping'))
  } finally {
    live.reader.close()
  }
})

test('GET /capabilities reports whether starting a task is available', async () => {
  const withStarter = await server({ starter: { start: async () => ({}) } })
  const on = await request(withStarter.origin, 'GET', '/capabilities')
  assert.equal(on.status, 200)
  assert.deepEqual(on.body, { start: true })

  const without = await server()
  assert.deepEqual((await request(without.origin, 'GET', '/capabilities')).body, { start: false })

  let available = false
  const lazy = await server({ starter: { start: async () => ({}) }, startAvailable: () => available })
  assert.deepEqual((await request(lazy.origin, 'GET', '/capabilities')).body, { start: false })
  available = true
  assert.deepEqual((await request(lazy.origin, 'GET', '/capabilities')).body, { start: true }, 'availability is read per request')

  assert.equal((await request(without.origin, 'POST', '/capabilities', {})).status, 405)
})

test('POST /tasks/:id/start passes the request to the starter and answers 200', async () => {
  const calls = []
  const result = { sessionId: 'S-new', worktree: '/r-worktrees/m1-1', branch: 'task/m1-1', kickoff: { ok: true } }
  const { origin } = await server({ starter: { start: async (input) => { calls.push(input); return result } } })
  const response = await request(origin, 'POST', '/tasks/M1.1/start', { projectId: 'p', mode: 'new' })
  assert.equal(response.status, 200)
  assert.deepEqual(response.body, result)
  assert.deepEqual(calls, [{ projectId: 'p', taskId: 'M1.1', mode: 'new', sessionId: undefined }])

  await request(origin, 'POST', '/tasks/M1.1/start', { projectId: 'p', mode: 'current', sessionId: 'S1' })
  assert.deepEqual(calls[1], { projectId: 'p', taskId: 'M1.1', mode: 'current', sessionId: 'S1' })

  const noMode = await request(origin, 'POST', '/tasks/M1.1/start', { projectId: 'p' })
  assert.equal(noMode.status, 400)
  assert.equal(calls.length, 2, 'a bad body never reaches the starter')
})

test('POST /tasks/:id/start keeps a starter RoadmapError status and code', async () => {
  const { origin } = await server({ starter: { start: async () => { throw new RoadmapError('worktree-exists', 'Worktree exists.', 409) } } })
  const response = await request(origin, 'POST', '/tasks/M1.1/start', { projectId: 'p', mode: 'new' })
  assert.equal(response.status, 409)
  assert.equal(response.body.code, 'worktree-exists')
})

test('POST /tasks/:id/start without a starter is 503 start-unavailable', async () => {
  const { origin } = await server()
  const response = await request(origin, 'POST', '/tasks/M1.1/start', { projectId: 'p', mode: 'new' })
  assert.equal(response.status, 503)
  assert.equal(response.body.code, 'start-unavailable')
})

test('GET on the start route is 405', async () => {
  const { origin } = await server({ starter: { start: async () => ({}) } })
  const response = await request(origin, 'GET', '/tasks/M1.1/start')
  assert.equal(response.status, 405)
  assert.equal(response.headers.get('allow'), 'POST')
})

test('rejection() blocks the capabilities and start routes with 401', async () => {
  const calls = []
  const { origin } = await server({ rejection: () => 401, starter: { start: async (input) => { calls.push(input); return {} } } })
  const caps = await request(origin, 'GET', '/capabilities')
  assert.equal(caps.status, 401)
  assert.equal(caps.body, undefined)
  const start = await request(origin, 'POST', '/tasks/M1.1/start', { projectId: 'p', mode: 'new' })
  assert.equal(start.status, 401)
  assert.equal(start.body, undefined)
  assert.deepEqual(calls, [], 'a rejected start never reaches the starter')
})

test('an encoded task id on the start route is decoded before the starter', async () => {
  const calls = []
  const { origin } = await server({ starter: { start: async (input) => { calls.push(input); return {} } } })
  const response = await request(origin, 'POST', '/tasks/M1%2F1/start', { projectId: 'p', mode: 'new' })
  assert.equal(response.status, 200)
  assert.equal(calls[0].taskId, 'M1/1')
})

/**
 * Milestone feedback routes over the real feedback service and an in-memory
 * table; the roadmap is a fixed view where M1 is complete.
 */
function feedbackFixture() {
  const board = {
    ...view('proj-a'),
    milestones: [
      { id: 'M1', title: 'One', description: '', progress: { done: 1, total: 1 }, tasks: [{ id: 'M1.1', title: 'Done task', status: 'done', depends: [] }] },
      { id: 'M2', title: 'Two', description: '', progress: { done: 0, total: 1 }, tasks: [{ id: 'M2.1', title: 'Todo task', status: 'todo', depends: [] }] },
    ],
  }
  const rows = feedbackTable(memoryTable())
  let ids = 0
  const feedback = createFeedbackService({
    table: rows,
    readView: async (projectId) => {
      if (projectId !== 'proj-a') throw fail('unknown-project', `Unknown project ${projectId}.`)
      return board
    },
    now: () => 1_800_000_000_000,
    createId: () => `fb-${(ids += 1)}`,
  })
  return { feedback, rows, board }
}

const FEEDBACK_PATH = '/projects/proj-a/milestones/M1/feedback'

test('feedback: POST records milestone or done-task feedback with the board actor; GET lists it', async () => {
  const { feedback } = feedbackFixture()
  const { origin, service } = await server({ feedback })
  const general = await request(origin, 'POST', FEEDBACK_PATH, { text: 'Docs are thin.', actor: 'mallory' })
  assert.equal(general.status, 201)
  assert.deepEqual(general.body.feedback, {
    id: 'fb-1', projectId: 'proj-a', milestoneId: 'M1', sourceTaskId: null, text: 'Docs are thin.', category: null,
    actor: 'human', createdAt: 1_800_000_000_000, version: 1, status: 'pending', resolution: null,
  }, 'the actor comes from the board, never from the payload')
  const fromTask = await request(origin, 'POST', FEEDBACK_PATH, { text: 'CI is slow.', sourceTaskId: 'M1.1', category: 'bug' })
  assert.equal(fromTask.status, 201)
  assert.equal(fromTask.body.feedback.sourceTaskId, 'M1.1')

  const listed = await request(origin, 'GET', FEEDBACK_PATH)
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.body.feedback.map(item => item.id), ['fb-1', 'fb-2'])
  assert.deepEqual((await request(origin, 'GET', '/projects/proj-a/milestones/M2/feedback')).body, { feedback: [] })
  assert.deepEqual(service.calls, [], 'feedback never calls the roadmap service (no ledger writes)')
})

test('feedback: POST /feedback/:id/resolve links or closes and answers the updated record', async () => {
  const { feedback } = feedbackFixture()
  const { origin } = await server({ feedback })
  await request(origin, 'POST', FEEDBACK_PATH, { text: 'a' })
  await request(origin, 'POST', FEEDBACK_PATH, { text: 'b' })
  const linked = await request(origin, 'POST', '/projects/proj-a/feedback/fb-1/resolve', { version: 1, targetTaskId: 'M2.1', actor: 'mallory' })
  assert.equal(linked.status, 200)
  assert.equal(linked.body.feedback.status, 'linked')
  assert.equal(linked.body.feedback.version, 2)
  assert.equal(linked.body.feedback.resolution.actor, 'human')
  assert.deepEqual(linked.body.feedback.target, { taskId: 'M2.1', title: 'Todo task', status: 'todo', milestoneId: 'M2' })
  const closed = await request(origin, 'POST', '/projects/proj-a/feedback/fb-2/resolve', { version: 1, reason: 'not needed' })
  assert.equal(closed.status, 200)
  assert.equal(closed.body.feedback.status, 'closed')
  assert.equal(closed.body.feedback.resolution.reason, 'not needed')
})

test('feedback: bad input is 400, unknown milestone/project/item is 404', async () => {
  const { feedback } = feedbackFixture()
  const { origin } = await server({ feedback })
  const blank = await request(origin, 'POST', FEEDBACK_PATH, { text: '  ' })
  assert.equal(blank.status, 400)
  assert.equal(blank.body.code, 'invalid-feedback')
  const notDone = await request(origin, 'POST', '/projects/proj-a/milestones/M2/feedback', { text: 'x', sourceTaskId: 'M2.1' })
  assert.equal(notDone.status, 400)
  assert.equal((await request(origin, 'POST', FEEDBACK_PATH, { text: 'x', category: 'idea' })).status, 400)
  assert.equal((await request(origin, 'POST', FEEDBACK_PATH, '[1]')).status, 400)
  assert.equal((await request(origin, 'POST', FEEDBACK_PATH, 'not json')).status, 400)
  const unknownMilestone = await request(origin, 'POST', '/projects/proj-a/milestones/M9/feedback', { text: 'x' })
  assert.equal(unknownMilestone.status, 404)
  assert.equal(unknownMilestone.body.code, 'unknown-milestone')
  assert.equal((await request(origin, 'GET', '/projects/nope/milestones/M1/feedback')).body.code, 'unknown-project')
  const unknownList = await request(origin, 'GET', '/projects/proj-a/milestones/M9/feedback')
  assert.equal(unknownList.status, 200, 'history of an unknown or removed milestone stays readable')
  assert.deepEqual(unknownList.body, { feedback: [] })

  await request(origin, 'POST', FEEDBACK_PATH, { text: 'x' })
  const both = await request(origin, 'POST', '/projects/proj-a/feedback/fb-1/resolve', { version: 1, targetTaskId: 'M2.1', reason: 'r' })
  assert.equal(both.status, 400)
  assert.equal(both.body.code, 'invalid-feedback')
  assert.equal((await request(origin, 'POST', '/projects/proj-a/feedback/fb-1/resolve', { version: '1', reason: 'r' })).status, 400)
  assert.equal((await request(origin, 'POST', '/projects/proj-a/feedback/fb-1/resolve', { version: 1, targetTaskId: 'M9.9' })).status, 400)
  const missing = await request(origin, 'POST', '/projects/proj-a/feedback/fb-404/resolve', { version: 1, reason: 'r' })
  assert.equal(missing.status, 404)
  assert.equal(missing.body.code, 'unknown-feedback')
  assert.equal((await request(origin, 'GET', FEEDBACK_PATH)).body.feedback[0].status, 'pending')
})

test('feedback: a stale version is 409 and carries the latest record', async () => {
  const { feedback } = feedbackFixture()
  const { origin } = await server({ feedback })
  await request(origin, 'POST', FEEDBACK_PATH, { text: 'race' })
  const [a, b] = await Promise.all([
    request(origin, 'POST', '/projects/proj-a/feedback/fb-1/resolve', { version: 1, reason: 'first' }),
    request(origin, 'POST', '/projects/proj-a/feedback/fb-1/resolve', { version: 1, targetTaskId: 'M2.1' }),
  ])
  assert.deepEqual([a.status, b.status].sort(), [200, 409])
  const conflict = a.status === 409 ? a : b
  assert.equal(conflict.body.code, 'feedback-conflict')
  assert.equal(conflict.body.feedback.version, 2)
  assert.equal(conflict.body.feedback.text, 'race')
  const [stored] = (await request(origin, 'GET', FEEDBACK_PATH)).body.feedback
  assert.equal(stored.version, 2)
})

test('feedback: routes are rejected before reading, enforce methods, and decode path params', async () => {
  const { feedback } = feedbackFixture()
  const blocked = await server({ feedback, rejection: () => 401 })
  for (const [method, path, body] of [
    ['GET', FEEDBACK_PATH], ['POST', FEEDBACK_PATH, { text: 'x' }],
    ['POST', '/projects/proj-a/feedback/fb-1/resolve', { version: 1, reason: 'r' }],
  ]) {
    const result = await request(blocked.origin, method, path, body)
    assert.equal(result.status, 401, `${method} ${path}`)
    assert.equal(result.body, undefined)
  }

  const { origin } = await server({ feedback })
  assert.equal((await request(origin, 'GET', FEEDBACK_PATH)).body.feedback.length, 0, 'a rejected POST stored nothing')
  const put = await request(origin, 'PUT', FEEDBACK_PATH, { text: 'x' })
  assert.equal(put.status, 405)
  assert.equal(put.headers.get('allow'), 'GET, POST')
  const getResolve = await request(origin, 'GET', '/projects/proj-a/feedback/fb-1/resolve')
  assert.equal(getResolve.status, 405)
  assert.equal(getResolve.headers.get('allow'), 'POST')
  assert.equal((await request(origin, 'POST', FEEDBACK_PATH, { text: 'x' }, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await request(origin, 'GET', '/projects/proj-a/milestones/%ZZ/feedback')).status, 400)
  const encoded = await request(origin, 'POST', `/projects/${encodeURIComponent('proj-a')}/milestones/${encodeURIComponent('M1')}/feedback`, { text: 'ok' })
  assert.equal(encoded.status, 201)
})

test('feedback: without a feedback service the routes are 503', async () => {
  const { origin } = await server()
  const result = await request(origin, 'GET', FEEDBACK_PATH)
  assert.equal(result.status, 503)
  assert.equal(result.body.code, 'feedback-unavailable')
})

test('question routes use shared authentication, method and body validation', async () => {
  const h = await startServer({ rejection: req => req.headers.authorization === 'test' ? undefined : 401 })
  try {
    const url = `${h.origin}${BASE_PATH}/questions`
    for (const route of ['', '/id/reply', '/id/retry']) {
      assert.equal((await fetch(url + route)).status, 401)
      const wrongMethod = await fetch(url + route, { method: 'PUT', headers: { authorization: 'test' } })
      assert.equal(wrongMethod.status, 405)
      assert.equal(wrongMethod.headers.get('allow'), route === '' ? 'GET' : 'POST')
    }
    assert.equal((await fetch(url, { headers: { authorization: 'test' } })).status, 400)
    const headers = { authorization: 'test', 'content-type': 'application/json' }
    for (const [route, body, status] of [
      ['/id/reply', { projectId: 'proj-a', text: '  ' }, 400],
      ['/id/retry', {}, 400],
      ['/%ZZ/retry', { projectId: 'proj-a' }, 400],
    ]) {
      const result = await fetch(url + route, { headers, method: 'POST', body: JSON.stringify(body) })
      assert.equal(result.status, status)
    }
  } finally {
    await h.stop()
  }
})

test('feedback: POST /feedback/:id/conversion prepares one draft with the board actor; /reconcile links once published', async () => {
  const { feedback, board } = feedbackFixture()
  const { origin, service } = await server({ feedback })
  await request(origin, 'POST', FEEDBACK_PATH, { text: 'Follow up.' })
  const CONVERSION = '/projects/proj-a/feedback/fb-1/conversion'
  const input = { version: 1, title: 'Follow-up', criteria: 'works\nreally', actor: 'mallory' }
  const prepared = await request(origin, 'POST', CONVERSION, input)
  assert.equal(prepared.status, 200)
  assert.deepEqual(prepared.body.preview, {
    taskId: 'M1.2', baseCommit: 'abc1234', destinationMilestoneId: 'M1',
    markdown: '### M1.2: Follow-up\n- Done when: works\n  really\n- Depends: —\n<!-- roadmap-feedback:fb-1 -->\n',
  })
  assert.equal(prepared.body.feedback.conversion.actor, 'human', 'the actor comes from the board, never from the payload')
  assert.equal(prepared.body.feedback.version, 2)
  assert.equal(prepared.body.feedback.publication.state, 'awaiting-publication')
  const again = await request(origin, 'POST', CONVERSION, input)
  assert.equal(again.status, 200)
  assert.deepEqual(again.body.preview, prepared.body.preview)

  const locked = await request(origin, 'POST', '/projects/proj-a/feedback/fb-1/resolve', { version: 2, reason: 'no' })
  assert.equal(locked.status, 409)
  assert.equal(locked.body.code, 'feedback-conflict')
  assert.equal(locked.body.feedback.conversion.taskId, 'M1.2')

  const waiting = await request(origin, 'POST', '/projects/proj-a/feedback/fb-1/reconcile', {})
  assert.equal(waiting.status, 200)
  assert.equal(waiting.body.state, 'awaiting-publication')
  assert.equal(waiting.body.feedback.status, 'pending')

  board.milestones[0].tasks.push({ id: 'M1.2', title: 'Follow-up', status: 'todo', depends: [] })
  board.feedbackMarkers = [{ feedbackId: 'fb-1', milestoneId: 'M1', taskId: 'M1.2', line: 9 }]
  const linked = await request(origin, 'POST', '/projects/proj-a/feedback/fb-1/reconcile', {})
  assert.equal(linked.status, 200)
  assert.equal(linked.body.state, 'linked')
  assert.equal(linked.body.feedback.status, 'linked')
  assert.equal(linked.body.feedback.resolution.targetTaskId, 'M1.2')
  assert.equal(linked.body.feedback.resolution.actor, 'human')
  assert.deepEqual(service.calls, [], 'conversion never calls the roadmap service (no ledger writes)')
})

test('feedback: conversion and reconcile report bad input, unknown ids, conflicts, methods and auth', async () => {
  const { feedback, board } = feedbackFixture()
  const { origin } = await server({ feedback })
  await request(origin, 'POST', FEEDBACK_PATH, { text: 'x' })
  const CONVERSION = '/projects/proj-a/feedback/fb-1/conversion'
  for (const body of [
    { version: 1, title: ' ', criteria: 'c' },
    { version: 1, title: 'a\nb', criteria: 'c' },
    { version: 1, title: 't', criteria: '<!-- x -->' },
    { version: '1', title: 't', criteria: 'c' },
    { version: 1, title: 't', criteria: 'c', regenerate: 'yes' },
  ]) {
    const result = await request(origin, 'POST', CONVERSION, body)
    assert.equal(result.status, 400, JSON.stringify(body))
    assert.equal(result.body.code, 'invalid-feedback')
  }
  const unknownMilestone = await request(origin, 'POST', CONVERSION, { version: 1, destinationMilestoneId: 'M9', title: 't', criteria: 'c' })
  assert.equal(unknownMilestone.status, 404)
  assert.equal(unknownMilestone.body.code, 'unknown-milestone')
  assert.equal((await request(origin, 'POST', '/projects/proj-a/feedback/fb-404/conversion', { version: 1, title: 't', criteria: 'c' })).body.code, 'unknown-feedback')
  assert.equal((await request(origin, 'POST', '/projects/proj-a/feedback/fb-404/reconcile', {})).status, 404)
  const stale = await request(origin, 'POST', CONVERSION, { version: 3, title: 't', criteria: 'c' })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.feedback.version, 1)
  const nothing = await request(origin, 'POST', '/projects/proj-a/feedback/fb-1/reconcile', {})
  assert.equal(nothing.status, 409, 'nothing prepared to reconcile')

  // Into M2, then someone else publishes M2.2: a collision, then an explicit regeneration.
  const prepared = await request(origin, 'POST', CONVERSION, { version: 1, destinationMilestoneId: 'M2', title: 't', criteria: 'c' })
  assert.equal(prepared.body.preview.taskId, 'M2.2')
  board.milestones[1].tasks.push({ id: 'M2.2', title: 'Theirs', status: 'todo', depends: [] })
  const collision = await request(origin, 'POST', '/projects/proj-a/feedback/fb-1/reconcile', {})
  assert.equal(collision.status, 200)
  assert.equal(collision.body.state, 'conflict')
  assert.equal(collision.body.conflict.kind, 'collision')
  const regenerated = await request(origin, 'POST', CONVERSION, { version: 2, regenerate: true })
  assert.equal(regenerated.status, 200)
  assert.equal(regenerated.body.preview.taskId, 'M2.3')

  for (const route of ['conversion', 'reconcile']) {
    const get = await request(origin, 'GET', `/projects/proj-a/feedback/fb-1/${route}`)
    assert.equal(get.status, 405)
    assert.equal(get.headers.get('allow'), 'POST')
  }
  const blocked = await server({ feedback, rejection: () => 403 })
  for (const route of ['conversion', 'reconcile']) {
    const result = await request(blocked.origin, 'POST', `/projects/proj-a/feedback/fb-1/${route}`, { version: 3, regenerate: true })
    assert.equal(result.status, 403)
    assert.equal(result.body, undefined)
  }
  const [item] = (await request(origin, 'GET', FEEDBACK_PATH)).body.feedback
  assert.equal(item.version, 3)
  assert.equal(item.conversion.taskId, 'M2.3')
})

test('feedback: POST /feedback/:id/conversion with cancel drops the draft; bad cancel input is 400', async () => {
  const { feedback } = feedbackFixture()
  const { origin } = await server({ feedback })
  await request(origin, 'POST', FEEDBACK_PATH, { text: 'x' })
  const CONVERSION = '/projects/proj-a/feedback/fb-1/conversion'
  await request(origin, 'POST', CONVERSION, { version: 1, title: 't', criteria: 'c' })
  assert.equal((await request(origin, 'POST', CONVERSION, { version: 2, cancel: 'yes' })).status, 400)
  assert.equal((await request(origin, 'POST', CONVERSION, { version: 2, cancel: true, regenerate: true })).status, 400)
  const stale = await request(origin, 'POST', CONVERSION, { version: 1, cancel: true })
  assert.equal(stale.status, 409)
  const cancelled = await request(origin, 'POST', CONVERSION, { version: 2, cancel: true })
  assert.equal(cancelled.status, 200)
  assert.equal(cancelled.body.state, 'cancelled')
  assert.equal(cancelled.body.feedback.conversion, null)
  assert.equal(cancelled.body.feedback.version, 3)
  const closed = await request(origin, 'POST', '/projects/proj-a/feedback/fb-1/resolve', { version: 3, reason: 'no' })
  assert.equal(closed.status, 200)
})

test('feedback: GET /projects/:projectId/feedback answers per-milestone counts in one read; methods, auth and 503', async () => {
  const { feedback } = feedbackFixture()
  const { origin, service } = await server({ feedback })
  await request(origin, 'POST', FEEDBACK_PATH, { text: 'a' })
  await request(origin, 'POST', FEEDBACK_PATH, { text: 'b' })
  await request(origin, 'POST', '/projects/proj-a/milestones/M2/feedback', { text: 'c' })
  await request(origin, 'POST', '/projects/proj-a/feedback/fb-1/resolve', { version: 1, reason: 'no' })
  const counts = await request(origin, 'GET', '/projects/proj-a/feedback')
  assert.equal(counts.status, 200)
  assert.deepEqual(counts.body, { counts: {
    M1: { pending: 1, linked: 0, closed: 1, prepared: 0 },
    M2: { pending: 1, linked: 0, closed: 0, prepared: 0 },
  } })
  assert.deepEqual(service.calls, [], 'counting never calls the roadmap service')
  const post = await request(origin, 'POST', '/projects/proj-a/feedback', {})
  assert.equal(post.status, 405)
  assert.equal(post.headers.get('allow'), 'GET')
  assert.equal((await request(origin, 'GET', '/projects/%ZZ/feedback')).status, 400)

  const blocked = await server({ feedback, rejection: () => 403 })
  assert.equal((await request(blocked.origin, 'GET', '/projects/proj-a/feedback')).status, 403)
  const none = await server()
  const unavailable = await request(none.origin, 'GET', '/projects/proj-a/feedback')
  assert.equal(unavailable.status, 503)
  assert.equal(unavailable.body.code, 'feedback-unavailable')
})

test('feedback: GET /projects/:projectId/feedback for an unknown project is 404 when the service knows its projects', async () => {
  const rows = feedbackTable(memoryTable())
  const feedback = createFeedbackService({ table: rows, readView: async () => ({}), knowsProject: id => id === 'proj-a' })
  const { origin } = await server({ feedback })
  assert.deepEqual((await request(origin, 'GET', '/projects/proj-a/feedback')).body, { counts: {} })
  const unknown = await request(origin, 'GET', '/projects/nope/feedback')
  assert.equal(unknown.status, 404)
  assert.equal(unknown.body.code, 'unknown-project')
})

test('PUT /projects/:projectId/settings passes verifyCommand through, even when empty', async () => {
  const { service, origin } = await server()
  const cleared = await request(origin, 'PUT', '/projects/proj-a/settings', { verifyCommand: '' })
  assert.equal(cleared.status, 200)
  assert.deepEqual(service.lastCall('setProjectSettings').args, ['proj-a', { baseBranch: undefined, roadmapPath: undefined, verifyCommand: '' }])
  const set = await request(origin, 'PUT', '/projects/proj-a/settings', { verifyCommand: 'npm test' })
  assert.equal(set.status, 200)
  assert.equal(service.lastCall('setProjectSettings').args[1].verifyCommand, 'npm test')
  const calls = service.calls.length
  const empty = await request(origin, 'PUT', '/projects/proj-a/settings', {})
  assert.equal(empty.status, 400)
  assert.equal(empty.body.code, 'bad-request')
  const nonString = await request(origin, 'PUT', '/projects/proj-a/settings', { verifyCommand: 42 })
  assert.equal(nonString.status, 400)
  assert.equal(service.calls.length, calls, 'invalid bodies never reach the service')
})

test('approve with an integrator answers 202 when it merges, 200 when it does not', async () => {
  const calls = []
  const integrator = {
    approve: async ({ taskId }) => { calls.push(['approve', taskId]); return taskId === 'M1.1' },
    merge: async ({ taskId }) => { calls.push(['merge', taskId]) },
  }
  const { origin, service } = await server({ integrator })
  assert.equal((await request(origin, 'POST', '/tasks/M1.1/approve', { projectId: 'proj-a' })).status, 202)
  assert.equal((await request(origin, 'POST', '/tasks/M1.2/approve', { projectId: 'proj-a' })).status, 200)
  assert.equal(service.lastCall('approve').args[0].taskId, 'M1.2')
  assert.equal((await request(origin, 'POST', '/tasks/M1.1/merge', { projectId: 'proj-a' })).status, 202)
  assert.deepEqual(calls, [['approve', 'M1.1'], ['approve', 'M1.2'], ['merge', 'M1.1']])
})

test('approve with merge:false skips the integrator; a non-boolean merge is a 400', async () => {
  const calls = []
  const integrator = {
    approve: async ({ taskId }) => { calls.push(['approve', taskId]); return true },
    merge: async () => {},
  }
  const { origin, service } = await server({ integrator })
  assert.equal((await request(origin, 'POST', '/tasks/M1.1/approve', { projectId: 'proj-a', merge: false })).status, 200)
  assert.equal(service.lastCall('approve').args[0].taskId, 'M1.1')
  const bad = await request(origin, 'POST', '/tasks/M1.1/approve', { projectId: 'proj-a', merge: 'no' })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.code, 'bad-request')
  assert.deepEqual(calls, [])
})

test('approve without merge is refused while that task is being merged', async () => {
  const { origin, service } = await server({ integrator: { approve: async () => true, merge: async () => {} } })
  service.view = projectId => ({ ...view(projectId), integrating: { taskId: 'M1.1', step: 'check' } })
  const refused = await request(origin, 'POST', '/tasks/M1.1/approve', { projectId: 'proj-a', merge: false })
  assert.deepEqual([refused.status, refused.body.code], [409, 'integration-running'])
  assert.equal(service.lastCall('approve'), undefined)
  assert.equal((await request(origin, 'POST', '/tasks/M1.2/approve', { projectId: 'proj-a', merge: false })).status, 200, 'another task is approved')
})

test('approve answers 503 when the integrator has stopped', async () => {
  const integrator = {
    approve: async () => { throw fail('integration-unavailable', 'The board is shutting down.') },
    merge: async () => { throw fail('integration-unavailable', 'The board is shutting down.') },
  }
  const { origin } = await server({ integrator })
  const approved = await request(origin, 'POST', '/tasks/M1.1/approve', { projectId: 'proj-a' })
  assert.deepEqual([approved.status, approved.body.code], [503, 'integration-unavailable'])
  assert.equal((await request(origin, 'POST', '/tasks/M1.1/merge', { projectId: 'proj-a' })).status, 503)
})

function agentsFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'rb-api-agents-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return createAgentService({ rootOf: projectId => (projectId === 'proj-a' ? root : (() => { throw fail('unknown-project', `unknown project: ${projectId}`) })()) })
}
const AGENTS_PATH = '/projects/proj-a/agents'

test('agents: create, list, update and remove through HTTP', async (t) => {
  const { origin } = await server({ agents: agentsFixture(t) })
  const created = await request(origin, 'POST', AGENTS_PATH, { name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.' })
  assert.equal(created.status, 201)
  assert.equal(created.body.agent.status, 'not-assigned')
  const listed = await request(origin, 'GET', AGENTS_PATH)
  assert.deepEqual(listed.body.agents.map(a => a.name), ['reviewer'])
  const updated = await request(origin, 'PUT', `${AGENTS_PATH}/reviewer`, { description: 'Reviews.', body: 'Find bugs.', hash: created.body.agent.hash })
  assert.equal(updated.status, 200)
  assert.equal(updated.body.agent.description, 'Reviews.')
  const stale = await request(origin, 'PUT', `${AGENTS_PATH}/reviewer`, { description: 'Again.', body: 'x', hash: created.body.agent.hash })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.code, 'agent-conflict')
  assert.equal(stale.body.agent.description, 'Reviews.', 'a conflict carries the file as it is now')
  const removed = await request(origin, 'POST', `${AGENTS_PATH}/reviewer/remove`, { hash: updated.body.agent.hash })
  assert.deepEqual([removed.status, removed.body], [200, { removed: 'reviewer' }])
})

test('agents: errors and methods', async (t) => {
  const { origin } = await server({ agents: agentsFixture(t) })
  assert.equal((await request(origin, 'POST', AGENTS_PATH, { name: 'Bad Name', description: 'x', body: 'y' })).body.code, 'invalid-agent')
  assert.equal((await request(origin, 'GET', '/projects/nope/agents')).body.code, 'unknown-project')
  const wrong = await request(origin, 'DELETE', AGENTS_PATH)
  assert.equal(wrong.status, 405)
  assert.equal(wrong.headers.get('allow'), 'GET, POST')
  const none = await server({})
  const unavailable = await request(none.origin, 'GET', AGENTS_PATH)
  assert.deepEqual([unavailable.status, unavailable.body.code], [503, 'agents-unavailable'])
})

test('models: catalog and model mapping through HTTP', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rb-api-models-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const catalog = { default: { provider: 'omni', model: 'codex' }, choices: [{ provider: 'omni', providerName: 'Omni', model: 'codex', modelName: 'Codex', efforts: [] }], failures: [] }
  const models = { available: () => true, catalog: async () => catalog, defaultSelection: () => catalog.default, check: async () => null }
  const mappings = agentTables({ mappings: memoryTable(), delegations: memoryTable() })
  const agents = createAgentService({ rootOf: () => root, mappings, models })
  const { origin } = await server({ agents })
  assert.deepEqual((await request(origin, 'GET', '/projects/proj-a/models')).body, { models: catalog })
  await request(origin, 'POST', AGENTS_PATH, { name: 'qa', description: 'Checks.', body: 'Check.' })
  const mapped = await request(origin, 'PUT', `${AGENTS_PATH}/qa/model`, { selection: { kind: 'route', provider: 'omni', model: 'codex' } })
  assert.deepEqual([mapped.status, mapped.body.agent.status], [200, 'ready'])
  const refused = await request(origin, 'PUT', `${AGENTS_PATH}/qa/model`, { selection: { kind: 'route', provider: 'omni', model: 'gone' } })
  assert.deepEqual([refused.status, refused.body.code], [409, 'model-unavailable'])
})

test('agent links: preview and apply through HTTP', async (t) => {
  const { origin } = await server({ agents: agentsFixture(t) })
  const preview = await request(origin, 'GET', '/projects/proj-a/agent-links')
  assert.deepEqual(preview.body.links.map(link => link.state), ['missing', 'missing', 'missing', 'missing'])
  const applied = await request(origin, 'POST', '/projects/proj-a/agent-links', {})
  assert.deepEqual([applied.status, applied.body.links.map(link => link.state)], [200, ['linked', 'linked', 'linked', 'linked']])
})

test('agent links: a conflict is 409 link-conflict with the links', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rb-api-links-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const agents = createAgentService({ rootOf: () => root })
  const { origin } = await server({ agents })
  mkdirSync(join(root, '.claude', 'agents'), { recursive: true })
  const refused = await request(origin, 'POST', '/projects/proj-a/agent-links', {})
  assert.deepEqual([refused.status, refused.body.code, refused.body.links[0].state], [409, 'link-conflict', 'conflict'])
  const wrong = await request(origin, 'DELETE', '/projects/proj-a/agent-links')
  assert.equal(wrong.status, 405)
})

/** M6.4: a sessions port double that records what the Host would open and send. */
function sessionsDouble({ available = true, createError = null, deliverResult = { ok: true } } = {}) {
  const port = { created: [], delivered: [] }
  Object.assign(port, {
    available: () => available,
    async create(root) {
      if (createError !== null) throw createError
      port.created.push(root)
      return `sess-${port.created.length}`
    },
    async deliver(id, message) {
      port.delivered.push({ id, message })
      return deliverResult
    },
  })
  return port
}

test('feedback: POST with openSession saves the item, opens one session in the main tree and records it (M6.4)', async () => {
  const { feedback, board } = feedbackFixture()
  board.milestones[0].description = 'Ship the inbox.'
  const sessions = sessionsDouble()
  const feedbackSessions = createFeedbackSessions({ feedback, readView: async () => board, rootOf: () => '/work/proj-a', sessions })
  const { origin, service } = await server({ feedback, feedbackSessions })
  const sent = await request(origin, 'POST', FEEDBACK_PATH, { text: 'Counts are off.', sourceTaskId: 'M1.1', category: 'bug', openSession: true })
  assert.equal(sent.status, 201)
  assert.equal(sent.body.feedback.id, 'fb-1')
  assert.equal(sent.body.feedback.status, 'pending')
  assert.equal(sent.body.feedback.version, 1, 'opening a session is not a triage step')
  assert.deepEqual(sent.body.feedback.sessions, [{ sessionId: 'sess-1', at: 1_800_000_000_000 }])
  assert.deepEqual(sent.body.session, { sessionId: 'sess-1', kickoff: { ok: true } })
  assert.deepEqual(sessions.created, ['/work/proj-a'])
  const prompt = sessions.delivered[0].message
  assert.equal(sessions.delivered[0].id, 'sess-1')
  for (const part of ['fb-1', 'M1: One', 'Counts are off.', '(bug)', 'Source task: M1.1 "Done task" — done', 'Ship the inbox.', 'Tasks (1/1 done):', '- M1.1 Done task — done']) {
    assert.ok(prompt.includes(part), `the first prompt includes ${part}`)
  }
  assert.deepEqual(service.calls, [], 'no task is claimed')
  const listed = await request(origin, 'GET', FEEDBACK_PATH)
  assert.deepEqual(listed.body.feedback[0].sessions, [{ sessionId: 'sess-1', at: 1_800_000_000_000 }], 'the session survives a reload')

  const plain = await request(origin, 'POST', FEEDBACK_PATH, { text: 'No session.' })
  assert.equal(plain.body.session, undefined)
  assert.equal(sessions.created.length, 1, 'without openSession nothing opens')
  assert.equal((await request(origin, 'POST', FEEDBACK_PATH, { text: 'x', openSession: 'yes' })).status, 400)
})

test('feedback: a session that cannot open keeps the saved item and reports why; /session retries (M6.4)', async () => {
  const { feedback, board } = feedbackFixture()
  const sessions = sessionsDouble({ available: false })
  const feedbackSessions = createFeedbackSessions({ feedback, readView: async () => board, rootOf: () => '/work/proj-a', sessions })
  const { origin } = await server({ feedback, feedbackSessions })
  const sent = await request(origin, 'POST', FEEDBACK_PATH, { text: 'Later.', openSession: true })
  assert.equal(sent.status, 201)
  assert.equal(sent.body.feedback.id, 'fb-1')
  assert.equal(sent.body.session.error.code, 'start-unavailable')
  assert.equal(sent.body.session.error.status, 503)
  const unavailable = await request(origin, 'POST', '/projects/proj-a/feedback/fb-1/session', {})
  assert.equal(unavailable.status, 503)

  const ready = sessionsDouble({ deliverResult: { ok: false, code: 'session-archived' } })
  const projectView = async (projectId) => {
    if (projectId !== 'proj-a') throw fail('unknown-project', `Unknown project ${projectId}.`)
    return board
  }
  const retrySessions = createFeedbackSessions({ feedback, readView: projectView, rootOf: () => '/work/proj-a', sessions: ready })
  const second = await server({ feedback, feedbackSessions: retrySessions })
  const retried = await request(second.origin, 'POST', '/projects/proj-a/feedback/fb-1/session', {})
  assert.equal(retried.status, 200)
  assert.deepEqual(retried.body.session, { sessionId: 'sess-1', kickoff: { ok: false, code: 'session-archived' } })
  assert.equal(retried.body.feedback.sessions.length, 1)
  assert.equal((await request(second.origin, 'POST', '/projects/proj-a/feedback/fb-9/session', {})).status, 404)
  assert.equal((await request(second.origin, 'POST', '/projects/nope/feedback/fb-1/session', {})).body.code, 'unknown-project')
  await request(second.origin, 'POST', '/projects/proj-a/feedback/fb-1/resolve', { version: 1, reason: 'done' })
  const closed = await request(second.origin, 'POST', '/projects/proj-a/feedback/fb-1/session', {})
  assert.equal(closed.status, 409, 'only a pending item opens a session')
  const noHost = await server({ feedback })
  const missing = await request(noHost.origin, 'POST', FEEDBACK_PATH, { text: 'x', openSession: true })
  assert.equal(missing.status, 201)
  assert.equal(missing.body.session.error.code, 'start-unavailable')
})
