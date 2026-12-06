import { describe, expect, it } from 'vitest'
import { computeMetrics, countRegressions, outcomesFromAttempts, type TaskOutcome } from '../src/metrics.js'
import type { AttemptRecord } from '../src/types.js'
import { emptyUsage } from '../src/types.js'

const pass = (index: number): TaskOutcome => ({ index, first: true })
const retryPass = (index: number): TaskOutcome => ({ index, first: false, second: true })
const doubleFail = (index: number): TaskOutcome => ({ index, first: false, second: false })

describe('computeMetrics', () => {
  it("reproduces Web-Bench readme's example: 25% / 75% / 15%", () => {
    // first failures at task-6, task-9, task-16; task-16's retry fails too.
    const o: TaskOutcome[] = []
    for (let i = 1; i <= 16; i++) {
      if (i === 6 || i === 9) o.push(retryPass(i))
      else if (i === 16) o.push(doubleFail(i))
      else o.push(pass(i))
    }
    const m = computeMetrics(o, 20)
    expect(m).toMatchObject({ passTasksAt1: 5, passTasksAt2: 15, errorsAt1: 3, pass1: 25, pass2: 75, error1: 15, stoppedAtTask: 16 })
  })

  it('all twenty passing first time: 100 / 100 / 0', () => {
    const m = computeMetrics(Array.from({ length: 20 }, (_, i) => pass(i + 1)), 20)
    expect([m.pass1, m.pass2, m.error1]).toEqual([100, 100, 0])
    expect(m.stoppedAtTask).toBeUndefined()
  })

  it('task-1 failing twice: 0 / 0 / 5', () => {
    const m = computeMetrics([doubleFail(1)], 20)
    expect([m.pass1, m.pass2, m.error1]).toEqual([0, 0, 5])
    expect(m.stoppedAtTask).toBe(1)
  })

  it('a retried success counts for pass@2 only, and later first-time passes no longer count for pass@1', () => {
    const o = [pass(1), pass(2), retryPass(3), ...Array.from({ length: 17 }, (_, i) => pass(i + 4))]
    const m = computeMetrics(o, 20)
    expect([m.pass1, m.pass2, m.error1]).toEqual([10, 100, 5])
  })

  it('ignores outcomes after the run stopped', () => {
    const m = computeMetrics([pass(1), doubleFail(2), pass(3)], 20)
    expect(m.passTasksAt2).toBe(1)
  })
})

const rec = (taskIndex: number, attempt: 1 | 2, passed: boolean, tests: { file: string; status: string }[] = []): AttemptRecord => ({
  task: `task-${taskIndex}`,
  taskIndex,
  attempt,
  startedAt: '',
  endedAt: '',
  usage: emptyUsage(),
  timedOut: false,
  rateLimitWaits: 0,
  audit: { violations: [], flags: [] },
  void: false,
  grade: { passed, error: passed ? '' : 'x', kind: passed ? 'pass' : 'test-failed', tests: tests.map((t) => ({ ...t, title: 't' })), durationMs: 0 },
})

describe('outcomesFromAttempts', () => {
  it('folds two attempts of a task into one outcome', () => {
    expect(outcomesFromAttempts([rec(1, 1, true), rec(2, 1, false), rec(2, 2, true)])).toEqual([
      { index: 1, first: true },
      { index: 2, first: false, second: true },
    ])
  })
})

describe('countRegressions', () => {
  it('counts a cumulative run failing on an earlier passed task', () => {
    const attempts = [
      rec(1, 1, true),
      rec(2, 1, true),
      rec(3, 1, false, [
        { file: 'test/task-1.spec.js', status: 'failed' },
        { file: 'test/task-3.spec.js', status: 'failed' },
      ]),
      rec(3, 2, false, [{ file: 'test/task-3.spec.js', status: 'failed' }]),
    ]
    expect(countRegressions(attempts)).toBe(1)
  })
})
