// The problems with agents: their keys, what is journaled about them, and which of them still matter.
import { z } from 'zod'
import type { JournalEvent } from '../core/history.js'
import type { Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'

export const keyOfAgent = (name: string): string => `agent ${name}`
// A login that ended during a run, although the free check had passed.
export const keyOfLogin = (name: string): string => `login of agent ${name}`
// Its service took no work, such as at a usage limit.
export const keyOfService = (name: string): string => `service of agent ${name}`

// None of those that are chosen automatically could do a job. It names each of them.
export const NONE_USABLE = 'usable agent'

type About = 'agent' | 'login' | 'service'
const KEY = /^(?:(login|service) of )?agent (.+)$/
// null: the problem is about something else.
export const agentOfKey = (key: string): { readonly name: string; readonly about: About } | null => {
  const [, about, name] = KEY.exec(key) ?? []
  if (name === undefined) return null
  return { name, about: about === 'login' || about === 'service' ? about : 'agent' }
}

// How long an agent that refused comes after the others. A usage limit ends by itself, and nobody says when.
export const LAST_FOR_MS = 60 * 60 * 1000

// The problem itself is journaled only the first time.
const REFUSED = 'agent.refused'
// What the free check said while a login problem was open. Only what is new.
const CHECKED = 'agent.checked'
const refusal = z.object({ agent: z.string() })
const check = refusal.extend({ ok: z.boolean() })

const append = (journal: Journal, clock: Clock, type: string, reason: string, data: object): void =>
  void journal.append({ at: clock.now(), repo: '', pr: null, type, actionId: null, reason, data })

export const noteRefusal = (journal: Journal, clock: Clock, agent: string, detail: string): void =>
  append(journal, clock, REFUSED, detail, { agent })

const checksSince = (journal: Journal, agent: string, { id, at }: JournalEvent): readonly boolean[] =>
  journal.since(at, [CHECKED]).filter((e) => e.id > id).flatMap((e) => {
    const { data } = check.safeParse(e.data)
    return data?.agent === agent ? [data.ok] : []
  })

/** `problem`: the login problem that is open. */
export const noteCheck = (journal: Journal, clock: Clock, agent: string, problem: JournalEvent, ok: boolean): void => {
  // It had passed before the run.
  if ((checksSince(journal, agent, problem).at(-1) ?? true) === ok) return
  append(journal, clock, CHECKED, `the free check of the agent ${agent} ${ok ? 'passes' : 'fails'}`, { agent, ok })
}

/** Whether the free check has failed since the login ended. Only then does it say something when it passes. */
export const canCheckSee = (journal: Journal, agent: string, problem: JournalEvent): boolean =>
  checksSince(journal, agent, problem).includes(false)

const wasRefusedLately = (journal: Journal, agent: string, now: number): boolean =>
  journal.since(now - LAST_FOR_MS, [REFUSED]).some((e) => e.at > now - LAST_FOR_MS && refusal.safeParse(e.data).data?.agent === agent)

export interface Now {
  readonly at: number
  // Whether a PR cannot go on without an agent.
  readonly isWaiting: boolean
}

/** Whether the owner still has to hear of it. One that nobody needs now stays open, and counts when an agent is chosen. */
export const isStillWrong = (journal: Journal, problem: JournalEvent, { name, about }: { readonly name: string; readonly about: About }, now: Now): boolean => {
  if (about === 'agent' || now.isWaiting) return true
  if (about === 'service') return wasRefusedLately(journal, name, now.at)
  return checksSince(journal, name, problem).at(-1) === false
}
