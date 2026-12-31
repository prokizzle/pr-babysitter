// One watched repo: what a check of it does, and what the program remembers between two checks.
import { existsSync } from 'node:fs'
import type { PrSummary, RepoProfile } from '../core/facts.js'
import type { Overview } from '../core/ports.js'
import { isExhausted, isMoving, nextCheck } from '../core/schedule.js'
import { resolveSettings } from '../core/settings.js'
import type { GlobalSettings, RepoSettings } from '../core/settings-schema.js'
import { signature, skipGate, type LastPass, type Path } from '../core/skip-gate.js'
import type { RepoProblem, RepoStatus } from '../core/status.js'
import { noteHealth } from './branch-health.js'
import type { WatchedRepo } from './config-store.js'
import { asked, ForgeError, reasonOf, type Ended, type EngineDeps, type RepoContext } from './context.js'
import type { Crew } from './crew.js'
import { createFailures, resetIn, untilReset, type Failures } from './failures.js'
import type { ForgeTrouble } from './forge-trouble.js'
import { isNotedOpen, noteOpen, passOver } from './pass.js'
import { logSafe } from './plugin-calls.js'
import { createProblems, type Problems } from './problems.js'
import { RepoFile } from './repo-file.js'
import { worktreesFolder } from './state.js'

const MINUTE = 60_000
// So that nothing that is already due makes the checks follow each other without a pause.
const SHORTEST_WAIT = 1000
const PROFILE_LASTS = 60 * MINUTE

type View = Pick<Ended, 'line' | 'retryAt' | 'needsOwner' | 'stuck' | 'waitsForAgent' | 'wantsAgent'>

const lineOnly = (line: string, stuck: View['stuck'] = null): View => ({ line, retryAt: null, needsOwner: false, stuck })
const DRAFT = lineOnly('waits for the author, because the PR is a draft')
const PAUSED = lineOnly('waits for the owner to resume')
const NOT_YET = lineOnly('was not looked at yet')

const notChecked = (error: unknown): RepoProblem =>
  ({ kind: error instanceof ForgeError ? 'forge' : 'program', what: `The repo could not be checked: ${reasonOf(error)}` })

const waitsForReset = (howMuch: string): RepoProblem =>
  ({ kind: 'rate_limit', what: `The rate limit of the forge is ${howMuch}. The repo waits until it is reset.` })

export interface WatchDeps extends EngineDeps {
  readonly trouble: ForgeTrouble
  readonly awakeSince: () => number
}

export class RepoWatch {
  readonly repo: string
  readonly #deps: EngineDeps
  readonly #path: string
  readonly #problems: Problems
  readonly #failures: Failures
  readonly #crew: Crew | null
  readonly #file: RepoFile
  #prs: readonly PrSummary[] = []
  #views: ReadonlyMap<number, View> = new Map()
  // The PRs that were read since the program began.
  #read: ReadonlySet<number> = new Set()
  #forgotten: ReadonlySet<number> = new Set()
  // Settings, rules and the program itself can have changed while it was not running.
  #mustForgetAll = true
  #profile: { readonly value: RepoProfile; readonly at: number } | null = null
  #rules = ''
  #problem: RepoProblem | null = null
  #neverRead = true
  // null: also after a check that ended early, because nothing was wrong and the next one can be long after it.
  #checkedAt: number | null = null
  #lastChangeAt: number
  #quietSince: number | null = null
  #quietChecks = 0

  constructor(deps: WatchDeps, { repo, path }: WatchedRepo, crew: Crew | null) {
    this.#deps = deps
    this.#crew = crew
    this.repo = repo
    this.#path = path
    this.#problems = createProblems(repo, deps.journal, deps.clock, deps.log)
    this.#failures = createFailures({ ...deps, problems: this.#problems })
    this.#file = new RepoFile(deps, { repo, path }, this.#problems)
    this.#lastChangeAt = deps.clock.now()
  }

  // Whether something that a decision depends on, and that the forge does not show, is new since the last call.
  hasNewRules(): boolean {
    const { mode, paused } = this.#watched()
    const before = this.#rules
    this.#rules = JSON.stringify([mode, paused, this.#settings(), this.#agents()])
    return this.#rules !== before
  }

  // Makes the next check look at these PRs again, also if it is running now. If the journal fails, this throws, and
  // the next check forgets all PRs: the caller may not come back with the same change.
  forget(prs: readonly number[] | 'all', except: number | null = null): void {
    const { journal } = this.#deps
    const known = new Set([...this.#unsettled(), ...this.#prs.map((p) => p.number)])
    const chosen = [...known].filter((pr) => pr !== except && (prs === 'all' || prs.includes(pr)))
    this.#forgotten = new Set([...this.#forgotten, ...chosen])
    for (const pr of chosen) {
      try {
        journal.update(this.repo, pr, { last: null })
      } catch {
        // Its history is damaged. The next check says so.
      }
    }
  }

  // The same for a caller that cannot handle a journal that fails.
  forgetSafely(prs: readonly number[] | 'all'): void {
    try {
      this.forget(prs)
    } catch (error) {
      this.#problem = notChecked(error)
    }
  }

  // There may be a place for another agent.
  waitingForAgent(): readonly number[] {
    return [...this.#views].filter(([, v]) => v.waitsForAgent === true).map(([pr]) => pr)
  }

  wantsAgent(): boolean {
    return [...this.#views.values()].some((v) => v.wantsAgent === true)
  }

  // Gives the milliseconds until the next check.
  async check(signal: AbortSignal): Promise<number> {
    try {
      const wait = await this.#check(signal)
      await this.#failures.areOver()
      return wait
    } catch (error) {
      return this.#failed(error)
    }
  }

  status(): RepoStatus {
    const { mode, paused } = this.#watched()
    const views = this.#prs.map((p) => ({ p, view: this.#views.get(p.number) ?? NOT_YET }))
    return {
      repo: this.repo,
      mode,
      paused,
      quietSince: this.#quietSince,
      problem: this.#problem?.what ?? null,
      problemKind: this.#problem?.kind ?? null,
      checkedAt: this.#checkedAt,
      // Nobody waits for what a paused repo has to say.
      neverRead: this.#neverRead && !paused,
      working: this.#crew?.working(this.repo) ?? 0,
      needYou: views.filter(({ view }) => view.needsOwner).length,
      prs: views.map(({ p: { number: pr, title }, view: { line, stuck } }) =>
        ({ pr, title, line, stuck, neverRead: !paused && !this.#read.has(pr) })),
    }
  }

  #unsettled(): readonly number[] {
    try {
      return this.#deps.journal.unsettledPrs(this.repo)
    } catch (error) {
      this.#mustForgetAll = true
      throw error
    }
  }

  #watched(): WatchedRepo {
    const found = this.#deps.config.current().repos.find((r) => r.repo === this.repo)
    // It was just removed, and its last check still runs.
    return found ?? { repo: this.repo, path: this.#path, mode: 'watch-only', paused: true }
  }

  #agents(): GlobalSettings['agents'] {
    return this.#deps.config.current().owner.global.agents
  }

  #settings(): RepoSettings {
    const { owner, rules } = this.#deps.config.current()
    const valid = this.#file.valid
    const { settings } = resolveSettings(owner, rules, valid?.config ?? null, this.repo)
    // The repo has rules of its own that nobody could read yet.
    return valid === null ? { ...settings, merge: 'never' } : settings
  }

  #failed(error: unknown): number | Promise<number> {
    const resetsAt = error instanceof ForgeError ? resetIn(error) : null
    if (resetsAt !== null) {
      this.#problem = waitsForReset('used up')
      this.#checkedAt = null
      return untilReset(resetsAt, this.#deps.clock.now())
    }
    this.#problem = notChecked(error)
    return this.#failures.add(this.#problem)
  }

  async #check(signal: AbortSignal): Promise<number> {
    const { forge, clock, journal } = this.#deps
    const clone = { repo: this.repo, path: this.#path }
    // Something of an earlier job can still run in a worktree.
    await this.#crew?.recover()
    this.#prepare()
    if (!existsSync(this.#path)) return this.#cloneIsGone()
    this.#problems.isOver('clone')
    const overview = await asked(forge.overview(clone))
    this.#noteChanges(overview.prs)
    if (this.#watched().paused) {
      this.#problem = null
      this.#checkedAt = null
      this.#views = new Map(this.#prs.map((p) => [p.number, PAUSED]))
      return this.#wait(overview)
    }
    if (isExhausted(overview.rate, clock.now())) {
      this.#problem = waitsForReset('nearly used up')
      this.#checkedAt = null
      return this.#wait(overview)
    }
    noteHealth(journal, clock, this.repo, overview.health)
    await this.#readFile(overview.health?.sha ?? null, this.#needsPass(overview))
    const { problem } = this.#file
    this.#problem = problem === null ? null : { kind: 'repo_file', what: problem }
    await this.#passAll(overview, signal)
    this.#neverRead = false
    // null: it left out some of the PRs.
    this.#checkedAt = signal.aborted || this.#watched().paused ? null : clock.now()
    return this.#wait(overview)
  }

  // Here and not in the constructor, so that a journal that fails is shown and tried again.
  #prepare(): void {
    this.#file.restore()
    if (!this.#mustForgetAll) return
    this.forget('all')
    this.#mustForgetAll = false
  }

  #cloneIsGone(): number {
    const what = `The clone ${this.#path} is not there`
    this.#problem = { kind: 'clone', what }
    this.#problems.report('clone', null, what)
    // There is nothing to read, and the owner is told of it.
    this.#neverRead = false
    return MINUTE
  }

  #noteChanges(prs: readonly PrSummary[]): void {
    const text = (list: readonly PrSummary[]) => JSON.stringify(list.map((p) => [p.number, signature(p)]))
    const sorted = prs.toSorted((a, b) => a.number - b.number)
    if (text(sorted) !== text(this.#prs)) this.#lastChangeAt = this.#deps.clock.now()
    this.#prs = sorted
    const open = new Set(sorted.map((p) => p.number))
    this.#views = new Map([...this.#views].filter(([pr]) => open.has(pr)))
    this.#read = new Set([...this.#read].filter((pr) => open.has(pr)))
  }

  async #readFile(sha: string | null, isNeeded: boolean): Promise<void> {
    const textBefore = this.#file.valid?.text
    await this.#file.refresh(sha, isNeeded)
    if (this.hasNewRules()) this.forget('all')
    if (this.#file.valid?.text === textBefore) return
    const { owner, rules } = this.#deps.config.current()
    const { ignored } = resolveSettings(owner, rules, this.#file.valid?.config ?? null, this.repo)
    for (const { key, reason } of ignored) this.#deps.log(logSafe(`${this.repo}: .babysit.toml: ${key} is ignored: ${reason}`))
  }

  // In the journal as open or with a worktree, but no longer in the list.
  #gone({ prs }: Overview): readonly number[] {
    const open = new Set(prs.map((p) => p.number))
    return this.#deps.journal.unsettledPrs(this.repo).filter((pr) => !open.has(pr))
  }

  #needsPass(overview: Overview): boolean {
    const isDue = (path: () => Path['path']): boolean => {
      try {
        return path() !== 'skip'
      } catch {
        // Its history is damaged. It gets no pass, and is reported below.
        return false
      }
    }
    return (
      this.#gone(overview).some((pr) => isDue(() => this.#pathOfGone(pr))) ||
      this.#prs.some((summary) => isDue(() => this.#pathOf(summary)))
    )
  }

  async #passAll(overview: Overview, signal: AbortSignal): Promise<void> {
    // Without a pass, nothing more is asked of the forge.
    const ctx = this.#needsPass(overview) ? await this.#context(signal) : null
    // First, because the others may have waited for one of them.
    for (const pr of this.#gone(overview)) await this.#guarded(pr, signal, () => this.#passGone(ctx, pr))
    for (const summary of this.#prs) await this.#guarded(summary.number, signal, () => this.#passOpen(ctx, summary))
  }

  async #context(signal: AbortSignal): Promise<RepoContext> {
    const { forge, journal, clock, log, config } = this.#deps
    const clone = { repo: this.repo, path: this.#path }
    const profile = await this.#freshProfile()
    return {
      forge, journal, clock, log, clone, signal, profile, crew: this.#crew,
      folder: worktreesFolder(config.current().owner.global.worktreesDir, this.repo),
      problems: this.#problems,
      current: () => {
        const { paused, mode } = this.#watched()
        return { settings: this.#settings(), agents: this.#agents(), paused, watchOnly: mode === 'watch-only' }
      },
      isForgotten: (pr) => this.#forgotten.has(pr),
      onEnd: (pr) => {
        this.#lastChangeAt = this.#deps.clock.now()
        this.forget('all', pr)
      },
    }
  }

  async #freshProfile(): Promise<RepoProfile> {
    const now = this.#deps.clock.now()
    if (this.#profile === null || now - this.#profile.at >= PROFILE_LASTS) {
      const value = await asked(this.#deps.forge.profile({ repo: this.repo, path: this.#path }))
      this.#profile = { value, at: now }
    }
    return this.#profile.value
  }

  // One PR with a problem must not stop the others.
  async #guarded(pr: number, signal: AbortSignal, pass: () => Promise<View | null>): Promise<void> {
    if (signal.aborted || this.#watched().paused) return
    try {
      const view = await pass()
      if (view !== null) this.#read = new Set([...this.#read, pr])
      this.#show(pr, view)
    } catch (error) {
      const reason = reasonOf(error)
      this.forget([pr])
      if (error instanceof ForgeError) {
        const { waitsForAgent = false, wantsAgent = false } = this.#views.get(pr) ?? NOT_YET
        const line = lineOnly(`could not be read, and is tried again: ${reason}`)
        return this.#show(pr, { ...line, wantsAgent: waitsForAgent || wantsAgent })
      }
      // The summary has it as blocked.
      this.#read = new Set([...this.#read, pr])
      this.#problems.report(`pr ${pr}`, pr, reason)
      this.#show(pr, lineOnly(`cannot be handled: ${reason}`, 'blocked'))
    }
  }

  #show(pr: number, view: View | null): void {
    if (view !== null) this.#views = new Map([...this.#views, [pr, view]])
  }

  // Also null if the journal could not take that the PR was forgotten.
  #lastOf(pr: number): LastPass | null {
    const { last } = this.#deps.journal.history(this.repo, pr)
    return this.#forgotten.has(pr) ? null : last
  }

  #pathOf(summary: PrSummary): Path['path'] {
    return skipGate(summary, this.#lastOf(summary.number), this.#deps.clock.now()).path
  }

  // It has ended, and may have left a worktree.
  #pathOfGone(pr: number): 'skip' | 'full' {
    const last = this.#lastOf(pr)
    const isDue = last === null || (last.retryAt !== null && last.retryAt <= this.#deps.clock.now())
    return isDue || isNotedOpen(this.#deps.journal, this.repo, pr) ? 'full' : 'skip'
  }

  // Without a context no PR needed a pass a moment ago. One that needs it by now gets it in the next check.
  async #passOpen(ctx: RepoContext | null, summary: PrSummary): Promise<View | null> {
    const { journal, clock } = this.#deps
    const pr = summary.number
    if (!noteOpen(journal, clock, this.repo, pr)) return null
    const path = this.#pathOf(summary)
    if (path !== 'skip') return ctx === null ? null : this.#pass(ctx, pr, path)
    return summary.draft ? DRAFT : null
  }

  async #passGone(ctx: RepoContext | null, pr: number): Promise<View | null> {
    const path = this.#pathOfGone(pr)
    return path === 'skip' || ctx === null ? null : this.#pass(ctx, pr, path)
  }

  async #pass(ctx: RepoContext, pr: number, path: 'fast' | 'full'): Promise<View | null> {
    this.#forgotten = new Set([...this.#forgotten].filter((p) => p !== pr))
    const ended = await passOver(ctx, pr, path)
    this.#problems.isOver(`pr ${pr}`)
    // The list shows it only at the next check, which must be soon.
    if (ended?.outcome === 'updated') this.#lastChangeAt = this.#deps.clock.now()
    return ended
  }

  #wait({ rate }: Overview): number {
    const now = this.#deps.clock.now()
    const moving = isMoving(this.#prs, (this.#crew?.working(this.repo) ?? 0) > 0, this.#lastChangeAt, now)
    this.#quietSince = moving ? null : (this.#quietSince ?? now)
    this.#quietChecks = moving ? 0 : this.#quietChecks + 1
    const usual = nextCheck({ moving, quietChecks: Math.max(0, this.#quietChecks - 1), rate, now })
    if (isExhausted(rate, now)) return usual
    const due = [...this.#views.values()].flatMap((v) => (v.retryAt === null ? [] : [v.retryAt - now]))
    return Math.max(SHORTEST_WAIT, Math.min(usual, ...due))
  }
}
