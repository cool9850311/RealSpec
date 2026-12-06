// The grader. One persistent directory per project holds the pinned
// dependencies; for each grading the hidden tests and test utilities are
// decrypted into it, the agent's src/ is copied to _eval/src (it has to sit
// under the grader so Vite resolves react from the grader's node_modules),
// the official build runs, then `npm run test -- n` (task-1..n) runs with the
// official playwright.config.js. Everything decrypted is removed afterwards.

import fs from 'node:fs'
import path from 'node:path'
import { CACHE_DIR, GRADE_PORT, GRADE_TIMEOUT_MS, PORT_RETRY, VISIBLE_ROOT_FILES } from './config.js'
import { cleanBuildError, prettierErrorMessage } from './errors.js'
import type { PackageJson } from './lockfile.js'
import { freePort, run } from './proc.js'
import type { GradeResult } from './types.js'
import { extract, readVault, type Bundle, type VaultKey } from './vault.js'

export const graderDirFor = (project: string) => path.join(CACHE_DIR, 'grader', project)

const DECRYPTED = ['test', '_libs', '_eval', '_out.json', 'test-results', 'playwright-report']

/**
 * dev: Web-Bench's own grading. EVAL=true makes the project's start script
 * run its development server (`next dev` for the Next.js projects).
 * prod: EVAL is left out, so the same script builds and starts the production
 * server (`next build` + `next start`). A deviation from Web-Bench, for
 * checking how the apps behave as deployed.
 */
export type GradeMode = 'dev' | 'prod'

export interface Grader {
  dir: string
  grade(srcDir: string, n: number, mode?: GradeMode): Promise<GradeResult>
}

function decryptInto(bundle: Bundle, dir: string) {
  extract(bundle, 'project/test', path.join(dir, 'test'))
  extract(bundle, 'libs/test-util', path.join(dir, '_libs', 'test-util'))
  extract(bundle, 'libs/shop-test-util', path.join(dir, '_libs', 'shop-test-util'))
  // shop-test-util depends on test-util through a rush workspace link.
  const shop = path.join(dir, '_libs', 'shop-test-util', 'package.json')
  if (fs.existsSync(shop)) {
    const pkg = JSON.parse(fs.readFileSync(shop, 'utf8')) as PackageJson
    if (pkg.dependencies) delete pkg.dependencies['@web-bench/test-util']
    fs.writeFileSync(shop, JSON.stringify(pkg, null, 2))
  }
  fs.chmodSync(path.join(dir, '_libs', 'test-util', 'test.sh'), 0o755)
}

export function cleanDecrypted(dir: string) {
  for (const p of DECRYPTED) fs.rmSync(path.join(dir, p), { recursive: true, force: true })
}

function gradeEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra }
  delete env.CI // CI switches the official config to retries and an html reporter
  return env
}

/** The grading environment for a mode; only EVAL differs. */
export function gradeEnvFor(mode: GradeMode, evalRoot: string): NodeJS.ProcessEnv {
  const env = gradeEnv({ EVAL_PROJECT_ROOT: evalRoot })
  delete env.EVAL
  if (mode === 'dev') env.EVAL = 'true'
  return env
}

export async function ensureGrader(project: string, publicDir: string, vaultFile: string, key: VaultKey, log = console.log): Promise<Grader> {
  const dir = graderDirFor(project)
  const bundle = readVault(vaultFile, key)
  const pkg = JSON.parse(fs.readFileSync(path.join(publicDir, 'package.json'), 'utf8')) as PackageJson
  pkg.devDependencies = {
    ...pkg.devDependencies,
    '@web-bench/test-util': 'file:./_libs/test-util',
    '@web-bench/shop-test-util': 'file:./_libs/shop-test-util',
  }
  const pkgText = JSON.stringify(pkg, null, 2) + '\n'
  const marker = path.join(dir, '.installed')
  if (!(fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === pkgText)) {
    log(`grader: installing ${dir}`)
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    for (const f of VISIBLE_ROOT_FILES) {
      const src = path.join(publicDir, f)
      if (fs.existsSync(src) && f !== 'package.json') fs.cpSync(src, path.join(dir, f), { recursive: true })
    }
    fs.writeFileSync(path.join(dir, 'package.json'), pkgText)
    decryptInto(bundle, dir)
    try {
      const r = await run('npm', ['install', '--legacy-peer-deps', '--no-audit', '--no-fund'], { cwd: dir, timeoutMs: 15 * 60 * 1000 })
      if (r.code !== 0) throw new Error(`grader npm install failed:\n${r.stderr.slice(-3000)}`)
    } finally {
      cleanDecrypted(dir)
    }
    fs.writeFileSync(marker, pkgText)
  }

  return {
    dir,
    async grade(srcDir: string, n: number, mode: GradeMode = 'dev'): Promise<GradeResult> {
      const started = Date.now()
      const evalSrc = path.join(dir, '_eval', 'src')
      const dirs = [path.join(dir, 'test'), evalSrc, path.join(dir, '_libs', 'test-util'), dir, 'src/']
      cleanDecrypted(dir)
      freePort(GRADE_PORT)
      decryptInto(bundle, dir)
      try {
        fs.mkdirSync(path.dirname(evalSrc), { recursive: true })
        fs.cpSync(srcDir, evalSrc, {
          recursive: true,
          filter: (s) => !/(^|\/)(node_modules|\.git)(\/|$)/.test(path.relative(srcDir, s)) && !/test\.sqlite$/.test(s),
        })
        const env = gradeEnvFor(mode, evalSrc)

        if (fs.existsSync(path.join(dir, 'package.json')) && (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as PackageJson).scripts?.build) {
          const b = await run('npm', ['run', 'build'], { cwd: dir, env, timeoutMs: GRADE_TIMEOUT_MS })
          if (b.code !== 0) {
            const cleaned = cleanBuildError(b.stderr, dirs)
            return { passed: false, error: cleaned || b.stderr, kind: 'build-failed', tests: [], durationMs: Date.now() - started }
          }
        }

        let last: GradeResult | undefined
        for (let i = 0; i < PORT_RETRY; i++) {
          freePort(GRADE_PORT)
          const out = path.join(dir, '_out.json')
          fs.rmSync(out, { force: true })
          const t = await run('npm', ['run', 'test', '--', String(n), '--reporter=line,json'], {
            cwd: dir,
            env: {
              ...env,
              EVAL_PROJECT_PORT: String(GRADE_PORT),
              IS_EVAL_PRODUCTION: 'true',
              FORCE_COLOR: 'true',
              PLAYWRIGHT_JSON_OUTPUT_FILE: out,
              PLAYWRIGHT_JSON_OUTPUT_NAME: out,
            },
            timeoutMs: GRADE_TIMEOUT_MS,
          })
          const tests = parsePlaywrightJson(out)
          if (t.timedOut) {
            last = { passed: false, error: 'Test execution timed out. Check for infinite loops or high code complexity.', kind: 'timeout', tests, durationMs: Date.now() - started }
          } else if (t.code === 0) {
            return { passed: true, error: '', kind: 'pass', tests, durationMs: Date.now() - started }
          } else {
            const error = prettierErrorMessage(t.stdout || t.stderr, dirs)
            const webserver = error.includes('config.webServer') || error.includes('net::ERR_ABORTED')
            last = { passed: false, error, kind: webserver ? 'webserver' : 'test-failed', tests, durationMs: Date.now() - started }
            if (webserver) continue
          }
          break
        }
        return last!
      } finally {
        freePort(GRADE_PORT)
        cleanDecrypted(dir)
      }
    },
  }
}

export function parsePlaywrightJson(file: string): GradeResult['tests'] {
  if (!fs.existsSync(file)) return []
  let report: any
  try {
    report = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return []
  }
  const tests: GradeResult['tests'] = []
  const walk = (suite: any, file: string) => {
    const f = suite.file ?? file
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const results = t.results ?? []
        const status = t.status === 'expected' ? 'passed' : t.status === 'skipped' ? 'skipped' : results.at(-1)?.status ?? t.status ?? 'unknown'
        tests.push({ title: spec.title, file: spec.file ?? f, status })
      }
    }
    for (const s of suite.suites ?? []) walk(s, f)
  }
  for (const s of report.suites ?? []) walk(s, s.file ?? '')
  return tests
}
