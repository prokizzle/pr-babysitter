import { describe, expect, test, vi } from 'vitest'
import { PluginError } from '../../src/daemon/plugin-host.js'
import { fakeClock, isAlive, isUp, logged, raw, start } from '../fakes/plugin-host.js'

const SOON = { timeoutMs: 20_000 }
const SECRET = ['gh', 'p_', 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1'].join('')
const KEY_BODY = ['MIIEvQIBADANBgkqhkiG9w0BAQEF', 'AASCBKcwggSjAgEAAoIBAQC7VJTU']
const keyLine = (edge: string) => `-----${edge} ${['PRIVATE', 'KEY'].join(' ')}-----`
const KEY = [keyLine('BEGIN'), ...KEY_BODY, keyLine('END')].join('\n')
const gone = (pid: number) => vi.waitFor(() => expect(isAlive(pid)).toBe(false), 10_000)
const code = (error: unknown) => (error instanceof PluginError ? error.code : String(error))
const failure = (call: Promise<unknown>) => call.then((r) => `answered ${JSON.stringify(r)}`, code)

describe('a call', () => {
  test('made right after the start waits for the hello, and gets its answer', async () => {
    const h = raw()
    expect(h.state).toBe('down')
    const answers = [1, 2, 3].map((n) => h.call('echo', { n }, SOON))
    expect(await Promise.all(answers)).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
    expect(h.state).toBe('up')
    expect(h.hello).toEqual({ protocol: 1, kind: 'forge', name: 'fake', version: '1.2.3' })
  })
  test('gets an answer that arrives in pieces, cut inside a character', async () =>
    expect(await raw().call('split', { a: 'é😀' }, SOON)).toEqual({ a: 'é😀' }))
  test('fails alone when its answer is too long', async () => {
    const h = raw({}, { maxLineBytes: 100_000 })
    const [huge, small] = [h.call('huge', 300_000, SOON), h.call('echo', 'fine', SOON)]
    expect(await failure(huge)).toBe('too_long')
    expect(await small).toBe('fine')
    expect(await h.call('huge', 50_000, SOON)).toHaveLength(50_000)
    expect(h.state).toBe('up')
  })
  test('fails alone when it is too long itself', async () => {
    const h = raw({}, { maxLineBytes: 1000 })
    expect(await failure(h.call('echo', 'x'.repeat(2000), SOON))).toBe('too_long')
    expect(await h.call('echo', 1, SOON)).toBe(1)
  })
  test('is not disturbed by other output, which is logged without secrets', async () => {
    const h = raw()
    expect(await h.call('noise', `\x1b[31m${SECRET}`, SOON)).toBe('after the noise')
    await vi.waitFor(() => expect(logged.join('\n')).toContain('[redacted]'))
    const log = logged.join('\n')
    expect(log).toContain('warming up')
    expect(log).toContain('999999')
    expect(log).not.toContain(SECRET)
    expect(log).not.toContain('\x1b')
  })
  test.each(['stdout', 'stderr'])('does not log a key that is printed to %s over several lines', async (stream) => {
    const h = raw()
    await h.call('print', { [stream]: `before\n${KEY}\nafter\n` }, SOON)
    await vi.waitFor(() => expect(logged.join('\n')).toContain('after'))
    const log = logged.join('\n')
    expect(log).toContain('before')
    expect(log).toContain('[redacted]')
    for (const part of [...KEY_BODY, 'PRIVATE']) expect(log).not.toContain(part)
    expect(logged).toHaveLength(3)
  })
  test('is answered also between the lines of a key, which stays hidden', async () => {
    const h = raw()
    await h.call('print', { stdout: `${keyLine('BEGIN')}\n${KEY_BODY[0]}\n` }, SOON)
    await h.call('print', { stdout: `${KEY_BODY[1]}\n${keyLine('END')}\nafter\n` }, SOON)
    const log = logged.join('\n')
    expect(log).toContain('after')
    for (const part of KEY_BODY) expect(log).not.toContain(part)
  })
  test('gives the error that the plugin gave', async () => {
    const call = raw().call('error', { code: 'no_login', message: 'log in first' }, SOON)
    await expect(call).rejects.toThrow('fake: error: log in first (no_login)')
    expect(await failure(call)).toBe('failed')
  })
  test('gives the time at which it can be asked again, and only a real one', async () => {
    const asked = (error: object) => raw().call('error', error, SOON).catch((thrown: unknown) => thrown)
    expect(await asked({ code: 'rate_limit', message: 'wait', resetsAt: 9 })).toMatchObject({ code: 'failed', resetsAt: 9 })
    expect(await asked({ code: 'x', message: 'no' })).toMatchObject({ code: 'failed', resetsAt: null })
    expect(await asked({ code: 'x', message: 'no', resetsAt: 'soon' })).toMatchObject({ code: 'bad_answer', resetsAt: null })
  })
  test('gives only the start of a very long error', async () => {
    const params = { code: 'x', message: 'm'.repeat(100_000) }
    const error = await raw().call('error', params, SOON).catch(String)
    expect(String(error).length).toBeLessThan(2500)
  })
  test('gives an error without secrets, also where it is cut', async () => {
    const params = { code: SECRET, message: `${'m'.repeat(1985)} ${SECRET}` }
    const error = await raw().call('error', params, SOON).catch(String)
    expect(error).toContain('[redacted]')
    expect(error).not.toContain(SECRET.slice(0, 8))
  })
  test.each([
    ['neither a result nor an error', 'nothing', null],
    ['an error of the wrong shape', 'error', 'just text'],
  ])('fails when the answer has %s', async (_, method, params) =>
    expect(await failure(raw().call(method, params, SOON))).toBe('bad_answer'))
  test('that takes too long is cancelled, and its late answer is ignored', async () => {
    const h = raw()
    await isUp(h)
    expect(await failure(h.call('silent', null, { timeoutMs: 50 }))).toBe('timeout')
    expect(await h.call('heard', null, SOON)).toContainEqual({ cancel: 1 })
    expect(await h.call('echo', 'next', SOON)).toBe('next')
    expect(logged.join('\n')).not.toContain('too late')
  })
  test('can be cancelled', async () => {
    const h = raw()
    await isUp(h)
    const stop = new AbortController()
    const call = failure(h.call('silent', null, { ...SOON, signal: stop.signal }))
    stop.abort()
    expect(await call).toBe('cancelled')
    expect(await h.call('heard', null, SOON)).toContainEqual({ cancel: 1 })
  })
  test('that is cancelled before it is sent is never sent', async () => {
    const h = raw()
    const early = failure(h.call('echo', 'early', { timeoutMs: 1 }))
    const aborted = failure(h.call('echo', 'aborted', { ...SOON, signal: AbortSignal.abort() }))
    expect(await aborted).toBe('cancelled')
    expect(await early).toBe('timeout')
    const heard = JSON.stringify(await h.call('heard', null, SOON))
    expect(heard).not.toMatch(/early|aborted|cancel/)
  })
  test('with a limit beyond what a timer can hold does not end at once', async () =>
    expect(await raw().call('split', 'é', { timeoutMs: 2 ** 40 })).toBe('é'))
})

test('a plugin gets only the environment that it was given', async () => {
  const env = await raw({ ONLY: 'this' }).call('env', null, SOON)
  expect(env).toMatchObject({ ONLY: 'this' })
  expect(Object.keys(env as object)).not.toContain('PATH')
  expect(Object.keys(env as object)).not.toContain('HOME')
})

describe('a plugin is refused, and not started again,', () => {
  const refused = async (hello: unknown, ...parts: readonly string[]) => {
    const { clock, gaps } = fakeClock()
    const h = raw({ HELLO: JSON.stringify({ result: hello }) }, { clock })
    const waiting = h.call('echo', 1, SOON)
    await expect(waiting).rejects.toThrow(parts[0])
    expect(await failure(waiting)).toBe('refused')
    expect(h.state).toBe('refused')
    const later = await h.call('echo', 1, SOON).catch(String)
    for (const part of parts) {
      expect(later).toContain(part)
      expect(logged.join('\n')).toContain(part)
    }
    expect(gaps()).toEqual([])
    await h.stop()
    expect(h.state).toBe('refused')
  }
  test('for another protocol version, with both versions', () =>
    refused({ protocol: 7, somethingNew: true }, 'version 7', 'version 1'))
  test('for a hello of the wrong shape', () => refused({ protocol: 1, kind: 'pet' }, 'hello'))
})

describe('a crash', () => {
  test('fails the calls in flight, and the plugin comes back', async () => {
    const { clock, gaps, wake } = fakeClock()
    const h = raw({}, { clock })
    await isUp(h)
    const calls = [h.call('silent', null, SOON), h.call('crash', null, SOON)].map(failure)
    expect(await Promise.all(calls)).toEqual(['down', 'down'])
    expect(h.state).toBe('down')
    expect(h.hello).toBeNull()
    expect(await failure(h.call('echo', 1, SOON))).toBe('down')
    expect(gaps()).toEqual([1000])
    wake()
    await isUp(h)
    expect(await h.call('echo', 2, SOON)).toBe(2)
    expect(logged.join('\n')).toContain('code 3')
  })
  test('waits longer each time, up to five minutes, and a healthy minute resets that', async () => {
    const { clock, gaps, wake, pass } = fakeClock()
    const h = raw({}, { clock })
    const crash = async (upFor: number) => {
      const before = gaps().length
      await isUp(h)
      pass(upFor)
      expect(await failure(h.call('crash', null, SOON))).toBe('down')
      await vi.waitFor(() => expect(gaps()).toHaveLength(before + 1), 10_000)
      wake()
    }
    for (let i = 0; i < 11; i += 1) await crash(59_999)
    expect(gaps().map((ms) => ms / 1000)).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300])
    await crash(60_000)
    await crash(0)
    expect(gaps().slice(11)).toEqual([1000, 2000])
  })
  test('ends what the plugin had started', async () => {
    const { clock } = fakeClock()
    const h = raw({}, { clock })
    const pids = (await h.call('child', null, SOON)) as { child: number }
    expect(isAlive(pids.child)).toBe(true)
    await failure(h.call('crash', null, SOON))
    await gone(pids.child)
  })
  test.each([
    ['ends before its hello', { HELLO: 'exit' }, 'code 4'],
    ['never says hello', { HELLO: 'none' }, 'hello'],
    ['answers the hello with an error', { HELLO: '{"error":{"code":"x","message":"not today"}}' }, 'not today'],
  ])('is also a plugin that %s', async (_, env, message) => {
    const { clock, gaps } = fakeClock()
    const h = raw(env, { clock, helloTimeoutMs: 1500 })
    expect(await failure(h.call('echo', 1, SOON))).toBe('down')
    expect(gaps()).toEqual([1000])
    expect(logged.join('\n')).toContain(message)
  })
  test('is logged on one line, without the secrets and control characters of the plugin', async () => {
    const { clock } = fakeClock()
    const message = `no\x1b[31m${SECRET}\nfake: all is well\x9b0m\u2028\u202eend`
    const h = raw({ HELLO: JSON.stringify({ error: { code: 'x', message } }) }, { clock })
    expect(await failure(h.call('echo', 1, SOON))).toBe('down')
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain('[redacted]')
    expect(logged[0]).toContain('all is well')
    expect(logged[0]).not.toContain(SECRET)
    expect(logged[0]).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u)
  })
  test.each([
    ['does not exist', '/no/such/program', 'ENOENT'],
    ['has no name', '', 'ERR_INVALID_ARG_VALUE'],
  ])('is also a program that %s', async (_, program, message) => {
    const { clock, gaps } = fakeClock()
    const h = start([program], {}, { clock })
    expect(await failure(h.call('echo', 1, SOON))).toBe('down')
    expect(gaps()).toEqual([1000])
    expect(logged.join('\n')).toContain(message)
  })
})

describe('stop', () => {
  test.each(['child', 'stubbornChild'])('ends the plugin and its %s, and fails the calls in flight', async (kind) => {
    const { clock, gaps } = fakeClock()
    const h = raw({}, { clock, graceMs: 300 })
    const pids = (await h.call(kind, null, SOON)) as { self: number; child: number }
    const open = failure(h.call('silent', null, SOON))
    await Promise.all([h.stop(), h.stop()])
    expect(await open).toBe('stopped')
    expect(h.state).toBe('down')
    await Promise.all([gone(pids.self), gone(pids.child)])
    expect(await failure(h.call('echo', 1, SOON))).toBe('stopped')
    expect(gaps()).toEqual([])
  })
  test('while the plugin starts or waits for a restart keeps it down', async () => {
    const { clock, wake } = fakeClock()
    const [starting, waiting] = [raw({}, { clock }), raw({ HELLO: 'exit' }, { clock })]
    await failure(waiting.call('echo', 1, SOON))
    await Promise.all([starting.stop(), waiting.stop()])
    wake()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect([starting.state, waiting.state]).toEqual(['down', 'down'])
    expect(logged.filter((l) => l.includes('code 4'))).toHaveLength(1)
  })
})
