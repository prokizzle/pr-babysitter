import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { notifierClient } from '../../../src/daemon/plugin-clients.js'
import { runProgram } from '../../../src/shared/run-program.js'
import { aNotice, notifierContract } from '../../contract/notifier.contract.js'
import { isAlive, start } from '../../fakes/plugin-host.js'

const ROOT = join(import.meta.dirname, '../../..')
const PLUGIN = [process.execPath, '--import', join(ROOT, 'tests/fakes/resolve-ts.mjs'), join(ROOT, 'src/plugins/command/main.ts')]
const env = { PATH: '/usr/bin:/bin' }

let folder: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'babysit-command-')) })
afterEach(() => rmSync(folder, { recursive: true }))
const at = (name: string) => join(folder, name)
const received = () =>
  existsSync(at('out')) ? readFileSync(at('out'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []

notifierContract(() => {
  const hook = `if [ -e '${at('broken')}' ]; then echo "fake failure" >&2; exit 3; fi; cat >> '${at('out')}'`
  // The name of the program is in the error.
  writeFileSync(at('fake-hook'), `#!/bin/sh\n${hook}\n`, { mode: 0o755 })
  return {
    start: () => start([...PLUGIN, at('fake-hook')], env),
    shown: received,
    breakIt: () => writeFileSync(at('broken'), ''),
  }
})

describe('the command', () => {
  test('gets the whole event as JSON on its standard input, and its arguments as they are', async () => {
    const hostile = '$(touch x); "a b" *'
    writeFileSync(at('hook'), `#!/bin/sh\nprintf '%s' "$1" > '${at('arg')}'\ncat >> '${at('out')}'\n`, { mode: 0o755 })
    const notice = aNotice({ event: 'pr.merged' })
    await notifierClient(start([...PLUGIN, at('hook'), hostile], env)).notify(notice)
    expect(received()).toEqual([notice])
    expect(readFileSync(at('arg'), 'utf8')).toBe(hostile)
  })
  test('may leave its input unread', async () => {
    const client = notifierClient(start([...PLUGIN, 'true'], env))
    expect(await client.notify(aNotice({ body: 'x'.repeat(1_000_000) }))).toEqual({})
  })
  test.each([['/no/such/hook'], ['no-such-hook']])('that is not there is named: %s', async (name) => {
    const client = notifierClient(start([...PLUGIN, name], env))
    await expect(client.notify(aNotice())).rejects.toThrow(name)
    expect(await client.check({})).toMatchObject({ ok: false, problems: [{ what: expect.stringContaining(name) }] })
  })
  test('that is missing altogether is a problem too', async () => {
    const client = notifierClient(start(PLUGIN, env))
    expect((await client.check({})).ok).toBe(false)
    await expect(client.notify(aNotice())).rejects.toThrow('command')
  })
  test('ends with the plugin, and so does what it started', async () => {
    writeFileSync(at('hook'), `#!/bin/sh\nsleep 60 &\necho $! > '${at('pid')}'\nwait\n`, { mode: 0o755 })
    const handle = start([...PLUGIN, at('hook')], env)
    const call = notifierClient(handle).notify(aNotice()).catch((error: Error) => error.message)
    await vi.waitFor(() => expect(readFileSync(at('pid'), 'utf8')).toMatch(/\d\n/), 10_000)
    await handle.stop()
    expect(await call).toContain('stopped')
    await vi.waitFor(() => expect(isAlive(Number(readFileSync(at('pid'), 'utf8')))).toBe(false), 5000)
  })
})

describe('a program that takes too long', () => {
  const options = { env, input: '', signal: new AbortController().signal }
  test('is killed with everything it started', async () => {
    const script = `trap '' TERM; sleep 60 & echo $! > '${at('pid')}'; wait`
    await expect(runProgram(['sh', '-c', script], { ...options, limitMs: 500 })).rejects.toThrow('0.5 s')
    await vi.waitFor(() => expect(isAlive(Number(readFileSync(at('pid'), 'utf8')))).toBe(false), 5000)
  })
  test('is not waited for when it only left something behind', async () => {
    const began = Date.now()
    await runProgram(['sh', '-c', 'sleep 5 &'], { ...options, limitMs: 10_000 })
    expect(Date.now() - began).toBeLessThan(4000)
  })
  test('is not started when nobody waits any more', async () => {
    const signal = AbortSignal.abort(new Error('nobody waits'))
    await expect(runProgram(['touch', at('x')], { ...options, signal, limitMs: 1000 })).rejects.toThrow('nobody waits')
    expect(existsSync(at('x'))).toBe(false)
  })
})
