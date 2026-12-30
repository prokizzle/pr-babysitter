import type { Command } from 'commander'
import type { Io } from './context.js'

// A second signal ends the program at once. The journal allows that.
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

export const daemonCommand = (program: Command, io: Io): void => {
  program
    .command('daemon', { hidden: true })
    .description('Run the background program')
    .action(async () => {
      // Only here, because the other commands need none of it.
      const { runDaemon } = await import('../daemon/main.js')
      const stopping = new AbortController()
      for (const name of STOP_SIGNALS) process.once(name, () => stopping.abort())
      // The program has made each message safe for a log.
      const log = (message: string) => io.err(`${new Date(io.now()).toISOString()} ${message}\n`)
      await runDaemon({
        home: io.home, signal: stopping.signal, log,
        onStart: () => log(`babysit is running (pid ${process.pid})`),
      })
    })
}
