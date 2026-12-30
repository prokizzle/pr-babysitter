import { describe, expect, test } from 'vitest'
import { dependencyLevel } from '../../../src/core/dependencies.js'
import { readChanges } from '../../../src/plugins/github/dependency-bots.js'
import { fakeGitHub, fixture, permission, type Json } from '../../fakes/github.js'

const BODIES: Readonly<Record<string, string>> = fixture('dependency-updates')
const DEPENDABOT = { __typename: 'Bot', login: 'dependabot', databaseId: 49699333 }
const RENOVATE = { __typename: 'Bot', login: 'renovate', databaseId: 29139614 }

const update = async (over: Json) => {
  const gh = fakeGitHub()
  gh.pr({ author: DEPENDABOT, title: 'Bump selector', body: BODIES['renovateSingle'], ...over })
  gh.answer(permission('dependabot%5Bbot%5D'), { status: 404, error: 'Not Found' })
  return gh.facts()
}

describe('whose PR it is', () => {
  test('of either bot', async () => {
    const changes = [{ name: 'selector', from: '7.1.7', to: '7.1.8' }]
    expect((await update({})).dependencyUpdate).toEqual({ ok: true, value: { changes } })
    expect((await update({ author: RENOVATE })).dependencyUpdate).toEqual({ ok: true, value: { changes } })
  })
  test.each<[string, Json]>([
    ['a person with a similar name', { author: { __typename: 'User', login: 'dependabot-fan' } }],
    ['a person with the same name', { author: { __typename: 'User', login: 'dependabot' } }],
    ['another bot with the same name', { author: { ...DEPENDABOT, databaseId: 5 } }],
    ['another bot', { author: { __typename: 'Bot', login: 'releaser', databaseId: 6 } }],
    ['nobody', { author: null }],
    ['the bot, from a fork', { isCrossRepository: true }],
  ])('%s: it is no dependency update', async (_, over) =>
    expect((await update(over)).dependencyUpdate).toEqual({ ok: true, value: null }))
  test('one that cannot be read counts as major', async () => {
    const facts = await update({ body: 'nothing here' })
    expect(facts.dependencyUpdate).toEqual({ ok: true, value: { changes: [] } })
    expect(dependencyLevel({ ...facts, pushes: { ok: true, value: [] } }, new Set())).toBe('major')
  })
})

describe('what changes', () => {
  test('dependabot, one package. Its release notes are text of strangers and are not read', () =>
    expect(readChanges('Bump left-pad from 7.5.24 to 8.2.2', BODIES['dependabotSingle'] ?? '')).toEqual([
      { name: 'left-pad', from: '7.5.24', to: '8.2.2' },
    ]))
  test('dependabot, a group', () =>
    expect(readChanges('Bump the npm_and_yarn group with 3 updates', BODIES['dependabotGroup'] ?? '')).toEqual([
      { name: 'json-stream', from: '1.9.1', to: '3.7.0' },
      { name: 'bundler', from: '8.3.0', to: '8.3.3' },
      { name: '@octo/uri', from: '3.1.5', to: '3.1.9' },
    ]))
  test('renovate, one package', () =>
    expect(readChanges('Update selector', BODIES['renovateSingle'] ?? '')).toEqual([{ name: 'selector', from: '7.1.7', to: '7.1.8' }]))
  test('renovate, a group. A caret or tilde stands for its lowest version', () =>
    expect(readChanges('Update all', BODIES['renovateGroup'] ?? '')).toEqual([
      { name: '@octo/prompts', from: '1.9.0', to: '1.9.1' },
      { name: 'node', from: '24', to: '26' },
    ]))
  test('the same package twice with other versions is two changes', () =>
    expect(readChanges('t', 'Updates `a` from 1.0.0 to 1.1.0\nUpdates `a` from 1.0.0 to 2.0.0\nUpdates `a` from 1.0.0 to 1.1.0')).toHaveLength(2))
  test.each<[string, string, string]>([
    ['fewer than the title says', 'Bump the ci group with 2 updates', 'Updates `a` from 1.0.0 to 1.1.0'],
    ['a named package without versions', 'Bump a and b', 'Bumps [a](https://a.example) and [b](https://b.example).\nUpdates `a` from 1.0.0 to 1.1.0'],
    ['new requirements', 'Update a', 'Updates the requirements on [a](https://a.example) to permit the latest version.'],
    ['a row without an arrow', 'Lock files', '| Update | Change |\n|---|---|\n| lockFileMaintenance | All locks refreshed |'],
    ['a row without its change', 'x', '| Package | From | To |\n|---|---|---|\n| [a](https://a.example) | `1.0.0` |'],
  ])('%s: one change is unread', (_, title, body) =>
    expect(readChanges(title, body)).toContainEqual(expect.objectContaining({ to: null })))
  test('other ranges stay as they are, so the core cannot read them', () =>
    expect(readChanges('t', '| Package | Change |\n|---|---|\n| a | `>=1.0.0` → `>=1.2.0` |')).toEqual([{ name: 'a', from: '>=1.0.0', to: '>=1.2.0' }]))
  test('a long body without an end takes no time', () => {
    const start = performance.now()
    readChanges('t', '<details>'.repeat(50_000) + '| '.repeat(50_000))
    expect(performance.now() - start).toBeLessThan(1000)
  })
})
