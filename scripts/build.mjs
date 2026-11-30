#!/usr/bin/env node
/**
 * Build the generated artifacts from their sources (ARCHITECTURE.md "Generated files").
 *
 *   locale/src/<lang>/*.json  →  locale/<lang>.json   (one namespace, `meta` first)
 *   client/*.js + locales     →  client.js            (fragments in file-name order;
 *                                                      the copy is inlined at the
 *                                                      `@build:dictionaries` marker)
 *
 * `node scripts/build.mjs`          write the artifacts
 * `node scripts/build.mjs --check`  fail when a committed artifact is stale
 *
 * No dependencies and no transpiling: client.js is the exact concatenation of
 * its fragments, so a merge that is clean in the fragments is clean in client.js
 * too, and the build reproduces it byte for byte.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const LANGS = Object.freeze(['en', 'vi'])
const LABELS = Object.freeze({ en: 'English', vi: 'Vietnamese' })
const MARKER = /^ *\/\* @build:dictionaries\b.*\*\/\n/m

/** Sorted `.json` / `.js` file names of a directory. @param {string} dir @param {string} ext */
function listed(dir, ext) {
  return fs.readdirSync(dir).filter(name => name.endsWith(ext)).sort()
}

/**
 * Merge one language's fragments. A key defined twice is an error, so two
 * features can never silently overwrite each other's copy.
 * @param {string} lang @param {string} [root]
 * @returns {Record<string, unknown>} `meta` first, then every key in fragment order
 */
export function buildLocale(lang, root = ROOT) {
  const dir = path.join(root, 'locale', 'src', lang)
  /** @type {Record<string, unknown>} */
  const merged = {}
  /** @type {Map<string, string>} */
  const owner = new Map()
  const files = listed(dir, '.json')
  // `_meta.json` sorts first; keep it there explicitly in case a name sorts before it.
  files.sort((a, b) => (a === '_meta.json' ? -1 : b === '_meta.json' ? 1 : 0))
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8')
    // JSON.parse keeps the last of two equal keys silently; refuse them instead.
    const keys = [...text.matchAll(/^ {2}("(?:[^"\\]|\\.)*")\s*:/gm)].map(match => JSON.parse(match[1]))
    const twice = keys.find((key, index) => keys.indexOf(key) !== index)
    if (twice !== undefined) throw new Error(`locale/src/${lang}/${file}: key "${twice}" appears twice`)
    const fragment = JSON.parse(text)
    for (const [key, value] of Object.entries(fragment)) {
      if (owner.has(key)) throw new Error(`locale/src/${lang}: key "${key}" is defined in both ${owner.get(key)} and ${file}`)
      owner.set(key, file)
      merged[key] = value
    }
  }
  return merged
}

/** One dictionary function, in the client's indentation. @param {string} lang @param {string} label @param {Record<string, unknown>} dict */
function dictFunction(lang, label, dict) {
  const body = Object.entries(dict).map(([key, value]) => `        ${JSON.stringify(key)}: ${JSON.stringify(value)},`).join('\n')
  return [
    `    /** ${label} copy: the \`roadmapBoard\` namespace (generated from locale/src/${lang}/*.json; edit those, then npm run build). */`,
    `    function ${lang}Dict() {`,
    '      return {',
    body,
    '      }',
    '    }',
    '',
  ].join('\n')
}

/**
 * The client bundle: every fragment of `client/` in file-name order, with the
 * dictionaries generated at the marker.
 * @param {Record<string, Record<string, unknown>>} locales @param {string} [root]
 */
export function buildClient(locales, root = ROOT) {
  const dir = path.join(root, 'client')
  const source = listed(dir, '.js').map(file => fs.readFileSync(path.join(dir, file), 'utf8')).join('')
  if (!MARKER.test(source)) throw new Error('client/: no @build:dictionaries marker')
  const dictionaries = LANGS.map((lang) => {
    const { meta: _meta, ...copy } = locales[lang]
    return dictFunction(lang, LABELS[lang] ?? lang, copy)
  }).join('\n')
  return source.replace(MARKER, () => dictionaries)
}

/** Every artifact path (relative to the root) with its built content. @param {string} [root] */
export function buildAll(root = ROOT) {
  /** @type {Record<string, Record<string, unknown>>} */
  const locales = {}
  /** @type {Map<string, string>} */
  const out = new Map()
  for (const lang of LANGS) {
    locales[lang] = buildLocale(lang, root)
    out.set(`locale/${lang}.json`, `${JSON.stringify(locales[lang], null, 2)}\n`)
  }
  out.set('client.js', buildClient(locales, root))
  return out
}

/** Artifacts whose committed content differs from a fresh build. @param {string} [root] */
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
      console.error(`Generated files are stale: ${stale.join(', ')}.\nRun \`npm run build\` and commit the result (never edit them by hand).`)
      process.exit(1)
    }
    console.log('Generated files are up to date.')
  } else {
    for (const [file, content] of buildAll()) fs.writeFileSync(path.join(ROOT, file), content)
    console.log('Built client.js and locale/*.json.')
  }
}
