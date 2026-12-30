// The background program: it puts the parts together, and takes them apart again when it is told to stop.
import { extname, join } from 'node:path'
import { pathsFor, checkSocketPath, type Paths } from '../shared/paths.js'
import { systemClock, type Clock } from './clock.js'
import { createCommands } from './commands.js'
import { openConfigStore } from './config-store.js'
import { createEngine } from './engine.js'
import { takeInstance } from './instance.js'
import { forgeClient } from './plugin-clients.js'
import { startPlugin, type Log, type PluginHandle } from './plugin-host.js'
import { openSocket } from './socket.js'
import { openState, ownFolder, pluginEnvironment } from './state.js'

export interface DaemonOptions {
  readonly home: string
  // Stops the program.
  readonly signal: AbortSignal
  readonly log: Log
  readonly onStart?: () => void
  readonly clock?: Clock
  // For tests. By default the built-in plugin for GitHub.
  readonly startForge?: (log: Log) => PluginHandle
}

// The same Node with the same flags, so that it also runs from the sources.
const startGitHub = (log: Log): PluginHandle => {
  const main = join(import.meta.dirname, '..', 'plugins', 'github', `main${extname(import.meta.filename)}`)
  const command = [process.execPath, ...process.execArgv, main]
  return startPlugin({ name: 'github', command, env: pluginEnvironment(process.env) }, log)
}

const whenAborted = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    signal.addEventListener('abort', () => resolve(), { once: true })
  })

const serveUntilStopped = async (o: DaemonOptions, paths: Paths, handle: PluginHandle): Promise<void> => {
  const { signal, log, onStart, clock = systemClock } = o
  const journal = openState(paths.state, clock)
  try {
    const config = openConfigStore({ folder: paths.config, journal, clock })
    const forge = forgeClient(handle)
    const engine = createEngine({ forge, journal, config, clock, log })
    try {
      const commands = createCommands({ engine, config, journal, forge })
      const socket = await openSocket({ path: paths.socket, commands, onEvent: journal.onEvent, log })
      try {
        engine.start()
        onStart?.()
        await whenAborted(signal)
      } finally {
        await socket.close()
      }
    } finally {
      // The action that runs comes to its end first.
      await engine.stop()
      config.close()
    }
  } finally {
    journal.close()
  }
}

// Resolves when the program has stopped. Rejects if it cannot run, also because another one runs.
export const runDaemon = async (o: DaemonOptions): Promise<void> => {
  const paths = pathsFor(o.home)
  checkSocketPath(paths.socket)
  ownFolder(paths.state)
  const instance = takeInstance(paths)
  try {
    const handle = (o.startForge ?? startGitHub)(o.log)
    try {
      await serveUntilStopped(o, paths, handle)
    } finally {
      await handle.stop()
    }
  } finally {
    instance.release()
  }
}
