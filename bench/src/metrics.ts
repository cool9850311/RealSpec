// Web-Bench's metrics, as defined in projects/readme.md:
//   pass@1  = tasks passed on the first attempt before the first failure / tasks
//   pass@2  = tasks passed including retries (the run stops at the first double failure) / tasks
//   error@1 = tasks whose first attempt failed / tasks

import type { AttemptRecord, Usage } from './types.js'
import { addUsage, emptyUsage } from './types.js'

export interface TaskOutcome {
  index: number
  first: boolean // first attempt passed
  second?: boolean // second attempt passed (undefined when not run)
}

export interface Metrics {
  tasks: number
  passTasksAt1: number
  passTasksAt2: number
  errorsAt1: number
  pass1: number
  pass2: number
  error1: number
  reachedTask: number
  stoppedAtTask?: number
}

export function computeMetrics(outcomes: TaskOutcome[], totalTasks: number): Metrics {
  const sorted = [...outcomes].sort((a, b) => a.index - b.index)
  let passTasksAt1 = 0
  let passTasksAt2 = 0
  let errorsAt1 = 0
  let firstFailureSeen = false
  let stoppedAtTask: number | undefined

  for (const o of sorted) {
    if (o.first) {
      passTasksAt2++
      if (!firstFailureSeen) passTasksAt1++
    } else {
      firstFailureSeen = true
      errorsAt1++
      if (o.second) {
        passTasksAt2++
      } else {
        stoppedAtTask = o.index
        break
      }
    }
  }

  const pct = (n: number) => Math.round((n / totalTasks) * 10000) / 100
  return {
    tasks: totalTasks,
    passTasksAt1,
    passTasksAt2,
    errorsAt1,
    pass1: pct(passTasksAt1),
    pass2: pct(passTasksAt2),
    error1: pct(errorsAt1),
    reachedTask: sorted.length ? sorted[sorted.length - 1].index : 0,
    stoppedAtTask,
  }
}

/** Collapse attempt records into one outcome per task. Void attempts are ignored by the caller. */
export function outcomesFromAttempts(attempts: AttemptRecord[]): TaskOutcome[] {
  const byTask = new Map<number, TaskOutcome>()
  for (const a of attempts) {
    if (!a.grade) continue
    const o = byTask.get(a.taskIndex) ?? { index: a.taskIndex, first: false }
    if (a.attempt === 1) o.first = a.grade.passed
    else o.second = a.grade.passed
    byTask.set(a.taskIndex, o)
  }
  return [...byTask.values()]
}

export function totalUsage(attempts: AttemptRecord[]): Usage {
  return attempts.reduce((acc, a) => addUsage(acc, a.usage), emptyUsage())
}

/**
 * Regressions: a later task's cumulative run failed on a test file of an
 * earlier task that had already passed.
 */
export function countRegressions(attempts: AttemptRecord[]): number {
  const passed = new Set<number>()
  let regressions = 0
  for (const a of attempts) {
    if (!a.grade) continue
    const failedEarlier = a.grade.tests.some((t) => {
      if (t.status === 'passed' || t.status === 'skipped') return false
      const m = /task-(\d+)\.spec/.exec(t.file)
      return m ? Number(m[1]) < a.taskIndex && passed.has(Number(m[1])) : false
    })
    if (failedEarlier) regressions++
    if (a.grade.passed) passed.add(a.taskIndex)
  }
  return regressions
}
