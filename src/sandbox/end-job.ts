// Ends every process that still runs in the sandbox of a job. A process can leave its process group, but never its
// sandbox. Works for each sandbox that takes a list of paths to close, also for that of an agent.
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { FIND_AND_END } from './find-and-end.js'
import { seatbeltProfile } from './seatbelt.js'

/**
 * Two folders that tell the processes of one job from all others: only they cannot read `closed`, but can read `open`.
 * `closed` belongs in the `denyRead` of the job's sandbox. The job must not be able to write in either.
 */
export interface JobMark {
  readonly open: string
  readonly closed: string
}

export class JobNotEnded extends Error {
  override readonly name = 'JobNotEnded'
}

const LIMIT_MS = 20_000
const START_MS = 10_000

// `folder` must have a name that no other job had. The same folder gives the same mark, also after a restart.
export const markJob = (folder: string): JobMark => {
  for (const name of ['open', 'closed']) mkdirSync(join(folder, name), { recursive: true })
  const real = realpathSync(folder)
  return { open: join(real, 'open'), closed: join(real, 'closed') }
}

// A process that has to be found. Without it, a look that finds nothing could be one that does not work.
const startExample = async ({ closed }: JobMark) => {
  const profile = seatbeltProfile({ writable: [], denyRead: [closed] })
  // It repeats what it is told, so its answer comes from inside the sandbox. It ends with this program.
  const child = spawn('/usr/bin/sandbox-exec', ['-p', profile, '/bin/cat'], { stdio: ['pipe', 'pipe', 'ignore'] })
  // A pipe can break when it is ended.
  child.stdin.on('error', () => {})
  const exited = once(child, 'exit')
  exited.catch(() => {})
  child.stdin.write('up\n')
  const isUp = await Promise.race([
    once(child.stdout, 'data').then(() => true, () => false), exited.then(() => false, () => false), wait(START_MS, false, { ref: false }),
  ])
  return { child, isUp, isEnded: () => child.signalCode === 'SIGKILL', exited }
}

const findAndEnd = ({ open, closed }: JobMark, limitMs: number): Promise<number> =>
  new Promise((resolve, reject) => {
    const args = ['-l', 'JavaScript', '-e', FIND_AND_END, open, closed, String(limitMs)]
    execFile('/usr/bin/osascript', args, { env: {}, timeout: limitMs + START_MS, killSignal: 'SIGKILL' }, (error, stdout) => {
      const ended = /^ended (\d+)\n$/.exec(stdout)?.[1]
      if (error === null && ended !== undefined) return resolve(Number(ended))
      reject(new JobNotEnded(`cannot tell whether a process of the job still runs: ${error?.message ?? stdout.trim()}`, { cause: error }))
    })
  })

/**
 * Ends all processes of the job, and gives how many there were. Rejects with JobNotEnded if it is not certain that none
 * is left. Then nothing may be done in a folder that the job could write to. End the program that starts the job's
 * commands first.
 */
export const endJob = async (mark: JobMark, limitMs = LIMIT_MS): Promise<number> => {
  const example = await startExample(mark)
  try {
    if (!example.isUp) throw new JobNotEnded('no process could be started in a sandbox like that of the job')
    const ended = await findAndEnd(mark, limitMs)
    if (ended > 0) await Promise.race([example.exited, wait(START_MS, undefined, { ref: false })])
    if (!example.isEnded()) throw new JobNotEnded('the look at the processes did not find one that was there')
    return ended - 1
  } finally {
    example.child.kill('SIGKILL')
  }
}
