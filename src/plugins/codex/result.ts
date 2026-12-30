// Reads what one run of `codex exec --json -o <file>` left: its answer in the file, and one event on each line. The
// events leave out many of the commands that ran, so they are no record of what Codex did. Only the count of tokens and
// the errors are taken from them.
import { z } from 'zod'
import type { AgentResult } from '../../protocol/agent.js'
import { howItEnded, shortened, withLastWords } from '../../shared/agent-failure.js'
import type { Ended } from '../../shared/agent-program.js'

const NO_LOGIN = /\b401 Unauthorized\b|\bnot logged in\b|\bsign in again\b/i

type Why = Extract<AgentResult, { readonly ok: false }>['why']

const count = z.int().nonnegative()
const event = z.discriminatedUnion('type', [
  // The input includes what was cached, and the output includes the reasoning.
  z.object({ type: z.literal('turn.completed'), usage: z.object({ input_tokens: count, output_tokens: count }) }),
  z.object({ type: z.literal('turn.failed'), error: z.object({ message: z.string() }) }),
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

export const readResult = (ended: Ended): AgentResult => {
  const events = eventsIn(ended.stdout)
  const usage = lastOf(events, 'turn.completed')?.usage
  const cost = { usd: null, tokens: usage === undefined ? null : { in: usage.input_tokens, out: usage.output_tokens } }
  const failed = (why: Why, detail: string): AgentResult => ({ ok: false, why, detail, ...cost })
  const lastError = lastOf(events, 'error')?.message ?? ''
  if (ended.isLate) return failed('time', ['it did not end within its time limit', shortened(lastError)].filter((part) => part !== '').join('\n'))
  const failure = lastOf(events, 'turn.failed')?.error.message ?? (ended.code === 0 ? '' : lastError)
  if (failure !== '') return failed(NO_LOGIN.test(failure) ? 'login' : 'crash', shortened(failure))
  if (ended.code !== 0) return failed('crash', withLastWords(howItEnded(ended), ended))
  const answer = parsed(ended.answer ?? '')
  return answer === null ? failed('bad_output', 'it gave no answer that is JSON') : { ok: true, output: answer.value, ...cost }
}
