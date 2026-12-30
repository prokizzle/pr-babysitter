// Reads what `claude -p --output-format json` printed: one JSON object on a line of its own.
import { z } from 'zod'
import type { AgentResult } from '../../protocol/agent.js'
import type { Ended } from '../../shared/agent-program.js'
import { redact } from '../../shared/redact.js'

const LONGEST_DETAIL = 2000
const UNAUTHORIZED = 401
const NO_LOGIN = /^(?:Not logged in|Failed to authenticate)\b/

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

// null: none, or more than one, so that nobody can tell which one is real.
const findResult = (stdout: string): ClaudeResult | null => {
  const found = stdout.split('\n').flatMap((line) => {
    const read = claudeResult.safeParse(parsed(line))
    return read.success ? [read.data] : []
  })
  return found.length === 1 ? (found[0] ?? null) : null
}

const reasonOf = ({ subtype, result = '', api_error_status }: ClaudeResult): Why => {
  if (subtype === 'error_max_budget_usd') return 'budget'
  if (subtype === 'error_max_structured_output_retries') return 'bad_output'
  return api_error_status === UNAUTHORIZED || NO_LOGIN.test(result) ? 'login' : 'crash'
}

export const readResult = ({ isLate, code, stdout, stderr }: Ended): AgentResult => {
  const said = findResult(stdout)
  const failed = (why: Why, detail: string): AgentResult =>
    ({ ok: false, why, detail: redact(detail.trim()).slice(-LONGEST_DETAIL), usd: said?.total_cost_usd ?? null, tokens: null })
  if (isLate) return failed('time', 'it did not end within its time limit')
  const end = `it ${code === null ? 'was ended by a signal' : `ended with code ${code}`}`
  if (said === null) return code === 0 ? failed('bad_output', 'it printed no result') : failed('crash', `${end}\n${stderr}`)
  if (said.is_error) return failed(reasonOf(said), said.errors?.join('\n') || said.result || said.subtype)
  if (code !== 0) return failed('crash', `${end}\n${stderr}`)
  if (said.structured_output === undefined) return failed('bad_output', 'its result has no structured output')
  return { ok: true, output: said.structured_output, usd: said.total_cost_usd, tokens: null }
}
