// Runs git in a PR's worktree. The files there are the work of others, so git must run nothing of theirs: no hook and
// no file watcher.
import { execFile, execFileSync } from 'node:child_process'

const SAFE_CONFIG = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
] as const

// They would send git to another repository, or give a commit another author than the owner.
const NOT_PASSED_ON =
  /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX|CEILING_DIRECTORIES|CONFIG|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+|AUTHOR_\w+|COMMITTER_\w+|EXTERNAL_DIFF)$/

const LIMIT_MS = 5 * 60_000
const MOST_OUTPUT = 256 * 1024 * 1024

const environment = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !NOT_PASSED_ON.test(name))),
  // Nobody is there to answer.
  GIT_TERMINAL_PROMPT: '0',
  GIT_EDITOR: 'true',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_CONFIG_COUNT: String(SAFE_CONFIG.length),
  ...Object.fromEntries(SAFE_CONFIG.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])),
})

const options = (cwd: string) =>
  ({ cwd, env: environment(), encoding: 'utf8', maxBuffer: MOST_OUTPUT, timeout: LIMIT_MS }) as const

export interface GitResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

// Rejects only if git could not be run, or did not end. Look at `code` for everything else.
export const tryGit = (cwd: string, args: readonly string[], input = ''): Promise<GitResult> =>
  new Promise((resolve, reject) => {
    const child = execFile('git', args, options(cwd), (error, stdout, stderr) => {
      if (error === null) return resolve({ code: 0, stdout, stderr })
      if (typeof error.code === 'number') return resolve({ code: error.code, stdout, stderr })
      reject(new Error(`git ${args[0]} did not end well: ${error.message}`, { cause: error }))
    })
    // It may end without reading its input.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })

export const git = async (cwd: string, args: readonly string[], input = ''): Promise<string> => {
  const { code, stdout, stderr } = await tryGit(cwd, args, input)
  if (code !== 0) throw new Error(`git ${args[0]} failed with code ${code}: ${stderr.trim() || stdout.trim()}`)
  return stdout
}

// For a caller that cannot wait. `accepts`: the exit codes that are no error.
export const gitNow = (cwd: string, args: readonly string[], input = '', accepts: readonly number[] = [0]): string => {
  try {
    return execFileSync('git', args, { ...options(cwd), input, stdio: ['pipe', 'pipe', 'pipe'] })
  } catch (error) {
    if (error instanceof Error && 'status' in error && 'stdout' in error && accepts.includes(Number(error.status ?? NaN))) return String(error.stdout)
    throw error
  }
}
