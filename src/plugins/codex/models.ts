// The models of Codex that babysit knows: which one does which work, and what it costs. Which of them there are depends
// on the login, so there is no fixed one for a tier.
import type { AgentModels, AgentRun, Price } from '../../protocol/agent.js'

type Tier = AgentRun['tier']
type Kind = 'astra' | 'sol' | 'luna'

// From https://developers.openai.com/api/docs/pricing, read on 2026-12-31: US dollars for a million tokens, at the
// standard speed, in requests of up to 272,000 input tokens. A model that has no price there does not belong here. Of each
// kind, the one to prefer comes first.
const KNOWN: readonly (Price & { readonly model: string; readonly kind: Kind })[] = [
  { model: 'gpt-6.3-astra', kind: 'astra', in: 8, out: 40 },
  { model: 'gpt-6.2-astra', kind: 'astra', in: 8, out: 40 },
  { model: 'gpt-6-astra', kind: 'astra', in: 10, out: 50 },
  { model: 'gpt-6.2-sol', kind: 'sol', in: 2, out: 10 },
  { model: 'gpt-6.1-sol', kind: 'sol', in: 2, out: 10 },
  { model: 'gpt-6-sol', kind: 'sol', in: 2, out: 10 },
  { model: 'gpt-5.6-sol', kind: 'sol', in: 5, out: 30 },
  { model: 'gpt-6-luna', kind: 'luna', in: 0.1, out: 0.5 },
  { model: 'gpt-5.6-luna', kind: 'luna', in: 0.2, out: 1.2 },
]

// The first kind that the login offers does the work.
const PREFERRED: Readonly<Record<Tier, readonly Kind[]>> = { strong: ['astra', 'sol', 'luna'], mid: ['sol', 'luna'], cheap: ['luna'] }
const SMALL: Kind = 'luna'

export const PRICES: AgentModels['prices'] = Object.fromEntries(KNOWN.map(({ model, in: input, out }) => [model, { in: input, out }]))

/** null: nobody knows it, also because nobody knows the model. */
export const priceOf = (model: string | null): Price | null =>
  model !== null && Object.hasOwn(PRICES, model) ? (PRICES[model] ?? null) : null

const knownFor = (tier: Tier, offered: readonly string[]) =>
  PREFERRED[tier].flatMap((kind) => KNOWN.filter((k) => k.kind === kind && offered.includes(k.model)))

/** The best one first. Empty: the login offers none that is known, so Codex has to choose. */
export const modelsFor = (tier: Tier, offered: readonly string[]): readonly string[] => knownFor(tier, offered).map(({ model }) => model)

export const chooseModels = (offered: readonly string[]): AgentModels['defaults'] =>
  Object.fromEntries((['cheap', 'mid', 'strong'] as const).flatMap((tier) => {
    const [best] = knownFor(tier, offered)
    return best === undefined ? [] : [[tier, { model: best.model, isSmall: best.kind === SMALL }]]
  }))
