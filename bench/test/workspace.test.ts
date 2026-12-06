import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { initViolations, parseTasks } from '../src/cli.js'
import { agentEnv, buildWorkspace, claudeSettings, resetTo, snapshot, workspacePackageJson, workspacePaths } from '../src/workspace.js'

function fixturePublic(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pub-'))
  fs.writeFileSync(
    path.join(d, 'package.json'),
    JSON.stringify({
      name: '@web-bench/demo',
      scripts: { dev: 'node scripts/dev.js', test: 'npx @web-bench/test-util', 'src:test': 'npm test -- -a', build: 'echo b' },
      dependencies: {},
      devDependencies: { '@web-bench/test-util': 'workspace:*', '@web-bench/shop-test-util': 'workspace:*' },
    }),
  )
  fs.mkdirSync(path.join(d, 'scripts'))
  fs.writeFileSync(path.join(d, 'scripts', 'dev.js'), '// dev')
  fs.writeFileSync(path.join(d, 'playwright.config.js'), 'module.exports = {}')
  fs.writeFileSync(path.join(d, '.gitignore'), '.env\n')
  fs.mkdirSync(path.join(d, 'src-init', 'client'), { recursive: true })
  fs.writeFileSync(path.join(d, 'src-init', 'client', 'index.html'), '<div id=root></div>')
  fs.writeFileSync(path.join(d, 'src-init', 'index.ts'), 'export {}')
  // things that must never be copied even if they were in the public dir by mistake
  fs.writeFileSync(path.join(d, 'tasks.yml'), '- id: task-1')
  fs.writeFileSync(path.join(d, 'readme.md'), '# all twenty tasks')
  fs.mkdirSync(path.join(d, 'test'))
  fs.writeFileSync(path.join(d, 'test', 'task-1.spec.js'), 'secret')
  return d
}

const list = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join((e as any).parentPath ?? (e as any).path, e.name)))
    .filter((p) => !p.startsWith('node_modules') && !p.startsWith('.git/'))
    .sort()

describe('buildWorkspace', async () => {
  const pub = fixturePublic()
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'run-'))
  const paths = workspacePaths(run, 'baseline')
  await buildWorkspace({ publicDir: pub, paths, forbiddenPaths: ['/bench/.cache', `${run}/openspec`] })

  it('copies only the visible root files and src-init as src', () => {
    expect(list(paths.ws)).toEqual(['.claude/settings.json', '.gitignore', 'package-lock.json', 'package.json', 'playwright.config.js', 'scripts/dev.js', 'src/client/index.html', 'src/index.ts'])
  })

  it('src is byte for byte src-init', () => {
    for (const f of ['client/index.html', 'index.ts']) {
      expect(fs.readFileSync(path.join(paths.ws, 'src', f))).toEqual(fs.readFileSync(path.join(pub, 'src-init', f)))
    }
  })

  it('package.json has no hidden-test utilities, no test script, and a neutral name', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(paths.ws, 'package.json'), 'utf8'))
    expect(pkg.name).toBe('app')
    expect(pkg.devDependencies).toEqual({})
    expect(pkg.scripts).toEqual({ dev: 'node scripts/dev.js', build: 'echo b' })
  })

  it('settings deny the forbidden paths to every file tool and disable web tools', () => {
    const s = JSON.parse(fs.readFileSync(path.join(paths.ws, '.claude', 'settings.json'), 'utf8'))
    expect(s.permissions.deny).toContain('Read(//bench/.cache/**)')
    expect(s.permissions.deny).toContain(`Grep(/${run}/openspec/**)`)
    expect(s.permissions.deny).toEqual(expect.arrayContaining(['WebFetch', 'WebSearch']))
  })

  it('ignores node_modules and build output in git', () => {
    const gi = fs.readFileSync(path.join(paths.ws, '.gitignore'), 'utf8')
    for (const x of ['.env', 'node_modules/', 'public/', 'test.sqlite']) expect(gi).toContain(x)
  })

  it('snapshots and resets: untracked files go, node_modules stays', () => {
    fs.mkdirSync(path.join(paths.ws, 'node_modules', 'keep'), { recursive: true })
    const base = snapshot(paths.ws, 'base')
    fs.writeFileSync(path.join(paths.ws, 'src', 'new.ts'), 'x')
    fs.writeFileSync(path.join(paths.ws, 'src', 'index.ts'), 'changed')
    const after = snapshot(paths.ws, 'after')
    expect(after).not.toBe(base)
    fs.writeFileSync(path.join(paths.ws, 'src', 'stray.ts'), 'y')
    resetTo(paths.ws, base)
    expect(fs.existsSync(path.join(paths.ws, 'src', 'new.ts'))).toBe(false)
    expect(fs.existsSync(path.join(paths.ws, 'src', 'stray.ts'))).toBe(false)
    expect(fs.readFileSync(path.join(paths.ws, 'src', 'index.ts'), 'utf8')).toBe('export {}')
    expect(fs.existsSync(path.join(paths.ws, 'node_modules', 'keep'))).toBe(true)
  })

  it("the agent's PATH starts with the workspace's node_modules/.bin and no parent session variable leaks", () => {
    process.env.CLAUDE_EFFORT = 'max'
    process.env.CLAUDECODE = '1'
    const env = agentEnv(paths.ws)
    expect(env.PATH!.split(':')[0]).toBe(path.join(paths.ws, 'node_modules', '.bin'))
    expect(Object.keys(env).filter((k) => k.startsWith('CLAUDE'))).toEqual([])
    expect(env.DISABLE_AUTOUPDATER).toBe('1')
  })
})

describe('workspacePackageJson / claudeSettings', () => {
  it('keeps other dependencies untouched', () => {
    const pkg = workspacePackageJson({ dependencies: { react: '18.3.1' }, devDependencies: { vite: '7.1.5', '@web-bench/x': 'workspace:*' } })
    expect(pkg.dependencies).toEqual({ react: '18.3.1' })
    expect(pkg.devDependencies).toEqual({ vite: '7.1.5' })
  })
  it('one deny rule per file tool per path', () => {
    expect(claudeSettings(['/a']).permissions.deny).toEqual(['Read(//a/**)', 'Grep(//a/**)', 'Glob(//a/**)', 'Edit(//a/**)', 'Write(//a/**)', 'WebFetch', 'WebSearch'])
  })
})

describe('initViolations', () => {
  const builtin = ['debug', 'code-review']
  it('accepts each arm with exactly its own framework', () => {
    expect(initViolations('baseline', builtin, [], ['api-designer'])).toEqual([])
    expect(initViolations('openspec', [...builtin, 'openspec', 'openspec-propose'], [], ['api-designer'])).toEqual([])
    expect(initViolations('realspec', [...builtin, 'realspec'], [], ['api-designer'])).toEqual([])
  })
  it('rejects user skills, MCP servers, and the wrong framework', () => {
    expect(initViolations('baseline', [...builtin, 'api-designer'], [], ['api-designer'])).toHaveLength(1)
    expect(initViolations('baseline', builtin, ['x'], [])).toHaveLength(1)
    expect(initViolations('baseline', [...builtin, 'realspec'], [], [])).toHaveLength(1)
    expect(initViolations('realspec', [...builtin, 'realspec', 'openspec-propose'], [], [])).toHaveLength(1)
    expect(initViolations('openspec', builtin, [], [])).toHaveLength(1)
  })
})

describe('parseTasks', () => {
  it('reads ids and descriptions in order', () => {
    const t = parseTasks('- id: task-1\n  date: 2025-05-12\n  level: easy\n  description: |\n    1) A\n    2) B\n\n- id: task-2\n  description: |\n    C\n')
    expect(t).toEqual([
      { id: 'task-1', index: 1, description: '1) A\n2) B\n' },
      { id: 'task-2', index: 2, description: 'C\n' },
    ])
  })
})
