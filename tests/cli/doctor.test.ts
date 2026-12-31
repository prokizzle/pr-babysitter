// `babysit doctor` against the whole program, with a fake forge, fake agents and a fake launchctl. No real login is read.
import { chmodSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, test, vi } from 'vitest'
import type { Machine } from '../../src/cli/context.js'
import { PluginError, type PluginHandle } from '../../src/daemon/plugin-host.js'
import type { CheckReport } from '../../src/core/ports.js'
import type { PluginKind } from '../../src/protocol/messages.js'
import { aBabysit, aHome, makeClone, runWith } from '../fakes/babysit.js'
import { fakeAgents, LOGGED_OUT } from '../fakes/agent.js'
import { asPlugin } from '../fakes/forge.js'
import { aMachine, fakeLaunchctl, programsIn } from '../fakes/machine.js'

const APP = 'a/app'
const SECRET = ['ghp', 'a1B2'.repeat(9)].join('_')
const HOUR = 3_600_000
const CODEX_LIMIT = /also in a job that only reads, Codex can read the environment, and so the tokens, of your other running programs/

const NO_CODEX: CheckReport = { ok: false, problems: [{ what: 'codex was not found', fix: 'Install Codex' }] }
const OFF = '[[agent]]\nname = "codex"\nuse = "off"\n'

const saysHello = (handle: PluginHandle, kind: PluginKind, name: string): PluginHandle =>
  ({ ...handle, hello: { protocol: 1, kind, name, version: '0.1.0' } })

interface Setup {
  readonly settings?: string
  readonly programs?: readonly string[]
  readonly machine?: Partial<Machine>
  readonly isInstalled?: boolean
}

// Everything is fine, but for what a test changes.
const setUp = async ({ settings = '', programs = ['gh', 'git', 'jq', 'claude'], machine = {}, isInstalled = true }: Setup = {}) => {
  const b = await aBabysit([APP], settings)
  await b.run('add', b.clone(APP))
  const bin = programsIn(join(b.home, 'bin'), 'gh', 'git', 'jq', 'claude', 'codex', 'node', 'main.js')
  const launchctl = fakeLaunchctl()
  // Apart from those that the background program starts.
  const agents = fakeAgents()
  if (!programs.includes('codex')) agents.says('codex', NO_CODEX)
  const own = aMachine({
    node: join(bin, 'node'), script: join(bin, 'main.js'), path: bin, launchctl: launchctl.run,
    starters: {
      startForge: () => saysHello(asPlugin(b.fake.forge), 'forge', 'github'),
      startAgent: (target) => saysHello(agents.start(target), 'agent', target.name),
      startNotifier: (target, log) => saysHello(b.notifier.start(target, log), 'notifier', target.plugin),
    },
    ...machine,
  })
  const on = (...args: readonly string[]) => runWith(b.home, args, { machine: own, now: b.clock.now })
  if (isInstalled) await on('install')
  for (const name of ['gh', 'git', 'jq', 'claude', 'codex'].filter((p) => !programs.includes(p))) rmSync(join(bin, name))
  await vi.waitFor(async () => expect(JSON.parse((await b.run('status', '--json')).out).repos[0]?.checkedAt).not.toBeNull(), 5000)
  return { ...b, bin, launchctl, agents, own, on, doctor: (...args: readonly string[]) => on('doctor', ...args) }
}
const failures = (out: string) => out.split('\n').filter((l) => l.startsWith('FAIL'))

describe('when all is well', () => {
  test('there is one line for each check, and the code is 0', async () => {
    const w = await setUp()
    const { code, out, err } = await w.doctor()
    expect(failures(out)).toEqual([])
    expect({ code, err }).toEqual({ code: 0, err: '' })
    for (const line of [
      /^ok    Node 24\.13\.0/m, /^ok    gh, git and jq work, and GitHub accepts the login$/m, /^ok    claude works, and has a login$/m,
      /^ok    osascript runs\. Whether macOS shows its notifications can only be seen on the screen\.$/m, /^ok    Plugins: github 0\.1\.0, claude 0\.1\.0, codex 0\.1\.0, macos 0\.1\.0$/m, /^ok    The config is valid$/m,
      /^ok    a\/app: its clone is at /m, /^ok    a\/app: \.babysit\.toml: there is none$/m, /^ok    a\/app: last checked 0 min ago$/m,
      /^ok    The service is installed and loaded$/m, /^ok    The background program answers$/m,
      /^note  Claude: .*Claude Code 2\.1\.358/m,
    ]) expect(out).toMatch(line)
  })
  test('JSON has the same', async () => {
    const w = await setUp()
    const { checks } = JSON.parse((await w.doctor('--json')).out)
    expect(checks).toContainEqual({ status: 'ok', what: 'The config is valid', fix: null })
  })
  test('another Node of the service is named if it is a good one, and its own is not asked twice', async () => {
    const w = await setUp()
    const versionOf = async () => '24.14.0'
    const { code, out } = await runWith(w.home, ['doctor'], { machine: { ...w.own, node: '/opt/other/bin/node', versionOf }, now: w.clock.now })
    expect(code).toBe(0)
    expect(out).toContain(`ok    The service starts Node 24.14.0`)
    const never = async () => { throw new Error('asked') }
    expect((await runWith(w.home, ['doctor'], { machine: { ...w.own, versionOf: never }, now: w.clock.now })).code).toBe(0)
  })
  test('nothing is changed, and every plugin that it started is stopped', async () => {
    const w = await setUp()
    const before = w.launchctl.changes()
    const { length } = w.agents.events()
    await w.doctor()
    expect(w.launchctl.changes()).toEqual(before)
    expect(w.agents.events().slice(length).toSorted()).toEqual(['start claude', 'start codex', 'stop claude', 'stop codex'])
    expect(w.fake.effects()).toEqual([])
  })
})

const WORKS = ['gh', 'git', 'jq', 'claude', 'codex']
const TURN_OFF = 'add an [[agent]] with name = "codex" and use = "off" to config.toml'

describe('the agents, when the owner chose none', () => {
  test('one that is not there is a note and no failure, and it is said who does the work', async () => {
    const w = await setUp()
    const { code, out } = await w.doctor()
    expect(code).toBe(0)
    expect(out).toMatch(/^note  codex was not found\. That is no problem, because claude works\. To use it too: Install Codex$/m)
    expect(out).toMatch(/^note  claude does the work\. It gives the second opinions too, because codex was not found$/m)
    // It is said only once.
    expect(out).not.toContain('The service cannot find')
  })
  test('so too for the other one, and the limit of Codex comes with a way out', async () => {
    const w = await setUp({ programs: WORKS })
    w.agents.says('claude', LOGGED_OUT)
    const { code, out } = await w.doctor()
    expect(code).toBe(0)
    expect(out).toMatch(/^note  codex does the work, because claude: it is not logged in\./m)
    expect(out).toMatch(CODEX_LIMIT)
    expect(out).toContain(TURN_OFF)
  })
  test('Codex without prices is a note while it can be used, also if it only gives second opinions', async () => {
    const NO_PRICE = /^note  Codex reports no dollars.*tiers cheap, mid, strong.*full job_limit_usd.*`models` and `prices`/m
    const { out } = await (await setUp({ programs: WORKS })).doctor()
    expect(out).toMatch(/^note  claude does the work\. codex gives the second opinions$/m)
    expect(out).toMatch(NO_PRICE)
    expect((await (await setUp()).doctor()).out).not.toMatch(NO_PRICE)
  })
  test('without any, each one is a failure', async () => {
    const w = await setUp()
    w.agents.says('claude', LOGGED_OUT)
    const { code, out } = await w.doctor()
    expect(code).toBe(1)
    expect(failures(out)).toEqual(['FAIL  claude: it is not logged in', 'FAIL  codex was not found'])
    expect(out).toContain('Fix: Run: login\n')
    expect(out).toContain('note  no agent can be used: claude: it is not logged in; codex was not found')
  })
  test('one that only the service cannot find does no work, and is a note', async () => {
    const w = await setUp({ programs: WORKS })
    rmSync(join(w.bin, 'claude'))
    const { code, out } = await w.doctor()
    expect(code).toBe(0)
    expect(out).toMatch(/^note  codex does the work, because the service cannot find claude in its PATH\./m)
  })
  test('the last runs count, which only the background program knows', async () => {
    const w = await setUp({ programs: WORKS })
    const db = new DatabaseSync(join(w.paths.state, 'journal.db'))
    const add = db.prepare("INSERT INTO events (at, repo, pr, type, action_id, reason, data) VALUES (?, '', NULL, 'agent.ran', NULL, 'r', ?)")
    for (let n = 0; n < 4; n += 1) add.run(w.clock.now() - 1000, JSON.stringify({ agent: 'claude', why: 'crash', repo: APP, pr: 1, kind: 'decide', problem: 'p' }))
    db.close()
    expect((await w.doctor()).out).toMatch(/^note  codex does the work, because claude failed 4 of its last 4 runs\. claude gives the second opinions$/m)
    const { agents } = JSON.parse((await w.run('status', '--json')).out)
    expect(agents).toMatchObject({ work: 'codex', secondOpinions: 'claude', isUsual: false, agents: [{ name: 'claude', runs: 4, faults: 4 }, { name: 'codex' }] })
    expect((await w.run('status')).out).toMatch(/^Agents: codex does the work, because claude failed/m)
  })
})
describe('an agent', () => {
  test('that is off is not started, and the limit of Codex is named all the same', async () => {
    const w = await setUp({ settings: OFF })
    const { out } = await w.doctor()
    expect(w.agents.events().join()).not.toContain('codex')
    expect(out).toMatch(CODEX_LIMIT)
    expect(out).toContain('Codex is off')
  })
  test('that the owner named fails as ever, also while another one works', async () => {
    const w = await setUp({ settings: '[[agent]]\nname = "codex"\nuse = "everything"\n' })
    const { code, out } = await w.doctor()
    expect(w.agents.events()).toContain('start codex')
    expect(code).toBe(1)
    expect(out).toContain('use = "off"')
    // It is also not where the service looks for it.
    expect(failures(out)).toEqual(['FAIL  codex was not found', expect.stringContaining('The service cannot find codex')])
  })
  test('that fails with words of its own shows none of them', async () => {
    const w = await setUp({ settings: OFF })
    w.agents.says('claude', new PluginError('failed', `claude: error: logged in as olga with ${SECRET}`))
    const { code, out } = await w.doctor()
    expect(code).toBe(1)
    expect(failures(out)).toEqual(['FAIL  claude: its plugin could not check it'])
    expect(out).not.toMatch(/olga|ghp_/)
  })
})

describe('what is wrong is named with its fix, and the code is 1:', () => {
  const fails = async (w: Awaited<ReturnType<typeof setUp>>, what: string, fix: string) => {
    const { code, out } = await w.doctor()
    expect(out).toContain(`FAIL  ${what}`)
    const lines = out.split('\n')
    expect(lines[lines.findIndex((l) => l.startsWith(`FAIL  ${what}`)) + 1]).toContain(fix)
    expect(code).toBe(1)
    return out
  }
  test('another Node', async () => { await fails(await setUp({ machine: { nodeVersion: '22.1.0' } }), 'Node 22.1.0', 'Install Node 24') })
  test('no login for GitHub', async () => {
    const w = await setUp()
    const forge = { ...w.fake.forge, check: async () => ({ ok: false, problems: [{ what: `GitHub refused the login ${SECRET}`, fix: 'Log in: gh auth login' }] }) }
    const starters = { ...w.own.starters!, startForge: () => asPlugin(forge) }
    const { code, out } = await runWith(w.home, ['doctor'], { machine: { ...w.own, starters }, now: w.clock.now })
    expect(code).toBe(1)
    expect(out).toContain('FAIL  GitHub refused the login [redacted]\n      Fix: Log in: gh auth login\n')
  })
  test('a wrong config, with its secrets taken out', async () => {
    const w = await setUp()
    writeFileSync(join(w.paths.config, 'config.toml'), `[repo."${SECRET}/x/y"]\nmerge = "never"\n`)
    const out = await fails(w, 'config.toml: ', 'Correct the file')
    expect(out).not.toContain(SECRET)
    expect(out).toContain('were not checked')
  })
  test('a table for a repo that is not watched, and a notifier for an event that never comes', async () => {
    const w = await setUp({ settings: '[repo."zzz"]\nmerge = "never"\n[[notify]]\nplugin = "macos"\nevents = ["nonsense"]\n' })
    await fails(w, 'config.toml has a table for zzz, which is not watched', 'babysit add')
    await fails(w, 'config.toml has a notifier for the event nonsense', 'Correct')
  })
  test('a clone that is gone, or that is of another repo', async () => {
    const w = await setUp()
    rmSync(w.clone(APP), { recursive: true })
    await fails(w, `a/app: its clone ${w.clone(APP)} is not there`, `babysit remove ${w.clone(APP)}`)
    makeClone(w.clone(APP))
    const other = { ...w.fake.forge, identify: async () => ({ repo: 'b/other', defaultBranch: 'main' }) }
    const starters = { ...w.own.starters!, startForge: () => asPlugin(other) }
    const { out } = await runWith(w.home, ['doctor'], { machine: { ...w.own, starters }, now: w.clock.now })
    expect(out).toContain(`FAIL  a/app: its clone ${w.clone(APP)} is of b/other`)
  })
  test('a repo file that is wrong', async () => {
    const w = await setUp()
    w.fake.putFile(APP, 'nonsense')
    await fails(w, 'a/app: .babysit.toml is wrong', 'default branch')
  })
  test('no service', async () => { await fails(await setUp({ isInstalled: false }), 'The service is not installed', 'babysit install') })
  test('a service that is not loaded', async () => {
    const w = await setUp()
    await w.launchctl.run(['bootout'])
    await fails(w, 'The service is installed, but not loaded', 'babysit install')
  })
  test('a service whose Node is gone, such as after an update', async () => {
    const w = await setUp()
    rmSync(join(w.bin, 'node'))
    await fails(w, `The service starts ${join(w.bin, 'node')}, which is not there`, 'babysit install')
  })
  // The one that runs doctor can be another one, such as after an update or in another terminal.
  test('a service that starts another version of Node', async () => {
    const w = await setUp()
    let asked: readonly string[] = []
    const versionOf = async (node: string) => { asked = [...asked, node]; return '22.1.0' }
    const doctor = () => runWith(w.home, ['doctor'], { machine: { ...w.own, node: '/opt/other/bin/node', versionOf }, now: w.clock.now })
    await fails({ ...w, doctor }, `The service starts ${join(w.bin, 'node')}, which is Node 22.1.0`, 'Install Node 24. Then run with it: babysit install')
    expect(asked).toEqual([join(w.bin, 'node')])
  })
  test('a service whose Node cannot say its version', async () => {
    const w = await setUp()
    const versionOf = async () => { throw new Error('it ended with code 1') }
    const doctor = () => runWith(w.home, ['doctor'], { machine: { ...w.own, node: '/opt/other/bin/node', versionOf }, now: w.clock.now })
    await fails({ ...w, doctor }, `The service starts ${join(w.bin, 'node')}, which does not say its version: it ended with code 1`, 'babysit install')
  })
  test('a plist of somebody else', async () => {
    const w = await setUp()
    writeFileSync(join(w.home, 'Library/LaunchAgents/dev.babysit.daemon.plist'), 'x')
    await fails(w, 'The file of the service cannot be read', 'babysit install')
  })
  // Each other check still has its line.
  const failsAlone = async (w: Awaited<ReturnType<typeof setUp>>, what: string, fix: string) => {
    const service = /The service is installed and loaded/
    const others = (await w.doctor()).out.split('\n').filter((l) => l !== '' && !service.test(l))
    return async (breakIt: () => void) => {
      breakIt()
      const out = await fails(w, what, fix)
      expect(failures(out)).toHaveLength(1)
      for (const line of others) expect(out).toContain(line)
    }
  }
  test('a plist that its owner cannot read, which an install repairs', async () => {
    const w = await setUp()
    const file = join(w.home, 'Library/LaunchAgents/dev.babysit.daemon.plist')
    await (await failsAlone(w, 'The file of the service cannot be read', 'babysit install'))(() => chmodSync(file, 0o000))
    expect((await w.doctor()).out).toContain('sudo chown "$USER" ~/Library/LaunchAgents')
    await w.on('install')
    expect((await w.doctor()).code).toBe(0)
  })
  test('a launchctl that cannot be run', async () => {
    const w = await setUp()
    let isBroken = false
    const launchctl: Machine['launchctl'] = async (args) => {
      if (isBroken) throw new Error('/bin/launchctl could not be run: ENOENT')
      return w.launchctl.run(args)
    }
    const doctor = () => runWith(w.home, ['doctor'], { machine: { ...w.own, launchctl }, now: w.clock.now })
    const what = 'Nobody knows whether the service is loaded: /bin/launchctl could not be run: ENOENT'
    await (await failsAlone({ ...w, doctor }, what, 'Try again'))(() => { isBroken = true })
  })
  test('a launchctl that cannot be run hides nothing that the file of the service shows', async () => {
    const launchctl: Machine['launchctl'] = async () => { throw new Error('/bin/launchctl could not be run: ENOENT') }
    const w = await setUp({ settings: OFF, programs: ['gh', 'git', 'jq'] })
    rmSync(join(w.bin, 'main.js'))
    const doctor = () => runWith(w.home, ['doctor'], { machine: { ...w.own, launchctl }, now: w.clock.now })
    const { out } = await doctor()
    expect(failures(out)).toEqual([
      expect.stringContaining('Nobody knows whether the service is loaded'),
      `FAIL  The service starts ${join(w.bin, 'main.js')}, which is not there`,
      'FAIL  The service cannot find claude in its PATH',
    ])
    rmSync(join(w.home, 'Library/LaunchAgents/dev.babysit.daemon.plist'))
    expect((await doctor()).out).toContain('FAIL  The service is not installed')
  })
  test('a clone in a folder that cannot be looked into', async () => {
    const w = await setUp()
    const parent = join(w.clone(APP), '..')
    chmodSync(parent, 0o000)
    try {
      await fails(w, `a/app: its clone ${w.clone(APP)} cannot be looked at: EACCES`, 'access')
    } finally {
      chmodSync(parent, 0o755)
    }
  })
  test('a program that the service cannot find', async () => {
    await fails(await setUp({ programs: ['gh', 'git', 'jq'] }), 'The service cannot find claude', 'babysit install')
  })
  test('a background program that does not run', async () => {
    const w = await setUp()
    await w.daemon.stop()
    await fails(w, 'babysit is not running', join(w.paths.state, 'logs', 'babysit.log'))
    // A service that cannot even begin writes no log.
    await fails(w, 'babysit is not running', 'If the log says nothing, run `babysit daemon` in a terminal to see why it does not start')
  })
  test('a repo that was not checked for long, or that has a problem', async () => {
    const w = await setUp()
    const late = await runWith(w.home, ['doctor'], { machine: w.own, now: () => w.clock.now() + 2 * HOUR })
    expect(late.code).toBe(1)
    expect(late.out).toContain('FAIL  a/app: last checked 120 min ago')
    w.fake.beforeCall(({ method }) => { if (method === 'overview') throw new Error('no answer') })
    await w.run('pause')
    await w.run('resume')
    await vi.waitFor(async () => expect((await w.doctor()).out).toContain('FAIL  a/app: The repo could not be checked: '), 5000)
  })
  // The words of the problem alone do not say what helps.
  test.each<[string, string, string, (w: Awaited<ReturnType<typeof setUp>>) => void]>([
    ['a forge that does not answer', 'The repo could not be checked: ', 'gh repo view a/app', (w) => {
      w.fake.beforeCall(({ method }) => { if (method === 'overview') throw new Error('no answer') })
    }],
    ['a clone that is gone', 'The clone ', 'babysit add <its new path>', (w) => rmSync(w.clone(APP), { recursive: true })],
    ['a rate limit that is used up', 'The rate limit of the forge', 'It goes on by itself', (w) => {
      w.fake.setRate({ remaining: 1, limit: 5000, resetsAt: w.clock.now() + HOUR })
    }],
    ['a wrong file of the repo', '.babysit.toml is wrong. ', 'on the default branch', (w) => w.fake.putFile(APP, 'nonsense')],
    ['a journal that fails', 'The repo could not be checked: ', 'space on the disk', (w) => {
      const db = new DatabaseSync(join(w.paths.state, 'journal.db'))
      db.exec('DROP TABLE pr_history')
      db.close()
    }],
  ])('a repo with %s gets a fix that helps', async (_, what, fix, breakIt) => {
    const w = await setUp()
    breakIt(w)
    await w.run('pause')
    await w.run('resume')
    await vi.waitFor(async () => expect((await w.doctor()).out).toContain(`FAIL  a/app: ${what}`), 5000)
    await fails(w, `a/app: ${what}`, fix)
  })
})

describe('what is good to know, but no failure:', () => {
  test('values of a repo file that were ignored, with the way to set them', async () => {
    const w = await setUp({ settings: '[defaults]\nmerge = "never"\n' })
    w.fake.putFile(APP, 'merge = "auto"\ncheck_command = "x"\n')
    const { code, out } = await w.doctor()
    expect(out).toContain('note  a/app: .babysit.toml: merge is ignored: looser')
    expect(out).toContain('note  a/app: .babysit.toml: check_command is ignored: ')
    expect(out).toContain('config.toml')
    expect(code).toBe(0)
  })
  test('a repo that is paused, and so not checked', async () => {
    const w = await setUp()
    await w.run('pause', APP)
    const { code, out } = await runWith(w.home, ['doctor'], { machine: w.own, now: () => w.clock.now() + 2 * HOUR })
    expect(out).toContain('note  a/app is paused, so it is not checked\n      Fix: Run: babysit resume a/app')
    expect(code).toBe(0)
  })
  test('a repo without a sandbox, unless its own file turns it on', async () => {
    const w = await setUp({ settings: '[repo."a/app"]\nsandbox = false\n' })
    expect((await w.doctor()).out).toMatch(/^note  a\/app has sandbox = false.*cannot be found/m)
    w.fake.putFile(APP, 'sandbox = true\n')
    expect((await w.doctor()).out).not.toContain('sandbox = false')
  })
})

test('it works before anything is set up, and creates nothing', async () => {
  const home = aHome()
  const { code, out } = await runWith(home, ['doctor'], {})
  expect(code).toBe(1)
  expect(out).toContain('FAIL  The service is not installed')
  expect(out).toContain('note  No repo is watched')
  expect(readdirSync(home)).toEqual([])
})

test('add names the limits of the sandbox too', async () => {
  const b = await aBabysit([APP, 'b/lib'], '[repo."b/lib"]\nsandbox = false\n')
  const { out } = await b.run('add', b.clone(APP))
  expect(out).toMatch(/^Claude: /m)
  expect(out).toMatch(CODEX_LIMIT)
  expect(out).toContain('can use the network')
  expect(out).not.toContain('sandbox = false')
  expect((await b.run('add', b.clone('b/lib'))).out).toMatch(/b\/lib has sandbox = false.*cannot be found/)
})
