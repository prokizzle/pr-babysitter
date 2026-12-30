import type { Command } from 'commander'
import type { ReposReply } from '../protocol/commands.js'
import { safeText } from '../shared/safe-text.js'
import { askAndPrint, type Io, type JsonOption } from './context.js'

const lines = (what: string) => ({ repos }: ReposReply): string =>
  repos.map(({ repo }) => `${safeText(repo)} ${what}\n`).join('')

const both = [
  ['pause', 'Stop new actions, in one repo or in all', 'is paused'],
  ['resume', 'Go on after a pause, in one repo or in all', 'goes on'],
] as const

export const pauseCommands = (program: Command, io: Io): void => {
  for (const [name, description, what] of both)
    program
      .command(name)
      .description(description)
      .argument('[repo]', 'such as app or owner/app')
      .option('--json', 'print JSON')
      .action((repo: string | undefined, options: JsonOption) =>
        askAndPrint(io, options, name, { repo: repo ?? null }, lines(what)))
}
