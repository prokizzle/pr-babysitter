// The commands that set up and remove the login service, with a fake launchctl and a home folder of their own.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { pathsFor } from '../../src/shared/paths.js'
import { fakeAgents, LOGGED_OUT } from '../fakes/agent.js'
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
  const agents = fakeAgents()
  for (const name of ['claude', 'codex'].filter((n) => !programs.includes(n))) agents.says(name, { ok: false, problems: [{ what: `${name} was not found`, fix: `Install ${name}` }] })
  const base = aMachine({ path: `${bin}:${secret}`, launchctl: launchctl.run })
  const machine = { ...base, starters: { ...mustHave(base.starters, 'the fake plugins'), startAgent: agents.start, startNotifier: notifier.start } }
  const plist = join(home, 'Library/LaunchAgents/dev.babysit.daemon.plist')
  return { home, bin, launchctl, notifier, agents, plist, paths: pathsFor(home), run: (...args: readonly string[]) => runWith(home, args, { machine }) }
}

test('install starts the service with the PATH of now, says what it did not find, and shows no secret', async () => {
  const w = world('gh', 'git', 'jq', 'claude')
  const { code, out, err } = await w.run('install')
  expect({ code, err }).toEqual({ code: 0, err: '' })
  expect(out).toContain('The service is installed. It starts now, and at each login.')
  // A program that no agent needs is no news.
  expect(out).not.toContain('Not found')
  expect(out).toContain('babysit doctor')
  const text = readFileSync(w.plist, 'utf8')
  expect(text).toContain(`<string>${w.bin}</string>`)
  expect(text).toContain(`<string>${join(w.paths.state, 'logs')}</string>`)
  expect(`${text}${out}`).not.toContain(SECRET)
  expect(out).toContain('1 folder')
  expect((await w.run('install')).out).toContain('The service is updated.')
  expect(w.launchctl.isLoaded()).toBe(true)
})

describe('install says which agent does the work', () => {
  const LIMIT = 'Codex can read the environment, and so the tokens, of your other running programs.'
  const linesOf = async (w: ReturnType<typeof world>) => (await w.run('install')).out.split('\n')
  test('with only Claude, and nothing about the environment', async () => {
    const lines = await linesOf(world('gh', 'git', 'jq', 'claude'))
    expect(lines).toContain('claude does the work. It gives the second opinions too, because codex was not found.')
    expect(lines.join()).not.toContain(LIMIT)
  })
  test('with both, and what Codex can read, with the way to turn it off, in one line', async () => {
    const w = world('gh', 'git', 'jq', 'claude', 'codex')
    const lines = await linesOf(w)
    expect(lines).toContain('claude does the work. codex gives the second opinions.')
    expect(lines.filter((l) => l.startsWith(LIMIT))).toEqual([expect.stringContaining('add an [[agent]] with name = "codex" and use = "off" to config.toml')])
    expect(w.agents.events().filter((e) => e.startsWith('stop'))).toHaveLength(2)
  })
  describe('and that Codex has no price, in one line', () => {
    const NO_PRICE = /^Codex reports no dollars.*/
    const withConfig = async (text: string, ...programs: readonly string[]) => {
      const w = world('gh', 'git', 'jq', 'claude', ...programs)
      mkdirSync(w.paths.config, { recursive: true })
      writeFileSync(join(w.paths.config, 'config.toml'), text)
      return (await linesOf(w)).filter((l) => NO_PRICE.test(l))
    }
    const codex = (rest: string) => `[[agent]]\nname = "codex"\n${rest}\n`
    test.each([['', 'cheap, mid, strong'], [codex('use = "second-opinion"'), 'mid, strong']])('for the tiers in use, with what to set: %j', async (text, tiers) => {
      const lines = await withConfig(text, 'codex')
      expect(lines).toEqual([expect.stringMatching(new RegExp(`for the tiers ${tiers}\\..*full job_limit_usd.*second opinions.*\`models\` and \`prices\``))])
    })
    test('it names only the tiers without one', async () => {
      expect(await withConfig(codex('prices = { cheap = { in = 1, out = 2 }, strong = { in = 1, out = 2 } }'), 'codex')).toEqual([expect.stringContaining('for the tier mid.')])
    })
    test('and nothing if each tier has one, if Codex is off, or if it cannot be used', async () => {
      const price = '{ in = 1, out = 2 }'
      expect(await withConfig(codex(`prices = { cheap = ${price}, mid = ${price}, strong = ${price} }`), 'codex')).toEqual([])
      expect(await withConfig(codex('use = "off"'), 'codex')).toEqual([])
      expect(await withConfig('')).toEqual([])
    })
  })
  test('and which models Codex has, also that it has only a small one for hard work', async () => {
    const w = world('gh', 'git', 'jq', 'claude', 'codex')
    const small = { model: 'tiny', isSmall: true }
    w.agents.says('codex', { ok: true, problems: [], models: { defaults: { cheap: small, mid: small, strong: small }, prices: { tiny: { in: 1, out: 2 } } } })
    const lines = await linesOf(w)
    expect(lines.filter((l) => l.startsWith('Codex uses'))).toEqual(['Codex uses these models: tiny for cheap, tiny for mid, tiny for strong'])
    expect(lines.filter((l) => l.includes('offers only the small model tiny'))).toHaveLength(1)
    expect(lines.join()).not.toContain('Codex reports no dollars')
  })
  test('without any, it says how to repair each, and installs all the same', async () => {
    const w = world('gh', 'git', 'jq', 'claude')
    w.agents.says('claude', LOGGED_OUT)
    const { code, out } = await w.run('install')
    expect(code).toBe(0)
    expect(out).toContain('No agent can be used yet, so PRs that need one wait. claude: it is not logged in. Run: login. codex was not found. Install codex.\n')
  })
  test('and nothing with a config that is wrong, which doctor names', async () => {
    const w = world('gh', 'git', 'jq', 'claude')
    mkdirSync(w.paths.config, { recursive: true })
    writeFileSync(join(w.paths.config, 'config.toml'), 'nonsense = 1\n')
    expect((await w.run('install')).out).not.toContain('does the work')
    expect(w.agents.events()).toEqual([])
  })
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
