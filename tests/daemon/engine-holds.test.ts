// Requests to wait that stand on the PR itself, and the edits that end them.
import { describe, expect, test } from 'vitest'
import type { PrFacts } from '../../src/core/facts.js'
import { APP, aWorld } from '../fakes/engine.js'
import { aComment, MINUTE, NOW, read, writer } from '../fakes/facts.js'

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

test("one that the owner writes into an old reply of babysit stops the merge, although the hidden mark stays", async () => {
  const w = aWorld()
  const posted = new Date(NOW - 60 * MINUTE).toISOString()
  const reply = aComment({ author: writer('owner'), markerId: 'reply-1', body: 'Fixed.', at: NOW - 60 * MINUTE, version: posted })
  w.fake.addPr(APP, { comments: read([reply]), pending: 1 })
  w.journal.update(APP, 7, { ours: new Set(['reply-1']) })
  const e = await w.start()
  expect(e.status().repos[0]?.prs).toMatchObject([{ line: expect.stringContaining('waits for checks') }])
  const edited = { ...reply, body: 'Do not merge this yet', version: new Date(NOW - 30 * MINUTE).toISOString() }
  w.fake.change(APP, 7, { comments: read([edited]), pending: 0 })
  await w.time.pass(15 * MINUTE)
  expect(w.fake.effects()).toEqual([])
})
