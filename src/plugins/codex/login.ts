// Reads what `codex login status` said.
import type { CheckReport } from '../../protocol/agent.js'
import type { Ended } from '../../shared/agent-program.js'

const NO_LOGIN = /^not logged in\b/im

export const problem = (what: string, fix: string): CheckReport => ({ ok: false, problems: [{ what, fix }] })

export const readLogin = ({ isLate, code, stdout, stderr }: Ended): CheckReport => {
  if (isLate) return problem('codex took too long to say whether it is logged in', 'Run `codex login status` yourself to see what it waits for')
  if (code === 0) return { ok: true, problems: [] }
  // What it says can hold a part of a key. That goes nowhere.
  if (NO_LOGIN.test(`${stdout}\n${stderr}`)) return problem('codex is not logged in', 'Run: codex login')
  return problem('codex does not say whether it is logged in', 'Update Codex')
}
