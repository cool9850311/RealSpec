// What each arm installs into its workspace, and what it measures after an attempt.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BENCH_DIR, CACHE_DIR, OPENSPEC_VERSION, PLAYWRIGHT_BDD_VERSION, REPO_DIR, SPECKIT_VERSION } from './config.js'
import { run } from './proc.js'
import type { ArmName } from './types.js'
import { agentEnv, git, homeSkillsFingerprint } from './workspace.js'

const REFERENCE_DIR = '.realspec-reference'

/** RealSpec material the agent may read: the standard and one example's spec and step code. */
export const REALSPEC_REFERENCE: [string, string][] = [
  ['README.md', 'README.md'],
  ['examples/README.md', 'examples/README.md'],
  ['examples/minimart-go-nuxt/spec', 'examples/minimart-go-nuxt/spec'],
  ['examples/minimart-go-nuxt/frontend/playwright.config.ts', 'examples/minimart-go-nuxt/frontend/playwright.config.ts'],
  ['examples/minimart-go-nuxt/frontend/tests/e2e', 'examples/minimart-go-nuxt/frontend/tests/e2e'],
  ['examples/minimart-go-nuxt/backend/src/test', 'examples/minimart-go-nuxt/backend/src/test'],
]

async function npm(ws: string, args: string[]) {
  const r = await run('npm', args, { cwd: ws, env: agentEnv(ws), timeoutMs: 15 * 60 * 1000 })
  if (r.code !== 0) throw new Error(`npm ${args.join(' ')} failed:\n${r.stderr.slice(-3000)}`)
}

let realspecTarball: string | undefined
async function packRealspec(): Promise<string> {
  if (realspecTarball) return realspecTarball
  const b = await run('npm', ['run', 'build', '-w', '@realspec/cli'], { cwd: REPO_DIR, timeoutMs: 5 * 60 * 1000 })
  if (b.code !== 0) throw new Error(`realspec build failed: ${b.stderr}`)
  const outDir = path.join(BENCH_DIR, '.cache', 'pack')
  fs.mkdirSync(outDir, { recursive: true })
  const p = await run('npm', ['pack', '--pack-destination', outDir, path.join(REPO_DIR, 'packages', 'cli')], { cwd: REPO_DIR })
  if (p.code !== 0) throw new Error(`npm pack failed: ${p.stderr}`)
  realspecTarball = path.join(outDir, p.stdout.trim().split('\n').at(-1)!)
  return realspecTarball
}

export async function setupArm(arm: ArmName, ws: string, log: (s: string) => void = () => {}): Promise<void> {
  if (arm === 'openspec') {
    const before = homeSkillsFingerprint()
    await npm(ws, ['install', '-D', `@fission-ai/openspec@${OPENSPEC_VERSION}`, '--legacy-peer-deps', '--no-audit', '--no-fund'])
    // A throwaway HOME as a second guard: init must not write anywhere but the workspace.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-home-'))
    const env = { ...agentEnv(ws), HOME: home, CI: '1' }
    const r = await run(path.join(ws, 'node_modules', '.bin', 'openspec'), ['init', '--tools', 'claude', '--scope', 'project', '--no-animation'], { cwd: ws, env, timeoutMs: 120_000 })
    fs.rmSync(home, { recursive: true, force: true })
    if (r.code !== 0) throw new Error(`openspec init failed:\n${r.stdout}\n${r.stderr}`)
    if (homeSkillsFingerprint() !== before) throw new Error('openspec init changed the user home skills')
    log('openspec initialised (project scope)')
  } else if (arm === 'speckit') {
    const before = homeSkillsFingerprint()
    const settings = path.join(ws, '.claude', 'settings.json')
    const settingsBefore = fs.readFileSync(settings, 'utf8')
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'speckit-home-'))
    const env = { ...agentEnv(ws), HOME: home, UV_CACHE_DIR: path.join(CACHE_DIR, 'uv'), UV_TOOL_DIR: path.join(CACHE_DIR, 'uv-tools'), CI: '1' }
    const r = await run(
      'uvx',
      ['--from', `specify-cli==${SPECKIT_VERSION}`, 'specify', 'init', '--here', '--force', '--integration', 'claude', '--script', 'sh', '--non-interactive', '--ignore-agent-tools'],
      { cwd: ws, env, timeoutMs: 600_000 },
    )
    const homeWrites = fs.readdirSync(home)
    fs.rmSync(home, { recursive: true, force: true })
    if (r.code !== 0) throw new Error(`specify init failed:\n${r.stdout.slice(-3000)}\n${r.stderr.slice(-3000)}`)
    checkSpeckitInstall(ws, { settingsBefore, homeBefore: before, homeWrites })
    log(`spec-kit ${SPECKIT_VERSION} initialised (claude integration)`)
  } else if (arm === 'realspec') {
    // The tarball is copied into the workspace so package.json names a path
    // inside it: an `npm install` the agent runs later works without reaching
    // the repository (which nofeedback runs sandbox away).
    const packed = await packRealspec()
    const vendored = path.join(REFERENCE_DIR, path.basename(packed))
    fs.mkdirSync(path.join(ws, REFERENCE_DIR), { recursive: true })
    fs.copyFileSync(packed, path.join(ws, vendored))
    await npm(ws, ['install', '-D', `./${vendored}`, `playwright-bdd@${PLAYWRIGHT_BDD_VERSION}`, '--legacy-peer-deps', '--no-audit', '--no-fund'])
    const skillDir = path.join(ws, '.claude', 'skills', 'realspec')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.copyFileSync(path.join(BENCH_DIR, 'arms', 'realspec', 'skill', 'SKILL.md'), path.join(skillDir, 'SKILL.md'))
    const ref = path.join(ws, REFERENCE_DIR)
    for (const [from, to] of REALSPEC_REFERENCE) {
      fs.cpSync(path.join(REPO_DIR, from), path.join(ref, to), {
        recursive: true,
        filter: (s) => !/(^|\/)node_modules(\/|$)/.test(s) && !/(^|\/)harness(\/|$)/.test(path.relative(REPO_DIR, s)),
      })
    }
    log('realspec skill, CLI and reference installed')
  }
}

const count = (dir: string, re: RegExp): number => {
  if (!fs.existsSync(dir)) return 0
  let n = 0
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile() && re.test(e.name)) n++
  }
  return n
}

const grepCount = (dir: string, fileRe: RegExp, lineRe: RegExp): number => {
  if (!fs.existsSync(dir)) return 0
  let n = 0
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile() || !fileRe.test(e.name)) continue
    const p = path.join((e as any).parentPath ?? (e as any).path, e.name)
    n += fs.readFileSync(p, 'utf8').split('\n').filter((l) => lineRe.test(l)).length
  }
  return n
}

export const SPECKIT_CORE_SKILLS = ['speckit-constitution', 'speckit-specify', 'speckit-plan', 'speckit-tasks', 'speckit-implement', 'speckit-converge']

/** Throws unless `specify init` installed its skills and touched nothing else of ours. */
export function checkSpeckitInstall(ws: string, o: { settingsBefore: string; homeBefore: string; homeWrites: string[] }) {
  const problems: string[] = []
  const skills = path.join(ws, '.claude', 'skills')
  const installed = fs.existsSync(skills) ? fs.readdirSync(skills) : []
  for (const s of SPECKIT_CORE_SKILLS) if (!installed.includes(s)) problems.push(`missing skill ${s}`)
  if (fs.readFileSync(path.join(ws, '.claude', 'settings.json'), 'utf8') !== o.settingsBefore) problems.push('.claude/settings.json changed')
  if (homeSkillsFingerprint() !== o.homeBefore) problems.push('user home skills changed')
  if (o.homeWrites.length) problems.push(`wrote into HOME: ${o.homeWrites.join(',')}`)
  if (fs.existsSync(path.join(ws, '.git', 'HEAD'))) {
    const branches = git(ws, ['branch', '--list']).split('\n').filter(Boolean)
    if (branches.length > 1) problems.push(`created git branches: ${branches.join(',')}`)
  }
  if (problems.length) throw new Error(`spec-kit install check failed: ${problems.join('; ')}`)
}

function walkFiles(dir: string, name: RegExp): string[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && name.test(e.name))
    .map((e) => path.join((e as any).parentPath ?? (e as any).path, e.name))
}

export function speckitMetrics(ws: string): Record<string, unknown> {
  const specs = path.join(ws, 'specs')
  const features = fs.existsSync(specs) ? fs.readdirSync(specs, { withFileTypes: true }).filter((e) => e.isDirectory()).length : 0
  let tasks = 0
  let done = 0
  for (const f of walkFiles(specs, /^tasks\.md$/)) {
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
      if (/^\s*- \[ \]/.test(l)) tasks++
      else if (/^\s*- \[[xX]\]/.test(l)) {
        tasks++
        done++
      }
    }
  }
  let clarifications = 0
  for (const f of walkFiles(specs, /^spec\.md$/)) clarifications += (fs.readFileSync(f, 'utf8').match(/\[NEEDS CLARIFICATION/g) ?? []).length
  const constitution = path.join(ws, '.specify', 'memory', 'constitution.md')
  const ratified = fs.existsSync(constitution) && !/\[(?:PROJECT_NAME|PRINCIPLE_\d+_NAME)\]/.test(fs.readFileSync(constitution, 'utf8'))
  return { specs: features, tasks, tasksDone: done, clarifications, constitution: ratified }
}

/** Measured after every attempt; recorded only, never part of the grade. */
export async function armMetrics(arm: ArmName, ws: string): Promise<Record<string, unknown>> {
  const env = agentEnv(ws)
  if (arm === 'realspec') {
    const bdd = path.join(ws, 'spec', 'bdd')
    const format = path.join(bdd, 'format.yml')
    if (!fs.existsSync(format)) return { validate: 'no-spec' }
    const features: string[] = []
    for (const e of fs.readdirSync(bdd, { withFileTypes: true, recursive: true })) {
      if (e.isFile() && e.name.endsWith('.feature')) features.push(path.join((e as any).parentPath ?? (e as any).path, e.name))
    }
    const r = features.length
      ? await run(path.join(ws, 'node_modules', '.bin', 'realspec'), ['validate', '--format', format, ...features], { cwd: ws, env, timeoutMs: 120_000 })
      : { code: -1 }
    return {
      validate: r.code,
      features: features.length,
      scenarios: grepCount(bdd, /\.feature$/, /^\s*Scenario( Outline)?:/),
      registrySteps: grepCount(bdd, /^format\.yml$/, /^\s*- id:/),
    }
  }
  if (arm === 'speckit') return speckitMetrics(ws)
  if (arm === 'openspec') {
    const os_ = path.join(ws, 'openspec')
    const bin = path.join(ws, 'node_modules', '.bin', 'openspec')
    // --strict also fails on warnings, among them the placeholder Purpose that
    // `openspec archive` itself writes for a new capability; both are recorded.
    const r = await run(bin, ['validate', '--all', '--json', '--no-interactive'], { cwd: ws, env, timeoutMs: 120_000 })
    const strict = await run(bin, ['validate', '--all', '--strict', '--json', '--no-interactive'], { cwd: ws, env, timeoutMs: 120_000 })
    const archive = path.join(os_, 'changes', 'archive')
    const active = fs.existsSync(path.join(os_, 'changes')) ? fs.readdirSync(path.join(os_, 'changes')).filter((d) => d !== 'archive' && !d.startsWith('.')).length : 0
    return {
      validate: r.code,
      validateStrict: strict.code,
      specs: count(path.join(os_, 'specs'), /^spec\.md$/),
      requirements: grepCount(path.join(os_, 'specs'), /^spec\.md$/, /^###\s+Requirement:/),
      archived: fs.existsSync(archive) ? fs.readdirSync(archive).filter((d) => !d.startsWith('.')).length : 0,
      activeChanges: active,
    }
  }
  return {}
}
