// Which notifiers the owner has, and how each one is started.
import type { GlobalSettings } from '../core/settings-schema.js'
import { canonical, sha256 } from '../core/hash.js'
import { startBuiltIn } from './built-in.js'
import { startPlugin, type Log, type PluginHandle } from './plugin-host.js'
import { pluginEnvironment } from './state.js'

const ID_LENGTH = 32
export const DESKTOP = 'macos'
export const COMMAND = 'command'

export interface NotifierTarget {
  readonly plugin: string
  // Of the plugin COMMAND: what it runs. Of an outsider's plugin: how it is started.
  readonly command: readonly string[]
  // null: the four default notices.
  readonly events: readonly string[] | null
  // The same as long as the plugin and the command are. It does not show the command, which can hold a secret.
  readonly id: string
}

export type StartNotifier = (target: NotifierTarget, log: Log) => PluginHandle

// What is wrong with the notifiers in the config.
export const notifierErrors = ({ notify, plugins }: GlobalSettings): readonly string[] =>
  notify.flatMap(({ plugin, command }) => {
    if (plugin === COMMAND) return command === null ? [`notify: the plugin ${COMMAND} needs a command`] : []
    if (plugin !== DESKTOP && !plugins.some((p) => p.name === plugin))
      return [`notify: there is no plugin ${plugin}. Use ${DESKTOP}, ${COMMAND}, or the name of a [[plugin]]`]
    return command === null ? [] : [`notify: only the plugin ${COMMAND} takes a command`]
  })

const DEFAULT: GlobalSettings['notify'] = [{ plugin: DESKTOP, command: null, events: null }]

export const targetsOf = ({ notify, plugins }: Pick<GlobalSettings, 'notify' | 'plugins'>): readonly NotifierTarget[] =>
  (notify.length === 0 ? DEFAULT : notify).map(({ plugin, command: own, events }) => {
    const command = own ?? plugins.find((p) => p.name === plugin)?.command ?? []
    return { plugin, command, events, id: sha256(canonical([plugin, command])).slice(0, ID_LENGTH) }
  })

export const startNotifier: StartNotifier = ({ plugin, command }, log) =>
  plugin === DESKTOP || plugin === COMMAND
    ? startBuiltIn(plugin, command, log)
    : startPlugin({ name: plugin, command, env: pluginEnvironment(process.env) }, log)
