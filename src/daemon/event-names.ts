// The events that a notifier can ask for by name.
import type { ForgeAction } from '../core/ports.js'

// With `satisfies`, so that a new action of the forge must get its place here.
const FORGE_ACTIONS = Object.keys({
  reply: 0, resolve: 0, dismiss_bot_review: 0, rerun_failed: 0, merge: 0, disarm: 0, close: 0, note_scope: 0,
} satisfies Record<ForgeAction['type'], 0>)
const ACTIONS: readonly string[] = [...FORGE_ACTIONS, 'refresh', 'job', 'work', 'ask', 'clean_up']
// What a repo that is only watched would have done.
const WOULD: readonly string[] = [...FORGE_ACTIONS, 'refresh', 'push', 'answer', 'ask']

const NAMES: ReadonlySet<string> = new Set([
  'config.invalid', 'config.unknown_event', 'config.unknown_repo',
  'default_branch.green', 'default_branch.red',
  'hard_call.decided', 'limit.reached', 'question.answered', 'question.asked', 'question.closed',
  'pr.blocked', 'pr.closed', 'pr.decided', 'pr.merged', 'pr.seen', 'pr.updated',
  'problem.over', 'request.noted', 'program.problem', 'repo.config', 'repo.problem',
  'summary.empty', 'summary.ready',
  ...ACTIONS.flatMap((name) => [name, `${name}.done`, `${name}.failed`]),
  ...WOULD.map((name) => `would.${name}`),
])

export const isEventName = (name: string): boolean => NAMES.has(name)
