// The owner's settings, standing rules and list of repos. An edit applies by itself, unless it is wrong.
import type { StandingRule } from '../core/settings-schema.js'
import type { Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'
import {
  FILES,
  parseConfig,
  readTexts,
  reposText,
  withRule,
  writeText,
  type Config,
  type FileName,
  type Texts,
  type WatchedRepo,
} from './config-files.js'
import { isEventName } from './event-names.js'
import { openProblems, PROBLEM_OVER } from './problems.js'

export type { Config, WatchedRepo } from './config-files.js'

export interface ConfigStore {
  // The last good config. Without one, nothing is watched.
  current(): Config
  onChange(f: () => void): () => void
  // Both throw if the result would be wrong, or if they would write over an edit that is not in force.
  saveRepos(repos: readonly WatchedRepo[]): void
  addRule(rule: StandingRule): void
  // Why the files as they are now are not in force.
  problem(): string | null
}

export interface OpenConfigStore extends ConfigStore {
  // Stops looking for edits.
  close(): void
}

interface Good {
  readonly texts: Texts
  readonly config: Config
}

const LOOK_EVERY_MS = 2000
// The keys of its problems. Without a good config, nothing is watched.
const WRONG = 'config'
const NONE = 'no-config'
const NO_TEXTS: Texts = { config: '', repos: '', rules: '' }

const nothing = (): Config => {
  const parsed = parseConfig(NO_TEXTS)
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'))
  return parsed.value
}

// Those in a notifier's list that never come.
export const unknownEvents = (config: Config | undefined): readonly string[] => [
  ...new Set((config?.owner.global.notify ?? []).flatMap(({ events }) => events ?? []).filter((name) => !isEventName(name))),
]

const isSame = (a: Texts, b: Texts): boolean => FILES.every((name) => a[name] === b[name])

class FileConfigStore implements OpenConfigStore {
  readonly #folder: string
  readonly #journal: Journal
  readonly #clock: Clock
  readonly #closing = new AbortController()
  readonly #nothing = nothing()
  #good: Good | null = null
  #problem: string | null = null
  // What the last look found, if it is not in force yet.
  #seen: Texts | null = null
  #listeners: readonly { readonly hear: () => void }[] = []

  constructor(folder: string, journal: Journal, clock: Clock) {
    this.#folder = folder
    this.#journal = journal
    this.#clock = clock
    this.#load(readTexts(folder))
    void this.#watch()
  }

  current(): Config {
    return this.#good?.config ?? this.#nothing
  }

  problem(): string | null {
    return this.#problem
  }

  onChange(f: () => void): () => void {
    const entry = { hear: f }
    this.#listeners = [...this.#listeners, entry]
    return () => {
      this.#listeners = this.#listeners.filter((l) => l !== entry)
    }
  }

  saveRepos(repos: readonly WatchedRepo[]): void {
    this.#save('repos', () => reposText(repos))
  }

  addRule(rule: StandingRule): void {
    this.#save('rules', (before) => withRule(before, rule))
  }

  close(): void {
    this.#closing.abort()
  }

  async #watch(): Promise<void> {
    const { signal } = this.#closing
    while (!signal.aborted) {
      // Only `close` ends the sleep early.
      await this.#clock.sleep(LOOK_EVERY_MS, signal).catch(() => {})
      if (signal.aborted) return
      try {
        this.#look()
      } catch (error) {
        // Such as a journal that cannot be written. The next look tries again.
        this.#problem = `The config could not be loaded: ${String(error)}`
      }
    }
  }

  // An editor can empty a file before it writes it. So a new text counts only if it is still there on the
  // next look: an empty file would drop every stricter setting.
  #look(): void {
    const read = readTexts(this.#folder)
    if (!read.ok) return this.#load(read)
    const isSettled = this.#seen !== null && isSame(this.#seen, read.value)
    this.#seen = read.value
    const isInForce = this.#problem === null && this.#good !== null && isSame(this.#good.texts, read.value)
    if (isSettled && !isInForce) this.#load(read)
  }

  #load(read: ReturnType<typeof readTexts>): void {
    if (!read.ok) return this.#refuse(read.errors.join('\n'))
    const parsed = parseConfig(read.value)
    if (!parsed.ok) return this.#refuse(parsed.errors.join('\n'))
    this.#endProblems()
    this.#problem = null
    if (this.#good === null || !isSame(this.#good.texts, read.value))
      this.#use({ texts: read.value, config: parsed.value })
  }

  #refuse(problem: string): void {
    if (problem === this.#problem) return
    this.#problem = problem
    if (this.#good === null) this.#tell('program.problem', `Nothing is watched, because the config is wrong. ${problem}`, { key: NONE })
    else this.#tell('config.invalid', `The last good config stays in force. ${problem}`, { key: WRONG })
  }

  // Also those from before a restart.
  #endProblems(): void {
    const open = openProblems(this.#journal, '')
    for (const key of [WRONG, NONE]) if (open.has(key)) this.#tell(PROBLEM_OVER, 'the config is valid again', { key })
  }

  #use(good: Good): void {
    const before = this.#good?.config.owner.unwatched ?? []
    const eventsBefore = unknownEvents(this.#good?.config)
    this.#good = good
    for (const name of good.config.owner.unwatched)
      if (!before.includes(name))
        this.#tell('config.unknown_repo', `config.toml has a table for ${name}, which is not watched, so it does nothing`, { name })
    for (const name of unknownEvents(good.config))
      if (!eventsBefore.includes(name))
        this.#tell('config.unknown_event', `config.toml has a notifier for the event ${name}, which does not exist, so it never comes`, { name })
    for (const { hear } of this.#listeners) hear()
  }

  #tell(type: string, reason: string, data: unknown = null): void {
    this.#journal.append({ at: this.#clock.now(), repo: '', pr: null, type, actionId: null, reason, data })
  }

  #save(name: FileName, change: (before: string) => string): void {
    const read = readTexts(this.#folder)
    const good = this.#good
    if (good === null || !read.ok || read.value[name] !== good.texts[name])
      throw new Error(`${name}.toml was not changed, because it has an edit that is not in force. ${this.#whyNot(read)}`)
    const texts = { ...good.texts, [name]: change(good.texts[name]) }
    const parsed = parseConfig(texts)
    if (!parsed.ok) throw new Error(`${name}.toml was not changed. ${parsed.errors.join('\n')}`)
    writeText(this.#folder, name, texts[name])
    this.#use({ texts, config: parsed.value })
  }

  #whyNot(read: ReturnType<typeof readTexts>): string {
    const parsed = read.ok ? parseConfig(read.value) : read
    return parsed.ok ? 'Try again in a few seconds.' : parsed.errors.join('\n')
  }
}

export const openConfigStore = (o: {
  readonly folder: string
  readonly journal: Journal
  readonly clock: Clock
}): OpenConfigStore => new FileConfigStore(o.folder, o.journal, o.clock)
