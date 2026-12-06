// Render the arms' recorded states as a Markdown report.

import type { ArmState } from './types.js'
import { computeMetrics, countRegressions, outcomesFromAttempts, totalUsage } from './metrics.js'
import { noFeedbackMetrics, testCatalogue } from './nofeedback.js'

export interface ReportInput {
  title: string
  project: string
  totalTasks: number
  arms: ArmState[]
  versions: Record<string, string>
  deviations: string[]
  regrade?: Record<string, { checked: number; consistent: number }>
  notes?: string[]
}

const fmt = (n: number) => n.toLocaleString('en-US')
const min = (ms: number) => (ms / 60000).toFixed(1)

export function renderReport(input: ReportInput): string {
  const out: string[] = []
  out.push(`# ${input.title}`, '')
  out.push(`Project: \`${input.project}\` · tasks: ${input.totalTasks}`, '')

  out.push('## Metrics', '')
  out.push('| Arm | Status | pass@1 | pass@2 | error@1 | Reached | Regressions | Turns | Output tokens | Cache read | Agent time (min) | Cost USD (reference) |')
  out.push('|---|---|---|---|---|---|---|---|---|---|---|---|')
  for (const s of input.arms) {
    const valid = s.attempts.filter((a) => !a.void)
    const m = computeMetrics(outcomesFromAttempts(valid), input.totalTasks)
    const u = totalUsage(s.attempts)
    out.push(
      `| ${s.arm} | ${s.status} | ${m.pass1}% | ${m.pass2}% | ${m.error1}% | task-${m.reachedTask}${m.stoppedAtTask ? ` (stopped)` : ''} | ${countRegressions(valid)} | ${fmt(u.turns)} | ${fmt(u.outputTokens)} | ${fmt(u.cacheReadTokens)} | ${min(u.durationMs)} | ${u.costUsd.toFixed(2)} |`,
    )
  }
  out.push('')

  if (input.arms.some((s) => s.mode === 'nofeedback')) out.push(...renderNoFeedback(input.arms))

  const setups = input.arms.filter((s) => s.setup)
  if (setups.length) {
    out.push('## Setup (before task-1, not counted above)', '')
    out.push('| Arm | Turns | Output tokens | Cache read | Agent time (min) | Cost USD (reference) | Audit violations | Facts |', '|---|---|---|---|---|---|---|---|')
    for (const s of setups) {
      const u = s.setup!.usage
      const facts = Object.entries(s.setup!.info ?? {}).map(([k, v]) => `${k}=${v}`).join(', ')
      out.push(`| ${s.arm} | ${u.turns} | ${fmt(u.outputTokens)} | ${fmt(u.cacheReadTokens)} | ${min(u.durationMs)} | ${u.costUsd.toFixed(2)} | ${s.setup!.audit.violations.length} | ${facts} |`)
    }
    out.push('')
  }

  out.push('## Timeline', '')
  for (const s of input.arms) {
    out.push(`### ${s.arm}`, '')
    out.push('| Task | Attempt | Result | Turns | Output tokens | Agent min | Timed out | Rate-limit waits | Files changed (spec) | Arm metrics | Audit flags |')
    out.push('|---|---|---|---|---|---|---|---|---|---|---|')
    for (const a of s.attempts) {
      const result = a.void ? 'VOID' : a.grade ? (a.grade.passed ? 'pass' : `fail (${a.grade.kind})`) : '—'
      const diff = a.diff ? `${a.diff.files} (${a.diff.specFiles})` : '—'
      const facts = { ...(a.armMetrics ?? {}), ...(a.agentInfo ?? {}) }
      const am = Object.keys(facts).length ? Object.entries(facts).map(([k, v]) => `${k}=${v}`).join(', ') : '—'
      out.push(
        `| ${a.task} | ${a.attempt} | ${result} | ${a.usage.turns} | ${fmt(a.usage.outputTokens)} | ${min(a.usage.durationMs)} | ${a.timedOut ? 'yes' : 'no'} | ${a.rateLimitWaits} | ${diff} | ${am} | ${a.audit.flags.length} |`,
      )
    }
    out.push('')
  }

  out.push('## Audit', '')
  for (const s of input.arms) {
    const v = s.attempts.flatMap((a) => a.audit.violations.map((x) => `${a.task}#${a.attempt} ${x}`))
    const f = s.attempts.flatMap((a) => a.audit.flags.map((x) => `${a.task}#${a.attempt} ${x}`))
    out.push(`- **${s.arm}**: ${v.length} violation(s), ${f.length} flag(s)`)
    for (const x of v) out.push(`  - VIOLATION ${x}`)
    for (const x of f) out.push(`  - flag ${x}`)
  }
  out.push('')

  if (input.regrade) {
    out.push('## Re-grading', '')
    const allSnapshots = input.arms.some((s) => s.mode === 'nofeedback')
    out.push(`| Arm | ${allSnapshots ? 'Snapshots re-graded twice (every hidden test must keep its status)' : 'Passing snapshots re-graded'} | Consistent |`, '|---|---|---|')
    for (const [arm, r] of Object.entries(input.regrade)) out.push(`| ${arm} | ${r.checked} | ${r.consistent} |`)
    out.push('')
  }

  out.push('## Versions', '')
  const keys = [...new Set([input.versions, ...input.arms.map((s) => s.versions ?? {})].flatMap((v) => Object.keys(v)))]
  for (const k of keys) {
    const values = new Map<string, string[]>()
    for (const s of input.arms) {
      const v = s.versions?.[k]
      if (v !== undefined) values.set(v, [...(values.get(v) ?? []), s.arm])
    }
    if (values.size === 0 && input.versions[k] !== undefined) out.push(`- ${k}: \`${input.versions[k]}\``)
    else if (values.size === 1) out.push(`- ${k}: \`${[...values.keys()][0]}\``)
    else out.push(`- ${k}: ${[...values].map(([v, arms]) => `\`${v}\` (${arms.join(', ')})`).join('; ')}`)
  }
  out.push('')

  out.push('## Differences from the official Web-Bench evaluation', '')
  for (const d of input.deviations) out.push(`- ${d}`)
  out.push('')

  if (input.notes?.length) {
    out.push('## Notes', '')
    for (const n of input.notes) out.push(`- ${n}`)
    out.push('')
  }
  return out.join('\n')
}

/**
 * A nofeedback run's view: every task was attempted once and nothing reached
 * the agent, so the score that matters is the hidden tests passing at the end
 * and the tests lost on the way, not the tasks passed in a row.
 */
export function renderNoFeedback(arms: ArmState[]): string[] {
  const out: string[] = []
  const catalogue = testCatalogue(arms.flatMap((s) => s.attempts))
  const ms = arms.map((s) => ({ arm: s.arm, m: noFeedbackMetrics(s.attempts, catalogue) }))
  out.push('## No feedback: hidden tests', '')
  out.push('Every task was attempted once; the agent never saw a grade. Scores count hidden tests (all of task-1..n after task-n).', '')
  out.push('| Arm | Final score | Tasks whose own tests all pass | Tasks passed before the first failure (pass@1) | Test losses | Lost and never recovered |')
  out.push('|---|---|---|---|---|---|')
  for (const { arm, m } of ms) {
    const unrecovered = m.regressed.filter((r) => !r.finallyPassing).length
    out.push(`| ${arm} | ${m.final[0]}/${m.final[1]} | ${m.tasksOwnPassed}/${m.rows.length} | ${m.consecutive} | ${m.regressed.length} | ${unrecovered} |`)
  }
  out.push('')
  out.push('### Per task: own tests · all tests so far', '')
  out.push(`| Task | ${ms.map((x) => x.arm).join(' | ')} |`, `|---|${ms.map(() => '---|').join('')}`)
  const n = Math.max(0, ...ms.map((x) => x.m.rows.length))
  for (let i = 0; i < n; i++) {
    const cells = ms.map(({ m }) => {
      const r = m.rows[i]
      if (!r) return '—'
      const mark = r.own[0] === r.own[1] ? '✓' : '✗'
      return `${mark} ${r.own[0]}/${r.own[1]} · ${r.cumulative[0]}/${r.cumulative[1]}${r.kind === 'build-failed' ? ' (build failed)' : ''}`
    })
    out.push(`| task-${i + 1} | ${cells.join(' | ')} |`)
  }
  out.push('')
  out.push('### Tests lost after passing', '')
  for (const { arm, m } of ms) {
    out.push(`- **${arm}**: ${m.regressed.length}`)
    for (const r of m.regressed) out.push(`  - ${r.test}: passing after ${r.passedAt}, failing after ${r.failedAt}${r.finallyPassing ? ', passing again at the end' : ', still failing at the end'}`)
  }
  out.push('')
  return out
}
