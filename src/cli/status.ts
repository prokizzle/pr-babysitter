import type { Command } from 'commander'
import { askAndPrint, type Io, type JsonOption } from './context.js'
import { renderStatus } from './render.js'

export const statusCommand = (program: Command, io: Io): void => {
  program
    .command('status')
    .description('Show the watched repos and their PRs')
    .option('--json', 'print JSON')
    .action((options: JsonOption) => askAndPrint(io, options, 'status', {}, (view) => renderStatus(view, io.now())))
}
