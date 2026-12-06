// The task loop. task-n gets the description of task-n only and the
// cumulative tests for task-1..n grade the attempt. In retry mode (Web-Bench's
// protocol) a failed first attempt is retried once with the error context and
// a second failure ends the run. In nofeedback mode every task gets exactly
// one attempt, nothing of the grade reaches the agent, and the run goes on to
// the next task whatever the grade. Everything with side effects is injected.

import type { AgentOutcome, ArmState, AttemptRecord, AuditResult, GradeResult, Task } from './types.js'
import { RATE_LIMIT_MAX_WAITS, RATE_LIMIT_WAIT_MS, RETRIES } from './config.js'

export interface OrchestratorDeps {
  tasks: Task[]
  state: ArmState
  runAgent(task: Task, attempt: 1 | 2, error: string | undefined): Promise<AgentOutcome>
  audit(outcome: AgentOutcome): AuditResult
  grade(task: Task): Promise<GradeResult>
  snapshot(label: string): Promise<string>
  resetTo(sha: string): Promise<void>
  /** The commit the workspace must be at before the next attempt starts. */
  baseSnapshot(): Promise<string>
  sleep(ms: number): Promise<void>
  save(state: ArmState): void
  armMetrics?(): Promise<Record<string, unknown>>
  diffStats?(from: string, to: string): Promise<AttemptRecord['diff']>
  log?(msg: string): void
  now?(): Date
}

export interface NextStep {
  taskIndex: number
  attempt: 1 | 2
  error?: string
}

/** Where to continue from, given what has been recorded. undefined: nothing left to do. */
export function nextStep(state: ArmState, totalTasks: number): NextStep | undefined {
  if (state.status === 'void' || state.status === 'stopped' || state.status === 'completed') return undefined
  const graded = state.attempts.filter((a) => a.grade)
  const last = graded[graded.length - 1]
  if (!last) return { taskIndex: 1, attempt: 1 }
  if (state.mode === 'nofeedback') return last.taskIndex >= totalTasks ? undefined : { taskIndex: last.taskIndex + 1, attempt: 1 }
  if (last.grade!.passed) {
    return last.taskIndex >= totalTasks ? undefined : { taskIndex: last.taskIndex + 1, attempt: 1 }
  }
  if (last.attempt < RETRIES) return { taskIndex: last.taskIndex, attempt: 2, error: last.grade!.error }
  return undefined
}

export async function runArm(deps: OrchestratorDeps): Promise<ArmState> {
  const { state, tasks } = deps
  const log = deps.log ?? (() => {})
  const now = deps.now ?? (() => new Date())
  state.status = state.status === 'void' ? 'void' : 'running'

  for (;;) {
    const step = nextStep(state, tasks.length)
    if (!step) break
    const task = tasks[step.taskIndex - 1]

    // An attempt interrupted before it was recorded leaves a dirty workspace:
    // always start from the last recorded snapshot.
    const before = await deps.baseSnapshot()
    await deps.resetTo(before)

    const startedAt = now().toISOString()
    let outcome: AgentOutcome
    let waits = 0
    for (;;) {
      log(`${state.arm} ${task.id} attempt ${step.attempt}${waits ? ` (after ${waits} rate-limit waits)` : ''}`)
      outcome = await deps.runAgent(task, step.attempt, step.error)
      if (!outcome.rateLimited) break
      waits++
      if (waits > RATE_LIMIT_MAX_WAITS) {
        state.status = 'stopped'
        deps.save(state)
        throw new Error(`rate limited ${waits} times on ${task.id}; stopping, resume later`)
      }
      log(`rate limited; waiting ${RATE_LIMIT_WAIT_MS / 60000} min, then retrying the same attempt`)
      await deps.resetTo(before)
      await deps.sleep(RATE_LIMIT_WAIT_MS)
    }

    const audit = deps.audit(outcome)
    const record: AttemptRecord = {
      task: task.id,
      taskIndex: task.index,
      attempt: step.attempt,
      startedAt,
      endedAt: now().toISOString(),
      usage: outcome.usage,
      timedOut: outcome.timedOut,
      rateLimitWaits: waits,
      audit,
      void: audit.violations.length > 0,
      snapshotBefore: before,
    }
    if (outcome.info) record.agentInfo = outcome.info

    if (record.void) {
      record.snapshotAfter = await deps.snapshot(`${task.id} attempt ${step.attempt} (void)`)
      state.attempts.push(record)
      state.status = 'void'
      deps.save(state)
      log(`${state.arm} VOID at ${task.id}: ${audit.violations.join('; ')}`)
      break
    }

    record.snapshotAfter = await deps.snapshot(`${task.id} attempt ${step.attempt}`)
    record.grade = await deps.grade(task)
    if (deps.armMetrics) record.armMetrics = await deps.armMetrics()
    if (deps.diffStats) record.diff = await deps.diffStats(before, record.snapshotAfter)
    state.attempts.push(record)
    deps.save(state)
    log(`${state.arm} ${task.id} attempt ${step.attempt}: ${record.grade.passed ? 'PASS' : `FAIL (${record.grade.kind})`}`)
  }

  if (state.status === 'running') {
    const graded = state.attempts.filter((a) => a.grade)
    const last = graded[graded.length - 1]
    const reachedEnd = last && last.taskIndex === tasks.length
    state.status = reachedEnd && (state.mode === 'nofeedback' || last.grade!.passed) ? 'completed' : 'stopped'
  }
  deps.save(state)
  return state
}
