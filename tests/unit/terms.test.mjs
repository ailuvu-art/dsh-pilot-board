// tests/unit/terms.test.mjs — keeps the old phase/plan terms out of the plugin surface.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const files = [
  'index.mjs', 'client.js', 'cordis.patch.yml', 'README.md', 'SPEC.md', 'CONTRACTS.md',
  'locale/en.json', 'locale/vi.json',
  ...readdirSync(`${root}src`, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath ?? entry.path, entry.name))),
]
const OLD = /phase|(?<!ex)plan|kế hoạch|\bpha\b/i

// `plan` is also an approved immutable revision type, not the old task name.
const REVISION_TERMS = new Map([
  ['src/store.mjs', new Set(['*   Table `revisions` holds immutable spec/plan rows keyed by UUID.'])],
  ['src/domain.mjs', new Set(["type: z.enum(['spec', 'plan']),"])],
  ['src/service.mjs', new Set([
    "* @typedef {{ id: string, projectId: string, taskId: string, type: 'spec'|'plan', author: string, content: string }} Revision",
    "if ((type !== 'spec' && type !== 'plan') || typeof content !== 'string' || content.trim() === '') {",
    "throw new RoadmapError('invalid-revision', 'A revision needs a spec or plan type and nonblank Markdown content.', 400)",
  ])],
])

test('no legacy phase/plan terminology in shipped code, locales, or docs', () => {
  const hits = []
  for (const file of files) {
    readFileSync(`${root}${file}`, 'utf8').split('\n').forEach((line, index) => {
      if (OLD.test(line) && !REVISION_TERMS.get(file)?.has(line.trim())) hits.push(`${file}:${index + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(hits, [])
})

test('package description uses milestone/task', () => {
  const { description } = JSON.parse(readFileSync(`${root}package.json`, 'utf8'))
  assert.doesNotMatch(description, /phase|plan/i)
})
