// Metrics of a nofeedback run, counted per hidden test rather than per task:
// every task is attempted once, so an early mistake stays in the code and a
// task's grade says little on its own.

import type { AttemptRecord } from './types.js'

export const testKey = (t: { file: string; title: string }) => `${t.file} › ${t.title}`
const taskOfFile = (file: string) => Number(/task-(\d+)\.spec/.exec(file)?.[1] ?? 0)

export interface TaskRow {
  task: string
  index: number
  /** task-n's own tests: passed / total. */
  own: [number, number]
  /** every test of task-1..n: passed / total. */
  cumulative: [number, number]
  kind: string
}

export interface NoFeedbackMetrics {
  rows: TaskRow[]
  /** After the last task: passed / total over all tests. */
  final: [number, number]
  tasksOwnPassed: number
  /** Web-Bench's pass@1: tasks passed before the first failure. */
  consecutive: number
  /** Tests that passed after some task and failed after a later one. */
  regressed: { test: string; passedAt: string; failedAt: string; finallyPassing: boolean }[]
}

/**
 * `catalogue` lists every hidden test by file, so a grade whose build failed
 * (no test list) still counts every test it would have run as failed.
 */
export function noFeedbackMetrics(attempts: AttemptRecord[], catalogue: Map<string, number>): NoFeedbackMetrics {
  const graded = attempts.filter((a) => a.grade && !a.void).sort((a, b) => a.taskIndex - b.taskIndex)
  const totalUpTo = (n: number) => [...catalogue].filter(([f]) => taskOfFile(f) <= n).reduce((s, [, c]) => s + c, 0)
  const rows: TaskRow[] = []
  const lastPassed = new Map<string, string>() // test → task after which it last passed
  const regressed: NoFeedbackMetrics['regressed'] = []
  let consecutive = 0
  let broken = false
  for (const a of graded) {
    const tests = a.grade!.tests
    const passing = new Set(tests.filter((t) => t.status === 'passed').map(testKey))
    const own = tests.filter((t) => taskOfFile(t.file) === a.taskIndex)
    const ownTotal = catalogue.get(`task-${a.taskIndex}.spec.js`) ?? own.length
    const ownPassed = own.filter((t) => t.status === 'passed').length
    rows.push({ task: a.task, index: a.taskIndex, own: [ownPassed, ownTotal], cumulative: [passing.size, totalUpTo(a.taskIndex)], kind: a.grade!.kind })
    if (!broken && a.grade!.passed) consecutive++
    else broken = true
    for (const [test, at] of lastPassed) {
      if (!passing.has(test) && !regressed.some((r) => r.test === test && r.passedAt === at)) {
        regressed.push({ test, passedAt: at, failedAt: a.task, finallyPassing: false })
        lastPassed.delete(test)
      }
    }
    for (const t of passing) lastPassed.set(t, a.task)
  }
  const last = rows.at(-1)
  const finalPassing = new Set(graded.at(-1)?.grade!.tests.filter((t) => t.status === 'passed').map(testKey) ?? [])
  for (const r of regressed) r.finallyPassing = finalPassing.has(r.test)
  return {
    rows,
    final: last ? last.cumulative : [0, totalUpTo(Infinity)],
    tasksOwnPassed: rows.filter((r) => r.own[0] === r.own[1] && r.own[1] > 0).length,
    consecutive,
    regressed,
  }
}

/** Every hidden test file and how many tests it holds, from the widest grade seen. */
export function testCatalogue(attempts: AttemptRecord[]): Map<string, number> {
  const byFile = new Map<string, Set<string>>()
  for (const a of attempts) for (const t of a.grade?.tests ?? []) {
    if (!byFile.has(t.file)) byFile.set(t.file, new Set())
    byFile.get(t.file)!.add(t.title)
  }
  return new Map([...byFile].map(([f, s]) => [f, s.size]))
}
