// What `install` says about the agents: who does the work, and what the owner has to know about it.
import type { AgentTarget } from './agents.js'
import { startAgent } from './agents.js'
import { withoutPrice } from './agent-prices.js'
import { inShort, surveyAgents } from './agent-survey.js'
import { parseConfig, readTexts } from './config-files.js'
import { reasonOf } from './context.js'
import { logSafe } from './plugin-calls.js'
import { askAgents } from './plugin-checks.js'
import type { Log, PluginHandle } from './plugin-host.js'
import { codexInShort } from './sandbox-limits.js'

/** Never rejects. `start` null: the real ones. `path`: where the service looks for programs. */
export const agentNews = async (configFolder: string, path: string, start: ((target: AgentTarget, log: Log) => PluginHandle) | null): Promise<readonly string[]> => {
  const texts = readTexts(configFolder)
  const parsed = texts.ok ? parseConfig(texts.value) : texts
  // `doctor` names what is wrong with it.
  if (!parsed.ok) return []
  try {
    const asked = await askAgents(start ?? startAgent, parsed.value.owner.global)
    const survey = surveyAgents(asked, path, null)
    return [inShort(survey, asked), ...codexInShort(survey.now), ...withoutPrice(survey.now, parsed.value.owner.global)].map(logSafe)
  } catch (error) {
    return [`The agents could not be checked: ${logSafe(reasonOf(error))}. See what is wrong with: babysit doctor`]
  }
}
