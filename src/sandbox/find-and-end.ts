// A script for `osascript`, which comes with macOS and can call its C functions. Node cannot.
//
// `sandbox_check` tells whether the sandbox of a process allows something. It takes a varying number of arguments. On
// Apple's chips those are read from the stack, which is where an ordinary ninth argument goes. On Intel's the fourth
// place is right. So the path is given in both.
//
// Why a pass that finds nothing proves that nothing is left: the list of processes is made in one step, and a process
// is in it before its parent can end. So if the job still runs, one of its processes is in the list. If that one is
// gone when it is looked at, it may have started another one, and the pass does not count. A process that had already
// ended in the pass before, and only waits to be cleared away, starts nothing.
//
// macOS also says "denied" for a folder that is not there. Without `closed`, every program of the owner would look
// like one of the job. So before each signal the script makes sure that it can still read both folders itself.
export const FIND_AND_END = `
ObjC.bindFunction('sandbox_check', ['int', ['int', 'char *', 'int', 'char *', 'int', 'int', 'int', 'int', 'char *']])
ObjC.bindFunction('proc_listallpids', ['int', ['void *', 'int']])
ObjC.bindFunction('getpgid', ['int', ['int']])
ObjC.bindFunction('getpid', ['int', []])
ObjC.bindFunction('getppid', ['int', []])
ObjC.bindFunction('kill', ['int', ['int', 'int']])

const PATH_WITHOUT_REPORT = 1 | 0x40000000
const MOST_BYTES = 4 * 200000
const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const SIGKILL = 9
const [ALLOWED, DENIED] = [0, 1]

const mayRead = (pid, path) => $.sandbox_check(pid, 'file-read-data', PATH_WITHOUT_REPORT, path, 0, 0, 0, 0, path)

// This script and the program that started it are in no job.
const checkMark = (open, closed) => {
  for (const pid of [$.getpid(), $.getppid()])
    if (mayRead(pid, open) !== ALLOWED || mayRead(pid, closed) !== ALLOWED) throw new Error('the folders of the mark tell nothing')
}

// Newest first, and each only when it is needed: a process that does not live long must be looked at soon.
function* processes(buffer) {
  const count = $.proc_listallpids(buffer.mutableBytes, MOST_BYTES)
  if (count <= 0 || count * 4 >= MOST_BYTES) throw new Error('the processes cannot be listed')
  const text = buffer.subdataWithRange($.NSMakeRange(0, count * 4)).base64EncodedStringWithOptions(0).js
  const byte = (i) => {
    const at = Math.floor(i / 3) * 4
    const [a, b, c, d] = [0, 1, 2, 3].map((n) => DIGITS.indexOf(text[at + n]) & 63)
    return (((a << 18) | (b << 12) | (c << 6) | d) >> (16 - 8 * (i % 3))) & 255
  }
  for (let i = 0; i < count * 4; i += 4) yield byte(i) | (byte(i + 1) << 8) | (byte(i + 2) << 16)
}

const look = (buffer, open, closed, endedBefore) => {
  let unclear = 0
  const [found, ended] = [new Set(), new Set()]
  for (const pid of processes(buffer)) {
    const answer = pid <= 1 ? ALLOWED : mayRead(pid, closed)
    if (answer === ALLOWED) continue
    // In this order: for a process that is gone both are denied.
    if (mayRead(pid, open) === ALLOWED) {
      checkMark(open, closed)
      if (answer === DENIED) $.kill(pid, SIGKILL)
      found.add(pid)
    } else if ($.getpgid(pid) < 0) {
      // It has ended. The signal 0 still reaches it if it only waits to be cleared away.
      if ($.kill(pid, 0) === 0) ended.add(pid)
      if (!endedBefore.has(pid)) unclear += 1
    }
  }
  return { found, unclear, ended }
}

function run([open, closed, limitMs]) {
  const buffer = $.NSMutableData.dataWithLength(MOST_BYTES)
  const end = Date.now() + Number(limitMs)
  checkMark(open, closed)
  let signalled = new Set()
  let ended = new Set()
  while (Date.now() < end) {
    const pass = look(buffer, open, closed, ended)
    if (pass.found.size === 0 && pass.unclear === 0) return 'ended ' + signalled.size
    signalled = signalled.union(pass.found)
    ended = pass.ended
  }
  throw new Error('there were still processes at the end of the time')
}
`
