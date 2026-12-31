// The rules for every job that changes code. From conflicts.md, coverage-tests.md and refactor-escalation.md of the
// workflow, without the steps that the program does itself.
import { z } from 'zod'
import { ownWords } from './common.js'

export const codeInput = z.object({ facts: z.string(), decisions: z.array(z.string()) })

const LIMITS = [
  'You work in the current folder, a checkout of the pull request. Change files only there.',
  'Do not commit, and do not run any git command that changes something. List your commits, and the program makes them.',
  'Do not push, comment, resolve a thread, merge, or change a setting anywhere.',
  'Change only what the task needs, in the style of the code around it.',
  'Never weaken a check so that it passes. Do not delete, skip or loosen a test or an assertion, lower a threshold, leave files out of the coverage, turn off a rule of a linter or a type checker, or make a CI job or step optional. If you see no other way, change nothing and say so.',
]

const CONFLICTS = [
  'Conflicts, the first rule that fits:',
  '1. Both sides are the same: take either.',
  '2. One side only changes the formatting: take the other one, and run the formatter of the project.',
  '3. A lock file: delete the file and create it again with the package manager.',
  '4. A generated file: delete the file and create it again.',
  '5. The base branch only changed spaces or a comment there: take the side of this PR.',
  '6. The conflict is only inside a comment: write a text that keeps what both sides mean.',
  'If none fits, both sides changed the same logic. Do not guess: return a hardCall with the situation semantic_conflict. No line with a conflict marker may stay in a file that you list.',
]

const COVERAGE = [
  'Tests for uncovered lines:',
  '- Write the fewest tests that run the uncovered lines, one for each case, with realistic input, as the tests next to them do it.',
  '- If a test cannot reach a line, make the smallest change of the structure that lets it. It may touch that file and one or two direct callers, and what the code does must stay the same. If that is not enough, return needsRefactor, or a hardCall with the situation unreachable_coverage if no refactor would help.',
  '- Never rename a test that is there, and leave lines alone that are covered.',
  '- Prefer real instances to mocks, unless the test file already uses many mocks.',
]

const REFACTOR = [
  'Refactoring:',
  '- What the code does stays the same. All tests that passed before must pass after it.',
  '- If the tests around it are thin, write tests for what the code does now before you change the structure.',
  '- Then run all tests of the affected parts. If one that passed before fails and you cannot repair the code, return a hardCall with the situation refactor_broke_test, and name the test.',
]

export const codeRules = (): string => [LIMITS, CONFLICTS, COVERAGE, REFACTOR].map((rules) => rules.join('\n')).join('\n\n')

// Later changes for the same problem have to follow this too.
export const decided = (decisions: readonly string[]): string => ownWords('This was decided. Follow it:', decisions)

export const CODE_FIELDS = [
  'summary: what you changed and why, in one or two sentences.',
  'commits: message, as a conventional commit such as "fix(parser): keep empty lines", and paths, the files that belong to it, from the top of the repository. Each file that you changed, added or deleted is in exactly one commit. Empty if you changed nothing.',
  'tests: each command that you ran to test the change, and whether it passed.',
  'hardCall: if the right change depends on a decision that you should not make, its situation (semantic_conflict, product_decision, undiagnosed_ci, refactor_broke_test or unreachable_coverage) and the question. Then change nothing. Otherwise null.',
  'missingCredential: the name of a secret or login without which this cannot be done. Otherwise null.',
] as const
