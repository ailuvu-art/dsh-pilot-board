/**
 * The roadmap source of a project seen for the first time (M13.1;
 * docs/features/onboarding.md). A repository whose base branch has no roadmap
 * file — an unborn branch right after `git init`, a missing branch, or commits
 * without ROADMAP.md — starts on a blank stored ('db') roadmap. A repository
 * with the file stays on 'git'. A git failure keeps the historical 'git'
 * default, so a flaky read never moves a project off its file.
 */

/**
 * @param {{ readBaseFile?: Function }} git
 * @param {{ commonDir: string, baseBranch: string, roadmapPath: string, gitOptions?: object, logger?: { warn?: Function } }} args
 * @returns {Promise<'git'|'db'>}
 */
export async function firstSightSource(git, { commonDir, baseBranch, roadmapPath, gitOptions, logger }) {
  try {
    const file = await git.readBaseFile(commonDir, baseBranch, roadmapPath, gitOptions)
    return file === null || file === undefined ? 'db' : 'git'
  } catch (error) {
    logger?.warn?.(`roadmap-board: cannot read ${roadmapPath} on ${baseBranch} for a new project; keeping git mode: ${String(error?.message ?? error)}`)
    return 'git'
  }
}
