import { describe, expect, it } from 'vitest'
import { gradeEnvFor } from '../src/grade.js'

describe('grade mode', () => {
  it('dev sets EVAL, as Web-Bench does; prod leaves it out', () => {
    process.env.EVAL = 'leaked'
    expect(gradeEnvFor('dev', '/e').EVAL).toBe('true')
    expect(gradeEnvFor('prod', '/e').EVAL).toBeUndefined()
    expect(gradeEnvFor('prod', '/e').EVAL_PROJECT_ROOT).toBe('/e')
    delete process.env.EVAL
  })
  it('never passes CI on', () => {
    process.env.CI = '1'
    expect(gradeEnvFor('prod', '/e').CI).toBeUndefined()
    delete process.env.CI
  })
})
