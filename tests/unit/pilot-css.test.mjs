import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const styles = readFileSync(new URL('../../client/500-styles.js', import.meta.url), 'utf8')

test('pilot styles only use design tokens DSH defines', () => {
  // These aliases look plausible but are not in design-platform.css; an invalid
  // var() drops the whole border/colour declaration (M14.5 review, C1).
  for (const token of [
    '--dsw-alias-border-secondary',
    '--dsw-alias-text-primary',
    '--dsw-alias-text-secondary',
    '--dsw-alias-state-error-tertiary',
    '--dsw-alias-bg-l1',
    '--dsw-alias-fill-l1',
  ]) assert.equal(styles.includes(token), false, token)
})

test('the pilot drawer is a full-height side sheet with a visible edge', () => {
  assert.match(styles, /\.rb-kb-pilotwrap\{[^}]*flex:1 1 auto[^}]*align-items:stretch/)
  assert.match(styles, /\.rb-pilot-panel\{[^}]*flex:0 0 372px[^}]*border-left:1px solid var\(--dsw-alias-border-l2\)/)
  assert.match(styles, /\.rb-pilot-panelfoot\{[^}]*position:sticky/)
})

test('a stacked pilot drawer scrolls with a bounded height', () => {
  assert.match(styles, /@media \(max-width:1100px\)\{[^}]*\.rb-kb-pilotwrap\{flex-direction:column;flex-wrap:nowrap;overflow:auto\}/)
  assert.match(styles, /@media \(max-width:1100px\)\{[\s\S]*?\.rb-pilot-panel\{[^}]*max-height:65vh/)
})
