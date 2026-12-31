// The owner's commands about questions: which ones are open, and what an answer changes. What an answer means is
// decided in the core. Here it is stored, together with everything that follows from it.
import { z } from 'zod'
import type { Answer, JournalEvent, PrHistory, Question } from '../core/history.js'
import { ruleFrom, ruleId, withAnswer } from '../core/questions.js'
import type { StandingRule } from '../core/settings-schema.js'
import { localDay } from '../core/summary.js'
import { filesOf } from '../core/work-output.js'
import type { Answered, AnswerRequest, Commands, OpenQuestion } from '../protocol/commands.js'
import { RULES_FILE } from '../shared/paths.js'
import type { CommandDeps } from './commands.js'
import { reasonOf } from './context.js'
import { outgoingProblems } from './outgoing.js'

type Deps = Pick<CommandDeps, 'engine' | 'config' | 'journal' | 'clock' | 'zone'>

// Where a question was asked, and what is known of its PR from then.
interface Asked {
  readonly id: string
  readonly repo: string
  readonly pr: number
  readonly title: string | null
  readonly link: string | null
}
interface Found extends Asked {
  readonly question: Question
  readonly history: PrHistory
}

const askedData = z.object({ id: z.string(), title: z.string().nullable().default(null), url: z.string().nullable().default(null) })
const closedData = z.object({ id: z.string() })

const SEE_OPEN = 'See the open ones with: babysit questions'

const isSameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

const askedIn = ({ repo, pr, data }: JournalEvent): readonly Asked[] => {
  const known = askedData.safeParse(data).data
  return pr === null || known === undefined ? [] : [{ id: known.id, repo, pr, title: known.title, link: known.url }]
}
const placeOf = ({ repo, pr }: Pick<Asked, 'repo' | 'pr'>): string => `${repo}#${pr}`
const activeIn = ({ config }: Deps): ((a: Asked) => boolean) => {
  const active = config.current().repos.filter((r) => r.mode === 'act')
  return ({ repo }) => active.some((r) => isSameRepo(r.repo, repo))
}
const allAsked = ({ journal }: Deps): readonly Asked[] => journal.since(0, ['question.asked']).flatMap(askedIn)

const isAbout = ({ work, workspace }: PrHistory, { problem }: Question): boolean =>
  work !== null && workspace !== null && work.needsAnswer && work.state !== 'dropped' && work.problem === problem

const shown = ({ history, question, ...asked }: Found): OpenQuestion => {
  const { id, situation, text, proposal, canBeAlways } = question
  const { work, workspace } = history
  const prepared = work !== null && workspace !== null && isAbout(history, question) ? { path: workspace.path, files: filesOf(work) } : null
  return { ...asked, id, situation, text, proposal, canBeAlways, prepared }
}

const questionsOf = ({ journal }: Deps, asked: readonly Asked[]): readonly Found[] => {
  const [first] = asked
  if (first === undefined) return []
  const history = journal.history(first.repo, first.pr)
  return history.questions.flatMap((question) => {
    const about = asked.findLast(({ id }) => id === question.id)
    return about === undefined ? [] : [{ ...about, question, history }]
  })
}

const isOpen = ({ question }: Found): boolean => question.state === 'open'

// A repo that is only watched asks nothing, so what it asked before that is left alone.
export const questions = (deps: Deps): Commands['questions'] => async () => {
  const asked = allAsked(deps).filter(activeIn(deps))
  let [open, problems]: readonly [readonly OpenQuestion[], readonly string[]] = [[], []]
  for (const ofPr of Map.groupBy(asked, placeOf).values()) {
    // One damaged history must not hide the questions of the other PRs.
    try {
      open = [...open, ...questionsOf(deps, ofPr).filter(isOpen).map(shown)]
    } catch (error) {
      problems = [...problems, reasonOf(error)]
    }
  }
  return { questions: open, problems }
}

// The IDs are short, so two PRs can share one. Only where the program acts does anything follow from an answer.
const find = (deps: Deps, id: string): Found => {
  const asked = allAsked(deps).filter((a) => a.id === id)
  const active = activeIn(deps)
  const within = (some: readonly Asked[]): readonly Found[] =>
    [...Map.groupBy(some, placeOf).values()].flatMap((ofPr) => questionsOf(deps, ofPr))
  const here = within(asked.filter(active))
  const open = here.filter(isOpen)
  if (open.length > 1)
    throw new Error(`question ${id} is open for ${open.map(placeOf).join(' and ')}, so nobody knows which one you mean, and nothing was changed. Settle one of the PRs on GitHub yourself. When it is closed, its question closes too, and you can answer the other one.`)
  const found = open[0] ?? here.at(-1) ?? within(asked.filter((a) => !active(a))).at(-1)
  if (found === undefined) throw new Error(`there is no question ${id}. ${SEE_OPEN}`)
  return found
}

const mustAct = ({ config }: Deps, { repo }: Asked): void => {
  const watched = config.current().repos.find((r) => isSameRepo(r.repo, repo))
  if (watched === undefined) throw new Error(`${repo} is not watched, so nothing would follow from an answer. Watch it first: babysit add <path of its clone>`)
  const { mode, path } = watched
  if (mode !== 'act')
    throw new Error(`${repo} is only watched, so nothing would follow from an answer. To let the program act there, run: babysit remove ${path}, and then: babysit add ${path}`)
}

const answerFrom = ({ choice, text, always }: AnswerRequest): Answer => ({
  choice, text: text?.trim() ?? null, scope: always === null ? 'once' : 'always', mode: always,
})
const isSameAnswer = (a: Answer, b: Answer | null): boolean =>
  b !== null && a.choice === b.choice && a.text === b.text && a.scope === b.scope && a.mode === b.mode

const inWords = ({ choice, text, mode }: Answer): string =>
  [choice, ...(text === null ? [] : [JSON.stringify(text)]), ...(mode === null ? [] : [`always ${mode}`])].join(', ')

const whyClosed = ({ journal }: Deps, { repo, pr, question: { id, answer } }: Found): string => {
  const event = journal.timeline(repo, pr).findLast((e) => e.type === 'question.closed' && closedData.safeParse(e.data).data?.id === id)
  if (event !== undefined) return event.reason
  return answer === null ? 'it is no longer asked' : `it was answered with ${answer.choice}, and the PR has changed since`
}

const mustBeOpen = (deps: Deps, found: Found): void => {
  const { repo, pr, question: { id, state, answer } } = found
  if (state === 'closed') throw new Error(`question ${id} is closed: ${whyClosed(deps, found)}. ${SEE_OPEN}`)
  if (state === 'answered' && answer !== null)
    throw new Error(`question ${id} is answered already: ${inWords(answer)}. An answer cannot be changed. See what followed from it with: babysit why ${repo}#${pr}`)
}

export const question = (deps: Deps): Commands['question'] => async ({ id }) => {
  const found = find(deps, id)
  mustAct(deps, found)
  mustBeOpen(deps, found)
  return shown(found)
}

const mustHoldNoSecret = (text: string | null): void => {
  const problems = outgoingProblems({ texts: text === null ? [] : [text], addedLines: [] })
  if (problems.length > 0)
    throw new Error(`The text holds a secret (${problems.map((p) => p.pattern).join(', ')}), and nothing was stored. Say it without.`)
}

const isSameRule = (a: StandingRule, b: StandingRule): boolean =>
  isSameRepo(a.repo, b.repo) && a.situation === b.situation && a.mode === b.mode && a.guidance === b.guidance

const ruleInWords = ({ situation, repo, mode }: StandingRule): string => `${situation.replaceAll('_', ' ')} in ${repo}, ${mode}`
const howToRemove = `To remove it, delete its [[rule]] from ${RULES_FILE}.`

const ruleOf = ({ config }: Deps, { repo, question }: Found): StandingRule | undefined =>
  config.current().rules.find((r) => r.question === question.id && isSameRepo(r.repo, repo))

// The rule is stored before the answer. If the program ends between the two, the same answer finds the rule there.
const storeRule = (deps: Deps, { repo, question }: Found, a: Answer, there: StandingRule | undefined): StandingRule => {
  const { config, clock, zone } = deps
  const rule = ruleFrom(question, a, repo, localDay(clock.now(), zone))
  if ('refused' in rule) throw new Error(rule.refused)
  if (there === undefined) config.addRule(rule)
  else if (!isSameRule(there, rule))
    throw new Error(`The rule ${there.id} of an earlier try is still in force, and says something else: ${ruleInWords(there)}. No answer was stored. ${howToRemove} Then answer again.`)
  return rule
}

// What is to be said about the rule of the question. A repeated answer never writes one: the owner can have removed it.
const settleRule = (deps: Deps, found: Found, a: Answer, isNew: boolean): Answered['rule'] => {
  const there = ruleOf(deps, found)
  const shownAs = ({ id, situation, mode }: StandingRule, state: NonNullable<Answered['rule']>['state']) => ({ id, situation, mode, state })
  if (a.mode === null) return there === undefined ? null : shownAs(there, 'earlier')
  if (isNew) return shownAs(storeRule(deps, found, a, there), 'stored')
  if (there !== undefined) return shownAs(there, 'in_force')
  const { id, situation } = found.question
  return { id: ruleId(id), situation, mode: a.mode, state: 'gone' }
}

const store = ({ journal, clock }: Deps, { repo, pr, question: { id }, history }: Found, a: Answer): boolean => {
  const result = withAnswer(history, id, a)
  if ('refused' in result) throw new Error(result.refused)
  const { work } = result.patch
  const dropped = work?.state === 'dropped' ? work.id : null
  const { choice, text, scope, mode } = a
  journal.transaction(() => {
    journal.append({
      at: clock.now(), repo, pr, type: 'question.answered', actionId: null,
      reason: `${id}: ${inWords(a)}${dropped === null ? '' : '. The prepared change is thrown away'}`,
      data: { id, choice, text, scope, mode, dropped },
    })
    journal.update(repo, pr, result.patch)
  })
  return dropped !== null
}

export const answer = (deps: Deps): Commands['answer'] => async (request) => {
  const a = answerFrom(request)
  mustHoldNoSecret(a.text)
  const found = find(deps, request.id)
  const { repo, pr, question } = found
  mustAct(deps, found)
  const isNew = !isSameAnswer(a, question.answer)
  if (isNew) {
    mustBeOpen(deps, found)
    // What the core refuses must not leave a rule behind.
    const checked = withAnswer(found.history, question.id, a)
    if ('refused' in checked) throw new Error(checked.refused)
  }
  const rule = settleRule(deps, found, a, isNew)
  const dropped = isNew && store(deps, found, a)
  if (isNew) deps.engine.wake(repo, [pr])
  return { id: question.id, repo, pr, choice: a.choice, isNew, dropped, rule }
}
