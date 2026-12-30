// The small script that the login service starts. A Node of one version is removed by an update of the tools, but /bin/sh
// is always there. So the script looks for a Node, and tells the owner if there is none.
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { NODE_MAJOR } from '../shared/node-version.js'

export const SHELL = '/bin/sh'
export const OSASCRIPT = '/usr/bin/osascript'

const OWNER_ONLY_FOLDER = 0o700
const OWNER_ONLY = 0o600
const NODE_FLAG = '--disable-warning=ExperimentalWarning'

// All paths come as arguments, so nothing in them can become script. launchd starts it again and again after a failure,
// so the day of the last notice is noted before the notice is shown.
export const LAUNCHER = `# Starts babysit for its login service. Written by: babysit install
# Arguments: the Node of the install, the program, the folder of its log, and osascript.
node=$1 script=$2 logs=$3 osascript=$4
noted="\${0%/*}/launch-notice"
set -f

is_good() {
  [ -f "$1" ] && [ -x "$1" ] || return 1
  case "$("$1" --version 2>/dev/null)" in v${NODE_MAJOR}.*) return 0 ;; esac
  return 1
}

fail() {
  today=$(/bin/date +%F)
  if [ "$(/bin/cat "$noted" 2>/dev/null)" != "$today" ] && echo "$today" 2>/dev/null > "$noted"; then
    "$osascript" -e "display notification \\"$1\\" with title \\"babysit cannot start\\""
  fi
  exit 1
}

[ -f "$script" ] || fail "It is not where it was, so no pull request is handled. Go to its folder, and run there: babysit install"
if ! is_good "$node"; then
  node=
  IFS=:
  for folder in $PATH; do
    if is_good "$folder/node"; then node=$folder/node; break; fi
  done
  unset IFS
fi
[ -n "$node" ] || fail "There is no Node ${NODE_MAJOR} any more, so no pull request is handled. Install Node ${NODE_MAJOR}. Then run with it: babysit install"
exec "$node" ${NODE_FLAG} "$script" daemon --log-dir "$logs"
`

/** Renamed into place, so that nobody ever reads half a file. */
export const writeInPlace = (file: string, text: string): void => {
  const temporary = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, text, { mode: OWNER_ONLY })
    chmodSync(temporary, OWNER_ONLY)
    renameSync(temporary, file)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

export const writeLauncher = (file: string): void => {
  mkdirSync(dirname(file), { recursive: true, mode: OWNER_ONLY_FOLDER })
  writeInPlace(file, LAUNCHER)
}
