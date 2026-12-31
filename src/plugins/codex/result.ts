// Reads what one run of `codex exec --json -o <file>` left: its answer in the file, and one event on each line. The
// events leave out many of the commands that ran, so they are no record of what Codex did. Only the count of tokens and
// the errors are taken from them.
import { z } from 'zod'
import type { AgentResult } from '../../protocol/agent.js'
import { howItEnded, shortened, withLastWords } from '../../shared/agent-failure.js'
import type { Ended } from '../../shared/agent-program.js'

const NO_LOGIN = /\b401 Unauthorized\b|\bnot logged in\b|\bsign in again\b/i
// The service takes no work now: a usage limit, too much to do, or a connection that broke.
const NO_SERVICE = /\busage limit\b|\bquota exceeded\b|\bat capacity\b|\boverloaded\b|\bhigh demand\b|\b429 Too Many Requests\b|\bstatus:? 5\d\d\b|\bstream disconnected\b/i
// The login does not offer the model. The service says it in more than one way.
const NO_MODEL = /\bmodel_not_found\b|\bno such model\b|\bmodel\b.{0,200}?\b(?:not supported|not found|not available|does not exist|do not have access)\b/is

type Why = Extract<AgentResult, { readonly ok: false }>['why']

const count = z.int().nonnegative()
const event = z.discriminatedUnion('type', [
  // The input includes what was cached, and the output includes the reasoning.
  z.object({ type: z.literal('turn.completed'), usage: z.object({ input_tokens: count, output_tokens: count }) }),
  z.object({ type: z.literal('turn.failed'), error: z.object({ message: z.string() }) }),
  // Something that the model did. Codex tells its own warnings as items too.
  z.object({ type: z.enum(['item.started', 'item.completed']), item: z.object({ type: z.string() }) }),
  // Also each time it tries again, so it is no proof of a failure.
  z.object({ type: z.literal('error'), message: z.string() }),
])
type Event = z.output<typeof event>

const parsed = (text: string): { readonly value: unknown } | null => {
  try {
    return { value: JSON.parse(text) }
  } catch {
    return null
  }
}

const eventsIn = (stdout: string): readonly Event[] =>
  stdout.split('\n').flatMap((line) => {
    const read = event.safeParse(parsed(line)?.value)
    return read.success ? [read.data] : []
  })

const lastOf = <T extends Event['type']>(events: readonly Event[], type: T) =>
  events.findLast((e): e is Extract<Event, { readonly type: T }> => e.type === type)

const whyFor = (failure: string): Why => {
  if (NO_LOGIN.test(failure)) return 'login'
  return NO_SERVICE.test(failure) ? 'unavailable' : 'crash'
}

const hasWorked = (events: readonly Event[]): boolean =>
  events.some((e) => e.type === 'turn.completed' || ('item' in e && e.item.type !== 'error'))

// The words of the service. Empty: it named no failure.
const failureIn = ({ code }: Ended, events: readonly Event[]): string =>
  lastOf(events, 'turn.failed')?.error.message ?? (code === 0 ? '' : (lastOf(events, 'error')?.message ?? ''))

/** Whether it ended because the model is not there, before any model answered. */
export const saysNoModel = (ended: Ended): boolean => {
  const events = eventsIn(ended.stdout)
  return !ended.isLate && !hasWorked(events) && NO_MODEL.test(failureIn(ended, events))
}

export const readResult = (ended: Ended): AgentResult => {
  const events = eventsIn(ended.stdout)
  const usage = lastOf(events, 'turn.completed')?.usage
  const cost = { usd: null, tokens: usage === undefined ? null : { in: usage.input_tokens, out: usage.output_tokens } }
  const failed = (why: Why, detail: string): AgentResult => ({ ok: false, why, detail, ...cost })
  if (ended.isLate) return failed('time', ['it did not end within its time limit', shortened(lastOf(events, 'error')?.message ?? '')].filter((part) => part !== '').join('\n'))
  const failure = failureIn(ended, events)
  if (failure !== '') {
    const failedTurn = failed(whyFor(failure), shortened(failure))
    // It refused before any model answered, so this cost nothing.
    return whyFor(failure) === 'unavailable' && !hasWorked(events) ? { ...failedTurn, usd: 0 } : failedTurn
  }
  if (ended.code !== 0) return failed('crash', withLastWords(howItEnded(ended), ended))
  const answer = parsed(ended.answer ?? '')
  return answer === null ? failed('bad_output', 'it gave no answer that is JSON') : { ok: true, output: answer.value, ...cost }
}
