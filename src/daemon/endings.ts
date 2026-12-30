// What ends the program. After a failure launchd starts it again, and a new start repairs what a running one cannot.
import { existsSync } from 'node:fs'
import type { Clock } from './clock.js'
import { reasonOf } from './context.js'
import { logSafe } from './plugin-calls.js'
import type { Log } from './plugin-host.js'

const LOOK_EVERY_MS = 30_000

const whenAborted = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    signal.addEventListener('abort', () => resolve(), { once: true })
  })

// Every plugin that comes with the program is started with the Node that runs here. An update of the tools can remove it.
const whenNodeIsGone = async (node: string, clock: Clock, signal: AbortSignal): Promise<void> => {
  while (!signal.aborted) {
    await clock.sleep(LOOK_EVERY_MS, signal).catch(() => {})
    if (!signal.aborted && !existsSync(node))
      throw new Error(`The Node that runs babysit is not there any more: ${node}. The service looks for another one. If babysit does not come back, run: babysit install`)
  }
}

export interface Failing {
  readonly fail: (error: Error) => void
  // Rejects after the first call of `fail`.
  readonly failed: Promise<never>
}

export const createFailing = (): Failing => {
  const { promise, reject } = Promise.withResolvers<never>()
  // Nobody may listen yet.
  promise.catch(() => {})
  return { failed: promise, fail: reject }
}

// Every check needs the journal, and so does every notice. A new start puts the damaged one aside.
export const damagedJournal = (error: Error): Error =>
  new Error(`The journal is damaged: ${error.message}. The next start begins a new one. If babysit does not come back, run: babysit install`)

export interface Endings {
  // Stops the program.
  readonly signal: AbortSignal
  readonly clock: Clock
  // The Node that runs here.
  readonly node: string
  readonly failed: Promise<never>
}

/** Resolves when the program was told to stop. Rejects when it cannot go on. */
export const untilTheEnd = async ({ signal, clock, node, failed }: Endings): Promise<void> => {
  const looking = new AbortController()
  try {
    await Promise.race([failed, whenAborted(signal), whenNodeIsGone(node, clock, looking.signal)])
  } finally {
    looking.abort()
  }
}

/** Takes every step, also after one that failed: what stays open keeps the process alive, and then nobody starts it again. */
export const endAll = async (log: Log, steps: readonly (() => unknown)[]): Promise<void> => {
  for (const step of steps) {
    try {
      await step()
    } catch (error) {
      log(logSafe(`babysit did not end well: ${reasonOf(error)}`))
    }
  }
}
