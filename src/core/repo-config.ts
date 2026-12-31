// A repo's own file comes from code that others can change, so it may only make things stricter.
import {
  DEPENDENCY_UPDATES,
  MERGE_TIMES,
  MERGES,
  MODES,
  parseToml,
  repoTable,
  SITUATIONS,
  STOP_ITEMS,
  type Parsed,
  type RepoConfig,
  type RepoSettings,
  type Situation,
} from './settings-schema.js'

// Lists run from loosest to strictest. `down` and `up` say which way a number gets stricter.
export const STRICTNESS = {
  mode: MODES,
  merge: ['admin', 'auto', 'never'] satisfies readonly (typeof MERGES)[number][],
  mergeWhen: ['anytime', 'awake'] satisfies readonly (typeof MERGE_TIMES)[number][],
  dependencyUpdates: ['all', 'minor', 'approve'] satisfies readonly (typeof DEPENDENCY_UPDATES)[number][],
  flag: [false, true],
  secondOpinionRetries: 'down',
  dailyLimitUsd: 'down',
  jobLimitUsd: 'down',
  settleMinutes: 'up',
  botReviewWaitMinutes: 'up',
} as const

type Order = readonly unknown[] | 'up' | 'down'

export const isStricterOrSame = (order: Order, a: unknown, b: unknown): boolean => {
  if (order === 'down') return Number(a) <= Number(b)
  if (order === 'up') return Number(a) >= Number(b)
  return order.indexOf(a) >= order.indexOf(b)
}

// The general mode does not loosen these, so only naming one of them does.
export const ASK_FIRST: readonly Situation[] = [
  'question_from_person',
  'major_dependency_update',
  'superseded_pr',
]

export interface Ignored {
  readonly key: string
  readonly reason: string
}

export interface Resolution {
  readonly settings: RepoSettings
  readonly ignored: readonly Ignored[]
}

export const parseRepoConfig = (text: string): Parsed<RepoConfig> => parseToml(text, repoTable)

const LOOSER = "looser than the owner's setting; a repo file may only make things stricter"

const stricter = <T>(key: string, order: Order, current: T, proposed: T | undefined) => {
  if (proposed === undefined) return { value: current, ignored: [] }
  return isStricterOrSame(order, proposed, current)
    ? { value: proposed, ignored: [] }
    : { value: current, ignored: [{ key, reason: LOOSER }] }
}

const tightenModes = (current: RepoSettings['modes'], file: RepoConfig) => {
  const results = SITUATIONS.map((situation) => {
    const named = file.situations?.[situation]
    const proposed = named ?? file.on_hard_call
    const setting = current[situation]
    const kept = { situation, setting, named: [], general: false }
    if (proposed === undefined || proposed === setting.mode) return kept
    if (isStricterOrSame(STRICTNESS.mode, proposed, setting.mode))
      return { ...kept, setting: { ...setting, mode: proposed, source: 'repo file' } }
    if (named !== undefined)
      return { ...kept, named: [{ key: `situations.${situation}`, reason: LOOSER }] }
    return { ...kept, general: !ASK_FIRST.includes(situation) }
  })
  const general = results.some((r) => r.general) ? [{ key: 'on_hard_call', reason: LOOSER }] : []
  return {
    value: Object.fromEntries(results.map((r) => [r.situation, r.setting])) as RepoSettings['modes'],
    ignored: [...general, ...results.flatMap((r) => r.named)],
  }
}

const tightenStops = (current: RepoSettings['alwaysStop'], file: RepoConfig) => {
  const results = STOP_ITEMS.map((item) => {
    const proposed = file.always_stop?.[item]
    return { item, ...stricter(`always_stop.${item}`, STRICTNESS.flag, current[item], proposed) }
  })
  return {
    value: Object.fromEntries(results.map((r) => [r.item, r.value])) as RepoSettings['alwaysStop'],
    ignored: results.flatMap((r) => r.ignored),
  }
}

// Every setting with a single value: its name, its key in the file and its order.
const SCALARS = [
  ['secondOpinionRetries', 'second_opinion_retries', STRICTNESS.secondOpinionRetries],
  ['merge', 'merge', STRICTNESS.merge],
  ['mergeWhen', 'merge_when', STRICTNESS.mergeWhen],
  ['waitForReviewers', 'wait_for_reviewers', STRICTNESS.flag],
  ['dependencyUpdates', 'dependency_updates', STRICTNESS.dependencyUpdates],
  ['dailyLimitUsd', 'daily_limit_usd', STRICTNESS.dailyLimitUsd],
  ['jobLimitUsd', 'job_limit_usd', STRICTNESS.jobLimitUsd],
  ['settleMinutes', 'settle_minutes', STRICTNESS.settleMinutes],
  ['botReviewWaitMinutes', 'bot_review_wait_minutes', STRICTNESS.botReviewWaitMinutes],
  ['sandbox', 'sandbox', STRICTNESS.flag],
] as const

// `check_command` has no order: a repo file can never set it, so the current one stays.
export const tighten = (current: RepoSettings, file: RepoConfig): Resolution => {
  const modes = tightenModes(current.modes, file)
  const stops = tightenStops(current.alwaysStop, file)
  const scalars = SCALARS.map(([name, key, order]) => ({
    name,
    ...stricter(key, order, current[name], file[key]),
  }))
  const command =
    file.check_command === undefined
      ? []
      : [{ key: 'check_command', reason: 'a repo file cannot set a command to run' }]
  return {
    settings: {
      ...current,
      ...(Object.fromEntries(scalars.map((s) => [s.name, s.value])) as Partial<RepoSettings>),
      modes: modes.value,
      alwaysStop: stops.value,
      // It only adds, so nothing in it is ignored.
      holdLabels: [...new Set([...current.holdLabels, ...(file.hold_labels ?? [])])],
    },
    ignored: [modes, stops, ...scalars].flatMap((change) => change.ignored).concat(command),
  }
}
