import { describe, expect, it } from 'vitest'
import { nextStep, runArm, type OrchestratorDeps } from '../src/orchestrator.js'
import { buildPrompt } from '../src/prompts.js'
import type { AgentOutcome, ArmState, GradeResult, Task } from '../src/types.js'
import { emptyUsage } from '../src/types.js'

const tasks: Task[] = Array.from({ length: 20 }, (_, i) => ({ id: `task-${i + 1}`, index: i + 1, description: `DESC-${i + 1}` }))

const outcome = (over: Partial<AgentOutcome> = {}): AgentOutcome => ({
  transcripts: [],
  rawTranscriptFiles: [],
  usage: { ...emptyUsage(), turns: 3 },
  timedOut: false,
  rateLimited: false,
  exitCodes: [0],
  ...over,
})

const gradeOf = (passed: boolean): GradeResult => ({
  passed,
  error: passed ? '' : 'ERR-CONTEXT',
  kind: passed ? 'pass' : 'test-failed',
  tests: [],
  durationMs: 1,
})

function harness(results: boolean[], opts: { rateLimitFirst?: number; timeoutAt?: number; violationAt?: number } = {}) {
  const state: ArmState = { runId: 'r', arm: 'baseline', project: 'p', status: 'running', attempts: [], versions: {} }
  const calls = { agent: [] as { task: string; attempt: number; error?: string; prompt: string }[], grade: [] as number[], resets: [] as string[], sleeps: 0 }
  let i = 0
  let rl = opts.rateLimitFirst ?? 0
  let snap = 0
  const deps: OrchestratorDeps = {
    tasks,
    state,
    async runAgent(task, attempt, error) {
      calls.agent.push({ task: task.id, attempt, error, prompt: buildPrompt('baseline', task, error) })
      if (rl > 0) {
        rl--
        return outcome({ rateLimited: true })
      }
      return outcome({ timedOut: opts.timeoutAt === calls.agent.length })
    },
    audit: () => (opts.violationAt === calls.agent.length ? { violations: ['read vault'], flags: [] } : { violations: [], flags: [] }),
    async grade(task) {
      calls.grade.push(task.index)
      return gradeOf(results[i++] ?? false)
    },
    snapshot: async () => `s${++snap}`,
    resetTo: async (sha) => void calls.resets.push(sha),
    baseSnapshot: async () => state.attempts.at(-1)?.snapshotAfter ?? 'base',
    sleep: async () => void calls.sleeps++,
    save: () => {},
  }
  return { deps, state, calls }
}

describe('runArm', () => {
  it('pass, fail→pass, fail→fail: grades 1,2,2,3,3 and stops after the second failure', async () => {
    const { deps, state, calls } = harness([true, false, true, false, false])
    await runArm(deps)
    expect(calls.grade).toEqual([1, 2, 2, 3, 3])
    expect(calls.agent.map((c) => `${c.task}#${c.attempt}`)).toEqual(['task-1#1', 'task-2#1', 'task-2#2', 'task-3#1', 'task-3#2'])
    expect(state.status).toBe('stopped')
  })

  it("task-n's prompt holds only task-n's description", async () => {
    const { deps, calls } = harness([true, true, true])
    await runArm(deps)
    for (const c of calls.agent) {
      const n = Number(c.task.split('-')[1])
      expect(c.prompt).toContain(`DESC-${n}`)
      for (let later = n + 1; later <= 20; later++) expect(c.prompt).not.toContain(`DESC-${later}\n`)
    }
  })

  it('the retry carries the first error context; the first attempt carries none', async () => {
    const { deps, calls } = harness([false, true])
    await runArm(deps)
    expect(calls.agent[0].error).toBeUndefined()
    expect(calls.agent[0].prompt).not.toContain('# Error Context')
    expect(calls.agent[1].error).toBe('ERR-CONTEXT')
    expect(calls.agent[1].prompt).toContain('# Error Context\nERR-CONTEXT')
  })

  it('a second attempt starts from the first attempt\'s result', async () => {
    const { deps, state, calls } = harness([false, true])
    await runArm(deps)
    expect(state.attempts[1].snapshotBefore).toBe(state.attempts[0].snapshotAfter)
    expect(calls.resets[1]).toBe(state.attempts[0].snapshotAfter)
  })

  it('a rate limit resumes the same attempt without counting it', async () => {
    const { deps, state, calls } = harness([true, false, false], { rateLimitFirst: 1 })
    await runArm(deps)
    expect(calls.sleeps).toBe(1)
    expect(calls.agent.map((c) => `${c.task}#${c.attempt}`)).toEqual(['task-1#1', 'task-1#1', 'task-2#1', 'task-2#2'])
    expect(state.attempts[0]).toMatchObject({ attempt: 1, rateLimitWaits: 1 })
    expect(state.attempts).toHaveLength(3)
  })

  it('a timed-out attempt is still graded and counts as an attempt', async () => {
    const { deps, state, calls } = harness([true, false, false], { timeoutAt: 1 })
    await runArm(deps)
    expect(calls.grade[0]).toBe(1)
    expect(state.attempts[0]).toMatchObject({ timedOut: true, grade: { passed: true } })
  })

  it('a violation voids the arm and nothing is graded', async () => {
    const { deps, state, calls } = harness([true], { violationAt: 1 })
    await runArm(deps)
    expect(state.status).toBe('void')
    expect(calls.grade).toEqual([])
    expect(state.attempts[0].void).toBe(true)
  })

  it('completes after task-20 passes', async () => {
    const { deps, state } = harness(Array(20).fill(true))
    await runArm(deps)
    expect(state.status).toBe('completed')
    expect(state.attempts).toHaveLength(20)
  })

  it('resumes after task-4 from task-5 attempt 1', async () => {
    const { deps, state, calls } = harness([true, true, true, true, true, false, false])
    await runArm({ ...deps, tasks })
    // fresh harness with the first four records kept
    const h = harness([false, false])
    h.state.attempts = state.attempts.slice(0, 4)
    await runArm(h.deps)
    expect(h.calls.agent[0]).toMatchObject({ task: 'task-5', attempt: 1 })
    expect(calls.agent[0].task).toBe('task-1')
  })
})

describe('nextStep', () => {
  const base = (attempts: ArmState['attempts']): ArmState => ({ runId: 'r', arm: 'baseline', project: 'p', status: 'running', attempts, versions: {} })
  it('starts at task-1', () => expect(nextStep(base([]), 20)).toEqual({ taskIndex: 1, attempt: 1 }))
  it('returns nothing once stopped or void', () => {
    expect(nextStep({ ...base([]), status: 'void' }, 20)).toBeUndefined()
    expect(nextStep({ ...base([]), status: 'stopped' }, 20)).toBeUndefined()
  })
})

describe('nofeedback mode', () => {
  const nofeedback = (results: boolean[]) => {
    const h = harness(results)
    h.state.mode = 'nofeedback'
    return h
  }

  it('attempts every task once, whatever the grades, and completes', async () => {
    const { deps, state, calls } = nofeedback(Array.from({ length: 20 }, (_, i) => i % 3 === 0))
    await runArm(deps)
    expect(calls.agent.map((c) => `${c.task}#${c.attempt}`)).toEqual(tasks.map((t) => `${t.id}#1`))
    expect(calls.grade).toEqual(tasks.map((t) => t.index))
    expect(state.status).toBe('completed')
  })

  it('never hands the grade to the agent', async () => {
    const { deps, calls } = nofeedback(Array(20).fill(false))
    await runArm(deps)
    for (const c of calls.agent) {
      expect(c.error).toBeUndefined()
      expect(c.prompt).not.toContain('ERR-CONTEXT')
      expect(c.prompt).not.toContain('Error Context')
    }
  })

  it('continues from the failed attempt\'s own snapshot, never resetting to an earlier one', async () => {
    const { deps, calls } = nofeedback([true, false, false, true])
    deps.tasks = tasks.slice(0, 4)
    await runArm(deps)
    expect(calls.resets).toEqual(['base', 's1', 's2', 's3'])
  })

  it('resumes after the last graded task', () => {
    const { state } = nofeedback([])
    state.attempts = [1, 2, 3].map((n) => ({ task: `task-${n}`, taskIndex: n, attempt: 1, grade: gradeOf(n !== 2) }) as any)
    expect(nextStep(state, 20)).toEqual({ taskIndex: 4, attempt: 1 })
    state.attempts.push({ task: 'task-20', taskIndex: 20, attempt: 1, grade: gradeOf(false) } as any)
    expect(nextStep(state, 20)).toBeUndefined()
  })
})
