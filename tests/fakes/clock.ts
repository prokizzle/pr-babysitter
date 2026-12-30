// A clock that a test moves. Nothing waits in real time.
import { setImmediate } from 'node:timers/promises'
import type { Clock } from '../../src/daemon/clock.js'

interface Sleep {
  readonly due: number
  readonly wake: () => void
}

// Work of the disk or of a program that was started. A plugin's process goes on and on, so it does not count.
const isWorking = (programs: number): boolean => {
  const working = process.getActiveResourcesInfo()
  // `CloseReq`: a file that was read is being closed, and only then does `readFile` give its text.
  return working.some((r) => r.startsWith('FSReq') || r === 'CloseReq') || working.filter((r) => r === 'ProcessWrap').length > programs
}
const MOST_WORK_MS = 10_000

// Everything that can go on without time has gone on after this.
export const settle = async (): Promise<void> => {
  const end = performance.now() + MOST_WORK_MS
  const programs = process.getActiveResourcesInfo().filter((r) => r === 'ProcessWrap').length
  for (let quiet = 0; quiet < 5; quiet = isWorking(programs) && performance.now() < end ? 0 : quiet + 1) await setImmediate()
}

export const testClock = (start: number) => {
  let time = start
  let sleeps: readonly Sleep[] = []
  const clock: Clock = {
    now: () => time,
    sleep: (ms, signal) =>
      new Promise((resolve, reject) => {
        const drop = () => { sleeps = sleeps.filter((s) => s.wake !== wake) }
        const wake = () => { drop(); resolve() }
        const abort = () => { drop(); reject(signal.reason) }
        if (signal.aborted) return reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        sleeps = [...sleeps, { due: time + ms, wake }]
      }),
  }
  return {
    clock,
    sleeping: () => sleeps.length,
    // Moves the time without waking anybody.
    set: (at: number) => { time = at },
    pass: async (ms: number): Promise<void> => {
      const end = time + ms
      for (;;) {
        await settle()
        const [next] = sleeps.toSorted((a, b) => a.due - b.due)
        if (next === undefined || next.due > end) break
        time = Math.max(time, next.due)
        next.wake()
      }
      time = end
      await settle()
    },
    // The Mac sleeps: the time goes on, but no timer does.
    jump: (ms: number) => {
      time += ms
      sleeps = sleeps.map((s) => ({ ...s, due: s.due + ms }))
    },
  }
}
export type TestClock = ReturnType<typeof testClock>
