// The loop that runs everything: it checks each repo, lets the core decide, and has the decision carried out.
import type { StatusView } from '../core/status.js'
import { localDay } from '../core/summary.js'
import { systemZone } from './clock.js'
import { reasonOf, type EngineDeps } from './context.js'
import { createCrew, type Crew } from './crew.js'
import { createForgeTrouble, type ForgeTrouble } from './forge-trouble.js'
import { logSafe } from './plugin-calls.js'
import { problemsNow } from './open-problems.js'
import { createProblems } from './problems.js'
import { RepoWatch } from './repo-watch.js'
import { createWakefulness, startLoop, type Loop, type Wakefulness } from './scheduler.js'
import type { WatchedRepo } from './config-store.js'

export type { EngineDeps } from './context.js'

export interface Engine {
  start(): void
  // Resolves when the actions that run have ended. No other one starts.
  stop(): Promise<void>
  // Without a repo, all of them. Rejects unless the engine runs and watches the repo.
  checkNow(repo?: string): Promise<void>
  // Has the agents with a problem looked at again.
  checkAgents(): Promise<void>
  status(): StatusView
  // Forgets the last pass of these PRs and checks at once. For changes that the forge does not show.
  wake(repo: string, prs: readonly number[] | 'all'): void
}

interface Watching {
  readonly watch: RepoWatch
  readonly loop: Loop
  readonly path: string
}

// A day has 25 hours when the clocks go back.
const LONGEST_DAY = 25 * 60 * 60_000

const todayOf = ({ journal, config, clock, zone = systemZone() }: EngineDeps): StatusView['today'] => {
  const now = clock.now()
  const today = localDay(now, zone)
  const types = journal
    .since(now - LONGEST_DAY, ['pr.merged', 'hard_call.decided', 'question.asked'])
    .filter((e) => localDay(e.at, zone) === today)
    .map((e) => e.type)
  const count = (type: string) => types.filter((t) => t === type).length
  const spent = config.current().repos.map(({ repo }) => journal.spend(repo, today))
  return {
    merged: count('pr.merged'),
    hardCalls: count('hard_call.decided'),
    questions: count('question.asked'),
    usd: spent.reduce((sum, { usd }) => sum + usd, 0),
    estimated: spent.some((s) => s.estimated),
  }
}

class RunningEngine implements Engine {
  readonly #deps: EngineDeps
  readonly #trouble: ForgeTrouble
  readonly #awake: Wakefulness
  #watching: ReadonlyMap<string, Watching> = new Map()
  // By repo: resolves when the last check of its former loop has ended.
  #ending: ReadonlyMap<string, Promise<void>> = new Map()
  // null: there are no agents, or the engine does not run.
  #crew: Crew | null = null
  #running: { readonly stopping: AbortController; readonly unsubscribe: () => void; readonly jumps: Promise<void>; readonly firstLook: Promise<void> } | null = null

  constructor(deps: EngineDeps) {
    this.#deps = deps
    const { forge, journal, clock, log } = deps
    this.#trouble = createForgeTrouble(forge, createProblems('', journal, clock, log, 'program.problem'))
    this.#awake = createWakefulness(clock)
  }

  start(): void {
    if (this.#running !== null) return
    const stopping = new AbortController()
    this.#crew = this.#newCrew()
    this.#running = {
      stopping,
      unsubscribe: this.#deps.config.onChange(() => this.#followSafely()),
      jumps: this.#awake.watch(stopping.signal, () => this.#checkAll()),
      firstLook: this.#lookAtAgents(),
    }
    this.#follow()
  }

  async stop(): Promise<void> {
    const running = this.#running
    if (running === null) return
    this.#running = null
    running.unsubscribe()
    running.stopping.abort()
    for (const repo of this.#watching.keys()) this.#unwatch(repo)
    await Promise.all([...this.#ending.values(), running.jumps, running.firstLook, this.#crew?.stop()])
  }

  async checkNow(repo?: string): Promise<void> {
    if (this.#running === null) throw new Error('The engine is not running')
    const chosen = [...this.#watching.values()].filter(({ watch }) => repo === undefined || watch.repo === repo)
    if (repo !== undefined && chosen.length === 0) throw new Error(`${repo} is not watched`)
    await Promise.all(chosen.map(({ loop }) => loop.request()))
  }

  async checkAgents(): Promise<void> {
    await this.#deps.agents?.jobs.checkAgents()
  }

  status(): StatusView {
    const repos = this.#deps.config.current().repos.flatMap(({ repo }) => {
      const found = this.#watching.get(repo)
      return found === undefined ? [] : [found.watch.status()]
    })
    const { journal, config, clock } = this.#deps
    const watches = [...this.#watching.values()].map(({ watch }) => watch)
    const agents = this.#deps.agents?.jobs.agents() ?? null
    const needs = {
      isWaiting: watches.some((w) => w.waitingForAgent().length > 0), isWanted: watches.some((w) => w.wantsAgent()),
      isNoneUsable: agents !== null && agents.work === null,
    }
    return { repos, agents, problems: problemsNow(journal, config, { at: clock.now(), ...needs }), today: todayOf(this.#deps) }
  }

  wake(repo: string, prs: readonly number[] | 'all'): void {
    const found = this.#watching.get(repo)
    if (found === undefined) return
    found.watch.forgetSafely(prs)
    void found.loop.request()
  }

  #newCrew(): Crew | null {
    const { agents, journal, clock, log, config } = this.#deps
    if (agents === undefined) return null
    const onNews = (repo: string, pr: number) => {
      this.wake(repo, [pr])
      for (const [name, { watch }] of this.#watching) {
        const waiting = watch.waitingForAgent()
        if (waiting.length > 0) this.wake(name, waiting)
      }
    }
    return createCrew(agents, { journal, clock, log, global: () => config.current().owner.global, onNews })
  }

  #checkAll(): void {
    for (const { loop } of this.#watching.values()) void loop.request()
  }

  // So that the status says who does the work before the first job. A job checks its agent itself.
  async #lookAtAgents(): Promise<void> {
    try {
      await this.checkAgents()
    } catch (error) {
      this.#deps.log(logSafe(`The agents could not be checked: ${reasonOf(error)}`))
    }
  }

  // An error here must not reach whoever changed the config.
  #followSafely(): void {
    try {
      this.#follow()
    } catch (error) {
      this.#deps.log(logSafe(`The new config could not be followed: ${reasonOf(error)}`))
    }
  }

  // Brings what is watched in line with the config.
  #follow(): void {
    const { repos } = this.#deps.config.current()
    for (const [repo, { path }] of this.#watching)
      if (!repos.some((r) => r.repo === repo && r.path === path)) this.#unwatch(repo)
    for (const watched of repos) this.#followOne(watched)
  }

  #unwatch(repo: string): void {
    const found = this.#watching.get(repo)
    if (found === undefined) return
    this.#crew?.cancel(repo)
    // A loop that still waits for the one before it ends after that one, so the latest is enough.
    this.#ending = new Map([...this.#ending, [repo, found.loop.stop()]])
    this.#watching = new Map([...this.#watching].filter(([name]) => name !== repo))
  }

  // Its first check waits for the former loop of the repo, because the actions in one repo run one at a time. That
  // check forgets the last passes, so also one that the former loop recorded meanwhile.
  #startLoop(watch: RepoWatch): Loop {
    let former = this.#ending.get(watch.repo)
    return startLoop(this.#deps.clock, async (signal) => {
      if (former !== undefined) {
        await former
        former = undefined
        if (signal.aborted) return 0
      }
      return watch.check(signal)
    })
  }

  #followOne(watched: WatchedRepo): void {
    const { repo, path } = watched
    const found = this.#watching.get(repo)
    if (found === undefined) {
      const watch = new RepoWatch({ ...this.#deps, trouble: this.#trouble, awakeSince: this.#awake.since }, watched, this.#crew)
      const loop = this.#startLoop(watch)
      this.#watching = new Map([...this.#watching, [repo, { watch, loop, path }]])
      return
    }
    if (found.watch.hasNewRules()) this.wake(repo, 'all')
  }
}

export const createEngine = (deps: EngineDeps): Engine => new RunningEngine(deps)
