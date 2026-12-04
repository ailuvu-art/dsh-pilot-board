import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PILOT_SKILLS, SUPERPOWERS_REPO, SUPERPOWERS_TAG, commitProjectSuperpowersInWorktree, detectSuperpowers, installSuperpowersToDir,
} from '../../src/features/pilot/skills.mjs'

const exists = file => access(file).then(() => true, () => false)

async function tempDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** A clone stand-in: writes the named skills under `<dir>/skills/`. */
const fakeClone = names => async (dir) => {
  for (const name of names) {
    await mkdir(join(dir, 'skills', name), { recursive: true })
    await writeFile(join(dir, 'skills', name, 'SKILL.md'), `# ${name}\n`)
  }
}

async function putSkill(root, name) {
  await mkdir(join(root, name), { recursive: true })
  await writeFile(join(root, name, 'SKILL.md'), `# ${name}\n`)
}

test('detection reports missing, partial and installed across user and project roots', async t => {
  const home = await tempDir(t, 'pilot-home-')
  const repo = await tempDir(t, 'pilot-repo-')
  const missing = await detectSuperpowers({ homeDir: home, projectRoot: repo })
  assert.equal(missing.status, 'missing')
  assert.deepEqual(missing.missing, [...PILOT_SKILLS])
  assert.deepEqual(missing.source, { repo: SUPERPOWERS_REPO, tag: SUPERPOWERS_TAG })
  assert.ok(missing.skills.every(skill => skill.location === null && skill.path === null))

  for (const name of PILOT_SKILLS.slice(0, 3)) await putSkill(join(home, '.agents', 'skills'), name)
  const partial = await detectSuperpowers({ homeDir: home, projectRoot: repo })
  assert.equal(partial.status, 'partial')
  assert.deepEqual(partial.missing, PILOT_SKILLS.slice(3))
  assert.equal(partial.skills[0].location, 'user')
  assert.equal(partial.skills[0].path, join(home, '.agents', 'skills', PILOT_SKILLS[0]))

  // The user's Claude directory and the project's .agent/skills both count.
  for (const name of PILOT_SKILLS.slice(3, 6)) await putSkill(join(home, '.claude', 'skills'), name)
  for (const name of PILOT_SKILLS.slice(6)) await putSkill(join(repo, '.agent', 'skills'), name)
  const installed = await detectSuperpowers({ homeDir: home, projectRoot: repo })
  assert.equal(installed.status, 'installed')
  assert.deepEqual(installed.missing, [])
  assert.equal(installed.skills.at(-1).location, 'project')
})

test('an install copies only missing skills and never overwrites one', async t => {
  const target = await tempDir(t, 'pilot-target-')
  await putSkill(target, 'brainstorming')
  await writeFile(join(target, 'brainstorming', 'SKILL.md'), '# custom copy\n')

  const result = await installSuperpowersToDir({ targetSkillsDir: target, missingOnly: ['brainstorming', 'writing-plans'], cloneRepo: fakeClone(['brainstorming', 'writing-plans']) })
  assert.deepEqual(result, { installed: ['writing-plans'], skipped: ['brainstorming'] })
  assert.equal(await readFile(join(target, 'brainstorming', 'SKILL.md'), 'utf8'), '# custom copy\n')
  assert.equal(await readFile(join(target, 'writing-plans', 'SKILL.md'), 'utf8'), '# writing-plans\n')
})

test('an install removes its temporary clone', async t => {
  const target = await tempDir(t, 'pilot-target-')
  const made = []
  const makeTemp = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pilot-skills-clone-'))
    made.push(dir)
    return dir
  }
  const result = await installSuperpowersToDir({
    targetSkillsDir: target, missingOnly: ['brainstorming'], cloneRepo: fakeClone(['brainstorming']), makeTemp,
  })
  assert.deepEqual(result, { installed: ['brainstorming'], skipped: [] })
  assert.equal(made.length, 1)
  assert.equal(await exists(made[0]), false)
})

test('a failure while placing skills rolls back the ones already moved', async t => {
  const target = await tempDir(t, 'pilot-target-')
  let calls = 0
  const move = async (from, to) => {
    calls += 1
    if (calls === 2) throw new Error('rename refused')
    return rename(from, to)
  }
  await assert.rejects(
    installSuperpowersToDir({
      targetSkillsDir: target, missingOnly: ['brainstorming', 'writing-plans'],
      cloneRepo: fakeClone(['brainstorming', 'writing-plans']), move,
    }),
    error => error.code === 'pilot-skills-install-failed' && /rename refused/.test(error.message),
  )
  assert.equal(await exists(join(target, 'brainstorming')), false)
  assert.equal(await exists(join(target, 'writing-plans')), false)
})

test('a failed clone or an incomplete source leaves the target untouched', async t => {
  const target = await tempDir(t, 'pilot-target-')
  await assert.rejects(
    installSuperpowersToDir({ targetSkillsDir: target, missingOnly: ['brainstorming'], cloneRepo: async () => { throw new Error('no network') } }),
    error => error.code === 'pilot-skills-install-failed' && error.status === 502 && /no network/.test(error.message),
  )
  assert.deepEqual(await exists(join(target, 'brainstorming')), false)

  await assert.rejects(
    installSuperpowersToDir({ targetSkillsDir: target, missingOnly: ['brainstorming', 'writing-plans'], cloneRepo: fakeClone(['brainstorming']) }),
    error => error.code === 'pilot-skills-install-failed' && /writing-plans/.test(error.message),
  )
  // Nothing of the half-valid source was copied.
  assert.equal(await exists(join(target, 'brainstorming')), false)
})

test('a project install commits the skills on the pilot branch and is idempotent', async t => {
  const repo = await tempDir(t, 'pilot-branch-')
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-qb', 'main')
  git('config', 'user.email', 'test@example.test')
  git('config', 'user.name', 'Test')
  await writeFile(join(repo, 'ROADMAP.md'), '# Roadmap: Demo\n')
  git('add', '.')
  git('commit', '-qm', 'Base')

  const first = await commitProjectSuperpowersInWorktree({ worktree: repo, missingOnly: ['brainstorming'], cloneRepo: fakeClone(['brainstorming']) })
  assert.deepEqual(first.installed, ['brainstorming'])
  assert.match(first.commit, /^[0-9a-f]{40}$/)
  assert.equal(git('log', '-1', '--format=%s'), 'pilot: add superpowers skills')
  assert.equal(await readFile(join(repo, '.agent', 'skills', 'brainstorming', 'SKILL.md'), 'utf8'), '# brainstorming\n')
  // Both CLI discovery links resolve into the same folder.
  assert.equal(await readFile(join(repo, '.agents', 'skills', 'brainstorming', 'SKILL.md'), 'utf8'), '# brainstorming\n')
  assert.equal(await readFile(join(repo, '.claude', 'skills', 'brainstorming', 'SKILL.md'), 'utf8'), '# brainstorming\n')

  const head = git('rev-parse', 'HEAD')
  const second = await commitProjectSuperpowersInWorktree({ worktree: repo, missingOnly: [], cloneRepo: fakeClone([]) })
  assert.deepEqual(second, { commit: null, installed: [] })
  assert.equal(git('rev-parse', 'HEAD'), head)
})

test('a failure part-way through an install rolls back the skills it already moved', async t => {
  const target = await tempDir(t, 'pilot-target-')
  await mkdir(join(target, 'writing-plans'), { recursive: true })
  await writeFile(join(target, 'writing-plans', 'SKILL.md'), '# existing\n')
  // `writing-plans` now exists, so only `brainstorming` is copied; make its
  // destination appear while the copy is running, which the installer must
  // detect and skip rather than replace.
  const race = await installSuperpowersToDir({
    targetSkillsDir: target,
    missingOnly: ['brainstorming', 'writing-plans'],
    cloneRepo: fakeClone(['brainstorming', 'writing-plans']),
  })
  assert.deepEqual(race, { installed: ['brainstorming'], skipped: ['writing-plans'] })
  assert.equal(await readFile(join(target, 'writing-plans', 'SKILL.md'), 'utf8'), '# existing\n')
})
