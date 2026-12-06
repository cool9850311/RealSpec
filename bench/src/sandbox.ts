// OS-level isolation for nofeedback runs: the agent's `claude -p` runs under
// macOS sandbox-exec with a profile that allows everything except reading or
// writing the paths it must never see (the repository with its reports and
// run records, the grader, the other arms' workspaces, this operator's own
// Claude Code session files). Settings deny rules only cover Claude Code's
// file tools and the audit only sees absolute paths; the sandbox also stops
// `cat ../../x` and `find /`.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Claude Code's per-project key for a directory: `/a/b` → `-a-b`. */
export const claudeProjectKey = (dir: string) => dir.replace(/[^A-Za-z0-9]/g, '-')

const real = (p: string) => {
  try {
    return fs.realpathSync(p)
  } catch {
    return p
  }
}

const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export interface SandboxDeny {
  /** Directories denied with everything below them. */
  subpaths: string[]
  /** Path prefixes denied as written, for directories that may not exist yet. */
  prefixes: string[]
}

export function sandboxProfile(deny: SandboxDeny): string {
  const rules: string[] = []
  for (const p of [...new Set(deny.subpaths.flatMap((p) => [p, real(p)]))]) rules.push(`(subpath ${quote(p)})`)
  for (const p of [...new Set(deny.prefixes.flatMap((p) => [p, real(p)]))]) rules.push(`(regex ${quote(`^${escapeRegex(p)}`)})`)
  return ['(version 1)', '(allow default)', `(deny file-read* file-write*\n  ${rules.join('\n  ')})`].join('\n')
}

/**
 * What an agent of a nofeedback run must not reach: the repository, this
 * operator's Claude Code project files and scratch space for it, and the
 * other arms' workspaces.
 */
export function nofeedbackDeny(opts: { repoDir: string; otherWorkspaces: string[]; scratchDirs: string[] }): SandboxDeny {
  const key = claudeProjectKey(opts.repoDir)
  const tmpRoot = path.join(real('/tmp'), `claude-${process.getuid?.() ?? 0}`)
  return {
    subpaths: [opts.repoDir, ...opts.otherWorkspaces, ...opts.scratchDirs],
    prefixes: [path.join(os.homedir(), '.claude', 'projects', key), path.join(tmpRoot, key)],
  }
}

/** The forbidden paths the audit and the settings deny rules use, from the same list. */
export const denyPaths = (d: SandboxDeny) => [...d.subpaths, ...d.prefixes]
