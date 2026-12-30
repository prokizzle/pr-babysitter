// The program and its owner as the core sees them: each look follows the one before, until the PR is at rest.
import type { PrFacts } from '../../src/core/facts.js'
import { withRound, withVerdict, type NewCall } from '../../src/core/hard-calls.js'
import type { Answer, Round } from '../../src/core/history.js'
import { questionFrom, withAnswer } from '../../src/core/questions.js'
import { aHistory, aRound, look, type Situation } from './decide.js'
import { MINUTE, NOW, read } from './facts.js'

export const MERGE = { type: 'forge', action: { type: 'merge' } }
export const NO_JOBS = { jobs: { allowed: false, retryAt: NOW + 60 * MINUTE } } satisfies Situation['rest']
export const APPROVE: Answer = { choice: 'approve', text: null, scope: 'once', mode: null }
export const REJECT: Answer = { ...APPROVE, choice: 'reject' }
export const instead = (text: string): Answer => ({ ...APPROVE, choice: 'instead', text })
export const migration = (sql: string): Partial<PrFacts> =>
  ({ files: read([{ path: 'db/migrations/1.sql', status: 'added', patch: `@@ -0,0 +1 @@\n+${sql}` }]) })
export const DROP = migration('DROP TABLE users;')
export const CREATE = migration('CREATE TABLE users (id int);')

// Plays the program and its owner until it is at rest: an agent gives `round`, and the owner gives `answer`.
export const play = (s: Situation, round: Partial<Round>, answer: Answer | null, agrees = true) => {
  let history = aHistory(s.history)
  let actions: readonly string[] = []
  for (let n = 0; n < 20; n++) {
    const seen = look({ ...s, history })
    const { action } = seen
    history = seen.history
    actions = [...actions, action.type === 'forge' ? action.action.type : action.type === 'job' ? action.job.kind : action.type]
    if (action.type === 'job' && action.job.kind === 'decide') {
      const { verdict: _, ...output } = aRound(round)
      history = { ...history, ...withRound(history, (action.job.input as { call: NewCall }).call, output) }
    } else if (action.type === 'job' && action.job.kind === 'check_decision') {
      history = { ...history, ...withVerdict(history, (action.job.input as { call: NewCall }).call.id, { agrees, reason: 'no' }) }
    } else if (action.type === 'ask') {
      const question = questionFrom(`ask-${n}${history.questions.length}`, action.question)
      history = { ...history, questions: [...history.questions, question] }
      if (answer === null) return { action: look({ ...s, history }).action, actions, history }
      const result = withAnswer(history, question.id, answer)
      if ('refused' in result) throw new Error(result.refused)
      history = { ...history, ...result.patch }
    } else return { ...seen, actions, history }
  }
  throw new Error(`never at rest: ${actions.join()}`)
}
