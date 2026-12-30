// The folders that the owner opens or closes for code of a PR.
import { describe, expect, test } from 'vitest'
import { parseRepoConfig } from '../../src/core/repo-config.js'
import { parseOwnerConfig } from '../../src/core/settings.js'

describe.each(['caches', 'closed'])('%s', (key) => {
  test.each(['~/.cache/deno', '/Volumes/disk/Library/Application Support/x'])('takes %s', (path) =>
    expect(parseOwnerConfig(`[sandbox]\n${key} = ["${path}"]\n`, [])).toMatchObject({ ok: true }))
  // An agent would refuse such a path, or open or close something else.
  test.each(['', '~', '/', '~/', '.cache/deno', '~other/x', '~/a/../.ssh', '~/a/./b', '~/a/..', '~/a//b', '~/*', '~/a(b)', '~/a[b]', '~/a{b}', '~/a!', '~/a?', '~/a\\\\b', '~/a\\n'])('refuses %j, and says what it expects', (path) =>
    expect(parseOwnerConfig(`[sandbox]\n${key} = ["${path}"]\n`, [])).toMatchObject({ ok: false, errors: [expect.stringMatching(new RegExp(`^sandbox\\.${key}\\.0: .*~/`))] }))
  test('is for the owner only: a repo cannot set it', () =>
    expect(parseRepoConfig(`[sandbox]\n${key} = ["~/.cache/deno"]\n`)).toMatchObject({ ok: false }))
})
