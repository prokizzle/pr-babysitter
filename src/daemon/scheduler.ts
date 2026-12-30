// Repeats the check of one repo, with a pause that the check itself chooses.
import type { Clock } from './clock.js'

const TICK = 30_000
const JUMP = 60_000

export interface Loop {
  // Ends the pause. Resolves after a check that began later than this call.
  request(): Promise<void>
  // Resolves when the check that runs has ended.
  stop(): Promise<void>
}

// `check` gives the milliseconds until the next one, and must not reject.
export const startLoop = (clock: Clock, check: (signal: AbortSignal) => Promise<number>): Loop => {
  const stopping = new AbortController()
  let pause = new AbortController()
  let requested: PromiseWithResolvers<void> | null = null

  const run = async (): Promise<void> => {
    while (!stopping.signal.aborted) {
      const asked = requested
      requested = null
      pause = new AbortController()
      const ms = await check(stopping.signal)
      asked?.resolve()
      // Rejects when it is cut short, also by a request during the check. That is no error.
      await clock.sleep(ms, AbortSignal.any([pause.signal, stopping.signal])).catch(() => {})
    }
    requested?.resolve()
  }
  const running = run()
  return {
    request: () => {
      requested ??= Promise.withResolvers()
      pause.abort()
      return requested.promise
    },
    stop: () => {
      stopping.abort()
      return running
    },
  }
}

// While the Mac sleeps no timer runs, so afterwards the clock is ahead of them.
export const watchForJumps = async (clock: Clock, signal: AbortSignal, onJump: () => void): Promise<void> => {
  let before = clock.now()
  while (!signal.aborted) {
    await clock.sleep(TICK, signal).catch(() => {})
    const now = clock.now()
    if (!signal.aborted && Math.abs(now - before - TICK) > JUMP) onJump()
    before = now
  }
}
