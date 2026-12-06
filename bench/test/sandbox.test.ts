import { describe, expect, it } from 'vitest'
import { claudeProjectKey, denyPaths, nofeedbackDeny, sandboxProfile } from '../src/sandbox.js'

describe('sandbox profile', () => {
  it('keys a directory the way Claude Code names its project folders', () => {
    expect(claudeProjectKey('/Users/x/src/RealSpec')).toBe('-Users-x-src-RealSpec')
  })
  it('denies reads and writes below every denied path and allows the rest', () => {
    const p = sandboxProfile({ subpaths: ['/nonexistent/repo'], prefixes: ['/nonexistent/.claude/projects/-repo'] })
    expect(p).toContain('(allow default)')
    expect(p).toContain('(deny file-read* file-write*')
    expect(p).toContain('(subpath "/nonexistent/repo")')
    expect(p).toContain('(regex "^/nonexistent/\\\\.claude/projects/-repo")')
  })
  it('denies the repo, the other arms and the operator session files', () => {
    const d = nofeedbackDeny({ repoDir: '/r/RealSpec', otherWorkspaces: ['/w/openspec'], scratchDirs: ['/s'] })
    const all = denyPaths(d)
    expect(all).toContain('/r/RealSpec')
    expect(all).toContain('/w/openspec')
    expect(all.some((p) => p.endsWith('/.claude/projects/-r-RealSpec'))).toBe(true)
  })
})
