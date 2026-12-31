// What every command gets from the outside, and how it prints.
import type { Starters } from '../daemon/doctor.js'
import type { Launchctl } from '../service/launchd.js'
import { pathsFor } from '../shared/paths.js'
import { safeJson } from '../shared/safe-text.js'
import type { Commands } from '../protocol/commands.js'
import { ask } from './client.js'

// What `install`, `uninstall` and `doctor` touch outside the program. It comes from outside, so that no test touches it.
export interface Machine {
  // Absolute paths of the Node that runs now, and of this program.
  readonly node: string
  readonly nodeVersion: string
  // The version of another Node. Rejects if it cannot say it.
  readonly versionOf: (node: string) => Promise<string>
  readonly script: string
  readonly path: string
  readonly uid: number
  readonly launchctl: Launchctl
  readonly wait: (ms: number) => Promise<void>
  // null: the real plugins. `install` takes the agents, to ask whether they can be used, and the notifier, for one notification.
  readonly starters: Starters | null
}

export interface Io {
  readonly home: string
  readonly cwd: string
  readonly now: () => number
  readonly out: (text: string) => void
  readonly err: (text: string) => void
  // Asks the person at the terminal, and gives the line that was typed. null: there is no terminal.
  readonly prompt: ((words: string) => Promise<string>) | null
  readonly machine: Machine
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
