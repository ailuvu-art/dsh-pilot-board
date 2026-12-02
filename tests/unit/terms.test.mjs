// tests/unit/terms.test.mjs — keeps the old phase/plan terms out of the plugin surface.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const files = [
  'index.mjs', 'client.js', 'cordis.patch.yml', 'README.md', 'SPEC.md', 'CONTRACTS.md',
  ...readdirSync(`${root}src`, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath ?? entry.path, entry.name))),
]
const OLD = /phase|(?<!ex)plan|kế hoạch|\bpha\b/i
// The filesystem's approved planLinks identifier computes a read-only preview.
const LINK_PREVIEW_IDENTIFIER = /\bplanLinks\b/g
const LINK_PREVIEW_FILES = new Set(['src/features/agents/directory.mjs', 'src/features/agents/service.mjs', 'src/features/agents/sync.mjs'])

// `plan` is also an approved immutable revision type, not the old task name.
// The board's revision copy (M3.3) names that type: any `revision.*` copy key line.
const REVISION_COPY = /^["']revision\.[\w.-]+["']: /
// Pilots have a separate state machine (its step is named `phase`) and approve
// immutable spec/plan revisions. Their own naming is exempt, narrowly: the pilot
// feature's files, the board copy keyed `pilot.*`, the two project-config lines
// that read it, and the one README link to the feature doc.
const PILOT_COPY = /^["'](?:pilot\.|error\.(?:pilot-|milestone-piloted|unknown-pilot))[\w.-]*["']: /
// `client.js` is the scanned artifact, so the fragment is recognised by its
// vocabulary: no legacy line mentions a pilot.
const PILOT_LINE = /\bpilot\b|Pilot[A-Z]|pilot[A-Z]|PILOT_[A-Z]|pilotConfig/
const PILOT_CONFIG_FILES = new Set(['src/domain.mjs', 'src/core/view.mjs'])

const REVISION_TERMS = new Map([
  ['client.js', new Set([
    "const REVISION_TYPES = ['spec', 'plan']",
    // DSH's native `conversation.content` factory prop (embedded task chat), not board copy.
    "const props = { variant: 'embedded', phase: mode, hero }",
  ])],
  ['src/core/store.mjs', new Set(['*   Table `revisions` holds immutable spec/plan rows keyed by UUID.'])],
  ['src/domain.mjs', new Set(["type: z.enum(['spec', 'plan']),"])],
  ['src/core/service.mjs', new Set([
    "* @typedef {{ id: string, projectId: string, taskId: string, type: 'spec'|'plan', author: string, content: string }} Revision",
  ])],
  ['src/features/revisions/service.mjs', new Set([
    "if ((type !== 'spec' && type !== 'plan') || typeof content !== 'string' || content.trim() === '') {",
    "const REVISION_TYPES = Object.freeze(['spec', 'plan'])",
    "throw new RoadmapError('invalid-revision', 'A revision needs a spec or plan type and nonblank Markdown content.', 400)",
  ])],
  ['README.md', new Set([
    '| `roadmap_submit_revision(type, content)` | Store an immutable `spec` or `plan` revision on the task this session holds in progress; returns its ID and read route, never the content |',
  ])],
  ['SPEC.md', new Set([
    '| `roadmap_submit_revision` | `type` (`spec`\\|`plan`), `content` | New revision ID, type, task, author, content length and its read route; never the content |',
  ])],
  ['src/features/revisions/tools.mjs', new Set([
    "'Submit an immutable spec or plan revision for the task this session holds in progress. Each call stores a new revision with its own ID; '",
    "type: { type: 'string', enum: ['spec', 'plan'], description: 'Revision type.' },",
  ])],
])

test('no legacy phase/plan terminology in shipped code or docs', () => {
  const hits = []
  for (const file of files) {
    if (file.startsWith('src/features/pilot/')) continue
    readFileSync(`${root}${file}`, 'utf8').split('\n').forEach((line, index) => {
      if (PILOT_CONFIG_FILES.has(file) && /^pilotConfig: /.test(line.trim())) return
      if (file === 'client.js' && PILOT_COPY.test(line.trim())) return
      const checked = LINK_PREVIEW_FILES.has(file) ? line.replace(LINK_PREVIEW_IDENTIFIER, '') : line
      if (PILOT_COPY.test(line.trim()) || PILOT_LINE.test(line)) return
      if (file === 'README.md' && /pilot\.md/.test(line)) return
      if (OLD.test(checked) && !REVISION_TERMS.get(file)?.has(line.trim()) && !REVISION_COPY.test(line.trim())) hits.push(`${file}:${index + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(hits, [])
})

test('package description uses milestone/task', () => {
  const { description } = JSON.parse(readFileSync(`${root}package.json`, 'utf8'))
  assert.doesNotMatch(description, /phase|plan/i)
})
