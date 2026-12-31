// The command line: which commands there are, and how each of them ends.
import { Command, CommanderError } from 'commander'
import { safeText } from '../shared/safe-text.js'
import { addCommand } from './add.js'
import { answerCommand } from './answer.js'
import type { Io } from './context.js'
import { daemonCommand } from './daemon.js'
import { doctorCommand } from './doctor.js'
import { installCommand } from './install.js'
import { pauseCommands } from './pause.js'
import { questionsCommand } from './questions.js'
import { removeCommand } from './remove.js'
import { statusCommand } from './status.js'
import { summaryCommand } from './summary.js'
import { uninstallCommand } from './uninstall.js'
import { whyCommand } from './why.js'

const createProgram = (io: Io): Command => {
  const program = new Command('babysit')
    .description('Keeps open pull requests moving to merge, unattended')
    .configureOutput({ writeOut: io.out, writeErr: io.err })
    .exitOverride()
  for (const register of [addCommand, removeCommand, statusCommand, summaryCommand, whyCommand, questionsCommand, answerCommand, pauseCommands, installCommand, uninstallCommand, doctorCommand, daemonCommand])
    register(program, io)
  return program
}

// Gives the exit code: 0 for fine, 1 for failed.
export const runCommand = async (args: readonly string[], io: Io): Promise<number> => {
  try {
    await createProgram(io).parseAsync(args, { from: 'user' })
    return 0
  } catch (error) {
    // It has already said what was wrong. Asking for help is no failure.
    if (error instanceof CommanderError) return error.exitCode === 0 ? 0 : 1
    io.err(`${safeText(error instanceof Error ? error.message : String(error))}\n`)
    return 1
  }
}
