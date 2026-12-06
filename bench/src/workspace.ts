// Build one arm's workspace from the public skeleton, and git snapshots of it.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { DISALLOWED_TOOLS, VISIBLE_ROOT_FILES } from './config.js'
import type { PackageJson } from './lockfile.js'
import { run } from './proc.js'
import type { ArmName } from './types.js'

export interface WorkspacePaths {
  armDir: string
  ws: string
  transcripts: string
  stateFile: string
}

/**
 * An arm's directories. The workspace sits in armDir unless wsRoot is given:
 * nofeedback runs put it outside the repository, away from the arm's own
 * state, transcripts and grades, which stay in armDir.
 */
export const workspacePaths = (runDir: string, arm: ArmName, wsRoot?: string): WorkspacePaths => {
  const armDir = path.join(runDir, arm)
  const ws = wsRoot ? path.join(wsRoot, arm, 'ws') : path.join(armDir, 'ws')
  return { armDir, ws, transcripts: path.join(armDir, 'transcripts'), stateFile: path.join(armDir, 'state.json') }
}

const GITIGNORE_EXTRA = ['node_modules/', 'public/', 'test.sqlite', 'test-results/', 'playwright-report/', '.features-gen/', '*.tsbuildinfo']

/** The workspace's package.json: no hidden-test utilities, no test script, a neutral name. */
export function workspacePackageJson(pub: PackageJson): PackageJson {
  const pkg: PackageJson = JSON.parse(JSON.stringify(pub))
  pkg.name = 'app'
  for (const sec of ['dependencies', 'devDependencies'] as const) {
    for (const k of Object.keys(pkg[sec] ?? {})) if (k.startsWith('@web-bench/')) delete pkg[sec]![k]
  }
  if (pkg.scripts) {
    delete pkg.scripts.test
    delete pkg.scripts['src:test']
  }
  return pkg
}

export function claudeSettings(forbiddenPaths: string[]) {
  const deny: string[] = []
  for (const p of forbiddenPaths) for (const tool of ['Read', 'Grep', 'Glob', 'Edit', 'Write']) deny.push(`${tool}(/${p}/**)`)
  deny.push(...DISALLOWED_TOOLS)
  return { permissions: { deny } }
}

export function git(ws: string, args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.name=bench', '-c', 'user.email=bench@localhost', '-c', 'commit.gpgsign=false', ...args], {
    cwd: ws,
    encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

export function snapshot(ws: string, label: string): string {
  git(ws, ['add', '-A'])
  git(ws, ['commit', '--allow-empty', '--no-verify', '-q', '-m', label])
  return git(ws, ['rev-parse', 'HEAD'])
}

export function resetTo(ws: string, sha: string) {
  git(ws, ['reset', '--hard', '-q', sha])
  git(ws, ['clean', '-fdq']) // untracked files go, ignored ones (node_modules) stay
}

export function diffStats(ws: string, from: string, to: string) {
  const out = git(ws, ['diff', '--numstat', from, to])
  let files = 0
  let insertions = 0
  let deletions = 0
  let specFiles = 0
  for (const line of out.split('\n').filter(Boolean)) {
    const [a, d, f] = line.split('\t')
    files++
    insertions += Number(a) || 0
    deletions += Number(d) || 0
    if (/^(spec|openspec)\//.test(f)) specFiles++
  }
  return { files, insertions, deletions, specFiles }
}

/** A listing of the user's global skill locations, to prove nothing wrote there. */
export function homeSkillsFingerprint(): string {
  const home = os.homedir()
  const parts: string[] = []
  for (const d of [path.join(home, '.claude', 'skills'), path.join(home, '.agents')]) {
    parts.push(`${d}: ${fs.existsSync(d) ? fs.readdirSync(d).sort().join(',') : '(absent)'}`)
  }
  return parts.join('\n')
}

export async function buildWorkspace(opts: {
  publicDir: string
  paths: WorkspacePaths
  forbiddenPaths: string[]
  log?: (s: string) => void
}): Promise<void> {
  const { publicDir, paths } = opts
  const log = opts.log ?? (() => {})
  fs.rmSync(paths.armDir, { recursive: true, force: true })
  fs.rmSync(paths.ws, { recursive: true, force: true })
  fs.mkdirSync(paths.ws, { recursive: true })
  fs.mkdirSync(paths.transcripts, { recursive: true })

  for (const f of VISIBLE_ROOT_FILES) {
    const src = path.join(publicDir, f)
    if (fs.existsSync(src) && f !== 'package.json') fs.cpSync(src, path.join(paths.ws, f), { recursive: true })
  }
  fs.cpSync(path.join(publicDir, 'src-init'), path.join(paths.ws, 'src'), { recursive: true })
  const pub = JSON.parse(fs.readFileSync(path.join(publicDir, 'package.json'), 'utf8')) as PackageJson
  fs.writeFileSync(path.join(paths.ws, 'package.json'), JSON.stringify(workspacePackageJson(pub), null, 2) + '\n')
  const gi = path.join(paths.ws, '.gitignore')
  const existing = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : ''
  fs.writeFileSync(gi, `${existing.trimEnd()}\n${GITIGNORE_EXTRA.join('\n')}\n`)
  fs.mkdirSync(path.join(paths.ws, '.claude'), { recursive: true })
  fs.writeFileSync(path.join(paths.ws, '.claude', 'settings.json'), JSON.stringify(claudeSettings(opts.forbiddenPaths), null, 2) + '\n')

  log(`npm install in ${paths.ws}`)
  const r = await run('npm', ['install', '--legacy-peer-deps', '--no-audit', '--no-fund'], { cwd: paths.ws, timeoutMs: 15 * 60 * 1000 })
  if (r.code !== 0) throw new Error(`workspace npm install failed:\n${r.stderr.slice(-3000)}`)
  git(paths.ws, ['init', '-q'])
}

/** Environment for anything run on the agent's behalf in a workspace. */
export function agentEnv(ws: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    // Nothing of the parent Claude Code session (effort, sub-agent model,
    // session ids) may leak into the agents.
    if (/^CLAUDE/.test(k) || k === 'CI' || k === 'NODE_OPTIONS') continue
    env[k] = v
  }
  env.PATH = `${path.join(ws, 'node_modules', '.bin')}:${process.env.PATH}`
  env.DISABLE_AUTOUPDATER = '1'
  env.OPENSPEC_TELEMETRY = '0'
  env.OPENSPEC_NO_UPDATE_CHECK = '1'
  env.NO_COLOR = '1'
  return env
}
