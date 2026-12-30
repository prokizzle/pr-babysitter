// The login service. No test calls the real launchctl or writes to the real home folder.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { installService, launchctlAt, LABEL, plist, serviceState, uninstallService, type ServiceProgram } from '../../src/service/launchd.js'
import { pathsFor } from '../../src/shared/paths.js'
import { aHome } from '../fakes/babysit.js'
import { fakeLaunchctl } from '../fakes/machine.js'

const SECRET = ['ghp', 'a1B2'.repeat(9)].join('_')
const PROGRAM: ServiceProgram = { launcher: '/Users/x/.local/state/babysit/launch.sh', node: '/opt/node/bin/node', script: '/opt/babysit/dist/cli/main.js', path: '/opt/homebrew/bin:/usr/bin:/bin', logDir: '/Users/x/.local/state/babysit/logs' }
// As macOS itself reads it.
const readAs = (text: string) => JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: text, encoding: 'utf8' }))

describe('the plist', () => {
  test('starts at login and again after a failure only, with absolute paths, a PATH and a folder for the log', () => {
    expect(readAs(plist(PROGRAM))).toMatchObject({
      Label: 'dev.babysit.daemon', RunAtLoad: true, KeepAlive: { SuccessfulExit: false },
      ProgramArguments: ['/bin/sh', PROGRAM.launcher, PROGRAM.node, PROGRAM.script, PROGRAM.logDir, '/usr/bin/osascript'],
      EnvironmentVariables: { PATH: PROGRAM.path },
      // What the system itself catches is not redacted.
      StandardOutPath: '/dev/null', StandardErrorPath: '/dev/null',
    })
  })
  test('takes names with special characters', () => {
    const node = `/a & b/<n>/"node'`
    expect(readAs(plist({ ...PROGRAM, node })).ProgramArguments[2]).toBe(node)
  })
  test('leaves out of PATH what looks like a secret, what is no absolute path, and what is there twice', () => {
    const text = plist({ ...PROGRAM, path: `/usr/bin:/tools/${SECRET}/bin:bin:.::/bin:/usr/bin:/x\u0001y` })
    expect(text).not.toContain(SECRET)
    expect(readAs(text).EnvironmentVariables.PATH).toBe('/usr/bin:/bin')
  })
  test('is not made with another path that holds a secret, or that is not absolute', () => {
    for (const bad of [{ node: `/x/${SECRET}/node` }, { logDir: `/x/${SECRET}` }, { script: 'dist/main.js' }, { launcher: 'launch.sh' }]) {
      expect(() => plist({ ...PROGRAM, ...bad })).toThrow(/cannot be used/)
      expect(() => plist({ ...PROGRAM, ...bad })).not.toThrow(SECRET)
    }
  })
})

const world = () => {
  const home = aHome()
  const file = join(home, 'Library/LaunchAgents', `${LABEL}.plist`)
  const launchctl = fakeLaunchctl()
  const program = { ...PROGRAM, launcher: pathsFor(home).launcher }
  return { home, file, launchctl, program, host: { home, uid: 501, launchctl: launchctl.run, wait: async () => {} } }
}

describe('install', () => {
  test('writes the plist for its owner only, and loads it', async () => {
    const w = world()
    expect(await installService(w.host, w.program)).toEqual({ isNew: true })
    expect(readFileSync(w.file, 'utf8')).toBe(plist(w.program))
    expect(statSync(w.file).mode & 0o777).toBe(0o600)
    expect(readdirSync(join(w.home, 'Library/LaunchAgents'))).toEqual([`${LABEL}.plist`])
    expect(w.launchctl.changes()).toEqual([`bootstrap gui/501 ${w.file}`])
  })
  test('twice updates it: the old one has ended before the new one is loaded', async () => {
    const w = world()
    await installService(w.host, w.program)
    w.launchctl.endsAfter(3)
    expect(await installService(w.host, { ...w.program, node: '/new/node' })).toEqual({ isNew: false })
    expect(readFileSync(w.file, 'utf8')).toContain('<string>/new/node</string>')
    expect(w.launchctl.changes()).toEqual([`bootstrap gui/501 ${w.file}`, `bootout gui/501/${LABEL}`, `bootstrap gui/501 ${w.file}`])
    expect(w.launchctl.isLoaded()).toBe(true)
  })
  test('says what launchctl said if it does not take it, without secrets', async () => {
    const w = world()
    w.launchctl.fails('bootstrap', 5, `Bootstrap failed: 5: ${SECRET}`)
    const failure = await installService(w.host, w.program).catch(String)
    expect(failure).toContain('Bootstrap failed: 5: [redacted]')
    expect(failure).toContain('babysit install')
  })
  test('gives up if the old one does not end, or cannot be told to', async () => {
    const w = world()
    await installService(w.host, w.program)
    w.launchctl.endsAfter(Infinity)
    await expect(installService(w.host, w.program)).rejects.toThrow('did not end')
    w.launchctl.fails('bootout', 1, 'not permitted')
    await expect(uninstallService(w.host)).rejects.toThrow('not permitted')
    expect(existsSync(w.file)).toBe(true)
  })
})

describe('uninstall', () => {
  test('ends the service and removes the plist, and does nothing the second time', async () => {
    const w = world()
    await installService(w.host, w.program)
    expect(await uninstallService(w.host)).toEqual({ wasThere: true })
    expect(existsSync(w.file)).toBe(false)
    expect(w.launchctl.isLoaded()).toBe(false)
    expect(await uninstallService(w.host)).toEqual({ wasThere: false })
  })
})

describe('the state', () => {
  test('tells what is installed, and whether it is loaded', async () => {
    const w = world()
    expect(await serviceState(w.host)).toEqual({ installed: 'no', isLoaded: false, trouble: null })
    const odd = { ...w.program, node: '/a & b/<n>/"node' }
    await installService(w.host, odd)
    expect(await serviceState(w.host)).toEqual({ installed: odd, isLoaded: true, trouble: null })
    // The second one is by a version that started Node itself.
    for (const other of ['something else', plist(odd).replace(/<string>\/bin\/sh<\/string>\s*<string>[^<]*<\/string>/, '')]) {
      writeFileSync(w.file, other)
      expect(await serviceState(w.host)).toEqual({ installed: 'unreadable', isLoaded: true, trouble: null })
    }
  })
  test('of a file or a folder without the right to read it is unreadable, and not "no"', async () => {
    const w = world()
    await installService(w.host, w.program)
    chmodSync(w.file, 0o000)
    expect(await serviceState(w.host)).toEqual({ installed: 'unreadable', isLoaded: true, trouble: null })
    const folder = join(w.file, '..')
    chmodSync(folder, 0o000)
    try {
      expect(await serviceState(w.host)).toEqual({ installed: 'unreadable', isLoaded: true, trouble: null })
    } finally {
      chmodSync(folder, 0o755)
    }
  })
})

test('launchctl is run with its arguments as they are, and its code and error text come back', async () => {
  const folder = join(aHome(), 'bin')
  mkdirSync(folder)
  const program = join(folder, 'launchctl')
  writeFileSync(program, '#!/bin/sh\necho out\necho "$1|$2" >&2\nexit 113\n')
  chmodSync(program, 0o755)
  expect(await launchctlAt(program)(['print', 'a b; c'])).toEqual({ code: 113, error: 'print|a b; c\n' })
  expect(await launchctlAt('/usr/bin/true')([])).toEqual({ code: 0, error: '' })
  await expect(launchctlAt('/no/launchctl')([])).rejects.toThrow('/no/launchctl')
})
