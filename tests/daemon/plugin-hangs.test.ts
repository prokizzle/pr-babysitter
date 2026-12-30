// A plugin whose process lives, but that answers nothing.
import { expect, test, vi } from 'vitest'
import { PluginError } from '../../src/daemon/plugin-host.js'
import { fakeClock, isAlive, isUp, logged, raw } from '../fakes/plugin-host.js'

const SOON = { timeoutMs: 20_000 }
const BRIEF = { timeoutMs: 50 }
const code = (call: Promise<unknown>) => call.then(() => 'answered', (error: unknown) => (error instanceof PluginError ? error.code : String(error)))
const pidOf = async (h: ReturnType<typeof raw>) => (await h.call('child', null, SOON)) as { self: number; child: number }

test('one that hangs is ended with all that it started, and comes back', async () => {
  const { clock, gaps, wake } = fakeClock()
  const h = raw({}, { clock, helloTimeoutMs: 3000 })
  await isUp(h)
  const { self, child } = await pidOf(h)
  const waiting = code(h.call('hang', null, SOON))
  expect(await code(h.call('echo', 1, BRIEF))).toBe('timeout')
  expect(await waiting).toBe('down')
  expect(gaps()).toEqual([1000])
  expect(logged.join('\n')).toContain('does not answer')
  await vi.waitFor(() => expect([self, child].map(isAlive)).toEqual([false, false]), 10_000)
  wake()
  await isUp(h)
  expect(await h.call('echo', 2, SOON)).toBe(2)
}, 30_000)
test('one that is only slow in one call goes on, and is asked once, however many calls ended', async () => {
  const h = raw()
  await isUp(h)
  const { self } = await pidOf(h)
  expect(await Promise.all([1, 2, 3].map(() => code(h.call('silent', null, BRIEF))))).toEqual(['timeout', 'timeout', 'timeout'])
  const heard = (await h.call('heard', null, SOON)) as readonly { method?: string }[]
  expect(heard.filter((m) => m.method === 'hello')).toHaveLength(2)
  expect(h.state).toBe('up')
  // The next one is asked again.
  await code(h.call('silent', null, BRIEF))
  expect(((await h.call('heard', null, SOON)) as readonly { method?: string }[]).filter((m) => m.method === 'hello')).toHaveLength(3)
  expect((await pidOf(h)).self).toBe(self)
})
test('one that is stopped meanwhile stays stopped', async () => {
  const h = raw({}, { helloTimeoutMs: 3000 })
  await isUp(h)
  void code(h.call('hang', null, SOON))
  expect(await code(h.call('echo', 1, BRIEF))).toBe('timeout')
  await h.stop()
  expect(await code(h.call('echo', 1, SOON))).toBe('stopped')
  expect(logged.join('\n')).not.toContain('started again')
}, 30_000)
