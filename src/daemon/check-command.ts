// Runs the repo's check command. It runs code of the PR, so it gets no login, and can write only in the worktree and in
// the folders for package caches.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { credentialPathsIn } from '../sandbox/credential-paths.js'
import { endJob, JobNotEnded, markJob, type JobMark } from '../sandbox/end-job.js'
import { seatbeltProfile } from '../sandbox/seatbelt.js'
import { unlockFolder } from '../sandbox/unlock-folder.js'
import { redact } from '../shared/redact.js'
import { withoutFileWatcher } from '../shared/git-config.js'
import { endGroup } from '../shared/process-group.js'

const PASSED_ON = ['PATH', 'HOME', 'USER', 'LANG', 'SHELL', 'TERM'] as const
const PREFIX = 'bsc-'
const GRACE_MS = 5000
const LAST_OUTPUT_MS = 1000
// More than is given back, so that a secret is seen whole before the text is cut.
const MOST_KEPT = 256 * 1024
const LONGEST_TAIL = 8000

export interface CheckOptions {
  // The owner's own words from the config, for a shell.
  readonly command: string
  readonly cwd: string
  readonly sandbox: boolean
  // Folders of package caches. A login inside one stays closed.
  readonly extraWritable: readonly string[]
  // What the owner closed besides the known logins.
  readonly closed?: readonly string[]
  readonly limitMs: number
  // Ends it early.
  readonly signal?: AbortSignal
  // Is told the folder of the command before anything runs. With it, `endLostCheck` can end what a crash left behind.
  readonly onFolder?: (folder: string) => void
}

export interface CheckResult {
  readonly passed: boolean
  // The end of what it printed, without secrets.
  readonly tail: string
}

interface Folders {
  readonly temporary: string
  // zsh would read the owner's startup files, and export the owner's tokens again. The command cannot write here.
  readonly zsh: string
  readonly mark: JobMark
}

const environment = ({ temporary, zsh }: Folders): Readonly<Record<string, string>> => withoutFileWatcher({
  ...Object.fromEntries(PASSED_ON.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))),
  TMPDIR: temporary,
  ZDOTDIR: zsh,
})

const commandLine = ({ command, cwd, sandbox, extraWritable, closed = [] }: CheckOptions, { temporary, mark }: Folders): readonly [string, readonly string[]] => {
  const shell = ['/bin/sh', '-c', command] as const
  if (!sandbox) return [shell[0], shell.slice(1)]
  const profile = seatbeltProfile({ writable: [cwd, temporary, ...extraWritable], denyRead: [...credentialPathsIn(homedir()), ...closed, mark.closed] })
  return ['/usr/bin/sandbox-exec', ['-p', profile, ...shell]]
}

const lastLines = (output: string): string => {
  const text = redact(output).trimEnd()
  if (text.length <= LONGEST_TAIL) return text
  const end = text.slice(-LONGEST_TAIL)
  return end.slice(end.indexOf('\n') + 1)
}

const collect = (streams: readonly NodeJS.ReadableStream[]): (() => string) => {
  let kept = Buffer.alloc(0)
  for (const stream of streams)
    stream.on('data', (chunk: Buffer) => { kept = Buffer.concat([kept, chunk]).subarray(-MOST_KEPT) })
  return () => kept.toString('utf8')
}

const aborted = async (signal: AbortSignal, over: AbortSignal): Promise<'cancelled'> => {
  if (!signal.aborted) await once(signal, 'abort', { signal: over }).catch(() => {})
  return 'cancelled'
}

const runIn = async (o: CheckOptions, folders: Folders): Promise<CheckResult> => {
  const [program, args] = commandLine(o, folders)
  // A process group of its own, so that everything it starts can be ended with it.
  const child = spawn(program, args, { cwd: o.cwd, env: environment(folders), stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  const output = collect([child.stdout, child.stderr])
  const closed = once(child, 'close').catch(() => {})
  const exited = once(child, 'exit') as Promise<[number | null]>
  const limit = new AbortController()
  const late = wait(o.limitMs, 'late' as const, { signal: limit.signal })
  late.catch(() => {})
  // Also after a good end: what still runs could change the worktree after it was looked at. A process can leave its
  // group, but not its sandbox. Without a sandbox there is nothing to know it by.
  const endAll = async (): Promise<void> => {
    await endGroup(child.pid, GRACE_MS)
    if (o.sandbox) await endJob(folders.mark)
  }
  try {
    const first = await Promise.race([exited, late, ...(o.signal === undefined ? [] : [aborted(o.signal, limit.signal)])])
    await endAll()
    // Without a sandbox, a process that left the group can hold the output open.
    await Promise.race([closed, wait(LAST_OUTPUT_MS)])
    const text = lastLines(output())
    if (first === 'cancelled') return { passed: false, tail: `${text}\nThe command was cancelled.`.trimStart() }
    if (first !== 'late') return { passed: first[0] === 0, tail: text }
    return { passed: false, tail: `${text}\nThe command did not end within ${o.limitMs / 1000} s, and was ended.`.trimStart() }
  } finally {
    limit.abort()
    child.stdout.destroy()
    child.stderr.destroy()
  }
}

const removeOwn = async (folder: string, mayStillRun: boolean): Promise<void> => {
  // A process that still runs could put a link in the place of a folder, and have one of the owner's unlocked. The folder
  // also has the mark by which the process is found later.
  if (mayStillRun) return
  await unlockFolder(folder)
  try {
    rmSync(folder, { recursive: true, force: true })
  } catch {
    // Something of the command is still in the way. The system clears its temporary folder.
  }
}

// Rejects with JobNotEnded if something of the command may still run. Then its worktree must not be used.
export const runCheck = async (o: CheckOptions): Promise<CheckResult> => {
  // Node would say that the shell is missing.
  if (!statSync(o.cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`There is no folder ${o.cwd}`)
  // A short name, because the path of a socket in it has a limit.
  const own = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)))
  const folders = { temporary: join(own, 't'), zsh: join(own, 'z'), mark: markJob(join(own, 'm')) }
  let mayStillRun = false
  o.onFolder?.(own)
  try {
    for (const folder of [folders.temporary, folders.zsh]) mkdirSync(folder)
    return await runIn(o, folders)
  } catch (error) {
    mayStillRun = error instanceof JobNotEnded
    throw error
  } finally {
    await removeOwn(own, mayStillRun)
  }
}

/** Ends what a check command of an earlier life of the program left. Rejects with JobNotEnded as `runCheck` does. */
export const endLostCheck = async (folder: string): Promise<void> => {
  // The path comes from the journal, so it must at least look like one of these.
  if (!basename(folder).startsWith(PREFIX)) return
  // Somebody can have cleared the temporary folder while the command still runs. The same path gives the same mark.
  await endJob(markJob(join(folder, 'm')))
  await removeOwn(folder, false)
}
