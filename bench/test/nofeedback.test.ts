import { describe, expect, it } from 'vitest'
import { noFeedbackMetrics, testCatalogue } from '../src/nofeedback.js'
import type { AttemptRecord } from '../src/types.js'

const t = (task: number, title: string, passed: boolean) => ({ file: `task-${task}.spec.js`, title, status: passed ? 'passed' : 'failed' })
const attempt = (n: number, tests: ReturnType<typeof t>[], kind = 'test-failed'): AttemptRecord =>
  ({ task: `task-${n}`, taskIndex: n, attempt: 1, void: false, grade: { passed: tests.length > 0 && tests.every((x) => x.status === 'passed'), error: '', kind, tests, durationMs: 0 } }) as any

describe('noFeedbackMetrics', () => {
  const attempts = [
    attempt(1, [t(1, 'a', true), t(1, 'b', true)], 'pass'),
    attempt(2, [t(1, 'a', true), t(1, 'b', false), t(2, 'c', true)]), // b regresses
    attempt(3, [], 'build-failed'), // build broke: everything fails
    attempt(4, [t(1, 'a', true), t(1, 'b', true), t(2, 'c', true), t(3, 'd', false), t(4, 'e', true)]),
  ]
  const cat = testCatalogue(attempts)
  const m = noFeedbackMetrics(attempts, cat)

  it('counts own and cumulative tests per task, a build failure failing everything', () => {
    expect(m.rows.map((r) => [r.task, r.own, r.cumulative])).toEqual([
      ['task-1', [2, 2], [2, 2]],
      ['task-2', [1, 1], [2, 3]],
      ['task-3', [0, 1], [0, 4]],
      ['task-4', [1, 1], [4, 5]],
    ])
  })
  it('scores the last task over every test and counts consecutive passes like pass@1', () => {
    expect(m.final).toEqual([4, 5])
    expect(m.consecutive).toBe(1)
    expect(m.tasksOwnPassed).toBe(3)
  })
  it('records each loss of a passing test once per loss, and whether it came back', () => {
    expect(m.regressed.map((r) => `${r.test} ${r.passedAt}→${r.failedAt} ${r.finallyPassing}`)).toEqual([
      'task-1.spec.js › b task-1→task-2 true',
      'task-1.spec.js › a task-2→task-3 true',
      'task-2.spec.js › c task-2→task-3 true',
    ])
  })
})
