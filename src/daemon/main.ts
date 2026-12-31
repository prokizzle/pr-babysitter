// The background program: it puts the parts together, and takes them apart again when it is told to stop.
import { homedir } from 'node:os'
import { pathsFor, checkSocketPath, type Paths } from '../shared/paths.js'
import { startGitHub } from './built-in.js'
import { systemClock, systemZone, type Clock } from './clock.js'
import { createCommands } from './commands.js'
import { openConfigStore } from './config-store.js'
import { startSummaries, type Summaries } from './daily-summary.js'
import type { AgentTarget } from './agents.js'
import { createFailing, damagedJournal, endAll, untilTheEnd } from './endings.js'
import { createEngine } from './engine.js'
import { takeInstance } from './instance.js'
import { createJobs } from './jobs.js'
import { startNotices } from './notices.js'
import { startNotifier, type StartNotifier } from './notifiers.js'
import { sandboxFolders } from './package-caches.js'
import { forgeClient } from './plugin-clients.js'
import { type Log, type PluginHandle } from './plugin-host.js'
import { openSocket } from './socket.js'
import { openState, ownFolder } from './state.js'

export interface DaemonOptions {
  readonly home: string
  // Stops the program.
  readonly signal: AbortSignal
  readonly log: Log
  readonly onStart?: () => void
  readonly clock?: Clock
  // The Node that starts the plugins. By default the one that runs here.
  readonly node?: string
  // For tests. By default the built-in plugin for GitHub.
  readonly startForge?: (log: Log) => PluginHandle
  // For tests. By default the plugins that the config names.
  readonly startNotifier?: StartNotifier
  // For tests. By default the agents that the config names.
  readonly startAgent?: (target: AgentTarget, log: Log) => PluginHandle
  // By default the owner's own.
  readonly zone?: string
}

const serveUntilStopped = async (o: DaemonOptions, paths: Paths, handle: PluginHandle): Promise<void> => {
  const { signal, log, onStart, clock = systemClock, startNotifier: start = startNotifier, zone = systemZone() } = o
  // What is journaled while everything opens is told too, such as a config that is wrong.
  const began = clock.now()
  const { fail, failed } = createFailing()
  const journal = openState(paths.state, clock, (error) => fail(damagedJournal(error)))
  try {
    const config = openConfigStore({ folder: paths.config, journal, clock })
    const forge = forgeClient(handle)
    const folders = () => sandboxFolders(homedir(), config.current().owner.global.sandbox)
    // One for the program, because it knows all jobs that run.
    const jobs = createJobs({
      forge, journal, clock, log, zone, folders, global: () => config.current().owner.global,
      ...(o.startAgent === undefined ? {} : { start: o.startAgent }),
    })
    const engine = createEngine({ forge, journal, config, clock, log, zone, agents: { jobs, folders } })
    const notices = startNotices({ journal, config, clock, log, zone, startNotifier: start }, began)
    let summaries: Summaries | null = null
    try {
      const commands = createCommands({ engine, config, journal, forge, clock, zone })
      const socket = await openSocket({ path: paths.socket, commands, onEvent: journal.onEvent, log })
      try {
        engine.start()
        summaries = startSummaries({ journal, config, engine, clock, log, zone })
        onStart?.()
        await untilTheEnd({ signal, clock, failed, node: o.node ?? process.execPath })
      } finally {
        await socket.close()
      }
    } finally {
      const summariesEnd = summaries?.stop()
      // The action that runs comes to its end first.
      await endAll(log, [() => engine.stop(), () => summariesEnd, () => notices.stop(), () => config.close()])
    }
  } finally {
    journal.close()
  }
}

// Resolves when the program was told to stop, and has. Rejects if it cannot run, or cannot go on.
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
