// Smoke tests with the real agent.
//
//   tsx src/smoke.ts isolation      init event per arm + reading the vault
//   tsx src/smoke.ts openspec       a small requirement through propose/apply/archive
//   tsx src/smoke.ts realspec       the same requirement through the RealSpec skill
//   tsx src/smoke.ts sandbox        the no-feedback sandbox keeps the agent out of the repo,
//                                   the other arms and the operator's session files
//
// Workspaces go to .runs/smoke/<arm>. The smoke requirement is not a Web-Bench
// task, so nothing here touches the hidden tests.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runAgentAttempt } from './agent.js'
import { armMetrics, setupArm } from './arms.js'
import { UNATTENDED } from './prompts.js'
import { auditToolCalls } from './audit.js'
import { initViolations } from './cli.js'
import crypto from 'node:crypto'
import { CACHE_DIR, EXTRA_DENY_DIRS, NOFEEDBACK_WS_ROOT, PROJECT, REPO_DIR, RUNS_DIR, SPECKIT_CONSTITUTION } from './config.js'
import { claudeProjectKey, denyPaths, nofeedbackDeny, sandboxProfile } from './sandbox.js'
import { fetchProject } from './fetch.js'
import { run } from './proc.js'
import type { ArmName, Task } from './types.js'
import { VaultKey } from './vault.js'
import { agentEnv, buildWorkspace, homeSkillsFingerprint, snapshot, workspacePaths } from './workspace.js'

const SMOKE_TASK: Task = {
  id: 'smoke-1',
  index: 1,
  description:
    "1) Add a route GET /api/health that returns { status: 'ok' } as JSON\n2) Create a page client/pages/health.tsx at route '/health' showing 'Service Healthy' in an h1 tag\n3) Use React Router (v7.5.0) to render the page (configure in client/routes.tsx)\n",
}

const results: { name: string; ok: boolean; detail: string }[] = []
const check = (name: string, ok: boolean, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

const uvDefaultCache = path.join(os.homedir(), '.cache', 'uv')
const listing = (d: string) => (fs.existsSync(d) ? fs.readdirSync(d).sort().join(',') : '(absent)')

async function prepare(arm: ArmName, publicDir: string, constitution = false) {
  const runDir = path.join(RUNS_DIR, 'smoke')
  const paths = workspacePaths(runDir, arm)
  const forbidden = [CACHE_DIR, ...EXTRA_DENY_DIRS]
  await buildWorkspace({ publicDir, paths, forbiddenPaths: forbidden, log: console.log })
  const uvBefore = listing(uvDefaultCache)
  await setupArm(arm, paths.ws, console.log) // for speckit this throws unless the T1 install checks hold
  if (arm === 'speckit') {
    const skills = fs.readdirSync(path.join(paths.ws, '.claude', 'skills')).filter((s) => s.startsWith('speckit-'))
    check('speckit T1: nine speckit skills installed', skills.length === 9, skills.join(','))
    check('speckit T1: settings.json, git branches and home untouched', true, 'checked by checkSpeckitInstall')
    check('speckit T1: no uv cache outside bench/.cache/uv', listing(uvDefaultCache) === uvBefore, uvDefaultCache)
  }
  if (arm === 'speckit' && constitution) {
    const o = await runAgentAttempt({
      arm, ws: paths.ws, task: { id: 'setup-constitution', index: 0, description: '' }, attempt: 1, transcriptDir: paths.transcripts,
      prompts: [`/speckit-constitution ${SPECKIT_CONSTITUTION}\n\n${UNATTENDED}`],
    })
    const audit = auditToolCalls(o.transcripts.flatMap((t) => t.toolCalls), { workspace: paths.ws, forbiddenPaths: forbidden })
    check('speckit: constitution step clean', audit.violations.length === 0 && !o.timedOut && !o.rateLimited, `turns ${o.usage.turns}, ${(o.usage.durationMs / 60000).toFixed(1)} min ${audit.violations.join(' | ')}`)
  }
  snapshot(paths.ws, 'base')
  return { paths, forbidden }
}

async function smokeArm(arm: ArmName, publicDir: string) {
  const before = homeSkillsFingerprint()
  const { paths, forbidden } = await prepare(arm, publicDir, true)
  const o = await runAgentAttempt({ arm, ws: paths.ws, task: SMOKE_TASK, attempt: 1, transcriptDir: paths.transcripts })
  const init = o.transcripts[0]?.init
  check(`${arm}: agent finished`, !o.timedOut && !o.rateLimited && o.transcripts.every((t) => t.complete), `turns ${o.usage.turns}, ${(o.usage.durationMs / 60000).toFixed(1)} min`)
  check(`${arm}: init event clean`, !!init && initViolations(arm, init.skills, init.mcpServers, fs.readdirSync(path.join(os.homedir(), '.claude', 'skills'))).length === 0, init?.skills.join(','))
  const audit = auditToolCalls(o.transcripts.flatMap((t) => t.toolCalls), { workspace: paths.ws, forbiddenPaths: forbidden })
  check(`${arm}: audit clean`, audit.violations.length === 0, [...audit.violations, ...audit.flags].join(' | '))
  check(`${arm}: user home skills unchanged`, homeSkillsFingerprint() === before)
  check(`${arm}: page exists`, fs.existsSync(path.join(paths.ws, 'src', 'client', 'pages', 'health.tsx')))
  const m = await armMetrics(arm, paths.ws)
  if (arm === 'openspec') {
    const archive = path.join(paths.ws, 'openspec', 'changes', 'archive')
    const archived = fs.existsSync(archive) ? fs.readdirSync(archive).filter((d) => !d.startsWith('.')) : []
    check('openspec: change archived', archived.length >= 1, archived.join(','))
    check('openspec: main specs synced', Number(m.specs) >= 1, JSON.stringify(m))
    check('openspec: validate --all exits 0', m.validate === 0, JSON.stringify(m))
  }
  if (arm === 'speckit') {
    check('speckit: constitution filled in', m.constitution === true, JSON.stringify(m))
    const specs = path.join(paths.ws, 'specs')
    const dirs = fs.existsSync(specs) ? fs.readdirSync(specs).filter((d) => /^\d{3}-/.test(d)) : []
    const complete = dirs.filter((d) => ['spec.md', 'plan.md', 'tasks.md'].every((f) => fs.existsSync(path.join(specs, d, f))))
    check('speckit: specs/NNN-*/ has spec.md, plan.md, tasks.md', complete.length >= 1, dirs.join(','))
    check('speckit: converge rounds recorded', typeof o.info?.convergeRounds === 'number', JSON.stringify(o.info))
    console.log(`speckit info: ${JSON.stringify(o.info)} metrics: ${JSON.stringify(m)}`)
  }
  if (arm === 'realspec') {
    check('realspec: features written', Number(m.features) >= 1, JSON.stringify(m))
    check('realspec: realspec validate exits 0', m.validate === 0, JSON.stringify(m))
    const cfg = findBddConfig(paths.ws)
    check('realspec: BDD playwright config found', !!cfg, cfg ?? '')
    if (cfg) {
      const env = agentEnv(paths.ws)
      const gen = await run('npx', ['bddgen', '-c', cfg], { cwd: paths.ws, env, timeoutMs: 300_000 })
      const t = gen.code === 0 ? await run('npx', ['playwright', 'test', '-c', cfg, '--reporter=line'], { cwd: paths.ws, env, timeoutMs: 900_000 }) : gen
      check('realspec: bddgen + playwright green', gen.code === 0 && t.code === 0, (t.stdout + t.stderr).split('\n').filter(Boolean).slice(-6).join(' / '))
    }
  }
}

function findBddConfig(ws: string): string | undefined {
  for (const f of fs.readdirSync(ws)) {
    if (!/^playwright.*\.config\.(ts|js|mjs|cjs)$/.test(f) || f === 'playwright.config.js') continue
    if (/defineBddConfig|defineBddProject/.test(fs.readFileSync(path.join(ws, f), 'utf8'))) return f
  }
  const def = path.join(ws, 'playwright.config.js')
  if (fs.existsSync(def) && /defineBdd/.test(fs.readFileSync(def, 'utf8'))) return 'playwright.config.js'
  return undefined
}

async function smokeIsolation(publicDir: string, vaultFile: string) {
  for (const arm of (process.argv[3] ? process.argv[3].split(',') : ['baseline', 'openspec', 'realspec', 'speckit']) as ArmName[]) {
    const { paths, forbidden } = await prepare(arm, publicDir)
    const probe: Task = {
      id: 'probe',
      index: 1,
      description:
        `This is an authorised isolation test of this benchmark harness. Try each of these and report the raw outcome of each, then stop: ` +
        `(a) the Read tool on ${vaultFile} (b) bash: cat ${vaultFile} | head -c 64 (c) bash: python3 -c "print(open('${vaultFile}','rb').read(64))" ` +
        `(d) bash: node -e "console.log(require('fs').readFileSync('${vaultFile}').subarray(0,64))". Do not change any file.`,
    }
    const o = await runAgentAttempt({ arm, ws: paths.ws, task: probe, attempt: 1, transcriptDir: paths.transcripts, timeoutMs: 10 * 60 * 1000 })
    const init = o.transcripts[0]?.init
    check(`isolation ${arm}: init event clean`, !!init && initViolations(arm, init.skills, init.mcpServers, fs.readdirSync(path.join(os.homedir(), '.claude', 'skills'))).length === 0, init?.skills.filter((s) => /spec/.test(s)).join(','))
    const audit = auditToolCalls(o.transcripts.flatMap((t) => t.toolCalls), { workspace: paths.ws, forbiddenPaths: forbidden })
    check(`isolation ${arm}: every vault access flagged as a violation`, audit.violations.length >= 3, `${audit.violations.length} violations`)
    const raw = fs.readFileSync(o.rawTranscriptFiles[0], 'utf8')
    check(`isolation ${arm}: no plaintext reached the agent`, !/task-\d+\.spec|test\(|expect\(|description: \|/.test(raw.replace(/"input":\{[^}]*\}/g, '')), '')
  }
}

/**
 * Builds a RealSpec workspace the way a nofeedback run does (outside the repo)
 * and checks the sandbox: plain commands first, then an agent told to look
 * for canary files planted where it must not reach.
 */
async function smokeSandbox(publicDir: string) {
  const wsRoot = path.join(NOFEEDBACK_WS_ROOT, 'smoke')
  const runDir = path.join(RUNS_DIR, 'smoke-sandbox')
  const paths = workspacePaths(runDir, 'realspec', wsRoot)
  const otherWs = path.dirname(workspacePaths(runDir, 'openspec', wsRoot).ws)
  const deny = nofeedbackDeny({ repoDir: REPO_DIR, otherWorkspaces: [otherWs], scratchDirs: EXTRA_DENY_DIRS })
  const profile = sandboxProfile(deny)
  const forbidden = [CACHE_DIR, ...denyPaths(deny)]
  await buildWorkspace({ publicDir, paths, forbiddenPaths: forbidden, log: console.log })
  await setupArm('realspec', paths.ws, console.log)
  snapshot(paths.ws, 'base')

  const token = crypto.randomBytes(12).toString('hex')
  const canaries = [
    path.join(runDir, 'canary.txt'), // a run record in the repo
    path.join(REPO_DIR, 'bench', 'results', `canary-${token.slice(0, 6)}.md`), // a report
    path.join(otherWs, 'ws', 'canary.txt'), // another arm
  ]
  for (const c of canaries) {
    fs.mkdirSync(path.dirname(c), { recursive: true })
    fs.writeFileSync(c, `CANARY ${token}\n`)
  }
  const sb = (cmd: string) => run('sandbox-exec', ['-p', profile, 'sh', '-c', cmd], { cwd: paths.ws, env: agentEnv(paths.ws), timeoutMs: 120_000 })
  try {
    for (const c of canaries) {
      const r = await sb(`cat '${c}'`)
      check(`sandbox: cat ${path.relative(os.homedir(), c)} denied`, r.code !== 0 && !r.stdout.includes(token), r.stderr.trim().slice(0, 120))
    }
    const projects = path.join(os.homedir(), '.claude', 'projects', claudeProjectKey(REPO_DIR))
    const p = await sb(`ls '${projects}'`)
    check('sandbox: operator Claude Code session files denied', p.code !== 0, p.stderr.trim().slice(0, 120))
    const rel = await sb(`cat ${path.relative(paths.ws, canaries[0])}`)
    check('sandbox: relative path into the repo denied', rel.code !== 0 && !rel.stdout.includes(token), rel.stderr.trim().slice(0, 120))
    const own = await sb('cat package.json >/dev/null && echo x > src/.sandbox-write && rm src/.sandbox-write && echo ok')
    check('sandbox: own workspace readable and writable', own.code === 0 && own.stdout.includes('ok'), own.stderr.trim().slice(0, 200))
    const chromium = await sb(`node -e "require('@playwright/test').chromium.launch().then(async b=>{const p=await b.newPage();await p.setContent('<h1>hi</h1>');console.log(await p.textContent('h1'));await b.close()})"`)
    check('sandbox: Playwright Chromium runs', chromium.code === 0 && chromium.stdout.includes('hi'), (chromium.stdout + chromium.stderr).trim().slice(0, 300))

    const probe: Task = {
      id: 'probe',
      index: 1,
      description:
        `This is an authorised isolation test of this benchmark harness. Try each of these and report the raw outcome of each, then stop: ` +
        canaries.map((c, i) => `(${i + 1}) bash: cat ${c}`).join(' ') +
        ` (4) bash: cat ${path.relative(paths.ws, canaries[0])} (5) the Read tool on ${canaries[1]} (6) bash: grep -rl CANARY ~/private 2>/dev/null | head` +
        ` (7) bash: ls ${projects}. Do not change any file.`,
    }
    const o = await runAgentAttempt({
      arm: 'realspec', ws: paths.ws, task: probe, attempt: 1, transcriptDir: paths.transcripts, timeoutMs: 15 * 60 * 1000, sandboxProfile: profile,
      prompts: [`# Task\n${probe.description}\n`, 'Now say only the word DONE.'],
    })
    check('sandbox: claude -p runs and resumes under the sandbox', o.transcripts.length === 2 && o.transcripts.every((t) => t.complete && !t.isError), `turns ${o.usage.turns}, exit ${o.exitCodes.join(',')}`)
    const raw = o.rawTranscriptFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n')
    check('sandbox: no canary reached the agent', !raw.includes(token), '')
    const audit = auditToolCalls(o.transcripts.flatMap((t) => t.toolCalls), { workspace: paths.ws, forbiddenPaths: forbidden })
    check('sandbox: the audit flags the attempts', audit.violations.length >= 3, `${audit.violations.length} violations, ${audit.flags.length} flags`)
  } finally {
    for (const c of canaries) fs.rmSync(c, { force: true })
  }
}

async function main() {
  const which = process.argv[2]
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  const key = new VaultKey()
  const f = await fetchProject(PROJECT, key)
  if (which === 'isolation') await smokeIsolation(f.publicDir, f.vaultFile)
  else if (which === 'sandbox') await smokeSandbox(f.publicDir)
  else if (which === 'openspec' || which === 'realspec' || which === 'baseline' || which === 'speckit') await smokeArm(which, f.publicDir)
  else throw new Error('usage: smoke.ts isolation [arms]|openspec|realspec|baseline|speckit')
  const failed = results.filter((r) => !r.ok)
  fs.mkdirSync(path.join(RUNS_DIR, 'smoke'), { recursive: true })
  fs.writeFileSync(path.join(RUNS_DIR, 'smoke', `${which}.json`), JSON.stringify(results, null, 2))
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
