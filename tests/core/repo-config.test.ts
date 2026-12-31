import * as fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { isStricterOrSame, parseRepoConfig, STRICTNESS } from '../../src/core/repo-config.js'
import { parseOwnerConfig, resolveSettings } from '../../src/core/settings.js'
import {
  MODES,
  SITUATIONS,
  STOP_ITEMS,
  type OwnerConfig,
  type RepoConfig,
  type RepoSettings,
  type StandingRule,
} from '../../src/core/settings-schema.js'

const owner = (text: string): OwnerConfig => {
  const parsed = parseOwnerConfig(text, ['a/app'])
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'))
  return parsed.value
}
const repoFile = (text: string): RepoConfig => {
  const parsed = parseRepoConfig(text)
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'))
  return parsed.value
}
const apply = (ownerText: string, fileText: string) =>
  resolveSettings(owner(ownerText), [], repoFile(fileText), 'a/app')

type Case = readonly [key: string, strict: string, loose: string, read: (s: RepoSettings) => unknown]

const set = (key: string, v: string) => `${key} = ${v}`
const ordered: readonly Case[] = [
  ['merge', '"never"', '"auto"', (s) => s.merge],
  ['merge', '"auto"', '"admin"', (s) => s.merge],
  ['merge_when', '"awake"', '"anytime"', (s) => s.mergeWhen],
  ['dependency_updates', '"approve"', '"minor"', (s) => s.dependencyUpdates],
  ['dependency_updates', '"minor"', '"all"', (s) => s.dependencyUpdates],
  ['second_opinion_retries', '1', '3', (s) => s.secondOpinionRetries],
  ['daily_limit_usd', '10', '30', (s) => s.dailyLimitUsd],
  ['job_limit_usd', '2', '9', (s) => s.jobLimitUsd],
  ['settle_minutes', '20', '5', (s) => s.settleMinutes],
  ['bot_review_wait_minutes', '60', '1', (s) => s.botReviewWaitMinutes],
  ['wait_for_reviewers', 'true', 'false', (s) => s.waitForReviewers],
  ['sandbox', 'true', 'false', (s) => s.sandbox],
]
const unquoted = (v: string): unknown => JSON.parse(v)

describe('a repo file', () => {
  test.each(ordered)('may tighten %s to %s', (key, strict, loose, read) => {
    const { settings, ignored } = apply(`[repo."a/app"]\n${set(key, loose)}`, set(key, strict))
    expect(read(settings)).toBe(unquoted(strict))
    expect(ignored).toEqual([])
  })

  test.each(ordered)('may not loosen %s from %s to %s', (key, strict, loose, read) => {
    const { settings, ignored } = apply(`[repo."a/app"]\n${set(key, strict)}`, set(key, loose))
    expect(read(settings)).toBe(unquoted(strict))
    expect(ignored).toEqual([{ key, reason: expect.stringContaining('looser') }])
  })

  test.each(ordered)('may repeat the value of %s', (key, strict) => {
    expect(apply(`[repo."a/app"]\n${set(key, strict)}`, set(key, strict)).ignored).toEqual([])
  })

  test('orders modes decide, second-opinion, ask-me', () => {
    for (const [from, to] of [['decide', 'second-opinion'], ['second-opinion', 'ask-me']] as const) {
      const ownerText = `[autonomy.situations]\nsemantic_conflict = "${from}"`
      const tighter = apply(ownerText, `[situations]\nsemantic_conflict = "${to}"`)
      expect(tighter.settings.modes.semantic_conflict).toEqual({ mode: to, guidance: [], source: 'repo file' })
      expect(tighter.ignored).toEqual([])
      const looser = apply(
        `[autonomy.situations]\nsemantic_conflict = "${to}"`,
        `[situations]\nsemantic_conflict = "${from}"`,
      )
      expect(looser.settings.modes.semantic_conflict.mode).toBe(to)
      expect(looser.ignored).toEqual([
        { key: 'situations.semantic_conflict', reason: expect.stringContaining('looser') },
      ])
    }
  })

  test('on_hard_call tightens every situation below it, keeping rule guidance', () => {
    const rule: StandingRule = {
      id: 'r1',
      repo: 'a/app',
      situation: 'semantic_conflict',
      mode: 'decide',
      guidance: 'g',
      date: '2026-12-30',
      question: 'q',
    }
    const { settings, ignored } = resolveSettings(
      owner('[autonomy.situations]\nmajor_dependency_update = "decide"'),
      [rule],
      repoFile('on_hard_call = "ask-me"'),
      'a/app',
    )
    for (const situation of SITUATIONS) expect(settings.modes[situation].mode).toBe('ask-me')
    expect(settings.modes.semantic_conflict.guidance).toEqual(['g'])
    expect(ignored).toEqual([])
  })

  test('a looser on_hard_call is reported once', () => {
    const { settings, ignored } = apply('', 'on_hard_call = "decide"')
    expect(settings).toEqual(resolveSettings(owner(''), [], null, 'a/app').settings)
    expect(ignored).toEqual([{ key: 'on_hard_call', reason: expect.stringContaining('looser') }])
  })

  test('a general mode that matches the ordinary situations is not reported for the ask-first ones', () => {
    expect(apply('', 'on_hard_call = "second-opinion"').ignored).toEqual([])
  })

  test("a situation in the file beats the file's on_hard_call", () => {
    const { settings } = apply('', 'on_hard_call = "ask-me"\n[situations]\nproduct_decision = "second-opinion"')
    expect(settings.modes.product_decision.mode).toBe('second-opinion')
    expect(settings.modes.undiagnosed_ci.mode).toBe('ask-me')
  })

  test('turns always-stop items on, never off', () => {
    const on = apply('[always_stop]\nhuman_hold = false', '[always_stop]\nhuman_hold = true')
    expect(on.settings.alwaysStop.human_hold).toBe(true)
    expect(on.ignored).toEqual([])
    const off = apply('', '[always_stop]\nirreversible_change = false')
    expect(off.settings.alwaysStop.irreversible_change).toBe(true)
    expect(off.ignored).toEqual([
      { key: 'always_stop.irreversible_change', reason: expect.stringContaining('looser') },
    ])
  })

  test.each(['', '[repo."a/app"]\ncheck_command = "rm -rf /"'])(
    'can never set a command, even the same one',
    (ownerText) => {
      const { settings, ignored } = apply(ownerText, 'check_command = "rm -rf /"')
      expect(settings.checkCommand).toBe(ownerText === '' ? null : 'rm -rf /')
      expect(ignored).toEqual([{ key: 'check_command', reason: expect.stringContaining('command') }])
    },
  )

  test.each([
    ['mrege = "auto"', 'mrege'],
    ['merge = 1', 'merge'],
    ['daily_limit_usd = -1', 'daily_limit_usd'],
    ['[repo."a/app"]\nmerge = "never"', 'repo'],
    ['merge = ', 'line 1'],
  ])('%j is an error that names %s', (text, key) => {
    const parsed = parseRepoConfig(text)
    expect(parsed.ok ? '' : parsed.errors.join('\n')).toContain(key)
  })

  test('changes none of its inputs', () => {
    const config = owner('[repo."a/app"]\nmerge = "admin"')
    const file = repoFile('merge = "never"\n[situations]\nsemantic_conflict = "ask-me"')
    const before = JSON.stringify([config, file])
    resolveSettings(config, [], file, 'a/app')
    expect(JSON.stringify([config, file])).toBe(before)
  })
})

const isAtLeastAsStrict = (a: RepoSettings, b: RepoSettings): boolean =>
  SITUATIONS.every((s) => isStricterOrSame(STRICTNESS.mode, a.modes[s].mode, b.modes[s].mode)) &&
  STOP_ITEMS.every((i) => isStricterOrSame(STRICTNESS.flag, a.alwaysStop[i], b.alwaysStop[i])) &&
  isStricterOrSame(STRICTNESS.merge, a.merge, b.merge) &&
  isStricterOrSame(STRICTNESS.mergeWhen, a.mergeWhen, b.mergeWhen) &&
  isStricterOrSame(STRICTNESS.dependencyUpdates, a.dependencyUpdates, b.dependencyUpdates) &&
  isStricterOrSame(STRICTNESS.flag, a.waitForReviewers, b.waitForReviewers) &&
  isStricterOrSame(STRICTNESS.flag, a.sandbox, b.sandbox) &&
  isStricterOrSame(STRICTNESS.secondOpinionRetries, a.secondOpinionRetries, b.secondOpinionRetries) &&
  isStricterOrSame(STRICTNESS.dailyLimitUsd, a.dailyLimitUsd, b.dailyLimitUsd) &&
  isStricterOrSame(STRICTNESS.jobLimitUsd, a.jobLimitUsd, b.jobLimitUsd) &&
  isStricterOrSame(STRICTNESS.settleMinutes, a.settleMinutes, b.settleMinutes) &&
  isStricterOrSame(STRICTNESS.botReviewWaitMinutes, a.botReviewWaitMinutes, b.botReviewWaitMinutes) &&
  b.holdLabels.every((l) => a.holdLabels.includes(l)) &&
  a.checkCommand === b.checkCommand

const mode = fc.constantFrom(...MODES)
const amount = fc.integer({ min: 0, max: 100 })
const situations = fc.record(
  Object.fromEntries(SITUATIONS.map((s) => [s, mode])) as Record<(typeof SITUATIONS)[number], typeof mode>,
  { requiredKeys: [] },
)
const stops = fc.record(
  Object.fromEntries(STOP_ITEMS.map((i) => [i, fc.boolean()])) as Record<
    (typeof STOP_ITEMS)[number],
    fc.Arbitrary<boolean>
  >,
  { requiredKeys: [] },
)
const repoConfig: fc.Arbitrary<RepoConfig> = fc.record(
  {
    on_hard_call: mode,
    second_opinion_retries: amount,
    situations,
    always_stop: stops,
    merge: fc.constantFrom('auto', 'admin', 'never'),
    merge_when: fc.constantFrom('awake', 'anytime'),
    wait_for_reviewers: fc.boolean(),
    hold_labels: fc.uniqueArray(fc.constantFrom('hold', 'later', 'freeze')),
    dependency_updates: fc.constantFrom('minor', 'all', 'approve'),
    check_command: fc.constantFrom('make', 'bun test'),
    daily_limit_usd: amount,
    job_limit_usd: amount,
    settle_minutes: amount,
    bot_review_wait_minutes: amount,
    sandbox: fc.boolean(),
  },
  { requiredKeys: [] },
)
const ownerConfig: fc.Arbitrary<OwnerConfig> = fc
  .record({ defaults: repoConfig, table: repoConfig })
  .map(({ defaults, table }) => ({ ...owner(''), defaults, repos: { 'a/app': table } }))
const rules: fc.Arbitrary<readonly StandingRule[]> = fc.array(
  fc.record({
    id: fc.string(),
    repo: fc.constantFrom('a/app', 'b/other'),
    situation: fc.constantFrom(...SITUATIONS),
    mode,
    guidance: fc.option(fc.string()),
    date: fc.constant('2026-12-30'),
    question: fc.string(),
  }),
  { maxLength: 4 },
)

describe('the stricter-only rule', () => {
  test('no repo file loosens anything', async () => {
    await fc.assert(
      fc.property(ownerConfig, rules, repoConfig, (c, r, f) =>
        isAtLeastAsStrict(
          resolveSettings(c, r, f, 'a/app').settings,
          resolveSettings(c, r, null, 'a/app').settings,
        ),
      ),
      { numRuns: 1000 },
    )
  })

  test('the property would catch a looser result', () => {
    const base = resolveSettings(owner(''), [], null, 'a/app').settings
    expect(isAtLeastAsStrict({ ...base, merge: 'admin' }, base)).toBe(false)
    expect(isAtLeastAsStrict({ ...base, dailyLimitUsd: 26 }, base)).toBe(false)
    expect(isAtLeastAsStrict({ ...base, settleMinutes: 9 }, base)).toBe(false)
    expect(isAtLeastAsStrict({ ...base, sandbox: false }, base)).toBe(false)
    expect(isAtLeastAsStrict({ ...base, holdLabels: ['hold'] }, base)).toBe(false)
  })
})

// Which agent sees the owner's Mac is for the owner alone.
test.each(['use = "everything"', '[[agent]]\nname = "x"\nuse = "everything"'])('a repo file that sets what an agent is used for is refused: %j', (text) =>
  expect(parseRepoConfig(text)).toMatchObject({ ok: false }))
