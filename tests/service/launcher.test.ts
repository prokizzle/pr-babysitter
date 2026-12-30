// What the login service starts, run as launchd runs it: with fake Nodes, and a fake osascript in the place of the real one.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { installService, uninstallService } from '../../src/service/launchd.js'
import { pathsFor } from '../../src/shared/paths.js'
import { aHome } from '../fakes/babysit.js'
import { fakeLaunchctl, programsIn } from '../fakes/machine.js'

const OSASCRIPT = '/usr/bin/osascript'

// It says its version, and otherwise prints how it was started.
const aNode = (folder: string, version: string): string => {
  const file = join(programsIn(folder), 'node')
  writeFileSync(file, `#!/bin/sh\nif [ "$1" = --version ]; then echo v${version}; exit; fi\necho "${version}"\nprintf '%s\\n' "$@"\n`, { mode: 0o755 })
  return file
}

const world = async () => {
  const home = aHome()
  const paths = pathsFor(home)
  const stored = aNode(join(home, 'my tools', '24.13.0'), '24.13.0')
  const script = join(home, 'babysit.js')
  writeFileSync(script, '')
  const [first, second] = [join(home, 'first'), join(home, 'second')]
  programsIn(first)
  programsIn(second)
  const shown = join(home, 'shown')
  const osascript = join(home, 'osascript')
  writeFileSync(osascript, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${shown}'\n`, { mode: 0o755 })
  const host = { home, uid: 501, launchctl: fakeLaunchctl().run, wait: async () => {} }
  await installService(host, { node: stored, script, path: `${first}:${second}`, logDir: paths.logs, launcher: paths.launcher })
  const file = join(home, 'Library/LaunchAgents/dev.babysit.daemon.plist')
  const run = () => {
    const { ProgramArguments: args, EnvironmentVariables: env } = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }))
    const [program, ...rest] = args.map((arg: string) => (arg === OSASCRIPT ? osascript : arg))
    const { status, stdout, error } = spawnSync(program, rest, { env, encoding: 'utf8' })
    return { status, out: stdout ?? '', error: error?.message ?? null }
  }
  const notices = () => (existsSync(shown) ? readFileSync(shown, 'utf8').trimEnd().split('\n') : [])
  return { home, paths, host, stored, script, first, second, run, notices }
}
type World = Awaited<ReturnType<typeof world>>
const started = ({ script, paths }: World, version: string) =>
  ({ status: 0, error: null, out: [version, '--disable-warning=ExperimentalWarning', script, 'daemon', '--log-dir', paths.logs, ''].join('\n') })

test('the Node of the install is started as long as it is there', async () => {
  const w = await world()
  aNode(w.first, '24.99.0')
  expect(w.run()).toEqual(started(w, '24.13.0'))
  expect(w.notices()).toEqual([])
})
test('when an update removed it, or put another version in its place, the first good one in PATH is started', async () => {
  const w = await world()
  aNode(w.first, '26.1.0')
  aNode(w.second, '24.14.1')
  rmSync(w.stored)
  expect(w.run()).toEqual(started(w, '24.14.1'))
  aNode(join(w.stored, '..'), '26.1.0')
  expect(w.run()).toEqual(started(w, '24.14.1'))
  expect(w.notices()).toEqual([])
})
test('without a good one it fails, and tells the owner once a day what to do', async () => {
  const w = await world()
  rmSync(w.stored)
  aNode(w.first, '22.1.0')
  for (let i = 0; i < 3; i += 1) expect(w.run()).toEqual({ status: 1, out: '', error: null })
  expect(w.notices()).toEqual([expect.stringMatching(/Node 24.*babysit install/)])
  writeFileSync(join(w.paths.state, 'launch-notice'), '2026-01-01\n')
  w.run()
  expect(w.notices()).toHaveLength(2)
})
test('a program that was moved is told of too', async () => {
  const w = await world()
  rmSync(w.script)
  expect(w.run().status).toBe(1)
  expect(w.notices()).toEqual([expect.stringMatching(/not where it was.*babysit install/)])
})
test('what cannot be noted is not shown, because it would come again every few seconds', async () => {
  const w = await world()
  rmSync(w.stored)
  programsIn(join(w.paths.state, 'launch-notice'))
  expect(w.run().status).toBe(1)
  expect(w.notices()).toEqual([])
})
test('only its owner may change it, and an uninstall removes it', async () => {
  const w = await world()
  expect(statSync(w.paths.launcher).mode & 0o777).toBe(0o600)
  expect(statSync(w.paths.state).mode & 0o777).toBe(0o700)
  await uninstallService(w.host)
  expect(existsSync(w.paths.launcher)).toBe(false)
})
