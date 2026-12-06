// Prompt construction. The task body is identical for every arm and follows
// Web-Bench's agent-server format: "# Task" then the description, and on a
// retry "# Error Context" then the cleaned error. Only the arm's tail differs.

import type { ArmName, Task } from './types.js'
import { OPENSPEC_FOLLOWUPS, SPECKIT_MAX_CONVERGE_ROUNDS } from './config.js'

export const UNATTENDED =
  'This runs unattended: nobody will answer a question or confirm a choice. Never stop to ask; decide, make the change, and say what you decided.'

export const BASE_TAIL =
  'Implement the task above in this project. The application source lives in src/; only src/ is evaluated, and the dependencies in package.json are fixed.\n\n' +
  UNATTENDED

const ARM_TAILS: Record<ArmName, string> = {
  baseline: BASE_TAIL,
  openspec: `${BASE_TAIL}\n\nComplete it with the OpenSpec workflow: propose a change, apply it, then archive it.`,
  realspec: `${BASE_TAIL}\n\nComplete it with the RealSpec workflow described by the realspec skill.`,
  speckit: `${BASE_TAIL}\n\nComplete it with the Spec Kit workflow. This message runs /speckit-specify; the following messages run /speckit-plan, /speckit-tasks, /speckit-implement and /speckit-converge.`,
}

export const SPECKIT_STEPS = ['/speckit-plan', '/speckit-tasks', '/speckit-implement', '/speckit-converge'] as const

export function taskBody(task: Task, error?: string): string {
  let body = `# Task\n${task.description.trim()}\n`
  if (error) body += `\n# Error Context\n${error}\n`
  return body
}

export function buildPrompt(arm: ArmName, task: Task, error?: string): string {
  return `${taskBody(task, error)}\n${ARM_TAILS[arm]}`
}

/** The prompts one attempt sends, in order, within one session. */
export function promptSequence(arm: ArmName, task: Task, error?: string): string[] {
  const first = buildPrompt(arm, task, error)
  if (arm === 'openspec') return [first, ...OPENSPEC_FOLLOWUPS]
  if (arm === 'speckit') return [`/speckit-specify ${first}`, ...SPECKIT_STEPS]
  return [first]
}

/** Spec Kit's converge reports `converged` or `tasks_appended`; anything unreadable counts as not converged. */
export function isConverged(resultText: string | undefined): boolean {
  const t = resultText ?? ''
  if (/tasks_appended|(?:\bnot|n't|\bnever)\b[^.\n]{0,20}converge/i.test(t)) return false
  return /\bconverged\b/i.test(t)
}

export interface SentPrompt {
  prompt: string
  resultText?: string
}

/**
 * The next prompt of an attempt's session, given what was sent so far, or
 * undefined when the session is done. Fixed sequences for every arm; Spec Kit
 * then repeats implement and converge until converge reports converged.
 */
export function nextPrompt(arm: ArmName, task: Task, error: string | undefined, sent: SentPrompt[]): string | undefined {
  const seq = promptSequence(arm, task, error)
  if (sent.length < seq.length) return seq[sent.length]
  if (arm !== 'speckit') return undefined
  const last = sent.at(-1)!
  if (last.prompt === '/speckit-implement') return '/speckit-converge'
  if (isConverged(last.resultText)) return undefined
  if (convergeRounds(sent) >= SPECKIT_MAX_CONVERGE_ROUNDS) return undefined
  return '/speckit-implement'
}

export const convergeRounds = (sent: SentPrompt[]) => sent.filter((p) => p.prompt === '/speckit-converge').length
