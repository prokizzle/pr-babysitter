import type { Command } from 'commander'
import type { Io } from './context.js'

// A second signal ends the program at once. The journal allows that.
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

export const daemonCommand = (program: Command, io: Io): void => {
  program
    .command('daemon', { hidden: true })
    .description('Run the background program')
    .option('--log-dir <folder>', 'also write the log to files in this folder')
    .action(async ({ logDir }: { readonly logDir?: string }) => {
      // Only here, because the other commands need none of it.
      const [{ runDaemon }, { logCrashes, openLog }] = await Promise.all([import('../daemon/main.js'), import('../daemon/log-file.js')])
      const stopping = new AbortController()
      for (const name of STOP_SIGNALS) process.once(name, () => stopping.abort())
      const say = (message: string) => io.err(`${new Date(io.now()).toISOString()} ${message}\n`)
      const write = logDir === undefined ? () => {} : openLog({ folder: logDir, now: io.now, onError: say })
      // The program has made each message safe for a log.
      const log = (message: string) => { say(message); write(message) }
      logCrashes(write)
      try {
        await runDaemon({
          home: io.home, signal: stopping.signal, log,
          onStart: () => log(`babysit is running (pid ${process.pid})`),
        })
      } catch (error) {
        // The caller prints it, but as a service nobody sees that.
        write(`babysit ends: ${error instanceof Error ? error.message : String(error)}`)
        throw error
      }
    })
}
