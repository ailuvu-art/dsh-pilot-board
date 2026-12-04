/**
 * Superpowers skills for pilots (spec 2026-12-02-milestone-pilot §6).
 *
 * Detection looks at the user's own copies first, then the project's
 * `.agent/skills` (which the M7 links expose as `.agents/skills` and
 * `.claude/skills`). An install is always explicit: the pinned source is
 * cloned into a temporary directory, validated there, and only then copied
 * into place. Nothing is downloaded by a read, an existing skill folder is
 * never overwritten, and a failure leaves the target untouched.
 *
 * @module features/pilot/skills
 */
import { execFile } from 'node:child_process'
import { access, cp, mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { promisify } from 'node:util'

import { RoadmapError } from '../../core/errors.mjs'
import { fail } from './errors.mjs'

const execFileAsync = promisify(execFile)

/** The upstream source, pinned so an install is reproducible. */
export const SUPERPOWERS_REPO = 'https://github.com/obra/superpowers.git'
export const SUPERPOWERS_TAG = 'v4.3.1'

/** The skills a pilot names in its step instructions. */
export const PILOT_SKILLS = Object.freeze([
  'brainstorming',
  'writing-plans',
  'subagent-driven-development',
  'test-driven-development',
  'requesting-code-review',
  'receiving-code-review',
  'verification-before-completion',
  'using-git-worktrees',
])

/** Where a skill may live: the user's own copies, then the project's. */
export function skillRoots({ homeDir = homedir(), projectRoot = null } = {}) {
  return [
    { location: 'user', dir: join(homeDir, '.agents', 'skills') },
    { location: 'user', dir: join(homeDir, '.claude', 'skills') },
    ...(projectRoot === null ? [] : [{ location: 'project', dir: join(projectRoot, '.agent', 'skills') }]),
  ]
}

const defaultExists = async file => access(file).then(() => true, () => false)

/**
 * Where each pilot skill lives, and what a pilot would still miss.
 * @param {{ homeDir?: string, projectRoot?: string|null, exists?: (file: string) => Promise<boolean> }} [options]
 * @returns {Promise<{ status: 'installed'|'partial'|'missing', skills: { name: string, location: 'user'|'project'|null, path: string|null }[], missing: string[], source: { repo: string, tag: string } }>}
 */
export async function detectSuperpowers({ homeDir = homedir(), projectRoot = null, exists = defaultExists } = {}) {
  const roots = skillRoots({ homeDir, projectRoot })
  const skills = []
  for (const name of PILOT_SKILLS) {
    let found = null
    for (const root of roots) {
      const path = join(root.dir, name)
      if (await exists(join(path, 'SKILL.md'))) {
        found = { location: root.location, path }
        break
      }
    }
    skills.push({ name, location: found?.location ?? null, path: found?.path ?? null })
  }
  const missing = skills.filter(skill => skill.location === null).map(skill => skill.name)
  const status = missing.length === 0 ? 'installed' : missing.length === PILOT_SKILLS.length ? 'missing' : 'partial'
  return { status, skills, missing, source: { repo: SUPERPOWERS_REPO, tag: SUPERPOWERS_TAG } }
}

/** Clone the pinned source into an empty directory (argv only, no shell, no prompt). */
async function defaultCloneRepo(dir) {
  await execFileAsync('git', ['clone', '--depth', '1', '--branch', SUPERPOWERS_TAG, SUPERPOWERS_REPO, dir], {
    timeout: 120_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', LC_ALL: 'C' },
  })
}

/**
 * Copy the missing skills out of a clone into `targetSkillsDir`.
 *
 * The clone is validated in full before anything is copied, the copies are
 * staged beside the target and renamed into place in one step per skill, and
 * the temporary clone is always removed. A skill folder that already exists is
 * reported under `skipped` and never touched.
 * @param {{ targetSkillsDir: string, missingOnly?: string[], cloneRepo?: (dir: string) => Promise<void>, exists?: (file: string) => Promise<boolean>, makeTemp?: () => Promise<string>, move?: (from: string, to: string) => Promise<void> }} options
 * @returns {Promise<{ installed: string[], skipped: string[] }>}
 */
export async function installSuperpowersToDir({
  targetSkillsDir,
  missingOnly = PILOT_SKILLS,
  cloneRepo = defaultCloneRepo,
  exists = defaultExists,
  makeTemp = () => mkdtemp(join(tmpdir(), 'pilot-skills-')),
  move = rename,
} = {}) {
  const wanted = [...new Set(missingOnly)].filter(name => PILOT_SKILLS.includes(name))
  if (wanted.length === 0) return { installed: [], skipped: [] }
  let source = null
  try {
    source = await makeTemp()
    await cloneRepo(source)
    // Validate every requested skill before copying any of them.
    for (const name of wanted) {
      if (!(await exists(join(source, 'skills', name, 'SKILL.md')))) throw new Error(`the pinned source has no skills/${name}/SKILL.md`)
    }
    await mkdir(targetSkillsDir, { recursive: true })
    /** @type {string[]} */ const installed = []
    /** @type {string[]} */ const skipped = []
    for (const name of wanted) {
      if (await exists(join(targetSkillsDir, name))) skipped.push(name)
      else installed.push(name)
    }
    if (installed.length > 0) {
      const staging = await mkdtemp(join(dirname(targetSkillsDir), '.pilot-skills-'))
      /** @type {string[]} */ const placed = []
      try {
        for (const name of installed) await cp(join(source, 'skills', name), join(staging, name), { recursive: true })
        for (const name of installed) {
          const destination = join(targetSkillsDir, name)
          // A folder that appeared since the check wins: never replace it.
          if (await exists(destination)) {
            skipped.push(name)
            continue
          }
          await move(join(staging, name), destination)
          placed.push(name)
        }
      } catch (error) {
        // All or nothing: undo the skills this call already moved into place.
        for (const name of placed) await rm(join(targetSkillsDir, name), { recursive: true, force: true }).catch(() => {})
        throw error
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => {})
      }
      for (const name of skipped) {
        const at = installed.indexOf(name)
        if (at >= 0) installed.splice(at, 1)
      }
    }
    return { installed, skipped }
  } catch (error) {
    if (error instanceof RoadmapError) throw error
    throw fail('pilot-skills-install-failed', `Superpowers could not be installed: ${String(error?.message ?? error)}`)
  } finally {
    if (source !== null) await rm(source, { recursive: true, force: true }).catch(() => {})
  }
}

/** Install the missing skills for this user, under `~/.agents/skills`. */
export function installSuperpowersForUser({ missing = [], homeDir = homedir(), cloneRepo } = {}) {
  return installSuperpowersToDir({ targetSkillsDir: join(homeDir, '.agents', 'skills'), missingOnly: missing, cloneRepo })
}

/** `git -C <dir> …`, argv only. */
async function defaultExecGit(dir, args) {
  const { stdout } = await execFileAsync('git', ['-C', dir, ...args], {
    timeout: 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
  })
  return stdout
}

/**
 * Install queued skills into a pilot worktree and commit them on the pilot
 * branch, so the main checkout stays clean and the skills are reviewed and
 * merged with the milestone (spec §6).
 * @param {{ worktree: string, missingOnly?: string[], cloneRepo?: (dir: string) => Promise<void>, execGit?: (dir: string, args: string[]) => Promise<string>, exists?: (file: string) => Promise<boolean> }} options
 * @returns {Promise<{ commit: string|null, installed: string[] }>}
 */
export async function commitProjectSuperpowersInWorktree({ worktree, missingOnly = [], cloneRepo = defaultCloneRepo, execGit = defaultExecGit, exists = defaultExists } = {}) {
  const root = await realpath(worktree)
  const targetSkillsDir = join(worktree, '.agent', 'skills')
  await mkdir(targetSkillsDir, { recursive: true })
  // A `.agent` that is already a link could point outside the worktree; the
  // skills must land inside the branch being reviewed.
  const resolved = await realpath(targetSkillsDir)
  if (resolved !== root && !resolved.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) {
    throw fail('pilot-skills-install-failed', `${targetSkillsDir} resolves outside ${worktree}; nothing was installed.`)
  }
  const { installed } = await installSuperpowersToDir({ targetSkillsDir, missingOnly, cloneRepo, exists })
  if (installed.length === 0) return { commit: null, installed }
  // The M7 links are created only once the skills are actually there, so a
  // failed install leaves the pilot branch untouched.
  for (const [link, target] of [['.agents/skills', '../.agent/skills'], ['.claude/skills', '../.agent/skills']]) {
    const path = join(worktree, link)
    if (await exists(path)) continue
    await mkdir(dirname(path), { recursive: true })
    await symlink(target, path)
  }
  const paths = []
  for (const path of ['.agent/skills', '.agents/skills', '.claude/skills']) if (await exists(join(worktree, path))) paths.push(path)
  await execGit(worktree, ['add', '-f', '--', ...paths])
  await execGit(worktree, ['-c', 'user.name=roadmap-board', '-c', 'user.email=board@localhost', 'commit', '-q', '-m', 'pilot: add superpowers skills'])
  const head = (await execGit(worktree, ['rev-parse', 'HEAD'])).trim()
  return { commit: head, installed }
}
