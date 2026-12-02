/**
 * The roadmap source of a project seen for the first time (M13.1;
 * docs/features/onboarding.md). A repository with no roadmap file anywhere it
 * could be read from — an unborn branch right after `git init`, or a base
 * branch with commits but no ROADMAP.md — starts on a blank stored ('db')
 * roadmap. A file on the base branch keeps 'git'. When the configured base
 * branch does not exist, the checked-out branch decides: a ROADMAP.md there
 * keeps 'git' (the board shows `roadmap-missing`, pointing at the base-branch
 * setting) instead of hiding the file behind a blank board. A git failure
 * keeps the historical 'git' default.
 */

/**
 * @param {{ readBaseFile?: Function, baseHead?: Function, currentBranch?: Function }} git
 * @param {{ commonDir: string, baseBranch: string, roadmapPath: string, gitOptions?: object, logger?: { warn?: Function } }} args
 * @returns {Promise<'git'|'db'>}
 */
export async function firstSightSource(git, { commonDir, baseBranch, roadmapPath, gitOptions, logger }) {
  const hasFile = async branch => (await git.readBaseFile(commonDir, branch, roadmapPath, gitOptions)) != null
  try {
    if (await hasFile(baseBranch)) return 'git'
    if ((await git.baseHead(commonDir, baseBranch, gitOptions)) !== null) return 'db'
    // The base branch has no commit: unborn, or the repository works on another branch.
    const head = await git.currentBranch(commonDir, gitOptions)
    if (head.startsWith('HEAD@')) return 'git' // detached: no branch to judge by
    return head === baseBranch || !(await hasFile(head)) ? 'db' : 'git'
  } catch (error) {
    logger?.warn?.(`roadmap-board: cannot read ${roadmapPath} on ${baseBranch} for a new project; keeping git mode: ${String(error?.message ?? error)}`)
    return 'git'
  }
}
