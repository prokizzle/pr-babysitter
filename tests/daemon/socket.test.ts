// The local socket: who may reach it, what it accepts, and its stream of events.
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import type { JournalEvent } from '../../src/core/history.js'
import { openSocket } from '../../src/daemon/socket.js'
import type { Commands } from '../../src/protocol/commands.js'
import { pathsFor } from '../../src/shared/paths.js'
import { aBabysit, aHome, afterwards } from '../fakes/babysit.js'
import { settle } from '../fakes/clock.js'

const anEvent = (id: number, reason = 'r'): JournalEvent =>
  ({ id, at: 1, repo: 'a/app', pr: 7, type: 'pr.seen', actionId: null, reason, data: null })

// Speaks by hand, to send what the commands never would.
const client = (path: string) => {
  const socket: Socket = connect(path)
  let text = ''
  let isClosed = false
  socket.on('error', () => {})
  socket.on('close', () => { isClosed = true })
  socket.on('data', (chunk) => { text += String(chunk) })
  afterwards(async () => void socket.destroy())
  const lines = () => text.split('\n').filter(Boolean).map((l) => JSON.parse(l))
  return {
    socket, lines,
    isClosed: () => isClosed,
    send: (line: string) => void socket.write(`${line}\n`),
    gets: (count: number) => vi.waitFor(() => expect(lines().length).toBeGreaterThanOrEqual(count), 5000),
  }
}

const aSocket = async (commands: Partial<Commands> = {}) => {
  const { state, socket: path } = pathsFor(aHome())
  mkdirSync(state, { recursive: true, mode: 0o700 })
  let hear: readonly ((e: JournalEvent) => void)[] = []
  const server = await openSocket({
    path, commands: commands as Commands, log: () => {},
    onEvent: (f) => { hear = [...hear, f]; return () => { hear = hear.filter((h) => h !== f) } },
  })
  afterwards(() => server.close())
  return { path, server, listeners: () => hear.length, emit: (e: JournalEvent) => hear.forEach((h) => h(e)) }
}

describe('who may reach it', () => {
  test('only the owner: the socket has mode 0600, in a folder with mode 0700', async () => {
    const { paths } = await aBabysit()
    expect(statSync(paths.socket).mode & 0o777).toBe(0o600)
    expect(statSync(dirname(paths.socket)).mode & 0o777).toBe(0o700)
  })
  test('it is not opened in a folder that others can enter', async () => {
    const { state, socket: path } = pathsFor(aHome())
    mkdirSync(state, { recursive: true })
    chmodSync(state, 0o755)
    const opening = openSocket({ path, commands: {} as Commands, log: () => {}, onEvent: () => () => {} })
    await expect(opening).rejects.toThrow('0700')
    expect(existsSync(path)).toBe(false)
  })
  test('a file in its place that is no socket is left alone', async () => {
    const { state, socket: path } = pathsFor(aHome())
    mkdirSync(state, { recursive: true, mode: 0o700 })
    writeFileSync(path, 'mine')
    const opening = openSocket({ path, commands: {} as Commands, log: () => {}, onEvent: () => () => {} })
    await expect(opening).rejects.toThrow('no socket')
    expect(existsSync(path)).toBe(true)
  })
  test('it is gone after a stop', async () => {
    const { paths, daemon } = await aBabysit()
    await daemon.stop()
    expect(existsSync(paths.socket)).toBe(false)
  })
})

describe('a request', () => {
  test.each([
    ['of an unknown method', '{"id":1,"method":"merge","params":{}}', 'unknown_method'],
    ['named like a part of every object', '{"id":1,"method":"constructor","params":{}}', 'unknown_method'],
    ['with a path that is not absolute', '{"id":1,"method":"add","params":{"path":"x","watchOnly":false}}', 'bad_params'],
    ['with a key too many', '{"id":1,"method":"status","params":{"x":1}}', 'bad_params'],
    ['without a mode', '{"id":1,"method":"add","params":{"path":"/x"}}', 'bad_params'],
    ['to subscribe to something else', '{"id":1,"method":"subscribe","params":{"x":1}}', 'bad_params'],
  ])('%s is refused, and reaches no command', async (_, line, code) => {
    const add = vi.fn()
    const s = await aSocket({ add, status: add })
    const c = client(s.path)
    c.send(line)
    await c.gets(1)
    expect(c.lines()).toMatchObject([{ id: 1, error: { code } }])
    expect(add).not.toHaveBeenCalled()
  })
  test('that is no request ends the connection, and so does one that is too long', async () => {
    const s = await aSocket()
    for (const line of ['hello', '{"id":"x"}', `{"id":1,"method":"${'x'.repeat(100_000)}"}`]) {
      const c = client(s.path)
      c.send(line)
      await vi.waitFor(() => expect(c.isClosed()).toBe(true))
    }
  })
  test('of a client that is gone before its answer does no harm', async () => {
    let finish = () => {}
    let isAsked = false
    const status = () => new Promise<never>((_, reject) => { isAsked = true; finish = () => reject(new Error('late')) })
    const s = await aSocket({ status })
    const c = client(s.path)
    c.send('{"id":1,"method":"status","params":{}}')
    await vi.waitFor(() => expect(isAsked).toBe(true))
    c.socket.destroy()
    await settle()
    finish()
    await settle()
    const other = client(s.path)
    other.send('{"id":2,"method":"nothing"}')
    await other.gets(1)
  })
})

describe('a subscriber', () => {
  const subscribed = async (path: string) => {
    const c = client(path)
    c.send('{"id":1,"method":"subscribe","params":{}}')
    await c.gets(1)
    return c
  }
  test('gets every new event in order', async () => {
    const s = await aSocket()
    const both = [await subscribed(s.path), await subscribed(s.path)]
    const events = Array.from({ length: 500 }, (_, i) => anEvent(i + 1, `r\n${i}`))
    events.forEach(s.emit)
    for (const c of both) {
      await c.gets(501)
      expect(c.lines()).toEqual([{ id: 1, result: {} }, ...events.map((event) => ({ event }))])
    }
  })
  test('that does not read is dropped, and holds up neither the engine nor the others', async () => {
    const s = await aSocket()
    const slow = await subscribed(s.path)
    const good = await subscribed(s.path)
    slow.socket.pause()
    const reason = 'x'.repeat(100_000)
    // More than the system and the program keep for one that does not read.
    for (let round = 0; round < 10; round += 1) {
      const before = performance.now()
      for (let i = 1; i <= 20; i += 1) s.emit(anEvent(round * 20 + i, reason))
      expect(performance.now() - before).toBeLessThan(500)
      await good.gets((round + 1) * 20 + 1)
    }
    expect(s.listeners()).toBe(1)
    expect(good.lines().slice(1).map((l) => l.event.id)).toEqual(Array.from({ length: 200 }, (_, i) => i + 1))
  })
  test('that is gone is forgotten', async () => {
    const s = await aSocket()
    const c = await subscribed(s.path)
    c.socket.destroy()
    await vi.waitFor(() => expect(s.listeners()).toBe(0))
    s.emit(anEvent(1))
  })
  test('of the whole program hears of what the engine does', async () => {
    const b = await aBabysit(['a/app'])
    const c = await subscribed(b.paths.socket)
    b.fake.addPr('a/app')
    await b.run('add', b.clone('a/app'))
    await vi.waitFor(() => expect(c.lines().map((l) => l.event?.type)).toContain('pr.merged'), 5000)
    const ids: readonly number[] = c.lines().flatMap((l) => (l.event === undefined ? [] : [l.event.id]))
    expect(ids).toEqual(ids.toSorted((x, y) => x - y))
  })
})

test('a home folder whose path is too long for a socket is named as the problem', async () => {
  const { runDaemon } = await import('../../src/daemon/main.js')
  const home = join(aHome(), 'x'.repeat(80))
  const running = runDaemon({ home, signal: new AbortController().signal, log: () => {}, startForge: () => { throw new Error('never') } })
  await expect(running).rejects.toThrow(/too long.*at most 103/s)
})
