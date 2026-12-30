// Reads what `claude auth status --json` said.
import { z } from 'zod'
import type { CheckReport } from '../../protocol/agent.js'
import type { Ended } from '../../shared/agent-program.js'

// It also says who the owner is. That goes nowhere.
const loginStatus = z.object({ loggedIn: z.boolean() })
const isLoggedIn = (stdout: string): boolean | null => {
  try {
    return loginStatus.parse(JSON.parse(stdout)).loggedIn
  } catch {
    return null
  }
}

export const problem = (what: string, fix: string): CheckReport => ({ ok: false, problems: [{ what, fix }] })

export const readLogin = ({ isLate, stdout }: Ended): CheckReport => {
  if (isLate) return problem('claude took too long to say whether it is logged in', 'Run `claude auth status` yourself to see what it waits for')
  const answer = isLoggedIn(stdout)
  if (answer === null) return problem('claude does not say whether it is logged in', 'Update Claude Code')
  return answer ? { ok: true, problems: [] } : problem('claude is not logged in', 'Run: claude auth login')
}
