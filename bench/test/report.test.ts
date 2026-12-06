import { describe, expect, it } from 'vitest'
import { renderReport } from '../src/report.js'
import type { ArmState, AttemptRecord } from '../src/types.js'

const rec = (taskIndex: number, attempt: 1 | 2, passed: boolean): AttemptRecord => ({
  task: `task-${taskIndex}`,
  taskIndex,
  attempt,
  startedAt: '2026-12-04T00:00:00Z',
  endedAt: '2026-12-04T00:01:00Z',
  usage: { inputTokens: 1, outputTokens: 1000, cacheReadTokens: 5000, cacheCreationTokens: 10, turns: 5, durationMs: 60000, costUsd: 0.1 },
  timedOut: false,
  rateLimitWaits: 0,
  audit: { violations: [], flags: attempt === 2 ? ['#3 Bash: outbound URL https://registry.npmjs.org'] : [] },
  void: false,
  grade: { passed, error: passed ? '' : 'e', kind: passed ? 'pass' : 'test-failed', tests: [], durationMs: 1 },
  diff: { files: 3, insertions: 10, deletions: 1, specFiles: 1 },
  armMetrics: { validate: 0 },
})

const arms: ArmState[] = [
  { runId: 'r', arm: 'baseline', project: 'fastify-react', status: 'stopped', attempts: [rec(1, 1, true), rec(2, 1, false), rec(2, 2, false)], versions: {} },
  { runId: 'r', arm: 'realspec', project: 'fastify-react', status: 'stopped', attempts: [rec(1, 1, false), rec(1, 2, true), rec(2, 1, false), rec(2, 2, false)], versions: {} },
]

describe('renderReport', () => {
  it('renders a stable report', () => {
    const md = renderReport({
      title: 'Pilot',
      project: 'fastify-react',
      totalTasks: 20,
      arms,
      versions: { 'web-bench': 'abc' },
      deviations: ['The agent sees package.json and scripts/.'],
      regrade: { baseline: { checked: 1, consistent: 1 } },
    })
    expect(md).toMatchSnapshot()
    expect(md).toContain('| baseline | stopped | 5% | 5% | 5% |')
    expect(md).toContain('| realspec | stopped | 0% | 5% | 10% |')
    expect(md).toContain('## Differences from the official Web-Bench evaluation')
  })
})
