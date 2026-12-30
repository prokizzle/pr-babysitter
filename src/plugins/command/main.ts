// The notifier that runs a command of the owner for each event, and gives it the event as JSON on standard input. The
// command is the list of arguments of this file. The program runs this file as a process of its own.
import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { CheckReport } from '../../protocol/notifier.js'
import { servePlugin } from '../../protocol/serve.js'
import { runProgram } from '../../shared/run-program.js'

const VERSION = '0.1.0'
const LIMIT_MS = 30_000

const command = process.argv.slice(2)

const canRun = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

// Without running it: nobody knows what the command does.
const check = (): CheckReport => {
  const [program] = command
  if (program === undefined) return { ok: false, problems: [{ what: 'The notifier has no command', fix: 'Give it one in config.toml' }] }
  const folders = (process.env['PATH'] ?? '').split(delimiter)
  if (program.includes('/') ? canRun(program) : folders.some((folder) => canRun(join(folder, program))))
    return { ok: true, problems: [] }
  return { ok: false, problems: [{ what: `The command ${program} of a notifier cannot be run`, fix: 'Correct it in config.toml, or install it' }] }
}

// The program ends a plugin with this signal. The command is in a process group of its own, and must not stay behind.
const stopping = new AbortController()
process.once('SIGTERM', () => {
  stopping.abort()
  process.exit(0)
})

servePlugin('notifier', 'command', VERSION, {
  check: async () => check(),
  notify: async (notice, signal) => {
    if (command.length === 0) throw new Error('the notifier has no command')
    const input = `${JSON.stringify(notice)}\n`
    await runProgram(command, { env: process.env, input, limitMs: LIMIT_MS, signal: AbortSignal.any([signal, stopping.signal]) })
    return {}
  },
})
