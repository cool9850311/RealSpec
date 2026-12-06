import { describe, expect, it } from 'vitest'
import { buildPrompt, promptSequence, taskBody, UNATTENDED } from '../src/prompts.js'
import { ARMS } from '../src/types.js'
import { OPENSPEC_FOLLOWUPS } from '../src/config.js'

const task = { id: 'task-3', index: 3, description: '1) Do the thing\n2) And another\n' }

describe('prompts', () => {
  it('the task body is word for word the same in every arm', () => {
    const body = taskBody(task)
    for (const arm of ARMS) expect(buildPrompt(arm, task).startsWith(body)).toBe(true)
    const withErr = taskBody(task, 'boom')
    for (const arm of ARMS) expect(buildPrompt(arm, task, 'boom').startsWith(withErr)).toBe(true)
  })

  it("follows the agent-server format: '# Task' then '# Error Context' on a retry", () => {
    expect(taskBody(task)).toBe('# Task\n1) Do the thing\n2) And another\n')
    expect(taskBody(task, 'E')).toBe('# Task\n1) Do the thing\n2) And another\n\n# Error Context\nE\n')
  })

  it('the baseline prompt names no framework', () => {
    const p = buildPrompt('baseline', task, 'some error').toLowerCase()
    for (const w of ['openspec', 'realspec', 'gherkin', '.feature', 'spec/']) expect(p).not.toContain(w)
  })

  it('does not truncate a long error context', () => {
    const err = 'x'.repeat(200_000)
    expect(buildPrompt('realspec', task, err)).toContain(err)
  })

  it('OpenSpec sends the two fixed follow-ups; the others send one prompt', () => {
    expect(promptSequence('openspec', task)).toEqual([buildPrompt('openspec', task), ...OPENSPEC_FOLLOWUPS])
    expect(promptSequence('baseline', task)).toHaveLength(1)
    expect(promptSequence('realspec', task)).toHaveLength(1)
    expect(buildPrompt('realspec', task)).toContain('realspec skill')
  })

  it('every arm is told, in the same words, that nobody will answer a question', () => {
    for (const arm of ARMS) expect(buildPrompt(arm, task)).toContain(UNATTENDED)
    for (const arm of ARMS) expect(buildPrompt(arm, task, 'E')).toContain(UNATTENDED)
  })
})
