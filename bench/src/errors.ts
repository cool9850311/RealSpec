// Error-context cleaning, reproducing Web-Bench's evaluator
// (tools/evaluator/src/utils/error.ts and string.ts): strip ANSI, drop lines
// that start with "[n/m]" or "<", drop blank lines, and replace each given
// directory with ".". There is no truncation.

// eslint-disable-next-line no-control-regex
const ANSI = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[a-zA-Z\d]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]))/g

export const stripAnsi = (s: string) => s.replace(ANSI, '')

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function clearErrorMsg(error: string, dirs: string[]): string {
  let res = error
  // Longest first, so a nested directory is replaced before its parent.
  for (const dir of [...dirs].filter(Boolean).sort((a, b) => b.length - a.length)) {
    res = res.replace(new RegExp(escapeRegExp(dir), 'g'), '.')
  }
  return res
}

export function prettierErrorMessage(raw: string, dirs: string[]): string {
  const lines = stripAnsi(raw)
    .split('\n')
    .filter((v) => !/^\[\d+\/\d+\]/.test(v) && !v.startsWith('<') && Boolean(v.trim()))
  return clearErrorMsg(lines.join('\n'), dirs)
}

/** Build / init failures are filtered the same way but keep blank lines (evaluator builder.ts). */
export function cleanBuildError(stderr: string, dirs: string[]): string {
  const lines = stripAnsi(stderr)
    .split('\n')
    .filter((v) => !/^\[\d+\/\d+\]/.test(v) && !v.startsWith('<'))
  return clearErrorMsg(lines.join('\n'), dirs)
}
