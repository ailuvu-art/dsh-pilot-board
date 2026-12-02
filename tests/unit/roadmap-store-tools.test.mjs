// roadmap_export_markdown preview helper (M12.2 §8.2).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { milestoneSection } from '../../src/features/roadmap-store/tools.mjs'

test('milestoneSection: one milestone, ignoring headings inside a fenced block', () => {
  const md = '# Roadmap: T\n\n## M1: One\n```\n## M2: not a heading\n```\n\n### M1.1: A\n- Depends: —\n\n## M2: Two\n\n### M2.1: B\n- Depends: —\n'
  assert.equal(milestoneSection(md, 'M1'), '## M1: One\n```\n## M2: not a heading\n```\n\n### M1.1: A\n- Depends: —\n')
  assert.equal(milestoneSection(md, 'M2'), '## M2: Two\n\n### M2.1: B\n- Depends: —\n')
  assert.equal(milestoneSection(md, 'M3'), null)
})
