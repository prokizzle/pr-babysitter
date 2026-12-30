// The owner's config and standing rules, and the precedence between them.
import { ASK_FIRST, tighten, type Resolution } from './repo-config.js'
import {
  failed,
  ownerFile,
  parseToml,
  rulesFile,
  SITUATIONS,
  STOP_ITEMS,
  type GlobalSettings,
  type Mode,
  type OwnerConfig,
  type Parsed,
  type RepoConfig,
  type RepoSettings,
  type Situation,
  type SituationSetting,
  type StandingRule,
} from './settings-schema.js'
import type { z } from 'zod'

type OwnerFile = z.output<typeof ownerFile>

const shared = (a: object = {}, b: object = {}, prefix = ''): readonly string[] =>
  Object.keys(a)
    .filter((key) => Object.hasOwn(b, key))
    .map((key) => `${prefix}${key}: set in both [defaults] and its global table; keep one`)

// The global settings can be written in two places. A key in both has no clear winner.
const mergeGlobal = (file: OwnerFile): Parsed<RepoConfig> => {
  const defaults = file.defaults ?? {}
  const { situations, ...general } = file.autonomy ?? {}
  const errors = [
    ...shared(general, defaults),
    ...shared(situations, defaults.situations, 'situations.'),
    ...shared(file.always_stop, defaults.always_stop, 'always_stop.'),
  ]
  if (errors.length > 0) return failed(errors)
  return {
    ok: true,
    value: {
      ...defaults,
      ...general,
      situations: { ...situations, ...defaults.situations },
      always_stop: { ...file.always_stop, ...defaults.always_stop },
    },
  }
}

const REPO_NAME = /^[^/\s]+(?:\/[^/\s]+)?$/

interface Named {
  // The full name in lower case. null: a short name that no watched repo has.
  readonly repo: string | null
  readonly isWatched: boolean
}

// A table that could mean two repos is refused: guessing could loosen a rule.
const fullName = (name: string, watched: readonly string[]): Parsed<Named> => {
  if (!REPO_NAME.test(name)) return failed([`repo.${name}: expected owner/name`])
  const wanted = name.toLowerCase()
  if (wanted.includes('/'))
    return { ok: true, value: { repo: wanted, isWatched: watched.some((w) => w.toLowerCase() === wanted) } }
  const found = watched.map((w) => w.toLowerCase()).filter((w) => w.split('/')[1] === wanted)
  const [only, ...others] = found
  if (only === undefined) return { ok: true, value: { repo: null, isWatched: false } }
  if (others.length > 0)
    return failed([`repo.${name}: could be ${found.join(' or ')}; write the full name`])
  return { ok: true, value: { repo: only, isWatched: true } }
}

const repoTables = (
  file: OwnerFile,
  watched: readonly string[],
): Parsed<Pick<OwnerConfig, 'repos' | 'unwatched'>> => {
  const named = Object.entries(file.repo ?? {}).map(([name, table]) => ({
    name,
    repo: fullName(name, watched),
    table,
  }))
  const errors = named.flatMap(({ repo }) => (repo.ok ? [] : repo.errors))
  const entries = named.flatMap(({ repo, table }) =>
    repo.ok && repo.value.repo !== null ? [[repo.value.repo, table] as const] : [],
  )
  const names = entries.map(([name]) => name)
  const twice = names
    .filter((name, i) => names.indexOf(name) !== i)
    .map((name) => `repo.${name}: two tables name this repo`)
  if (errors.length + twice.length > 0) return failed([...errors, ...twice])
  const unwatched = named.flatMap(({ name, repo }) => (repo.ok && !repo.value.isWatched ? [name] : []))
  return { ok: true, value: { repos: Object.fromEntries(entries), unwatched } }
}

const globals = (file: OwnerFile): GlobalSettings => ({
  jobsTotal: file.jobs?.total ?? 2,
  jobsPerRepo: file.jobs?.per_repo ?? 1,
  summaryAt: file.summary?.at ?? '09:00',
  worktreesDir: file.worktrees?.dir ?? null,
  sandbox: { caches: file.sandbox?.caches ?? [], closed: file.sandbox?.closed ?? [] },
  agents: (file.agent ?? []).map(({ name, use, models, prices }) => ({
    name,
    use: use ?? null,
    // The schema never yields a key with an undefined value.
    models: { ...models } as GlobalSettings['agents'][number]['models'],
    prices: { ...prices } as GlobalSettings['agents'][number]['prices'],
  })),
  notify: (file.notify ?? []).map(({ plugin, command, events }) => ({
    plugin,
    command: command ?? null,
    events: events ?? null,
  })),
  plugins: file.plugin ?? [],
})

export const parseOwnerConfig = (
  text: string,
  watched: readonly string[],
): Parsed<OwnerConfig> => {
  const file = parseToml(text, ownerFile)
  if (!file.ok) return file
  const defaults = mergeGlobal(file.value)
  const repos = repoTables(file.value, watched)
  if (!defaults.ok || !repos.ok)
    return failed([...(defaults.ok ? [] : defaults.errors), ...(repos.ok ? [] : repos.errors)])
  return {
    ok: true,
    value: { defaults: defaults.value, ...repos.value, global: globals(file.value) },
  }
}

export const parseRules = (text: string): Parsed<readonly StandingRule[]> => {
  const file = parseToml(text, rulesFile)
  if (!file.ok) return file
  const rules = file.value.rule ?? []
  const ids = rules.map((r) => r.id)
  const twice = ids.filter((id, i) => ids.indexOf(id) !== i)
  if (twice.length > 0) return failed(twice.map((id) => `rule.id: ${id} is used twice`))
  return { ok: true, value: rules }
}

export const globalSettings = (config: OwnerConfig): GlobalSettings => config.global

const situationSetting = (
  situation: Situation,
  rules: readonly StandingRule[],
  table: RepoConfig,
  defaults: RepoConfig,
): SituationSetting => {
  const matching = rules.filter((r) => r.situation === situation)
  const general = (t: RepoConfig) => (ASK_FIRST.includes(situation) ? undefined : t.on_hard_call)
  // Most specific first. Of two rules for one situation, the later answer wins.
  const levels: readonly (readonly [Mode | undefined, string])[] = [
    [matching.at(-1)?.mode, 'standing rule'],
    [table.situations?.[situation], 'repo situation'],
    [general(table), 'repo'],
    [defaults.situations?.[situation], 'global situation'],
    [general(defaults), 'global'],
  ]
  const builtIn: Mode = ASK_FIRST.includes(situation) ? 'ask-me' : 'second-opinion'
  const { mode, source } = levels.reduceRight<{ mode: Mode; source: string }>(
    (below, [mode, source]) => (mode === undefined ? below : { mode, source }),
    { mode: builtIn, source: 'built-in' },
  )
  return {
    mode,
    guidance: matching.flatMap((r) => (r.guidance === null ? [] : [r.guidance])),
    source,
  }
}

const HOLD_LABELS = ['do-not-merge', 'dnm', 'wip', 'work-in-progress', 'hold', 'on-hold', 'blocked'] as const

const ownerSettings = (
  table: RepoConfig,
  defaults: RepoConfig,
  rules: readonly StandingRule[],
): RepoSettings => {
  const set: RepoConfig = { ...defaults, ...table }
  const stops = { ...defaults.always_stop, ...table.always_stop }
  return {
    modes: Object.fromEntries(
      SITUATIONS.map((s) => [s, situationSetting(s, rules, table, defaults)]),
    ) as RepoSettings['modes'],
    secondOpinionRetries: set.second_opinion_retries ?? 2,
    alwaysStop: Object.fromEntries(
      STOP_ITEMS.map((item) => [item, stops[item] ?? true]),
    ) as RepoSettings['alwaysStop'],
    merge: set.merge ?? 'auto',
    mergeWhen: set.merge_when ?? 'awake',
    waitForReviewers: set.wait_for_reviewers ?? true,
    holdLabels: set.hold_labels ?? HOLD_LABELS,
    dependencyUpdates: set.dependency_updates ?? 'minor',
    checkCommand: set.check_command ?? null,
    dailyLimitUsd: set.daily_limit_usd ?? 25,
    jobLimitUsd: set.job_limit_usd ?? 5,
    settleMinutes: set.settle_minutes ?? 10,
    botReviewWaitMinutes: set.bot_review_wait_minutes ?? 30,
    sandbox: set.sandbox ?? true,
  }
}

export const resolveSettings = (
  config: OwnerConfig,
  rules: readonly StandingRule[],
  repoFile: RepoConfig | null,
  repo: string,
): Resolution => {
  const name = repo.toLowerCase()
  const table = (Object.hasOwn(config.repos, name) ? config.repos[name] : undefined) ?? {}
  const own = rules.filter((r) => r.repo.toLowerCase() === name)
  const settings = ownerSettings(table, config.defaults, own)
  return repoFile === null ? { settings, ignored: [] } : tighten(settings, repoFile)
}
