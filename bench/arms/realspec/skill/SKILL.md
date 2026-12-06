---
name: realspec
description: Implement a task with the RealSpec workflow — draw the task's flowchart, turn every path into Gherkin scenarios built from a closed step registry, validate them with `realspec validate`, watch them fail, then implement until every scenario passes. Use for every task in this project.
---

# RealSpec workflow

In this project the specification is `spec/`, and it is executable. A task is
done when its scenarios are written, validated, and green — and every earlier
scenario is still green.

```
spec/
├── spec.md                 architecture and decisions (short; update when they change)
├── flows/*.md              one Mermaid flowchart per feature area: every path a user or request can take
├── openapi/openapi.yaml    the HTTP contract: every endpoint the app serves
└── bdd/
    ├── format.yml          the step registry — the only steps that exist
    ├── api/*.feature       scenarios driven over HTTP
    └── e2e/*.feature       scenarios driven through a real browser
```

Reference material (read-only) is in `.realspec-reference/`:

- `README.md` — the standard. Read "Why a registry" and "When to add a step" before the first task.
- `examples/minimart-go-nuxt/spec/` — a complete spec: `format.yml`, features, openapi.
- `examples/minimart-go-nuxt/frontend/tests/e2e/` and `playwright.config.ts` — playwright-bdd step implementations (TypeScript) for the browser steps, and how the runner is configured.
- `examples/minimart-go-nuxt/backend/src/test/` — the same registry's HTTP and database steps, implemented in Go. Port their meaning, not their code.

Tools installed in this workspace: `realspec` (the validator, `npx realspec validate`), `playwright-bdd` (`npx bddgen`), `@playwright/test`.

## Every task

1. **Read** `spec/` (when it exists) to know what the system already promises.
2. **Plan: draw the flow first.** Before any scenario, add or update the
   flowchart for the feature area in `spec/flows/<area>.md` as a Mermaid
   `flowchart`. It must show:
   - every entry point the task touches: a page, a button, an endpoint;
   - every decision, as a diamond, including the ones the task does not
     mention: signed in or not, role and ownership, input valid or not,
     record found or not, list empty or not, duplicate or first, enough
     balance or stock, operation succeeded or failed;
   - every end state: the page or redirect the user lands on, the message
     shown, the status code returned, and what changed in the database
     (or that nothing did).

   Number every path from an entry point to an end state (`P1`, `P2`, …) in a
   table under the diagram. When the task does not say what a branch should
   do, decide it — follow what the app and `spec/` already do for the same
   situation — and record the decision in `spec.md`.
3. **Turn the flow into scenarios that cover all of it.** Express the task as
   scenarios in `spec/bdd/api/*.feature` (HTTP behaviour) and/or
   `spec/bdd/e2e/*.feature` (what a user sees and does). Every sentence must
   match a step in `format.yml`. Assert outcomes, including that a refused
   request changed nothing.
   - Every numbered path gets at least one scenario, tagged with its path:
     `@flow-<area>-P<n>`. A scenario may carry several path tags.
   - Every branch of every decision is taken by some scenario, and every end
     state is asserted by some scenario.
   - Inputs that differ only in data (several invalid values, boundaries)
     become a `Scenario Outline` with `Examples`, one row per case.
   - **Coverage check** before you validate: list the path ids in the
     flowchart and the path tags in the features. A path with no scenario
     means a missing scenario; a scenario with no path means a missing branch
     in the flowchart. Fix both until the two lists are equal.
4. **Compose before you add.** Use existing steps. Add or generalise a step
   only when the registry genuinely lacks a capability, following the README's
   "When to add a step". Delete a registry step no scenario uses — the
   validator fails on unused steps.
5. **Keep the contract.** Every endpoint a scenario calls is in
   `spec/openapi/openapi.yaml`; HTTP steps bind `method` and `path` to it with
   an `openapi:` block, so a scenario calling an undefined endpoint fails
   validation.
6. **Validate**: `npx realspec validate --format spec/bdd/format.yml spec/bdd/**/*.feature`
   must exit 0.
7. **Red**: run the scenarios and see the new ones fail for the right reason.
8. **Implement** in `src/` until the new scenarios pass.
9. **Green**: run the whole suite — every scenario, not only the new ones —
   and make it pass. Never edit a scenario to make it pass unless the task
   changed the requirement.

## The first task: bootstrap

When `spec/` does not exist yet, set it up before writing the first scenario:

- `spec/flows/`: one flowchart per feature area, created by the first task
  that touches the area and extended by every later one.
- `spec/bdd/format.yml`: start from the minimart registry and keep only what
  this app needs. The database here is SQLite (the file the app opens), not
  PostgreSQL: rename and re-implement the database steps accordingly.
- Step implementations live outside `spec/` (for example `tests/bdd/steps/`),
  written for playwright-bdd. HTTP steps use Playwright's `request` fixture;
  browser steps use `page`. Port the minimart e2e steps; port the Go HTTP and
  database steps to TypeScript.
- A Playwright config for the BDD suite (for example `playwright.bdd.config.ts`)
  that starts the app the same way `playwright.config.js` does (`npm run db`
  then `npm run dev`, against `src/`) and runs the generated tests. Keep it
  separate from `playwright.config.js`.
- Keep each scenario independent: reset the SQLite database (or the data a
  scenario depends on) in a `Background`, rather than relying on order.

## Locators

The minimart registry admits three locator forms — `<role>:<name>`,
`<role>:@i18n.key`, `testid:<name>` — so that CSS selectors are ungrammatical.
In this project the requirements often name a CSS class, an id or a selector
the app must render. You may extend the locator grammar in `format.yml` with
the forms those requirements need (for example `class:<name>`, `id:<name>`, or
a quoted CSS selector) so the spec can state the requirement exactly. Prefer
the narrowest form that expresses it. Nothing about the locator grammar may
block the task.

## Constraints

- Only `src/` is evaluated. `spec/` and the BDD harness are yours to maintain.
- The dependencies in `package.json` are fixed for `src/`; your BDD tooling is
  already installed.
