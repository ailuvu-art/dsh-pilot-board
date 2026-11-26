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

test('no phase/plan term in shipped code, locales, or docs', () => {
  const hits = []
  for (const file of files) {
    readFileSync(`${root}${file}`, 'utf8').split('\n').forEach((line, index) => {
      if (OLD.test(line)) hits.push(`${file}:${index + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(hits, [])
})

test('package description uses milestone/task', () => {
  const { description } = JSON.parse(readFileSync(`${root}package.json`, 'utf8'))
  assert.doesNotMatch(description, /phase|plan/i)
})
