// One notification on the desktop during the install. macOS can hide them all, and tells no program that it does.
import { parseConfig, readTexts } from './config-files.js'
import { reasonOf } from './context.js'
import { DESKTOP, startNotifier, targetsOf, type StartNotifier } from './notifiers.js'
import { logSafe } from './plugin-calls.js'
import { notifierClient } from './plugin-clients.js'

const TEXT = { title: 'babysit is installed', body: 'Its questions and problems are shown here.' }
const SENT = 'You should see a notification now. If not, allow it in System Settings, Notifications, Script Editor.'

/** What to tell the owner about it. null: the owner uses other notifiers. Never rejects. `start` null: the real one. */
export const sendTestNotice = async (configFolder: string, start: StartNotifier | null): Promise<string | null> => {
  const texts = readTexts(configFolder)
  const parsed = texts.ok ? parseConfig(texts.value) : texts
  // A program that starts with an error in the config uses the desktop, as with no config.
  const target = targetsOf(parsed.ok ? parsed.value.owner.global : { notify: [], plugins: [] }).find((t) => t.plugin === DESKTOP)
  if (target === undefined) return null
  const handle = (start ?? startNotifier)(target, () => {})
  try {
    await notifierClient(handle).notify({ event: 'install.test', ...TEXT, data: null })
    return SENT
  } catch (error) {
    return `The test notification could not be sent: ${logSafe(reasonOf(error)).replace(/[.\s]+$/, '')}. See what is wrong with: babysit doctor`
  } finally {
    await handle.stop()
  }
}
