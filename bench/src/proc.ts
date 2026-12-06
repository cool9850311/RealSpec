// Process helpers: run a command in its own process group with a timeout,
// and clean up whatever an agent left running.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'

export interface RunResult {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
  durationMs: number
}

export interface RunOptions {
  cwd: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  input?: string
  stdoutFile?: string // stream stdout here as well
  stderrFile?: string
}

export function run(cmd: string, args: string[], opts: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      detached: true, // own process group, so the whole tree can be killed
      stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    })
    const out: Buffer[] = []
    const err: Buffer[] = []
    const outFile = opts.stdoutFile ? fs.createWriteStream(opts.stdoutFile) : undefined
    const errFile = opts.stderrFile ? fs.createWriteStream(opts.stderrFile) : undefined
    child.stdout!.on('data', (d: Buffer) => {
      out.push(d)
      outFile?.write(d)
    })
    child.stderr!.on('data', (d: Buffer) => {
      err.push(d)
      errFile?.write(d)
    })
    if (opts.input !== undefined) child.stdin!.end(opts.input)
    let timedOut = false
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true
          killGroup(child.pid!, 'SIGTERM')
          setTimeout(() => killGroup(child.pid!, 'SIGKILL'), 10_000).unref()
        }, opts.timeoutMs)
      : undefined
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      killGroup(child.pid!, 'SIGKILL') // background children of a finished command
      outFile?.end()
      errFile?.end()
      resolve({
        code: code ?? (timedOut ? 124 : 1),
        stdout: Buffer.concat(out).toString(),
        stderr: Buffer.concat(err).toString(),
        timedOut,
        durationMs: Date.now() - started,
      })
    })
  })
}

export function killGroup(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(-pid, signal)
  } catch {
    /* already gone */
  }
}

/** PIDs listening on a TCP port. */
export function listeners(port: number): number[] {
  const r = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' })
  return r.stdout.split('\n').filter(Boolean).map(Number)
}

export function processCwd(pid: number): string | undefined {
  const r = spawnSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' })
  const line = r.stdout.split('\n').find((l) => l.startsWith('n'))
  return line?.slice(1)
}

/** Working directory of every process, from one lsof call. */
function allCwds(): Map<number, string> {
  const r = spawnSync('lsof', ['-d', 'cwd', '-Fpn'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const map = new Map<number, string>()
  let pid = 0
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid) map.set(pid, line.slice(1))
  }
  return map
}

/** Kill every process whose command line or working directory is inside `dir`. */
export function killProcessesUnder(dir: string) {
  const ps = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
  const cwds = allCwds()
  const mine = process.pid
  for (const line of ps.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (!m) continue
    const pid = Number(m[1])
    if (pid === mine || pid === process.ppid) continue
    const cwd = cwds.get(pid)
    if (m[2].includes(dir) || (cwd && (cwd === dir || cwd.startsWith(dir + '/')))) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        /* gone */
      }
    }
  }
}

export function freePort(port: number, onlyUnder?: string) {
  for (const pid of listeners(port)) {
    const cwd = processCwd(pid)
    if (onlyUnder && !(cwd && cwd.startsWith(onlyUnder))) continue
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* gone */
    }
  }
}
