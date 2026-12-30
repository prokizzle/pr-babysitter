// Time as the program sees it. Tests put their own in its place.
import { setTimeout } from 'node:timers/promises'

export interface Clock {
  now(): number
  // Rejects when the signal aborts it.
  sleep(ms: number, signal: AbortSignal): Promise<void>
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) => setTimeout(ms, undefined, { signal }),
}
