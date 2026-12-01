#!/usr/bin/env node
/**
 * Concatenate `client/*.js` in file-name order into `client.js`.
 *
 * `node scripts/build.mjs`          write `client.js`
 * `node scripts/build.mjs --check`  fail when `client.js` is stale
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function buildClient(root = ROOT) {
  const dir = path.join(root, 'client')
  const files = fs.readdirSync(dir).filter(name => name.endsWith('.js')).sort()
  return files.map(file => fs.readFileSync(path.join(dir, file), 'utf8')).join('')
}

export function buildAll(root = ROOT) {
  return new Map([['client.js', buildClient(root)]])
}

export function staleArtifacts(root = ROOT) {
  const stale = []
  for (const [file, content] of buildAll(root)) {
    const target = path.join(root, file)
    const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null
    if (current !== content) stale.push(file)
  }
  return stale
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = staleArtifacts()
    if (stale.length > 0) {
      console.error(`Generated files are stale: ${stale.join(', ')}.\nRun \`npm run build\` and commit the result.`)
      process.exit(1)
    }
    console.log('Generated files are up to date.')
  } else {
    for (const [file, content] of buildAll()) fs.writeFileSync(path.join(ROOT, file), content)
    console.log('Built client.js.')
  }
}
