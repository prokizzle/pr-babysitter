#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { homedir } from 'node:os'
import { setTimeout } from 'node:timers/promises'
import { launchctlAt } from '../service/launchd.js'
import { versionOfNode } from '../shared/node-version.js'
import { runCommand } from './program.js'
import { promptOn } from './terminal.js'

// Such as `babysit why app#1 | head`: nobody reads the rest.
process.stdout.on('error', () => process.exit(0))

process.exitCode = await runCommand(process.argv.slice(2), {
  home: homedir(),
  cwd: process.cwd(),
  now: Date.now,
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
  machine: {
    node: process.execPath, nodeVersion: process.versions.node, script: import.meta.filename, path: process.env['PATH'] ?? '',
    versionOf: (node) => versionOfNode(node), uid: process.getuid?.() ?? 0, launchctl: launchctlAt('/bin/launchctl'), wait: (ms) => setTimeout(ms), starters: null,
  },
  prompt: process.stdin.isTTY && process.stdout.isTTY ? promptOn(process.stdin, process.stdout) : null,
})
