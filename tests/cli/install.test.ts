// The commands that set up and remove the login service, with a fake launchctl and a home folder of their own.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { pathsFor } from '../../src/shared/paths.js'
import { aHome, runWith } from '../fakes/babysit.js'
import { aMachine, fakeLaunchctl, programsIn } from '../fakes/machine.js'
import { mustHave } from '../fakes/must-have.js'
import { fakeNotifier } from '../fakes/notifier.js'

const SECRET = ['ghp', 'a1B2'.repeat(9)].join('_')

const world = (...programs: readonly string[]) => {
  const home = aHome()
  const launchctl = fakeLaunchctl()
  const bin = programsIn(join(home, 'bin'), ...programs)
  const secret = programsIn(join(home, SECRET))
  const notifier = fakeNotifier()
  const base = aMachine({ path: `${bin}:${secret}`, launchctl: launchctl.run })
  const machine = { ...base, starters: { ...mustHave(base.starters, 'the fake plugins'), startNotifier: notifier.start } }
  const plist = join(home, 'Library/LaunchAgents/dev.babysit.daemon.plist')
  return { home, bin, launchctl, notifier, plist, paths: pathsFor(home), run: (...args: readonly string[]) => runWith(home, args, { machine }) }
}

test('install starts the service with the PATH of now, says what it did not find, and shows no secret', async () => {
  const w = world('gh', 'git', 'jq', 'claude')
  const { code, out, err } = await w.run('install')
  expect({ code, err }).toEqual({ code: 0, err: '' })
  expect(out).toContain('The service is installed. It starts now, and at each login.')
  expect(out).toContain('Not found: codex.')
  expect(out).toContain('babysit doctor')
  const text = readFileSync(w.plist, 'utf8')
  expect(text).toContain(`<string>${w.bin}</string>`)
  expect(text).toContain(`<string>${join(w.paths.state, 'logs')}</string>`)
  expect(`${text}${out}`).not.toContain(SECRET)
  expect(out).toContain('1 folder')
  expect((await w.run('install')).out).toContain('The service is updated.')
  expect(w.launchctl.isLoaded()).toBe(true)
})

// macOS can hide them, and tells nobody.
describe('the test notification of install', () => {
  const HINT = 'You should see a notification now. If not, allow it in System Settings, Notifications, Script Editor.'
  const withConfig = (text: string) => {
    const w = world('gh', 'git', 'jq')
    mkdirSync(w.paths.config, { recursive: true })
    writeFileSync(join(w.paths.config, 'config.toml'), text)
    return w
  }
  test.each([['of somebody who set nothing', ''], ['with an error', 'nonsense = 1\n']])('is sent with a config %s', async (_, text) => {
    const w = withConfig(text)
    const { code, out } = await w.run('install')
    expect(code).toBe(0)
    expect(out).toContain(`${HINT}\n`)
    expect(w.notifier.shown()).toMatchObject([{ plugin: 'macos', title: 'babysit is installed', body: expect.stringContaining('questions') }])
    expect(w.notifier.stopped()).toEqual(['macos'])
  })
  test('is not sent to an owner who chose another notifier', async () => {
    const w = withConfig('[[notify]]\nplugin = "command"\ncommand = ["/usr/bin/true"]\n')
    expect((await w.run('install')).out).not.toContain('System Settings')
    expect(w.notifier.started()).toEqual([])
  })
  test('that fails does not stop the install, and says so', async () => {
    const w = withConfig('')
    w.notifier.beforeShown(() => { throw new Error('fake failure\u001b') })
    const { code, out } = await w.run('install')
    expect(code).toBe(0)
    expect(out).toContain('The service is installed.')
    expect(out).toContain('The test notification could not be sent: fake failure\\u{1b}. See what is wrong with: babysit doctor\n')
    expect(out).not.toContain(HINT)
    expect(w.notifier.stopped()).toEqual(['macos'])
  })
})

test('install changes nothing without a program that babysit needs', async () => {
  const w = world('git', 'jq')
  expect(await w.run('install')).toEqual({ code: 1, out: '', err: 'babysit cannot work without gh, which is in no folder of PATH. Install it, and run again: babysit install\n' })
  expect(existsSync(w.plist)).toBe(false)
  expect(w.launchctl.changes()).toEqual([])
})

test('uninstall keeps config and history, and says where they are', async () => {
  const w = world('gh', 'git', 'jq')
  await w.run('install')
  for (const [folder, file] of [[w.paths.config, 'config.toml'], [w.paths.state, 'journal.db']] as const) {
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, file), 'kept')
  }
  const { code, out } = await w.run('uninstall')
  expect(code).toBe(0)
  expect(out).toContain('The service is removed.')
  expect(out).toContain(w.paths.config)
  expect(out).toContain(w.paths.state)
  expect(existsSync(w.plist)).toBe(false)
  expect(readFileSync(join(w.paths.config, 'config.toml'), 'utf8')).toBe('kept')
  expect(readFileSync(join(w.paths.state, 'journal.db'), 'utf8')).toBe('kept')
  expect(await w.run('uninstall')).toMatchObject({ code: 0, out: expect.stringContaining('There was no service.') })
})
