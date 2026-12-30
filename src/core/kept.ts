// What is kept about a problem between two jobs, among the results in the history. A person's new commits end most of it.
import { z } from 'zod'
import type { JobRequest } from './actions.js'
import { onlyReads } from './agent-use.js'
import { canonical, sha256 } from './hash.js'
import type { PrHistory } from './history.js'

// What an earlier try for the same problem found out.
export const earlierKey = (problem: string): string => JSON.stringify(['earlier', problem])
// Why the structure of the code has to change before this can be solved.
export const structureKey = (problem: string): string => JSON.stringify(['structure', problem])
// The name of a login or secret that an agent did not have.
export const credentialKey = (problem: string): string => JSON.stringify(['credential', problem])
// The answer to this held a secret. A request is another one when what is asked or the head is new. All changes for one
// problem count as one request.
export const secretKey = ({ kind, problem, input }: Pick<JobRequest, 'kind' | 'problem' | 'input'>, headSha: string): string =>
  JSON.stringify(['secret', headSha, problem, ...(onlyReads(kind) ? [kind, sha256(canonical(input))] : [])])

const note = z.object({
  why: z.string(),
  // How many answers of the owner there were before it.
  n: z.number().default(0),
})
export type Kept = z.output<typeof note>

export const keptAt = (h: PrHistory, key: string): Kept | null => note.safeParse(h.results.get(key)?.output).data ?? null

export const withKept = (h: Pick<PrHistory, 'results'>, key: string, why: string, n = 0): PrHistory['results'] =>
  new Map([...h.results, [key, { kind: 'change', output: { why, n } }]])
