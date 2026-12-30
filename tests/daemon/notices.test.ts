// Which events reach a notifier, and how often. The journal is real, the notifier is not.
import { describe, expect, test } from 'vitest'
import type { JournalEvent } from '../../src/core/history.js'
import { parseOwnerConfig } from '../../src/core/settings.js'
import { startNotices, type Notices } from '../../src/daemon/notices.js'
import { PluginError } from '../../src/daemon/plugin-host.js'
import type { Journal } from '../../src/journal/journal.js'
import { settle, testClock } from '../fakes/clock.js'
import { event, journal, NOW, reopened } from '../fakes/journal.js'
import { fakeNotifier } from '../fakes/notifier.js'

const MINUTE = 60_000
const LA = 'America/Los_Angeles'
const HOOK = '[[notify]]\nplugin = "command"\ncommand = ["hook"]\n'
const both = (events: string) => `[[notify]]\nplugin = "macos"\n${HOOK}events = ${events}\n`

const world = (settings = '') => {
  let log: Journal = journal()
  let text = settings
  let problem: string | null = null
  let logged: readonly string[] = []
  const time = testClock(NOW)
  const fake = fakeNotifier()
  const current = () => {
    const owner = parseOwnerConfig(text, [])
    if (!owner.ok) throw new Error(owner.errors.join())
    return { owner: owner.value, rules: [], repos: [] }
  }
  let hear = () => {}
  const config = {
    current, problem: () => problem,
    onChange: (f: () => void) => { hear = f; return () => { hear = () => {} } },
  }
  const begin = (since = time.clock.now()): Notices =>
    startNotices({
      journal: log, config, clock: time.clock, zone: LA, startNotifier: fake.start,
      log: (line) => { logged = [...logged, line] },
    }, since)
  let notices = begin()
  return {
    time, fake,
    journal: () => log,
    logged: () => logged,
    configure: (next: string, broken: string | null = null) => { [text, problem] = [next, broken]; hear() },
    say: async (type: string, over: Partial<JournalEvent> = {}) => {
      log.append(event({ at: time.clock.now(), type, ...over }))
      await settle()
    },
    stop: () => notices.stop(),
    restart: async (while_: () => void = () => {}) => {
      await notices.stop()
      log = reopened(log)
      const since = time.clock.now()
      while_()
      notices = begin(since)
      await settle()
    },
  }
}
const problem = (key: string, over: Partial<JournalEvent> = {}) => ({ data: { key }, ...over })

describe('by default', () => {
  test('only the four kinds of notice reach the desktop', async () => {
    const w = world()
    const quiet = [
      'pr.seen', 'pr.merged', 'pr.closed', 'pr.blocked', 'pr.updated', 'pr.decided', 'hard_call.decided', 'default_branch.red',
      'merge', 'merge.failed', 'config.unknown_repo', 'summary.empty', 'problem.over',
    ]
    for (const type of quiet) await w.say(type)
    expect(w.fake.started()).toEqual([])
    await w.say('question.asked')
    await w.say('limit.reached', { pr: null })
    await w.say('program.problem', { repo: '', pr: null })
    await w.say('summary.ready', { repo: '', pr: null, data: { title: 'Daily summary', body: 'x', day: '2027-01-15' } })
    expect(w.fake.events()).toEqual(['question.asked', 'limit.reached', 'program.problem', 'summary.ready'])
    expect(new Set(w.fake.shown().map((n) => n.plugin))).toEqual(new Set(['macos']))
  })
  test('a wrong config and a problem of a repo count as a problem of the program', async () => {
    const w = world()
    await w.say('config.invalid', { repo: '', pr: null, ...problem('config') })
    await w.say('repo.problem', { pr: null, ...problem('clone') })
    expect(w.fake.events()).toEqual(['program.problem', 'program.problem'])
    expect(w.fake.shown()[1]?.data).toMatchObject({ type: 'repo.problem', repo: 'a/app' })
  })
})

describe('the words', () => {
  test.each<[string, Partial<JournalEvent>, string, string]>([
    ['question.asked', { reason: 'Keep both sides?' }, 'a/app#5 needs your answer', 'Keep both sides? To answer, run: babysit questions'],
    ['limit.reached', { pr: null, reason: '$25 of $25 are spent' }, 'a/app reached its spending limit for today',
      '$25 of $25 are spent. No new agent job starts there until tomorrow. To allow more, raise daily_limit_usd in config.toml.'],
    ['repo.problem', { pr: null, reason: 'The clone is gone' }, 'a/app has a problem', 'The clone is gone. For more, run: babysit status'],
    ['repo.problem', { reason: 'It is damaged.' }, 'a/app#5 has a problem', 'It is damaged. For more, run: babysit why a/app#5'],
    ['config.invalid', { repo: '', pr: null, reason: 'config.toml: line 1: bad' }, 'The config of babysit has an error',
      'config.toml: line 1: bad. Correct the file. It applies without a restart.'],
    ['program.problem', { repo: '', pr: null, reason: 'x' }, 'babysit has a problem', 'x. For more, run: babysit status'],
  ])('of %s name what it is about and say what to do', async (type, over, title, body) => {
    const w = world()
    await w.say(type, over)
    expect(w.fake.shown()).toMatchObject([{ title, body }])
  })
  test('are harmless, also those of a summary, which keeps its lines', async () => {
    const w = world()
    await w.say('question.asked', { reason: 'a\u001b[2J\nb\u202e' })
    await w.say('summary.ready', { repo: '', pr: null, data: { title: 't', body: 'one\u0007\ntwo', day: 'd' } })
    expect(w.fake.shown().map((n) => n.body)).toEqual([
      'a\\u{1b}[2J b\\u{202e}. To answer, run: babysit questions', 'one\\u{7}\ntwo',
    ])
  })
})

describe('a problem', () => {
  test('is sent once until it is over, also over a restart', async () => {
    const w = world()
    await w.say('repo.problem', problem('clone', { reason: 'first' }))
    await w.say('repo.problem', problem('clone', { reason: 'in other words' }))
    await w.restart()
    await w.say('repo.problem', problem('clone'))
    expect(w.fake.shown()).toHaveLength(1)
    await w.say('repo.problem', problem('forge'))
    await w.say('repo.problem', problem('clone', { repo: 'b/lib' }))
    expect(w.fake.shown()).toHaveLength(3)
    await w.say('problem.over', problem('clone'))
    await w.say('repo.problem', problem('clone'))
    expect(w.fake.shown()).toHaveLength(4)
  })
  test('without a key is sent each time', async () => {
    const w = world()
    await w.say('program.problem')
    await w.say('program.problem')
    expect(w.fake.shown()).toHaveLength(2)
  })
  test('that was journaled before the notices began is sent', async () => {
    const w = world()
    await w.restart(() => { w.journal().append(event({ at: NOW, repo: '', pr: null, type: 'program.problem' })) })
    expect(w.fake.events()).toEqual(['program.problem'])
    await w.restart()
    expect(w.fake.shown()).toHaveLength(1)
  })
})

test('a limit is sent once for each repo and local day', async () => {
  const w = world()
  // NOW is 00:00 in Los Angeles.
  await w.say('limit.reached')
  await w.time.pass(23 * 60 * MINUTE)
  await w.say('limit.reached')
  await w.restart()
  await w.say('limit.reached')
  expect(w.fake.shown()).toHaveLength(1)
  await w.say('limit.reached', { repo: 'b/lib' })
  await w.time.pass(60 * MINUTE)
  await w.say('limit.reached')
  expect(w.fake.shown()).toHaveLength(3)
})

describe('a notifier with its own events', () => {
  test('gets only those, and the other one keeps the default', async () => {
    const w = world(both('["pr.merged"]'))
    await w.say('question.asked')
    await w.say('pr.merged')
    expect(w.fake.shown().map((n) => [n.plugin, n.event])).toEqual([['macos', 'question.asked'], ['command', 'pr.merged']])
    expect(w.fake.shown()[1]).toMatchObject({ title: 'a/app#5: pr.merged', data: { repo: 'a/app', pr: 5, type: 'pr.merged', at: NOW } })
  })
  test('can take an event by its own name, and none at all', async () => {
    const w = world(`${HOOK}events = ["repo.problem"]\n`)
    await w.say('repo.problem', problem('x'))
    expect(w.fake.events()).toEqual(['repo.problem'])
    w.configure(`${HOOK}events = []\n`)
    await w.say('question.asked')
    expect(w.fake.shown()).toHaveLength(1)
  })
  test('is never told of a notice, which would have no end', async () => {
    const w = world(`${HOOK}events = ["notice", "notice.done", "pr.seen"]\n`)
    await w.say('pr.seen')
    expect(w.fake.events()).toEqual(['pr.seen'])
  })
  test('hears of a blocked PR once while its refresh keeps stopping', async () => {
    const w = world(`${HOOK}events = ["pr.blocked"]\n`)
    const decided = (action: string) => w.say('pr.decided', { data: { row: 13, action, actionId: 'x' } })
    for (let i = 0; i < 4; i += 1) {
      await decided('refresh')
      await w.say('refresh.failed')
      await decided('block')
      await w.say('pr.blocked', { reason: `stopped at /tmp/${i}` })
      if (i === 1) await w.restart()
    }
    expect(w.fake.shown()).toHaveLength(1)
    await decided('none')
    await decided('block')
    await w.say('pr.blocked')
    expect(w.fake.shown()).toHaveLength(2)
  })
})

describe('a notifier that fails', () => {
  test('is logged and journaled, and the next notice is sent', async () => {
    const w = world()
    w.fake.beforeShown(() => { throw new PluginError('failed', 'command: error: it ended with code 3') })
    await w.say('question.asked')
    w.fake.beforeShown(() => {})
    await w.say('question.asked')
    expect(w.fake.shown()).toHaveLength(1)
    expect(w.logged()).toEqual([expect.stringContaining('ended with code 3')])
    expect(w.journal().since(0, ['notice.failed'])).toHaveLength(1)
    expect(w.journal().unfinished()).toEqual([])
  })
  test('because it is down is tried again, a few times', async () => {
    const w = world()
    let tries = 0
    w.fake.beforeShown(() => { tries += 1; if (tries < 3) throw new PluginError('down', 'down') })
    await w.say('question.asked')
    await w.time.pass(5 * MINUTE)
    expect(w.fake.shown()).toHaveLength(1)
    w.fake.beforeShown(() => { tries += 1; throw new PluginError('down', 'down') })
    await w.say('question.asked')
    await w.time.pass(24 * 60 * MINUTE)
    expect(tries).toBe(8)
    expect(w.journal().unfinished()).toEqual([])
  })
  test('to start is no crash', async () => {
    const w = world()
    w.fake.beforeShown(() => { throw new Error('odd') })
    await w.say('question.asked')
    expect(w.logged()).toHaveLength(1)
  })
  test('does not hold up another one', async () => {
    const w = world(both('["question.asked"]'))
    w.fake.beforeShown(({ plugin }) => (plugin === 'macos' ? new Promise(() => {}) : undefined))
    await w.say('question.asked')
    expect(w.fake.shown().map((n) => n.plugin)).toEqual(['command'])
    const stopped = w.stop()
    await w.time.pass(10_000)
    await stopped
  })
})

describe('a notifier that is removed from the config', () => {
  const hook = `${HOOK}events = ["pr.seen"]\n`
  test('is stopped at once, and the others are not', async () => {
    const w = world(`[[notify]]\nplugin = "macos"\n${hook}`)
    await w.say('pr.seen')
    await w.say('question.asked')
    expect(w.fake.started()).toEqual(['command', 'macos'])
    w.configure('[[notify]]\nplugin = "macos"\n')
    expect(w.fake.stopped()).toEqual(['command'])
    await w.stop()
    expect(w.fake.stopped()).toEqual(['command', 'macos'])
  })
  test('while it sends a notice, or waits to try again, does not come back for it', async () => {
    const w = world(hook)
    w.fake.beforeShown(() => new Promise(() => {}))
    await w.say('pr.seen')
    w.configure('')
    await settle()
    expect(w.journal().unfinished()).toEqual([])
    w.configure(hook)
    w.fake.beforeShown(() => { throw new PluginError('down', 'it is down') })
    await w.say('pr.seen')
    w.configure('')
    await w.time.pass(60 * MINUTE)
    expect(w.fake.started()).toEqual(['command', 'command'])
    expect(w.fake.stopped()).toEqual(['command', 'command'])
    expect(w.journal().unfinished()).toEqual([])
  })
})

describe('a stop', () => {
  test('in the middle of a notice sends it after the restart, and once', async () => {
    const w = world()
    w.fake.beforeShown(() => new Promise(() => {}))
    await w.say('question.asked')
    const stopped = w.stop()
    await w.time.pass(10_000)
    await stopped
    expect(w.fake.stopped()).toEqual(['macos'])
    expect(w.journal().unfinished()).toHaveLength(1)
    w.fake.beforeShown(() => {})
    await w.restart()
    expect(w.fake.shown()).toHaveLength(1)
    await w.restart()
    expect(w.fake.shown()).toHaveLength(1)
  })
  test('and a notifier that is gone from the config drops its notice, but not while the config is wrong', async () => {
    const w = world(`${HOOK}events = ["pr.seen"]\n`)
    w.fake.beforeShown(() => new Promise(() => {}))
    await w.say('pr.seen')
    const stopped = w.stop()
    await w.time.pass(10_000)
    await stopped
    w.configure('', 'config.toml: bad')
    await w.restart()
    expect(w.journal().unfinished()).toHaveLength(1)
    w.configure('')
    await w.restart()
    expect(w.journal().unfinished()).toEqual([])
    expect(w.fake.shown()).toEqual([])
  })
})

test('a secret in a reason reaches no notifier', async () => {
  const w = world()
  const secret = ['ghp', 'a'.repeat(36)].join('_')
  await w.say('question.asked', { reason: `use ${secret}`, data: { text: secret } })
  expect(JSON.stringify(w.fake.shown())).not.toContain(secret)
  expect(w.fake.shown()).toHaveLength(1)
})

test('a journal that fails stops nothing', async () => {
  const w = world()
  const log = w.journal()
  const intend = log.intend
  Object.assign(log, { intend: () => { throw new Error('the disk is full') } })
  await w.say('question.asked')
  Object.assign(log, { intend })
  await w.say('question.asked')
  expect(w.fake.shown()).toHaveLength(1)
  expect(w.logged()).toEqual([expect.stringContaining('the disk is full')])
})
