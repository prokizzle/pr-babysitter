import type { Command } from 'commander'
import type { Summary } from '../protocol/commands.js'
import { safeText } from '../shared/safe-text.js'
import { askAndPrint, type Io, type JsonOption } from './context.js'

const NONE = 'There was no summary yet. One comes each day, unless there is nothing to report. See what goes on now with: babysit status'

const render = (summary: Summary | null): string => {
  const lines = summary === null ? [NONE] : [summary.title, ...summary.body.split('\n')]
  return lines.map((line) => `${safeText(line)}\n`).join('')
}

export const summaryCommand = (program: Command, io: Io): void => {
  program
    .command('summary')
    .description('Show the last daily summary')
    .option('--json', 'print JSON')
    .action((options: JsonOption) => askAndPrint(io, options, 'summary', {}, ({ summary }) => render(summary)))
}
