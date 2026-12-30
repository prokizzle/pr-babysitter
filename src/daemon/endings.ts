// What ends the program. After a failure launchd starts it again, and a new start repairs what a running one cannot.
import { existsSync } from 'node:fs'
import type { Clock } from './clock.js'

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

export interface Endings {
  // Stops the program.
  readonly signal: AbortSignal
  readonly clock: Clock
  // The Node that runs here.
  readonly node: string
}

/** Resolves when the program was told to stop. Rejects when it cannot go on. */
export const untilTheEnd = async ({ signal, clock, node }: Endings): Promise<void> => {
  const looking = new AbortController()
  try {
    await Promise.race([whenAborted(signal), whenNodeIsGone(node, clock, looking.signal)])
  } finally {
    looking.abort()
  }
}
