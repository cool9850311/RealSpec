import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

export const BENCH_DIR = path.resolve(here, '..')
export const REPO_DIR = path.resolve(BENCH_DIR, '..')
export const CACHE_DIR = path.join(BENCH_DIR, '.cache')
export const RUNS_DIR = path.join(BENCH_DIR, '.runs')
export const RESULTS_DIR = path.join(BENCH_DIR, 'results')
/**
 * Where nofeedback runs put the agents' workspaces: outside the repository,
 * whose reports and run records the agent must not reach.
 */
export const NOFEEDBACK_WS_ROOT = process.env.BENCH_WS_ROOT ?? path.join(os.homedir(), 'realspec-bench-runs')
/** Extra directories a no-feedback agent must not reach, such as the operator's scratch space: BENCH_DENY_DIRS, colon-separated. */
export const EXTRA_DENY_DIRS = (process.env.BENCH_DENY_DIRS ?? '').split(':').filter(Boolean)

export const WEB_BENCH = {
  repo: 'bytedance/web-bench',
  commit: '7b31ca2b786eef120dd49ce63dd03d0c0006046d',
}

/** The Web-Bench project; BENCH_PROJECT picks another (nextjs, nuxt, ...). */
export const PROJECT = process.env.BENCH_PROJECT ?? 'fastify-react'

export const MODEL = 'claude-sonnet-5-5'
export const MAX_TURNS = 400
export const ATTEMPT_TIMEOUT_MS = 45 * 60 * 1000
export const RETRIES = 2 // Web-Bench default: two attempts per task
export const GRADE_TIMEOUT_MS = 10 * 60 * 1000 // Web-Bench test timeout
export const GRADE_PORT = 3311
export const PORT_RETRY = 3 // Web-Bench retries a run on webServer / ERR_ABORTED
export const RATE_LIMIT_WAIT_MS = 10 * 60 * 1000
export const RATE_LIMIT_MAX_WAITS = 36 // six hours

export const OPENSPEC_VERSION = '2.3.0'
export const SPECKIT_VERSION = '1.4.8'
/** A guard against an endless implement/converge loop; the attempt deadline normally ends it first. */
export const SPECKIT_MAX_CONVERGE_ROUNDS = 10
/** The fixed, task-neutral constitution prompt run once before task-1. */
/** How the constitution names each project's stack; only the stack differs between projects. */
const PROJECT_STACKS: Record<string, string> = {
  'fastify-react': 'a Fastify + React + SQLite shop',
  nextjs: 'a Next.js + SQLite shop',
}
export const SPECKIT_CONSTITUTION = `Establish principles for this existing project: ${PROJECT_STACKS[PROJECT] ?? 'a web shop'} whose source lives in src/. Keep the existing stack and dependencies; favour simple, readable code and verifying behaviour before calling work done.`
export const PLAYWRIGHT_VERSION = '1.57.0'
export const PLAYWRIGHT_BDD_VERSION = '9.2.1'

/** Prompts the OpenSpec arm sends after the task prompt, in the same session. */
export const OPENSPEC_FOLLOWUPS = ['Apply the change.', 'Sync now (option 1), then archive.']

export const DISALLOWED_TOOLS = ['WebFetch', 'WebSearch']

/** Files of the project root the agent may see; everything else stays out. */
export const VISIBLE_ROOT_FILES = [
  'package.json',
  'playwright.config.js',
  'vite.config.ts',
  'tsconfig.json',
  'typings.d.ts',
  'scripts',
  '.gitignore',
]

/** Paths of a Web-Bench project that are secret: they go into the vault. */
export const SECRET_PROJECT_PATHS = ['test', 'src', 'tasks.yml', 'tasks.jsonl', 'readme.md', 'README.md']
