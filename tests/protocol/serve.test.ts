import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Notifier } from '../../src/protocol/notifier.js'
import { createServer, type Handlers } from '../../src/protocol/serve.js'

const NOTICE = { event: 'pr.merged', title: 't', body: 'b', data: null }

const server = (over: Partial<Handlers<Notifier>> = {}) => {
  const sent: unknown[] = []
  const handlers: Handlers<Notifier> = {
    check: async () => ({ ok: true, problems: [] }),
    notify: async () => ({}),
    ...over,
  }
  const s = createServer('notifier', 'bell', '2.0.0', handlers, (line) => sent.push(JSON.parse(line)))
  const say = (...messages: readonly unknown[]) =>
    s.receive(Buffer.from(messages.map((m) => `${typeof m === 'string' ? m : JSON.stringify(m)}\n`).join('')))
  return { sent, say, end: s.end }
}
const answered = (sent: readonly unknown[], count: number) => vi.waitFor(() => expect(sent).toHaveLength(count))

describe('a plugin server', () => {
  test.each([1, 9])('says who it is, and its own protocol version, to version %i', async (protocol) => {
    const { sent, say } = server()
    say({ id: 1, method: 'hello', params: { protocol } })
    await answered(sent, 1)
    expect(sent).toEqual([{ id: 1, result: { protocol: 1, kind: 'notifier', name: 'bell', version: '2.0.0' } }])
  })
  test('gives checked parameters to the handler and sends its answer', async () => {
    const notify = vi.fn(async () => ({}))
    const { sent, say } = server({ notify })
    say({ id: 4, method: 'notify', params: { ...NOTICE, extra: 1 } })
    await answered(sent, 1)
    expect(sent).toEqual([{ id: 4, result: {} }])
    expect(notify).toHaveBeenCalledWith(NOTICE, expect.any(AbortSignal))
  })
  test.each([
    ['unknown_method', { id: 1, method: 'merge', params: {} }],
    ['unknown_method', { id: 1, method: 'toString', params: {} }],
    ['bad_params', { id: 1, method: 'notify', params: { event: 5 } }],
    ['bad_params', { id: 1, method: 'notify' }],
  ])('answers with the error %s', async (code, request) => {
    const { sent, say } = server()
    say(request)
    await answered(sent, 1)
    expect(sent).toEqual([{ id: 1, error: { code, message: expect.any(String) } }])
  })
  test.each([
    [new Error('no bell'), { code: 'failed', message: 'no bell' }],
    [Object.assign(new Error('gone'), { code: 'ENOENT' }), { code: 'ENOENT', message: 'gone' }],
    ['text', { code: 'failed', message: 'text' }],
    [Object.assign(new Error('wait'), { code: 'rate_limit', resetsAt: 9 }), { code: 'rate_limit', message: 'wait', resetsAt: 9 }],
    [Object.assign(new Error('wait'), { resetsAt: 'soon' }), { code: 'failed', message: 'wait' }],
  ])('turns what a handler throws into an error: %s', async (thrown, error) => {
    const { sent, say } = server({ notify: () => { throw thrown } })
    say({ id: 1, method: 'notify', params: NOTICE }, { id: 2, method: 'check', params: {} })
    await answered(sent, 2)
    expect(sent).toContainEqual({ id: 1, error })
    expect(sent).toContainEqual({ id: 2, result: { ok: true, problems: [] } })
  })
  test('stops a cancelled call and sends no answer to it', async () => {
    const heard = vi.fn()
    const notify: Handlers<Notifier>['notify'] = (_, signal) =>
      new Promise((resolve) => signal.addEventListener('abort', () => { heard(); resolve({}) }))
    const { sent, say } = server({ notify })
    say({ id: 1, method: 'notify', params: NOTICE }, { cancel: 1 }, { cancel: 99 })
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1))
    say({ id: 2, method: 'check', params: {} })
    await answered(sent, 1)
    expect(sent).toEqual([{ id: 2, result: { ok: true, problems: [] } }])
  })
  test('ignores what is no message', async () => {
    const { sent, say } = server()
    say('hello?', '5', { what: 1 }, { id: 2, method: 'check', params: {} })
    await answered(sent, 1)
  })
  test('sends an error instead of an answer that cannot be sent', async () => {
    const loop: Record<string, unknown> = {}
    loop['self'] = loop
    const { sent, say } = server({ notify: async () => loop as never })
    say({ id: 1, method: 'notify', params: NOTICE })
    await answered(sent, 1)
    expect(sent).toEqual([{ id: 1, error: { code: 'failed', message: expect.stringContaining('circular') } }])
  })
  test('stops all calls at the end and waits for them', async () => {
    let isDone = false
    const notify: Handlers<Notifier>['notify'] = async (_, signal) => {
      await new Promise((resolve) => signal.addEventListener('abort', resolve))
      isDone = true
      return {}
    }
    const { say, end } = server({ notify })
    say({ id: 1, method: 'notify', params: NOTICE })
    await end()
    expect(isDone).toBe(true)
  })
})

describe('a served process', () => {
  const FAKES = join(import.meta.dirname, '../fakes')
  let child: ChildProcess | undefined
  afterEach(() => child?.kill('SIGKILL'))
  test('ends by itself when its standard input ends, as when the program was killed', async () => {
    const args = ['--import', join(FAKES, 'resolve-ts.mjs'), join(FAKES, 'plugin.ts'), 'serve', 'notifier']
    child = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'inherit'], env: {} })
    child.stdin?.write('{"id":1,"method":"hello","params":{"protocol":1}}\n')
    if (child.stdout) await once(child.stdout, 'data')
    const exit = once(child, 'exit')
    child.stdin?.end()
    expect(await exit).toEqual([0, null])
  })
})
