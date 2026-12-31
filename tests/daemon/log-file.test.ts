// The log of the background program: one JSON object on each line, without secrets, and never without an end.
import type { EventEmitter } from 'node:events'
import { appendFileSync, chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { logCrashes, openLog } from '../../src/daemon/log-file.js'
import { aHome } from '../fakes/babysit.js'

const SECRET = ['ghp', 'a1B2'.repeat(9)].join('_')
const AT = Date.parse('2026-12-30T10:00:00.000Z')
const setUp = (maxBytes?: number) => {
  const folder = join(aHome(), 'state', 'logs')
  const failed: string[] = []
  const open = () => openLog({ folder, now: () => AT, onError: (text) => failed.push(text), ...(maxBytes === undefined ? {} : { maxBytes }) })
  return { folder, failed, open, file: join(folder, 'babysit.log'), names: () => readdirSync(folder).toSorted() }
}
const lines = (file: string) => readFileSync(file, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l))

test('has the time and the message, and only its owner can read it', () => {
  const w = setUp()
  w.open()('one')
  w.open()('two "quoted"')
  expect(lines(w.file)).toEqual([{ at: '2026-12-30T10:00:00.000Z', message: 'one' }, { at: '2026-12-30T10:00:00.000Z', message: 'two "quoted"' }])
  expect(statSync(w.file).mode & 0o777).toBe(0o600)
  expect(statSync(w.folder).mode & 0o777).toBe(0o700)
})
test('holds no secret, and each message stays on one line', () => {
  const w = setUp()
  w.open()(`failed with ${SECRET}\nand\u001b[2J more`)
  expect(lines(w.file)).toEqual([{ at: expect.any(String), message: 'failed with [redacted]\\u{a}and\\u{1b}[2J more' }])
})
test('starts a new file before one gets too big, and keeps five', () => {
  const w = setUp(200)
  const log = w.open()
  for (let n = 0; n < 40; n += 1) log(`message ${n} ${'x'.repeat(40)}`)
  expect(w.names()).toEqual(['babysit.log', 'babysit.log.1', 'babysit.log.2', 'babysit.log.3', 'babysit.log.4'])
  for (const name of w.names()) expect(statSync(join(w.folder, name)).size).toBeLessThanOrEqual(200)
  const all = ['.4', '.3', '.2', '.1', ''].flatMap((end) => lines(`${w.file}${end}`)).map((l) => Number(l.message.split(' ')[1]))
  expect(all).toEqual(Array.from({ length: all.length }, (_, i) => 40 - all.length + i))
})
test('counts what was there before a restart, and is cut at 10 MB', () => {
  const w = setUp()
  mkdirSync(w.folder, { recursive: true })
  writeFileSync(w.file, 'x'.repeat(10 * 1024 * 1024 - 100))
  const log = w.open()
  log('fits')
  expect(w.names()).toEqual(['babysit.log'])
  log('does not fit')
  expect(w.names()).toEqual(['babysit.log', 'babysit.log.1'])
  expect(lines(w.file)).toMatchObject([{ message: 'does not fit' }])
})
test('that cannot be written stops nothing, and is told elsewhere', () => {
  const w = setUp()
  const log = w.open()
  log('one')
  appendFileSync(w.file, '')
  chmodSync(w.file, 0o400)
  expect(() => log(`two ${SECRET}`)).not.toThrow()
  expect(w.failed).toEqual([expect.stringMatching(/could not be written.*EACCES.*two \[redacted\]/)])
})
test('gets the error that ends the program', () => {
  const said: string[] = []
  // As Node does it. Its types do not have this event for `emit`.
  const crash = (error: Error) => (process as EventEmitter).emit('uncaughtExceptionMonitor', error, 'uncaughtException')
  const stop = logCrashes((text) => said.push(text))
  crash(new Error('boom'))
  stop()
  crash(new Error('again'))
  expect(said).toEqual([expect.stringMatching(/^babysit ends because of an error: Error: boom\n.*at /)])
})
