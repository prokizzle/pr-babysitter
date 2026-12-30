import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { globalSettings, parseOwnerConfig, parseRules, resolveSettings } from '../../src/core/settings.js'
import type { OwnerConfig, Situation, StandingRule } from '../../src/core/settings-schema.js'

const WATCHED = ['a/app']

const value = <T>(parsed: { ok: true; value: T } | { ok: false; errors: readonly string[] }): T => {
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'))
  return parsed.value
}
const errors = (parsed: { ok: boolean; errors?: readonly string[] }): string => {
  expect(parsed.ok).toBe(false)
  return (parsed.errors ?? []).join('\n')
}
const owner = (text: string, watched: readonly string[] = WATCHED): OwnerConfig =>
  value(parseOwnerConfig(text, watched))
const resolved = (text: string, rules: readonly StandingRule[] = []) =>
  resolveSettings(owner(text), rules, null, 'a/app').settings

const rule = (over: Partial<StandingRule> = {}): StandingRule => ({
  id: 'r1',
  repo: 'a/app',
  situation: 'semantic_conflict',
  mode: 'ask-me',
  guidance: null,
  date: '2026-12-30',
  question: 'q1',
  ...over,
})

const DEFAULT_MODES: Readonly<Record<Situation, string>> = {
  semantic_conflict: 'second-opinion',
  product_decision: 'second-opinion',
  undiagnosed_ci: 'second-opinion',
  refactor_broke_test: 'second-opinion',
  unreachable_coverage: 'second-opinion',
  question_from_person: 'ask-me',
  major_dependency_update: 'ask-me',
  superseded_pr: 'ask-me',
}
const ASK_FIRST = ['question_from_person', 'major_dependency_update', 'superseded_pr'] as const

describe('defaults', () => {
  test('an empty config gives every built-in value', () => {
    const settings = resolved('')
    expect(settings).toEqual({
      modes: Object.fromEntries(
        Object.entries(DEFAULT_MODES).map(([s, mode]) => [s, { mode, guidance: [], source: 'built-in' }]),
      ),
      secondOpinionRetries: 2,
      alwaysStop: {
        human_hold: true,
        human_changes_requested: true,
        missing_credentials: true,
        irreversible_change: true,
      },
      merge: 'auto',
      mergeWhen: 'awake',
      waitForReviewers: true,
      holdLabels: ['do-not-merge', 'dnm', 'wip', 'work-in-progress', 'hold', 'on-hold', 'blocked'],
      dependencyUpdates: 'minor',
      checkCommand: null,
      dailyLimitUsd: 25,
      jobLimitUsd: 5,
      settleMinutes: 10,
      botReviewWaitMinutes: 30,
      sandbox: true,
    })
  })

  test('an empty config gives the global defaults', () => {
    expect(globalSettings(owner(''))).toEqual({
      jobsTotal: 2,
      jobsPerRepo: 1,
      summaryAt: '09:00',
      worktreesDir: null,
      sandbox: { caches: [], closed: [] },
      agents: [],
      notify: [],
      plugins: [],
    })
  })
})

describe('precedence', () => {
  const levels = {
    rule: 'ask-me',
    repoSituation: 'decide',
    repo: 'ask-me',
    globalSituation: 'decide',
    global: 'ask-me',
  } as const
  type Level = keyof typeof levels
  const configWith = (set: readonly Level[]): string => {
    const has = (level: Level) => set.includes(level)
    return [
      '[autonomy]',
      has('global') ? `on_hard_call = "${levels.global}"` : '',
      '[autonomy.situations]',
      has('globalSituation') ? `semantic_conflict = "${levels.globalSituation}"` : '',
      '[repo."a/app"]',
      has('repo') ? `on_hard_call = "${levels.repo}"` : '',
      '[repo."a/app".situations]',
      has('repoSituation') ? `semantic_conflict = "${levels.repoSituation}"` : '',
    ].join('\n')
  }
  const order: readonly Level[] = ['rule', 'repoSituation', 'repo', 'globalSituation', 'global']
  const names: Readonly<Record<Level, string>> = {
    rule: 'standing rule',
    repoSituation: 'repo situation',
    repo: 'repo',
    globalSituation: 'global situation',
    global: 'global',
  }

  test.each(order.map((winner, i) => [winner, order.slice(i)] as const))(
    '%s wins over every level below it',
    (winner, set) => {
      const rules = set.includes('rule') ? [rule({ mode: levels.rule })] : []
      expect(resolved(configWith(set), rules).modes.semantic_conflict).toEqual({
        mode: levels[winner],
        guidance: [],
        source: names[winner],
      })
    },
  )

  test('with every level removed the built-in default wins', () => {
    expect(resolved(configWith([])).modes.semantic_conflict).toEqual({
      mode: 'second-opinion',
      guidance: [],
      source: 'built-in',
    })
  })

  test('the latest rule for a situation decides, and each rule keeps its guidance', () => {
    const rules = [
      rule({ mode: 'ask-me', guidance: 'keep the old name' }),
      rule({ id: 'r2', mode: 'decide' }),
      rule({ id: 'r3', mode: 'second-opinion', guidance: 'prefer main' }),
      rule({ id: 'r4', repo: 'b/other', mode: 'decide', guidance: 'not here' }),
      rule({ id: 'r5', situation: 'undiagnosed_ci', mode: 'decide', guidance: 'retry' }),
    ]
    expect(resolved('', rules).modes.semantic_conflict).toEqual({
      mode: 'second-opinion',
      guidance: ['keep the old name', 'prefer main'],
      source: 'standing rule',
    })
  })

  test('repo names match without regard to case', () => {
    const config = owner('[repo."A/App"]\nmerge = "never"')
    const rules = [rule({ repo: 'A/APP', mode: 'decide' })]
    const { settings } = resolveSettings(config, rules, null, 'a/App')
    expect(settings.merge).toBe('never')
    expect(settings.modes.semantic_conflict.mode).toBe('decide')
  })

  test.each(['[autonomy]', '[defaults]', '[repo."a/app"]'])(
    'on_hard_call in %s leaves the ask-first situations alone',
    (table) => {
      const { modes } = resolved(`${table}\non_hard_call = "decide"`)
      for (const situation of ASK_FIRST) expect(modes[situation].mode).toBe('ask-me')
      expect(modes.product_decision.mode).toBe('decide')
    },
  )

  test('a global and a repo on_hard_call together still leave them alone', () => {
    const { modes } = resolved('[autonomy]\non_hard_call = "decide"\n[repo."a/app"]\non_hard_call = "decide"')
    for (const situation of ASK_FIRST) expect(modes[situation].mode).toBe('ask-me')
  })

  test.each(ASK_FIRST)('naming %s changes only that one', (named) => {
    for (const table of ['[autonomy.situations]', '[repo."a/app".situations]']) {
      const { modes } = resolved(`${table}\n${named} = "decide"`)
      for (const situation of ASK_FIRST)
        expect(modes[situation].mode).toBe(situation === named ? 'decide' : 'ask-me')
    }
    expect(resolved('', [rule({ situation: named, mode: 'decide' })]).modes[named].mode).toBe('decide')
  })

  test('for other keys the repo beats the defaults, which beat the built-in', () => {
    const settings = resolved(
      [
        '[autonomy]\nsecond_opinion_retries = 4',
        '[always_stop]\nhuman_hold = false\nmissing_credentials = false',
        '[defaults]\nmerge = "never"\ndaily_limit_usd = 9\ncheck_command = "make"\nsandbox = false',
        '[repo."a/app"]\nmerge = "admin"\nmerge_when = "anytime"\nwait_for_reviewers = false',
        'dependency_updates = "all"\njob_limit_usd = 1\nsettle_minutes = 0\nbot_review_wait_minutes = 0',
        '[repo."a/app".always_stop]\nhuman_hold = true\nirreversible_change = false',
      ].join('\n'),
    )
    expect(settings).toMatchObject({
      secondOpinionRetries: 4,
      merge: 'admin',
      mergeWhen: 'anytime',
      waitForReviewers: false,
      dependencyUpdates: 'all',
      checkCommand: 'make',
      dailyLimitUsd: 9,
      jobLimitUsd: 1,
      settleMinutes: 0,
      botReviewWaitMinutes: 0,
      sandbox: false,
      alwaysStop: {
        human_hold: true,
        human_changes_requested: true,
        missing_credentials: false,
        irreversible_change: false,
      },
    })
  })

  test('one repo table does not reach another repo', () => {
    const config = owner('[repo."a/app"]\nmerge = "admin"', ['a/app', 'b/other'])
    expect(resolveSettings(config, [], null, 'b/other').settings.merge).toBe('auto')
    expect(resolveSettings(config, [], null, 'constructor').settings.merge).toBe('auto')
  })
})

describe('owner config errors', () => {
  test.each([
    ['mrege = "auto"', 'mrege'],
    ['[defaults]\nmrege = "auto"', 'mrege'],
    ['[repo."a/app"]\nmerge = "yes"', 'merge'],
    ['[repo."a/app"]\nsandbox = "off"', 'sandbox'],
    ['[repo."a/app"]\ndaily_limit_usd = -1', 'daily_limit_usd'],
    ['[repo."a/app"]\ndaily_limit_usd = inf', 'daily_limit_usd'],
    ['[repo."a/app".situations]\nsemantic_conflicts = "decide"', 'semantic_conflicts'],
    ['[always_stop]\nhuman_holds = false', 'human_holds'],
    ['[autonomy]\nsecond_opinion_retries = 1.5', 'second_opinion_retries'],
    ['[defaults]\nsettle_minutes = -1', 'settle_minutes'],
    ['[jobs]\ntotal = 0', 'total'],
    ['[summary]\nat = "9am"', 'at'],
    ['[[agent]]\nmodels = {}', 'name'],
    ['[[agent]]\nname = "x"\nuse = "sometimes"', 'use'],
    // Only for the owner's whole config: a repo has no say in it.
    ['[repo."a/app"]\nuse = "everything"', 'use'],
    ['[repo."a/app"]\nagent = [{ name = "x", use = "everything" }]', 'agent'],
    ['[[agent]]\nname = "x"\nprices = { cheap = { in = -1, out = 1 } }', 'in'],
    ['[[plugin]]\nname = "x"\ncommand = []', 'command'],
  ])('%j is an error that names %s', (text, key) => {
    expect(errors(parseOwnerConfig(text, WATCHED))).toContain(key)
  })

  test('text that is not TOML is an error with its line', () => {
    expect(errors(parseOwnerConfig('a = 1\nb = ', WATCHED))).toMatch(/line 2/)
  })

  test.each([
    ['[autonomy]\non_hard_call = "decide"\n[defaults]\non_hard_call = "ask-me"', 'on_hard_call'],
    ['[autonomy.situations]\nsuperseded_pr = "decide"\n[defaults.situations]\nsuperseded_pr = "ask-me"', 'superseded_pr'],
    ['[always_stop]\nhuman_hold = false\n[defaults.always_stop]\nhuman_hold = true', 'human_hold'],
  ])('a global key set in two places is refused', (text, key) => {
    expect(errors(parseOwnerConfig(text, WATCHED))).toContain(key)
  })

  test('a short name shared by two watched repos is refused with both full names', () => {
    const message = errors(parseOwnerConfig('[repo."app"]\nmerge = "never"', ['a/app', 'b/app']))
    expect(message).toContain('a/app')
    expect(message).toContain('b/app')
    const config = owner('[repo."a/app"]\nmerge = "never"', ['a/app', 'b/app'])
    expect(resolveSettings(config, [], null, 'a/app').settings.merge).toBe('never')
    expect(resolveSettings(config, [], null, 'b/app').settings.merge).toBe('auto')
  })

  test('a short name that one watched repo has applies to it', () => {
    const config = owner('[repo."App"]\nmerge = "never"')
    expect(resolveSettings(config, [], null, 'a/app').settings.merge).toBe('never')
  })

  test('a table for a repo that is not watched is named, not dropped without a word', () => {
    expect(owner('[repo."aap"]\nmerge = "never"\n[repo."B/Other"]\nmerge = "never"\n[repo."app"]').unwatched).toEqual(['aap', 'B/Other'])
    expect(owner('[repo."A/App"]\nmerge = "never"').unwatched).toEqual([])
    expect(owner('').unwatched).toEqual([])
  })
  test('a table for a repo that is added later applies to it', () =>
    expect(resolveSettings(owner('[repo."b/app"]\nmerge = "never"'), [], null, 'b/app').settings.merge).toBe('never'))
  test.each(['a/b/c', '/app', 'a/', 'a b', ''])('a name that no repo can have, %j, is an error', (name) =>
    expect(errors(parseOwnerConfig(`[repo."${name}"]\nmerge = "never"`, WATCHED))).toContain('owner/name'))

  test('two tables for one repo are refused', () => {
    const text = '[repo."app"]\nmerge = "never"\n[repo."a/app"]\nmerge = "admin"'
    expect(errors(parseOwnerConfig(text, WATCHED))).toContain('a/app')
  })
})

describe('the example and the global tables', () => {
  test("the design's example parses", () => {
    const design = readFileSync(
      new URL('../../docs/superpowers/specs/2026-12-27-unattended-babysitter-design.md', import.meta.url),
      'utf8',
    )
    const example = /```toml\n([\s\S]*?)```/.exec(design)?.[1] ?? ''
    const config = owner(example, ['me/image-pipeline'])
    expect(resolveSettings(config, [], null, 'me/image-pipeline').settings).toMatchObject({
      merge: 'admin',
      checkCommand: 'bun test',
      dailyLimitUsd: 40,
    })
  })

  test('every global table is read', () => {
    const text = `
[jobs]
total = 4
per_repo = 2
[summary]
at = "23:59"
[worktrees]
dir = "/w"
[sandbox]
caches = ["~/.cache/deno"]
closed = ["/keys", "~/.config/acme"]
[[agent]]
name = "one"
models = { cheap = "small", strong = "big" }
prices = { cheap = { in = 1.5, out = 2 } }
[[agent]]
name = "two"
use = "second-opinion"
[[notify]]
plugin = "command"
command = ["say", "hi"]
events = ["pr.merged"]
[[notify]]
plugin = "desktop"
[[plugin]]
name = "other"
command = ["other-plugin"]
`
    expect(globalSettings(owner(text))).toEqual({
      jobsTotal: 4,
      jobsPerRepo: 2,
      summaryAt: '23:59',
      worktreesDir: '/w',
      sandbox: { caches: ['~/.cache/deno'], closed: ['/keys', '~/.config/acme'] },
      agents: [
        { name: 'one', use: null, models: { cheap: 'small', strong: 'big' }, prices: { cheap: { in: 1.5, out: 2 } } },
        { name: 'two', use: 'second-opinion', models: {}, prices: {} },
      ],
      notify: [
        { plugin: 'command', command: ['say', 'hi'], events: ['pr.merged'] },
        { plugin: 'desktop', command: null, events: null },
      ],
      plugins: [{ name: 'other', command: ['other-plugin'] }],
    })
  })
})

describe('standing rules', () => {
  const entry = `[[rule]]
id = "r1"
repo = "a/app"
situation = "superseded_pr"
mode = "decide"
date = "2026-12-30"
question = "q7"
`
  test('are read, with no guidance as null', () => {
    expect(value(parseRules(entry))).toEqual([
      rule({ situation: 'superseded_pr', mode: 'decide', question: 'q7' }),
    ])
    expect(value(parseRules(`${entry}guidance = "g"`))[0]?.guidance).toBe('g')
    expect(value(parseRules(''))).toEqual([])
  })

  test.each([
    [entry.replace('superseded_pr', 'human_hold'), 'situation'],
    [`${entry}irreversible_change = false`, 'irreversible_change'],
    [entry.replace('a/app', 'app'), 'repo'],
    [entry.replace('id = "r1"\n', ''), 'id'],
    [`${entry}${entry}`, 'r1'],
    ['[[rules]]', 'rules'],
    ['[[rule', 'line 1'],
  ])('a bad file %# is an error that names %s', (text, key) => {
    expect(errors(parseRules(text))).toContain(key)
  })
})
