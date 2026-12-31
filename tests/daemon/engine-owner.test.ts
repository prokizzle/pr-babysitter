// Which PRs count as those that need the owner.
import { expect, test } from 'vitest'
import { APP, aWorld } from '../fakes/engine.js'
import { MINUTE, read } from '../fakes/facts.js'

test('with `merge = "never"`, each finished PR needs the owner, also one with a change that cannot be undone', async () => {
  const w = aWorld('[defaults]\nmerge = "never"\n')
  const files = read([{ path: 'migrations/1.sql', status: 'added', patch: '@@ -0,0 +1 @@\n+DROP TABLE users;' }])
  w.fake.addPr(APP)
  w.fake.addPr(APP, { number: 8, files })
  const e = await w.start()
  await w.time.pass(MINUTE)
  expect(e.status().repos[0]).toMatchObject({
    needYou: 2,
    prs: [
      { line: 'green, waits for the owner to merge it', stuck: 'person' },
      { line: 'green, waits for the owner to merge it: a change in it cannot be undone', stuck: 'person' },
    ],
  })
})
