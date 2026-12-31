// An agent that gives scripted answers, one after the other for each kind of job. It starts no program.
import { JOB_KINDS, type JobKind } from '../../src/core/history.js'
import type { AgentResult, AgentReport, AgentRun } from '../../src/core/ports.js'
import { PluginError, type PluginHandle } from '../../src/daemon/plugin-host.js'
import { jsonSchemaOf } from '../../src/daemon/job-schemas.js'

const CHANGE = { summary: 'renamed it', commits: [{ message: 'fix: rename it', paths: ['src/a.ts'] }], tests: [{ command: 'pnpm test', passed: true }], hardCall: null, needsRefactor: null, missingCredential: null }

// One good output of each kind.
export const ANSWERS: Readonly<Record<JobKind, unknown>> = {
  read_comments: { readings: [{ commentId: 'issue-1', version: 'v1', kind: 'none', quote: 'text', settles: [], waitsForPr: null, isOnlyCondition: false }] },
  diagnose_ci: { failure: 'expected 1', file: 'a.ts:3', cause: 'typo', fix: 'fix it', flake: false, kind: 'code', gaps: [], needsRefactor: false },
  change: { ...CHANGE, items: [{ commentId: 'issue-1', result: 'fixed', reply: 'Renamed.' }] },
  refactor: CHANGE,
  decide: { choice: 'keep both', reason: 'both are used', alternatives: ['keep one'], confidence: 'high', cannotFix: false, proceed: null },
  check_decision: { agrees: true, reason: 'it fits' },
  review_change: { weakensChecks: false, where: [], reason: 'only names change' },
  assess_irreversible: { irreversible: false, reason: 'it only adds a table' },
}

export type Answer = AgentResult | Error | ((run: AgentRun, signal: AbortSignal | undefined) => Promise<AgentResult>)

type Report = AgentReport | PluginError | (() => AgentReport)

export const answered = (output: unknown, over: Partial<{ usd: number | null; tokens: { in: number; out: number } | null; price: { in: number; out: number } | null }> = {}): AgentResult =>
  ({ ok: true, output, usd: 0.5, tokens: null, ...over })
export const failedWith = (why: Extract<AgentResult, { ok: false }>['why'], usd: number | null = 0.5): AgentResult =>
  ({ ok: false, why, detail: `it says ${why}`, usd, tokens: null })

export const kindOf = (schema: object): JobKind | undefined => JOB_KINDS.find((k) => JSON.stringify(jsonSchemaOf(k)) === JSON.stringify(schema))

export interface Asked {
  readonly agent: string
  readonly run: AgentRun
}

export const fakeAgents = () => {
  let script: readonly Answer[] = []
  let byKind: ReadonlyMap<JobKind, readonly Answer[]> = new Map()
  let usual: ReadonlyMap<JobKind, Answer> = new Map()
  let asked: readonly Asked[] = []
  let events: readonly string[] = []
  let reports: ReadonlyMap<string, Report> = new Map()
  let broken: ReadonlyMap<string, Answer> = new Map()
  const note = (event: string) => { events = [...events, event] }

  // Those for the kind come first. After them, one good output for the kind.
  const nextFor = (kind: JobKind | undefined): Answer | undefined => {
    const [own, ...others] = kind === undefined ? [] : (byKind.get(kind) ?? [])
    if (kind !== undefined && own !== undefined) {
      byKind = new Map([...byKind, [kind, others]])
      return own
    }
    const [next, ...rest] = script
    script = rest
    return next
  }

  const start = ({ name }: { readonly name: string }): PluginHandle => {
    let isStopped = false
    note(`start ${name}`)
    const check = async () => {
      const told = reports.get(name) ?? { ok: true, problems: [] }
      const report = typeof told === 'function' ? told() : told
      if (report instanceof Error) throw report
      return report
    }
    const run = async (params: AgentRun, signal: AbortSignal | undefined) => {
      asked = [...asked, { agent: name, run: params }]
      note(`run ${name}`)
      const kind = kindOf(params.schema)
      const answer = broken.get(name) ?? nextFor(kind) ?? (kind === undefined ? undefined : usual.get(kind)) ?? answered(kind === undefined ? null : ANSWERS[kind])
      if (answer instanceof Error) throw answer
      return typeof answer === 'function' ? await answer(params, signal) : answer
    }
    return {
      name, state: 'up', hello: null,
      call: async (method, params, { signal }) => (method === 'check' ? check() : run(params as AgentRun, signal)),
      stop: async () => {
        if (!isStopped) note(`stop ${name}`)
        isStopped = true
      },
    }
  }
  return {
    start,
    // What the next runs give, whichever agent they are for. After these, one good output for the kind.
    answerNext: (...answers: readonly Answer[]) => { script = [...script, ...answers] },
    // The same for one kind of job.
    willDo: (kind: JobKind, ...answers: readonly Answer[]) => { byKind = new Map([...byKind, [kind, [...(byKind.get(kind) ?? []), ...answers]]]) },
    // What such a job gives when nothing else was said.
    usually: (kind: JobKind, answer: Answer) => { usual = new Map([...usual, [kind, answer]]) },
    // How each run of this agent ends from now on. Its check sees nothing of it, and it takes no answer from the others.
    breaks: (name: string, answer: Answer) => { broken = new Map([...broken, [name, answer]]) },
    says: (name: string, report: Report) => { reports = new Map([...reports, [name, report]]) },
    note,
    asked: () => asked,
    events: () => events,
  }
}
export const LOGGED_OUT: AgentReport = { ok: false, problems: [{ what: 'it is not logged in', fix: 'Run: login' }] }
export const DOWN = new PluginError('down', 'it is down')
