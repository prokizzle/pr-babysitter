// Starts fake plugins, and ends all of them after each test, also after a failed one.
import { join } from 'node:path'
import { afterEach, expect, vi } from 'vitest'
import type { Clock } from '../../src/daemon/clock.js'
import { startPlugin, type HostOptions, type PluginHandle } from '../../src/daemon/plugin-host.js'
import type { PluginKind } from '../../src/protocol/messages.js'

const FAKES = import.meta.dirname
const NODE = [process.execPath, '--import', join(FAKES, 'resolve-ts.mjs'), join(FAKES, 'plugin.ts')]

let started: readonly PluginHandle[] = []
export let logged: readonly string[] = []

afterEach(async () => {
  const handles = started
  started = []
  await Promise.all(handles.map((h) => h.stop()))
  logged = []
})

export const start = (
  command: readonly string[],
  env: Record<string, string> = {},
  options: HostOptions = {},
): PluginHandle => {
  const log = (line: string) => {
    logged = [...logged, line]
  }
  const handle = startPlugin({ name: 'fake', command, env }, log, options)
  started = [...started, handle]
  return handle
}

export const raw = (env: Record<string, string> = {}, options: HostOptions = {}) =>
  start([...NODE, 'raw'], env, options)

export const serving = (kind: PluginKind, answers: Record<string, unknown>) =>
  start([...NODE, 'serve', kind], { ANSWERS: JSON.stringify(answers) })

export const isUp = (h: PluginHandle) => vi.waitFor(() => expect(h.state).toBe('up'), 10_000)

// Its time stands still until a test moves it.
export const fakeClock = () => {
  let time = 0
  let sleeps: readonly { readonly ms: number; readonly wake: () => void }[] = []
  const clock: Clock = {
    now: () => time,
    sleep: (ms, signal) =>
      new Promise((resolve, reject) => {
        sleeps = [...sleeps, { ms, wake: resolve }]
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
  }
  return {
    clock,
    gaps: () => sleeps.map((s) => s.ms),
    pass: (ms: number) => {
      time += ms
    },
    wake: () => sleeps.at(-1)?.wake(),
  }
}

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
