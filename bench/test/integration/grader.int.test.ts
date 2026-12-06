// Integration test: downloads Web-Bench, builds the
// grader, grades the reference solution. Run with INTEGRATION=1.

import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { CACHE_DIR, PROJECT } from '../../src/config.js'
import { fetchProject } from '../../src/fetch.js'
import { ensureGrader, type Grader } from '../../src/grade.js'
import { extract, readVault, VaultKey } from '../../src/vault.js'

const on = process.env.INTEGRATION === '1'

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules') continue
      out.push(p + '/')
      walk(p, out)
    } else out.push(p)
  }
  return out
}

describe.skipIf(!on)('grader (integration)', () => {
  const key = new VaultKey()
  let grader: Grader
  let refDir: string
  let initDir: string

  beforeAll(async () => {
    fs.mkdirSync(CACHE_DIR, { recursive: true })
    const f = await fetchProject(PROJECT, key, () => {})
    grader = await ensureGrader(PROJECT, f.publicDir, f.vaultFile, key, () => {})
    refDir = fs.mkdtempSync(path.join(CACHE_DIR, 'ref-'))
    extract(readVault(f.vaultFile, key), 'project/src', path.join(refDir, 'src'))
    initDir = path.join(f.publicDir, 'src-init')
  }, 20 * 60 * 1000)

  it('leaves no plaintext of the secret part in the cache (outside the reference copy made by this test)', () => {
    const files = walk(CACHE_DIR).filter((p) => !p.startsWith(refDir))
    expect(files.filter((p) => /task-\d+\.spec\.js$/.test(p))).toEqual([])
    expect(files.filter((p) => /tasks\.(ya?ml|jsonl)$/.test(p))).toEqual([])
    expect(files.filter((p) => /\/\.git\/$/.test(p))).toEqual([])
    expect(files.filter((p) => /\/extract-[^/]+\/$/.test(p))).toEqual([])
    expect(files.filter((p) => /shop-test-util\/src\/index\.js$/.test(p))).toEqual([])
  })

  it('grades the reference solution 91/91, three times in a row, and cleans up each time', async () => {
    for (let i = 0; i < 3; i++) {
      const g = await grader.grade(path.join(refDir, 'src'), 20)
      expect(g.error).toBe('')
      expect(g.passed).toBe(true)
      expect(g.tests.filter((t) => t.status === 'passed')).toHaveLength(91)
      for (const p of ['test', '_libs', '_eval', '_out.json']) expect(fs.existsSync(path.join(grader.dir, p))).toBe(false)
    }
  }, 15 * 60 * 1000)

  it('fails src-init on task-1, with a cleaned error that names task-1', async () => {
    const g = await grader.grade(initDir, 1)
    expect(g.passed).toBe(false)
    expect(g.kind).toBe('test-failed')
    expect(g.error).toMatch(/task-1/)
    expect(g.error).not.toContain(grader.dir)
    expect(g.error).not.toContain('\u001b[')
  }, 10 * 60 * 1000)

  it('fails task-5 when the product list page is missing, and the error points at task-5', async () => {
    const broken = fs.mkdtempSync(path.join(CACHE_DIR, 'broken-'))
    fs.cpSync(path.join(refDir, 'src'), path.join(broken, 'src'), { recursive: true })
    const routes = path.join(broken, 'src', 'client', 'routes.tsx')
    fs.writeFileSync(routes, fs.readFileSync(routes, 'utf8').replace(/["']\/?products["']/g, '"/no-products-here"'))
    try {
      const g = await grader.grade(path.join(broken, 'src'), 5)
      expect(g.passed).toBe(false)
      expect(g.error).toMatch(/task-5/)
      expect(g.tests.some((t) => /task-5/.test(t.file) && t.status !== 'passed')).toBe(true)
    } finally {
      fs.rmSync(broken, { recursive: true, force: true })
      fs.rmSync(refDir, { recursive: true, force: true })
    }
  }, 10 * 60 * 1000)
})
