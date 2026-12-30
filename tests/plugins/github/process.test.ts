import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { createForge } from '../../../src/plugins/github/forge.js'
import { run } from '../../../src/plugins/github/process.js'
import { temporaryFolder } from '../../fakes/github.js'
import { isAlive } from '../../fakes/plugin-host.js'

const env = { PATH: process.env['PATH'] }
const { signal } = new AbortController()

describe('run', () => {
  test('gives the output, also of a program that fails', async () => {
    expect(await run('sh', ['-c', 'cat; echo oops >&2; exit 3'], { env, signal, input: 'in' }))
      .toEqual({ code: 3, stdout: 'in', stderr: 'oops\n' })
  })
  test('arguments are never read by a shell', async () => {
    const odd = '$(echo x); `echo y` "z" *'
    expect((await run('printf', ['%s', odd], { env, signal })).stdout).toBe(odd)
  })
  test('a program that does not read its input', async () =>
    expect((await run('true', [], { env, signal, input: 'x'.repeat(1_000_000) })).code).toBe(0))
  test('a missing program is named', async () =>
    await expect(run('no-such-program', [], { env, signal })).rejects.toThrow('no-such-program was not found'))
  test('a program that is ended from outside has failed', async () =>
    expect((await run('sh', ['-c', 'kill -9 $$'], { env, signal })).code).not.toBe(0))
  test('when it is cancelled, everything that it started ends too', async () => {
    const file = join(temporaryFolder(), 'pids')
    const stop = new AbortController()
    const running = run('sh', ['-c', `sleep 60 & echo $$ $! > '${file}'; wait`], { env, signal: stop.signal })
    const rejected = expect(running).rejects.toThrow()
    await vi.waitFor(() => expect(existsSync(file) && readFileSync(file, 'utf8')).toMatch(/\d+ \d+\n/))
    const pids = readFileSync(file, 'utf8').trim().split(' ').map(Number)
    stop.abort()
    await rejected
    await vi.waitFor(() => expect(pids.some(isAlive)).toBe(false))
  })
  test('nothing starts after a cancel', async () => {
    const stop = new AbortController()
    stop.abort()
    const file = join(temporaryFolder(), 'mark')
    await expect(run('touch', [file], { env, signal: stop.signal })).rejects.toThrow()
    expect(existsSync(file)).toBe(false)
  })
})

describe('the check of the tools', () => {
  test('names each one that is missing or broken, and how to get it', async () => {
    const bin = temporaryFolder()
    writeFileSync(join(bin, 'git'), '#!/bin/sh\necho broken >&2\nexit 1\n')
    chmodSync(join(bin, 'git'), 0o755)
    const { ok, problems } = await createForge({ PATH: bin }).check({}, signal)
    expect(ok).toBe(false)
    expect(problems.map((p) => p.what)).toEqual([
      expect.stringContaining('gh was not found'), expect.stringContaining('git does not work: broken'),
      expect.stringContaining('jq was not found'),
    ])
  })
})
