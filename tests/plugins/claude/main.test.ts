// The plugin as a process of its own, with a fake `claude`. The real one is not in its PATH.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { agentClient } from '../../../src/daemon/plugin-clients.js'
import { agentContract, aRun, type AgentWorld, type Does } from '../../contract/agent.contract.js'
import { isAlive, start } from '../../fakes/plugin-host.js'

const ROOT = join(import.meta.dirname, '../../..')
const PLUGIN = [process.execPath, '--import', join(ROOT, 'tests/fakes/resolve-ts.mjs'), join(ROOT, 'src/plugins/claude/main.ts')]

let root: string
const at = (name: string) => join(root, name)
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'bsc-claude-')))
  for (const folder of ['bin', 'home', 'tree', 'tmp']) mkdirSync(at(folder))
  symlinkSync(join(ROOT, 'tests/fakes/claude'), at('bin/claude'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const env = () => ({ PATH: [at('bin'), dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: at('home'), USER: 'olga', LANG: 'en_US.UTF-8', TMPDIR: at('tmp') })
interface Received { readonly args: readonly string[]; readonly prompt: string; readonly env: Record<string, string>; readonly cwd: string; readonly pids: readonly number[] }
const received = (): Received | null => (existsSync(at('home/given.json')) ? JSON.parse(readFileSync(at('home/given.json'), 'utf8')) : null)

const world = (does: Does, more: Readonly<Record<string, string>> = {}): AgentWorld => {
  writeFileSync(at('home/does'), does)
  return {
    handle: start(PLUGIN, { ...more, ...env() }),
    cwd: at('tree'),
    given: () => {
      const got = received()
      if (got === null) return null
      const value = (name: string) => got.args[got.args.indexOf(name) + 1] ?? ''
      const { sandbox } = JSON.parse(value('--settings'))
      return {
        prompt: got.prompt, schema: JSON.parse(value('--json-schema')), env: got.env, pids: got.pids,
        closed: sandbox.filesystem.denyRead, canWrite: value('--tools').includes('Write'), isSandboxed: sandbox.enabled,
      }
    },
  }
}

agentContract(world, { hasBudget: true, loginNeeds: [] })

describe('the program', () => {
  test('runs in the worktree, with folders of its own that are gone afterwards', async () => {
    const w = world('answer')
    await agentClient(w.handle).run(aRun(w.cwd))
    const { cwd = '', env: got = {} } = received() ?? {}
    expect(cwd).toBe(w.cwd)
    expect(got['TMPDIR']).toMatch(new RegExp(`^${at('tmp')}/.`))
    expect(got['ZDOTDIR']).not.toBe(got['TMPDIR'])
    expect(readdirSync(at('tmp'))).toEqual([])
  })
  // Of the shells that it can start, only zsh can be told to leave the startup files of the owner alone.
  test('starts zsh, whatever the shell of the owner is', async () => {
    const w = world('answer', { SHELL: '/bin/bash' })
    await agentClient(w.handle).run(aRun(w.cwd))
    expect(received()?.env['SHELL']).toBe('/bin/zsh')
  })
  test('that is not there is named', async () => {
    rmSync(at('bin/claude'))
    const w = world('answer')
    await expect(agentClient(w.handle).run(aRun(w.cwd))).rejects.toThrow('claude was not found')
    expect(await agentClient(w.handle).check({})).toMatchObject({ ok: false, problems: [{ what: expect.stringContaining('claude was not found') }] })
  })
  test('that does not know the check of the login is a problem too', async () => {
    rmSync(at('bin/claude'))
    writeFileSync(at('bin/claude'), '#!/bin/sh\necho unknown command\nexit 1\n', { mode: 0o755 })
    expect(await agentClient(world('answer').handle).check({})).toMatchObject({ ok: false, problems: [{ fix: expect.stringContaining('Update') }] })
  })
  test('is not started for a worktree that is gone', async () => {
    const w = world('answer')
    await expect(agentClient(w.handle).run(aRun(at('gone')))).rejects.toThrow('there is no folder')
    expect(received()).toBeNull()
  })
  test('is not started for a path that cannot be closed', async () => {
    const w = world('answer')
    await expect(agentClient(w.handle).run(aRun(w.cwd, { denyRead: ['/a/*'] }))).rejects.toThrow('cannot be closed')
    expect(received()).toBeNull()
  })
  test.each([['SIGTERM', 1], ['SIGINT', 1], ['SIGTERM', 2], ['SIGINT', 2]] as const)('ends when the plugin alone gets %s, %i times', async (signal, times) => {
    writeFileSync(at('home/does'), 'hang')
    const [node = '', ...args] = PLUGIN
    const plugin = spawn(node, args, { env: env(), stdio: ['pipe', 'ignore', 'inherit'] })
    const exited = new Promise((resolve) => plugin.once('exit', resolve))
    try {
      plugin.stdin.write(`${JSON.stringify({ id: 1, method: 'run', params: aRun(at('tree')) })}\n`)
      await vi.waitFor(() => expect(received()?.pids).toHaveLength(2), 10_000)
      plugin.kill(signal)
      // The first one is at work: the program has ended, and what it started has not.
      const [program = 0] = received()?.pids ?? []
      if (times === 2) await vi.waitFor(() => expect(isAlive(program)).toBe(false), 10_000).then(() => plugin.kill(signal))
      await exited
      expect(received()?.pids.filter(isAlive)).toEqual([])
      expect(readdirSync(at('tmp'))).toEqual([])
    } finally {
      plugin.kill('SIGKILL')
      for (const pid of received()?.pids ?? []) if (isAlive(pid)) process.kill(pid, 'SIGKILL')
    }
  }, 30_000)
})
