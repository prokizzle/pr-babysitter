// The commands as a person types them, against the whole program with the fake forge.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, test, vi } from 'vitest'
import { openJournal } from '../../src/journal/journal.js'
import { aBabysit, aHome, command, makeClone } from '../fakes/babysit.js'
import { FULL } from '../fakes/journal.js'
import { mustHave } from '../fakes/must-have.js'

const APP = 'a/app'
const OTHER = 'b/app'
const NASTY = 'x\u001b[2J\u001b]0;x\u0007\n\u202ey'
const SAFE = 'x\\u{1b}[2J\\u{1b}]0;x\\u{7}\\u{a}\\u{202e}y'
type World = Awaited<ReturnType<typeof aBabysit>>
const repos = (b: World) => readFileSync(join(b.paths.config, 'repos.toml'), 'utf8')
const until = (b: World, text: string, ...args: readonly string[]) =>
  vi.waitFor(async () => expect((await b.run(...args)).out).toContain(text), 5000)

describe('without the background program', () => {
  test.each([['status'], ['add', '.'], ['remove', '.'], ['why', 'app#1'], ['pause'], ['resume']])('%s says how to start it', async (...args) => {
    expect(await command(aHome(), ...args)).toEqual({ code: 1, out: '', err: 'babysit is not running. Start it with: babysit install\n' })
  })
})

describe('add', () => {
  test('watches the repo of a clone, and warns of other loops', async () => {
    const b = await aBabysit([APP])
    const { code, out, err } = await b.run('add', b.clone(APP))
    expect({ code, err }).toEqual({ code: 0, err: '' })
    expect(out).toContain('a/app is now watched')
    expect(out).toContain('Do not run it on a repo that another babysitting loop also covers.')
    expect(repos(b)).toContain('mode = "act"')
  })
  test('takes a path relative to where it is called', async () => {
    const b = await aBabysit([APP])
    expect((await b.run('add', 'clones/a/app')).code).toBe(0)
    expect(repos(b)).toContain(`path = "${b.clone(APP)}"`)
  })
  test('of a folder inside a clone watches the whole clone', async () => {
    const b = await aBabysit([APP])
    const inside = join(b.clone(APP), 'src', 'deep')
    mkdirSync(inside, { recursive: true })
    expect((await b.run('add', inside)).code).toBe(0)
    expect(repos(b)).toContain(`path = "${b.clone(APP)}"`)
    expect((await b.run('add', b.clone(APP))).out).toContain('already watched')
    expect((await b.run('remove', inside)).code).toBe(0)
  })
  test('twice changes nothing', async () => {
    const b = await aBabysit([APP])
    await b.run('add', b.clone(APP))
    await b.run('pause')
    const before = repos(b)
    const again = await b.run('add', b.clone(APP))
    expect(again).toMatchObject({ code: 0, out: expect.stringContaining('already watched') })
    expect(repos(b)).toBe(before)
  })
  test('in another mode or place changes nothing either, but fails, and says what to do', async () => {
    const b = await aBabysit([APP])
    await b.run('add', b.clone(APP), '--watch-only')
    const before = repos(b)
    expect(before).toContain('mode = "watch-only"')
    const other = join(b.home, 'second', APP)
    makeClone(other)
    for (const args of [[b.clone(APP)], [other, '--watch-only']]) {
      const { code, err } = await b.run('add', ...args)
      expect(code).toBe(1)
      expect(err).toContain(`babysit remove ${b.clone(APP)}`)
    }
    expect(repos(b)).toBe(before)
  })
  test('refuses a folder that is no clone, and one that is not there, with harmless words', async () => {
    const b = await aBabysit([])
    const folder = join(b.home, 'plain\u001b[2J')
    mkdirSync(folder)
    const refused = await b.run('add', folder)
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('is not a clone of a GitHub repo')
    expect(refused.err).not.toContain('\u001b')
    expect((await b.run('add', '/no/such')).err).toContain('/no/such is not a folder')
  })
  test('does not write over an edit that is wrong', async () => {
    const b = await aBabysit([APP])
    writeFileSync(join(b.paths.config, 'repos.toml'), 'nonsense')
    const { code, err } = await b.run('add', b.clone(APP))
    expect(code).toBe(1)
    expect(err).toContain('repos.toml was not changed')
    expect(repos(b)).toBe('nonsense')
  })
})

describe('remove', () => {
  test('stops watching, also when the clone is gone', async () => {
    const b = await aBabysit([APP, OTHER])
    for (const repo of [APP, OTHER]) await b.run('add', b.clone(repo))
    rmSync(b.clone(APP), { recursive: true })
    expect(await b.run('remove', b.clone(APP))).toMatchObject({ code: 0, out: 'a/app is no longer watched\n' })
    expect(repos(b)).not.toContain(APP)
    expect(repos(b)).toContain(OTHER)
    expect(await b.run('remove', b.clone(APP))).toMatchObject({ code: 1, err: expect.stringContaining('is not watched') })
  })
  test('names the worktrees that stay, because nothing cleans them up any more', async () => {
    const b = await aBabysit([APP, OTHER])
    for (const repo of [APP, OTHER]) await b.run('add', b.clone(repo))
    await b.run('pause')
    const journal = openJournal(join(b.paths.state, 'journal.db'))
    const at = (name: string) => join(b.home, 'worktrees', name)
    const holds = (repo: string, pr: number, name: string) => journal.update(repo, pr, { workspace: { ...mustHave(FULL.workspace, 'a workspace'), path: at(name) } })
    for (const [pr, name] of [[7, 'pr-7'], [8, 'pr-8'], [9, 'gone'], [10, 'odd']] as const) holds(APP, pr, name)
    holds(OTHER, 5, 'of-another')
    for (const name of ['pr-7', 'pr-8', 'odd', 'of-another']) mkdirSync(at(name), { recursive: true })
    journal.close()
    // What nobody can read is left out.
    const db = new DatabaseSync(join(b.paths.state, 'journal.db'))
    db.exec(`UPDATE pr_history SET history = json_set(history, '$.seenBefore', 5) WHERE pr = 10`)
    db.close()
    const { out } = await b.run('remove', b.clone(APP))
    expect(out).toBe(['a/app is no longer watched',
      'These worktrees stay, and can hold work that was not pushed:', `  ${at('pr-7')}`, `  ${at('pr-8')}`,
      'To delete one, run in the clone: git worktree remove <its path>', ''].join('\n'))
    expect(JSON.parse((await b.run('remove', b.clone(OTHER), '--json')).out)).toMatchObject({ worktrees: [at('of-another')] })
  })
})

describe('summary', () => {
  const add = (state: string, day: string, body: string) => {
    const journal = openJournal(join(state, 'journal.db'))
    const data = { title: `Daily summary: ${day}`, body, day }
    journal.append({ at: 5, repo: '', pr: null, type: 'summary.ready', actionId: null, reason: data.title, data })
    journal.close()
  }
  test('prints the whole last one, also as JSON', async () => {
    const b = await aBabysit()
    add(b.paths.state, '2026-12-29', 'old')
    add(b.paths.state, '2026-12-30', 'Merged: a/app#1.\nHard calls decided: a/app#1: keep \u001bboth.')
    expect(await b.run('summary')).toEqual({ code: 0, err: '', out: 'Daily summary: 2026-12-30\nMerged: a/app#1.\nHard calls decided: a/app#1: keep \\u{1b}both.\n' })
    expect(JSON.parse((await b.run('summary', '--json')).out)).toEqual({
      summary: { at: 5, day: '2026-12-30', title: 'Daily summary: 2026-12-30', body: 'Merged: a/app#1.\nHard calls decided: a/app#1: keep \u001bboth.' },
    })
  })
  test('says when there was none', async () => {
    const b = await aBabysit()
    expect(await b.run('summary')).toMatchObject({ code: 0, out: expect.stringContaining('There was no summary yet.') })
    expect(JSON.parse((await b.run('summary', '--json')).out)).toEqual({ summary: null })
  })
})

describe('pause and resume', () => {
  test('one repo by its short name, or all', async () => {
    const b = await aBabysit([APP, 'a/lib'])
    for (const repo of [APP, 'a/lib']) await b.run('add', b.clone(repo))
    expect(await b.run('pause', 'lib')).toEqual({ code: 0, out: 'a/lib is paused\n', err: '' })
    expect((await b.run('status')).out).toMatch(/^lib .* paused$/m)
    expect((await b.run('pause')).out).toBe('a/app is paused\na/lib is paused\n')
    expect((await b.run('resume', 'A/App')).out).toBe('a/app goes on\n')
    expect(repos(b).match(/paused = true/g)).toHaveLength(1)
  })
  test('a name that fits two repos is refused with both, and one that fits none too', async () => {
    const b = await aBabysit([APP, OTHER])
    expect((await b.run('pause')).err).toContain('No repo is watched')
    for (const repo of [APP, OTHER]) await b.run('add', b.clone(repo))
    const { code, err } = await b.run('pause', 'app')
    expect(code).toBe(1)
    expect(err).toContain('a/app')
    expect(err).toContain('b/app')
    expect(repos(b)).not.toContain('paused = true')
    expect((await b.run('resume', 'zzz')).err).toContain('zzz')
  })
})

describe('why', () => {
  test('prints time, what and reason on one line for each step', async () => {
    const b = await aBabysit([APP])
    b.fake.addPr(APP)
    await b.run('add', b.clone(APP))
    await until(b, 'pr.merged', 'why', 'app#7')
    const { out } = await b.run('why', 'a/app#7')
    const lines = out.trimEnd().split('\n')
    expect(lines.map((l) => /^\d{4}-\d\d-\d\d \d\d:\d\d  (\S+) +\S/.exec(l)?.[1])).toEqual(
      ['pr.seen', 'pr.decided', 'merge', 'merge.done', 'pr.merged'])
    const json = JSON.parse((await b.run('why', 'app#7', '--json')).out)
    expect(json.prs[0]).toMatchObject({ repo: APP, pr: 7, events: [{ type: 'pr.seen' }, {}, {}, {}, {}] })
  })
  test('with two repos of that name lists both', async () => {
    const b = await aBabysit([APP, OTHER])
    for (const repo of [APP, OTHER]) {
      b.fake.addPr(repo, { number: 5, draft: true })
      await b.run('add', b.clone(repo))
      await until(b, 'pr.seen', 'why', `${repo}#5`)
    }
    const { code, out } = await b.run('why', 'app#5')
    expect(code).toBe(0)
    expect(out).toContain('a/app#5\n')
    expect(out).toContain('b/app#5\n')
  })
  test('of a repo that is no longer watched still answers to its full name', async () => {
    const b = await aBabysit([APP])
    b.fake.addPr(APP, { draft: true })
    await b.run('add', b.clone(APP))
    await until(b, 'pr.seen', 'why', 'app#7')
    await b.run('remove', b.clone(APP))
    expect((await b.run('why', 'a/app#7')).out).toContain('pr.seen')
  })
  test.each(['app', 'app#0', 'app#x', '#7', 'a/b/c#7', 'a/app#99', 'zzz#1'])('%s is an error', async (ref) => {
    const b = await aBabysit([APP])
    await b.run('add', b.clone(APP))
    const { code, out, err } = await b.run('why', ref)
    expect({ code, out }).toEqual({ code: 1, out: '' })
    expect(err).not.toBe('')
  })
})

describe('text from the forge', () => {
  test('is harmless in every output, and whole in JSON', async () => {
    const b = await aBabysit([APP], '[defaults]\nmerge = "never"\n')
    b.fake.addPr(APP, { title: NASTY })
    b.fake.addPr(APP, { number: 8 })
    b.fake.beforeCall(({ method, pr }) => { if (method === 'facts' && pr === 8) throw new Error(NASTY) })
    b.fake.setHealth(APP, { branch: 'main', sha: 'c'.repeat(40), red: [], pending: false, completed: true })
    await b.run('add', b.clone(APP))
    await until(b, SAFE, 'status')
    const { out } = await b.run('status')
    expect(out.split('\n').filter((l) => l.startsWith('  #'))).toHaveLength(2)
    expect(out).not.toMatch(/[\u001b\u0007\u202e]/)
    const json = (await b.run('status', '--json')).out
    expect(json.trimEnd()).not.toMatch(/[\p{Cc}\p{Cf}]/u)
    expect(JSON.parse(json).repos[0].prs[0].title).toBe(NASTY)
  })
  test('is harmless in the error of a command', async () => {
    const b = await aBabysit([APP])
    b.fake.beforeCall(({ method }) => { if (method === 'identify') throw new Error(NASTY) })
    const { code, err } = await b.run('add', b.clone(APP))
    expect(code).toBe(1)
    expect(err).toContain(SAFE)
    expect(err.trimEnd()).not.toMatch(/[\p{Cc}\p{Cf}]/u)
  })
})

describe('status', () => {
  test('says when nothing is watched, and why the config is not in force', async () => {
    const b = await aBabysit([])
    expect((await b.run('status')).out).toContain('babysit add <path>')
    writeFileSync(join(b.paths.config, 'config.toml'), 'colour = "red"')
    await until(b, 'config.toml', 'status')
  })
})

test('a wrong command fails, and help does not', async () => {
  const home = aHome()
  expect((await command(home, 'nonsense')).code).toBe(1)
  expect((await command(home)).code).toBe(1)
  const help = await command(home, '--help')
  expect(help.code).toBe(0)
  expect(help.out).toContain('status')
  expect(help.out).not.toContain('daemon')
})

test('add names the limits of the sandbox too', async () => {
  const b = await aBabysit(['a/app', 'b/lib'], '[repo."b/lib"]\nsandbox = false\n')
  const { out } = await b.run('add', b.clone('a/app'))
  expect(out).toMatch(/^Claude: /m)
  expect(out).toMatch(/also in a job that only reads, Codex can read the environment, and so the tokens, of your other running programs/)
  expect(out).toContain('can use the network')
  expect(out).not.toContain('sandbox = false')
  expect((await b.run('add', b.clone('b/lib'))).out).toMatch(/b\/lib has sandbox = false.*cannot be found/)
})
