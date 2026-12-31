// The text that the commands print. Everything that others wrote goes through `safeText`.
import type { OpenProblem, RepoStatus } from '../core/status.js'
import type { StatusReply, Timeline, WhyReply } from '../protocol/commands.js'
import { safeText } from '../shared/safe-text.js'

const GAP = '   '

const pad = (n: number): string => String(n).padStart(2, '0')
// Both in the owner's own time zone.
const timeOf = (at: Date): string => `${pad(at.getHours())}:${pad(at.getMinutes())}`
const dayOf = (at: Date): string => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
const momentOf = (at: Date): string => `${dayOf(at)} ${timeOf(at)}`

const widest = (texts: readonly string[]): number => Math.max(0, ...texts.map((t) => t.length))
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

// The short name, unless another repo has it too.
const namesOf = (repos: readonly RepoStatus[]): readonly string[] => {
  const short = repos.map(({ repo }) => repo.split('/')[1] ?? repo)
  const isShared = (name: string) => short.filter((s) => s.toLowerCase() === name.toLowerCase()).length > 1
  return repos.map(({ repo }, i) => safeText(isShared(short[i] ?? repo) ? repo : (short[i] ?? repo)))
}

const quietText = (since: number, now: number): string => {
  const [at, today] = [new Date(since), new Date(now)]
  return `quiet since ${dayOf(at) === dayOf(today) ? timeOf(at) : momentOf(at)}`
}

const repoLines = (r: RepoStatus, name: string, width: number, now: number): readonly string[] => {
  const isIdle = r.quietSince !== null && r.prs.length === 0
  const facts = [
    ...(isIdle ? [] : [`${r.prs.length} open`, `${r.working} working`, `${r.needYou} need you`]),
    ...(r.quietSince === null ? [] : [quietText(r.quietSince, now)]),
    ...(r.mode === 'act' ? [] : [r.mode]),
    ...(r.paused ? ['paused'] : []),
  ]
  const numbers = r.prs.map(({ pr }) => `#${pr}`)
  const numberWidth = widest(numbers)
  return [
    `${name.padEnd(width)}${GAP}${facts.join(GAP)}`,
    ...(r.problem === null ? [] : [`  ${safeText(r.problem)}`]),
    ...r.prs.map(({ line }, i) => `  ${(numbers[i] ?? '').padEnd(numberWidth)}  ${safeText(line)}`),
  ]
}

const todayLine = ({ merged, hardCalls, questions, usd, estimated }: StatusReply['today']): string => {
  const spent = estimated ? `about $${usd.toFixed(2)} spent (an estimate)` : `$${usd.toFixed(2)} spent`
  const parts = [
    `${merged} merged`,
    `${plural(hardCalls, 'hard call', 'hard calls')} decided`,
    plural(questions, 'question', 'questions'),
    ...(usd === 0 ? [] : [spent]),
  ]
  return `Today: ${parts.join(', ')}`
}

const asText = (lines: readonly string[]): string => lines.map((line) => `${line}\n`).join('')

// Without those that are said elsewhere: the config above, and a repo or PR in its own lines.
const problemLines = ({ repos, problems, problem }: StatusReply): readonly string[] => {
  const said = [problem, ...repos.map((r) => r.problem)].filter((words) => words !== null)
  const isSaid = ({ repo, pr, reason }: OpenProblem): boolean =>
    said.some((words) => reason.includes(words)) || repos.some((r) => r.repo === repo && r.prs.some((p) => p.pr === pr && p.line.includes(reason)))
  return problems.filter((p) => !isSaid(p)).map(({ repo, pr, reason, since }) => {
    const name = repo === '' ? '' : `${repo}${pr === null ? '' : `#${pr}`}: `
    const repair = repo === '' ? '. To repair it, run: babysit doctor' : ''
    return `Problem: ${safeText(`${name}${reason.replace(/[.\s]+$/, '')}`)} (since ${momentOf(new Date(since))})${repair}`
  })
}

export const renderStatus = (reply: StatusReply, now: number): string => {
  const { repos, today, problem, agents } = reply
  // What everybody expects is no news, and without any agent a problem says more.
  const isNews = agents !== null && !agents.isUsual && agents.work !== null
  const names = namesOf(repos)
  const width = widest(names)
  return asText([
    ...(problem === null ? [] : [`Problem: ${safeText(problem)}`]),
    ...problemLines(reply),
    ...(isNews ? [`Agents: ${safeText(agents.why)}`] : []),
    ...(repos.length === 0 ? ['No repo is watched. Add one with: babysit add <path>'] : []),
    ...repos.flatMap((r, i) => repoLines(r, names[i] ?? r.repo, width, now)),
    todayLine(today),
  ])
}

const eventLines = ({ events }: Timeline): readonly string[] => {
  if (events.length === 0) return ['Nothing is known of it.']
  const types = events.map((e) => safeText(e.type))
  const width = widest(types)
  return events.map(({ at, reason }, i) => `${momentOf(new Date(at))}  ${(types[i] ?? '').padEnd(width)}  ${safeText(reason)}`)
}

export const renderWhy = ({ prs }: WhyReply): string =>
  asText(prs.flatMap((t) => [...(prs.length > 1 ? [`${safeText(t.repo)}#${t.pr}`] : []), ...eventLines(t)]))
