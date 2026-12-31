import { z } from 'zod'
import { dataLines, factsBlock, joined, returns, type Fence, type Material } from './common.js'
import { callInput, guidanceOf, TASKS } from './decide-call.js'

const input = callInput.extend({
  choices: z.array(z.object({ choice: z.string(), cannotFix: z.boolean(), proceed: z.boolean().nullable() })),
})

// It never gets to see why the first agent chose this.
export const checkDecisionPrompt = (m: Material, fence: Fence): string => {
  const { call, guidance, choices } = input.parse(m.input)
  return joined(
    `Another agent made a decision about a pull request. Say whether you would do the same. Its task was: ${TASKS[call.situation]}`,
    'Come to your own view first. Look at the code if that helps, and do not change any file. Do not agree with a choice that weakens a test or another check, or that does harm which is hard to undo. A choice that is as good as yours is fine.',
    guidanceOf(guidance),
    fence.rule,
    factsBlock(fence, call.facts),
    joined(
      'In the choice, `cannotFix` true means that it cannot be settled in this PR. `proceed` true means: take the update, or close the PR.',
      fence.block('the choice', dataLines(choices)),
    ),
    returns('agrees: true or false.', 'reason: why, in one or two sentences. If you do not agree, what you would do.'),
  )
}
