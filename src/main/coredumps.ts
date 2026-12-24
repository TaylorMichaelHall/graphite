import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'

/**
 * A crash can make Linux save a process's memory to disk, decrypted notes and
 * all. The packaged app's launcher turns that off with `ulimit -c 0`; this
 * covers any other way of starting it. Later processes inherit the limit.
 */
export function disableCoreDumps() {
  if (process.platform !== 'linux') return
  const limited = (pid: number | string) =>
    /^Max core file size\s+0\s+0\s/m.test(readFileSync(`/proc/${pid}/limits`, 'utf8'))
  const visit = (pid: number | string) => {
    try {
      if (!limited(pid)) execFileSync('prlimit', ['--core=0:0', '--pid', String(pid)], { stdio: 'ignore' })
      for (const t of readdirSync(`/proc/${pid}/task`))
        for (const child of readFileSync(`/proc/${pid}/task/${t}/children`, 'utf8').split(' ')) if (child) visit(child)
    } catch {
      // The process has gone, or prlimit isn't installed.
    }
  }
  visit(process.pid)
}
