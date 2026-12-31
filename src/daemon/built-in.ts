// Starts a plugin that comes with the program. It gets no private route: it is a process like any other plugin.
import { extname, join } from 'node:path'
import type { AgentUse } from '../core/agent-use.js'
import { startPlugin, type Log, type PluginHandle } from './plugin-host.js'
import { pluginEnvironment } from './state.js'

// The agents that come with the program, and what each is used for as long as the owner has not chosen. The first one is
// preferred if nothing else decides: Codex lets a command read the environment of the owner's other programs, with the
// tokens in it. The owner asked on 2026-12-31 for the automatic choice, and not for that: `doctor` and `install` say it.
export const BUILT_IN_AGENTS: Readonly<Record<string, AgentUse>> = { claude: 'auto', codex: 'auto' }

// The same Node with the same flags, so that it also runs from the sources.
export const startBuiltIn = (name: string, args: readonly string[], log: Log): PluginHandle => {
  const main = join(import.meta.dirname, '..', 'plugins', name, `main${extname(import.meta.filename)}`)
  const command = [process.execPath, ...process.execArgv, main, ...args]
  return startPlugin({ name, command, env: pluginEnvironment(process.env) }, log)
}

export const startGitHub = (log: Log): PluginHandle => startBuiltIn('github', [], log)
