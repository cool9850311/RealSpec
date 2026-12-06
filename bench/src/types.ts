// Shared types for the bench harness.

export type ArmName = 'baseline' | 'openspec' | 'realspec' | 'speckit'

export const ARMS: readonly ArmName[] = ['baseline', 'openspec', 'realspec', 'speckit']

export interface Task {
  id: string // "task-1"
  index: number // 1-based
  description: string
}

export interface Usage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  turns: number
  durationMs: number
  costUsd: number // reference only on a subscription
}

export const emptyUsage = (): Usage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  turns: 0,
  durationMs: 0,
  costUsd: 0,
})

export const addUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
  turns: a.turns + b.turns,
  durationMs: a.durationMs + b.durationMs,
  costUsd: a.costUsd + b.costUsd,
})

export interface ToolCall {
  name: string
  input: unknown
}

export interface Transcript {
  sessionId?: string
  init?: {
    skills: string[]
    plugins: string[]
    mcpServers: string[]
    model?: string
    claudeCodeVersion?: string
  }
  toolCalls: ToolCall[]
  usage: Usage
  resultText?: string
  isError: boolean
  complete: boolean // a result event was seen
  permissionDenials: number
}

/** What one agent invocation (possibly several `claude -p` calls) produced. */
export interface AgentOutcome {
  transcripts: Transcript[]
  rawTranscriptFiles: string[]
  usage: Usage
  timedOut: boolean
  rateLimited: boolean
  exitCodes: number[]
  /** Arm-specific facts about how the session was driven (e.g. Spec Kit's converge rounds). */
  info?: Record<string, unknown>
}

export interface GradeResult {
  passed: boolean
  /** The cleaned error context handed to the second attempt, '' when passed. */
  error: string
  kind: 'pass' | 'build-failed' | 'test-failed' | 'timeout' | 'webserver'
  tests: { title: string; file: string; status: string }[]
  durationMs: number
}

export interface AuditResult {
  violations: string[]
  flags: string[] // need a human look; do not void by themselves
}

export interface AttemptRecord {
  task: string
  taskIndex: number
  attempt: 1 | 2
  startedAt: string
  endedAt: string
  usage: Usage
  timedOut: boolean
  rateLimitWaits: number
  audit: AuditResult
  void: boolean
  grade?: GradeResult
  snapshotBefore?: string
  snapshotAfter?: string
  armMetrics?: Record<string, unknown>
  agentInfo?: Record<string, unknown>
  diff?: { files: number; insertions: number; deletions: number; specFiles: number }
}

/**
 * retry: Web-Bench's protocol, a failed attempt is retried once with the error
 * context and a second failure ends the run. nofeedback: one attempt per task,
 * the agent is never told whether it passed, and every task is attempted.
 */
export type RunMode = 'retry' | 'nofeedback'

export interface ArmState {
  runId: string
  arm: ArmName
  project: string
  mode?: RunMode // absent: retry
  /** How the app was started for grading: dev (Web-Bench's next dev; absent means dev) or prod (build + start). */
  gradeMode?: 'dev' | 'prod'
  status: 'running' | 'stopped' | 'completed' | 'void'
  attempts: AttemptRecord[]
  initCheck?: Transcript['init']
  baseSnapshot?: string
  /** Work done once before task-1 (Spec Kit's constitution), recorded apart from the tasks. */
  setup?: { usage: Usage; audit: AuditResult; info?: Record<string, unknown> }
  versions: Record<string, string>
}
