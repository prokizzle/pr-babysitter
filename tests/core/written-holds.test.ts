// Requests to wait that stand on the PR itself: in its title, its labels and its description.
import { describe, expect, test } from 'vitest'
import type { PrFacts } from '../../src/core/facts.js'
import { mergeGate } from '../../src/core/merge-gate.js'
import { parseRepoConfig } from '../../src/core/repo-config.js'
import { parseOwnerConfig, resolveSettings } from '../../src/core/settings.js'
import { signature } from '../../src/core/skip-gate.js'
import { on } from '../fakes/decide.js'
import { aGateInput, aPr, NOW, read, someSettings, unreadable } from '../fakes/facts.js'

const holdsOn = (facts: Partial<PrFacts>, settings = someSettings()) =>
  mergeGate(aGateInput({ facts: aPr(facts), settings })).map(({ code, waitsFor, detail }) => ({ code, waitsFor, detail }))
const hold = (detail: string) => [{ code: 'hold', waitsFor: 'person', detail }]
const describedAs = (body: string) => holdsOn({ body })
const labelled = (...names: readonly string[]) => holdsOn({ labels: read(names) })

describe('a title', () => {
  test.each([
    '[DO NOT MERGE] try the new cache', 'try the new cache (do not merge)', 'DO-NOT-MERGE: cache', "Don't merge yet: cache", 'Don’t merge: cache',
    'cache [DNM]', 'dnm: cache', 'WIP', 'WIP: cache', '[wip] cache', '🚧 WIP cache',
  ])('asks to wait: %s', (title) => expect(holdsOn({ title })).toEqual(hold(`the title asks to wait: "${title}"`)))
  test.each(['feat: add a button', 'fix: the wip limit of the board', 'wipe the cache', 'merge the caches', 'fix: do not emerge twice', 'dnmap'])(
    'does not: %s', (title) => expect(holdsOn({ title })).toEqual([]))
})

describe('labels', () => {
  test.each(['do-not-merge', 'Do Not Merge', 'do_not_merge', '🚫 do not merge', 'DNM', 'WIP', 'work in progress', 'hold', 'On Hold', 'blocked'])(
    'ask to wait: %s', (name) => expect(labelled('bug', name)).toEqual(hold(`the label "${name}" asks to wait`)))
  test('do not if they are others', () => expect(labelled('bug', 'unblocked', 'household', '🚀', '')).toEqual([]))
  test('that could not be read stop the merge', () =>
    expect(holdsOn({ labels: unreadable() })).toMatchObject([{ code: 'unreadable', detail: expect.stringContaining('could not read the labels') }]))
})

describe('a line of the description', () => {
  test.each([
    'Do not merge', 'do not merge before Friday', "Don't merge this", 'Don’t merge this', 'dont merge', 'DNM', '**Do not merge** yet', 'Do **not** merge yet',
    '> Do not merge', '- Do not merge', '- [x] Do not merge', '* [X] DNM', '+ [x] **Do not merge**', '> - [x] Do not merge', '1. Do not merge', '12) Do not merge',
    '1. [x] Do not merge', '⚠️ DO NOT MERGE ⚠️', '## DO NOT MERGE', '  Do  not\tmerge',
  ])('asks to wait: %s', (line) =>
    expect(describedAs(`Adds a cache.\r\n\r\n${line}\r\nMore.`)).toEqual(hold(`the description asks to wait: "${line.replace(/\s+/g, ' ').trim()}"`)))
  test.each([
    'We do not merge the lists here', 'Do not emerge', 'WIP', '<!-- Do not merge without a review -->', '<!--\nDo not merge without a review\n-->',
    '<!-- a -->text<!--\nDNM\n-->', '', 'dnmap', '- [ ] Do not merge', '* [ ] DNM', '> - [ ] **Do not merge**', '1. [ ] Do not merge', '2 do not merge',
    '- [x] Tests\n- [ ] Do not merge\n- [ ] DNM', 'x. Do not merge',
  ])('does not: %j', (body) => expect(describedAs(body)).toEqual([]))
  test('counts beside a comment and after one without an end, and is quoted only in part', () => {
    for (const body of ['<!-- a template -->\nDo not merge', '<!-- a --> Do not merge <!-- b -->', 'text <!--\nDo not merge'])
      expect(describedAs(body)).toHaveLength(1)
    const [found] = describedAs(`Do not merge ${'x'.repeat(5000)}`)
    expect(found?.detail.length).toBeLessThan(300)
  })
  test('is found below an empty box', () =>
    expect(describedAs('- [ ] Do not merge\n- [x] DNM')).toEqual(hold('the description asks to wait: "- [x] DNM"')))
  // It has the release notes of others.
  test('does not count in a dependency update, where a title and a label still do', () => {
    const update = { body: 'Do not merge', dependencyUpdate: read({ changes: [] }) }
    expect(holdsOn(update).filter((f) => f.code === 'hold')).toEqual([])
    const all = holdsOn({ ...update, title: 'DNM: x', labels: read(['hold']) }).filter((f) => f.code === 'hold')
    expect(all.map((f) => f.detail)).toEqual(['the title asks to wait: "DNM: x"', 'the label "hold" asks to wait'])
    expect(holdsOn({ ...update, dependencyUpdate: unreadable() }).filter((f) => f.code === 'hold')).toHaveLength(1)
  })
  test('is found in no time, whatever a stranger writes', () => {
    for (const part of ['<!--', '-->', '*', ' ', 'do not ', '\n', '<!-- -->', '🚧', '[', '[ ]', '[x]', '1.', '- [x] ']) {
      const started = performance.now()
      expect(describedAs(part.repeat(65_536 / part.length))).toEqual([])
      expect(performance.now() - started).toBeLessThan(500)
    }
  })
})

test('it waits for a person, and the stop can be turned off like the one for comments', () => {
  const facts = { title: 'WIP: x', labels: read(['hold']), body: 'DNM' }
  expect(on({ facts })).toMatchObject({ row: 19, by: 'person', action: { type: 'none' } })
  expect(holdsOn(facts)).toHaveLength(3)
  const settings = someSettings()
  expect(holdsOn(facts, { ...settings, alwaysStop: { ...settings.alwaysStop, human_hold: false } })).toEqual([])
})
test('auto-merge is turned off for it, whoever turned it on', () => {
  const autoMerge = { at: NOW, by: { login: 'olga', kind: 'person', canWrite: true } } as const
  expect(on({ facts: { armed: true, autoMerge, labels: read(['hold']) } })).toMatchObject({ row: 3, action: { action: { type: 'disarm' } } })
})

describe('the signature', () => {
  const of = (facts: Partial<PrFacts>) => signature(aPr(facts))
  test('changes with the title and the labels, but not with their order', () => {
    const all = [of({}), of({ title: 'WIP' }), of({ labels: read(['a', 'b']) }), of({ labels: unreadable() })]
    expect(new Set(all).size).toBe(4)
    expect(of({ labels: read(['b', 'a']) })).toBe(all[2])
  })
  test('does not hold the words, which are of anybody', () => expect(of({ title: 'secret words' })).not.toContain('secret'))
})

describe('hold_labels', () => {
  const resolved = (owner: string, file = '') => {
    const config = parseOwnerConfig(owner, ['a/app'])
    const repo = parseRepoConfig(file)
    if (!config.ok || !repo.ok) throw new Error('not valid')
    return resolveSettings(config.value, [], repo.value, 'a/app')
  }
  test('the owner chooses them, for all repos and for one', () => {
    expect(resolved('[defaults]\nhold_labels = ["later"]').settings.holdLabels).toEqual(['later'])
    expect(resolved('[defaults]\nhold_labels = ["later"]\n[repo."app"]\nhold_labels = []').settings.holdLabels).toEqual([])
    const settings = resolved('[defaults]\nhold_labels = ["Later!", "🚧"]').settings
    expect(holdsOn({ labels: read(['later', 'hold']) }, settings)).toHaveLength(1)
    expect(holdsOn({ labels: read(['🚧', '🚀']) }, settings)).toEqual(hold('the label "🚧" asks to wait'))
  })
  test('a repo file can only add some', () => {
    const { settings, ignored } = resolved('[defaults]\nhold_labels = ["later"]', 'hold_labels = ["freeze", "later"]')
    expect(settings.holdLabels).toEqual(['later', 'freeze'])
    expect(ignored).toEqual([])
    expect(resolved('[defaults]\nhold_labels = ["later"]', 'hold_labels = []').settings.holdLabels).toEqual(['later'])
  })
})
