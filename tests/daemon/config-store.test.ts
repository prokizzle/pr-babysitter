import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { resolveSettings } from '../../src/core/settings.js'
import type { StandingRule } from '../../src/core/settings-schema.js'
import { openConfigStore, type OpenConfigStore, type WatchedRepo } from '../../src/daemon/config-store.js'
import { targetsOf } from '../../src/daemon/notifiers.js'
import type { Journal } from '../../src/journal/journal.js'
import { testClock, type TestClock } from '../fakes/clock.js'
import { folder, journal, NOW } from '../fakes/journal.js'

const repo = (name: string, over: Partial<WatchedRepo> = {}): WatchedRepo =>
  ({ repo: name, path: `/clones/${name}`, mode: 'act', paused: false, ...over })
const REPOS = (...names: readonly string[]) =>
  names.map((n) => `[[repo]]\nrepo = "${n}"\npath = "/clones/${n}"\nmode = "act"\npaused = false\n`).join('\n')
const RULE: StandingRule = {
  id: 'r1', repo: 'a/app', situation: 'semantic_conflict', mode: 'decide', guidance: 'Keep "both"\nsides', date: '2026-12-30', question: 'q1',
}

let time: TestClock
let log: Journal
let stores: readonly OpenConfigStore[]
const at = (name: string) => join(folder, 'config', name)
const write = (name: 'config' | 'repos' | 'rules', text: string) => writeFileSync(at(`${name}.toml`), text)
const open = () => {
  const store = openConfigStore({ folder: join(folder, 'config'), journal: log, clock: time.clock })
  stores = [...stores, store]
  return store
}
const edited = () => time.pass(10_000)
const events = (type: string) => log.since(0, [type])
const mergeOf = (s: OpenConfigStore) => {
  const { owner, rules } = s.current()
  return resolveSettings(owner, rules, null, 'a/app').settings.merge
}

beforeEach(() => {
  time = testClock(NOW)
  log = journal()
  stores = []
  mkdirSync(join(folder, 'config'))
})
afterEach(() => stores.forEach((s) => s.close()))

test('without any file there are only defaults, and the folder is made for the owner alone', () => {
  rmSync(join(folder, 'config'), { recursive: true })
  const store = open()
  expect(store.current()).toMatchObject({ repos: [], rules: [], owner: { repos: {} } })
  expect(store.problem()).toBeNull()
  store.saveRepos([repo('a/app')])
  expect(statSync(join(folder, 'config')).mode & 0o777).toBe(0o700)
})

describe('an edit', () => {
  test('that is valid applies without a restart, and is told once', async () => {
    write('repos', REPOS('a/app'))
    const store = open()
    let told = 0
    const stop = store.onChange(() => { told += 1 })
    write('config', '[defaults]\nmerge = "never"')
    await edited()
    await edited()
    expect(mergeOf(store)).toBe('never')
    expect(told).toBe(1)
    stop()
    write('config', '')
    await edited()
    expect(mergeOf(store)).toBe('auto')
    expect(told).toBe(1)
  })
  test.each([
    ['config', '[defaults]\nmerg = "never"', 'merg'],
    ['rules', '[[rule]]\nid = "r1"', 'rule'],
    ['repos', '[[repo]]\nrepo = "a/app"', 'path'],
    ['repos', '[[repo]]\nrepo = "app"\npath = "/x"', 'owner/name'],
    ['repos', '[[repo]]\nrepo = "a/app"\npath = "clones/app"', 'absolute'],
    ['repos', `${REPOS('a/app')}\n${REPOS('A/App')}`, 'twice'],
  ] as const)('that is wrong in %s.toml keeps the last good config and is told once', async (name, text, words) => {
    write('repos', REPOS('a/app'))
    write('config', '[defaults]\nmerge = "never"')
    const store = open()
    write(name, text)
    await edited()
    await edited()
    expect(mergeOf(store)).toBe('never')
    expect(store.current().repos).toEqual([repo('a/app')])
    expect(store.problem()).toContain(words)
    expect(store.problem()).toContain(`${name}.toml`)
    expect(events('config.invalid')).toMatchObject([{ repo: '', pr: null, reason: expect.stringContaining(words) }])
    write('repos', REPOS('a/app'))
    write('rules', '')
    write('config', '')
    await edited()
    expect(store.problem()).toBeNull()
    expect(mergeOf(store)).toBe('auto')
    write(name, text)
    await edited()
    expect(events('config.invalid')).toHaveLength(2)
  })
  test('that cannot be read is a problem, not an empty config', async () => {
    write('config', '[defaults]\nmerge = "never"')
    const store = open()
    rmSync(at('config.toml'))
    mkdirSync(at('config.toml'))
    await edited()
    expect(mergeOf(store)).toBe('never')
    expect(store.problem()).toContain('config.toml')
  })
  test('is not looked for after the store is closed', async () => {
    const store = open()
    store.close()
    write('config', '[defaults]\nmerge = "never"')
    await edited()
    expect(mergeOf(store)).toBe('auto')
    expect(time.sleeping()).toBe(0)
  })
})

test('a start with a wrong config watches nothing and says why', async () => {
  write('repos', REPOS('a/app'))
  write('config', 'merge = "never"')
  const store = open()
  expect(store.current().repos).toEqual([])
  expect(store.problem()).toContain('merge')
  expect(events('program.problem')).toMatchObject([{ reason: expect.stringContaining('config.toml') }])
  // The owner's list would be lost.
  expect(() => store.saveRepos([repo('b/new')])).toThrow('config.toml')
  write('config', '')
  await edited()
  expect(store.current().repos).toEqual([repo('a/app')])
  expect(events('config.invalid')).toEqual([])
})

describe('a table for a repo that is not watched', () => {
  test('is told once, by its name', async () => {
    write('repos', REPOS('a/app'))
    write('config', '[repo."a/ap"]\nmerge = "never"\n[repo."image"]\nmerge = "never"')
    const store = open()
    write('rules', '# nothing\n')
    await edited()
    expect(store.problem()).toBeNull()
    expect(events('config.unknown_repo').map((e) => e.data)).toEqual([{ name: 'a/ap' }, { name: 'image' }])
  })
  test('is left over when its repo is removed, and the config stays valid', () => {
    write('repos', REPOS('a/app', 'b/other'))
    write('config', '[repo."app"]\nmerge = "never"')
    const store = open()
    store.saveRepos([repo('b/other')])
    expect(store.problem()).toBeNull()
    expect(store.current().owner.unwatched).toEqual(['app'])
    expect(events('config.unknown_repo')).toMatchObject([{ data: { name: 'app' } }])
  })
})

describe('an event of a notifier that does not exist', () => {
  const hook = (events: string) => `[[notify]]\nplugin = "command"\ncommand = ["x"]\nevents = ${events}\n`
  test('is told once, by its name, and the config stays valid', async () => {
    write('repos', REPOS('a/app'))
    write('config', hook('["pr.merged", "pr.megred", "merge.failed", "would.merge", "notice"]') + hook('["pr.megred"]'))
    const store = open()
    expect(store.problem()).toBeNull()
    write('rules', '# nothing\n')
    await edited()
    expect(events('config.unknown_event')).toMatchObject([
      { reason: expect.stringContaining('pr.megred'), data: { name: 'pr.megred' } }, { data: { name: 'notice' } },
    ])
  })
  test('is told when an edit brings it', async () => {
    write('config', hook('["pr.merged"]'))
    open()
    expect(events('config.unknown_event')).toEqual([])
    write('config', hook('["pr.merge"]'))
    await edited()
    expect(events('config.unknown_event')).toMatchObject([{ data: { name: 'pr.merge' } }])
  })
})

describe('saveRepos', () => {
  test('survives a restart, tells the listeners, and leaves no other file', () => {
    const store = open()
    let told = 0
    store.onChange(() => { told += 1 })
    const repos = [repo('a/app', { path: '/with "quotes" and \\', mode: 'watch-only', paused: true })]
    store.saveRepos(repos)
    expect(told).toBe(1)
    expect(store.current().repos).toEqual(repos)
    expect(open().current().repos).toEqual(repos)
    expect(readdirSync(join(folder, 'config'))).toEqual(['repos.toml'])
  })
  test('refuses what would make the config invalid, and changes nothing', () => {
    write('repos', REPOS('a/app'))
    write('config', '[repo."app"]\nmerge = "never"')
    const store = open()
    expect(() => store.saveRepos([repo('a/app'), repo('b/app')])).toThrow('a/app or b/app')
    expect(open().current().repos).toEqual([repo('a/app')])
  })
  test('still pauses a repo while the config has a mistake', async () => {
    write('repos', REPOS('a/app'))
    const store = open()
    write('config', 'x')
    await edited()
    store.saveRepos([repo('a/app', { paused: true })])
    await edited()
    expect(store.current().repos).toEqual([repo('a/app', { paused: true })])
    expect(events('config.invalid')).toHaveLength(1)
  })
  test('does not write over an edit that is not in force', () => {
    write('repos', REPOS('a/app'))
    const store = open()
    write('repos', '[[repo]]\nrepo = "a/app"\n')
    expect(() => store.saveRepos([])).toThrow('repos.toml')
    expect(readFileSync(at('repos.toml'), 'utf8')).toBe('[[repo]]\nrepo = "a/app"\n')
  })
  test('keeps a link to a file somewhere else', () => {
    writeFileSync(join(folder, 'dotfile.toml'), '')
    symlinkSync(join(folder, 'dotfile.toml'), at('repos.toml'))
    open().saveRepos([repo('a/app')])
    expect(lstatSync(at('repos.toml')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(folder, 'dotfile.toml'), 'utf8')).toContain('a/app')
  })
})

describe('addRule', () => {
  test("appends, so the owner's comments survive", () => {
    write('rules', '# mine\n[[rule]] # the first\nid = "r0"\nrepo = "a/app"\nsituation = "product_decision"\nmode = "decide"\ndate = 2026-12-01\nquestion = "q0"'
      .replace('2026-12-01', '"2026-12-01"'))
    const store = open()
    store.addRule(RULE)
    store.addRule({ ...RULE, id: 'r2', guidance: null })
    expect(readFileSync(at('rules.toml'), 'utf8')).toMatch(/^# mine\n\[\[rule\]\] # the first\n/)
    expect(store.current().rules.map((r) => r.id)).toEqual(['r0', 'r1', 'r2'])
    expect(open().current().rules.at(1)).toEqual(RULE)
  })
  test('refuses a rule that would not be read back', () => {
    const store = open()
    store.addRule(RULE)
    expect(() => store.addRule(RULE)).toThrow('used twice')
    expect(store.current().rules).toHaveLength(1)
    expect(existsSync(at('config.toml'))).toBe(false)
  })
})

describe('a problem with the config', () => {
  const told = () => log.since(0, ['config.invalid', 'program.problem', 'problem.over']).map(({ type, data }) => ({ type, data }))
  test('has a key, and is over when the file is valid again', async () => {
    open()
    write('config', 'colour = "red"')
    await edited()
    write('config', '')
    await edited()
    expect(told()).toEqual([{ type: 'config.invalid', data: { key: 'config' } }, { type: 'problem.over', data: { key: 'config' } }])
  })
  test('is over also when it was corrected while the program did not run', () => {
    write('config', 'colour = "red"')
    open().close()
    write('config', '')
    open().close()
    open()
    expect(told()).toEqual([{ type: 'program.problem', data: { key: 'no-config' } }, { type: 'problem.over', data: { key: 'no-config' } }])
  })
})

describe('the notifiers in the config', () => {
  test.each([
    ['plugin = "macso"', 'there is no plugin macso'],
    ['plugin = "command"', 'needs a command'],
    ['plugin = "macos"\ncommand = ["x"]', 'only the plugin command takes a command'],
  ])('with %s are a mistake that is told', async (lines, words) => {
    const store = open()
    write('config', `[[notify]]\n${lines}\n`)
    await edited()
    expect(store.problem()).toContain(words)
  })
  test('can be a plugin of the owner', () => {
    write('config', '[[notify]]\nplugin = "mine"\n[[plugin]]\nname = "mine"\ncommand = ["/x/mine"]\n')
    const store = open()
    expect(store.problem()).toBeNull()
    expect(targetsOf(store.current().owner.global)).toMatchObject([{ plugin: 'mine', command: ['/x/mine'], events: null }])
  })
})

test('an agent in the config that does not exist is a mistake that is told', async () => {
  const store = open()
  write('config', '[[agent]]\nname = "cladue"\n')
  await edited()
  expect(store.problem()).toContain('config.toml: agent: there is no agent cladue')
})
