// The daily summary: when it is due, and what it says.
import type { JournalEvent } from './history.js'
import type { OpenProblem, RepoStatus, StatusView } from './status.js'
import { oneLine } from './text.js'

const partsOf = (now: number, zone: string): Readonly<Record<string, string>> => {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
  return Object.fromEntries(format.formatToParts(now).map(({ type, value }) => [type, value]))
}

// Such as 2026-12-30. Also the day that spending counts for.
export const localDay = (now: number, zone: string): string => {
  const { year, month, day } = partsOf(now, zone)
  return `${year}-${month}-${day}`
}

// `at` is HH:MM. A time that the clocks skip or repeat on this day still comes once.
export const summaryDue = (now: number, at: string, lastSentDay: string | null, zone: string): boolean => {
  const { hour, minute } = partsOf(now, zone)
  // After a trip to the west, the last one can be from a later day.
  const isSent = lastSentDay !== null && lastSentDay >= localDay(now, zone)
  return !isSent && `${hour}:${minute}` >= at
}

// Titles and reasons are the words of others, and must not look like a line of their own.
const nameOf = ({ repo, pr }: Pick<JournalEvent, 'repo' | 'pr'>): string => (pr === null ? repo : `${repo}#${pr}`)

const stuckPrs = (repos: readonly RepoStatus[], why: 'blocked' | 'person') =>
  repos.flatMap(({ repo, prs }) =>
    prs.filter((p) => p.stuck === why).map(({ pr, line }) => ({
      name: nameOf({ repo, pr }),
      text: `${nameOf({ repo, pr })}: ${oneLine(line.replace(/^blocked: /, ''))}`,
    })))

// The latest word on each default branch counts.
const redBranches = (events: readonly JournalEvent[]): readonly string[] => {
  const latest = new Map(events.filter((e) => /^default_branch\.(?:red|green)$/.test(e.type)).map((e) => [e.repo, e]))
  return [...latest.values()].filter((e) => e.type === 'default_branch.red').map((e) => `${e.repo}: ${oneLine(e.reason)}`)
}

// The repos and PRs that nobody could read since the program began. A PR counts only if its repo was read.
export const neverRead = (repos: readonly RepoStatus[]): readonly string[] =>
  repos.flatMap(({ repo, neverRead: isWhole, prs }) =>
    isWhole ? [repo] : prs.filter((p) => p.neverRead).map(({ pr }) => nameOf({ repo, pr })))

// A PR that is blocked by its problem is in the list of those.
const openOnes = (problems: readonly OpenProblem[], blocked: readonly string[], zone: string): readonly string[] =>
  problems.filter((p) => p.pr === null || !blocked.includes(nameOf(p))).map((p) => {
    const reason = oneLine(p.reason).replace(/[.\s]+$/, '')
    return `${p.repo === '' ? '' : `${nameOf(p)}: `}${reason} (since ${localDay(p.since, zone)})`
  })

const countsOf = (counts: readonly (readonly [number, string])[]): string =>
  counts.filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`).join(', ')

const spending = ({ usd, estimated }: StatusView['today']): readonly string[] => {
  if (usd === 0) return []
  return [estimated ? `about $${usd.toFixed(2)} (an estimate)` : `$${usd.toFixed(2)}`]
}

// `events` are those since the last summary. The spending in `status` is what the summary is to report. null: there is
// nothing to report.
export const summarize = (
  events: readonly JournalEvent[],
  { repos, problems, today }: StatusView,
  zone: string,
): { readonly title: string; readonly body: string } | null => {
  const named = (type: string) => [...new Set(events.filter((e) => e.type === type).map(nameOf))]
  const merged = named('pr.merged')
  const calls = events.filter((e) => e.type === 'hard_call.decided').map((e) => `${nameOf(e)}: ${oneLine(e.reason)}`)
  const requests = events.filter((e) => e.type === 'request.noted').map((e) => `${nameOf(e)}: ${oneLine(e.reason)}`)
  const blocked = stuckPrs(repos, 'blocked')
  const waiting = stuckPrs(repos, 'person')
  const wrong = openOnes(problems, blocked.map((p) => p.name), zone)
  const sections: readonly (readonly [string, readonly string[], string])[] = [
    ['babysit cannot work', wrong, '; '],
    ['Merged', merged, ', '],
    ['Hard calls decided', calls, '; '],
    ['Refactored more than the PR was about', named('note_scope.done'), ', '],
    ['Asked for by others, and left to you', requests, '; '],
    ['Blocked', blocked.map((p) => p.text), '; '],
    ['Waiting for a person', waiting.map((p) => p.text), '; '],
    ['The default branch fails', redBranches(events), '; '],
    ['Spent on agents', spending(today), ''],
    ['Could not be read', neverRead(repos), ', '],
  ]
  const lines = sections.filter(([, items]) => items.length > 0).map(([name, items, gap]) => `${name}: ${items.join(gap)}.`)
  if (lines.length === 0) return null
  const title = countsOf([
    [wrong.length, wrong.length === 1 ? 'problem' : 'problems'], [merged.length, 'merged'], [blocked.length, 'blocked'],
    [waiting.length, 'waiting for a person'],
  ])
  const [first] = blocked
  const next = [
    ...(wrong.length === 0 ? [] : ['To see how to repair it, run: babysit doctor']),
    ...(first === undefined ? [] : [`To see why, run: babysit why ${first.name}`]),
  ]
  return {
    title: title === '' ? 'Daily summary' : `Daily summary: ${title}`,
    body: [...lines, ...next].join('\n'),
  }
}
