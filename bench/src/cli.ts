// bench CLI.
//
//   tsx src/cli.ts run --run-id pilot [--arms baseline,openspec,realspec] [--tasks 20] [--fake-agent gold|noop] [--mode retry|nofeedback]
//                      [--grade-mode dev|prod] [--regrade all|final]
//   tsx src/cli.ts report --run-id pilot
//   tsx src/cli.ts recheck --run-id nofeedback --arm realspec --tasks 17,20 [--times 5] [--grade-mode dev|prod]
//                      re-grade recorded snapshots several more times and count each test's passes;
//                      --grade-mode prod grades the production build instead of Web-Bench's dev server
//
// `run` is the only command that needs the vault, so it fetches Web-Bench and
// encrypts the vault with a fresh in-memory key every time it starts; a
// restarted run resumes each arm from its state.json.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import YAML from 'yaml'
import { runAgentAttempt } from './agent.js'
import { UNATTENDED } from './prompts.js'
import { armMetrics, setupArm, speckitMetrics, SPECKIT_CORE_SKILLS } from './arms.js'
import { auditToolCalls } from './audit.js'
import { EXTRA_DENY_DIRS, NOFEEDBACK_WS_ROOT, CACHE_DIR, REPO_DIR, MODEL, SPECKIT_CONSTITUTION, SPECKIT_VERSION, OPENSPEC_VERSION, PLAYWRIGHT_BDD_VERSION, PLAYWRIGHT_VERSION, PROJECT, RESULTS_DIR, RUNS_DIR, WEB_BENCH } from './config.js'
import { fetchProject } from './fetch.js'
import { ensureGrader, type Grader, type GradeMode } from './grade.js'
import { runArm } from './orchestrator.js'
import { renderReport } from './report.js'
import { denyPaths, nofeedbackDeny, sandboxProfile } from './sandbox.js'
import type { AgentOutcome, ArmName, ArmState, AuditResult, RunMode, Task } from './types.js'
import { ARMS, emptyUsage } from './types.js'
import { extract, readVault, VaultKey, type Bundle } from './vault.js'
import { buildWorkspace, diffStats, git, resetTo, snapshot, workspacePaths } from './workspace.js'


function args(argv: string[]) {
  const out: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true'
  }
  return out
}

export function parseTasks(yamlText: string): Task[] {
  const list = YAML.parse(yamlText) as { id: string; description: string }[]
  return list.map((t, i) => ({ id: t.id, index: i + 1, description: String(t.description) }))
}

/** Projects keep their tasks in tasks.yml or tasks.jsonl (one JSON object per line). */
export function tasksFromBundle(bundle: Bundle): Task[] {
  if (bundle['project/tasks.yml']) return parseTasks(bundle['project/tasks.yml'].toString())
  const jsonl = bundle['project/tasks.jsonl']
  if (!jsonl) throw new Error('the project has neither tasks.yml nor tasks.jsonl')
  const list = jsonl.toString().split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as { id: string; description: string })
  return list.map((t, i) => ({ id: t.id, index: i + 1, description: String(t.description) }))
}

function userSkillNames(): string[] {
  const d = path.join(os.homedir(), '.claude', 'skills')
  return fs.existsSync(d) ? fs.readdirSync(d) : []
}

/** Checks the session's init event: no user skills, no MCP, and exactly the arm's own framework. */
export function initViolations(arm: ArmName, skills: string[], mcp: string[], userSkills: string[]): string[] {
  const v: string[] = []
  for (const s of userSkills) if (skills.includes(s)) v.push(`user skill loaded: ${s}`)
  if (mcp.length) v.push(`MCP servers loaded: ${mcp.join(',')}`)
  const has = {
    openspec: skills.some((s) => s.startsWith('openspec')),
    realspec: skills.includes('realspec'),
    speckit: skills.some((s) => s.startsWith('speckit-')),
  }
  const own: Record<ArmName, boolean> = {
    baseline: true,
    openspec: skills.includes('openspec-propose'),
    realspec: has.realspec,
    speckit: SPECKIT_CORE_SKILLS.every((s) => skills.includes(s)),
  }
  const foreign = (Object.keys(has) as (keyof typeof has)[]).filter((f) => f !== arm && has[f])
  if (!own[arm]) v.push(`${arm} arm is missing its own skills: ${skills.join(',')}`)
  if (foreign.length) v.push(`${arm} arm has other frameworks' skills (${foreign.join(',')}): ${skills.join(',')}`)
  return v
}

function version(cmd: string, a: string[]): string {
  const r = spawnSync(cmd, a, { encoding: 'utf8' })
  return (r.stdout || r.stderr).trim().split('\n')[0]
}

async function runCommand(opts: Record<string, string>) {
  const runId = opts['run-id'] ?? 'pilot'
  const runDir = path.join(RUNS_DIR, runId)
  fs.mkdirSync(runDir, { recursive: true })
  fs.writeFileSync(path.join(runDir, 'orchestrator.pid'), String(process.pid))
  const logFile = path.join(runDir, 'run.log')
  const log = (s: string) => {
    const line = `${new Date().toISOString()} ${s}`
    console.log(line)
    fs.appendFileSync(logFile, line + '\n')
  }
  const arms = (opts.arms ?? ARMS.join(',')).split(',') as ArmName[]
  const fake = opts['fake-agent']
  const mode: RunMode = opts.mode === 'nofeedback' ? 'nofeedback' : 'retry'
  const wsRoot = mode === 'nofeedback' ? path.join(NOFEEDBACK_WS_ROOT, runId) : undefined
  const gradeMode: GradeMode = opts['grade-mode'] === 'prod' ? 'prod' : 'dev'
  const regradeScope = opts.regrade === 'final' ? 'final' : 'all'

  fs.mkdirSync(CACHE_DIR, { recursive: true })
  const key = new VaultKey()
  const fetched = await fetchProject(PROJECT, key, log)
  const grader = await ensureGrader(PROJECT, fetched.publicDir, fetched.vaultFile, key, log)
  const bundle = readVault(fetched.vaultFile, key)
  let tasks = tasksFromBundle(bundle)
  if (opts.tasks) tasks = tasks.slice(0, Number(opts.tasks))
  log(`run ${runId}: ${tasks.length} tasks, arms ${arms.join(',')}, mode ${mode}, grading ${gradeMode}, regrade ${regradeScope}${fake ? `, fake agent ${fake}` : ''}${wsRoot ? `, workspaces in ${wsRoot}` : ''}`)

  const versions: Record<string, string> = {
    'web-bench commit': WEB_BENCH.commit,
    'web-bench tarball sha256': fetched.tarballSha256,
    model: MODEL,
    'claude code': version('claude', ['--version']),
    openspec: OPENSPEC_VERSION,
    'spec-kit': SPECKIT_VERSION,
    playwright: PLAYWRIGHT_VERSION,
    'playwright-bdd': PLAYWRIGHT_BDD_VERSION,
    node: process.version,
    realspec: git(REPO_DIR, ['rev-parse', 'HEAD']),
  }
  const userSkills = userSkillNames()

  for (const arm of arms) {
    const paths = workspacePaths(runDir, arm, wsRoot)
    const others = ARMS.filter((a) => a !== arm)
    const deny =
      mode === 'nofeedback'
        ? nofeedbackDeny({ repoDir: REPO_DIR, otherWorkspaces: others.map((a) => path.dirname(workspacePaths(runDir, a, wsRoot).ws)), scratchDirs: EXTRA_DENY_DIRS })
        : undefined
    const sandbox = deny ? sandboxProfile(deny) : undefined
    const forbidden = [CACHE_DIR, ...EXTRA_DENY_DIRS, ...others.map((a) => workspacePaths(runDir, a).armDir), ...(deny ? denyPaths(deny) : [])]
    let state: ArmState
    if (fs.existsSync(paths.stateFile)) {
      state = JSON.parse(fs.readFileSync(paths.stateFile, 'utf8'))
      if ((state.mode ?? 'retry') !== mode) throw new Error(`${arm}: run ${runId} was recorded in ${state.mode ?? 'retry'} mode, not ${mode}`)
      if ((state.gradeMode ?? 'dev') !== gradeMode) throw new Error(`${arm}: run ${runId} was graded in ${state.gradeMode ?? 'dev'} mode, not ${gradeMode}`)
      log(`${arm}: resuming (${state.attempts.length} attempts recorded, status ${state.status})`)
      if (state.status === 'stopped' && opts['retry-stopped'] === 'true') state.status = 'running'
    } else {
      log(`${arm}: building workspace`)
      await buildWorkspace({ publicDir: fetched.publicDir, paths, forbiddenPaths: forbidden, log })
      await setupArm(arm, paths.ws, log)
      state = { runId, arm, project: PROJECT, mode, gradeMode, status: 'running', attempts: [], versions }
      if (arm === 'speckit' && !fake) {
        log('speckit: constitution')
        const o = await runAgentAttempt({
          arm,
          ws: paths.ws,
          task: { id: 'setup-constitution', index: 0, description: '' },
          attempt: 1,
          transcriptDir: paths.transcripts,
          prompts: [`/speckit-constitution ${SPECKIT_CONSTITUTION}\n\n${UNATTENDED}`],
          sandboxProfile: sandbox,
        })
        const calls = o.transcripts.flatMap((t) => t.toolCalls)
        const a = auditToolCalls(calls, { workspace: paths.ws, forbiddenPaths: forbidden })
        for (const t of o.transcripts) if (t.init) a.violations.push(...initViolations(arm, t.init.skills, t.init.mcpServers, userSkills))
        state.setup = { usage: o.usage, audit: a, info: { ...o.info, timedOut: o.timedOut, rateLimited: o.rateLimited, constitution: speckitMetrics(paths.ws).constitution } }
        if (a.violations.length) {
          state.status = 'void'
          log(`speckit VOID during setup: ${a.violations.join('; ')}`)
        }
      }
      state.baseSnapshot = snapshot(paths.ws, 'base')
      fs.writeFileSync(paths.stateFile, JSON.stringify(state, null, 2))
    }
    const save = (s: ArmState) => fs.writeFileSync(paths.stateFile, JSON.stringify(s, null, 2))

    const runAgent = async (task: Task, attempt: 1 | 2, error?: string): Promise<AgentOutcome> => {
      if (fake) return fakeAgent(fake, paths.ws, task, bundle)
      return runAgentAttempt({ arm, ws: paths.ws, task, attempt, error, transcriptDir: paths.transcripts, sandboxProfile: sandbox })
    }
    const audit = (o: AgentOutcome): AuditResult => {
      const calls = o.transcripts.flatMap((t) => t.toolCalls)
      const r = auditToolCalls(calls, { workspace: paths.ws, forbiddenPaths: forbidden })
      for (const t of o.transcripts) {
        if (t.init) r.violations.push(...initViolations(arm, t.init.skills, t.init.mcpServers, userSkills))
        if (t.init && !state.initCheck) state.initCheck = t.init
      }
      return r
    }

    await runArm({
      tasks,
      state,
      runAgent,
      audit,
      grade: (task) => grader.grade(path.join(paths.ws, 'src'), task.index, gradeMode),
      snapshot: async (label) => snapshot(paths.ws, label),
      resetTo: async (sha) => resetTo(paths.ws, sha),
      baseSnapshot: async () => state.attempts.at(-1)?.snapshotAfter ?? state.baseSnapshot!,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      save,
      armMetrics: () => armMetrics(arm, paths.ws),
      diffStats: async (a, b) => diffStats(paths.ws, a, b),
      log,
    })
    log(`${arm}: ${state.status}`)
  }

  const regrade = await regradeAll(runDir, arms, grader, log, wsRoot, regradeScope)
  const regradeFile = path.join(runDir, 'regrade.json')
  fs.writeFileSync(regradeFile, JSON.stringify(mergeRegrade(fs.existsSync(regradeFile) ? fs.readFileSync(regradeFile, 'utf8') : undefined, regrade), null, 2))
  writeReport(runId, tasks.length)
  log('done')
}

/** The arms re-graded now replace their own entries; every other arm's entry stays as it was. */
export function mergeRegrade(existing: string | undefined, fresh: Record<string, unknown>): Record<string, unknown> {
  return { ...(existing ? JSON.parse(existing) : {}), ...fresh }
}

/**
 * Re-grade snapshots twice. Retry runs re-grade the passing snapshots and are
 * consistent when both re-grades pass too; nofeedback runs re-grade every
 * snapshot and are consistent when every hidden test keeps its status.
 */
async function regradeAll(runDir: string, arms: ArmName[], grader: Grader, log: (s: string) => void, wsRoot?: string, scope: 'all' | 'final' = 'all') {
  const out: Record<string, { checked: number; consistent: number; inconsistent: string[] }> = {}
  for (const arm of arms) {
    const paths = workspacePaths(runDir, arm, wsRoot)
    if (!fs.existsSync(paths.stateFile)) continue
    const state: ArmState = JSON.parse(fs.readFileSync(paths.stateFile, 'utf8'))
    const nofeedback = state.mode === 'nofeedback'
    const statuses = (tests: { file: string; title: string; status: string }[]) =>
      tests.map((t) => `${t.file} › ${t.title}=${t.status === 'passed' ? 'pass' : 'fail'}`).sort().join('\n')
    const r = { checked: 0, consistent: 0, inconsistent: [] as string[] }
    const graded = state.attempts.filter((x) => x.grade && x.snapshotAfter && (nofeedback || x.grade.passed))
    for (const a of scope === 'final' ? graded.slice(-1) : graded) {
      const tmp = fs.mkdtempSync(path.join(runDir, 'regrade-'))
      try {
        const tar = spawnSync('sh', ['-c', `git -C "${paths.ws}" archive ${a.snapshotAfter} src | tar -x -C "${tmp}"`])
        if (tar.status !== 0) throw new Error(`archive failed: ${tar.stderr}`)
        const failed: string[] = []
        for (let i = 0; i < 2; i++) {
          const g = await grader.grade(path.join(tmp, 'src'), a.taskIndex, state.gradeMode ?? 'dev')
          if (nofeedback) {
            if (g.kind !== a.grade!.kind || statuses(g.tests) !== statuses(a.grade!.tests)) {
              const before = new Set(statuses(a.grade!.tests).split('\n'))
              const changed = statuses(g.tests).split('\n').filter((x) => !before.has(x))
              failed.push(`run ${i + 1} ${g.kind} (recorded ${a.grade!.kind}): ${changed.join('; ') || 'test list differs'}`)
            }
            continue
          }
          if (!g.passed) failed.push(`run ${i + 1} ${g.kind}: ${g.tests.filter((t) => t.status !== 'passed' && t.status !== 'skipped').map((t) => `${t.file} › ${t.title} (${t.status})`).join('; ')}`)
        }
        r.checked++
        if (!failed.length) r.consistent++
        else r.inconsistent.push(`${a.task}#${a.attempt} — ${failed.join(' / ')}`)
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    }
    log(`regrade ${arm}: ${r.consistent}/${r.checked} consistent`)
    out[arm] = r
  }
  return out
}

/** A fake agent for the dry run: `gold` writes the reference solution, `noop` does nothing. */
function fakeAgent(mode: string, ws: string, task: Task, bundle: Bundle): AgentOutcome {
  if (mode === 'gold' && task.index === 1) {
    fs.rmSync(path.join(ws, 'src'), { recursive: true, force: true })
    extract(bundle, 'project/src', path.join(ws, 'src'))
  }
  return { transcripts: [], rawTranscriptFiles: [], usage: emptyUsage(), timedOut: false, rateLimited: false, exitCodes: [0] }
}

export const DEVIATIONS = [
  'The agent works in a workspace holding the project skeleton (package.json without the hidden-test utilities and test script, playwright.config.js, vite.config.ts, scripts/, .gitignore) with dependencies installed, not only the src/ files the official agent-server receives. This lets every arm start the app and run its own tests; it is the same for all arms.',
  'The agent sees the whole of src/, including the files .evalignore hides from the official agent (tsconfig.json, client/index.html).',
  'The agent is Claude Code (`claude -p`, Sonnet 5.5, subscription login) run directly in the workspace instead of through the HTTP agent-server.',
  'Every prompt adds two sentences after the task, the same for every arm: only src/ is evaluated and the dependencies in package.json are fixed (the official agent cannot change package.json at all), and the run is unattended, so the agent must never stop to ask for confirmation.',
  'The OpenSpec arm sends two fixed follow-up prompts in the same session ("Apply the change.", "Sync now (option 1), then archive."), because its propose skill stops after planning by design.',
  'Dependencies are the versions in Web-Bench\'s rush lockfile, installed with npm --legacy-peer-deps instead of rush/pnpm.',
  'The grading port is 3311 instead of a port allocated per run.',
  'Each attempt is limited to 45 minutes and 400 turns; the official harness has no such limit.',
  'The Spec Kit arm sends at least five prompts per attempt in one session (/speckit-specify with the task, then /speckit-plan, /speckit-tasks, /speckit-implement, /speckit-converge), and repeats implement and converge until converge reports converged, at most 10 rounds.',
  'The Spec Kit arm runs /speckit-constitution once before task-1 with a fixed, task-neutral prompt; its cost is reported under Setup, not under any task.',
  'The Spec Kit arm was run on its own, after the other three arms of the same run had finished; the Versions section shows where versions differ.',
]

/** How a nofeedback run departs further from Web-Bench, on top of DEVIATIONS. */
export const NOFEEDBACK_DEVIATIONS = [
  'No feedback: every task gets exactly one attempt, the error context is never sent, and the agent is never told whether a task passed. The run goes on to the next task from the agent\'s own code whatever the grade, so all 20 tasks are attempted. Web-Bench retries a failed task once with the error context and stops after a second failure.',
  'Each task is graded after the agent finishes (task-1..n tests, as in Web-Bench), and the result is only recorded, outside the agent\'s reach.',
  'The agents\' workspaces live outside the repository, and every `claude -p` runs under macOS sandbox-exec, which denies reading or writing the repository (reports, run records, grader), the other arms\' workspaces and the operator\'s Claude Code session files.',
  'The RealSpec skill is the version that plans each task with a flowchart and covers every path with tagged scenarios, written after the earlier pilots.',
]

function writeReport(runId: string, totalTasks: number) {
  const runDir = path.join(RUNS_DIR, runId)
  const arms: ArmState[] = []
  for (const arm of ARMS) {
    const f = workspacePaths(runDir, arm).stateFile
    if (fs.existsSync(f)) arms.push(JSON.parse(fs.readFileSync(f, 'utf8')))
  }
  const regradeFile = path.join(runDir, 'regrade.json')
  const regrade = fs.existsSync(regradeFile) ? JSON.parse(fs.readFileSync(regradeFile, 'utf8')) : undefined
  const nofeedback = arms.some((s) => s.mode === 'nofeedback')
  const md = renderReport({
    title: `Web-Bench ${PROJECT} — ${arms.map((s) => s.arm).join(' vs ')}${nofeedback ? ', no feedback' : ''} (${runId})`,
    project: PROJECT,
    totalTasks,
    arms,
    versions: arms[0]?.versions ?? {},
    deviations: nofeedback ? [...DEVIATIONS.filter((d) => !d.startsWith('The Spec Kit arm was run on its own')), ...NOFEEDBACK_DEVIATIONS] : DEVIATIONS,
    regrade,
  })
  fs.mkdirSync(RESULTS_DIR, { recursive: true })
  fs.writeFileSync(path.join(RESULTS_DIR, `${runId}.md`), md)
  fs.writeFileSync(path.join(RESULTS_DIR, `${runId}.json`), JSON.stringify({ arms, regrade }, null, 2))
}

/** Re-grades recorded snapshots `times` more times; writes recheck-<arm>.json with each test's pass count. */
async function recheckCommand(opts: Record<string, string>) {
  const runId = opts['run-id']
  const arm = opts.arm as ArmName
  const times = Number(opts.times ?? 5)
  const mode: GradeMode = opts['grade-mode'] === 'prod' ? 'prod' : 'dev'
  const runDir = path.join(RUNS_DIR, runId)
  const log = (s: string) => console.log(`${new Date().toISOString()} ${s}`)
  const key = new VaultKey()
  const fetched = await fetchProject(PROJECT, key, log)
  const grader = await ensureGrader(PROJECT, fetched.publicDir, fetched.vaultFile, key, log)
  const state: ArmState = JSON.parse(fs.readFileSync(workspacePaths(runDir, arm).stateFile, 'utf8'))
  const wsRoot = state.mode === 'nofeedback' ? path.join(NOFEEDBACK_WS_ROOT, runId) : undefined
  const ws = workspacePaths(runDir, arm, wsRoot).ws
  const out: Record<string, { runs: number; mode: GradeMode; kinds: string[]; recorded: Record<string, boolean>; passes: Record<string, number> }> = {}
  for (const n of opts.tasks.split(',').map(Number)) {
    const a = state.attempts.filter((x) => x.taskIndex === n && x.snapshotAfter).at(-1)!
    const tmp = fs.mkdtempSync(path.join(runDir, 'recheck-'))
    try {
      const tar = spawnSync('sh', ['-c', `git -C "${ws}" archive ${a.snapshotAfter} src | tar -x -C "${tmp}"`])
      if (tar.status !== 0) throw new Error(`archive failed: ${tar.stderr}`)
      const passes: Record<string, number> = {}
      const kinds: string[] = []
      for (let i = 0; i < times; i++) {
        const g = await grader.grade(path.join(tmp, 'src'), n, mode)
        kinds.push(g.kind)
        if (g.kind === 'build-failed' || (g.tests.length === 0 && g.error)) log(`${arm} task-${n} ${mode}: ${g.kind}: ${g.error.split('\n').slice(0, 12).join(' / ').slice(0, 600)}`)
        for (const t of g.tests) passes[`${t.file} › ${t.title}`] = (passes[`${t.file} › ${t.title}`] ?? 0) + (t.status === 'passed' ? 1 : 0)
        log(`${arm} task-${n} recheck ${i + 1}/${times} (${mode}): ${g.kind}, ${g.tests.filter((t) => t.status === 'passed').length}/${g.tests.length}`)
      }
      const recorded = Object.fromEntries(a.grade!.tests.map((t) => [`${t.file} › ${t.title}`, t.status === 'passed']))
      out[`task-${n}`] = { runs: times, mode, kinds, recorded, passes }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
  const outFile = path.join(runDir, `recheck-${arm}${mode === 'prod' ? '-prod' : ''}.json`)
  const previous = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')) : {}
  fs.writeFileSync(outFile, JSON.stringify({ ...previous, ...out }, null, 2))
  for (const [task, r] of Object.entries(out)) {
    for (const [test, p] of Object.entries(r.passes)) if (p !== 0 && p !== r.runs || (p === r.runs) !== r.recorded[test]) log(`${task} ${test}: recorded ${r.recorded[test] ? 'pass' : 'fail'}, passed ${p}/${r.runs}`)
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  const opts = args(rest)
  if (cmd === 'run') await runCommand(opts)
  else if (cmd === 'recheck') await recheckCommand(opts)
  else if (cmd === 'report') writeReport(opts['run-id'] ?? 'pilot', Number(opts.tasks ?? 20))
  else {
    console.error('usage: cli.ts run|report --run-id <id>')
    process.exit(2)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
