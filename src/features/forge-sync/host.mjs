/** Live DSH ports and the literal-argv CLI used only for creation. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

async function run(command, args, { cwd, timeoutMs = 60_000 }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/TOKEN|SECRET|PASSWORD|KEY/i.test(key)))
  Object.assign(env, {
    GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PAGER: '', NO_COLOR: '1',
    GLAB_NO_PROMPT: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C',
  })
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true, env,
    })
    return { exitCode: 0, stdout, stderr }
  } catch (error) {
    if (typeof error.code === 'number') return { exitCode: error.code, stdout: error.stdout, stderr: error.stderr }
    // execFile's generated error includes the argv, which can contain the MR body.
    if (error.killed) throw new Error(`${command} did not finish within ${timeoutMs}ms.`)
    throw new Error(`Could not run ${command} (${error.code ?? error.signal ?? 'unknown error'}).`)
  }
}

export function createForgeSyncPorts(ctx, _config) {
  return { forge: () => ctx.get('forge'), forgeSession: () => ctx.get('forgeSession'), session: id => ctx.get('sessions')?.get?.(id), run }
}
