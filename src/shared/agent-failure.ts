// The words for a program of an agent that gave no answer. They are shown to the owner, so they hold no secret.
import type { Ended } from './agent-program.js'
import { redact } from './redact.js'

const LONGEST_TEXT = 2000

export const shortened = (text: string): string => redact(text.trim()).slice(-LONGEST_TEXT)

export const howItEnded = ({ code }: Pick<Ended, 'code'>): string =>
  code === null ? 'it was ended by a signal' : `it ended with code ${code}`

// With the end of its error text, or of what it printed if there is none.
export const withLastWords = (what: string, { stdout, stderr }: Pick<Ended, 'stdout' | 'stderr'>): string =>
  [what, shortened(stderr) || shortened(stdout)].filter((part) => part !== '').join('\n')
