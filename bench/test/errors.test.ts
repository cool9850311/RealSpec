import { describe, expect, it } from 'vitest'
import { cleanBuildError, prettierErrorMessage } from '../src/errors.js'

describe('prettierErrorMessage', () => {
  it('strips ANSI, [n/m] lines, < lines and blank lines, and replaces directories with .', () => {
    const raw = [
      '\u001b[31mError:\u001b[39m expected h1',
      '[1/2] test/task-1.spec.js:3 › home',
      '<launching> chrome',
      '',
      '   at /grader/proj/_eval/src/client/home.tsx:4',
      '   at /grader/proj/test/task-1.spec.js:10',
    ].join('\n')
    expect(prettierErrorMessage(raw, ['/grader/proj', '/grader/proj/_eval/src', '/grader/proj/test'])).toBe(
      ['Error: expected h1', '   at ./client/home.tsx:4', '   at ./task-1.spec.js:10'].join('\n'),
    )
  })
})

describe('cleanBuildError', () => {
  it('keeps blank lines but filters the same prefixes', () => {
    expect(cleanBuildError('a\n\n[1/1] x\n<y\nb /p/q', ['/p'])).toBe('a\n\nb ./q')
  })
})
