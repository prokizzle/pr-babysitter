// Tells the owner of what the journal hears. Each notice is an action in the journal before it is sent, so that a
// restart neither loses nor repeats it.
import { z } from 'zod'
import { canonical, sha256 } from '../core/hash.js'
import type { JournalEvent } from '../core/history.js'
import type { Notice } from '../core/ports.js'
import { retryDelay } from '../core/schedule.js'
import type { Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'
import type { ConfigStore } from './config-store.js'
import { reasonOf } from './context.js'
import { isRepeat, nameFor, NOTICE } from './notice-rules.js'
import { textOf } from './notice-text.js'
import { targetsOf, type NotifierTarget, type StartNotifier } from './notifiers.js'
import { logSafe } from './plugin-calls.js'
import { notifierClient } from './plugin-clients.js'
import { PluginError, type Log, type PluginHandle } from './plugin-host.js'

const ID_LENGTH = 32
const MOST_TRIES = 5
// For the notices that are on their way when the program stops.
const LAST_NOTICES_MS = 5000
const GONE = 'its notifier is no longer in the config'

export interface NoticesDeps {
  readonly journal: Journal
  readonly config: Pick<ConfigStore, 'current' | 'problem' | 'onChange'>
  readonly clock: Clock
  readonly log: Log
  readonly zone: string
  readonly startNotifier: StartNotifier
}

export interface Notices {
  // Resolves when nothing is on its way any more. What was not sent is sent after the next start.
  stop(): Promise<void>
}

// `to` is the ID of the notifier.
const stored = z.object({
  to: z.string(),
  notice: z.object({ event: z.string(), title: z.string(), body: z.string(), data: z.unknown() }),
})

class RunningNotices implements Notices {
  readonly #deps: NoticesDeps
  readonly #stopping = new AbortController()
  readonly #unsubscribe: readonly (() => void)[]
  // By notifier. In each one, a notice waits for the one before it.
  #lanes: ReadonlyMap<string, Promise<void>> = new Map()
  #handles: ReadonlyMap<string, PluginHandle> = new Map()
  // Of the notifiers that are no longer in the config.
  #ending: readonly Promise<void>[] = []

  constructor(deps: NoticesDeps, since: number) {
    this.#deps = deps
    const { journal, config } = deps
    this.#unsubscribe = [journal.onEvent((e) => this.#hear(e)), config.onChange(() => this.#safely(() => this.#endOld()))]
    this.#safely(() => {
      for (const e of journal.unfinished()) if (e.type === NOTICE) this.#enqueue(e)
      for (const e of journal.since(since)) if (e.type !== NOTICE) this.#hear(e)
    })
  }

  async stop(): Promise<void> {
    for (const f of this.#unsubscribe) f()
    this.#stopping.abort()
    const lanes = Promise.all(this.#lanes.values())
    const patience = new AbortController()
    await Promise.race([lanes, this.#deps.clock.sleep(LAST_NOTICES_MS, patience.signal).catch(() => {})])
    patience.abort()
    await Promise.all([...this.#ending, ...[...this.#handles.values()].map((h) => h.stop())])
    await lanes
  }

  // An error here must not reach whoever wrote the event.
  #safely(f: () => void): void {
    try {
      f()
    } catch (error) {
      this.#say(`A notice failed: ${reasonOf(error)}`)
    }
  }

  #say(text: string): void {
    this.#deps.log(logSafe(text))
  }

  #targets(): readonly NotifierTarget[] {
    return targetsOf(this.#deps.config.current().owner.global)
  }

  // The notices that it journals are heard here too, and only then are they on their way.
  #hear(e: JournalEvent): void {
    this.#safely(() => {
      if (e.type === NOTICE) return this.#enqueue(e)
      const { journal, zone } = this.#deps
      const wanted = this.#targets().flatMap((target) => {
        const event = nameFor(e.type, target.events)
        return event === null ? [] : [{ to: target.id, event }]
      })
      if (wanted.length === 0 || isRepeat(e, journal, zone)) return
      const { id, at, repo, pr, type, reason, data } = e
      const words = textOf(e)
      for (const { to, event } of wanted) {
        const notice: Notice = { event, ...words, data: { at, repo, pr, type, reason, data } }
        const action = `${NOTICE}-${sha256(canonical([to, id])).slice(0, ID_LENGTH)}`
        // Not under the PR: its end would end this too.
        journal.intend({ id: action, repo: '', pr: null, type: NOTICE, reason: words.title, data: { to, notice } })
      }
    })
  }

  #enqueue({ actionId, data }: JournalEvent): void {
    if (actionId === null) return
    const { to, notice } = stored.parse(data)
    const before = this.#lanes.get(to) ?? Promise.resolve()
    const lane = before.then(() => this.#deliver(actionId, to, notice)).catch((error: unknown) => {
      this.#say(`A notice failed: ${reasonOf(error)}`)
    })
    this.#lanes = new Map([...this.#lanes, [to, lane]])
  }

  async #deliver(id: string, to: string, notice: Notice): Promise<void> {
    const { journal, config } = this.#deps
    if (this.#stopping.signal.aborted) return
    const target = this.#targets().find((t) => t.id === to)
    if (target === undefined) {
      // A config that is wrong may still have it.
      if (config.problem() === null) journal.complete(id, { ok: false, detail: GONE })
      return
    }
    const error = await this.#send(target, notice)
    if (error === null) return journal.complete(id, { ok: true, detail: `sent by ${target.plugin}` })
    if (this.#stopping.signal.aborted) return
    this.#say(`A notice was not sent: ${notice.title}: ${reasonOf(error)}`)
    journal.complete(id, { ok: false, detail: reasonOf(error) })
  }

  // Gives the last error. Only a plugin that is down is asked again: one that failed may have sent the notice.
  async #send(target: NotifierTarget, notice: Notice): Promise<unknown> {
    const { clock } = this.#deps
    const { signal } = this.#stopping
    for (let tries = 1; ; tries += 1) {
      try {
        await notifierClient(this.#handleOf(target)).notify(notice)
        return null
      } catch (error) {
        const isDown = error instanceof PluginError && error.code === 'down'
        if (!isDown || tries === MOST_TRIES) return error
        await clock.sleep(retryDelay(tries), signal).catch(() => {})
        if (signal.aborted) return error
      }
    }
  }

  #endOld(): void {
    const ids = this.#targets().map((t) => t.id)
    const old = [...this.#handles].filter(([id]) => !ids.includes(id))
    this.#handles = new Map([...this.#handles].filter(([id]) => ids.includes(id)))
    this.#ending = [...this.#ending, ...old.map(([, handle]) => handle.stop())]
  }

  // A notifier starts with its first notice, and ends when it is no longer in the config.
  #handleOf(target: NotifierTarget): PluginHandle {
    const found = this.#handles.get(target.id)
    if (found !== undefined) return found
    // It can have been removed while this notice waited to be tried again.
    if (!this.#targets().some((t) => t.id === target.id)) throw new Error(GONE)
    const handle = this.#deps.startNotifier(target, this.#deps.log)
    this.#handles = new Map([...this.#handles, [target.id, handle]])
    return handle
  }
}

// `since`: when the program began. What was journaled from then on, before anybody listened, is heard now.
export const startNotices = (deps: NoticesDeps, since: number): Notices => new RunningNotices(deps, since)
