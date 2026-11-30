/**
 * M4.1 — artifacts and feedback stay on the revision they were written for:
 * attach an artifact to spec v1, leave feedback on v1 (one about the artifact),
 * publish spec v2, and read everything back over the real Host HTTP API —
 * still on v1, nothing on v2 — also from a fresh process on durable storage.
 *
 * Durable case: NODE_PATH=<DSH profile>/node_modules ROADMAP_REVISIONS_DSH=1 node --test tests/host/revision-artifacts.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { installHost, resolveConfig } from '../../index.mjs'
import { BASE_PATH } from '../../src/api.mjs'

const require = createRequire(import.meta.url)
const durable = process.env.ROADMAP_REVISIONS_DSH === '1'

const ROADMAP = `# Roadmap: Artifacts

## M1: Design

### M1.1: Mockups
- Done when: reviewed
- Depends: —

### M1.2: Diagrams
- Done when: reviewed
- Depends: —
`

async function boot(cwd, storageRoot) {
  const tools = new Map()
  const effects = []
  let route
  let backend, facility
  if (storageRoot !== undefined) {
    const { DomainFacility } = require('@deepseek-ai/dsh-storage-domain')
    const { JsonStorageBackend } = require('@deepseek-ai/dsh-storage-json')
    backend = new JsonStorageBackend(storageRoot)
    facility = new DomainFacility({ storage: { backend: { get: () => backend } }, emit() {} }, { backend: 'json' })
  }
  const services = {
    storageDomain: facility,
    workingDirectory: { get: session => session.cwd },
    tools: { register: tool => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    webServer: { register: value => { route = value; return () => { route = undefined } } },
    connection: { requestRejection: req => req.headers.authorization === 'test-token' ? undefined : 401 },
  }
  const ctx = { get: name => services[name], on() {}, effect: fn => effects.push(fn()) }
  const host = installHost(ctx, resolveConfig())
  let server
  const close = async () => {
    try {
      if (server?.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      for (const dispose of effects.reverse()) await dispose()
    } finally {
      await facility?.closeAll()
      await backend?.close()
    }
  }
  try {
    await host.ready
    server = http.createServer(route.handler).listen(0, '127.0.0.1')
    await once(server, 'listening')
  } catch (error) {
    await close()
    throw error
  }
  return {
    close,
    call(name, args, session = 'designer') {
      const tool = tools.get(name)
      assert.ok(tool, `missing registered tool ${name}`)
      return tool.execute(args, { agent: { session: { header: { id: session }, cwd } } })
    },
    async request(path, { method = 'GET', body, authorized = true } = {}) {
      const headers = authorized ? { authorization: 'test-token' } : {}
      if (body !== undefined) headers['content-type'] = 'application/json'
      const response = await fetch(`http://127.0.0.1:${server.address().port}${BASE_PATH}${path}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await response.text()
      return { status: response.status, allow: response.headers.get('allow'), json: text ? JSON.parse(text) : null }
    },
  }
}

async function repo(t) {
  const root = await mkdtemp(join(tmpdir(), 'roadmap-artifacts-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'repo')
  await mkdir(cwd)
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' })
  git('init', '-qb', 'main')
  await writeFile(join(cwd, 'ROADMAP.md'), ROADMAP)
  git('add', 'ROADMAP.md')
  git('-c', 'user.email=test@example.test', '-c', 'user.name=Test', 'commit', '-qm', 'Fixture')
  return { cwd, storageRoot: join(root, 'storage') }
}

/** What the board shows per revision: identity plus its artifacts and feedback. */
const shown = list => list.revisions.map(row => ({
  id: row.id, version: row.version,
  artifacts: row.artifacts.map(item => ({ id: item.id, revisionId: item.revisionId, kind: item.kind, title: item.title, length: item.length })),
  feedback: row.feedback.map(item => ({ id: item.id, revisionId: item.revisionId, artifactId: item.artifactId, text: item.text, actor: item.actor })),
}))

const MOCKUP = '<!doctype html><title>Login</title><form><input name="user"></form>\n'

async function scenario(t, useDurableStorage) {
  const { cwd, storageRoot } = await repo(t)
  const host = await boot(cwd, useDurableStorage ? storageRoot : undefined)
  let projectId, expected, ids
  try {
    assert.match(await host.call('roadmap_claim', { task_id: 'M1.1' }), /^Claimed M1\.1/)
    const submit = async (content, session = 'designer') => {
      const text = await host.call('roadmap_submit_revision', { type: 'spec', content }, session)
      const match = /\/projects\/([0-9a-f]+)\/revisions\/([0-9a-f-]{36})$/m.exec(text)
      assert.ok(match, text)
      projectId = match[1]
      return match[2]
    }
    const list = async () => {
      const response = await host.request(`/projects/${projectId}/revisions?taskId=M1.1`)
      assert.equal(response.status, 200, JSON.stringify(response.json))
      return response.json
    }
    const feedback = async (revisionId, body) => host.request(`/projects/${projectId}/revisions/${revisionId}/feedback`, { method: 'POST', body })

    ids = { v1: await submit('# Login spec\n') }

    // The agent attaches a mockup to v1 by its exact ID; the result names v1 and never echoes the source.
    const attached = await host.call('roadmap_attach_artifact', { revision_id: ids.v1, kind: 'html', title: 'Login mockup', content: MOCKUP })
    const artifactMatch = /^Attached html artifact ([0-9a-f-]{36}) "Login mockup" to revision ([0-9a-f-]{36}) on M1\.1 by designer/.exec(attached)
    assert.ok(artifactMatch, attached)
    assert.equal(artifactMatch[2], ids.v1)
    assert.ok(!attached.includes('<form>'), 'the tool result never echoes the artifact source')
    ids.artifact = artifactMatch[1]

    // The human leaves feedback on v1: one about the mockup, one about the revision.
    const onArtifact = await feedback(ids.v1, { text: 'Move the button below the field.', artifactId: ids.artifact })
    assert.equal(onArtifact.status, 201, JSON.stringify(onArtifact.json))
    const onRevision = await feedback(ids.v1, { text: 'Spec needs an error state.' })
    assert.equal(onRevision.status, 201, JSON.stringify(onRevision.json))
    ids.feedback1 = onArtifact.json.feedback.id
    ids.feedback2 = onRevision.json.feedback.id

    const beforeV2 = await list()

    // Publishing v2 must not move, copy or hide anything from v1.
    ids.v2 = await submit('# Login spec\n\n## Error state\n')
    expected = [
      {
        id: ids.v1, version: 1,
        artifacts: [{ id: ids.artifact, revisionId: ids.v1, kind: 'html', title: 'Login mockup', length: MOCKUP.length }],
        feedback: [
          { id: ids.feedback1, revisionId: ids.v1, artifactId: ids.artifact, text: 'Move the button below the field.', actor: 'human' },
          { id: ids.feedback2, revisionId: ids.v1, artifactId: null, text: 'Spec needs an error state.', actor: 'human' },
        ],
      },
      { id: ids.v2, version: 2, artifacts: [], feedback: [] },
    ]
    const afterV2 = await list()
    assert.deepEqual(shown(afterV2), expected)
    assert.deepEqual(afterV2.revisions[0], beforeV2.revisions[0], 'v1 reads exactly as before v2')
    assert.ok(afterV2.revisions.every(row => row.artifacts.every(item => !('content' in item))), 'the list carries no artifact source')

    // Direct reads agree.
    const artifact = await host.request(`/projects/${projectId}/artifacts/${ids.artifact}`)
    assert.equal(artifact.status, 200)
    assert.deepEqual(
      { revisionId: artifact.json.revisionId, taskId: artifact.json.taskId, content: artifact.json.content, author: artifact.json.author },
      { revisionId: ids.v1, taskId: 'M1.1', content: MOCKUP, author: 'designer' },
    )
    assert.deepEqual((await host.request(`/projects/${projectId}/revisions/${ids.v1}/feedback`)).json.feedback.map(item => item.id), [ids.feedback1, ids.feedback2])
    assert.deepEqual((await host.request(`/projects/${projectId}/revisions/${ids.v2}/feedback`)).json, { feedback: [] })

    // Feedback cannot point at v1's artifact from v2 (no silent move), nor be blank.
    const crossed = await feedback(ids.v2, { text: 'About the mockup', artifactId: ids.artifact })
    assert.deepEqual([crossed.status, crossed.json.code], [404, 'unknown-artifact'])
    for (const body of [{ text: '   ' }, { text: 42 }, {}, { text: 'x'.repeat(10_001) }]) {
      const rejected = await feedback(ids.v1, body)
      assert.deepEqual([rejected.status, rejected.json.code], [400, 'invalid-feedback'], JSON.stringify(body))
    }
    const badTarget = await feedback(ids.v1, { text: 'x', artifactId: 'not-a-uuid' })
    assert.deepEqual([badTarget.status, badTarget.json.code], [400, 'invalid-artifact-id'])

    // Attach rejections: bad input, unknown revision, another task's revision, no claim.
    for (const [args, code] of [
      [{ revision_id: ids.v1, kind: 'png', title: 'x', content: 'x' }, 'invalid-artifact'],
      [{ revision_id: ids.v1, kind: 'mermaid', title: ' ', content: 'graph TD; A-->B' }, 'invalid-artifact'],
      [{ revision_id: ids.v1, kind: 'mermaid', title: 'two\nlines', content: 'graph TD; A-->B' }, 'invalid-artifact'],
      [{ revision_id: ids.v1, kind: 'mermaid', title: 'Flow', content: '  ' }, 'invalid-artifact'],
      [{ revision_id: 'nope', kind: 'mermaid', title: 'Flow', content: 'graph TD; A-->B' }, 'invalid-revision-id'],
      [{ revision_id: '00000000-0000-4000-8000-000000000000', kind: 'mermaid', title: 'Flow', content: 'graph TD; A-->B' }, 'unknown-revision'],
    ]) {
      assert.match(await host.call('roadmap_attach_artifact', args), new RegExp(`^Error ${code}:`), JSON.stringify(args))
    }
    assert.match(await host.call('roadmap_claim', { task_id: 'M1.2' }, 'other'), /^Claimed M1\.2/)
    const otherRevision = await submit('# Diagrams\n', 'other')
    assert.match(await host.call('roadmap_attach_artifact', { revision_id: ids.v1, kind: 'mermaid', title: 'Flow', content: 'graph TD; A-->B' }, 'other'),
      /^Error not-claim-holder: Revision .* belongs to M1\.1/)
    assert.match(await host.call('roadmap_attach_artifact', { revision_id: otherRevision, kind: 'mermaid', title: 'Flow', content: 'graph TD; A-->B' }, 'nobody'),
      /^Error not-claim-holder:/)
    // A trailing newline on the title is trimmed, not refused; M1.2's artifact stays off M1.1.
    assert.match(await host.call('roadmap_attach_artifact', { revision_id: otherRevision, kind: 'mermaid', title: ' Flow\n', content: 'graph TD; A-->B' }, 'other'),
      /^Attached mermaid artifact [0-9a-f-]{36} "Flow" to revision/)

    // HTTP rejections.
    assert.equal((await host.request(`/projects/${projectId}/artifacts/${ids.artifact}`, { authorized: false })).status, 401)
    assert.equal((await host.request(`/projects/${projectId}/revisions/${ids.v1}/feedback`, { method: 'POST', body: { text: 'x' }, authorized: false })).status, 401)
    const badArtifact = await host.request(`/projects/${projectId}/artifacts/nope`)
    assert.deepEqual([badArtifact.status, badArtifact.json.code], [400, 'invalid-artifact-id'])
    const unknownArtifact = await host.request(`/projects/${projectId}/artifacts/00000000-0000-4000-8000-000000000000`)
    assert.deepEqual([unknownArtifact.status, unknownArtifact.json.code], [404, 'unknown-artifact'])
    assert.equal((await host.request(`/projects/ffffffffffffffff/artifacts/${ids.artifact}`)).json.code, 'unknown-project')
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const response = await host.request(`/projects/${projectId}/artifacts/${ids.artifact}`, { method })
      assert.deepEqual([response.status, response.allow], [405, 'GET'])
    }
    for (const method of ['PUT', 'DELETE']) {
      const response = await host.request(`/projects/${projectId}/revisions/${ids.v1}/feedback`, { method })
      assert.deepEqual([response.status, response.allow], [405, 'GET, POST'])
    }

    // Nothing above changed v1 or v2.
    assert.deepEqual(shown(await list()), expected)
  } finally {
    await host.close()
  }

  if (useDurableStorage) {
    const output = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--read', storageRoot, projectId, ids.artifact],
      { encoding: 'utf8', timeout: 15_000 })
    const reopened = JSON.parse(output)
    assert.notEqual(reopened.pid, process.pid)
    assert.deepEqual(shown(reopened.list), expected)
    assert.equal(reopened.artifact.content, MOCKUP)
  }
}

if (process.argv[2] === '--read') {
  const [, , , storageRoot, projectId, artifactId] = process.argv
  const host = await boot(undefined, storageRoot)
  try {
    const list = (await host.request(`/projects/${projectId}/revisions?taskId=M1.1`)).json
    const artifact = (await host.request(`/projects/${projectId}/artifacts/${artifactId}`)).json
    console.log(JSON.stringify({ pid: process.pid, list, artifact }))
  } finally {
    await host.close()
  }
} else {
  test('an artifact and feedback on v1 stay on v1 after v2 is published, over HTTP', t => scenario(t, false))
  test('artifacts and feedback stay on v1 in a fresh process on the durable DSH domain', {
    skip: !durable && 'Set ROADMAP_REVISIONS_DSH=1 with DSH storage peers available to Node',
  }, t => scenario(t, true))
}
