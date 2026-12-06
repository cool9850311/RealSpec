import { describe, expect, it } from 'vitest'
import { isRateLimited, parseTranscript } from '../src/transcript.js'

const lines = [
  { type: 'system', subtype: 'init', session_id: 'S1', skills: ['debug', 'realspec'], plugins: [{ name: 'p', source: 'p@builtin' }], mcp_servers: [], model: 'claude-sonnet-5-5', claude_code_version: '2.1.336' },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } },
  { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/x' } }] } },
  {
    type: 'result', subtype: 'success', is_error: false, num_turns: 4, duration_ms: 9806, total_cost_usd: 0.05, result: 'done', session_id: 'S1',
    permission_denials: [{}],
    usage: { input_tokens: 2, output_tokens: 988, cache_read_input_tokens: 71092, cache_creation_input_tokens: 9313 },
  },
].map((x) => JSON.stringify(x))

describe('parseTranscript', () => {
  it('reads init, tool calls and usage', () => {
    const t = parseTranscript(lines.join('\n'))
    expect(t.sessionId).toBe('S1')
    expect(t.init).toEqual({ skills: ['debug', 'realspec'], plugins: ['p@builtin'], mcpServers: [], model: 'claude-sonnet-5-5', claudeCodeVersion: '2.1.336' })
    expect(t.toolCalls.map((c) => c.name)).toEqual(['Bash', 'Read'])
    expect(t.usage).toEqual({ inputTokens: 2, outputTokens: 988, cacheReadTokens: 71092, cacheCreationTokens: 9313, turns: 4, durationMs: 9806, costUsd: 0.05 })
    expect(t).toMatchObject({ complete: true, isError: false, resultText: 'done', permissionDenials: 1 })
  })

  it('marks a truncated transcript incomplete but keeps what parsed', () => {
    const t = parseTranscript(lines.slice(0, 3).join('\n') + '\n{"type":"assist')
    expect(t.complete).toBe(false)
    expect(t.toolCalls).toHaveLength(1)
    expect(t.usage.turns).toBe(0)
  })
})

describe('isRateLimited', () => {
  it('a usage-limit result', () => {
    const t = parseTranscript(JSON.stringify({ type: 'result', is_error: true, result: "You've hit your usage limit · resets 3am" }))
    expect(isRateLimited(t)).toBe(true)
  })
  it('a normal success is not', () => {
    expect(isRateLimited(parseTranscript(lines.join('\n')))).toBe(false)
  })
  it('a crash with a 429 on stderr', () => {
    expect(isRateLimited(parseTranscript(''), 'API Error: 429 Too Many Requests')).toBe(true)
  })
})
