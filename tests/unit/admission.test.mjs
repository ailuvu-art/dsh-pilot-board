import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ROUTE_AUTH, createRequestGuard } from '../../src/core/admission.mjs'
import { createStreamHub } from '../../src/core/sse.mjs'

const req = { headers: {} }
const owner = { principal: { kind: 'owner' }, signal: { aborted: false } }

test('admission: the route asks the web server for an authenticated Peer', () => {
  assert.equal(ROUTE_AUTH, 'required')
})

test('admission: a DSH <= 0.2.2 Host keeps deciding through requestRejection', () => {
  const seen = []
  const connection = {
    requestRejection(r) {
      seen.push([this, r])
      return r.headers.authorization === 'ok' ? undefined : 401
    },
  }
  const guard = createRequestGuard(connection)
  assert.equal(guard(req), 401)
  assert.equal(guard({ headers: { authorization: 'ok' } }), undefined)
  assert.equal(guard(req, owner), 401, 'the legacy decision wins over a Peer')
  assert.equal(seen[0][0], connection, 'called as a method of the connection service')
  assert.equal(createRequestGuard({ requestRejection: () => 403 })(req), 403)
  assert.equal(createRequestGuard({ requestRejection: () => null })(req), undefined)
})

test('admission: a DSH >= 0.2.3 Host admits only a live owner Peer', () => {
  const guard = createRequestGuard({})
  assert.equal(guard(req, owner), undefined)
  assert.equal(guard(req, { principal: { kind: 'owner' } }), undefined, 'a Peer without a signal is live')
  assert.equal(guard(req, { principal: { kind: 'guest' }, signal: { aborted: false } }), 403)
  assert.equal(guard(req, { principal: { kind: 'viewer' }, signal: { aborted: false } }), 403)
  assert.equal(guard(req, { signal: { aborted: false } }), 403, 'a Peer without a principal is not the owner')
  assert.equal(guard(req, { principal: { kind: 'owner' }, signal: { aborted: true } }), 401, 'an aborted owner Peer')
  assert.equal(guard(req, { principal: { kind: 'guest' }, signal: { aborted: true } }), 401, 'an aborted non-owner Peer')
})

test('admission: fails closed without requestRejection and without a Peer', () => {
  for (const connection of [{}, null, undefined, { requestRejection: 'not a function' }]) {
    const guard = createRequestGuard(connection)
    assert.equal(guard(req), 401)
    assert.equal(guard(req, null), 401)
  }
})

function fakeStreamService() {
  const listeners = new Map()
  let views = 0
  return {
    views: () => views,
    listenerCount: projectId => listeners.get(projectId)?.size ?? 0,
    push(projectId, payload) {
      for (const fn of [...(listeners.get(projectId) ?? [])]) fn(payload)
    },
    view(projectId) {
      views += 1
      return { projectId, rev: views }
    },
    subscribe(projectId, fn) {
      const set = listeners.get(projectId) ?? new Set()
      set.add(fn)
      listeners.set(projectId, set)
      return () => {
        set.delete(fn)
        if (set.size === 0) listeners.delete(projectId)
      }
    },
  }
}

function fakeResponse() {
  const emitter = new EventEmitter()
  const chunks = []
  const headers = new Map()
  let ended = false
  return Object.assign(emitter, {
    statusCode: 200,
    headersSent: false,
    chunks,
    headers,
    ended: () => ended,
    setHeader(k, v) { headers.set(String(k).toLowerCase(), v) },
    writeHead(code, hdrs = {}) {
      this.statusCode = code
      this.headersSent = true
      for (const [k, v] of Object.entries(hdrs)) headers.set(k.toLowerCase(), v)
    },
    write(chunk) {
      if (ended) throw new Error('write after end')
      chunks.push(chunk)
      return true
    },
    end() {
      if (ended) return
      ended = true
      emitter.emit('close')
    },
  })
}

test('sse peer lifecycle: aborting peer.signal ends only that Peer stream and releases the subscription when last', () => {
  const service = fakeStreamService()
  const hub = createStreamHub(service)
  const peerA = new AbortController()
  const peerB = new AbortController()
  const resA = fakeResponse()
  const resB = fakeResponse()

  hub.open(req, resA, 'proj-1', peerA.signal)
  hub.open(req, resB, 'proj-1', peerB.signal)
  assert.equal(hub.count(), 2)
  assert.equal(service.listenerCount('proj-1'), 1)

  peerA.abort()
  assert.equal(resA.ended(), true, 'aborted Peer response ends immediately')
  assert.equal(resB.ended(), false, 'other Peer response stays open')
  assert.equal(hub.count(), 1)
  assert.equal(service.listenerCount('proj-1'), 1, 'shared channel stays while peerB listens')

  service.push('proj-1', { projectId: 'proj-1', rev: 99 })
  assert.equal(resA.chunks.length, 1, 'aborted Peer receives no pushed frames after logout')
  assert.equal(resB.chunks.length, 2, 'live Peer keeps receiving pushed frames')

  peerB.abort()
  assert.equal(resB.ended(), true)
  assert.equal(hub.count(), 0)
  assert.equal(service.listenerCount('proj-1'), 0, 'service subscription drops once last Peer aborts')
})

test('sse peer lifecycle: closing a stream removes its abort listener from a long-lived Peer signal', () => {
  const service = fakeStreamService()
  const hub = createStreamHub(service)
  const added = new Set()
  const signal = {
    aborted: false,
    addEventListener(type, fn) { if (type === 'abort') added.add(fn) },
    removeEventListener(type, fn) { if (type === 'abort') added.delete(fn) },
  }
  const res = fakeResponse()
  hub.open(req, res, 'proj-1', signal)
  assert.equal(added.size, 1)

  res.emit('close')
  assert.equal(added.size, 0, 'abort listener removed when tab closes so long-lived Peers do not leak listeners')
  assert.equal(hub.count(), 0)
})

test('sse peer lifecycle: an already-aborted signal refuses with 401 no-store without subscribing', () => {
  const service = fakeStreamService()
  const hub = createStreamHub(service)
  const peer = new AbortController()
  peer.abort()
  const res = fakeResponse()

  const result = hub.open(req, res, 'proj-1', peer.signal)
  assert.equal(result.responded, true)
  assert.equal(res.statusCode, 401)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.equal(res.ended(), true)
  assert.equal(service.views(), 0)
  assert.equal(hub.count(), 0)
  assert.equal(service.listenerCount('proj-1'), 0)
})
