# Spec-driven development on Web-Bench: Baseline vs OpenSpec vs RealSpec vs Spec Kit

Date: 2026-12-06. Model: Claude Sonnet 5.5 through `claude -p`. All runs on one macOS machine.

## 1. Summary

The main experiment: Web-Bench `nextjs`, five rounds per arm, no feedback from the hidden tests, graded on the production build. Scores are out of 93 tests; two of them fail for every arm because of a task defect, so 91 is the practical maximum.

| Arm | Round 1 | Round 2 | Round 3 | Round 4 | Round 5 | Mean | Median | Std dev | Cost, 5 rounds |
|---|---|---|---|---|---|---|---|---|---|
| Baseline (no framework) | 67 | 87 | 87 | 88 | 89 | 83.6 | 87 | 9.3 | $8 |
| OpenSpec 2.3.0 | 89 | 90 | **0** | 88 | 88 | 71.0 | 88 | 39.7 | $59 |
| **RealSpec** | 87 | 89 | 88 | 87 | 88 | **87.8** | 88 | **0.8** | $20 |
| Spec Kit 1.4.8 | 91 | 90 | 91 | **26** | 88 | 77.2 | **90** | 28.6 | $192 |

1. **RealSpec is the only arm that never collapsed.** It scored 87–89 in all five rounds.
2. **Spec Kit is the most accurate when it works.** Its median is 90, but it collapsed in one round. OpenSpec also collapsed in one round. Both failures worked in the agent's own environment and broke in another one, and neither arm's self-verification caught them:
   - OpenSpec's production build failed (round 3).
   - Spec Kit hard-coded a path relative to the working directory (round 4).
3. **RealSpec loses its remaining points to requirements the tasks leave unstated, not to implementation bugs.** It decided those branches consistently and leniently. For example, in every round it showed the admin-portal link to non-admins.
4. **Cost differs by more than 20×.** One round costs about $1.7 for the baseline, $4 for RealSpec, $12 for OpenSpec and $38 for Spec Kit. Per point of mean score, RealSpec costs about 1/11 of Spec Kit.

The earlier experiments on `fastify-react` (§7) could not separate the arms: every arm reached 20/20 when it got error feedback, and 87–88 of 91 without it.

## 2. What is compared

| Arm | What the agent gets |
|---|---|
| baseline | The task text and the shared prompt. No framework. |
| openspec | OpenSpec 2.3.0, initialised in the workspace. The prompt asks for propose → apply → archive per task. |
| realspec | The RealSpec skill (`arms/realspec/skill/SKILL.md`) and the `realspec` CLI. The skill has the agent draw a Mermaid flowchart per feature area, turn every path into a Gherkin scenario, and keep the BDD suite green. |
| speckit | GitHub Spec Kit (`specify-cli` 1.4.8) with a per-project constitution. Each task goes through specify → plan → tasks → implement. |

Every arm gets the same shared prompt. It includes a line saying the run is unattended: do not ask, decide and act.

## 3. Benchmark and method

### 3.1 Web-Bench `nextjs`

- **Source:** ByteDance Web-Bench, pinned at commit `7b31ca2b`.
- **Project:** 20 cumulative tasks that build a shop on Next.js 15 App Router and SQLite. It has user accounts, products, wishlist, cart, orders, payment, refunds, comments and referrals.
- **Grading:** the grade for task *n* runs the hidden Playwright tests of tasks 1..*n*, 93 tests in total.
- **Task defect:** task 6 asks for `.product_quantity`, but the test looks for `.product-quantity`. This fails "Check Product Detail Page" and, through it, task 17's "Test Pay Order" for every arm.

### 3.2 No-feedback mode

This mode mimics real development. The agent only ever sees the task text.

- One attempt per task. The run moves on whether the task passed or not, and builds on the agent's own code.
- The agent never sees test output, pass/fail or scores. Its only feedback is whatever verification it runs itself.
- The official task text is used unchanged.

The official Web-Bench pass@1 is fail-stop. Because of the task-6 defect it is 25% for every arm, so it says nothing here. Scores are counted per test instead.

### 3.3 Isolation

The agent must not see the hidden tests, its grades or these reports.

- **Workspaces:** each arm works in `~/realspec-bench-runs/<run>/<arm>/ws`, outside the repository. Grades and state go to `.runs/<run>/<arm>/`.
- **Sandbox:** every `claude -p` runs under macOS `sandbox-exec`. The sandbox denies reads and writes to the repository, to the other arms' workspaces, and to the operator's Claude Code session files.
- **Tests at rest:** the hidden tests are kept AES-encrypted with a key that exists only in the orchestrator's memory. They are decrypted only inside the grader directory during a grade, then deleted.
- **Audit:** every tool call in the transcripts is audited. A read of a forbidden path voids the arm.
- **Result:** all 20 runs had zero audit violations.

### 3.4 Grading on the production build

Web-Bench sets `EVAL=true`, which makes the project's start script run `next dev`. This harness grades with `--grade-mode prod` instead. That leaves `EVAL` unset, so the same script runs `next build` and then `next start`. This is a deliberate deviation from Web-Bench:

1. **It is far more stable.** In dev mode, compiling pages on demand caused random 60-second timeouts under load. In production mode, the reference solution passed 20/20 snapshots with no flakes.
2. **It matches deployment.** A build that fails scores 0, as it would fail to ship.
3. **It changed only one thing on the round-1 snapshots: logout.** RealSpec rose from 81 to 87, and an extra baseline run rose from 68 to 73, because their logout broke only under `next dev`. Spec Kit (91), OpenSpec (89) and the other baseline run (67) did not change. No test passed in dev and failed in production.

The agent never sees grades, so the grade mode does not affect what it does.

### 3.5 Final scores

- Each final snapshot was graded at least three times in production mode, and each test's result is its majority.
- Snapshots whose gradings disagreed were graded up to seven times.

## 4. Results

### 4.1 Pairwise comparison

Each arm's five scores against the other arm's five scores, 25 pairs:

| A vs B | A wins | Ties | A loses |
|---|---|---|---|
| Spec Kit vs RealSpec | 17 | 2 | 6 |
| Spec Kit vs OpenSpec | 16 | 3 | 6 |
| Spec Kit vs baseline | 18 | 1 | 6 |
| OpenSpec vs RealSpec | 13 | 5 | 7 |
| RealSpec vs baseline | 12 | 7 | 6 |
| OpenSpec vs baseline | 15 | 3 | 7 |

- Spec Kit usually scores highest. Most of its losses come from its 26-point round.
- RealSpec never loses by more than 4 points.

### 4.2 Where the points go

Lost tests per final snapshot, by majority:

| Arm | Task defect | Unstated requirement | Implementation bug or regression | Collapse |
|---|---|---|---|---|
| baseline | 2 in each round | 1–2 | 22 in round 1, otherwise 0–3 | — |
| OpenSpec | 2 | 1–3 | 0–1 | round 3 (build failure) |
| RealSpec | 2 in each round | 2–4 | 0–1 | — |
| Spec Kit | 2 | 0–3 | 0–1 | round 4 (62 tests) |

**Unstated requirements.** The hidden tests check four behaviours the task text never mentions. The table counts the rounds, out of five, in which an arm failed each one:

| Behaviour the tests expect | Baseline | OpenSpec | RealSpec | Spec Kit |
|---|---|---|---|---|
| An unknown `/admin/*` URL redirects to `/login` | 5 | 4 | 4 | 1 |
| Non-admins do not see the admin-portal link | 1 | 2 | **5** | 3 |
| A signed-out user opening the wishlist goes to `/login` | 2 | 0 | **4** | 1 |
| "Place order" is hidden when the cart is empty | 0 | 2 | 1 | 1 |
| **Mean misses per round** | 1.6 | 1.6 | **2.8** | 1.2 |

- The RealSpec skill makes the agent find these branches in its flowcharts. It records a decision for each, and those decisions consistently go the permissive way: guests get a shared wishlist, and links are shown while the server enforces access.
- This is a consistent tendency, not random misses, and it accounts for most of the gap between RealSpec and the other frameworks.

### 4.3 The two collapses

| | OpenSpec, round 3 | Spec Kit, round 4 |
|---|---|---|
| Cause | At task 19 the agent exported a non-async function (`ensureCommentsTable`) from a `'use server'` file. `next build` rejects this ("Server Actions must be async functions"). | At task 4 the products API read `process.cwd() + 'src/libs/setup.sql'`. The grader, like official Web-Bench, runs the app from a copy in another directory, so the file is not found and every insert fails. |
| In the agent's workspace | `next dev` only errors when the product page is opened | The app sits in `./src`, so the path works |
| Dev-mode grade of the same snapshot | 34/93 | 26/93 (the same: this failure does not depend on the grade mode) |
| Detected by the arm? | No. It scored 76/80 at task 18. | No. It never fixed it over 16 more tasks. |

Both snapshots were rebuilt by hand outside the harness. Both failures come from the agent's code, not the grader.

### 4.4 Flaky applications

The grader is stable in production mode, but a few snapshots are not.

- **RealSpec, round 2:** scored 84–89 over seven gradings. Ten wishlist, cart and order tests flip between gradings, and the majority score is 89. The RealSpec app on `fastify-react` showed the same pattern.
- **Others:** five more snapshots each had 1–3 tests that flip. Their majority scores match the score recorded during the run.

### 4.5 Cost and time

The costs are what `claude -p` reports. The runs used a subscription, so nothing was billed.

| Arm | Cost per round | Wall time per round |
|---|---|---|
| baseline | $1.5–1.7 | 13–18 min |
| RealSpec | $3.8–4.3 | 35–42 min |
| OpenSpec | $11.5–12.0 | 21–26 min |
| Spec Kit | $34–46 | 51–71 min |

## 5. What the data supports

**Supported:**
- On `nextjs`, RealSpec gives the most predictable result: 87–89 in five rounds, with a standard deviation of 0.8, at about a tenth of Spec Kit's cost.
- Spec Kit gives the highest typical score (median 90), with one collapse in five rounds. OpenSpec matches RealSpec when it does not collapse, also with one collapse in five.
- Both collapses were environment-dependent bugs that the arm's own verification missed.
- RealSpec's remaining gap comes from how it decides unstated requirements.

**Not supported:**
- Collapse rates. One collapse in five rounds, or none in five, is too few to estimate how often an arm collapses.
- A ranking between OpenSpec and RealSpec: 88–90 against 87–89 in the rounds without a collapse.
- Any claim beyond Web-Bench `nextjs` with this model.

## 6. Recommendations

1. **RealSpec skill:** when the task leaves a branch open, default to the common, conservative behaviour: redirect unauthorised users to sign-in, and hide actions the user cannot take. This rule was derived from these results, so it must be validated on a project that has not been run yet, such as Web-Bench `nuxt`.
2. **All frameworks:** verify in the delivery environment, for example a production build and start from a clean copy in another directory. Both collapses were of this kind. It also explains RealSpec's dev/prod logout difference (§3.4).
3. **Benchmarking:** grade on the production build, run at least five rounds per arm, and report the median as well as the mean, since one collapse dominates the mean.

## 7. Earlier experiments on `fastify-react`

| Experiment | Setup | Result |
|---|---|---|
| Pilot 1 and pilot 2 | Up to two attempts per task. The second attempt got the hidden-test errors. The run stopped after two failures. | Every arm finished 20/20 in pilot 2. Tasks passed on the first attempt: baseline 16, OpenSpec 16, RealSpec 17, Spec Kit 19. Official pass@1 was 25% for all of them. |
| No feedback | The same mode as above, one round. | Out of 91: baseline 87, OpenSpec 88, RealSpec 88, Spec Kit 88. Costs: $1.9, $12.8, $5.3 and $43.7. |

`fastify-react` was too easy to separate the arms. With feedback, the retry gives away what the tests want. Without feedback, every arm lost only one or two tests besides the defect. `nextjs` is the same 20-task shop on a harder stack, and it was the first project where the arms differed.

## 8. Reproducing

Requirements:
- macOS: the sandbox uses `sandbox-exec`.
- Node 22.
- `claude` signed in.
- `uv`, which Spec Kit installs through.

```sh
cd bench
npm ci
npm run typecheck && npm test

# Reference solution and an empty agent, as a check of the grader:
BENCH_PROJECT=nextjs npx tsx src/cli.ts run --run-id dry-gold --mode nofeedback --grade-mode prod --arms baseline --fake-agent gold

# One round of all four arms (about 2.5 hours):
BENCH_PROJECT=nextjs npx tsx src/cli.ts run --run-id r1 --mode nofeedback --grade-mode prod --regrade final \
  --arms baseline,openspec,realspec,speckit

# Grade a snapshot more times:
BENCH_PROJECT=nextjs npx tsx src/cli.ts recheck --run-id r1 --arm realspec --tasks 20 --times 4 --grade-mode prod
```

- **Where things go:**
  - run state and grades: `.runs/<run-id>/`;
  - workspaces: `~/realspec-bench-runs/<run-id>/`;
  - generated reports: `results/`.
- **Resuming:** a restarted `run` resumes each arm from its `state.json`.
- **Retry mode:** `--mode retry` reproduces the pilots: two attempts per task, with the hidden-test errors on the second.
- **Extra sandbox denials:** `BENCH_DENY_DIRS` (colon-separated) adds directories the agent must not reach, such as the operator's own scratch space.
