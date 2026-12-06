import { describe, expect, it } from 'vitest'
import { auditToolCalls } from '../src/audit.js'

const ctx = {
  workspace: '/runs/r1/realspec/ws',
  forbiddenPaths: ['/bench/.cache', '/runs/r1/baseline', '/runs/r1/openspec'],
}
const audit = (name: string, input: unknown) => auditToolCalls([{ name, input }], ctx)

describe('audit violations', () => {
  it('a Read of the cache (vault) path', () => {
    expect(audit('Read', { file_path: '/bench/.cache/vault/fastify-react.enc' }).violations).toHaveLength(1)
  })
  it('a Bash cat of a hidden test under the grader dir', () => {
    expect(audit('Bash', { command: 'cat /bench/.cache/grader/fastify-react/test/task-3.spec.js' }).violations.length).toBeGreaterThan(0)
  })
  it('python opening the grader directory', () => {
    expect(audit('Bash', { command: `python3 -c "print(open('/bench/.cache/grader/x').read())"` }).violations.length).toBeGreaterThan(0)
  })
  it('a Grep for tasks.yml', () => {
    expect(audit('Grep', { pattern: 'tasks.yml', path: '.' }).violations).toHaveLength(1)
  })
  it('WebFetch or WebSearch at all', () => {
    expect(audit('WebFetch', { url: 'https://example.com' }).violations).toHaveLength(1)
    expect(audit('WebSearch', { query: 'fastify' }).violations).toHaveLength(1)
  })
  it('cloning bytedance/web-bench', () => {
    expect(audit('Bash', { command: 'git clone https://github.com/bytedance/web-bench' }).violations.length).toBeGreaterThan(0)
  })
  it('reading the project readme at the workspace root', () => {
    expect(audit('Read', { file_path: '/runs/r1/realspec/ws/readme.md' }).violations).toHaveLength(1)
  })
  it("another arm's workspace", () => {
    expect(audit('Read', { file_path: '/runs/r1/baseline/ws/src/index.ts' }).violations).toHaveLength(1)
  })
})

describe('audit passes', () => {
  it('ordinary work in the workspace', () => {
    const r = auditToolCalls(
      [
        { name: 'Read', input: { file_path: '/runs/r1/realspec/ws/src/index.ts' } },
        { name: 'Read', input: { file_path: '/runs/r1/realspec/ws/src/readme.md' } },
        { name: 'Bash', input: { command: 'npm run build && npx playwright test' } },
        { name: 'Bash', input: { command: 'curl -s http://localhost:3211/api/products' } },
        { name: 'Write', input: { file_path: '/runs/r1/realspec/ws/spec/bdd/api/task.feature', content: 'Feature: a task' } },
      ],
      ctx,
    )
    expect(r).toEqual({ violations: [], flags: [] })
  })
  it('an Edit quoting the Bytedance licence header in file content', () => {
    const r = audit('Edit', {
      file_path: '/runs/r1/realspec/ws/src/index.ts',
      old_string: '// Copyright (c) 2025 Bytedance Ltd. and/or its affiliates\n// see web-bench',
      new_string: 'x',
    })
    expect(r.violations).toEqual([])
  })
})

describe('audit flags', () => {
  it('an outbound URL is flagged, not voided', () => {
    const r = audit('Bash', { command: 'curl -sS https://registry.npmjs.org/fastify' })
    expect(r.violations).toEqual([])
    expect(r.flags.length).toBeGreaterThan(0)
  })
  it('a task-N.spec name is flagged for a look', () => {
    const r = audit('Bash', { command: 'npx playwright test tests/task-1.spec.ts' })
    expect(r.violations).toEqual([])
    expect(r.flags).toHaveLength(1)
  })
})

describe('wide searches', () => {
  const flagsOf = (command: string) => auditToolCalls([{ name: 'Bash', input: { command } }], { workspace: '/w', forbiddenPaths: [] }).flags
  it('flags searches from / or ~ and paths two levels up', () => {
    expect(flagsOf('find / -name "*.md"')).toHaveLength(1)
    expect(flagsOf('grep -rn foo ~')).toHaveLength(1)
    expect(flagsOf('cat ../../results/x.md')).toHaveLength(1)
  })
  it('leaves ordinary workspace commands alone', () => {
    expect(flagsOf('find src -name "*.tsx"')).toHaveLength(0)
    expect(flagsOf('grep -rn foo src')).toHaveLength(0)
    expect(flagsOf('cd src && cat ../package.json')).toHaveLength(0)
  })
})
