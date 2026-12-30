// Runs a program for a notifier plugin. Its arguments are a list and never go through a shell.
import { spawn } from 'node:child_process'
import { once } from 'node:events'

export interface ProgramOptions {
  // The whole environment.
  readonly env: Readonly<Record<string, string | undefined>>
  // For its standard input.
  readonly input: string
  readonly limitMs: number
  readonly signal: AbortSignal
}

const wasNotFound = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT'

// Resolves when it ended well. At the limit, and when the signal aborts, it is killed with everything it started. What
// it prints as an error goes to this process's own standard error.
export const runProgram = async (
  [program = '', ...args]: readonly string[],
  { env, input, limitMs, signal }: ProgramOptions,
): Promise<void> => {
  signal.throwIfAborted()
  // A process group of its own, so that everything it starts can be ended with it.
  const child = spawn(program, args, { env, stdio: ['pipe', 'ignore', 'inherit'], detached: true })
  const kill = (): void => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
    } catch {
      // It has already ended.
    }
  }
  let isLate = false
  const timer = setTimeout(() => { isLate = true; kill() }, limitMs)
  signal.addEventListener('abort', kill)
  // It may end without reading its input.
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  try {
    const [code, ended]: (number | string | null)[] = await once(child, 'exit')
    signal.throwIfAborted()
    if (isLate) throw new Error(`${program} was killed, because it did not end within ${limitMs / 1000} s`)
    if (code !== 0) throw new Error(`${program} ${code === null ? `was ended by ${ended}` : `ended with code ${code}`}`)
  } catch (error) {
    throw wasNotFound(error) ? new Error(`${program} was not found`, { cause: error }) : error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', kill)
  }
}
