// One watched repo: what a check of it does, and what the program remembers between two checks.
import { existsSync } from 'node:fs'
import type { PrSummary, RepoProfile } from '../core/facts.js'
import { openHeadsOf } from '../core/gate-input.js'
import type { Overview } from '../core/ports.js'
import { isExhausted, isMoving, nextCheck } from '../core/schedule.js'
import { resolveSettings } from '../core/settings.js'
import type { RepoSettings } from '../core/settings-schema.js'
import { signature, skipGate } from '../core/skip-gate.js'
import type { RepoStatus } from '../core/status.js'
import type { WatchedRepo } from './config-store.js'
import { asked, ForgeError, reasonOf, type Ended, type EngineDeps, type RepoContext } from './context.js'
import { isNotedOpen, noteOpen, passOver } from './pass.js'
import { createProblems, type Problems } from './problems.js'
import { RepoFile } from './repo-file.js'
import { worktreesFolder } from './state.js'

const MINUTE = 60_000
// So that nothing that is already due makes the checks follow each other without a pause.
const SHORTEST_WAIT = 1000
const PROFILE_LASTS = 60 * MINUTE
// A Mac that wakes up without a network is no problem to tell of. This many failures in a row are.
const FAILURES_TO_REPORT = 5

type View = Pick<Ended, 'line' | 'retryAt' | 'needsOwner'>

const lineOnly = (line: string): View => ({ line, retryAt: null, needsOwner: false })
const DRAFT = lineOnly('waits for the author, because the PR is a draft')
const PAUSED = lineOnly('waits for the owner to resume')
const NOT_YET = lineOnly('was not looked at yet')

export class RepoWatch {
  readonly repo: string
  readonly #deps: EngineDeps
  readonly #path: string
  readonly #problems: Problems
  readonly #file: RepoFile
  #prs: readonly PrSummary[] = []
  #views: ReadonlyMap<number, View> = new Map()
  #forgotten: ReadonlySet<number> = new Set()
  #profile: { readonly value: RepoProfile; readonly at: number } | null = null
  #rules = ''
  #problem: string | null = null
  #failures = 0
  #lastChangeAt: number
  #quietSince: number | null = null
  #quietChecks = 0

  constructor(deps: EngineDeps, { repo, path }: WatchedRepo) {
    this.#deps = deps
    this.repo = repo
    this.#path = path
    this.#problems = createProblems(repo, deps.journal, deps.clock, deps.log)
    this.#file = new RepoFile(deps, { repo, path }, this.#problems)
    this.#lastChangeAt = deps.clock.now()
    // Settings, rules and the program itself can have changed while it was not running.
    this.forget('all')
  }

  // Whether something that a decision depends on, and that the forge does not show, is new since the last call.
  hasNewRules(): boolean {
    const { mode, paused } = this.#watched()
    const before = this.#rules
    this.#rules = JSON.stringify([mode, paused, this.#settings()])
    return this.#rules !== before
  }

  // Makes the next check look at these PRs again, also if it is running now.
  forget(prs: readonly number[] | 'all', except: number | null = null): void {
    const { journal } = this.#deps
    const known = new Set([...journal.unsettledPrs(this.repo), ...this.#prs.map((p) => p.number)])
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

  // Gives the milliseconds until the next check.
  async check(signal: AbortSignal): Promise<number> {
    try {
      const wait = await this.#check(signal)
      this.#failures = 0
      this.#problems.isOver('forge')
      return wait
    } catch (error) {
      return this.#failed(reasonOf(error))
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
      problem: this.#problem,
      // Stage B: the PRs with a running job.
      working: 0,
      needYou: views.filter(({ view }) => view.needsOwner).length,
      prs: views.map(({ p, view }) => ({ pr: p.number, title: p.title, line: view.line })),
    }
  }

  #watched(): WatchedRepo {
    const found = this.#deps.config.current().repos.find((r) => r.repo === this.repo)
    // It was just removed, and its last check still runs.
    return found ?? { repo: this.repo, path: this.#path, mode: 'watch-only', paused: true }
  }

  #settings(): RepoSettings {
    const { owner, rules } = this.#deps.config.current()
    const valid = this.#file.valid
    const { settings } = resolveSettings(owner, rules, valid?.config ?? null, this.repo)
    // The repo has rules of its own that nobody could read yet.
    return valid === null ? { ...settings, merge: 'never' } : settings
  }

  #failed(reason: string): number {
    this.#failures += 1
    this.#problem = `The repo could not be checked: ${reason}`
    if (this.#failures === FAILURES_TO_REPORT) this.#problems.report('forge', null, this.#problem)
    // Growing gaps, as for a quiet repo.
    const rate = { remaining: 1, limit: 1, resetsAt: 0 }
    return nextCheck({ moving: false, quietChecks: this.#failures - 1, rate, now: this.#deps.clock.now() })
  }

  async #check(signal: AbortSignal): Promise<number> {
    const { forge, clock } = this.#deps
    const clone = { repo: this.repo, path: this.#path }
    if (!existsSync(this.#path)) return this.#cloneIsGone()
    this.#problems.isOver('clone')
    const overview = await asked(forge.overview(clone))
    this.#noteChanges(overview.prs)
    if (this.#watched().paused) {
      this.#problem = null
      this.#views = new Map(this.#prs.map((p) => [p.number, PAUSED]))
      return this.#wait(overview)
    }
    if (isExhausted(overview.rate, clock.now())) {
      this.#problem = 'The rate limit of the forge is nearly used up. The repo waits until it is reset.'
      return this.#wait(overview)
    }
    this.#noteHealth(overview.health)
    await this.#readFile(overview.health?.sha ?? null)
    this.#problem = this.#file.problem
    await this.#passAll(overview, signal)
    return this.#wait(overview)
  }

  #cloneIsGone(): number {
    this.#problem = `The clone ${this.#path} is not there`
    this.#problems.report('clone', null, this.#problem)
    return MINUTE
  }

  #noteChanges(prs: readonly PrSummary[]): void {
    const text = (list: readonly PrSummary[]) => JSON.stringify(list.map((p) => [p.number, signature(p)]))
    const sorted = prs.toSorted((a, b) => a.number - b.number)
    if (text(sorted) !== text(this.#prs)) this.#lastChangeAt = this.#deps.clock.now()
    this.#prs = sorted
    const open = new Set(sorted.map((p) => p.number))
    this.#views = new Map([...this.#views].filter(([pr]) => open.has(pr)))
  }

  #noteHealth(health: Overview['health']): void {
    if (health === null || health.red.length === 0) return
    const { journal, clock } = this.#deps
    const type = 'default_branch.red'
    const isKnown = journal
      .since(0, [type])
      .some((e) => e.repo === this.repo && JSON.stringify(e.data).includes(health.sha))
    if (isKnown) return
    const names = health.red.map((r) => r.workflow).join(', ')
    const reason = `${health.branch} fails: ${names}`
    journal.append({ at: clock.now(), repo: this.repo, pr: null, type, actionId: null, reason, data: health })
  }

  async #readFile(sha: string | null): Promise<void> {
    const textBefore = this.#file.valid?.text
    await this.#file.refresh(sha)
    if (this.hasNewRules()) this.forget('all')
    if (this.#file.valid?.text === textBefore) return
    const { owner, rules } = this.#deps.config.current()
    const { ignored } = resolveSettings(owner, rules, this.#file.valid?.config ?? null, this.repo)
    for (const { key, reason } of ignored) this.#deps.log(`${this.repo}: .babysit.toml: ${key} is ignored: ${reason}`)
  }

  async #passAll({ prs }: Overview, signal: AbortSignal): Promise<void> {
    const ctx = await this.#context(prs, signal)
    const open = new Set(prs.map((p) => p.number))
    // First, because the others may have waited for one of them.
    for (const pr of this.#deps.journal.unsettledPrs(this.repo))
      if (!open.has(pr)) await this.#guarded(pr, signal, () => this.#passGone(ctx, pr))
    for (const summary of this.#prs) await this.#guarded(summary.number, signal, () => this.#passOpen(ctx, summary))
  }

  async #context(prs: readonly PrSummary[], signal: AbortSignal): Promise<RepoContext> {
    const { forge, journal, clock, log, config } = this.#deps
    const clone = { repo: this.repo, path: this.#path }
    const profile = await this.#freshProfile()
    return {
      forge, journal, clock, log, clone, signal, profile,
      folder: worktreesFolder(config.current().owner.global.worktreesDir, this.repo),
      openHeads: openHeadsOf(prs),
      problems: this.#problems,
      current: () => {
        const { paused, mode } = this.#watched()
        return { settings: this.#settings(), paused, watchOnly: mode === 'watch-only' }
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
      this.#show(pr, await pass())
    } catch (error) {
      const reason = reasonOf(error)
      this.forget([pr])
      if (error instanceof ForgeError) return this.#show(pr, lineOnly(`could not be read, and is tried again: ${reason}`))
      this.#problems.report(`pr ${pr}`, pr, reason)
      this.#show(pr, lineOnly(`cannot be handled: ${reason}`))
    }
  }

  #show(pr: number, view: View | null): void {
    if (view !== null) this.#views = new Map([...this.#views, [pr, view]])
  }

  async #passOpen(ctx: RepoContext, summary: PrSummary): Promise<View | null> {
    const pr = summary.number
    if (!noteOpen(ctx, pr)) return null
    const { last } = this.#deps.journal.history(this.repo, pr)
    const { path } = skipGate(summary, last, this.#deps.clock.now())
    if (path !== 'skip') return this.#pass(ctx, pr, path)
    return summary.draft ? DRAFT : null
  }

  // It is no longer in the list: it has ended, and may have left a worktree.
  async #passGone(ctx: RepoContext, pr: number): Promise<View | null> {
    const { last } = this.#deps.journal.history(this.repo, pr)
    const isDue = last === null || (last.retryAt !== null && last.retryAt <= this.#deps.clock.now())
    return isDue || isNotedOpen(ctx, pr) ? this.#pass(ctx, pr, 'full') : null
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
    const moving = isMoving(this.#prs, false, this.#lastChangeAt, now)
    this.#quietSince = moving ? null : (this.#quietSince ?? now)
    this.#quietChecks = moving ? 0 : this.#quietChecks + 1
    const usual = nextCheck({ moving, quietChecks: Math.max(0, this.#quietChecks - 1), rate, now })
    if (isExhausted(rate, now)) return usual
    const due = [...this.#views.values()].flatMap((v) => (v.retryAt === null ? [] : [v.retryAt - now]))
    return Math.max(SHORTEST_WAIT, Math.min(usual, ...due))
  }
}
