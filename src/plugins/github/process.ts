// Runs `gh`, `git` and the workflow's script. Arguments are a list and never go through a shell.
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'

export type Environment = Readonly<Record<string, string | undefined>>

// Hooks are code of the PR, and would run outside the sandbox. So would a file watcher that the clone names.
const GIT_CONFIG = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
] as const

export const gitEnvironment = (env: Environment): Environment => ({
  ...env,
  // Nobody is there to answer.
  GIT_TERMINAL_PROMPT: '0',
  GIT_EDITOR: 'true',
  GIT_CONFIG_COUNT: String(GIT_CONFIG.length),
  ...Object.fromEntries(
    GIT_CONFIG.flatMap(([key, value], i) => [
      [`GIT_CONFIG_KEY_${i}`, key],
      [`GIT_CONFIG_VALUE_${i}`, value],
    ]),
  ),
})

export interface RunOptions {
  readonly env: Environment
  readonly signal: AbortSignal
  readonly cwd?: string
  readonly input?: string
  // An open file that takes the output. `stdout` is then empty.
  readonly outputTo?: number
}

export interface Ran {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

// The process and everything below it. A script that is ended would leave its `git push` running.
const familyOf = async (pid: number): Promise<readonly number[]> => {
  const { stdout } = await promisify(execFile)('ps', ['-A', '-o', 'pid=,ppid='])
  const rows = stdout.split('\n').map((line) => line.trim().split(/\s+/).map(Number))
  const below = (parent: number): readonly number[] =>
    rows.flatMap(([child, itsParent]) =>
      child !== undefined && itsParent === parent ? [child, ...below(child)] : [],
    )
  return [pid, ...below(pid)]
}

const end = (pid: number): void => {
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    // It has already ended.
  }
}

const endFamily = async (pid: number): Promise<void> => {
  const family = await familyOf(pid).catch(() => [pid])
  family.forEach(end)
}

const collect = (stream: NodeJS.ReadableStream | null): (() => string) => {
  let chunks: readonly Buffer[] = []
  stream?.on('data', (chunk: Buffer) => {
    chunks = [...chunks, chunk]
  })
  return () => Buffer.concat(chunks).toString('utf8')
}

// Rejects only if the program could not be run or was cancelled. Look at `code` for everything else.
export const run = async (command: string, args: readonly string[], options: RunOptions): Promise<Ran> => {
  const { cwd, env, signal, input, outputTo } = options
  signal.throwIfAborted()
  // Node would say that the program is missing.
  if (cwd !== undefined && !existsSync(cwd)) throw new Error(`there is no folder ${cwd}`)
  const child = spawn(command, args, { cwd, env, stdio: ['pipe', outputTo ?? 'pipe', 'pipe'] })
  const stdout = collect(child.stdout)
  const stderr = collect(child.stderr)
  const cancel = () => {
    if (child.pid !== undefined) void endFamily(child.pid)
  }
  signal.addEventListener('abort', cancel)
  // The program may end without reading its input.
  child.stdin?.on('error', () => {})
  child.stdin?.end(input ?? '')
  try {
    const [code]: (number | null)[] = await once(child, 'close')
    signal.throwIfAborted()
    return { code: code ?? 1, stdout: stdout(), stderr: stderr() }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      throw new Error(`${command} was not found. Install it, or add its folder to PATH`)
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
