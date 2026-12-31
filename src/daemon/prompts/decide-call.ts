import { z } from 'zod'
import { SITUATIONS, type Situation } from '../../core/settings-schema.js'
import { dataLines, factsBlock, joined, ownWords, returns, type Fence, type Material } from './common.js'

export const callInput = z.object({
  call: z.object({ situation: z.enum(SITUATIONS), facts: z.string() }),
  guidance: z.array(z.string()),
})
const input = callInput.extend({ before: z.string().nullable(), objection: z.string().nullable() })

export const TASKS: Readonly<Record<Situation, string>> = {
  semantic_conflict: 'The PR and its base branch both changed the same logic. Decide what the code should do.',
  product_decision: 'A change depends on what the product should do. Decide it.',
  undiagnosed_ci: 'A check keeps failing, and earlier tries did not repair it. Decide what to try next.',
  refactor_broke_test: 'A refactor made a test fail that passed before. Decide how to go on.',
  unreachable_coverage: 'Some lines cannot be reached by a test. Decide what to do with them, without lowering a threshold or leaving files out of the coverage.',
  question_from_person: 'A person asked a question on the PR. Write the answer to it.',
  major_dependency_update: 'The PR updates a dependency to a new major version. Decide whether to take the update. Look at how this repository uses it.',
  superseded_pr: 'Another PR says that it replaces this one. Decide whether to close this PR.',
}

const PROCEED: Partial<Readonly<Record<Situation, string>>> = {
  major_dependency_update: 'true to take the update, false not to. Never null.',
  superseded_pr: 'true to close this PR, false to keep it open. Never null.',
}

export const guidanceOf = (words: readonly string[]): string => ownWords('The owner said about such decisions. Follow it:', words)

export const decidePrompt = (m: Material, fence: Fence): string => {
  const { call, guidance, before, objection } = input.parse(m.input)
  return joined(
    `Make a decision about a pull request. The owner does not want to be asked. ${TASKS[call.situation]}`,
    'Look at the code if that helps. Do not change any file. Prefer what is easy to undo and what the code already does elsewhere. Never decide to weaken a test or another check.',
    guidanceOf(guidance),
    fence.rule,
    factsBlock(fence, call.facts),
    objection === null ? '' : joined(
      'Another agent did not agree with an earlier choice. Think about its reason, and keep or change the choice.',
      fence.block('the earlier choice, and the reason against it', dataLines([before, objection])),
    ),
    returns(
      call.situation === 'question_from_person'
        ? 'choice: the answer, as it is posted on the PR. Short, polite, and only what you know.'
        : 'choice: what to do, in one or two sentences, exact enough for another agent to carry it out.',
      'reason: why, in one or two sentences.',
      'alternatives: the other choices that you thought about.',
      'confidence: low, medium or high.',
      'cannotFix: true only if this cannot be settled in this PR at all.',
      `proceed: ${PROCEED[call.situation] ?? 'null.'}`,
    ),
  )
}
