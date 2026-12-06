# bench

This is a harness that runs [Web-Bench](https://github.com/bytedance/web-bench)
projects task by task. It compares four arms:

| Arm | Framework |
|---|---|
| `baseline` | none |
| `openspec` | OpenSpec |
| `realspec` | RealSpec |
| `speckit` | GitHub Spec Kit |

Each arm drives Claude through `claude -p`. Every task is graded with the
project's hidden Playwright tests. Results are in [`REPORT.md`](./REPORT.md).

## Requirements

- **macOS.** No-feedback runs sandbox the agent with `sandbox-exec`.
- **Node 22 and npm.**
- **Claude Code**, with the `claude` CLI signed in. Runs use the model in
  `src/config.ts`, Sonnet 5.5.
- **[uv](https://docs.astral.sh/uv/).** The Spec Kit arm installs `specify-cli`
  with `uvx`.
- **Playwright's Chromium**, which the grader uses:
  ```sh
  npx playwright@1.57.0 install chromium
  ```
- **Network access** to GitHub, npm and PyPI.

## Setup

```sh
npm ci                   # at the repository root: the RealSpec arm packs packages/cli
cd bench
npm ci
npm run typecheck
npm test                 # unit tests; INTEGRATION=1 npm test also builds the grader and grades the reference solution
```

## Running

Choose the project with `BENCH_PROJECT`. It defaults to `fastify-react`.

### 1. Check the grader

Run with fake agents first:

- `gold` replaces each task with Web-Bench's reference solution and should pass every task.
- `noop` changes nothing and should fail every task.

```sh
BENCH_PROJECT=nextjs npx tsx src/cli.ts run --run-id dry-gold --arms baseline \
  --mode nofeedback --grade-mode prod --fake-agent gold
BENCH_PROJECT=nextjs npx tsx src/cli.ts run --run-id dry-noop --arms baseline \
  --mode nofeedback --grade-mode prod --fake-agent noop --tasks 5
```

### 2. Run the arms

This is the setup used in `REPORT.md`: four arms, no feedback, graded on the
production build. One round takes about 2.5 hours.

```sh
BENCH_PROJECT=nextjs npx tsx src/cli.ts run --run-id r1 \
  --arms baseline,openspec,realspec,speckit \
  --mode nofeedback --grade-mode prod --regrade final
```

The arms run one after another, and there is only ever one grader at a time. If
a run stops, run the same command again: each arm resumes from its last
finished task.

### 3. Grade a snapshot again

Grading can be flaky when the app under test is. To settle a score, grade a
recorded snapshot several more times:

```sh
BENCH_PROJECT=nextjs npx tsx src/cli.ts recheck --run-id r1 --arm realspec \
  --tasks 20 --times 4 --grade-mode prod
```

### 4. Regenerate the report

```sh
npx tsx src/cli.ts report --run-id r1
```

## Options

### `run`

| Option | Values | Default | Meaning |
|---|---|---|---|
| `--run-id` | any name | `pilot` | Names the run directory. Reuse it to resume. |
| `--arms` | comma list | all four | Which arms to run. |
| `--tasks` | number | all | Stop after the first *n* tasks. |
| `--mode` | `retry`, `nofeedback` | `retry` | See [Modes](#modes). |
| `--grade-mode` | `dev`, `prod` | `dev` | See [Modes](#modes). |
| `--regrade` | `all`, `final` | `all` | After the run, grade every snapshot again, or only the last one. |
| `--fake-agent` | `gold`, `noop` | | Replace the agent, to check the grader. |
| `--retry-stopped` | `true` | | Resume an arm that stopped, for example after an agent error. |

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `BENCH_PROJECT` | `fastify-react` | The Web-Bench project, such as `nextjs` or `nuxt`. |
| `BENCH_WS_ROOT` | `~/realspec-bench-runs` | Where no-feedback workspaces go. It must be outside the repository. |
| `BENCH_DENY_DIRS` | | Colon-separated extra directories the sandboxed agent must not reach, such as your own scratch space. |

## Modes

### Feedback: `--mode`

- **`retry`** follows Web-Bench. A task gets two attempts. The second attempt
  includes the hidden tests' error output. Two failures stop the arm.
- **`nofeedback`** gives one attempt per task. The agent never sees test output
  or results, and the run continues whether the task passed or not. The
  workspace lives outside the repository, and every `claude -p` runs under
  `sandbox-exec`. The sandbox denies the repository, the other arms'
  workspaces and the operator's Claude Code session files.

### Grading: `--grade-mode`

- **`dev`** is Web-Bench's grading. It sets `EVAL=true`, so the project's start
  script runs its development server.
- **`prod`** leaves `EVAL` unset, so the same script builds and starts the
  production server. It is more stable, and a build that fails scores 0.

## Where things go

| Path | Contents | In git? |
|---|---|---|
| `.cache/` | Web-Bench download, encrypted vault, grader install, uv and npm caches | no |
| `.runs/<run-id>/<arm>/` | `state.json` with every attempt, grade and audit; agent transcripts | no |
| `.runs/<run-id>/<arm>/ws` | the agent's workspace, in `retry` mode | no |
| `~/realspec-bench-runs/<run-id>/<arm>/ws` | the agent's workspace, in `nofeedback` mode | no |
| `results/<run-id>.md`, `.json` | generated report | no |

### How the hidden tests are protected

- **Encryption:** the hidden tests and the reference solution are kept
  encrypted with AES-256-GCM. The key exists only in the orchestrator's memory
  and is new for every process.
- **Grading:** files are decrypted into the grader directory only while a grade
  runs, and deleted afterwards.
- **Audit:** every tool call in the transcripts is audited. In `nofeedback`
  mode, touching a forbidden path voids the arm.

## Smoke tests with the real agent

These call `claude -p` and cost a little.

```sh
npx tsx src/smoke.ts sandbox      # the no-feedback sandbox blocks the repo and other arms; Chromium and claude still work
npx tsx src/smoke.ts isolation    # each arm starts as expected and cannot read the vault
npx tsx src/smoke.ts openspec     # a small requirement through OpenSpec propose / apply / archive
npx tsx src/smoke.ts realspec     # the same requirement through the RealSpec skill
```

## Layout

```
src/
  cli.ts           run, report, recheck
  orchestrator.ts  task loop: attempts, retries, stop and resume
  agent.ts         one attempt: claude -p calls, rate-limit waits, transcripts
  arms.ts          per-arm workspace setup and metrics
  grade.ts         grader install and grading (dev or prod)
  fetch.ts         download Web-Bench at the pinned commit; build the vault
  vault.ts         encryption of the hidden files
  sandbox.ts       sandbox-exec profile for no-feedback runs
  audit.ts         tool-call audit
  nofeedback.ts    per-test metrics: final score, regressions, cumulative curve
  report.ts        Markdown and JSON report
  prompts.ts       the prompts each arm receives
arms/realspec/skill/SKILL.md   the skill the RealSpec arm uses
test/                          unit tests; test/integration needs INTEGRATION=1
```
