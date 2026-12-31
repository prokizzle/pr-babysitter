// What every notifier plugin must do. A plugin's test calls `notifierContract` with a way to start the plugin, and
// with a way to see what it showed, because only the plugin's own test knows where that goes.
import { describe, expect, test, vi } from 'vitest'
import type { Notice } from '../../src/core/ports.js'
import { notifierClient } from '../../src/daemon/plugin-clients.js'
import type { PluginHandle } from '../../src/daemon/plugin-host.js'
import { isUp } from '../fakes/plugin-host.js'

export interface NotifierWorld {
  readonly start: () => PluginHandle
  // The titles and bodies, in order.
  readonly shown: () => readonly Pick<Notice, 'title' | 'body'>[]
  // From now on, showing a notice fails.
  readonly breakIt: () => void
}

export const aNotice = (over: Partial<Notice> = {}): Notice =>
  ({ event: 'question.asked', title: 'a/app#7 needs your answer', body: 'Keep both?', data: { repo: 'a/app', pr: 7 }, ...over })

export const notifierContract = (world: () => NotifierWorld): void => {
  describe('the contract of a notifier', () => {
    test('says that it is a notifier, and that its setup is fine', async () => {
      const handle = world().start()
      await isUp(handle)
      expect(handle.hello?.kind).toBe('notifier')
      expect(await notifierClient(handle).check({})).toEqual({ ok: true, problems: [] })
    })
    test.each([
      ['plain text', 'a title', 'a body'],
      ['quotes and script', '" & (do shell script "touch /tmp/x") & "', `'; $(touch /tmp/x) \`x\` \\" end run`],
      ['a title that looks like an option', '-e', '--help'],
      ['several lines and other letters', 'Zusammenfassung für heute', 'one\ntwo ✓'],
    ])('shows %s exactly as it is, once', async (_, title, body) => {
      const w = world()
      expect(await notifierClient(w.start()).notify(aNotice({ title, body }))).toEqual({})
      expect(w.shown()).toMatchObject([{ title, body }])
    })
    test('reports a failure, and lives on', async () => {
      const w = world()
      const handle = w.start()
      w.breakIt()
      await expect(notifierClient(handle).notify(aNotice())).rejects.toThrow('fake')
      expect(handle.state).toBe('up')
    })
    test('ends when it is stopped', async () => {
      const handle = world().start()
      await isUp(handle)
      await handle.stop()
      await vi.waitFor(() => expect(handle.state).toBe('down'))
    })
  })
}
