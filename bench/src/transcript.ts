// Parse `claude -p --output-format stream-json --verbose` output.

import type { ToolCall, Transcript } from './types.js'
import { emptyUsage } from './types.js'

export function parseTranscript(text: string): Transcript {
  const t: Transcript = {
    toolCalls: [],
    usage: emptyUsage(),
    isError: false,
    complete: false,
    permissionDenials: 0,
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let e: any
    try {
      e = JSON.parse(line)
    } catch {
      continue // a truncated last line
    }
    if (e.session_id && !t.sessionId) t.sessionId = e.session_id
    if (e.type === 'system' && e.subtype === 'init') {
      t.init = {
        skills: [...(e.skills ?? [])],
        plugins: (e.plugins ?? []).map((p: any) => (typeof p === 'string' ? p : p.source ?? p.name)),
        mcpServers: (e.mcp_servers ?? []).map((m: any) => (typeof m === 'string' ? m : m.name)),
        model: e.model,
        claudeCodeVersion: e.claude_code_version,
      }
    } else if (e.type === 'assistant' && Array.isArray(e.message?.content)) {
      for (const c of e.message.content) {
        if (c?.type === 'tool_use') t.toolCalls.push({ name: c.name, input: c.input } as ToolCall)
      }
    } else if (e.type === 'result') {
      t.complete = true
      t.isError = Boolean(e.is_error)
      t.resultText = typeof e.result === 'string' ? e.result : undefined
      t.permissionDenials = Array.isArray(e.permission_denials) ? e.permission_denials.length : 0
      const u = e.usage ?? {}
      t.usage = {
        inputTokens: u.input_tokens ?? 0,
        outputTokens: u.output_tokens ?? 0,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheCreationTokens: u.cache_creation_input_tokens ?? 0,
        turns: e.num_turns ?? 0,
        durationMs: e.duration_ms ?? 0,
        costUsd: e.total_cost_usd ?? 0,
      }
    }
  }
  return t
}

const RATE_LIMIT = /usage limit|rate limit|limit (?:has been )?reached|limit will reset|resets at|429|overloaded|too many requests/i

/** True when a run ended because the subscription or API refused it, not because the agent finished. */
export function isRateLimited(t: Transcript, stderr = ''): boolean {
  if (t.complete && !t.isError) return false
  return RATE_LIMIT.test(t.resultText ?? '') || RATE_LIMIT.test(stderr)
}
