// What the owner has to know about the cost of an agent that reports tokens and no dollars. Of those that come with the
// program, only Codex does. What `costOf` books for a run without a price is the reason.
import type { AgentsNow } from '../core/agent-order.js'
import { TIERS, type GlobalSettings } from '../core/settings-schema.js'
import { agentsInUse } from './agents.js'

const CODEX = 'codex'

/** One line, or nothing if each tier has a price or if Codex cannot be used. A refusal during a job is over soon. */
export const withoutPrice = ({ agents }: AgentsNow, global: GlobalSettings): readonly string[] => {
  const canBeUsed = agents.some(({ name, problem, isFromRun }) => name === CODEX && (problem === null || isFromRun))
  const codex = agentsInUse(global).find(({ name }) => name === CODEX)
  const missing = TIERS.filter((tier) => codex?.prices[tier] === undefined)
  if (!canBeUsed || missing.length === 0) return []
  return [
    `Codex reports no dollars, and config.toml has no price for the ${missing.length === 1 ? 'tier' : 'tiers'} ${missing.join(', ')}. So each run of Codex there counts with the full job_limit_usd, also one that only gives second opinions, and a few of them can use up the daily limit. To end this, set \`models\` and \`prices\` for each tier in the [[agent]] with name = "codex", such as models = { mid = "<model>" } and prices = { mid = { in = <dollars>, out = <dollars> } }, for a million tokens each.`,
  ]
}
