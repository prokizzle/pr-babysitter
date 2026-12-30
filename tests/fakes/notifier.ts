// A notifier that shows nothing, and remembers what it was told.
import type { Notice } from '../../src/core/ports.js'
import type { StartNotifier } from '../../src/daemon/notifiers.js'
import { PluginError } from '../../src/daemon/plugin-host.js'

export interface Shown extends Notice {
  readonly plugin: string
}

export const fakeNotifier = () => {
  let shown: readonly Shown[] = []
  let started: readonly string[] = []
  let stopped: readonly string[] = []
  let before: (notice: Shown) => void | Promise<void> = () => {}
  const start: StartNotifier = ({ plugin }) => {
    started = [...started, plugin]
    let end = (_: Error) => {}
    const ending = new Promise<never>((_, reject) => { end = reject })
    ending.catch(() => {})
    return {
      name: plugin, state: 'up', hello: null,
      call: async (method, params) => {
        if (method === 'check') return { ok: true, problems: [] }
        const notice = { plugin, ...(params as Notice) }
        await Promise.race([before(notice), ending])
        shown = [...shown, notice]
        return {}
      },
      stop: async () => {
        stopped = [...stopped, plugin]
        end(new PluginError('stopped', `${plugin}: it was stopped`))
      },
    }
  }
  return {
    start,
    shown: () => shown,
    events: () => shown.map((n) => n.event),
    started: () => started,
    stopped: () => stopped,
    // Runs before a notice is shown. If it throws, the notice is not shown.
    beforeShown: (f: typeof before) => { before = f },
  }
}
export type FakeNotifier = ReturnType<typeof fakeNotifier>
