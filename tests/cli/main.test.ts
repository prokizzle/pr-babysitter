// The real program as processes: the command line, the background program and the GitHub plugin. Only `gh` is not real.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { pathsFor } from '../../src/shared/paths.js'
import { aHome, afterwards, makeClone, type Ran } from '../fakes/babysit.js'
import { fakeGitHub } from '../fakes/github.js'
import { isAlive } from '../fakes/plugin-host.js'

const ROOT = join(import.meta.dirname, '../..')
const NODE_ARGS = ['--disable-warning=ExperimentalWarning', '--import', join(ROOT, 'tests/fakes/resolve-ts.mjs')]

const world = () => {
  const gh = fakeGitHub()
  const home = aHome()
  // The program gives a plugin no FAKE_GH, so this `gh` brings it.
  const bin = join(gh.folder, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nFAKE_GH='${gh.folder}' exec '${join(ROOT, 'tests/fakes/gh')}' "$@"\n`, { mode: 0o755 })
  // Before the real one in PATH, so that no test shows a notification.
  writeFileSync(join(bin, 'osascript'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${gh.folder}/notices'\n`, { mode: 0o755 })
  // Nothing of the owner's environment.
  const env = { PATH: `${bin}:${gh.env.PATH}`, HOME: home, TMPDIR: process.env['TMPDIR'] ?? '/tmp' }
  const launch = (...args: readonly string[]): ChildProcess => {
    const child = spawn(process.execPath, [...NODE_ARGS, join(ROOT, 'src/cli/main.ts'), ...args], { cwd: home, env, stdio: 'pipe' })
    afterwards(async () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const ended = new Promise((resolve) => child.once('exit', resolve))
      child.kill('SIGKILL')
      await ended
    })
    return child
  }
  const run = (...args: readonly string[]): Promise<Ran> =>
    new Promise((resolve) => {
      const child = launch(...args)
      let [out, err] = ['', '']
      child.stdout?.on('data', (d) => { out += String(d) })
      child.stderr?.on('data', (d) => { err += String(d) })
      child.on('close', (code) => resolve({ code: code ?? -1, out, err }))
    })
  const daemon = async (...args: readonly string[]) => {
    const child = launch('daemon', ...args)
    let log = ''
    child.stderr?.on('data', (d) => { log += String(d) })
    await vi.waitFor(() => expect(log).toContain('babysit is running'), 15_000)
    return child
  }
  const notices = () => (existsSync(join(gh.folder, 'notices')) ? readFileSync(join(gh.folder, 'notices'), 'utf8') : '')
  return { gh, home, paths: pathsFor(home), run, daemon, notices }
}
const ended = (child: ChildProcess) => new Promise<number | null>((resolve) => child.once('exit', resolve))

test('a second one is refused, a killed one is replaced, and a stop leaves nothing behind', async () => {
  const w = world()
  const first = await w.daemon()
  expect(await w.run('daemon')).toEqual({ code: 1, out: '', err: `babysit is already running (pid ${first.pid})\n` })
  expect((await w.run('status')).code).toBe(0)

  first.kill('SIGKILL')
  await ended(first)
  expect(existsSync(w.paths.socket)).toBe(true)
  expect(await w.run('status')).toMatchObject({ code: 1, err: 'babysit is not running. Start it with: babysit install\n' })

  const second = await w.daemon()
  expect((await w.run('status')).code).toBe(0)
  const stopped = ended(second)
  second.kill('SIGTERM')
  expect(await stopped).toBe(0)
  expect(existsSync(w.paths.socket)).toBe(false)
  expect(isAlive(second.pid ?? 0)).toBe(false)
}, 60_000)

test('as a service it also writes its log to a file, with why it could not start', async () => {
  const w = world()
  const first = await w.daemon('--log-dir', w.paths.logs)
  expect((await w.run('daemon', '--log-dir', w.paths.logs)).code).toBe(1)
  const messages = readFileSync(join(w.paths.logs, 'babysit.log'), 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l).message)
  expect(messages).toContain(`babysit is running (pid ${first.pid})`)
  expect(messages.at(-1)).toBe(`babysit ends: babysit is already running (pid ${first.pid})`)
}, 60_000)

test('of several that start at the same moment one runs, and the others are refused', async () => {
  const w = world()
  const refused: Ran[] = []
  for (let i = 0; i < 4; i += 1) void w.run('daemon').then((ran) => refused.push(ran))
  await vi.waitFor(() => expect(refused).toHaveLength(3), 20_000)
  for (const ran of refused) expect(ran).toMatchObject({ code: 1, err: expect.stringContaining('already running') })
  await vi.waitFor(async () => expect((await w.run('status')).code).toBe(0), 15_000)
}, 60_000)

test('watches a clone through the real plugin, and writes nothing to GitHub when it only watches', async () => {
  const w = world()
  makeClone(w.home)
  w.gh.answer('repo view', { json: { nameWithOwner: 'octo/app', defaultBranchRef: { name: 'main' } } })
  w.gh.answer('graphql ReadFile', { json: { data: { repository: { object: null } } } })
  await w.daemon()
  expect(await w.run('add', '.', '--watch-only')).toMatchObject({ err: '', out: expect.stringContaining('octo/app is now watched') })
  await vi.waitFor(async () => expect((await w.run('why', 'app#7')).out).toContain('pr.decided'), 20_000)
  expect((await w.run('status')).out).toMatch(/^app .*watch-only$/m)
  expect(w.gh.writes()).toEqual([])
  expect(readFileSync(join(w.paths.config, 'repos.toml'), 'utf8')).toContain('repo = "octo/app"')
}, 60_000)

test('a started program sends a notice through the real desktop plugin', async () => {
  const w = world()
  mkdirSync(w.paths.config, { recursive: true })
  writeFileSync(join(w.paths.config, 'config.toml'), 'colour = "red"')
  await w.daemon()
  await vi.waitFor(() => expect(w.notices()).toContain('babysit has a problem\nNothing is watched'), 20_000)
}, 60_000)
