#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { homedir } from 'node:os'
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
  prompt: process.stdin.isTTY && process.stdout.isTTY ? promptOn(process.stdin, process.stdout) : null,
})
