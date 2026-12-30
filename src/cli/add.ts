import { resolve } from 'node:path'
import type { Command } from 'commander'
import { safeText } from '../shared/safe-text.js'
import { askAndPrint, type Io, type JsonOption } from './context.js'

interface Options extends JsonOption {
  readonly watchOnly?: boolean
}

export const addCommand = (program: Command, io: Io): void => {
  program
    .command('add')
    .description('Start watching the GitHub repo of a local clone')
    .argument('<path>', 'the folder of the clone')
    .option('--watch-only', 'record what it would do, and do nothing')
    .option('--json', 'print JSON')
    .action((path: string, options: Options) =>
      askAndPrint(io, options, 'add', { path: resolve(io.cwd, path), watchOnly: options.watchOnly ?? false }, ({ repo, isNew, warning, limits }) => {
        const mode = repo.mode === 'watch-only' ? ' It records what it would do, and does nothing.' : ''
        return `${safeText(`${repo.repo} is ${isNew ? 'now' : 'already'} watched.${mode}`)}\n${[warning, ...limits].map((line) => `${safeText(line)}\n`).join('')}`
      }))
}
