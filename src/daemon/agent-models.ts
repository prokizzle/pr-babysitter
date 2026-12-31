// What the owner has to know about the models of an agent that reports tokens and no dollars, and about their cost. Of
// those that come with the program, only Codex is one. Its plugin knows the models and the prices, and nobody here does.
import type { AgentsNow } from '../core/agent-order.js'
import { mayUseTier } from '../core/agent-use.js'
import type { AgentModels } from '../core/ports.js'
import { TIERS, type Tier } from '../core/settings-schema.js'
import type { AskedAgent } from './plugin-checks.js'

const CODEX = 'codex'
const UNKNOWN: AgentModels = { defaults: {}, prices: {} }

type Target = AskedAgent['target']

const modelLine = (tiers: readonly Tier[], own: Target['models'], { defaults }: AgentModels): string =>
  `Codex uses these models: ${tiers.map((tier) => `${own[tier] ?? defaults[tier]?.model ?? 'its own default'} for ${tier}`).join(', ')}`

const smallLine = (tiers: readonly Tier[], own: Target['models'], { defaults }: AgentModels): readonly string[] => {
  const { strong } = defaults
  if (!tiers.includes('strong') || own.strong !== undefined || strong?.isSmall !== true) return []
  return [`For hard work (the tier strong), babysit knows only the small model ${strong.model} among those that the login of Codex offers. So its hard decisions and its second opinions can be weaker. If the login has a larger one that babysit does not know, you can name it in \`models\`, with its price in \`prices\``]
}

// What `costOf` books for a run without a price is the reason.
const priceLine = (tiers: readonly Tier[], { models: own, prices }: Target, { defaults, prices: known }: AgentModels): readonly string[] => {
  const missing = tiers.filter((tier) => {
    const model = own[tier] ?? defaults[tier]?.model
    return prices[tier] === undefined && (model === undefined || !Object.hasOwn(known, model))
  })
  if (missing.length === 0) return []
  return [
    `Codex reports no dollars, and nobody knows its price for the ${missing.length === 1 ? 'tier' : 'tiers'} ${missing.join(', ')}. So each run of Codex there counts with the full job_limit_usd, also one that only gives second opinions, and a few of them can use up the daily limit. To end this, set \`models\` and \`prices\` for each of these tiers in the [[agent]] with name = "codex", such as models = { mid = "<model>" } and prices = { mid = { in = <dollars>, out = <dollars> } }, for a million tokens each.`,
  ]
}

/** One line for each thing to know, or nothing if Codex cannot be used. A refusal during a job is over soon. */
export const modelNews = ({ agents }: AgentsNow, asked: readonly AskedAgent[]): readonly string[] => {
  const codex = asked.find(({ target }) => target.name === CODEX)
  const canBeUsed = agents.some(({ name, problem, isFromRun }) => name === CODEX && (problem === null || isFromRun))
  if (codex === undefined || !canBeUsed) return []
  const { target, models = UNKNOWN } = codex
  const tiers = TIERS.filter((tier) => mayUseTier(target.use, tier))
  return [modelLine(tiers, target.models, models), ...smallLine(tiers, target.models, models), ...priceLine(tiers, target, models)]
}
