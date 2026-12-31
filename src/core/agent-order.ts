// Which agent does the work, and which one gives the second opinions, from how their last runs ended.
import { usesFor, type AgentUse } from './agent-use.js'

const HOUR = 60 * 60_000

// How many runs of an agent count. With six, one bad quarter of an hour of a service does not decide alone, and an agent
// that is healthy again shows it within a few runs.
export const COUNTED_RUNS = 6
// How long a run counts. An agent that comes last hardly runs, so good runs alone could never give it its place back.
// After a day it is tried first again, and at most two jobs find out that it still fails.
export const COUNTED_FOR_MS = 24 * HOUR
// How many more of its counted runs than those of the best agent must have failed. One fault can be chance. Two more than
// the other one is a difference. If all of them fail, then the network or the repo is the cause, and nobody changes place.
const CLEARLY_MORE = 2

export interface AgentRunEnd {
  readonly agent: string
  // It failed through the agent. A job that was done, but whose result was rejected, is no fault.
  readonly isFault: boolean
  readonly at: number
}

export interface Standing {
  readonly name: string
  readonly runs: number
  readonly faults: number
  readonly isBehind: boolean
}

// The others say something about the limits of the owner, or about the worktree.
const FAULTS: readonly string[] = ['login', 'unavailable', 'crash', 'bad_output', 'time']
export const isAgentFault = (why: string): boolean => FAULTS.includes(why)

/** `runs`: the oldest first. */
export const standingsOf = (names: readonly string[], runs: readonly AgentRunEnd[], now: number): readonly Standing[] => {
  const counts = names.map((name) => {
    const own = runs.filter((r) => r.agent === name && r.at > now - COUNTED_FOR_MS).slice(-COUNTED_RUNS)
    return { name, runs: own.length, faults: own.filter((r) => r.isFault).length }
  })
  const fewest = Math.min(...counts.map((c) => c.faults))
  return counts.map((c) => ({ ...c, isBehind: c.faults - fewest >= CLEARLY_MORE }))
}

type Ranked = Pick<Standing, 'isBehind'> & { readonly use: AgentUse }

/** The first one is the best. What the owner said comes before what the program chooses. `agents`: in their usual order. */
export const inOrder = <A extends Ranked>(agents: readonly A[]): readonly A[] => {
  const free = agents.filter((a) => a.use === 'auto')
  return [...agents.filter((a) => a.use !== 'auto'), ...free.filter((a) => !a.isBehind), ...free.filter((a) => a.isBehind)]
}

export interface AgentState extends Standing {
  readonly use: AgentUse
  // Why it cannot be used now, with its name.
  readonly problem: string | null
  // A job found it out, and a free check need not see it.
  readonly isFromRun: boolean
}

export interface AgentsNow {
  readonly work: string | null
  readonly secondOpinions: string | null
  // Whether the work is done by the one that does it when nothing is wrong.
  readonly isUsual: boolean
  readonly why: string
  readonly agents: readonly AgentState[]
}

const reasonOf = ({ name, problem, runs, faults }: AgentState): string => problem ?? `${name} failed ${faults} of its last ${runs} runs`

/** `agents`: those in use, in their usual order. */
export const chooseAgents = (agents: readonly AgentState[]): AgentsNow => {
  const workers = agents.filter((a) => usesFor(a.use) === 'everything')
  const usual = inOrder(workers.map((a) => ({ ...a, isBehind: false })))
  const usable = inOrder(agents.filter((a) => a.problem === null))
  const work = usable.find((a) => usesFor(a.use) === 'everything')
  const second = usable.find((a) => a.name !== work?.name) ?? work
  // Those that would do the work if nothing were wrong with them.
  const before = usual.slice(0, Math.max(0, usual.findIndex((a) => a.name === work?.name)))
  const because = (states: readonly AgentState[]) => (states.length === 0 ? '' : `, because ${states.map(reasonOf).join('; ')}`)
  const others = agents.filter((a) => a.problem !== null && !before.some((b) => b.name === a.name))
  const sayWork = (): string => {
    if (work !== undefined) return `${work.name} does the work${because(before)}`
    return workers.length === 0 ? 'no agent may do the work' : `no agent can be used: ${workers.map(reasonOf).join('; ')}`
  }
  const saySecond = (): string => {
    if (second === undefined) return ''
    return second === work ? `. It gives the second opinions too${because(others)}` : `. ${second.name} gives the second opinions`
  }
  return {
    work: work?.name ?? null, secondOpinions: second?.name ?? null, isUsual: work?.name === usual[0]?.name,
    why: `${sayWork()}${saySecond()}`, agents,
  }
}
