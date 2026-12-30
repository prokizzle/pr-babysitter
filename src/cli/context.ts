// What every command gets from the outside, and how it prints.
import { pathsFor } from '../shared/paths.js'
import { safeJson } from '../shared/safe-text.js'
import type { Commands } from '../protocol/commands.js'
import { ask } from './client.js'

export interface Io {
  readonly home: string
  readonly cwd: string
  readonly now: () => number
  readonly out: (text: string) => void
  readonly err: (text: string) => void
  // Asks the person at the terminal, and gives the line that was typed. null: there is no terminal.
  readonly prompt: ((words: string) => Promise<string>) | null
}

export interface JsonOption {
  readonly json?: boolean
}

// Asks the background program, and prints its answer as text or as JSON.
export const askAndPrint = async <M extends keyof Commands>(
  io: Io,
  { json = false }: JsonOption,
  method: M,
  params: Parameters<Commands[M]>[0],
  render: (answer: Awaited<ReturnType<Commands[M]>>) => string,
): Promise<void> => {
  const answer = await ask(pathsFor(io.home).socket, method, params)
  io.out(json ? `${safeJson(answer)}\n` : render(answer))
}
