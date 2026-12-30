// A person asks to wait for another PR. The wait ends by itself only if it is sure which PR that is, and that nothing else is meant.
import { expect, test } from 'vitest'
import { APP } from '../fakes/engine.js'
import { writer } from '../fakes/facts.js'
import { aStory } from '../fakes/story.js'

const told = async (body: string) => {
  const s = await aStory()
  s.fake.addPr(APP, { number: 12, state: 'merged' })
  // As an agent reads it that looks only for the number.
  s.says(writer('rita'), body, { id: 'issue-1', means: 'hold', waitsForPr: 12 })
  await s.start()
  await s.passes(3)
  return s.happened()
}

test.each([
  'wait until #12 is merged',
  "Don't merge until https://forge.example/a/app/pull/12 is in",
])('the wait is over when that PR has merged: %s', async (body) => expect(await told(body)).toEqual(['merge']))

test.each([
  "don't merge until acme/api#12 is merged",
  "don't merge until https://forge.example/acme/api/pull/12 is merged",
  'wait for #12 and #13',
])('the PR waits on, whatever the agent says: %s', async (body) => expect(await told(body)).toEqual([]))
