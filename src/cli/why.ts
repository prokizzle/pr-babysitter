import type { Command } from 'commander'
import { askAndPrint, type Io, type JsonOption } from './context.js'
import { renderWhy } from './render.js'

const REFERENCE = /^((?:[^/#\s]+\/)?[^/#\s]+)#([1-9]\d{0,14})$/

const parse = (reference: string): { readonly repo: string; readonly pr: number } => {
  const [, repo, pr] = REFERENCE.exec(reference) ?? []
  if (repo === undefined) throw new Error(`${reference} names no PR. Write it like app#12 or owner/app#12.`)
  return { repo, pr: Number(pr) }
}

export const whyCommand = (program: Command, io: Io): void => {
  program
    .command('why')
    .description('Show what was seen, decided and done for a PR, with reasons')
    .argument('<repo#pr>', 'such as app#12 or owner/app#12')
    .option('--json', 'print JSON')
    .action(async (reference: string, options: JsonOption) =>
      askAndPrint(io, options, 'why', parse(reference), renderWhy))
}
