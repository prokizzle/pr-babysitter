// Which agents the owner has, what each one is used for, and how it is started.
import type { AgentUse } from '../core/agent-use.js'
import type { GlobalSettings } from '../core/settings-schema.js'
import { BUILT_IN_AGENTS, startBuiltIn } from './built-in.js'
import { startPlugin, type Log, type PluginHandle } from './plugin-host.js'
import { pluginEnvironment } from './state.js'

type AgentEntry = GlobalSettings['agents'][number]

export interface AgentTarget extends Omit<AgentEntry, 'use'> {
  readonly use: Exclude<AgentUse, 'off'>
  // Of an outsider's plugin: how it is started. null: the agent comes with the program.
  readonly command: readonly string[] | null
}

const defaultUse = (name: string): AgentUse | null => (Object.hasOwn(BUILT_IN_AGENTS, name) ? (BUILT_IN_AGENTS[name] ?? null) : null)

// What is wrong with the agents in the config.
export const agentErrors = ({ agents, plugins }: GlobalSettings): readonly string[] =>
  agents.flatMap(({ name, use }, i) => {
    if (agents.findIndex((a) => a.name === name) !== i) return [`agent: ${name} is there twice`]
    const isPlugin = plugins.some((p) => p.name === name)
    if (defaultUse(name) !== null)
      return isPlugin ? [`agent: ${name} comes with the program, and there is also a [[plugin]] with that name. Give the plugin another name`] : []
    if (!isPlugin)
      return [`agent: there is no agent ${name}. Use ${Object.keys(BUILT_IN_AGENTS).join(', ')}, or the name of a [[plugin]]`]
    return use === null ? [`agent: ${name} needs \`use\`, because it does not come with the program`] : []
  })

// Start only these, also for a check of the login. An agent that is off is not among them. One that comes with the
// program needs no entry, and keeps its default if its entry does not say what it is used for. In their usual order: the
// automatic ones that come with the program, always in the same order, and then those of the config.
export const agentsInUse = ({ agents, plugins }: GlobalSettings): readonly AgentTarget[] => {
  const builtIn = Object.keys(BUILT_IN_AGENTS)
    .map((name): AgentEntry => agents.find((a) => a.name === name) ?? { name, use: null, models: {}, prices: {} })
    .filter((a) => (a.use ?? defaultUse(a.name)) === 'auto')
  return [...builtIn, ...agents.filter((a) => !builtIn.includes(a))].flatMap((agent) => {
    const use = agent.use ?? defaultUse(agent.name) ?? 'off'
    if (use === 'off') return []
    const command = defaultUse(agent.name) === null ? (plugins.find((p) => p.name === agent.name)?.command ?? []) : null
    return [{ ...agent, use, command }]
  })
}

export const startAgent = ({ name, command }: AgentTarget, log: Log): PluginHandle =>
  command === null ? startBuiltIn(name, [], log) : startPlugin({ name, command, env: pluginEnvironment(process.env) }, log)
