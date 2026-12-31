// Time as the program sees it. Tests put their own in its place.
import { setTimeout } from 'node:timers/promises'

export interface Clock {
  now(): number
  // Rejects when the signal aborts it.
  sleep(ms: number, signal: AbortSignal): Promise<void>
}

// The owner's time zone, such as Europe/Zurich.
export const systemZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) => setTimeout(ms, undefined, { signal }),
}
