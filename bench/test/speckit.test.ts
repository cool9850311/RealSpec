// Spec Kit arm: workspace setup, prompts and metrics.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { driveSession, type RunOne } from '../src/agent.js'
import { speckitMetrics, SPECKIT_CORE_SKILLS } from '../src/arms.js'
import { initViolations, mergeRegrade } from '../src/cli.js'
import { SPECKIT_MAX_CONVERGE_ROUNDS } from '../src/config.js'
import { BASE_TAIL, isConverged, nextPrompt, promptSequence, taskBody, UNATTENDED, type SentPrompt } from '../src/prompts.js'
import { renderReport } from '../src/report.js'
import type { ArmState, Transcript } from '../src/types.js'
import { emptyUsage } from '../src/types.js'

const task = { id: 'task-3', index: 3, description: '1) Do the thing\n2) And another\n' }
const STEPS = ['/speckit-plan', '/speckit-tasks', '/speckit-implement', '/speckit-converge']

describe('U1–U3 prompts', () => {
  it('U1: specify carries the task word for word, the shared tail and the unattended sentence; then the four steps', () => {
    const seq = promptSequence('speckit', task)
    expect(seq[0].startsWith(`/speckit-specify ${taskBody(task)}`)).toBe(true)
    expect(seq[0]).toContain(BASE_TAIL)
    expect(seq[0]).toContain(UNATTENDED)
    expect(seq[0]).toContain('Spec Kit workflow')
    expect(seq.slice(1)).toEqual(STEPS)
  })

  it('U2: a retry puts the whole error context into the specify prompt', () => {
    const err = 'line\n'.repeat(50_000)
    const p = promptSequence('speckit', task, err)[0]
    expect(p).toContain('# Error Context')
    expect(p).toContain(err)
  })

  it('U3: the other arms send exactly what they sent before Spec Kit was added', () => {
    const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'prompts-3arms.json'), 'utf8'))
    for (const arm of ['baseline', 'openspec', 'realspec'] as const) {
      expect(promptSequence(arm, task)).toEqual(fixture[arm])
      expect(promptSequence(arm, task, 'E1\nE2')).toEqual(fixture[`${arm}-retry`])
    }
  })
})

describe('U4 isConverged', () => {
  it.each([
    ['✅ Converged — the implementation satisfies the spec, plan, and tasks.', true],
    ['Outcome: converged', true],
    ['tasks_appended: 3 tasks appended under Phase 4', false],
    ['The feature is not converged yet; 2 tasks remain.', false],
    ["It hasn't converged: run implement again.", false],
    ['', false],
  ])('%s → %s', (text, want) => expect(isConverged(text)).toBe(want))
})

const transcript = (resultText: string, sessionId = 's1', isError = false): Transcript => ({
  sessionId,
  toolCalls: [],
  usage: { ...emptyUsage(), turns: 1, durationMs: 1000 },
  resultText,
  isError,
  complete: true,
  permissionDenials: 0,
})

function fake(results: (prompt: string, i: number) => { text: string; timedOut?: boolean; sessionId?: string; isError?: boolean }, clock?: { t: number; step: number }) {
  const calls: { prompt: string; resume?: string }[] = []
  const runOne: RunOne = async (prompt, resume, _timeout, i) => {
    calls.push({ prompt, resume })
    if (clock) clock.t += clock.step
    const r = results(prompt, i)
    return { transcript: transcript(r.text, r.sessionId ?? 's1', r.isError), stderr: '', code: 0, timedOut: !!r.timedOut }
  }
  return { calls, runOne }
}

const speckitNext = (sent: SentPrompt[]) => nextPrompt('speckit', task, undefined, sent)

describe('U5–U9 the Spec Kit session loop', () => {
  it('U5: repeats implement and converge until converge reports converged', async () => {
    let converges = 0
    const f = fake((p) => (p === '/speckit-converge' ? { text: ++converges < 3 ? 'tasks_appended: 2 tasks' : '✅ Converged' } : { text: 'done' }))
    const o = await driveSession({ next: speckitNext, runOne: f.runOne, deadline: Date.now() + 60_000, speckit: true })
    expect(f.calls.map((c) => c.prompt.split(' ')[0])).toEqual([
      '/speckit-specify', '/speckit-plan', '/speckit-tasks', '/speckit-implement', '/speckit-converge',
      '/speckit-implement', '/speckit-converge', '/speckit-implement', '/speckit-converge',
    ])
    expect(o.info).toMatchObject({ convergeRounds: 3, converged: true, prompts: 9 })
    expect(o.timedOut).toBe(false)
  })

  it('U6: stops when the deadline passes, before the next prompt', async () => {
    const clock = { t: 0, step: 10 }
    const f = fake((p) => ({ text: p === '/speckit-converge' ? 'tasks_appended' : 'ok' }), clock)
    // 6 calls fit: specify, plan, tasks, implement, converge, implement → t = 60
    const o = await driveSession({ next: speckitNext, runOne: f.runOne, deadline: 60, now: () => clock.t, speckit: true })
    expect(f.calls.map((c) => c.prompt.split(' ')[0]).at(-1)).toBe('/speckit-implement')
    expect(f.calls).toHaveLength(6)
    expect(o.timedOut).toBe(true)
    expect(o.info).toMatchObject({ convergeRounds: 1, converged: false })
  })

  it('U7: stops at once on a usage limit', async () => {
    const f = fake((p) => (p === '/speckit-implement' ? { text: "You've hit your usage limit · resets at 3pm", isError: true } : { text: 'ok' }))
    const o = await driveSession({ next: speckitNext, runOne: f.runOne, deadline: Date.now() + 60_000, speckit: true })
    expect(f.calls).toHaveLength(4)
    expect(o.rateLimited).toBe(true)
  })

  it(`U8: gives up after ${SPECKIT_MAX_CONVERGE_ROUNDS} converge rounds`, async () => {
    const f = fake((p) => ({ text: p === '/speckit-converge' ? 'tasks_appended: 1 task' : 'ok' }))
    const o = await driveSession({ next: speckitNext, runOne: f.runOne, deadline: Date.now() + 60_000, speckit: true })
    expect(f.calls.filter((c) => c.prompt === '/speckit-converge')).toHaveLength(SPECKIT_MAX_CONVERGE_ROUNDS)
    expect(o.info).toMatchObject({ convergeRounds: SPECKIT_MAX_CONVERGE_ROUNDS, converged: false })
  })

  it('U9: every later prompt resumes the first session; without a session id nothing more is sent', async () => {
    const f = fake(() => ({ text: '✅ Converged' }))
    await driveSession({ next: speckitNext, runOne: f.runOne, deadline: Date.now() + 60_000, speckit: true })
    expect(f.calls[0].resume).toBeUndefined()
    expect(f.calls.slice(1).every((c) => c.resume === 's1')).toBe(true)

    const g = fake(() => ({ text: 'x', sessionId: '' }))
    await driveSession({ next: speckitNext, runOne: g.runOne, deadline: Date.now() + 60_000, speckit: true })
    expect(g.calls).toHaveLength(1)
  })

  it('counts final answers that hand a decision back to the user', async () => {
    const f = fake((p) => ({ text: p === '/speckit-plan' ? 'Plan written. Do you want me to continue?' : '✅ Converged' }))
    const o = await driveSession({ next: speckitNext, runOne: f.runOne, deadline: Date.now() + 60_000, speckit: true })
    expect(o.info).toMatchObject({ asksUser: 1 })
  })
})

describe('U10 initViolations with four arms', () => {
  const builtin = ['debug', 'code-review']
  const speckit = [...builtin, ...SPECKIT_CORE_SKILLS, 'speckit-clarify']
  it('accepts the Spec Kit arm with its core skills', () => {
    expect(initViolations('speckit', speckit, [], ['api-designer'])).toEqual([])
  })
  it('rejects a Spec Kit arm without speckit-specify, or with another framework', () => {
    expect(initViolations('speckit', speckit.filter((s) => s !== 'speckit-specify'), [], [])).toHaveLength(1)
    expect(initViolations('speckit', [...speckit, 'openspec-propose'], [], [])).toHaveLength(1)
    expect(initViolations('speckit', [...speckit, 'realspec'], [], [])).toHaveLength(1)
  })
  it('rejects any speckit skill in the other arms', () => {
    expect(initViolations('baseline', [...builtin, 'speckit-plan'], [], [])).toHaveLength(1)
    expect(initViolations('openspec', [...builtin, 'openspec-propose', 'speckit-plan'], [], [])).toHaveLength(1)
    expect(initViolations('realspec', [...builtin, 'realspec', 'speckit-plan'], [], [])).toHaveLength(1)
  })
})

describe('U11 speckitMetrics', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-'))
  const w = (p: string, s: string) => {
    fs.mkdirSync(path.dirname(path.join(ws, p)), { recursive: true })
    fs.writeFileSync(path.join(ws, p), s)
  }
  w('specs/001-a/spec.md', '# A\n- [NEEDS CLARIFICATION: which?]\n')
  w('specs/001-a/tasks.md', '- [x] T001 a\n- [X] T002 b\n- [ ] T003 c\n  - [x] T004 nested\n')
  w('specs/002-b/spec.md', '# B\n')
  w('specs/002-b/tasks.md', '- [x] T001\n- [x] T002\n- [ ] T003\nnot a task - [ ]\n')
  it('counts features, tasks, done tasks and open clarifications', () => {
    w('.specify/memory/constitution.md', '# [PROJECT_NAME] Constitution\n### [PRINCIPLE_1_NAME]\n')
    expect(speckitMetrics(ws)).toEqual({ specs: 2, tasks: 7, tasksDone: 5, clarifications: 1, constitution: false })
  })
  it('knows a filled-in constitution from the template', () => {
    w('.specify/memory/constitution.md', '# Shop Constitution\n### I. Simple code\n')
    expect(speckitMetrics(ws).constitution).toBe(true)
  })
})

describe('U12 mergeRegrade', () => {
  it('adds the fresh arm and leaves the others exactly as they were', () => {
    const existing = { baseline: { checked: 20, consistent: 20, inconsistent: [] }, openspec: { checked: 20, consistent: 19, inconsistent: ['task-18#1'] }, realspec: { checked: 20, consistent: 19, inconsistent: ['task-19#1'] } }
    const merged = mergeRegrade(JSON.stringify(existing), { speckit: { checked: 3, consistent: 3, inconsistent: [] } })
    expect(Object.keys(merged)).toEqual(['baseline', 'openspec', 'realspec', 'speckit'])
    for (const k of Object.keys(existing)) expect(merged[k]).toEqual(existing[k as keyof typeof existing])
    expect(mergeRegrade(undefined, { speckit: 1 })).toEqual({ speckit: 1 })
  })
})

describe('U13 report with four arms', () => {
  const attempt = (arm: string) => ({
    task: 'task-1',
    taskIndex: 1,
    attempt: 1 as const,
    startedAt: '2026-12-05T00:00:00Z',
    endedAt: '2026-12-05T00:01:00Z',
    usage: { ...emptyUsage(), turns: 3, durationMs: 60_000 },
    timedOut: false,
    rateLimitWaits: 0,
    audit: { violations: [], flags: [] },
    void: false,
    grade: { passed: true, error: '', kind: 'pass' as const, tests: [], durationMs: 1 },
    ...(arm === 'speckit' ? { armMetrics: { specs: 1 }, agentInfo: { convergeRounds: 2, converged: true } } : {}),
  })
  const arms: ArmState[] = (['baseline', 'openspec', 'realspec', 'speckit'] as const).map((arm) => ({
    runId: 'pilot-2',
    arm,
    project: 'fastify-react',
    status: 'stopped',
    attempts: [attempt(arm)],
    versions: { 'claude code': arm === 'speckit' ? '2.2.0' : '2.1.336', model: 'm' },
    ...(arm === 'speckit' ? { setup: { usage: { ...emptyUsage(), turns: 7, outputTokens: 1234, durationMs: 120_000 }, audit: { violations: [], flags: [] }, info: { constitution: true } } } : {}),
  }))
  const md = renderReport({ title: 't', project: 'fastify-react', totalTasks: 20, arms, versions: arms[0].versions, deviations: [] })
  it('has one metrics row per arm', () => {
    for (const a of ['baseline', 'openspec', 'realspec', 'speckit']) expect(md).toMatch(new RegExp(`^\\| ${a} \\| stopped \\|`, 'm'))
  })
  it("shows Spec Kit's converge rounds in its timeline", () => {
    expect(md).toContain('convergeRounds=2, converged=true')
  })
  it('lists the setup cost on its own', () => {
    expect(md).toContain('## Setup (before task-1, not counted above)')
    expect(md).toMatch(/^\| speckit \| 7 \| 1,234 \|.*constitution=true \|$/m)
  })
  it('shows a version that differs between arms, per arm', () => {
    expect(md).toContain('- claude code: `2.1.336` (baseline, openspec, realspec); `2.2.0` (speckit)')
    expect(md).toContain('- model: `m`')
  })
})
