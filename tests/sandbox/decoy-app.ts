import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'

// A background app whose only act is to create `touches`.
export const createDecoyApp = (folder: string, touches: string): string => {
  const app = join(folder, 'BabysitDecoy.app')
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true })
  writeFileSync(
    join(app, 'Contents/Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>decoy</string>
<key>CFBundleIdentifier</key><string>invalid.babysit.decoy</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSBackgroundOnly</key><true/>
</dict></plist>
`,
  )
  writeFileSync(join(app, 'Contents/MacOS/decoy'), `#!/bin/sh\n/usr/bin/touch '${touches}'\n`, {
    mode: 0o755,
  })
  return app
}

// Opening an app records it with launch services; this takes the record out again.
export const forgetDecoyApp = (app: string): void => {
  spawnSync(LSREGISTER, ['-u', app], { stdio: 'ignore' })
}
