// Runs the program of an agent for its plugin. It gets no variable but those named here, and a prompt on its standard
// input. It never outlives its plugin, and everything in its process group ends with it. A process that left the group
// is for the caller of the plugin to end: only that one knows how to find it.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { endGroup } from './process-group.js'

const PASSED_ON = ['PATH', 'HOME', 'USER', 'LANG'] as const
// Less than what the host gives a plugin to end.
const GRACE_MS = 2000
const LAST_OUTPUT_MS = 1000
const MOST_KEPT = 16 * 1024 * 1024

export interface AgentProgram {
  readonly command: readonly string[]
  // null: a folder of its own.
  readonly cwd: string | null
  readonly input: string
  readonly limitMs: number
}

export interface Ended {
  readonly isLate: boolean
  // null: it was ended by a signal.
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}

interface Folders {
  readonly temporary: string
  readonly zsh: string
}

const stopping = new AbortController()
let leaders: ReadonlySet<number> = new Set()
let runs: ReadonlySet<Promise<unknown>> = new Set()

// Call this once when the plugin starts. Without it, a plugin that is ended by a signal leaves its program running.
export const endProgramsWithPlugin = (): void => {
  const stop = (): void => {
    if (stopping.signal.aborted) return
    stopping.abort(new Error('the plugin ends'))
    void Promise.allSettled(runs).then(() => process.exit(0))
  }
  // Not only for the first one: without a handler, the second would end the plugin at once, before its program.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, stop)
  // The last chance, such as after an error that nobody caught. Nothing can be waited for here.
  process.once('exit', () => {
    for (const leader of leaders) {
      try {
        process.kill(-leader, 'SIGKILL')
      } catch {
        // It has already ended.
      }
    }
  })
}

// An agent starts the owner's shell, which runs the owner's startup files and exports the tokens in them. zsh can be
// told to look for them in an empty folder. bash cannot, so it is always zsh.
const environment = ({ temporary, zsh }: Folders): Readonly<Record<string, string>> => ({
  ...Object.fromEntries(PASSED_ON.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))),
  SHELL: '/bin/zsh',
  TERM: 'dumb',
  TMPDIR: temporary,
  ZDOTDIR: zsh,
})

const collect = (stream: NodeJS.ReadableStream): (() => string) => {
  let chunks: readonly Buffer[] = []
  let size = 0
  stream.on('data', (chunk: Buffer) => {
    chunks = [...chunks, chunk]
    size += chunk.length
    if (size <= MOST_KEPT * 2) return
    chunks = [Buffer.concat(chunks).subarray(-MOST_KEPT)]
    size = MOST_KEPT
  })
  return () => Buffer.concat(chunks).toString('utf8')
}

const wasNotFound = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT'

const runIn = async ({ command, cwd, input, limitMs }: AgentProgram, folders: Folders, signal: AbortSignal): Promise<Ended> => {
  const [program = '', ...args] = command
  const child = spawn(program, args, { cwd: cwd ?? folders.temporary, env: environment(folders), stdio: 'pipe', detached: true })
  if (child.pid !== undefined) leaders = new Set([...leaders, child.pid])
  const [stdout, stderr] = [collect(child.stdout), collect(child.stderr)]
  const closed = once(child, 'close').catch(() => {})
  const exited = once(child, 'exit') as Promise<[number | null]>
  // It may end without reading its input.
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  const finished = new AbortController()
  const late = wait(limitMs, 'late' as const, { signal: AbortSignal.any([signal, finished.signal]) })
  late.catch(() => {})
  try {
    // Also after a cancel.
    const first = await Promise.race([exited, late]).finally(() => endGroup(child.pid, GRACE_MS))
    // A process that left the group can hold the output open.
    await Promise.race([closed, wait(LAST_OUTPUT_MS)])
    signal.throwIfAborted()
    return { isLate: first === 'late', code: first === 'late' ? null : first[0], stdout: stdout(), stderr: stderr() }
  } catch (error) {
    throw wasNotFound(error) ? new Error(`${program} was not found. Install it, or add its folder to PATH`, { cause: error }) : error
  } finally {
    finished.abort()
    leaders = new Set([...leaders].filter((leader) => leader !== child.pid))
    child.stdout.destroy()
    child.stderr.destroy()
  }
}

const runWithFolders = async (o: AgentProgram, signal: AbortSignal): Promise<Ended> => {
  // A short name, because the path of a socket in it has a limit.
  const own = realpathSync(mkdtempSync(join(tmpdir(), 'bsa-')))
  const folders = { temporary: join(own, 't'), zsh: join(own, 'z') }
  try {
    for (const folder of [folders.temporary, folders.zsh]) mkdirSync(folder)
    return await runIn(o, folders, signal)
  } finally {
    try {
      rmSync(own, { recursive: true, force: true })
    } catch {
      // Something in it is locked. The system clears its temporary folder.
    }
  }
}

// Rejects only if the program could not be run or was cancelled. Look at the result for everything else.
export const runAgentProgram = async (o: AgentProgram, cancel: AbortSignal): Promise<Ended> => {
  const signal = AbortSignal.any([cancel, stopping.signal])
  signal.throwIfAborted()
  // Node would say that the program is missing.
  if (o.cwd !== null && !existsSync(o.cwd)) throw new Error(`there is no folder ${o.cwd}`)
  const run = runWithFolders(o, signal)
  runs = new Set([...runs, run])
  try {
    return await run
  } finally {
    runs = new Set([...runs].filter((other) => other !== run))
  }
}
