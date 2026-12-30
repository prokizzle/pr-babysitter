// Requests to wait that stand on the PR itself, and the edits that end them.
import { describe, expect, test } from 'vitest'
import type { PrFacts } from '../../src/core/facts.js'
import { APP, aWorld } from '../fakes/engine.js'
import { MINUTE, read } from '../fakes/facts.js'

const FREE: Partial<PrFacts> = { title: 'try the new cache', labels: read([]), body: '' }

describe('a green PR with a request to wait', () => {
  test.each<[string, Partial<PrFacts>, string]>([
    ['in its title', { title: '[DO NOT MERGE] try the new cache' }, 'title'],
    ['as a label', { labels: read(['do-not-merge']) }, 'label'],
    ['in its description', { body: 'Do not merge before Friday' }, 'description'],
  ])('%s does not merge until it is gone', async (_, facts, where) => {
    const w = aWorld()
    w.fake.addPr(APP, facts)
    const e = await w.start()
    await w.time.pass(60 * MINUTE)
    expect(w.fake.effects()).toEqual([])
    expect(e.status().repos[0]?.prs).toMatchObject([{ line: expect.stringContaining(`${where}`), stuck: 'person' }])
    w.fake.change(APP, 7, FREE)
    await w.time.pass(15 * MINUTE)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
  })
})
