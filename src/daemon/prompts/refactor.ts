import { CODE_FIELDS, codeInput, codeRules, decided } from './code-rules.js'
import { factsBlock, joined, returns, type Fence, type Material } from './common.js'

export const refactorPrompt = (m: Material, fence: Fence): string => {
  const { facts, decisions } = codeInput.parse(m.input)
  return joined(
    'Refactor the code of a pull request, so that a small change can solve the problem below afterwards. Do not solve the problem itself: that is the next task, with a commit of its own.',
    codeRules(),
    decided(decisions),
    fence.rule,
    factsBlock(fence, facts),
    returns(
      ...CODE_FIELDS,
      'needsRefactor: null, or why even this refactor is not enough.',
      'In the message of a commit, start with "refactor", and say in its body why the structure had to change.',
    ),
  )
}
