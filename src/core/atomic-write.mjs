/**
 * Atomic file writes (docs/features/roadmap-store.md §1.3): write a temporary
 * file in the target directory, then rename it over the target, so a reader
 * never sees a half-written file. Shared by roadmap export and agent files.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

/** @param {string} dir @param {string} fileName @param {string} text */
export async function atomicWrite(dir, fileName, text) {
  const temp = path.join(dir, `.${fileName}.${randomBytes(6).toString('hex')}.tmp`)
  await fs.writeFile(temp, text, { flag: 'wx' })
  try {
    await fs.rename(temp, path.join(dir, fileName))
  } catch (error) {
    await fs.rm(temp, { force: true })
    throw error
  }
}

/** @param {string} file absolute path @param {string} text */
export function atomicWriteFile(file, text) {
  return atomicWrite(path.dirname(file), path.basename(file), text)
}
