---
title: Optional Agent Execution Timeout
type: feat
date: 2026-11-27
topic: optional-agent-timeout
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Optional Agent Execution Timeout

## Goal Capsule

- **Objective:** Slow tasks can finish without an unwanted execution deadline interrupting their work.
- **Means:** Preserve timeout absence from configuration through the stored launch definition to the child driver (KTD1, KTD2).
- **Product authority:** This Product Contract supersedes the requirement for every agent to have a timeout while preserving explicitly configured timeouts.
- **Product Contract preservation:** Unchanged.
- **Execution profile:** One change set; contracts lead implementation, followed by setup and documentation.
- **Who finishes:** Implementation and local verification belong to the executor; live checks and alignment results are reported at handoff.
- **Stop conditions:** Stop if preserving saved task definitions proves impossible without changing their existing meaning.
- **Open blockers:** None.

---

## Product Contract

### Summary

Make the existing per-agent execution timeout optional. An agent without one can run until it finishes or is stopped; an agent with one keeps the existing timeout behavior.

### Problem Frame

Elapsed time does not distinguish a hung child from a slow local model that is still working. A mandatory deadline can stop useful work and forces an operator to predict how long a task will take.

### Key Decisions

- **No deadline by default.** (session-settled: user-approved — chosen over a mandatory deadline: losing useful work to an arbitrary timer is the greater concern.) Governs R1, R2.
- **Preserve configured timeouts.** (session-settled: user-directed — chosen over disabling old configured values: existing agents should keep their configured behavior.) Governs R3, R4.
- **Keep the per-agent control.** (session-settled: user-directed — chosen over adding a per-task control: the existing setting is sufficient when optional.) Governs R1, R5.

### Requirements

**Agent configuration**

- R1. An agent may omit its execution timeout and run without an execution deadline.
- R2. Newly created and built-in agents have no execution timeout unless a timeout is specified.
- R3. Existing configured numeric timeouts remain effective after the change.
- R4. An agent with a timeout retains the current execution timeout semantics, including steering and continued turns.
- R5. Timeout remains an agent configuration setting, with no new per-task timeout control.
- R6. Removing an agent's timeout from configuration removes the execution deadline for new tasks created with that agent.
- R7. Continuing an existing task retains the timeout setting captured when that task was created.

**Control and documentation**

- R8. Manual cancellation and parent-session shutdown continue to stop child tasks.
- R9. Waiting for a result remains separate from the execution timeout: an elapsed wait does not itself stop the task.
- R10. Configuration and setup documentation explain the optional setting, its default, existing-value compatibility, and the behavior of continued tasks.

### Acceptance Examples

- AE1. **Covers R1, R2.** A new agent has no timeout configured; its child remains running past the old default until it completes or is stopped.
- AE2. **Covers R3, R4.** An existing agent with a numeric timeout still stops an overlong run at its configured limit.
- AE3. **Covers R6, R7.** After the timeout is removed from an agent's configuration, a new task has no deadline; a continued earlier task retains its original setting.
- AE4. **Covers R8, R9.** A no-timeout task remains running when a wait expires and stops when the user cancels it.

### Scope Boundaries

- Changing result-wait durations or model discovery and health-check deadlines is outside this work.
- Automatic detection of stalled tasks and per-task timeout overrides are outside this work.

### Sources

- `docs/configuration.md` — current timeout and configuration behavior.
- `docs/decisions.md` — current continuation and timeout decisions.
- `src/config/agent-config.ts` — current validation and built-in defaults.
- `src/service/setup-service.ts` — current setup default.
- `src/pi/driver.ts` — current execution timeout behavior.
- `src/core/task-core.ts` — stored task launch settings.


---

## Planning Contract

### Key Technical Decisions

- KTD1. **Represent no deadline by an absent timeout.** Carry the optional value through parsed and resolved agent definitions and stored launch settings. Do not use zero or another numeric sentinel; reject supplied invalid values as before. Preserve legacy numeric task records without migration. Governs R1, R3, R6, R7.
- KTD2. **Arm the existing execution timer only when a timeout exists.** Preserve timer restart on delivered steering and fresh turns for numeric values. Keep wait, model-check, RPC and shutdown deadlines separate. Governs R1, R4, R8, R9.
- KTD3. **Remove implicit timeout defaults at both sources.** Generated starter agents and synthesized built-in agents must independently follow R2; an explicit positive setup flag remains supported. Existing agent definitions are not rewritten. Governs R2, R3, R5, R10.
- KTD4. **Keep saved definitions authoritative.** A continuation reads the stored launch definition rather than current configuration. Omitted timeout must survive save, reload and continuation as omission. Governs R6, R7.
- KTD5. **Update the authoritative contracts first.** Record the new decision as superseding earlier timeout statements, then revise the affected Sigil contracts before changing code. Governs R1 to R10.

### High-Level Technical Design

```mermaid
flowchart LR
  A[Project agent configuration or built-in] --> B[Resolved agent definition]
  B --> C[Saved task launch definition]
  C --> D[Child driver]
  D --> E{Timeout present?}
  E -->|Yes| F[Arm execution timer]
  E -->|No| G[Run without execution timer]
  C --> H[Later continuation uses saved definition]
  H --> D
```

A wait deadline returns control to the caller; it is independent of the execution timer. Explicit cancellation and session closure retain their existing stop paths.

### Sequencing and Risks

U1 defines the contract, U2 carries the optional value across configuration and persistence, U3 changes driver behavior, U4 handles setup and parent-facing integration, and U5 updates documentation. Implement related changes together when required to keep typechecking meaningful; the delivery remains one change set.

An absent value passed directly to the existing timer arithmetic could cause a near-immediate timer. U3 must guard both spawn and steer paths. A configured timeout can still stop a slow model by design; removing it from project configuration affects only new tasks.

---

## Implementation Units

### U1. Record the optional timeout contract

- **Goal:** Make the project decision and design contracts agree with the approved behavior.
- **Requirements:** R1 to R10; KTD5.
- **Dependencies:** None.
- **Files:** `docs/decisions.md`, `design/agent-config.sigil`, `design/pi-driver.sigil`, `design/task-core.sigil`, `design/cli.sigil`, `design/pi-extension.sigil`, `design/delegation-service.sigil`.
- **Approach:** Append a decision that supersedes the older required-timeout and default statements. Inspect each affected contract and update the ones that assert an unconditional execution timer, generated timeout or built-in default; preserve historical decisions.
- **Patterns to follow:** Existing numbered decisions and the 79-column Sigil prose conventions.
- **Test scenarios:** Test expectation: none — this unit changes contracts, not behavior. Verify affected contracts against the Product Contract and run the project's available Sigil checks after implementation.
- **Verification:** No active design contract contradicts the optional timeout or saved-task behavior.

### U2. Carry optional timeouts through configuration and saved tasks

- **Goal:** Preserve absent and numeric timeout values across configuration, resolution, storage and reload.
- **Requirements:** R1, R2, R3, R6, R7; AE1, AE3; KTD1, KTD3, KTD4.
- **Dependencies:** U1.
- **Files:** `src/config/agent-config.ts`, `src/core/types.ts`, `src/core/task-core.ts`, `src/store/task-store.ts`, `test/config/agent-config.test.ts`, `test/core/task-core.test.ts`, `test/store/task-store.test.ts`, `test/cli/config.test.ts`.
- **Approach:** Make timeout optional throughout the existing definitions and validation, without changing validation for supplied values. Remove the implicit timeout from synthesized built-ins. Preserve the frozen task definition when storing and loading; do not rewrite existing records. Inspect all consumers found by typechecking and update only those required by the change.
- **Patterns to follow:** Existing `AgentDefinition` resolution and task-record round-trip tests.
- **Execution note:** Add characterization of legacy numeric task records and new omitted values before changing persistence behavior.
- **Test scenarios:**
  - An agent with no timeout loads and resolves without a deadline; a positive numeric value remains unchanged.
  - Zero, negative, non-number and explicit null values retain their existing rejection behavior.
  - Synthesized general and fallback agents have no timeout when absent from project configuration.
  - Covers AE3. A task created before its configuration timeout is removed reloads with its original numeric value; a new task reloads without one.
  - A record without a timeout remains without one after save, reload and continuation.
- **Verification:** The resolved and stored task definitions preserve the intended value for both old numeric and new omitted records.

### U3. Make the execution timer conditional

- **Goal:** A child without a configured deadline can run and accept steering without an execution timer.
- **Requirements:** R1, R3, R4, R8, R9; AE1, AE2, AE4; KTD1, KTD2.
- **Dependencies:** U2.
- **Files:** `src/pi/driver.ts`, `test/pi/driver.test.ts`.
- **Approach:** Guard timer creation and rearming on the optional value. Preserve the existing numeric timer, stop arbitration, process cleanup and unrelated internal deadlines.
- **Patterns to follow:** Existing pi driver timeout, steering and cancellation tests.
- **Test scenarios:**
  - Covers AE1. A child without a timeout stays live past the former 1,200-second default under a controlled clock, then completes or is cancelled; bound the test itself separately.
  - Steering a no-timeout child does not arm an execution timer.
  - Covers AE2. A numeric timeout still stops an overlong child and reports timeout.
  - A delivered steer restarts a configured timeout and a continued turn gets its full configured interval.
  - Cancelling a no-timeout child still reaps the child process and reports cancellation.
- **Verification:** Both the no-deadline and numeric paths pass with deterministic timing; unrelated model-check and RPC deadlines remain intact.

### U4. Update setup and parent lifecycle integration

- **Goal:** Setup produces the approved defaults, and both parent interfaces preserve wait and stop behavior for no-timeout tasks.
- **Requirements:** R2, R3, R4, R5, R8, R9; AE1, AE4; KTD2, KTD3.
- **Dependencies:** U2, U3.
- **Files:** `src/service/setup-service.ts`, `src/config/agent-setup.ts`, `src/config/agent-config.ts`, `src/cli/cli.ts`, `src/pi-parent/init.ts`, `test/config/agent-setup.test.ts`, `test/cli/cli.test.ts`, `test/pi-parent/init.test.ts`, `test/pi-parent/extension.test.ts`, `test/mcp/server.test.ts`, `test/service/delegation-service.test.ts`.
- **Approach:** Remove the implicit setup default while preserving an explicitly supplied positive `--timeout`. Handle both existing starter YAML forms and avoid rewriting configured agent values. Exercise both parents through their existing task and cancellation interfaces; a wait expiry is distinct from aborting a parent tool call.
- **Patterns to follow:** Existing init flag, starter splice, wait, cancel and session shutdown tests.
- **Test scenarios:**
  - Setup without a timeout creates starter entries without one in both supported YAML forms.
  - Explicit positive `--timeout` remains effective; invalid provided values are refused.
  - Setup preserves existing agent entries and numeric timeouts.
  - Covers AE4. In both parent interfaces, a wait expiry reports a no-timeout task still running and a later cancel stops it.
  - Parent-session shutdown still cancels no-timeout child tasks.
  - Starting a new task after a config edit differs from continuing a previously saved task as specified by AE3.
- **Verification:** CLI and pi setup produce equivalent defaults, and the existing parent lifecycle tests pass with both timeout forms.

### U5. Explain the configuration change

- **Goal:** Users can understand how to opt in and what happens to old tasks and configurations.
- **Requirements:** R2, R3, R4, R5, R6, R7, R9, R10; KTD3, KTD4.
- **Dependencies:** U1 to U4.
- **Files:** `README.md`, `docs/configuration.md`, `docs/design.md`, `docs/status.md`, `CHANGELOG.md`, `test/release/configuration-doc.test.ts`, `test/release/init-skill.test.ts`.
- **Approach:** Update current examples, reference tables, setup guidance and release notes. Explain that project agent configuration owns the timeout and that built-in and generated agents no longer get an implicit deadline. Preserve historic release notes and deliberately configured numeric examples where they are presented as opt-in.
- **Patterns to follow:** Existing configuration documentation tests and changelog conventions.
- **Test scenarios:**
  - Documentation says omission means no execution timeout and existing numeric values remain effective.
  - Documentation distinguishes new tasks from continuations of saved tasks and separates result waiting from execution timeout.
  - Setup documentation no longer promises a default execution deadline.
- **Verification:** Documentation and release checks agree with configuration and setup behavior.

---

## Verification Contract

| Check | Evidence | Scope |
|---|---|---|
| Types | `npm run typecheck` | Changed TypeScript interfaces and consumers |
| Tests | `npm test` | Full suite, including configuration, persistence, pi driver and both parents |
| Build | `npm run build` | Final change set |
| Pi package | `npm run release:pi:build` | Build the package for pi testing |
| Design alignment | `sigil-align` on the changed Sigil components | After implementation; report any unavailable or outstanding checks |
| Live acceptance | Run a no-timeout local-model task, observe it past the previous default, and cancel or collect it; exercise an explicitly configured timeout | If available; otherwise name as outstanding |

If the known timing-sensitive pi driver steer-queue test fails, rerun that test alone before attributing the failure to this change.

## Definition of Done

- R1 through R10 and AE1 through AE4 are covered by implementation and verification.
- Existing numeric settings and stored task records remain compatible, and omitted timeouts do not arm a timer.
- Typecheck, full tests, build and pi package build pass; any unavailable live or alignment checks are named.
- Design contracts, setup and user documentation agree with the code.
- Abandoned experimental code is removed from the diff.
