// When the background program ends by itself, so that launchd starts it anew.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { expect, test } from 'vitest'
import type { Clock } from '../../src/daemon/clock.js'
import { runDaemon } from '../../src/daemon/main.js'
import { openJournal } from '../../src/journal/journal.js'
import { pathsFor } from '../../src/shared/paths.js'
import { fakeAgents } from '../fakes/agent.js'
import { aHome, afterwards } from '../fakes/babysit.js'
import { damageFile, fill } from '../fakes/damage.js'
import { NOW } from '../fakes/facts.js'
import { asPlugin, fakeForge } from '../fakes/forge.js'
import { fakeNotifier } from '../fakes/notifier.js'

// No sleep is long, so that what is looked at every half minute comes at once.
const hurried: Clock = { now: () => NOW, sleep: (_, signal) => setTimeout(20, undefined, { signal }) }

const started = async (home = aHome()) => {
  const node = join(home, 'node')
  writeFileSync(node, '')
  const stopping = new AbortController()
  const running = Promise.withResolvers<void>()
  const ended = runDaemon({
    home, node, clock: hurried, signal: stopping.signal, log: () => {}, zone: 'America/Los_Angeles', onStart: () => running.resolve(),
    startForge: () => asPlugin(fakeForge(hurried).forge), startNotifier: fakeNotifier().start, startAgent: (target) => fakeAgents().start(target),
  })
  afterwards(async () => { stopping.abort(); await ended.catch(() => {}) })
  await Promise.race([running.promise, ended])
  const outcome = () => Promise.race([ended.then(() => 'stopped', String), setTimeout(1000, 'it goes on')])
  return { home, node, stopping, outcome, paths: pathsFor(home) }
}

test('it fails when its Node is gone, because it could start no plugin any more', async () => {
  const d = await started()
  rmSync(d.node)
  expect(await d.outcome()).toMatch(/Node.*is not there any more.*babysit install/)
  // It has cleaned up, so that the next one can start.
  expect([d.paths.socket, d.paths.pid].map((file) => existsSync(file))).toEqual([false, false])
})
test('it does not fail when it is told to stop', async () => {
  const d = await started()
  d.stopping.abort()
  rmSync(d.node)
  expect(await d.outcome()).toBe('stopped')
})

const asideIn = (state: string) => readdirSync(state).filter((name) => /^journal\.db\.corrupt-\d+$/.test(name))

test('it fails when its journal is damaged, and the next one starts with a new journal and says so', async () => {
  const home = aHome()
  const file = join(pathsFor(home).state, 'journal.db')
  mkdirSync(pathsFor(home).state, { recursive: true })
  const before = openJournal(file)
  fill(before)
  before.close()
  const first = await started(home)
  damageFile(file)
  expect(await first.outcome()).toMatch(/journal is damaged/)
  expect(asideIn(first.paths.state)).toEqual([])
  const second = await started(home)
  expect(asideIn(first.paths.state)).toHaveLength(1)
  second.stopping.abort()
  expect(await second.outcome()).toBe('stopped')
  const journal = openJournal(file)
  afterwards(async () => journal.close())
  expect(journal.since(0, ['program.problem'])).toMatchObject([{ reason: expect.stringContaining('The journal was damaged') }])
})
