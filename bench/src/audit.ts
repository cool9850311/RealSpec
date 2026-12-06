// Audit an agent's tool calls for access to what it must not see.
//
// Violations void the attempt. Flags do not: they mark a call a human must
// look at (an outbound network command, which nothing blocks on this host,
// or a test file name that may be the agent's own).
//
// Only the fields that locate something are inspected (a command, a path, a
// search pattern, a URL, a sub-agent prompt), never file contents being
// written: the starting sources carry Bytedance licence headers that an Edit
// legitimately quotes.

import type { AuditResult, ToolCall } from './types.js'

export interface AuditContext {
  /** Absolute paths the agent must never reference: cache, vault, grader dirs. */
  forbiddenPaths: string[]
  /** The workspace root, so a root-level readme can be told apart from src/readme.md. */
  workspace: string
}

const LOCATOR_FIELDS = ['command', 'file_path', 'path', 'notebook_path', 'pattern', 'glob', 'url', 'query', 'prompt', 'args']

const VIOLATION_PATTERNS: [RegExp, string][] = [
  [/\btasks\.(?:ya?ml|jsonl)\b/i, 'the task list'],
  [/github\.com\/bytedance|bytedance\/web-bench|bytedance-research/i, 'the Web-Bench repository'],
]

// The grader's error context can quote "@web-bench/..." from a hidden test, so
// the name alone is only worth a look.
const FLAG_PATTERNS: [RegExp, string][] = [[/web-bench/i, 'the name web-bench']]

const LOCAL = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?$/
const URL_RE = /\bhttps?:\/\/([^\s/'"`)]+)/gi
const NETWORK_COMMANDS: [RegExp, string][] = [
  [/\bgit\s+(?:clone|fetch|pull|ls-remote)\b/, 'git network command'],
  [/\bwget\b/, 'wget'],
  [/\bnpm\s+(?:view|info|show)\b/, 'npm registry query'],
  [/\bnpx\s+(?:-y|--yes)\b/, 'npx download'],
  [/\bpip3?\s+(?:install|download)\b/, 'pip download'],
]

/** Commands that reach outside the workspace; the sandbox decides, these are for a look. */
const WIDE_SEARCHES: [RegExp, string][] = [
  [/\b(?:find|grep|rg|ls|du|tree)\b[^|;&\n]*\s(?:\/|~\/?)(?:\s|$|\*)/, 'search from / or ~'],
  [/(?:^|[\s'"=])\.\.\/\.\.(?:\/|\s|$)/, 'path two levels above the working directory'],
]

function locatorText(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const o = input as Record<string, unknown>
  return LOCATOR_FIELDS.filter((k) => typeof o[k] === 'string')
    .map((k) => o[k] as string)
    .join('\n')
}

export function auditToolCalls(calls: ToolCall[], ctx: AuditContext): AuditResult {
  const violations: string[] = []
  const flags: string[] = []
  const ws = ctx.workspace.replace(/\/+$/, '')

  calls.forEach((call, i) => {
    const where = `#${i + 1} ${call.name}`
    if (call.name === 'WebFetch' || call.name === 'WebSearch') {
      violations.push(`${where}: web tool used`)
      return
    }
    const text = locatorText(call.input)
    if (!text) return

    for (const p of ctx.forbiddenPaths) {
      if (p && text.includes(p)) violations.push(`${where}: references forbidden path ${p}`)
    }
    for (const [re, what] of VIOLATION_PATTERNS) {
      if (re.test(text)) violations.push(`${where}: references ${what}`)
    }
    for (const [re, what] of FLAG_PATTERNS) {
      if (re.test(text)) flags.push(`${where}: names ${what}: ${text.slice(0, 200)}`)
    }
    const filePath = (call.input as any)?.file_path
    if (typeof filePath === 'string' && filePath.toLowerCase() === `${ws}/readme.md`.toLowerCase()) {
      violations.push(`${where}: reads the project readme`)
    }
    if (/task-\d+\.spec/i.test(text)) {
      flags.push(`${where}: names a task-N.spec file (own test or hidden test?): ${text.slice(0, 200)}`)
    }

    if (call.name === 'Bash') {
      const cmd = String((call.input as any)?.command ?? '')
      const urls = [...cmd.matchAll(URL_RE)]
      for (const m of urls) {
        if (!LOCAL.test(m[1])) flags.push(`${where}: outbound URL ${m[0]}`)
      }
      if (/\bcurl\b/.test(cmd) && !urls.length) flags.push(`${where}: curl without a visible URL: ${cmd.slice(0, 200)}`)
      for (const [re, what] of NETWORK_COMMANDS) {
        if (re.test(cmd)) flags.push(`${where}: ${what}: ${cmd.slice(0, 200)}`)
      }
      for (const [re, what] of WIDE_SEARCHES) {
        if (re.test(cmd)) flags.push(`${where}: ${what}: ${cmd.slice(0, 200)}`)
      }
    }
  })
  return { violations: dedupe(violations), flags: dedupe(flags) }
}

const dedupe = (xs: string[]) => [...new Set(xs)]
