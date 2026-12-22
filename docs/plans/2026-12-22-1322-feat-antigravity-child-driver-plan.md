---
title: Antigravity Child Driver - Plan
type: feat
date: 2026-12-22
topic: antigravity-child-driver
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Antigravity Child Driver - Plan

## Goal Capsule

- **Objective:** Enable Subzero to delegate child tasks to Antigravity agents alongside Pi agents using the operator's existing Antigravity CLI login, with identical identity propagation, queuing, resume, and lifecycle guarantees.
- **Means:** Register an `antigravity` child driver in Subzero's `Kernel` backed by the local `agy` CLI (`stream-json` stdio, `--resume`, `agy models`), sharing the `SUBZERO_*` child-identity contract and leftover-process cleanup with `PiDriver`, and updating `SetupService` for multi-host `init` (KTD1–KTD6).
- **Product authority:** This plan owns the `antigravity` child host contract in the `subzero` repository. The Antigravity parent plugin and the Egg Mind Antigravity plugin are separate plans and are not active scope here.
- **Execution profile:** Single PR in the `subzero` repository (Standard/Deep implementation plan, 7 dependency-ordered units).
- **Stop conditions:** Stop and ask the user if the U1 live `agy` probe reveals that `agy` strips `SUBZERO_*` environment variables before launching child MCP servers (and `--settings` cannot forward them), since that would affect tamper-proof `critic != author` enforcement.
- **Who finishes and ships:** Implementer (`ce-work` or human) executes U1–U7, passes the Verification Contract, and ships the PR.
- **Open blockers:** None.

---

## Product Contract

*Product Contract preservation: Product Contract unchanged.*

### Summary

Add an `antigravity` child host driver to Subzero backed by the local `agy` CLI's non-interactive `stream-json` stdio mode. Subzero gains the ability to run named roles (such as Explorer and Critic) on Antigravity models while continuing to run Builder roles on Pi, sharing one queuing, identity, worktree, and settle lifecycle.

### Problem Frame

Subzero's `Kernel` already supports multiple child drivers through `registerChildDriver(host, driver)`, but only the `pi` driver is registered today. Operators who want to split multi-agent swarms across Antigravity (for coordinator, Explorer, and Critic) and Pi (for isolated Builder worktrees) currently have no way to launch Antigravity children through Subzero. Running Antigravity children via the Python SDK would introduce a separate runtime binary and `GEMINI_API_KEY` credential requirement, whereas the local `agy` CLI is already authenticated through `agy login` and exposes structured stdio execution (`--input-format stream-json --output-format stream-json`), session resume (`--resume`), model discovery (`agy models`), and per-session isolation flags.

### Key Decisions

- **Use the `agy` CLI instead of the Python SDK or native parent subagents** (session-settled: user-directed — chosen over native Antigravity subagents and the `google-antigravity` Python SDK: reuses existing `agy login` auth with no `GEMINI_API_KEY` required, while giving Explorer and Critic the same Subzero identity and queuing contract as Pi builders). Governs R1, R2, R4.
- **Register `antigravity` as a first-class `Kernel` child host** — extends the existing host registry seam rather than adding a sidecar launcher, so every Subzero parent (Antigravity, Pi, Claude Code, and CLI) gains `host: antigravity` uniformly. Governs R1, R5, R6.
- **Preserve the `SUBZERO_*` identity contract across hosts** — Antigravity children receive the same tamper-proof identity and project-root variables as Pi children so downstream tools such as Egg Mind can enforce `critic != author` uniformly. Governs R4.

<!-- ce-section: work-relationships -->
### How This Work Fits Together

This plan covers the `antigravity` child driver in the `subzero` repository only. The broader split-host setup is currently understood as three separately planned pieces:

- `subzero` — Antigravity Child Driver (this plan): Enables `host: antigravity` child execution in Subzero using the `agy` CLI.
- `subzero` — Antigravity Parent Plugin (`docs/plans/2026-12-22-1322-feat-antigravity-parent-plugin-plan.md`): Implemented on `feat/antigravity-parent-plugin`; enables Antigravity as a parent host driving Subzero MCP tools and publishes `.agents/subzero/settles.jsonl`.
- `egg-mind` — Antigravity Plugin (`egg-mind/docs/plans/2026-12-22-1322-feat-antigravity-plugin-plan.md`): Shares the `SUBZERO_*` identity contract enabled by this plan and optionally consumes the parent plugin's settle log.

### Actors

- A1. **Operator** — Authenticates `agy` once with `agy login`, configures tiers/agents pointing at `host: antigravity` or `host: pi`, and runs swarms.
- A2. **Subzero Parent Host** — Any supported parent (Antigravity, Pi, Claude Code, or CLI) delegating work through `DelegationService`.
- A3. **Antigravity Child Worker** — A headless `agy` CLI process spawned per task turn under Subzero's queue and lifecycle controls.

### Requirements

**Driver registration & prerequisites**
- R1. Subzero registers an `antigravity` child driver in `Kernel` backed by the local `agy` CLI, with no dependency on the Python SDK or `GEMINI_API_KEY`.
- R2. The driver implements a prerequisite check verifying that `agy` is installed and executable, returning a clear install/login diagnostic when missing or unauthenticated.
- R3. The driver supports listing available Antigravity models via `agy models` so guided setup and config validation can discover models without hardcoding them.

**Identity, configuration & isolation**
- R4. Every spawned `agy` child turn receives `SUBZERO_AGENT_NAME`, `SUBZERO_TASK_ID`, and `SUBZERO_PROJECT_ROOT` matching the Pi driver's identity contract.
- R5. Agent and tier config supports `host: antigravity` with model, reasoning effort, execution mode (`accept-edits`, `auto`, `plan`), optional sandbox, and workspace directory mapping (including Subzero git worktrees).
- R6. Child session configuration uses per-session overrides (`--settings`, `--add-dir`, `--agent`) without mutating the operator's global Antigravity settings.

**Turn lifecycle, resume & failure handling**
- R7. Each child turn executes non-interactively via `agy`'s structured `stream-json` stdio mode and captures a complete final result, duration, and typed failure classification.
- R8. Follow-up turns via `continue` resume the existing `agy` conversation using `--resume` / `--conversation` when supported by the session.
- R9. Cancellation, optional timeouts, and leftover process cleanup stop the spawned `agy` child process cleanly without leaving orphan processes.
- R10. All existing `DelegationService` controls (`parallel` limits, `priority`, `worktree` isolation, `base` ref, and `onSettle` events) operate identically for `host: antigravity` and `host: pi`.

### Key Flows

- F1. **Delegate to an Antigravity child**
  - **Trigger:** Parent delegates a task targeting an agent or tier configured with `host: antigravity`.
  - **Actors:** A2, A3
  - **Steps:** `DelegationService` resolves the agent and queues against the model's `parallel` limit; the driver spawns `agy` with `SUBZERO_*` env vars, workspace directory, model/effort/mode flags, and `stream-json` stdio; the turn runs to completion and records its result and settle event.
  - **Outcome:** Caller receives the child's final reply and task ID; the `agy` conversation ID is persisted for later resume.
  - **Covered by:** R1, R4, R5, R6, R7, R10

- F2. **Resume a finished Antigravity child**
  - **Trigger:** Parent calls `continue` on a completed `host: antigravity` task.
  - **Actors:** A2, A3
  - **Steps:** The driver launches `agy` with the saved conversation ID via `--resume`, delivers the self-contained follow-up message, and records the new turn under the same task.
  - **Outcome:** The follow-up turn executes with prior child conversation context preserved.
  - **Covered by:** R7, R8, R10

- F3. **Missing or unauthenticated `agy` CLI**
  - **Trigger:** Prerequisite check or delegation runs when `agy` is absent or not signed in.
  - **Actors:** A1, A2
  - **Steps:** The driver fails fast with a typed error naming the missing binary or auth requirement.
  - **Outcome:** No task hangs waiting for interactive login prompts.
  - **Covered by:** R2, R7

### Acceptance Examples

- AE1. **Covers R4, R10.** Given a task targeting an `antigravity` agent named `critic` with `projectRoot=/repo`, when the driver spawns `agy`, then the child process environment contains `SUBZERO_AGENT_NAME=critic`, `SUBZERO_TASK_ID=<taskId>`, and `SUBZERO_PROJECT_ROOT=/repo`.
- AE2. **Covers R1, R7.** Given `agy` is authenticated via `agy login` with no `GEMINI_API_KEY` set, when a parent delegates a read-only prompt to `host: antigravity`, then the turn completes via `stream-json` and returns the final response without prompting for an API key.
- AE3. **Covers R8.** Given a completed `host: antigravity` task with a captured conversation ID, when the parent invokes `continue` with a follow-up message, then a new turn runs against that conversation ID rather than starting a blank conversation.
- AE4. **Covers R6.** Given an `antigravity` child launched with worktree or sandbox settings, when the turn finishes, then the operator's global `~/.gemini/antigravity-cli/settings.json` is unchanged.

### Scope Boundaries

- **Deferred for later:** Mid-turn steering (`turnSteering('antigravity')` returns `false`), interactive terminal `attach` commands, HTML session export, and remote-agent (`--remote-agent`) child execution.
- **Outside this plan's identity:** Antigravity as a parent host (separate plan), Egg Mind plugin packaging or MCP tools (separate plan), and Python SDK (`google-antigravity`) child execution.
- **Considered and not built:** `agy acp` (Agent Client Protocol) driver transport — `stream-json` NDJSON stdio matches `PiDriver`'s lightweight line-framed model and avoids implementing a full ACP client handshake; revisit only if `stream-json` lacks needed turn/event fidelity during the U1 probe.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **Extract shared child-identity and run-tag env helpers (`IDENTITY_ENV`, `RUN_TASK_ENV`, `identityOf`, `childEnvironment`, `realPathOf`) into `src/core/identity.ts`** — promotes the host-agnostic parts of `src/pi/launch.ts` so both `PiDriver` and `AntigravityDriver` emit the exact same `SUBZERO_AGENT_NAME`, `SUBZERO_TASK_ID`, `SUBZERO_PROJECT_ROOT`, and `SUBZERO_RUN_TASK` contract, and updates `src/pi/leftovers.ts` to import `RUN_TASK_ENV` and `realPathOf` from `src/core/identity.ts` with no Pi-launch coupling. Governs R4, R9.
- KTD2. **Run each `agy` turn via `agy --print --output-format stream-json --disable-slash-commands` (and `--resume <conversation-id>` on follow-up turns) with conversation ID persisted in `driverFilesFolder`** — keeps each turn self-contained and clean to cancel/timeout, avoids global settings mutation by passing per-session `--settings` / `--add-dir` / `--model` / `--effort` / `--mode`, and throws `SessionMissingError` on `resume` if the saved conversation ID file is absent. Governs R5, R6, R7, R8.
- KTD3. **Map Subzero `agent.tools` and optional `hosts.antigravity.mode` to `agy` execution modes without hanging headless runs** — read-only tool lists (`read`, `grep`, `find`, `ls` only) always force `--mode plan`; write-capable agents use `hosts.antigravity.mode` when configured (default `--mode auto`) and `--dangerously-skip-permissions` when enabled in global `hosts.antigravity`, with optional `--sandbox` controlled by `hosts.antigravity.sandbox`. Governs R5, R6.
- KTD4. **Parse `agy models` tab-separated output (`<id>\t<display-name>`) into `HostModel[]` and implement synchronous `prerequisites()` + `starterTools()`** — `agy models` (verified live on `agy 1.5.32`) emits lines of `<model-id>\t<Display Name>` after a header line; `prerequisites()` uses synchronous `spawnSync` matching `PrerequisitesCheck`; `AntigravityDriver.starterTools()` supplies `{ general: ['read', 'edit', 'write', 'bash'], fallback: ['read', 'grep', 'find', 'ls'] }` so `AgentConfig` can fill built-in agents when `medium` uses `host: antigravity`. Governs R2, R3, R5.
- KTD5. **Support multi-host `Kernel` registrations in `SetupService` and `init`/`authoring` callers without breaking existing `host_needed` contracts** — `SetupService.host` (`src/service/setup-service.ts:141-154`) intentionally throws `host_needed` when `host` is omitted and `Kernel` has 2+ child drivers; preserve that contract on `SetupService` while adding `--host <name>` to Pi quick init (`src/pi-parent/init.ts`), prompting via `ctx.ui.select` in Pi guided init when `supportedHosts().length > 1` on a fresh repo (or reusing an existing `medium` tier host), and auditing `src/pi-parent/authoring.ts` and `src/cli/cli.ts`. Governs R1, R3, R10.
- KTD6. **Register `ANTIGRAVITY_HOST` (`'antigravity'`) alongside `PI_HOST` across all three entrypoints (`src/mcp/main.ts`, `src/pi-parent/main.ts`, `src/cli/main.ts`)** — reads non-empty `SUBZERO_AGY` override across entrypoints, suppresses `stderr` logging in Pi's TUI (`log: () => {}` in `src/pi-parent/main.ts`), and wires `antigravityDriver.killAll()` into shutdown cleanup in `src/mcp/main.ts` and `src/pi-parent/main.ts`. Governs R1, R9, R10.

### High-Level Technical Design

```mermaid
flowchart TB
  subgraph Entrypoints["All Subzero Entrypoints"]
    MCP["src/mcp/main.ts (Antigravity & Claude)"]
    PIP["src/pi-parent/main.ts (Pi Parent)"]
    CLI["src/cli/main.ts (CLI)"]
  end

  subgraph Core["Kernel & Shared Identity"]
    K["Kernel (host registry)"]
    ID["src/core/identity.ts (SUBZERO_AGENT_NAME / TASK_ID / PROJECT_ROOT / RUN_TASK)"]
    LO["src/pi/leftovers.ts (orphan process cleanup)"]
  end

  subgraph Drivers["Child Drivers"]
    PI["PiDriver (host: pi)"]
    AGY["AntigravityDriver (host: antigravity)"]
  end

  MCP --> K
  PIP --> K
  CLI --> K
  K -->|pi| PI
  K -->|antigravity| AGY
  PI --> ID
  AGY --> ID
  PI --> LO
  AGY --> LO
  AGY -->|"agy --print --output-format stream-json"| PROC["agy CLI (reuses agy login)"]
```

**New Module Layout (`src/antigravity/`):**

```text
src/antigravity/
├── launch.ts          # agyEnvironment, agyArgs, hosts.antigravity option validation, mode mapping
├── stream-json.ts     # NDJSON line parser for agy stream-json events -> DomainEvent + final reply + conversationId + usage
├── models.ts          # `agy --version` prerequisite check, `agy models` parser, and `checkModel` probe
└── driver.ts          # ANTIGRAVITY_HOST ('antigravity') & AntigravityDriver implementing ChildDriver
```

### System-Wide Impact

- **Multi-host `SetupService`:** Registering a second child driver (`antigravity`) changes `kernel.supportedHosts()` from `['pi']` to `['pi', 'antigravity']`. Any existing test or guided-setup path that relied on `supportedHosts().length === 1` to auto-select `pi` must be audited and updated in U4 so existing `pi` setup tests continue passing cleanly.
- **Shared `src/core/identity.ts`:** `src/pi/launch.ts` re-exports `IDENTITY_ENV`, `RUN_TASK_ENV`, `ChildIdentity`, and `identityOf` from `src/core/identity.ts` so existing `PiDriver` callers and tests stay intact.
- **Sigil contracts:** Adding `AntigravityDriver` and updating multi-host `init` / entrypoints requires adding `design/antigravity-driver.sigil` and updating `design/delegation-service.sigil`, `design/pi-extension.sigil`, `design/cli.sigil`, and `design/claude-mcp-server.sigil` (`design/kernel.sigil` is already driver-agnostic and stays unchanged).

### Risks & Dependencies

- **Risk — Exact `agy` `stream-json` event schema & `SUBZERO_*` env propagation:** We verified `agy --help`, `agy --version` (`1.5.32`), and `agy models` live, but have not yet captured a live `agy --print --output-format stream-json` NDJSON transcript or confirmed whether `agy` forwards `SUBZERO_*` env vars to child MCP servers. Mitigated by U1's characterization probe before implementing the parser in U3.
- **Risk — Interactive permission prompts in headless `agy` runs:** If `agy` prompts for tool approval in `--mode accept-edits` or `--mode auto`, a headless child turn would stall until timeout. Mitigated by testing non-interactive flags (`--mode plan` for read-only, `--mode auto` / `--dangerously-skip-permissions` for writers) in U1 and enforcing idle/wall-clock timeouts in U3.
- **Dependency — Local `agy` CLI authentication:** Requires `agy` on `PATH` (or `SUBZERO_AGY`) signed in via `agy login`; no `GEMINI_API_KEY` is required.

---

## Implementation Units

### U1. Live `agy` probe characterization & shared child-identity extraction (`src/core/identity.ts`)

- **Goal:** Capture the exact `agy --print --output-format stream-json` NDJSON event schema and `SUBZERO_*` env propagation behavior, and extract host-agnostic child-identity helpers from `src/pi/launch.ts` into `src/core/identity.ts`.
- **Requirements:** R4, R7 (KTD1)
- **Dependencies:** None
- **Execution note:** Start with a minimal live characterization probe of `agy --print --output-format stream-json` (and env propagation) so U3's parser is built against verified NDJSON events rather than guessed field names.
- **Files:**
  - Create: `src/core/identity.ts`, `test/core/identity.test.ts` (catches `SUBZERO_*` stripping/injection across hosts; misses `agy` process spawning, covered in U3/U6)
  - Modify: `src/pi/launch.ts` (re-export `IDENTITY_ENV`, `RUN_TASK_ENV`, `ChildIdentity`, `identityOf`, `realPathOf` from `../core/identity.js`), `src/pi/leftovers.ts` (import `RUN_TASK_ENV` and `realPathOf` from `../core/identity.js`)
- **Approach:**
  1. Run one minimal read-only live probe of `agy --print --output-format stream-json` to record the exact JSON keys for assistant text, conversation ID, tool activity, usage, and error events, and confirm `SUBZERO_AGENT_NAME` propagation.
  2. Move `IDENTITY_ENV`, `RUN_TASK_ENV`, `ChildIdentity`, `identityOf`, `identityVariables`, `realPathOf`, and a base `childEnvironment(inherited, options)` helper into `src/core/identity.ts`.
  3. Update `src/pi/launch.ts` and `src/pi/leftovers.ts` to import from `../core/identity.js` while keeping `CHILD_ENV` (`PI_OFFLINE`, `PI_TELEMETRY`) in `piEnvironment`.
- **Patterns to follow:** `src/pi/launch.ts:15-64`.
- **Test scenarios:**
  - Covers AE1: `childEnvironment` strips inherited `SUBZERO_*` variables when no identity is passed and injects exact `SUBZERO_AGENT_NAME`, `SUBZERO_TASK_ID`, `SUBZERO_PROJECT_ROOT`, and `SUBZERO_RUN_TASK` when provided.
  - Regression: All existing `test/pi/launch.test.ts` and `test/pi/driver.test.ts` cases pass unchanged.
- **Verification:** `npm run typecheck` and `test/core/identity.test.ts` + `test/pi/` pass; exact `agy` `stream-json` event shapes are documented for U3.

### U2. `agy` launch builder, prerequisite check, `listModels`, and `checkModel` (`src/antigravity/launch.ts`, `src/antigravity/models.ts`)

- **Goal:** Build `agy` CLI argument construction, `hosts.antigravity` global option validation, `agy --version` prerequisite check, `agy models` parser, and `checkModel` probe.
- **Requirements:** R2, R3, R4, R5, R6 (KTD2, KTD3, KTD4)
- **Dependencies:** U1
- **Files:**
  - Create: `src/antigravity/launch.ts`, `src/antigravity/models.ts`, `test/antigravity/launch.test.ts`, `test/antigravity/models.test.ts` (catches flag building, mode mapping, global option validation, and `agy models` parsing; misses live child process lifecycle, covered in U3/U6)
- **Approach:**
  1. In `src/antigravity/launch.ts`, validate optional global `hosts.antigravity` keys (`sandbox?: boolean`, `mode?: 'plan' | 'accept-edits' | 'auto'`, `dangerously_skip_permissions?: boolean`, `agent?: string`, `settings?: string`).
  2. Build `agyArgs` mapping `agent.model` -> `--model`, `agent.thinking` -> `--effort` (`off` -> `none`, `minimal` -> `low`, `low`/`medium`/`high`/`xhigh`/`max` verbatim), read-only tools -> `--mode plan` (always), write-capable tools -> `hosts.antigravity.mode ?? 'auto'` (plus `--dangerously-skip-permissions` when enabled), workspace dir -> `--add-dir`, optional `--sandbox` / `--settings` / `--agent`, `--print`, `--output-format stream-json`, `--disable-slash-commands`, and optional `--resume <conversationId>`.
  3. In `src/antigravity/models.ts`, implement synchronous `checkPrerequisites` (`spawnSync` of `agy --version`, returning a clear install/login message on `ENOENT`/failure), `parseAgyModels(stdout)` parsing tab-separated `<id>\t<name>` lines from `agy models` into `HostModel[]` (`name: id`, `endpoint: modelEndpoint(id)`, `reasoning: true`, `thinkingLevels: ['off', 'low', 'medium', 'high', 'xhigh', 'max']`, `input: ['text']`), and `checkModel` sending a one-word probe prompt via `agy --print --output-format stream-json`.
- **Patterns to follow:** `src/pi/launch.ts` option validation and `PiDriver.prerequisites` / `listModels` / `checkModel` in `src/pi/driver.ts`.
- **Test scenarios:**
  - Happy path: Read-only agent (`tools: ['read', 'grep', 'find', 'ls']`) produces `--mode plan`; write-capable agent produces `--mode auto`; `--resume <id>` is appended only on resumed turns.
  - Happy path: `parseAgyModels` parses real `agy models` output (`gemini-4-neon-high\tGemini Neon (High)`) into `HostModel[]`, skipping header lines (`Fetching available models...`).
  - Error path: Unknown key in `hosts.antigravity` returns a clear validation error before spawning `agy`; missing `agy` binary returns an actionable prerequisite error mentioning `agy login`.
  - Covers AE4: Launch args never modify global `~/.gemini/antigravity-cli/settings.json` and pass per-session `--settings` only when configured.
- **Verification:** `test/antigravity/launch.test.ts` and `test/antigravity/models.test.ts` pass.

### U3. `agy` `stream-json` parser and `AntigravityDriver` (`src/antigravity/stream-json.ts`, `src/antigravity/driver.ts`)

- **Goal:** Implement `ANTIGRAVITY_HOST = 'antigravity'` and `AntigravityDriver` (`ChildDriver` + `ChildPort` with `start`, `resume`, `cancel`, `killAll`, `starterTools`, timeouts, and leftover process cleanup).
- **Requirements:** R1, R4, R7, R8, R9, R10, F1, F2, F3, AE1, AE2, AE3 (KTD1, KTD2, KTD3, KTD4)
- **Dependencies:** U1, U2
- **Files:**
  - Create: `src/antigravity/stream-json.ts`, `src/antigravity/driver.ts`, `test/antigravity/stream-json.test.ts` (catches NDJSON framing, partial chunks, usage/error extraction, and conversation ID capture; end-to-end spawn/cancel/resume covered in U6)
- **Approach:**
  1. In `src/antigravity/stream-json.ts`, parse line-delimited JSON from `agy`'s stdout (handling chunk boundaries and malformed/non-JSON lines safely) into Subzero `DomainEvent`s (`prompt_sent`, `tool_activity`, `agent_message`, `live_status`), final assistant text, captured `conversationId`, `SessionUsage`, `ResultStatus` (`completed`, `failed`, `cancelled`), and `FailureKind` (`timeout`, `idle_timeout`, `crashed`, `error`).
  2. In `src/antigravity/driver.ts`, implement `AntigravityDriver implements ChildDriver` (with `AntigravityDriverOptions` accepting `agyCommand`, `env`, `log?: (message: string) => void`, timeouts, and `processes`):
     - `port`: `start`, `resume`, `steers: false`.
     - Persist the captured `conversationId` in `<driverFilesFolder>/agy-session.json` so `resume` loads it and throws `SessionMissingError` if missing.
     - Spawn `agy` with `cwd = request.workingDirectory ?? request.projectRoot` and `env = childEnvironment(baseEnv, { identity: identityOf(...), runTask: request.taskId })`.
     - Enforce `agent.timeout` and `agent.idleTimeout`, handle `cancel()` via `SIGTERM` -> `SIGKILL`, and run `findLeftovers` / `killLeftovers` (reused from `src/pi/leftovers.ts`) using `SUBZERO_RUN_TASK`.
     - Implement `killAll()` for clean server shutdown and `starterTools()` returning `{ general: ['read', 'edit', 'write', 'bash'], fallback: ['read', 'grep', 'find', 'ls'] }`.
- **Patterns to follow:** `src/pi/driver.ts` (`PiDriver`, `RunActivity`, `leftovers.ts` integration) and `src/core/types.ts` (`ChildDriver`, `ChildPort`, `ChildOutcome`, `SessionMissingError`).
- **Test scenarios:**
  - Happy path: `stream-json` parser handles chunked NDJSON lines, extracts final assistant text, conversation ID, and usage, and ignores non-JSON startup noise on stdout.
  - Error path: Auth error or non-zero exit without final text classifies as `status: 'failed'` with descriptive message and captured stderr tail.
  - Edge case: `resume` throws `SessionMissingError` when `agy-session.json` does not exist in `driverFilesFolder`.
- **Verification:** `test/antigravity/stream-json.test.ts` passes and `AntigravityDriver` satisfies `ChildDriver` under `tsc --noEmit`.

### U4. Multi-host `SetupService` & `init` compatibility

- **Goal:** Ensure `SetupService` and `init` entrypoints behave cleanly when `Kernel` registers both `pi` and `antigravity`, preserving existing `pi` default behavior while allowing explicit `--host antigravity` (or per-tier host selection).
- **Requirements:** R1, R3, R10 (KTD5)
- **Dependencies:** U3
- **Files:**
  - Modify: `src/service/setup-service.ts`, `src/cli/cli.ts`, `src/pi-parent/init.ts`, `src/pi-parent/authoring.ts`
  - Test: `test/service/setup-service-multihost.test.ts` (catches multi-host `SetupService` host resolution, explicit `host: 'antigravity'`, fresh-project Pi guided/quick init host selection, and `authoring.ts` multi-host calls)
- **Approach:**
  1. Preserve `SetupService`'s `host_needed` error when `host` is omitted and `supportedHosts().length > 1` (so `test/service/setup-service.test.ts:56-62` stays green), and ensure `listModels`/`checkModel` dispatch cleanly for `antigravity`.
  2. In `src/pi-parent/init.ts`: add `--host` (`host: { type: 'string' }`) to `quick()` and `INIT_SYNTAX` (updating `starterHost()` to accept an explicit host, matching `src/cli/cli.ts`), and in `guided()` resolve host before instantiating `SetupService` (reusing an existing `medium` tier host when present, or prompting via `ctx.ui.select` on a fresh repo when `supportedHosts().length > 1`).
  3. Audit `src/pi-parent/authoring.ts:253` and `src/cli/cli.ts` so every `new SetupService(...)` call passes a resolved host (existing `medium` tier host or explicit `--host`) when multiple child hosts are registered.
- **Patterns to follow:** `src/service/setup-service.ts`, `src/cli/cli.ts:59,161` (`--host`), and `test/service/setup-service.test.ts`.
- **Test scenarios:**
  - Happy path: With both `pi` and `antigravity` registered, `SetupService` with `host: 'antigravity'` lists Antigravity models and validates Antigravity tier changes.
  - Happy path: On an unconfigured repo with both hosts registered, Pi guided `/subzero init` prompts via `ctx.ui.select` for host before calling `SetupService`, and Pi quick `/subzero init <model> --host antigravity` succeeds.
  - Regression: Existing `test/service/setup-service.test.ts:56-62` and `test/pi-parent/init.test.ts:128-136` continue asserting `host_needed` when `host` is omitted with 2+ registered hosts.
  - Error path: Passing an unknown `host` returns `SetupServiceError` (`unsupported_host`) naming both `pi` and `antigravity`.
- **Verification:** Existing `test/service/setup-service.test.ts`, `test/pi-parent/init.test.ts`, `test/cli/cli.test.ts`, and new `test/service/setup-service-multihost.test.ts` all pass.

### U5. Register `ANTIGRAVITY_HOST` across all Subzero entrypoints

- **Goal:** Wire `AntigravityDriver` into `src/mcp/main.ts`, `src/pi-parent/main.ts`, and `src/cli/main.ts` so every parent host can delegate to `host: antigravity`.
- **Requirements:** R1, R9, R10 (KTD6)
- **Dependencies:** U3, U4
- **Files:**
  - Modify: `src/mcp/main.ts`, `src/pi-parent/main.ts`, `src/cli/main.ts`
  - Test: Covered by U6 integration tests + existing `test/cli/cli.test.ts` and `test/mcp/server.test.ts`
- **Approach:**
  1. In each entrypoint, read `SUBZERO_AGY` with empty-string normalization (`setting(env.SUBZERO_AGY)` in `src/mcp/main.ts`; truthy non-empty check in `src/cli/main.ts` and `src/pi-parent/main.ts`), instantiate `AntigravityDriver` (passing `log: () => {}` in `src/pi-parent/main.ts` so diagnostics never write to Pi's TUI stderr), and call `kernel.registerChildDriver(ANTIGRAVITY_HOST, antigravityDriver)`.
  2. Call `antigravityDriver.killAll()` alongside `piDriver.killAll()` in shutdown handlers (`src/mcp/main.ts` and `src/pi-parent/main.ts`).
- **Patterns to follow:** `PI_HOST` / `SUBZERO_PI` wiring in `src/mcp/main.ts:23-27,84`.
- **Test scenarios:**
  - Integration: `DelegationService` with both `pi` and `antigravity` registered routes `builder` (`host: pi`) to `PiDriver` and `critic` (`host: antigravity`) to `AntigravityDriver` in the same session.
- **Verification:** `npm run build` succeeds and all entrypoint tests pass.

### U6. End-to-end `AntigravityDriver` integration tests with fake `agy` CLI

- **Goal:** Verify full `AntigravityDriver` lifecycle (`start`, `resume`, `cancel`, timeouts, `SUBZERO_*` env vars, `worktree` isolation, `settles.jsonl` with `host: 'antigravity'`, and mixed `pi` + `antigravity` swarms) using a deterministic fake `agy` script.
- **Requirements:** R1–R10, F1–F3, AE1–AE4
- **Dependencies:** U3, U5
- **Files:**
  - Create: `test/antigravity/fake-agy.mjs`, `test/antigravity/driver.test.ts` (catches real child-process spawning, stdio framing, env injection, resume persistence, timeout/cancel/leftover cleanup, and `settles.jsonl` integration; misses live Antigravity backend auth, verified by manual smoke)
- **Approach:**
  1. Create a lightweight Node fake `agy` script (`test/antigravity/fake-agy.mjs`) that records received argv, cwd, and `SUBZERO_*` env vars, handles `--version`, `models`, `--print --output-format stream-json`, `--resume <id>`, slow/hanging turns, and auth/crash failures.
  2. Write comprehensive tests in `test/antigravity/driver.test.ts` exercising `AntigravityDriver` directly and through `DelegationService`.
- **Patterns to follow:** `test/pi/driver.test.ts` and `test/helpers.ts` (`FAKE_PI`).
- **Test scenarios:**
  - Covers AE1: Delegating to an `antigravity` agent named `critic` passes `SUBZERO_AGENT_NAME=critic`, `SUBZERO_TASK_ID=<id>`, `SUBZERO_PROJECT_ROOT=<root>`, and `SUBZERO_RUN_TASK=<id>` to the spawned process.
  - Covers AE2: Delegating with no `GEMINI_API_KEY` set completes via `stream-json` and records `host: 'antigravity'` in `.agents/subzero/settles.jsonl`.
  - Covers AE3: Calling `continue` on a finished `antigravity` task invokes `agy` with `--resume <captured-conversation-id>` and returns turn 2's reply.
  - Covers F3: Missing `agy` binary or auth failure fails fast with a clear error message and never hangs.
  - Error path: Timeout and `cancel()` terminate the child process and kill spawned orphan processes cleanly.
  - Integration: A single `DelegationService` session delegates one task to `host: pi` and another to `host: antigravity` with independent `parallel` limits and worktree isolation.
- **Verification:** `npx vitest run test/antigravity` passes 100%.

### U7. Update Sigil contracts and verify alignment

- **Goal:** Document `AntigravityDriver` in `design/antigravity-driver.sigil` and update `design/delegation-service.sigil`, `design/pi-extension.sigil`, `design/cli.sigil`, and `design/claude-mcp-server.sigil` for multi-host child drivers and init, then run `sigil check --design-only`.
- **Requirements:** R1–R10
- **Dependencies:** U1–U6
- **Files:**
  - Create: `design/antigravity-driver.sigil`
  - Modify: `design/delegation-service.sigil`, `design/pi-extension.sigil`, `design/cli.sigil`, `design/claude-mcp-server.sigil`
  - Test: `Test expectation: none -- contract verification is enforced by sigil check.`
- **Approach:**
  1. Author `design/antigravity-driver.sigil` following `sigil-author` section ordering (`goal`, `state`, `logic`, `constraints`, `cases`, `interface`, `decisions`), keeping lines under 79 chars.
  2. Update `design/delegation-service.sigil`, `design/pi-extension.sigil`, `design/cli.sigil`, and `design/claude-mcp-server.sigil` for multi-host child driver registration and `--host` / guided host selection (`design/kernel.sigil` is already driver-agnostic).
  3. Run `sigil check --design-only` and confirm zero new syntax, line-length, or tag diagnostics.
- **Patterns to follow:** `design/pi-driver.sigil`.
- **Verification:** `sigil check --design-only` reports zero new design errors.

---

## Verification Contract

| Check | Command | Covers | Done Signal |
|---|---|---|---|
| Typecheck | `npm run typecheck` | U1–U6 | Zero TypeScript errors |
| Antigravity driver & core suites | `npx vitest run test/core/identity.test.ts test/antigravity test/service/setup-service-multihost.test.ts` | U1–U6, AE1–AE4 | All new unit and fake-`agy` integration tests pass |
| Full test suite | `npm test` | U1–U6 | Zero regressions across Pi, MCP, CLI, and service suites |
| Bundle builds | `npm run build && npm run release:antigravity:build` | U5 | All `dist/*.js` and `dist-antigravity-plugin/` bundles build cleanly |
| Sigil contract check | `sigil check --design-only` | U7 | Zero new design errors on touched/new `.sigil` specs |
| Manual live smoke (post-build) | Delegate a read-only prompt to `host: antigravity` with real `agy` CLI (`GEMINI_API_KEY` unset), then `continue` it | AE1, AE2, AE3 | Real `agy` completes turn 1, resumes turn 2 via `--resume`, and logs `host: "antigravity"` in `.agents/subzero/settles.jsonl` |

---

## Definition of Done

- All 7 implementation units (U1–U7) are implemented with their corresponding test files and passing scenarios.
- `SUBZERO_AGENT_NAME`, `SUBZERO_TASK_ID`, `SUBZERO_PROJECT_ROOT`, and `SUBZERO_RUN_TASK` are shared via `src/core/identity.ts` across both `PiDriver` and `AntigravityDriver`.
- `host: antigravity` works from Antigravity MCP, Pi parent, Claude Code MCP, and CLI with zero `GEMINI_API_KEY` or Python SDK dependency.
- Existing `pi` setup, driver, MCP, and CLI suites pass with zero behavioral regressions.
- All Verification Contract checks pass.
- Any dead-end, temporary, or experimental code from implementation is removed before final commit/PR.

---

## Sources / Research

- `src/kernel/kernel.ts:34,38-43` — `Kernel.registerChildDriver(host, driver)` multi-host registry seam; currently only `PI_HOST` (`'pi'`) is registered (`src/pi-parent/main.ts:12`, `src/mcp/main.ts:26`, `src/cli/main.ts:12`).
- `src/config/agent-config.ts:7-8,39,164-165,301-304,641-647` — `AgentConfig` is already host-agnostic (`modelEndpoint` accepts bare model IDs; `hosts.<host>` is driver-owned; `fillBuiltInAgents` reads `starterTools()` from the registered driver).
- `src/service/setup-service.ts:141-154` — `SetupService.host` currently throws `host_needed` when `host` is omitted and more than one child host is registered.
- `src/pi/launch.ts:15-64` & `src/pi/leftovers.ts` — `IDENTITY_ENV`, `RUN_TASK_ENV`, `identityOf`, and orphan-process cleanup contract to share with `AntigravityDriver`.
- Live local CLI inspection (`agy --version` -> `1.5.32`, `agy --help`, `agy models`) — verified `--print`, `--output-format stream-json`, `--resume`/`--conversation`, `--model`, `--effort`, `--mode (accept-edits|auto|plan)`, `--sandbox`, `--settings`, `--add-dir`, `--disable-slash-commands`, and tab-separated `agy models` output.
- Companion plans: `docs/plans/2026-12-22-1322-feat-antigravity-parent-plugin-plan.md` (implemented on `feat/antigravity-parent-plugin`, commit `8a4ffe9`) and `egg-mind/docs/plans/2026-12-22-1322-feat-antigravity-plugin-plan.md` (sibling repo).
