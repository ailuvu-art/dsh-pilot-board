/**
 * Architecture contract (ARCHITECTURE.md). These tests keep the structure that
 * makes parallel feature branches merge cleanly:
 *  - layers: core never imports features; a feature imports only core and itself,
 *  - the feature registry lists every feature folder once, sorted,
 *  - error codes, routes, and tools are unique across core and features,
 *  - generated files match their sources,
 *  - UI copy is inline English; locale/ holds only en.json plugin metadata,
 *  - no source file grows into a new monolith.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { STATUS_BY_CODE } from '../../src/core/errors.mjs'
import { createApiRouter } from '../../src/api.mjs'
import { createRouter } from '../../src/core/http.mjs'
import { FEATURES } from '../../src/features/index.mjs'
import { staleArtifacts } from '../../scripts/build.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const rel = (file) => path.relative(root, file).split(path.sep).join('/')

/** Every `.mjs` file below `dir`, as repo-relative paths. */
function sources(dir) {
  return fs.readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.mjs'))
    .map(entry => rel(path.join(entry.parentPath ?? entry.path, entry.name)))
}

/**
 * Source with comments blanked and strings kept: a small scanner that knows
 * quotes, template literals and comments, so `/*` inside a string never hides code.
 */
function withoutComments(source) {
  let out = ''
  let i = 0
  while (i < source.length) {
    const char = source[i]
    const next = source[i + 1]
    if (char === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1
    } else if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      const stop = end < 0 ? source.length : end + 2
      out += source.slice(i, stop).replace(/[^\n]/g, ' ')
      i = stop
    } else if (char === '"' || char === "'" || char === '`') {
      let j = i + 1
      while (j < source.length && source[j] !== char) j += source[j] === '\\' ? 2 : 1
      out += source.slice(i, j + 1)
      i = j + 1
    } else {
      out += char
      i += 1
    }
  }
  return out
}

/**
 * Runtime imports of a file (static, side-effect, re-export, and dynamic),
 * resolved to repo-relative paths. JSDoc `import('…')` types in comments do not count.
 */
function runtimeImports(file) {
  const code = withoutComments(fs.readFileSync(path.join(root, file), 'utf8'))
  const found = []
  const patterns = [
    /(?:^|[\s;])(?:import|export)\s[^'"`;]*?\sfrom\s*(['"`])(\.[^'"`]+)\1/gm,
    /(?:^|[\s;])import\s*(['"`])(\.[^'"`]+)\1/gm,
    /\bimport\(\s*(['"`])(\.[^'"`]+)\1\s*\)/g,
  ]
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) found.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), match[2])))
  }
  return found
}

const featureDirs = fs.readdirSync(path.join(root, 'src/features'), { withFileTypes: true })
  .filter(entry => entry.isDirectory()).map(entry => entry.name).sort()

test('core never imports a feature or a composition root', () => {
  const bad = []
  for (const file of sources('src/core')) {
    for (const target of runtimeImports(file)) if (!target.startsWith('src/core/')) bad.push(`${file} → ${target}`)
  }
  assert.deepEqual(bad, [], 'src/core/** may import only src/core/**; move the code into a feature or pass it in through a port')
})

test('a feature imports only core and its own folder', () => {
  const bad = []
  for (const name of featureDirs) {
    for (const file of sources(`src/features/${name}`)) {
      for (const target of runtimeImports(file)) {
        if (!target.startsWith('src/core/') && !target.startsWith(`src/features/${name}/`)) bad.push(`${file} → ${target}`)
      }
    }
  }
  assert.deepEqual(bad, [], 'features talk to each other only through the kernel or the composition roots, never by import')
})

test('the feature registry lists every feature folder exactly once, sorted by id', () => {
  const ids = FEATURES.map(feature => feature.id)
  assert.deepEqual(ids, featureDirs, 'src/features/index.mjs must list each src/features/<id>/index.mjs')
  assert.deepEqual([...ids].sort(), ids, 'keep FEATURES sorted so parallel branches insert on different lines')
  for (const feature of FEATURES) {
    assert.match(feature.id, /^[a-z][a-z0-9-]*$/)
    for (const hook of ['routes', 'tools', 'extendService']) {
      if (hook in feature) assert.equal(typeof feature[hook], 'function', `${feature.id}.${hook}`)
    }
  }
})

test('error codes are unique across core and every feature', () => {
  const owner = new Map(Object.keys(STATUS_BY_CODE).map(code => [code, 'core']))
  for (const feature of FEATURES) {
    for (const [code, status] of Object.entries(feature.errors ?? {})) {
      assert.ok(!owner.has(code), `error code ${code} of ${feature.id} is also defined by ${owner.get(code)}`)
      assert.ok(Number.isInteger(status) && status >= 400 && status < 600, `${feature.id}: ${code} needs an HTTP error status`)
      owner.set(code, feature.id)
    }
  }
})

test('the router refuses a route that repeats or shadows another', () => {
  const handler = () => {}
  assert.throws(() => createRouter().get('/projects/:projectId/models', handler).get('/projects/:id/models', handler), /overlaps/)
  assert.throws(() => createRouter().put('/projects/:projectId/agents/:name', handler).put('/projects/:projectId/agents/links', handler), /overlaps/)
  // Same path, another method, or another shape: fine.
  createRouter().get('/a/:id', handler).post('/a/:id', handler).get('/a/:id/b', handler).get('/a/b/c', handler)
})

test('every route is registered once by core or one feature', () => {
  const router = createApiRouter({ service: {}, streams: {} })
  const keys = router.list().map(({ method, path: route }) => `${method} ${route}`)
  assert.equal(new Set(keys).size, keys.length)
  assert.ok(keys.length > 20)
})

test('generated files match their sources (run `npm run build`)', () => {
  assert.deepEqual(staleArtifacts(), [])
})

test('UI copy is inline English; locale/ holds only en.json plugin metadata', () => {
  assert.deepEqual(fs.readdirSync(path.join(root, 'locale')), ['en.json'], 'locale/ must contain only en.json')
  const locale = JSON.parse(fs.readFileSync(path.join(root, 'locale/en.json'), 'utf8'))
  assert.ok(locale && typeof locale === 'object' && !Array.isArray(locale))
  assert.deepEqual(Object.keys(locale), ['meta'], 'locale/en.json holds only DSH plugin metadata; UI copy lives in client/100-copy.js')
  assert.deepEqual(Object.keys(locale.meta).sort(), ['description', 'title'])
  for (const key of ['title', 'description']) {
    assert.equal(typeof locale.meta[key], 'string', `meta.${key}`)
    assert.ok(locale.meta[key].trim().length > 0, `meta.${key} must be non-empty`)
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.equal(pkg.exports?.['./locale/*.json'], './locale/*.json')
  assert.equal(pkg.exports?.['./package.json'], './package.json')
  assert.ok((pkg.files ?? []).includes('locale/*.json'))
  assert.equal((pkg.dsh?.client?.inject ?? []).includes('@deepseek-ai/dsh-client-locale'), false)
})

/**
 * Size ratchet. A new file stays under the limit; the files listed here
 * predate the rule and may only shrink. Lower a cap when you split a file,
 * never raise one: split the code into a feature or a new module instead.
 */
const LINE_LIMIT = 600
const LEGACY_CAPS = new Map([
  ['src/core/service.mjs', 1239],
  ['client/630-task-chat.js', 774],
  ['src/core/git.mjs', 687],
])

test(`no source file grows past ${LINE_LIMIT} lines (legacy files may only shrink)`, () => {
  const files = [
    'index.mjs',
    ...sources('src'),
    ...fs.readdirSync(path.join(root, 'client')).filter(name => name.endsWith('.js')).map(name => `client/${name}`),
  ]
  const over = []
  for (const file of files) {
    const lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n').length - 1
    const cap = LEGACY_CAPS.get(file) ?? LINE_LIMIT
    if (lines > cap) over.push(`${file}: ${lines} > ${cap}`)
  }
  assert.deepEqual(over, [])
})
