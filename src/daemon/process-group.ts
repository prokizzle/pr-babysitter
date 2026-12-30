// Ends a process together with everything it started.
import { setTimeout } from 'node:timers/promises'

const POLL_MS = 10

// False if the group is gone. A group of ended processes that wait to be cleared away also counts as gone.
const signalGroup = (leader: number, signal: NodeJS.Signals | 0): boolean => {
  try {
    return process.kill(-leader, signal)
  } catch {
    return false
  }
}

const isGoneWithin = async (leader: number, ms: number): Promise<boolean> => {
  const end = performance.now() + ms
  while (signalGroup(leader, 0)) {
    if (performance.now() > end) return false
    await setTimeout(POLL_MS)
  }
  return true
}

// `leader` must have been started with `detached`. It is undefined if the start failed.
export const endGroup = async (leader: number | undefined, graceMs: number): Promise<void> => {
  if (leader === undefined || !signalGroup(leader, 'SIGTERM')) return
  if (await isGoneWithin(leader, graceMs)) return
  signalGroup(leader, 'SIGKILL')
  await isGoneWithin(leader, graceMs)
}
