import { resolve } from 'node:path'
import type { Command } from 'commander'
import { safeText } from '../shared/safe-text.js'
import { askAndPrint, type Io, type JsonOption } from './context.js'

const staying = (worktrees: readonly string[]): readonly string[] =>
  worktrees.length === 0 ? [] : [
    'These worktrees stay, and can hold work that was not pushed:',
    ...worktrees.map((path) => `  ${path}`),
    'To delete one, run in the clone: git worktree remove <its path>',
  ]

export const removeCommand = (program: Command, io: Io): void => {
  program
    .command('remove')
    .description('Stop watching the GitHub repo of a local clone')
    .argument('<path>', 'the folder of the clone')
    .option('--json', 'print JSON')
    .action((path: string, options: JsonOption) =>
      askAndPrint(io, options, 'remove', { path: resolve(io.cwd, path) }, ({ repo, worktrees }) =>
        [`${repo.repo} is no longer watched`, ...staying(worktrees)].map((line) => `${safeText(line)}\n`).join('')))
}
