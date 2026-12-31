// The words of a question. The owner has to be able to answer without opening the PR, so each one says what is at
// stake, what the program would do, and what each answer does.
import type { PrFacts } from './facts.js'
import type { Round } from './history.js'
import type { Situation } from './settings-schema.js'

// Enough for two or three sentences.
const LONGEST = 300

// Titles, comments and reasons are the words of others. They must not look like a line of the program.
export const brief = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > LONGEST ? `${line.slice(0, LONGEST).trimEnd()}...` : line
}
const sentence = (text: string): string => {
  const line = brief(text)
  return line === '' || /[.!?]["”]?$/.test(line) ? line : `${line}.`
}

export interface Words {
  readonly text: string
  readonly proposal: string | null
}

interface Parts {
  readonly stake: readonly string[]
  readonly proposal: string | null
  readonly approve: string
  readonly reject: string
  readonly instead: string
}

const words = ({ stake, proposal, approve, reject, instead }: Parts): Words => ({
  text: [
    stake.map(sentence).filter((s) => s !== '').join(' '),
    ...(proposal === null ? [] : [`Proposal: ${sentence(proposal)}`]),
    `Approve: ${approve}`,
    `Reject: ${reject}`,
    `Instead: ${instead}`,
  ].join('\n'),
  proposal: proposal === null ? null : brief(proposal),
})

const titleOf = ({ title }: PrFacts): string => `"${brief(title)}"`

const UNTIL_PUSHED = 'nothing is changed, and the PR waits until somebody pushes to it.'
const SAY_WHAT = 'say what to do, and the program does that without asking again.'

const AT_STAKE = {
  semantic_conflict: (f) => `${titleOf(f)} and ${f.baseBranch} both changed the same logic`,
  product_decision: (f) => `${titleOf(f)} can be finished in more than one way, and the product would behave differently`,
  undiagnosed_ci: (f) => `A check of ${titleOf(f)} still fails after two attempts to fix it`,
  refactor_broke_test: (f) => `A refactor for ${titleOf(f)} broke a test that passed before`,
  unreachable_coverage: (f) => `${titleOf(f)} needs more test coverage, but tests cannot reach the lines`,
} satisfies Partial<Record<Situation, (f: PrFacts) => string>>

// What the agent says about a yes or no that is the owner's: its advice, not the proposal.
const advice = (round: Round, yes: string, no: string): string => `An agent would ${round.proceed === true ? yes : no}: ${round.reason}`

const isCode = (situation: Situation): situation is keyof typeof AT_STAKE => Object.hasOwn(AT_STAKE, situation)

export interface AboutCall {
  readonly situation: Situation
  readonly facts: string
  readonly round: Round
  // Both views, or that the owner wanted to be asked.
  readonly why: string
  // Whether finished code waits in the worktree.
  readonly isPrepared: boolean
}

export const callWords = (f: PrFacts, { situation, facts, round, why, isPrepared }: AboutCall): Words => {
  if (isCode(situation))
    return words({
      stake: [AT_STAKE[situation](f), facts, why],
      proposal: round.choice,
      approve: isPrepared ? 'the finished change is pushed.' : 'the program makes this change and pushes it.',
      reject: UNTIL_PUSHED,
      instead: SAY_WHAT,
    })
  if (situation === 'question_from_person')
    return words({
      stake: [`Somebody waits for an answer on ${titleOf(f)}`, facts, why],
      proposal: round.cannotFix ? null : `reply "${brief(round.choice)}"`,
      approve: round.cannotFix ? 'not possible, because no agent could work out an answer.' : 'this reply is posted in your name.',
      reject: 'nothing is posted, and the PR waits until a person answers there.',
      instead: 'write the reply, and it is posted in your name.',
    })
  if (situation === 'superseded_pr')
    return words({
      stake: [`${titleOf(f)} may no longer be needed`, facts, advice(round, 'close it', 'keep it open'), why],
      proposal: 'close this PR',
      approve: 'the PR is closed with a comment. Its branch stays.',
      reject: 'the PR stays open, and is handled and merged like any other.',
      instead: 'the same as reject.',
    })
  return words({
    stake: [`${titleOf(f)} is a major dependency update, which can break things that the tests do not show`, facts, advice(round, 'take it', 'not take it'), why],
    proposal: 'take the update',
    approve: 'the PR is merged once its checks and reviews are done.',
    reject: 'the PR is not merged. You are asked again when it offers another version.',
    instead: 'the PR is not merged, and shows your words as the reason.',
  })
}

export const weakenedWords = (f: PrFacts, where: readonly string[], problem: string | null): Words =>
  words({
    stake: [
      `The program finished a change for ${titleOf(f)}, but it makes a check easier to pass`,
      ...where.slice(0, 3),
      ...(where.length > 3 ? [`And ${where.length - 3} more places`] : []),
      ...(problem === null ? [] : [problem]),
    ],
    proposal: 'push it all the same, if the check was wrong',
    approve: 'the finished change is pushed.',
    reject: 'the change is thrown away, and the PR waits until somebody pushes to it.',
    instead: 'the change is thrown away. Say what to do, and the program does that.',
  })

export const irreversibleWords = (f: PrFacts, what: readonly string[]): Words =>
  words({
    stake: [
      `${titleOf(f)} contains a change that cannot be undone`,
      ...what.slice(0, 3),
      ...(what.length > 3 ? [`And ${what.length - 3} more`] : []),
      'Nothing else stops the merge',
    ],
    proposal: 'merge it',
    approve: 'the PR is merged.',
    reject: 'the PR is not merged until its changes are different.',
    instead: 'say what to change, and the program changes the PR first.',
  })

export const credentialWords = (f: PrFacts, credential: string): Words =>
  words({
    stake: [`Work on ${titleOf(f)} needs a login or secret that the program does not have: ${brief(credential)}`],
    proposal: 'add it yourself, and then approve',
    approve: 'it is there now, and the program tries again.',
    reject: UNTIL_PUSHED,
    instead: 'say how to do without it, and the program does that.',
  })
