// The loop that runs everything: it checks each repo, lets the core decide, and has the decision carried out.
import type { StatusView } from '../core/status.js'
import { reasonOf, type EngineDeps } from './context.js'
import { logSafe } from './plugin-calls.js'
import { RepoWatch } from './repo-watch.js'
import { startLoop, watchForJumps, type Loop } from './scheduler.js'
import type { WatchedRepo } from './config-store.js'

export type { EngineDeps } from './context.js'

export interface Engine {
  start(): void
  // Resolves when the actions that run have ended. No other one starts.
  stop(): Promise<void>
  // Without a repo, all of them. Rejects unless the engine runs and watches the repo.
  checkNow(repo?: string): Promise<void>
  status(): StatusView
  // Forgets the last pass of these PRs and checks at once. For changes that the forge does not show.
  wake(repo: string, prs: readonly number[] | 'all'): void
}

interface Watching {
  readonly watch: RepoWatch
  readonly loop: Loop
  readonly path: string
}

const pad = (n: number): string => String(n).padStart(2, '0')
// In the owner's own time zone.
const dayOf = (at: Date): string => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`

const todayOf = ({ journal, config, clock }: EngineDeps): StatusView['today'] => {
  const now = new Date(clock.now())
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const types = journal.since(midnight, ['pr.merged', 'hard_call.decided', 'question.asked']).map((e) => e.type)
  const count = (type: string) => types.filter((t) => t === type).length
  const spent = config.current().repos.map(({ repo }) => journal.spend(repo, dayOf(now)))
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
  #watching: ReadonlyMap<string, Watching> = new Map()
  // By repo: resolves when the last check of its former loop has ended.
  #ending: ReadonlyMap<string, Promise<void>> = new Map()
  #running: { readonly stopping: AbortController; readonly unsubscribe: () => void; readonly jumps: Promise<void> } | null = null

  constructor(deps: EngineDeps) {
    this.#deps = deps
  }

  start(): void {
    if (this.#running !== null) return
    const stopping = new AbortController()
    this.#running = {
      stopping,
      unsubscribe: this.#deps.config.onChange(() => this.#followSafely()),
      jumps: watchForJumps(this.#deps.clock, stopping.signal, () => this.#checkAll()),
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
    await Promise.all([...this.#ending.values(), running.jumps])
  }

  async checkNow(repo?: string): Promise<void> {
    if (this.#running === null) throw new Error('The engine is not running')
    const chosen = [...this.#watching.values()].filter(({ watch }) => repo === undefined || watch.repo === repo)
    if (repo !== undefined && chosen.length === 0) throw new Error(`${repo} is not watched`)
    await Promise.all(chosen.map(({ loop }) => loop.request()))
  }

  status(): StatusView {
    const repos = this.#deps.config.current().repos.flatMap(({ repo }) => {
      const found = this.#watching.get(repo)
      return found === undefined ? [] : [found.watch.status()]
    })
    return { repos, today: todayOf(this.#deps) }
  }

  wake(repo: string, prs: readonly number[] | 'all'): void {
    const found = this.#watching.get(repo)
    if (found === undefined) return
    found.watch.forget(prs)
    void found.loop.request()
  }

  #checkAll(): void {
    for (const { loop } of this.#watching.values()) void loop.request()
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
    // A loop that still waits for the one before it ends after that one, so the latest is enough.
    this.#ending = new Map([...this.#ending, [repo, found.loop.stop()]])
    this.#watching = new Map([...this.#watching].filter(([name]) => name !== repo))
  }

  // Its first check waits for the former loop of the repo, because the actions in one repo run one at a time.
  #startLoop(watch: RepoWatch): Loop {
    let former = this.#ending.get(watch.repo)
    return startLoop(this.#deps.clock, async (signal) => {
      if (former !== undefined) {
        await former
        former = undefined
        if (signal.aborted) return 0
        // The former loop can have recorded a pass since this one was made.
        watch.forget('all')
      }
      return watch.check(signal)
    })
  }

  #followOne(watched: WatchedRepo): void {
    const { repo, path } = watched
    const found = this.#watching.get(repo)
    if (found === undefined) {
      const watch = new RepoWatch(this.#deps, watched)
      const loop = this.#startLoop(watch)
      this.#watching = new Map([...this.#watching, [repo, { watch, loop, path }]])
      return
    }
    if (found.watch.hasNewRules()) this.wake(repo, 'all')
  }
}

export const createEngine = (deps: EngineDeps): Engine => new RunningEngine(deps)
