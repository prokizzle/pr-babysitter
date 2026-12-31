// Reads what `claude -p --output-format json` printed: one JSON object on a line of its own.
import { z } from 'zod'
import type { AgentResult } from '../../protocol/agent.js'
import { howItEnded, shortened, withLastWords } from '../../shared/agent-failure.js'
import type { Ended } from '../../shared/agent-program.js'

const UNAUTHORIZED = 401
const TOO_MANY_REQUESTS = 429
// This and above: the fault of the service.
const SERVER_ERROR = 500
const NO_LOGIN = /^(?:Not logged in|Failed to authenticate)\b/
const NO_CONNECTION = /^API Error: (?:Unable to connect|Connection error)\b/

type Why = Extract<AgentResult, { readonly ok: false }>['why']

const claudeResult = z.object({
  type: z.literal('result'),
  // Stays "success" when the service gave an error, so `is_error` decides.
  subtype: z.string(),
  is_error: z.boolean(),
  total_cost_usd: z.number().nonnegative(),
  structured_output: z.unknown().optional(),
  result: z.string().optional(),
  errors: z.array(z.string()).optional(),
  api_error_status: z.number().nullish(),
})
type ClaudeResult = z.output<typeof claudeResult>

const parsed = (line: string): unknown => {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

const findResults = (stdout: string): readonly ClaudeResult[] =>
  stdout.split('\n').flatMap((line) => {
    const read = claudeResult.safeParse(parsed(line))
    return read.success ? [read.data] : []
  })

const reasonOf = ({ subtype, result = '', api_error_status }: ClaudeResult): Why => {
  if (subtype === 'error_max_budget_usd') return 'budget'
  if (subtype === 'error_max_structured_output_retries') return 'bad_output'
  if (api_error_status === UNAUTHORIZED || NO_LOGIN.test(result)) return 'login'
  const status = api_error_status ?? 0
  return status === TOO_MANY_REQUESTS || status >= SERVER_ERROR || NO_CONNECTION.test(result) ? 'unavailable' : 'crash'
}

export const readResult = (ended: Ended): AgentResult => {
  const { isLate, code } = ended
  const [first, ...others] = findResults(ended.stdout)
  // Of more than one, nobody can tell which one is real.
  const said = others.length === 0 ? first : undefined
  const failed = (why: Why, detail: string): AgentResult => ({ ok: false, why, detail, usd: said?.total_cost_usd ?? null, tokens: null })
  if (isLate) return failed('time', 'it did not end within its time limit')
  if (said === undefined) {
    const printed = `it printed ${first === undefined ? 'no result' : 'more than one result'}`
    return code === 0 ? failed('bad_output', withLastWords(printed, ended)) : failed('crash', withLastWords(`${howItEnded(ended)}, and ${printed}`, ended))
  }
  if (said.is_error) return failed(reasonOf(said), shortened(said.errors?.join('\n') || said.result || said.subtype))
  if (code !== 0) return failed('crash', withLastWords(howItEnded(ended), ended))
  if (said.structured_output === undefined) return failed('bad_output', 'its result has no structured output')
  return { ok: true, output: said.structured_output, usd: said.total_cost_usd, tokens: null }
}
