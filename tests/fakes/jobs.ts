// Everything around one job: a real journal and worktree, scripted agents, and a forge that has a CI log.
import { writeFileSync } from 'node:fs'
import type { JobRequest } from '../../src/core/actions.js'
import type { JobKind } from '../../src/core/history.js'
import { globalSettings, parseOwnerConfig } from '../../src/core/settings.js'
import type { AgentTarget } from '../../src/daemon/agents.js'
import type { PluginHandle } from '../../src/daemon/plugin-host.js'
import { createJobs, type JobOutcome, type JobToRun } from '../../src/daemon/jobs.js'
import { fakeAgents } from './agent.js'
import { testClock } from './clock.js'
import { aComment, aKnown, aPr, NOW, read, someSettings } from './facts.js'
import { journal, REPO } from './journal.js'
import { aWorktree } from './worktree.js'

const agent = (name: string, use: string) => `[[agent]]\nname = "${name}"\nuse = "${use}"\n`
export const CODEX = agent('codex', 'everything')
// The owner named them, so nothing is chosen automatically.
export const BOTH = agent('claude', 'everything') + CODEX
export const ONLY_CLAUDE = agent('claude', 'everything') + agent('codex', 'off')

const INPUTS: Partial<Record<JobKind, unknown>> = {
  read_comments: { comments: [{ id: 'issue-1', version: 'v1' }] },
  diagnose_ci: { check: 'test', runId: '77', isWider: false },
  change: { facts: 'the test fails', decisions: [], comments: [{ id: 'issue-1', version: 'v1' }] },
  refactor: { facts: 'too big', decisions: [] },
  decide: { call: { situation: 'product_decision', facts: 'which one?' }, guidance: [], before: null, objection: null },
  check_decision: { call: { situation: 'product_decision', facts: 'which one?' }, guidance: [], choices: [] },
  review_change: { facts: 'the test fails' },
  assess_irreversible: { patch: 'patch-1' },
}
export const aRequest = (kind: JobKind, over: Partial<JobRequest> = {}): JobRequest =>
  ({ kind, problem: 'p', tier: 'mid', input: INPUTS[kind], vendor: 'any', attempt: 1, ...over })

export const LOG_TEXT = 'Error: expected 1\n'

export const jobsWorld = (config = ONLY_CLAUDE, start?: (t: AgentTarget) => PluginHandle) => {
  const parsed = parseOwnerConfig(config, [])
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'))
  const w = aWorktree()
  const time = testClock(NOW)
  const agents = fakeAgents()
  const j = journal()
  let logFails: Error | null = null
  let stored: readonly JobOutcome[] = []
  let logged: readonly string[] = []
  let count = 0
  const jobs = createJobs({
    forge: {
      saveLog: async ({ dest }) => {
        if (logFails !== null) throw logFails
        writeFileSync(dest, LOG_TEXT)
        return { bytes: LOG_TEXT.length }
      },
    },
    journal: j, clock: time.clock, log: (line) => { logged = [...logged, line] }, zone: 'UTC', global: () => globalSettings(parsed.value), folders: () => ({ extraWritable: ['/caches/pnpm'], closed: ['/closed/by/owner'] }),
    start: start ?? agents.start,
  })
  const job = (kind: JobKind, over: Partial<JobToRun> = {}): JobToRun => ({
    id: `job-${++count}`, clone: { repo: REPO, path: w.clone }, facts: aPr({ comments: read([aComment()]) }), known: aKnown(),
    request: aRequest(kind), reason: 'because of a test', settings: someSettings(), workspace: w.own, diff: [], before: [],
    signal: new AbortController().signal, store: (outcome) => { stored = [...stored, outcome] }, ...over,
  })
  return {
    w, time, agents, jobs, journal: j, job,
    run: (kind: JobKind, over: Partial<JobToRun> = {}) => jobs.run(job(kind, over)),
    failLog: (error: Error) => { logFails = error },
    stored: () => stored,
    logged: () => logged,
    events: (...types: readonly string[]) => j.since(0, types),
    spent: () => j.spend(REPO, '2026-12-30'),
  }
}
export type JobsWorld = ReturnType<typeof jobsWorld>
