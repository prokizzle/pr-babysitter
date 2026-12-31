// What the owner hears of a job that is left from before, and that it stops nothing but its own PR.
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import type { JournalEvent } from '../../src/core/history.js'
import { createJobs } from '../../src/daemon/jobs.js'
import { textOf } from '../../src/daemon/notice-text.js'
import { openProblems } from '../../src/daemon/problems.js'
import { endJob, JobNotEnded } from '../../src/sandbox/end-job.js'
import { fakeAgents } from '../fakes/agent.js'
import { aWorld, APP, type World } from '../fakes/engine.js'
import { MINUTE, NOW } from '../fakes/facts.js'

vi.mock('../../src/sandbox/end-job.js', async (original) => ({ ...(await original<object>()), endJob: vi.fn() }))
beforeEach(() => { vi.mocked(endJob).mockReset().mockResolvedValue(0) })

const TWO = 'a/two'
const DAY = '2026-12-30'
const lose = (w: World, over: object = {}) => {
  const data = { kind: 'decide', problem: 'p', folder: join(w.watched().path, 'bsj-lost'), worktree: null, isSandboxed: true, limitUsd: 5, day: DAY, ...over }
  w.journal.intend({ id: 'lost-1', repo: APP, pr: 7, type: 'job', reason: 'x', data })
  w.journal.update(APP, 7, { runningJob: { kind: 'decide', jobId: 'lost-1' } })
}
const start = (w: World) => {
  const folders = () => ({ extraWritable: [], closed: [] })
  const jobs = createJobs({
    forge: w.fake.forge, journal: w.journal, clock: w.time.clock, log: () => {}, zone: 'UTC', folders,
    global: () => w.config.current().owner.global, start: fakeAgents().start,
  })
  return w.start({ agents: { jobs, folders } })
}
const problemsOf = (w: World): readonly JournalEvent[] => w.journal.since(0, ['repo.problem', 'program.problem'])
const sql = (w: World, text: string) => {
  const db = new DatabaseSync(w.journalFile)
  db.exec(text)
  db.close()
}

test.each([
  ['cannot be ended', {}],
  ['has an entry that cannot be read', { folder: 5 }],
])('a job that %s is a problem of its PR, with a command that works', async (_, over) => {
  vi.mocked(endJob).mockRejectedValue(new JobNotEnded('one is left'))
  const w = aWorld()
  lose(w, over)
  await start(w)
  await w.time.pass(5 * MINUTE)
  expect(problemsOf(w)).toMatchObject([{ repo: APP, pr: 7 }])
  expect(w.types()).toContain('repo.problem')
  const [problem] = problemsOf(w)
  expect(problem && textOf(problem)).toMatchObject({ title: 'a/app#7 has a problem', body: expect.stringContaining('run: babysit why a/app#7') })
})
test('one that was told as a problem of the program is not told or counted again, and is over with its job', async () => {
  vi.mocked(endJob).mockRejectedValue(new JobNotEnded('one is left'))
  const w = aWorld()
  lose(w)
  w.journal.append({ at: NOW, repo: '', pr: 7, type: 'program.problem', actionId: null, reason: 'may still run', data: { key: 'job lost-1' } })
  await start(w)
  await w.time.pass(5 * MINUTE)
  expect(problemsOf(w)).toHaveLength(1)
  vi.mocked(endJob).mockResolvedValue(0)
  await w.time.pass(15 * MINUTE)
  expect(w.journal.unfinished()).toEqual([])
  expect(w.journal.spend(APP, DAY).usd).toBe(0)
  expect(openProblems(w.journal, '')).toEqual(new Set())
})
test('a job that cannot be finished, because the history of its PR is damaged, stops no other PR and no other repo', async () => {
  const w = aWorld('', [APP, TWO])
  for (const pr of [{ number: 7 }, { number: 8 }]) w.fake.addPr(APP, pr)
  w.fake.addPr(TWO, { number: 9 })
  lose(w)
  const [good] = [w.journal.history(APP, 7)]
  sql(w, `UPDATE pr_history SET history = '{"last": 5}' WHERE pr = 7`)
  await start(w)
  await w.time.pass(5 * MINUTE)
  expect(w.fake.effects().toSorted()).toEqual(['merge a/app#8', 'merge a/two#9'])
  expect(problemsOf(w).map((e) => `${e.repo}#${e.pr}`)).toEqual(['a/app#7', 'a/app#7'])
  expect(w.journal.unfinished()).toHaveLength(1)
  // Its cost is counted when it can be finished, and only then.
  expect(w.journal.spend(APP, DAY).usd).toBe(0)
  sql(w, 'DELETE FROM pr_history WHERE pr = 7')
  w.journal.update(APP, 7, { runningJob: good.runningJob })
  await w.time.pass(15 * MINUTE)
  expect(w.journal.unfinished()).toEqual([])
  expect(w.journal.spend(APP, DAY).usd).toBe(5)
  expect(openProblems(w.journal, APP)).toEqual(new Set())
})
