// One agent job from start to end. The end of its processes is played here; jobs-leftover.test.ts has real ones.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { JOB_KINDS } from '../../src/core/history.js'
import type { AgentRun } from '../../src/core/ports.js'
import * as guard from '../../src/daemon/worktree-guard.js'
import { credentialPathsIn } from '../../src/sandbox/credential-paths.js'
import { endJob } from '../../src/sandbox/end-job.js'
import { ANSWERS, answered, failedWith } from '../fakes/agent.js'
import { aRequest, jobsWorld, LOG_TEXT, type JobsWorld } from '../fakes/jobs.js'
import { REPO } from '../fakes/journal.js'
import { mustHave } from '../fakes/must-have.js'
import { NOW, someSettings } from '../fakes/facts.js'

vi.mock(import('../../src/sandbox/end-job.js'), async (original) => ({ ...(await original()), endJob: vi.fn(async () => 0) }))
vi.mock(import('../../src/daemon/worktree-guard.js'), { spy: true })
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(endJob).mockReset().mockResolvedValue(0)
})

const SECRET = ['ghp', 'a1B2'.repeat(9)].join('_')
const runs = (w: JobsWorld) => w.agents.asked().map(({ run }) => run)
const markOf = ({ denyRead }: AgentRun) => dirname(mustHave(denyRead.find((p) => p.endsWith('/closed')), 'the folder of the job'))
const history = (w: JobsWorld) => w.journal.history(REPO, 7)

describe('a job that goes well', () => {
  test.each(JOB_KINDS)('%s gives its checked output, and is stored with the end of the job', async (kind) => {
    const w = jobsWorld()
    const outcome = await w.run(kind)
    expect(outcome).toMatchObject({ is: 'done', agent: 'claude', output: kind === 'read_comments' ? { readings: [{ kind: 'none' }] } : ANSWERS[kind] })
    expect(w.stored()).toEqual([outcome])
    expect(w.events('job', 'job.done', 'job.failed').map((e) => e.type)).toEqual(['job', 'job.done'])
    expect(w.events('job.done')).toMatchObject([{ pr: 7, data: { agent: 'claude', usd: 0.5 } }])
    expect(history(w).runningJob).toBeNull()
    expect(existsSync(w.w.tree)).toBe(true)
    expect(w.w.git('status', '--porcelain')).toBe('')
  })
  test('the PR counts as one with a running job for as long as it runs', async () => {
    const w = jobsWorld()
    w.agents.answerNext(async () => {
      expect(history(w).runningJob).toEqual({ kind: 'change', jobId: 'job-1' })
      return answered(ANSWERS.change)
    })
    await w.run('change')
  })
  test('if its result cannot be stored, the job has not ended either', async () => {
    const w = jobsWorld()
    await expect(w.run('decide', { store: () => { throw new Error('disk full') } })).rejects.toThrow('disk full')
    expect(w.journal.unfinished()).toMatchObject([{ actionId: 'job-1' }])
    expect(history(w).runningJob).not.toBeNull()
  })
})

describe('what the agent may do', () => {
  test('only a change or a refactor may write, and never a second opinion', async () => {
    const w = jobsWorld()
    for (const kind of JOB_KINDS) await w.run(kind)
    const writable = Object.fromEntries(JOB_KINDS.map((kind, n) => [kind, runs(w)[n]?.writable]))
    expect(writable).toEqual({
      read_comments: false, diagnose_ci: false, change: true, refactor: true, decide: false, check_decision: false, review_change: false, assess_irreversible: false,
    })
    // The caches of package managers, for those that write.
    expect(runs(w).map((r) => r.extraWritable.length > 0)).toEqual(JOB_KINDS.map((k) => k === 'change' || k === 'refactor'))
  })
  test('logins and the mark of the job are closed, and nothing of the mark can be written', async () => {
    const w = jobsWorld()
    await w.run('change')
    const [run] = runs(w)
    expect(run?.denyRead).toEqual(expect.arrayContaining([...credentialPathsIn(homedir())]))
    expect(run?.extraWritable).toEqual(['/caches/pnpm'])
    expect(run?.denyRead).toContain('/closed/by/owner')
    if (run === undefined) throw new Error('no run')
    expect(vi.mocked(endJob).mock.calls[0]?.[0]).toEqual({ open: join(markOf(run), 'open'), closed: join(markOf(run), 'closed') })
    expect(markOf(run).startsWith(w.w.tree)).toBe(false)
    // An agent has to be able to read the open one.
    expect(credentialPathsIn(homedir()).some((p) => markOf(run).startsWith(p))).toBe(false)
    expect(existsSync(markOf(run))).toBe(false)
  })
  test('without the sandbox of the owner, only a job that writes is without it', async () => {
    const w = jobsWorld()
    const settings = someSettings({ sandbox: false })
    await w.run('change', { settings })
    expect(endJob).not.toHaveBeenCalled()
    await w.run('decide', { settings })
    expect(endJob).toHaveBeenCalledOnce()
    expect(runs(w).map((r) => r.sandbox)).toEqual([false, true])
  })
  test('comments are read in an empty folder, because files of the PR are words of its author', async () => {
    const w = jobsWorld()
    w.agents.answerNext(async ({ cwd }) => {
      expect(readdirSync(cwd)).toEqual(['.git'])
      return answered(ANSWERS.read_comments)
    })
    await w.run('read_comments')
    await w.run('decide', { workspace: null })
    await w.run('decide')
    expect(runs(w).map((r) => r.cwd === w.w.tree)).toEqual([false, false, true])
    expect(runs(w).slice(0, 2).some((r) => existsSync(r.cwd))).toBe(false)
  })
  test('a job that writes needs a worktree', async () => {
    const w = jobsWorld()
    await expect(w.run('change', { workspace: null })).rejects.toThrow('worktree')
    expect(w.agents.events()).toEqual([])
    // Its place is free again.
    expect(await w.run('change')).toMatchObject({ is: 'done' })
  })
  test('the log of the check is a file in its folder while it runs, and is gone before git looks', async () => {
    const w = jobsWorld()
    let name = ''
    w.agents.answerNext(async ({ cwd, prompt }) => {
      name = /babysit-ci-\w+\.log/.exec(prompt)?.[0] ?? ''
      expect(readFileSync(join(cwd, name), 'utf8')).toBe(LOG_TEXT)
      return answered(ANSWERS.diagnose_ci)
    })
    vi.mocked(guard.guardWorktree).mockImplementation(async () => {
      if (name !== '') expect(existsSync(join(w.w.tree, name))).toBe(false)
    })
    expect(await w.run('diagnose_ci')).toMatchObject({ is: 'done' })
    vi.mocked(guard.guardWorktree).mockReset()
    expect(name).not.toBe('')
  })
  test('a second try has the log too, and nothing of it stays, also if the request is wrong', async () => {
    const w = jobsWorld()
    const logs = () => readdirSync(w.w.tree).filter((n) => n.includes('babysit-ci'))
    const seen: number[] = []
    const answer = (output: unknown) => async () => (seen.push(logs().length), answered(output))
    w.agents.answerNext(answer(null), answer(ANSWERS.diagnose_ci))
    expect(await w.run('diagnose_ci')).toMatchObject({ is: 'done' })
    expect(seen).toEqual([1, 1])
    expect(logs()).toEqual([])
    const input = { check: 5, runId: '77' }
    await expect(w.run('diagnose_ci', { request: aRequest('diagnose_ci', { input }) })).rejects.toThrow()
    expect(logs()).toEqual([])
    expect(w.journal.unfinished()).toEqual([])
  })
  test('without the log, the job waits', async () => {
    const w = jobsWorld()
    w.failLog(new Error('no such run'))
    expect(await w.run('diagnose_ci')).toMatchObject({ is: 'waits', why: 'log', detail: expect.stringContaining('no such run') })
    expect([w.agents.events(), w.stored(), w.events('job')]).toEqual([[], [], []])
  })
})

describe('an output that does not fit', () => {
  test.each([['null', answered(null)], ['another shape', answered({ readings: 1 })], ['what the agent says', failedWith('bad_output')]])('%s is tried once more', async (_, bad) => {
    const w = jobsWorld()
    w.agents.answerNext(bad)
    expect(await w.run('change')).toMatchObject({ is: 'done' })
    const [first, second] = runs(w)
    expect(second?.prompt).toContain('An earlier try')
    expect(second?.limitUsd).toBe((first?.limitUsd ?? 0) - 0.5)
    expect(endJob).toHaveBeenCalledTimes(2)
    // No text of others could name the next one.
    const token = (r: AgentRun | undefined) => /<<<(\w+)/.exec(r?.prompt ?? '')?.[1]
    expect(token(first)).toMatch(/^[0-9a-f]{32}$/)
    expect(token(second)).not.toBe(token(first))
    expect(w.spent()).toEqual({ usd: 1, estimated: false })
  })
  test('twice is a failed attempt', async () => {
    const w = jobsWorld()
    w.agents.answerNext(answered(null), answered({}))
    expect(await w.run('decide')).toMatchObject({ is: 'failed', why: 'bad_output' })
    expect(w.stored()).toMatchObject([{ is: 'failed' }])
    expect(w.events('job.failed')).toHaveLength(1)
    expect(runs(w)).toHaveLength(2)
  })
  test('with nothing left for a second try is one too', async () => {
    const w = jobsWorld()
    w.agents.answerNext(answered(null, { usd: 5 }))
    expect(await w.run('decide')).toMatchObject({ is: 'failed', why: 'bad_output' })
    expect(runs(w)).toHaveLength(1)
  })
})

test('an output with a secret is dropped with its worktree, before anything of it is stored', async () => {
  const w = jobsWorld()
  w.agents.answerNext(answered({ ...(ANSWERS.change as object), summary: `used ${SECRET}` }))
  expect(await w.run('change')).toEqual({ is: 'secret', problems: [{ where: 'summary', pattern: 'GitHub token' }], isWorktreeGone: true })
  expect(existsSync(w.w.tree)).toBe(false)
  const [failed] = w.events('job.failed')
  expect(failed).toMatchObject({ reason: expect.stringMatching(/summary.*GitHub token/) })
  expect(JSON.stringify(w.events())).not.toMatch(/used|redacted/)
})

describe('money', () => {
  const TOKENS = { in: 1_000_000, out: 100_000 }
  test('tokens are counted with the price of the agent for this tier', async () => {
    const w = jobsWorld('[[agent]]\nname = "claude"\nprices = { mid = { in = 1, out = 5 } }\n')
    w.agents.answerNext(answered(ANSWERS.decide, { usd: null, tokens: TOKENS }))
    await w.run('decide')
    expect(w.spent()).toEqual({ usd: 1.5, estimated: true })
  })
  test('a job may cost what is left of today', async () => {
    const w = jobsWorld()
    w.journal.addSpend(REPO, '2026-12-30', 23, false)
    await w.run('decide')
    expect(runs(w)[0]?.limitUsd).toBe(2)
  })
  test('a job that ran out of what was left of today waits for tomorrow, and is no failed attempt', async () => {
    const w = jobsWorld()
    w.journal.addSpend(REPO, '2026-12-30', 23, false)
    w.agents.answerNext(failedWith('budget', 2))
    expect(await w.run('decide')).toMatchObject({ is: 'waits', why: 'limit', retryAt: Date.UTC(2026, 11, 31) })
  })
  test('a job that got the most that any day allows is a failed attempt when it runs out, also if the day allows less than a job', async () => {
    const w = jobsWorld()
    w.agents.answerNext(failedWith('budget', 3))
    expect(await w.run('decide', { settings: someSettings({ dailyLimitUsd: 3, jobLimitUsd: 5 }) })).toMatchObject({ is: 'failed', why: 'budget' })
    expect(runs(w)[0]?.limitUsd).toBe(3)
  })
  test('at the daily limit no job starts, and that is told once a day', async () => {
    const w = jobsWorld()
    const settings = someSettings()
    expect(w.jobs.mayStart(REPO, 7, settings)).toEqual({ allowed: true })
    w.journal.addSpend(REPO, '2026-12-30', 25, false)
    const NO = { allowed: false, retryAt: Date.UTC(2026, 11, 31) }
    expect(w.jobs.mayStart(REPO, 7, settings)).toEqual(NO)
    expect(w.jobs.mayStart(REPO, 8, settings)).toEqual(NO)
    expect(await w.run('decide')).toMatchObject({ is: 'waits', why: 'limit', retryAt: NO.retryAt })
    expect(w.agents.events()).toEqual([])
    expect(w.events('limit.reached')).toMatchObject([{ repo: REPO, pr: 7, reason: '$25.00 of $25.00 are spent' }])
    w.time.set(NOW + 24 * 3_600_000)
    expect(w.jobs.mayStart(REPO, 7, settings)).toEqual({ allowed: true })
    w.journal.addSpend(REPO, '2026-12-31', 25, false)
    w.jobs.mayStart(REPO, 7, settings)
    expect(w.events('limit.reached')).toHaveLength(2)
  })
})

describe('how many run', () => {
  // A job that ends when the test says so.
  const held = (w: JobsWorld) => {
    const { promise, resolve } = Promise.withResolvers<void>()
    w.agents.answerNext(async () => (await promise, answered(ANSWERS.decide)))
    return resolve
  }
  test('one in a repo and two in all, and a place is free again after the job', async () => {
    const w = jobsWorld()
    const ends = [held(w), held(w)]
    const first = w.run('decide', { workspace: null })
    const second = w.run('decide', { workspace: null, clone: { repo: 'a/other', path: '/x' } })
    await vi.waitFor(() => expect(runs(w)).toHaveLength(2))
    expect(w.jobs.mayStart(REPO, 8, someSettings())).toEqual({ allowed: false, retryAt: null })
    expect(w.jobs.mayStart('a/third', 1, someSettings())).toEqual({ allowed: false, retryAt: null })
    expect(await w.run('decide')).toMatchObject({ is: 'waits', why: 'busy', retryAt: null })
    for (const end of ends) end()
    await Promise.all([first, second])
    expect(w.jobs.mayStart(REPO, 8, someSettings())).toEqual({ allowed: true })
  })
  test('what a running job may still cost is not given to another one', async () => {
    const w = jobsWorld('[jobs]\nper_repo = 2\n')
    w.journal.addSpend(REPO, '2026-12-30', 18, false)
    const ends = [held(w), held(w)]
    const both = [7, 8].map((number) => w.run('decide', { workspace: null, facts: { ...w.job('decide').facts, number } }))
    await vi.waitFor(() => expect(runs(w)).toHaveLength(2))
    expect(runs(w).map((r) => r.limitUsd).toSorted()).toEqual([2, 5])
    for (const end of ends) end()
    await Promise.all(both)
  })
})
test('a job with an ID that was done before is an error, not a second run', async () => {
  const w = jobsWorld()
  const job = w.job('decide')
  await w.jobs.run(job)
  await expect(w.jobs.run(job)).rejects.toThrow('job-1')
  expect(runs(w)).toHaveLength(1)
})
test('a file that a job only wrote stays for its commit', async () => {
  const w = jobsWorld()
  w.agents.answerNext(async ({ cwd }) => {
    writeFileSync(join(cwd, 'src/a.ts'), 'changed\n')
    return answered(ANSWERS.change)
  })
  await w.run('change')
  expect(w.w.git('status', '--porcelain')).toContain('src/a.ts')
})
