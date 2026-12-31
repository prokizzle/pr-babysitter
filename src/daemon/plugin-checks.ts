// Asks each plugin whether what it needs is there, for `doctor` and `install`. It starts plugins of its own.
import type { AgentModels, CheckReport } from '../core/ports.js'
import type { GlobalSettings } from '../core/settings-schema.js'
import { withName } from '../core/text.js'
import { agentsInUse, type AgentTarget } from './agents.js'
import { agentClient } from './plugin-clients.js'
import { PluginError, type Log, type PluginHandle } from './plugin-host.js'

export interface Check {
  // note: good to know, but nothing is broken.
  readonly status: 'ok' | 'note' | 'failed'
  readonly what: string
  readonly fix: string | null
}
export const ok = (what: string): Check => ({ status: 'ok', what, fix: null })
export const note = (what: string, fix: string | null = null): Check => ({ status: 'note', what, fix })
export const failed = (what: string, fix: string): Check => ({ status: 'failed', what, fix })

// What a plugin prints goes nowhere, because it can be what a login command said.
export const unheard: Log = () => {}

export interface Asked {
  readonly checks: readonly Check[]
  // null: it did not get so far.
  readonly version: string | null
}

// The words of the host say why a plugin does not run. Those of the plugin itself can hold what a login command printed.
const failedToAsk = (name: string, error: unknown): Check =>
  error instanceof PluginError && (error.code === 'down' || error.code === 'refused')
    ? failed(error.message, 'Correct its command in config.toml, or update it')
    : failed(`${name}: its plugin could not check it`, `Try again. If that does not help, update babysit and ${name}`)

export const askPlugin = async <R extends CheckReport>(
  { name, isGood, inWords = (what) => withName(name, what) }: { readonly name: string; readonly isGood: string; readonly inWords?: (what: string) => string },
  handle: PluginHandle,
  check: () => Promise<R>,
): Promise<Asked & { readonly report: R | null }> => {
  try {
    const report = await check()
    const version = `${handle.hello?.name ?? name} ${handle.hello?.version ?? '(of an unknown version)'}`
    if (report.ok) return { checks: [ok(isGood)], version, report }
    const problems = report.problems.map(({ what, fix }) => failed(inWords(what), fix))
    return { checks: problems.length > 0 ? problems : [failed(`${name} does not work, and does not say why`, `Update ${name}`)], version, report }
  } catch (error) {
    return { checks: [failedToAsk(name, error)], version: null, report: null }
  }
}

export const during = async <T>(handle: PluginHandle, use: () => Promise<T>): Promise<T> => {
  try {
    return await use()
  } finally {
    await handle.stop()
  }
}

export interface AskedAgent extends Asked {
  readonly target: AgentTarget
  // Only of an agent whose plugin knows them, and that can be used.
  readonly models: AgentModels | undefined
}

export const askAgents = (start: (target: AgentTarget, log: Log) => PluginHandle, global: GlobalSettings): Promise<readonly AskedAgent[]> =>
  Promise.all(agentsInUse(global).map(async (target) => {
    const handle = start(target, unheard)
    const { name } = target
    const { checks, version, report } = await during(handle, () => askPlugin({ name, isGood: `${name} works, and has a login` }, handle, () => agentClient(handle).check({})))
    return { checks, version, target, models: report?.models }
  }))
