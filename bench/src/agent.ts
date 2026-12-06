// Run the agent for one attempt: one `claude -p` call per prompt, all in one
// session and under one deadline. Most arms send a fixed sequence; Spec Kit
// then repeats implement and converge until converge reports converged.

import fs from 'node:fs'
import path from 'node:path'
import { ATTEMPT_TIMEOUT_MS, DISALLOWED_TOOLS, MAX_TURNS, MODEL } from './config.js'
import { freePort, killProcessesUnder, run } from './proc.js'
import { convergeRounds, isConverged, nextPrompt, type SentPrompt } from './prompts.js'
import { isRateLimited, parseTranscript } from './transcript.js'
import type { AgentOutcome, ArmName, Task, Transcript } from './types.js'
import { addUsage, emptyUsage } from './types.js'
import { agentEnv } from './workspace.js'

export function claudeArgs(prompt: string, resume?: string): string[] {
  const args = [
    '-p',
    prompt,
    '--model',
    MODEL,
    '--setting-sources',
    'project',
    '--strict-mcp-config',
    '--dangerously-skip-permissions',
    '--max-turns',
    String(MAX_TURNS),
    '--output-format',
    'stream-json',
    '--verbose',
    '--disallowedTools',
    ...DISALLOWED_TOOLS,
  ]
  if (resume) args.push('--resume', resume)
  return args
}

/** Ports the project's dev servers use; whatever the agent left listening there is killed. */
const AGENT_PORTS = [3211, 3005, 3000, 5173, 4173, 9323]

/** Phrases with which a final answer hands a decision back to the user. */
export const ASKS_USER = /want me to|should i\b|say if you want|let me know if|do you want|would you like|(?:yes\/no)/i

/** One `claude -p` call. */
export type RunOne = (prompt: string, resume: string | undefined, timeoutMs: number, index: number) => Promise<{
  transcript: Transcript
  stderr: string
  code: number
  timedOut: boolean
  rawFile?: string
}>

/** Drive one attempt's session; pure apart from `runOne` and the clock. */
export async function driveSession(opts: {
  next: (sent: SentPrompt[]) => string | undefined
  runOne: RunOne
  deadline: number
  now?: () => number
  speckit?: boolean
}): Promise<AgentOutcome> {
  const now = opts.now ?? Date.now
  const outcome: AgentOutcome = { transcripts: [], rawTranscriptFiles: [], usage: emptyUsage(), timedOut: false, rateLimited: false, exitCodes: [] }
  const sent: SentPrompt[] = []
  let session: string | undefined
  let asked = 0
  for (let prompt = opts.next(sent); prompt !== undefined; prompt = opts.next(sent)) {
    if (sent.length > 0 && !session) break // nothing to resume
    const remaining = opts.deadline - now()
    if (remaining <= 0) {
      outcome.timedOut = true
      break
    }
    const r = await opts.runOne(prompt, session, remaining, sent.length)
    outcome.transcripts.push(r.transcript)
    if (r.rawFile) outcome.rawTranscriptFiles.push(r.rawFile)
    outcome.usage = addUsage(outcome.usage, r.transcript.usage)
    outcome.exitCodes.push(r.code)
    sent.push({ prompt, resultText: r.transcript.resultText })
    if (ASKS_USER.test(r.transcript.resultText ?? '')) asked++
    if (r.timedOut) {
      outcome.timedOut = true
      break
    }
    if (isRateLimited(r.transcript, r.stderr)) {
      outcome.rateLimited = true
      break
    }
    session = r.transcript.sessionId ?? session
  }
  outcome.info = { prompts: sent.length, asksUser: asked }
  if (opts.speckit) {
    const last = [...sent].reverse().find((p) => p.prompt === '/speckit-converge')
    outcome.info.convergeRounds = convergeRounds(sent)
    outcome.info.converged = isConverged(last?.resultText)
  }
  return outcome
}

export async function runAgentAttempt(opts: {
  arm: ArmName
  ws: string
  task: Task
  attempt: 1 | 2
  error?: string
  transcriptDir: string
  timeoutMs?: number
  claudeBin?: string
  /** Replaces the task's prompts with these, in order (setup steps such as Spec Kit's constitution). */
  prompts?: string[]
  /** A sandbox-exec profile to run every `claude -p` call under (nofeedback runs). */
  sandboxProfile?: string
}): Promise<AgentOutcome> {
  fs.mkdirSync(opts.transcriptDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const next = opts.prompts
    ? (sent: SentPrompt[]) => opts.prompts![sent.length]
    : (sent: SentPrompt[]) => nextPrompt(opts.arm, opts.task, opts.error, sent)
  const runOne: RunOne = async (prompt, resume, timeoutMs, i) => {
    const base = path.join(opts.transcriptDir, `${opts.task.id}-a${opts.attempt}-p${i + 1}-${stamp}`)
    fs.writeFileSync(`${base}.prompt.md`, prompt)
    const claude = opts.claudeBin ?? 'claude'
    const [cmd, args] = opts.sandboxProfile
      ? ['sandbox-exec', ['-p', opts.sandboxProfile, claude, ...claudeArgs(prompt, resume)]]
      : [claude, claudeArgs(prompt, resume)]
    const r = await run(cmd, args, {
      cwd: opts.ws,
      env: agentEnv(opts.ws),
      timeoutMs,
      stdoutFile: `${base}.jsonl`,
      stderrFile: `${base}.stderr.txt`,
    })
    return { transcript: parseTranscript(r.stdout), stderr: r.stderr, code: r.code, timedOut: r.timedOut, rawFile: `${base}.jsonl` }
  }
  try {
    return await driveSession({
      next,
      runOne,
      deadline: Date.now() + (opts.timeoutMs ?? ATTEMPT_TIMEOUT_MS),
      speckit: opts.arm === 'speckit' && !opts.prompts,
    })
  } finally {
    killProcessesUnder(opts.ws)
    for (const p of AGENT_PORTS) freePort(p, opts.ws)
  }
}
