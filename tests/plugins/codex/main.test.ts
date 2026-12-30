// The plugin as a process of its own, with a fake `codex`. The real one is not in its PATH.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse } from 'smol-toml'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { agentClient } from '../../../src/daemon/plugin-clients.js'
import { agentContract, aRun, type AgentWorld, type Does } from '../../contract/agent.contract.js'
import { start } from '../../fakes/plugin-host.js'

const ROOT = join(import.meta.dirname, '../../..')
const PLUGIN = [process.execPath, '--import', join(ROOT, 'tests/fakes/resolve-ts.mjs'), join(ROOT, 'src/plugins/codex/main.ts')]
const FILESYSTEM = 'permissions.babysit.filesystem='

let root: string
const at = (name: string) => join(root, name)
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'bsc-codex-')))
  for (const folder of ['bin', 'home', 'tree', 'tmp']) mkdirSync(at(folder))
  symlinkSync(join(ROOT, 'tests/fakes/codex'), at('bin/codex'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const env = () => ({ PATH: [at('bin'), dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: at('home'), USER: 'olga', LANG: 'en_US.UTF-8', TMPDIR: at('tmp') })
interface Received { readonly args: readonly string[]; readonly prompt: string; readonly schema: unknown; readonly env: Record<string, string>; readonly cwd: string; readonly pids: readonly number[] }
const received = (): Received | null => (existsSync(at('home/given.json')) ? JSON.parse(readFileSync(at('home/given.json'), 'utf8')) : null)

// What the profile on the command line says. Without one, everything is open.
const limitsIn = (args: readonly string[]) => {
  const text = args.find((a) => a.startsWith(FILESYSTEM))?.slice(FILESYSTEM.length)
  if (text === undefined) return { closed: [], open: [], canWrite: true, isSandboxed: false }
  const { v } = parse(`v = ${text}`) as { readonly v: Readonly<Record<string, unknown>> }
  return {
    closed: Object.keys(v).filter((path) => v[path] === 'deny'),
    open: Object.keys(v).filter((path) => v[path] === 'write'),
    canWrite: JSON.stringify(v).includes('"write"'),
    isSandboxed: !args.includes('--sandbox'),
  }
}

const world = (does: Does, more: Readonly<Record<string, string>> = {}): AgentWorld => {
  writeFileSync(at('home/does'), does)
  return {
    handle: start(PLUGIN, { ...more, ...env() }),
    cwd: at('tree'),
    given: () => {
      const got = received()
      return got === null ? null : { prompt: got.prompt, schema: got.schema, env: got.env, pids: got.pids, ...limitsIn(got.args) }
    },
  }
}

agentContract(world, { hasBudget: false, loginNeeds: [] })

describe('the program', () => {
  test('runs in the worktree, and its files are gone afterwards', async () => {
    const w = world('answer')
    expect(await agentClient(w.handle).run(aRun(w.cwd))).toEqual({ ok: true, output: { verdict: 'fine', count: 2 }, usd: null, tokens: { in: 20, out: 10 } })
    const { cwd = '', args = [], env: got = {} } = received() ?? {}
    expect(cwd).toBe(w.cwd)
    // What a job could write by accident is not where the answer is.
    for (const name of ['--output-schema', '-o']) {
      const file = args[args.indexOf(name) + 1] ?? ''
      expect(file).toMatch(new RegExp(`^${at('tmp')}/.`))
      expect([got['TMPDIR'], got['ZDOTDIR'], w.cwd]).not.toContain(dirname(file))
    }
    expect(readdirSync(at('tmp'))).toEqual([])
  })
  // Tests often need one. Where zsh starts, and where the answer is, stays closed.
  test.each([true, false])('may write in its own temporary folder only if it may write at all: %s', async (writable) => {
    const w = world('answer')
    await agentClient(w.handle).run(aRun(w.cwd, { writable }))
    const { args = [], env: got = {} } = received() ?? {}
    expect(got['TMPDIR']).toMatch(new RegExp(`^${at('tmp')}/.`))
    expect(limitsIn(args).open).toEqual(writable ? [got['TMPDIR']] : [])
  })
  // The program refuses a folder that is reached through a link.
  test('gets the real path of a worktree', async () => {
    symlinkSync(at('tree'), at('link'))
    const w = world('answer')
    await agentClient(w.handle).run(aRun(at('link')))
    const { args = [] } = received() ?? {}
    expect(args[args.indexOf('-C') + 1]).toBe(at('tree'))
  })
  test('that is not there is named', async () => {
    rmSync(at('bin/codex'))
    const w = world('answer')
    await expect(agentClient(w.handle).run(aRun(w.cwd))).rejects.toThrow('codex was not found')
    expect(await agentClient(w.handle).check({})).toMatchObject({ ok: false, problems: [{ what: expect.stringContaining('codex was not found') }] })
  })
  test('that does not know the check of the login is a problem too', async () => {
    rmSync(at('bin/codex'))
    writeFileSync(at('bin/codex'), '#!/bin/sh\necho unknown command >&2\nexit 2\n', { mode: 0o755 })
    expect(await agentClient(world('answer').handle).check({})).toMatchObject({ ok: false, problems: [{ fix: expect.stringContaining('Update') }] })
  })
  test('is not started for a worktree that is gone', async () => {
    const w = world('answer')
    await expect(agentClient(w.handle).run(aRun(at('gone')))).rejects.toThrow('there is no folder')
    expect(received()).toBeNull()
  })
  test('is not started for a path that cannot be closed', async () => {
    const w = world('answer')
    await expect(agentClient(w.handle).run(aRun(w.cwd, { denyRead: ['/a/*'] }))).rejects.toThrow('cannot be')
    expect(received()).toBeNull()
  })
  // A job without a sandbox can put anything there. A pipe would never end.
  test.each(['rm "$o"; mkfifo "$o"', 'rm "$o"; ln -s /etc/hosts "$o"', 'rm "$o"', 'rm "$o"; mkdir "$o"'])('with something else in the place of the answer gives bad output: %s', async (change) => {
    rmSync(at('bin/codex'))
    writeFileSync(at('bin/codex'), `#!/bin/sh\nwhile [ "$1" != -o ]; do shift; done; o="$2"; touch "$o"; ${change}\n`, { mode: 0o755 })
    const w = world('answer')
    expect(await agentClient(w.handle).run(aRun(w.cwd))).toMatchObject({ ok: false, why: 'bad_output' })
  })
})
