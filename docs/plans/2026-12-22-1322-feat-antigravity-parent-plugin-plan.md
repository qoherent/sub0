---
title: Antigravity Parent Plugin - Plan
type: feat
date: 2026-12-22
topic: antigravity-parent-plugin
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Antigravity Parent Plugin - Plan

## Goal Capsule

- **Objective:** Enable an Antigravity main session to install Subzero as a standalone plugin and reliably delegate, monitor, steer/continue, cancel, and discard child tasks (via registered child host drivers such as Pi, and Antigravity once the separate child-driver plan lands) while publishing a generic turn-settled event log for optional downstream consumers.
- **Means:** Extract shared coordinator logic from `src/pi-parent/` into a host-agnostic `src/parent/` layer (KTD1), persist generic turn-settled JSONL records in `.agents/subzero/` from `TaskStore`/`DelegationService` (KTD2), add a scoped `antigravity` parent adapter mode in `src/mcp/` that enables full coordinator parity without breaking Claude Code contracts (KTD3, KTD4), and package the standalone Antigravity plugin bundle (KTD5).
- **Product authority:** This plan owns the Antigravity parent adapter, shared parent extraction, plugin bundle, and generic settle log contract in the `subzero` repository. The `antigravity` child driver and the Egg Mind Antigravity plugin are separate plans and are not active scope here.
- **Execution profile:** Single PR in the `subzero` repository (Standard/Deep implementation plan, 6 dependency-ordered units).
- **Stop conditions:** Stop and ask the user if Sigil contract alignment reveals an incompatible public interface break for existing Claude Code or Pi parent callers.
- **Who finishes and ships:** Implementer (`ce-work` or human) executes U1–U6, passes the Verification Contract, and ships the PR.
- **Open blockers:** None.

---

## Product Contract

*Product Contract preservation: Minor terminology alignment on AE2 (`task_id`/`duration`/`worktree` aligned to the existing `SettleEvent` v1 field names `taskId`/`durationMs`/`workspace`); no scope change.*

### Summary

Ship Subzero as a standalone Antigravity plugin bundling its 6-tool MCP server (`delegate`, `tasks`, `await`, `continue`, `cancel`, `discard`), guidance skills/rules, and an `antigravity` parent-host mode that works cleanly without Claude Code hooks — built on a shared parent coordinator layer extracted from `src/pi-parent/`. At the same time, persist every ended child turn as a generic, Egg Mind-agnostic record in `.agents/subzero/` so external tools can reconcile finished turns at zero model tokens.

### Problem Frame

Subzero's MCP server (`src/mcp/server.ts`) already exposes the full delegation surface over stdio, which Antigravity supports natively via `mcp_config.json`. However, the MCP server currently relies on Claude Code-specific hooks and metadata (`readCallMarker`, `readPromptMarker`, `WakeMarkers`, `parentIsNonInteractive()`, and `claudecode/toolUseId`) for wait interruption and wake signaling, lacks coordinator capabilities that have accumulated inside `src/pi-parent/` (`meta`, `key`, `wait_for: "all" | "any"`, adaptive heartbeats, `tasks` `status` filter, batch `discard`), and `DelegationService.onSettle` only emits an in-process Pi event (`subzero:turn-settled`) with no durable log on disk. Without extracting shared parent logic, isolating Claude-only assumptions from Antigravity mode, and adding a persistent settle log, Antigravity cannot act as a first-class Subzero parent alongside Pi and Claude Code.

### Key Decisions

- **Ship Subzero as its own standalone Antigravity plugin** (session-settled: user-directed — chosen over bundling Subzero and Egg Mind into one combined plugin: matches the existing two-package split on Pi and keeps Subzero usable without Egg Mind). Governs R1, R2.
- **Publish a one-way, Egg Mind-agnostic persistent settle log** (session-settled: user-directed — chosen over a Subzero callback webhook or coordinator-driven manual cleanup: keeps Subzero completely decoupled from Egg Mind while enabling zero-token reconciliation by any consumer). Governs R6, R7, R8.
- **Reuse the existing 6-tool MCP server rather than building a second delegation protocol** — preserves parity across parent hosts and avoids divergent behavior. Governs R2, R3, R4.

<!-- ce-section: work-relationships -->
### How This Work Fits Together

This plan covers the Antigravity parent plugin and persistent settle log in the `subzero` repository only. The broader split-host setup is currently understood as three separately planned pieces:

- `subzero` — Antigravity Parent Plugin (this plan): Enables Antigravity to act as a Subzero parent host and publishes the generic turn-settled log contract.
- `subzero` — Antigravity Child Driver (`docs/plans/2026-12-22-1322-feat-antigravity-child-driver-plan.md`): Can proceed independently of this plan; adds `host: antigravity` so this plugin can delegate to Antigravity children as well as Pi children.
- `egg-mind` — Antigravity Plugin (`egg-mind/docs/plans/2026-12-22-1322-feat-antigravity-plugin-plan.md`): Optionally consumes the persistent settle log published by this plan to perform zero-token lease cleanup and smart `cap_on_fail`.

### Actors

- A1. **Operator** — Installs the Subzero Antigravity plugin and configures `.agents/subzero.yaml` (or `~/.agents/subzero.yaml`).
- A2. **Antigravity Main Session** — Uses the Subzero MCP tools to delegate, await, continue, cancel, and discard child tasks.
- A3. **Optional Downstream Consumer** (such as Egg Mind) — Reads the generic persistent settle log without Subzero knowing the consumer exists.

### Requirements

**Plugin packaging & discoverability**
- R1. Subzero packages a self-contained Antigravity plugin containing its plugin manifest, stdio MCP configuration, and concise routing guidance skills/rules.
- R2. The plugin exposes all 6 existing Subzero MCP tools (`delegate`, `tasks`, `await`, `continue`, `cancel`, `discard`) backed by `DelegationService`.

**Antigravity parent adaptation**
- R3. When running under Antigravity (with no Claude Code hooks or `claudecode/toolUseId` metadata), `delegate`, `tasks`, `await`, `continue`, `cancel`, and `discard` function cleanly without errors or hung waits.
- R4. Optional caller metadata (`meta`) can be passed on `delegate` so downstream consumers can correlate settled turns back to their own handles or worker IDs, matching the existing Pi `subagent` contract.
- R5. The plugin's routing guidance instructs Antigravity when to pass `workspace: worktree`, `base`, `priority`, and named agents without requiring Claude Code-specific hook injection.

**Persistent generic settle log contract**
- R6. Whenever any child turn ends (completed, failed, cancelled, or timed out), `DelegationService` appends a durable JSONL record to a generic settle log under `.agents/subzero/`.
- R7. Each settle record contains only generic Subzero lifecycle facts (task ID, turn number, agent name, host, status, failure kind, duration, usage, worktree branch/path facts, timestamp, and caller `meta`) with zero Egg Mind-specific fields or coupling.
- R8. Writes to the settle log are append-only and safe under concurrent child turn completions.

### Key Flows

- F1. **Delegate and collect a child task from Antigravity**
  - **Trigger:** Antigravity main session calls Subzero MCP `delegate` with an agent, brief, optional `workspace`, `base`, `priority`, and `meta`.
  - **Actors:** A2
  - **Steps:** Subzero validates config, launches the child turn via the registered host driver, returns the task ID (or waits if `wait: true`), and records the completed/failed turn in `.agents/subzero/`.
  - **Outcome:** Antigravity receives the full child reply via `delegate` or `await`, and a generic settle record is durably appended to `.agents/subzero/`.
  - **Covered by:** R2, R3, R4, R6, R7, R8

- F2. **Standalone operation without Egg Mind**
  - **Trigger:** Operator installs only the Subzero Antigravity plugin with no Egg Mind plugin present.
  - **Actors:** A1, A2
  - **Steps:** Subzero delegates tasks and appends settle records normally with no errors or missing-consumer warnings.
  - **Outcome:** Subzero functions identically with or without downstream consumers.
  - **Covered by:** R1, R6, R7

### Acceptance Examples

- AE1. **Covers R2, R3.** Given the Subzero Antigravity plugin is enabled in a repo with no Claude Code hooks installed, when Antigravity calls `delegate`, `tasks`, `await`, `continue`, `cancel`, and `discard`, then every tool succeeds without referencing missing Claude marker files.
- AE2. **Covers R4, R6, R7.** Given Antigravity calls `delegate` with `meta: { worker_id: "w_leaf1", cap_on_fail: "true" }`, when that child turn fails with a non-transient error, then `.agents/subzero/` contains a durable settle JSONL line preserving `taskId`, `agent`, `host`, `status`, `failureKind`, `durationMs`, `workspace`, `settledAt`, and the exact `meta` object.
- AE3. **Covers R8.** Given two child tasks finish concurrently, when both settle records are appended, then neither JSONL line is truncated or interleaved.

### Scope Boundaries

- **Deferred for later:** Antigravity-native UI status cards, mid-wait user-typing interruption equivalents (if Antigravity exposes no prompt-marker hook), and publishing to an external Antigravity marketplace.
- **Outside this plan's identity:** Implementing the `antigravity` child driver (separate plan), Egg Mind MCP tools or skills (separate plan), and modifying Egg Mind's state store.
- **Considered and not built:** A file-locking daemon or SQLite settle store (single-line atomic `appendFileSync` matches `TaskStore`'s existing `index.jsonl` and `events.jsonl` pattern; revisit only if multi-process writers contend heavily on large settle payloads).

---

## Planning Contract

### Key Technical Decisions

- KTD1. **Extract host-agnostic coordinator modules into `src/parent/` while keeping `SettleEvent` types in `src/core/types.ts` and `src/service/settle-event.ts`** (session-settled: user-directed — chosen over duplicating `pi-parent` helpers inside `src/mcp/`: `heartbeat.ts`, `replies.ts`, and `anyHeadline` have zero Pi SDK imports and give Pi and Antigravity one shared implementation parameterized by `ParentToolNames`, while placing `SettleEvent` in `core`/`service` keeps the layer graph strictly acyclic: `parent -> service -> store -> core`). Governs R2, R3, R4.
- KTD2. **Persist `.agents/subzero/settles.jsonl` directly from `TaskStore` via `DelegationService` before the `parentSessionId` guard** — extends `SettleReport` with `host` (from `task.agent.host`) and `settledAt` (stamped once per settled turn), makes `SettleEvent.sessionId` optional, attaches `store.appendSettle(...)` before `if (parentSessionId === undefined) return;` in `DelegationService.track()` (so CLI and hookless runs still log settles), and keeps `settleListeners` gated on `parentSessionId !== undefined` to preserve existing `DelegationService` contracts. Governs R6, R7, R8.
- KTD3. **Introduce an explicit parent-adapter mode (`claude-code` vs. `antigravity`) in `src/mcp/main.ts` and `src/mcp/server.ts`** — selected via `SUBZERO_PARENT_ADAPTER=antigravity` (defaulting to `claude-code`). In `antigravity` mode: register `kernel.registerParentAdapter('antigravity')`, set `nonInteractive: false` (bypassing `parentIsNonInteractive()`, which otherwise sees no TTY under a GUI/daemon Antigravity host and forces synchronous `wait: true`), omit `wakeDataDir` (disabling Claude readiness/wake/typing markers), synthesize a stable per-process `parentSessionId` (enabling background delegation and session-scoped `tasks`/`cancel`), and replace Claude-specific `PASS_BACK` wording with host-neutral guidance. Governs R3.
- KTD4. **Scope new MCP coordinator parity extensions (`meta`, `key`, `wait_for: "all" | "any"`, adaptive heartbeats, `tasks` `status` filter, batch `discard`) to `parentAdapter === 'antigravity'` and add `mark?: boolean` to `DelegationService.waitAny`** — existing `test/mcp/server.test.ts` and `design/claude-mcp-server.sigil` explicitly forbid `key`, `meta`, heartbeats, and listing format changes on `claude-code` mode; gating these tool schema/behavior extensions on `antigravity` mode delivers full Pi parity for Antigravity with zero regressions on Claude Code, and adding `mark?: boolean` (default `true`) to `DelegationService.waitAny` preserves MCP `await`'s deferred-result delivery contract when `wait_for: "any"` exceeds `TOOL_RESULT_LIMIT`. Governs R2, R4.
- KTD5. **Build the standalone Antigravity plugin into `dist-antigravity-plugin/` via a dedicated release script** — mirrors `scripts/build-plugin.mjs` and `scripts/build-pi-package.mjs`, emitting a native Antigravity plugin root (`plugin.json`, `package.json` with `{ "type": "module" }`, `LICENSE`, `mcp_config.json`, `rules/AGENTS.md`, `skills/subzero/SKILL.md`, and bundled `dist/server.js`) with `SUBZERO_PARENT_ADAPTER=antigravity` configured in `mcp_config.json`. Governs R1, R5.

### High-Level Technical Design

```mermaid
flowchart TB
  subgraph Parents["Parent Adapters (Thin Host Wrappers)"]
    PI_P["src/pi-parent/ (Pi Extension)"]
    MCP_C["src/mcp/ (mode: claude-code)"]
    MCP_A["src/mcp/ (mode: antigravity)"]
  end

  subgraph Shared["Acyclic Shared Core (parent -> service -> store -> core)"]
    PAR["src/parent/ (heartbeat, replies, tool-names)"]
    SVC["src/service/ (DelegationService, settle-event, task-meta, task-key)"]
    STR["src/store/TaskStore (.agents/subzero/settles.jsonl)"]
    COR["src/core/types.ts (SettleEvent, Result, TaskMeta)"]
  end

  PI_P --> PAR
  MCP_A --> PAR
  PAR --> SVC
  PI_P --> SVC
  MCP_C --> SVC
  MCP_A --> SVC
  SVC --> STR
  STR --> COR
  SVC --> COR
  STR -.->|one-way optional read| CONS["External Consumer (e.g. Egg Mind)"]
```

**Expected Antigravity Plugin Output Structure (`dist-antigravity-plugin/`):**

```text
dist-antigravity-plugin/
├── plugin.json             # Native Antigravity plugin manifest ("name": "subzero")
├── package.json            # { "type": "module" } so Node 22 loads ESM dist/server.js outside the repo
├── LICENSE                 # Copied Apache-2.0 license
├── mcp_config.json         # Stdio MCP server running node dist/server.js with SUBZERO_PARENT_ADAPTER=antigravity
├── dist/
│   └── server.js           # Bundled Subzero MCP server (from npm run build)
├── rules/
│   └── AGENTS.md           # Concise Antigravity routing rules (worktree, base, priority, named agents)
└── skills/
    └── subzero/
        └── SKILL.md        # Subzero workflow & delegation skill for Antigravity
```

### System-Wide Impact

- **Shared parent refactor (`src/parent/` + `src/service/settle-event.ts`):** `src/pi-parent/{settle-event,heartbeat,replies}.ts` remain as thin re-exports during/after extraction so existing `test/pi-parent/` import paths stay intact while `src/pi-parent/extension.ts` consumes `src/parent/` directly. `test/pi-parent/settle-event.test.ts` is updated to assert the additive `host` and `settledAt` fields on `SettleEvent` v1.
- **Claude Code compatibility:** Defaulting `SUBZERO_PARENT_ADAPTER` to `claude-code` and scoping the new MCP schema/behavior extensions (`meta`, `key`, `wait_for`, heartbeats, `status` filter, batch `discard`) to `antigravity` mode guarantees zero breakage of `test/mcp/server.test.ts` and `design/claude-mcp-server.sigil`.
- **Sigil contracts:** Because this repository enforces `.sigil/config.json` architectural contracts (`design/*.sigil`), adding `src/parent/`, `settles.jsonl` persistence, `waitAny(..., { mark })`, and `antigravity` parent mode requires updating the corresponding `.sigil` specs and passing `sigil check .`.

### Risks & Dependencies

- **Risk — GUI/daemon Antigravity parent has no TTY:** `parentIsNonInteractive()` returns `true` when `tty` is `??`, which would force synchronous waits on every `delegate` and `continue` call. Mitigated by KTD3 (`nonInteractive: false` in `antigravity` mode).
- **Risk — `DelegationService.track()` drops settles when `parentSessionId` is unset:** Early return on `parentSessionId === undefined` would skip `settles.jsonl` writes for CLI/hookless runs. Mitigated by KTD2 (persisting `settles.jsonl` before the `parentSessionId` guard while keeping `onSettle` listeners gated).
- **Risk — `waitAny` over `TOOL_RESULT_LIMIT` marks deferred results collected:** Mitigated by KTD4 (adding `mark?: boolean` to `DelegationService.waitAny` and passing `mark: false` from MCP `await`).
- **Dependency — Antigravity plugin root resolution:** `mcp_config.json` must resolve `dist/server.js` reliably regardless of the project working directory, and `SUBZERO_PROJECT_DIR` / MCP `roots` must resolve the active workspace root (never the plugin install directory).

---

## Implementation Units

### U1. Extract shared parent coordinator modules (`src/parent/`) and shared `SettleEvent` (`src/core/`, `src/service/`)

- **Goal:** Move host-agnostic coordinator logic (`heartbeat`, `replies`, `anyHeadline`, `ParentToolNames`) into `src/parent/` and promote `SettleEvent` to `src/core/types.ts` + `src/service/settle-event.ts` so the layer graph stays acyclic and Pi and Antigravity share one implementation.
- **Requirements:** R2, R4, R7 (KTD1)
- **Dependencies:** None
- **Files:**
  - Create: `src/parent/tool-names.ts`, `src/parent/heartbeat.ts`, `src/parent/replies.ts`, `src/service/settle-event.ts`
  - Modify: `src/core/types.ts` (add `SettleEvent` type with `host` and `settledAt`, optional `sessionId`), `src/pi-parent/extension.ts`, `src/pi-parent/settle-event.ts` (thin re-export from `../service/settle-event.js`), `src/pi-parent/heartbeat.ts` (thin re-export from `../parent/heartbeat.js`), `src/pi-parent/replies.ts` (thin re-export from `../parent/replies.js`)
  - Test: `test/parent/replies.test.ts`, `test/parent/heartbeat.test.ts`, `test/pi-parent/settle-event.test.ts` (catches tool-name parameterization, heartbeat decisions, and `SettleEvent` v1 schema; misses MCP transport wiring, covered in U3/U4)
- **Approach:**
  1. Define `ParentToolNames` (`await`, `continue`, `cancel`, `tasks`) plus `PI_TOOL_NAMES` and `MCP_PARENT_TOOL_NAMES` presets in `src/parent/tool-names.ts`.
  2. Define `SettleEvent` in `src/core/types.ts` (with additive `host`, `settledAt`, and optional `sessionId`) and move `SETTLE_CHANNEL` + `settleEvent(report)` to `src/service/settle-event.ts`, reading `settledAt` and `host` from `SettleReport` so both `TaskStore.appendSettle` and `pi.events.emit` produce identical timestamps.
  3. Move `decideHeartbeat`, `secondsToMs`, `taskStateOf`, `ACTIVITY_WINDOW_MS` to `src/parent/heartbeat.ts`.
  4. Move `stillRunningClause`, `formatInterval`, `heartbeatHeadline`, `formatDiscardBatch`, `formatTaskListing`, `parseStatusFilter`, `STATUS_VALUES` (from `src/pi-parent/replies.ts`) and `anyHeadline` + `IDLE_ANY_NOTE` (from `src/pi-parent/extension.ts`) into `src/parent/replies.ts`, parameterized by `ParentToolNames` (defaulting to `PI_TOOL_NAMES`).
  5. Keep `src/pi-parent/{settle-event,heartbeat,replies}.ts` as thin re-exports so existing `test/pi-parent/` imports continue working, and update `test/pi-parent/settle-event.test.ts` for the additive `host` and `settledAt` fields.
- **Patterns to follow:** Existing pure-function module style in `src/service/status-text.ts` and `src/service/priority.ts`.
- **Test scenarios:**
  - Happy path: `heartbeatHeadline`, `stillRunningClause`, and `anyHeadline` render `subzero_await` with `PI_TOOL_NAMES` and `await` with `MCP_PARENT_TOOL_NAMES`.
  - Happy path: `settleEvent(report)` populates `version: 1`, `taskId`, `turn`, `agent`, `host`, `status`, `settledAt`, `usage`, `workspace`, and `meta`, using the exact `settledAt` from `report`.
  - Edge case: `settleEvent(report)` omits `sessionId` cleanly when `report.parentSessionId` is undefined.
  - Edge case: `formatDiscardBatch` handles 0 discarded, mixed discarded/not-discarded, and preserves input ID order.
  - Integration: Existing `test/pi-parent/` suite passes after updating `test/pi-parent/settle-event.test.ts` for the additive fields.
- **Verification:** `npm test` passes for `test/parent/` and `test/pi-parent/`, with zero Pi SDK imports under `src/parent/`, `src/service/`, or `src/core/`.

### U2. Persist generic turn-settled JSONL log in `TaskStore` and `DelegationService`

- **Goal:** Append a durable, Egg Mind-agnostic `SettleEvent` JSONL line to `.agents/subzero/settles.jsonl` whenever any child turn ends, and add `mark?: boolean` to `DelegationService.waitAny`.
- **Requirements:** R6, R7, R8, F1, F2, AE2, AE3 (KTD2, KTD4)
- **Dependencies:** U1
- **Files:**
  - Modify: `src/store/task-store.ts`, `src/service/delegation-service.ts`
  - Test: `test/store/settles-log.test.ts`, `test/service/delegation-settle-log.test.ts` (catches JSONL format, schema purity, hookless/CLI settlement, concurrent append safety, and `waitAny({ mark: false })`; misses MCP argument parsing, covered in U3)
- **Approach:**
  1. Add `settlesPath` (`.agents/subzero/settles.jsonl`) and `appendSettle(event: SettleEvent)` to `TaskStore`, using single-line atomic `appendFileSync` with owner-only permissions matching `index.jsonl`.
  2. Extend `SettleReport` in `src/service/delegation-service.ts` with `host: string` (from `task.agent.host`) and `settledAt: string` (stamped once when the turn settles), with `parentSessionId?: string`.
  3. In `DelegationService.track()`, attach the `store.appendSettle(settleEvent(report))` handler **before** `if (parentSessionId === undefined) return;` so every ended turn (completed, failed, cancelled, timed out) writes a settle record even when no parent session ID is present; keep `settleListeners` gated on `parentSessionId !== undefined` so existing listener contracts remain unchanged.
  4. Add an optional `mark?: boolean` (default `true`) parameter to `DelegationService.waitAny` so callers with a reply budget (U3) can inspect newly settled turns without marking deferred turns collected prematurely.
- **Patterns to follow:** `TaskStore.indexPath` append-only JSONL writing in `src/store/task-store.ts` and `waitFor(..., { mark })` in `src/service/delegation-service.ts`.
- **Test scenarios:**
  - Covers AE2: Delegating a task with `meta: { worker_id: "w_leaf1", cap_on_fail: "true" }` whose turn fails appends a valid JSONL line to `.agents/subzero/settles.jsonl` containing `taskId`, `agent`, `host`, `status`, `failureKind`, `durationMs`, `workspace`, `settledAt`, and exact `meta`.
  - Happy path: Completed, cancelled, and timed-out turns each append exactly one record with accurate `status` and `turn`.
  - Edge case: A task settled with `parentSessionId === undefined` still writes to `settles.jsonl` while `onSettle` listeners are not invoked.
  - Covers AE3: Two child tasks settling concurrently append two complete, non-interleaved JSONL lines that both parse cleanly.
  - Happy path: `waitAny(ids, { mark: false })` returns newly settled results without creating `.collected` markers, allowing a subsequent `markDelivered` to mark only shown turns.
- **Verification:** `settles.jsonl` is created inside `.agents/subzero/`, ignored by git via `.agents/subzero/.gitignore`, and all `test/store/` and `test/service/` suites pass.

### U3. Wire Antigravity-scoped coordinator parity (`meta`, `key`, `wait_for`, heartbeats, `tasks` filter, batch `discard`) into `src/mcp/server.ts`

- **Goal:** Give `src/mcp/server.ts` full Pi coordinator parity when `parentAdapter === 'antigravity'` by consuming `src/parent/` and `src/service/{task-meta,task-key}.ts`, while keeping `claude-code` tool schemas and `src/mcp/format.ts` listing behavior completely unchanged.
- **Requirements:** R2, R4, F1, AE2 (KTD1, KTD4)
- **Dependencies:** U1, U2
- **Files:**
  - Modify: `src/mcp/server.ts`
  - Test: `test/mcp/server-parity.test.ts` (catches Antigravity-mode schema validation, `meta`/`key` forwarding, `wait_for: "any"` with `mark: false`, `tasks` status filter, batch `discard`, and Claude-mode non-exposure; misses Antigravity process entry setup, covered in U4)
- **Approach:**
  1. Add `parentAdapter?: 'claude-code' | 'antigravity'` (default `'claude-code'`) to `SubzeroServerOptions` and build the `TOOLS` list per adapter so `claude-code` exposes its exact existing schema (`test/mcp/server.test.ts` unchanged) while `antigravity` exposes:
     - `delegate`: optional `meta` (validated via `validateMeta`) and `key` (validated via `validateKey`), forwarded into `service.delegate(...)`.
     - `await`: optional `wait_for: "all" | "any"` (default `"all"`) backed by `service.waitAny(..., { mark: false })` and adaptive heartbeat (`decideHeartbeat` + `heartbeatHeadline` / `anyHeadline` using `MCP_PARENT_TOOL_NAMES`).
     - `tasks`: optional `status: "running" | "settled" | "all"` backed by `parseStatusFilter` and `formatTaskListing` (mutually exclusive with `task`), while `claude-code` keeps `src/mcp/format.ts`'s `formatListing` untouched.
     - `discard`: remove hard `required: ['task']` in `antigravity` mode to accept either `task: string` or `tasks: string[]` (mutually exclusive, validated in `argumentError`), formatting multi-ID calls via `formatDiscardBatch`.
  2. Extend `argumentError` to validate `meta` objects via `validateMeta`, `key` strings via `validateKey`, `wait_for`, `status`, and mutual-exclusion rules (`task` vs `status` on `tasks`; `task` vs `tasks` on `discard`).
- **Patterns to follow:** `src/pi-parent/extension.ts` parameter validation and `src/mcp/server.ts` `argumentError` / `CallToolResult` / `markDelivered` handling.
- **Test scenarios:**
  - Covers AE2: In `antigravity` mode, calling MCP `delegate` with valid `meta` persists `meta` and echoes it in `.agents/subzero/settles.jsonl`; invalid `meta` (>8 keys, non-string value, bad key chars) returns `isError: true` with validator error text.
  - Happy path: In `antigravity` mode, calling MCP `delegate` twice with the same `key` while the first task is running returns the existing task instead of starting a second child.
  - Happy path: In `antigravity` mode, calling MCP `await` with `wait_for: "any"` returns at the first settled task with `MCP_PARENT_TOOL_NAMES` (`await`, `continue`, `cancel`) and only marks shown turns delivered when results exceed `TOOL_RESULT_LIMIT`.
  - Happy path: In `antigravity` mode, calling MCP `tasks` with `status: "running" | "settled" | "all"` filters accurately; passing both `task` and `status` returns a validation error.
  - Happy path: In `antigravity` mode, calling MCP `discard` with `tasks: [id1, id2]` returns the batch summary; passing neither or both of `task` and `tasks` returns a validation error.
  - Regression: In default `claude-code` mode, `delegate` schema does not expose `key` or `meta`, `await` has no heartbeat, and `tasks` keeps `formatListing` output unchanged.
- **Verification:** Existing `test/mcp/server.test.ts` passes unmodified alongside `test/mcp/server-parity.test.ts`.

### U4. Add host-neutral Antigravity parent entry mode in `src/mcp/main.ts` and `src/mcp/server.ts`

- **Goal:** Wire `SUBZERO_PARENT_ADAPTER=antigravity` in `src/mcp/main.ts` so Antigravity runs cleanly with background delegation, a stable per-process session ID, disabled Claude-only marker/TTY hooks, and host-neutral error wording.
- **Requirements:** R2, R3, F1, F2, AE1 (KTD3)
- **Dependencies:** U3
- **Files:**
  - Modify: `src/mcp/main.ts`, `src/mcp/server.ts`
  - Test: `test/mcp/antigravity-adapter.test.ts` (catches `nonInteractive: false`, background `delegate` without TTY, synthesized `parentSessionId`, disabled Claude markers, and neutral `PASS_BACK` wording; misses Antigravity host plugin loading, covered in U5 smoke check)
- **Approach:**
  1. Read `SUBZERO_PARENT_ADAPTER` in `src/mcp/main.ts` (`'claude-code'` default, `'antigravity'` when set) and register the matching name via `kernel.registerParentAdapter(...)`.
  2. In `antigravity` mode:
     - Set `nonInteractive: false` (do not call `parentIsNonInteractive()`, which returns `true` when a GUI/daemon Antigravity parent has no TTY).
     - Skip `writeReadinessMarker`/`removeReadinessMarker` and pass `wakeDataDir: undefined` so `WakeMarkers` and `watchTyping` never touch Claude marker files.
     - Generate one stable per-process `parentSessionId` (e.g., `antigravity-<uuid>`) so background `delegate` (`wait: false` default) does not force `wait: true` and session-scoped `tasks`/`cancel` operate cleanly.
  3. In `src/mcp/server.ts`, select host-neutral `PASS_BACK` wording when `parentAdapter === 'antigravity'` instead of referencing "Claude's own Agent tool".
- **Patterns to follow:** Existing `SubzeroServerOptions` wiring in `src/mcp/main.ts` and `src/mcp/server.ts`.
- **Test scenarios:**
  - Covers AE1: In `antigravity` mode with no TTY and no Claude marker directory or hooks present, calling `delegate` (default background `wait: false`), `tasks`, `await`, `continue`, `cancel`, and `discard` succeeds without forcing synchronous wait and without touching Claude marker paths.
  - Happy path: `cancel` with no `task` argument cancels all live tasks started in that Antigravity server session via its synthesized `parentSessionId`.
  - Error path: When `delegate` hits `TierError` or `MissingAgentFileError` in `antigravity` mode, the error message does not mention Claude Code's `Agent` tool.
  - Regression: In default `claude-code` mode, `parentIsNonInteractive()`, readiness markers, wake markers, typing watch, and Claude `PASS_BACK` wording behave identically to before.
- **Verification:** Both `test/mcp/antigravity-adapter.test.ts` and the full existing Claude MCP test suite pass.

### U5. Package standalone Antigravity plugin bundle (`dist-antigravity-plugin/`)

- **Goal:** Create the Antigravity plugin manifest, ESM `package.json`, stdio MCP config, concise routing rules/skills, and repeatable build script so operators can install Subzero cleanly in Antigravity.
- **Requirements:** R1, R2, R5, F2 (KTD5)
- **Dependencies:** U4
- **Files:**
  - Create: `scripts/build-antigravity-plugin.mjs`, `antigravity-plugin/rules/AGENTS.md`, `antigravity-plugin/skills/subzero/SKILL.md`
  - Modify: `package.json` (add `release:antigravity:build` script), `.gitignore` (ignore `dist-antigravity-plugin/`)
  - Test: `test/scripts/build-antigravity-plugin.test.ts` (catches manifest validity, `{ "type": "module" }` `package.json`, `LICENSE`, `mcp_config.json` stdio wiring, bundled `dist/server.js` presence, and stdio `tools/list` smoke check; misses live Antigravity UI discovery, verified by manual runtime smoke)
- **Execution note:** This unit is packaging/config; follow automated bundle and stdio `tools/list` verification with a live runtime smoke check in Antigravity.
- **Approach:**
  1. Author `antigravity-plugin/rules/AGENTS.md` and `antigravity-plugin/skills/subzero/SKILL.md` teaching Antigravity how to pick named agents, pass `workspace: worktree`, `base`, `priority`, `meta`, and `key`, and collect results via `await` (zero Claude-specific hook references).
  2. Write `scripts/build-antigravity-plugin.mjs` mirroring `scripts/build-plugin.mjs` and `scripts/build-pi-package.mjs` to emit `dist-antigravity-plugin/` containing `plugin.json`, `package.json` (`{ "type": "module" }`), `LICENSE`, `mcp_config.json` (launching `node dist/server.js` with `SUBZERO_PARENT_ADAPTER=antigravity`), bundled `dist/server.js`, `rules/AGENTS.md`, and `skills/subzero/SKILL.md`.
  3. Add `release:antigravity:build` to `package.json`.
- **Patterns to follow:** `scripts/build-plugin.mjs:100-101` (`package.json` ESM declaration), `scripts/build-pi-package.mjs:41-50` (`LICENSE` copy), and Antigravity native plugin layout (`plugin.json`, `mcp_config.json`, `rules/AGENTS.md`, `skills/<name>/SKILL.md`).
- **Test scenarios:**
  - Happy path: Running `scripts/build-antigravity-plugin.mjs` produces `dist-antigravity-plugin/` with valid JSON in `plugin.json`, `package.json` (`type: "module"`), and `mcp_config.json`, plus `LICENSE`, `dist/server.js`, `rules/AGENTS.md`, and `skills/subzero/SKILL.md`.
  - Integration: Spawning the `mcp_config.json` command from a temp directory outside the repo root responds cleanly to MCP `initialize` and `tools/list`, advertising all 6 tools including `meta` and `key` on `delegate` and `wait_for` on `await`.
- **Verification:** `npm run release:antigravity:build` succeeds and `test/scripts/build-antigravity-plugin.test.ts` passes.

### U6. Update Sigil contracts and verify alignment

- **Goal:** Update `.sigil` design specs for the extracted `src/parent/` layer, `TaskStore`/`DelegationService` settle log, `waitAny(..., { mark })`, and Antigravity MCP adapter, then sync and verify via `sigil check`.
- **Requirements:** R1–R8
- **Dependencies:** U1, U2, U3, U4, U5
- **Files:**
  - Modify: `design/claude-mcp-server.sigil`, `design/pi-extension.sigil`, `design/delegation-service.sigil`, `design/task-store.sigil` (and add a new component `.sigil` if `src/parent/` warrants its own contract)
  - Test: `Test expectation: none -- contract verification is enforced by sigil sync and sigil check.`
- **Approach:**
  1. Update the affected `.sigil` files to reflect `src/parent/`, `settles.jsonl` persistence, `waitAny` `mark` option, and the `antigravity` parent adapter mode alongside the preserved `claude-code` contract.
  2. Run `sigil sync` and `sigil check .` and resolve any contract diagnostics before finishing.
- **Patterns to follow:** Existing `@sigil implements` annotations and `design/*.sigil` conventions across the repo.
- **Verification:** `sigil check .` passes with zero new diagnostics on all touched components.

---

## Verification Contract

| Check | Command | Covers | Done Signal |
|---|---|---|---|
| Typecheck | `npm run typecheck` | U1–U5 | Zero TypeScript errors |
| Full unit & integration suite | `npm test` | U1–U5, AE1–AE3 | All existing and new Vitest suites pass |
| Bundle build | `npm run build` | U1–U4 | All `dist/*.js` bundles compile cleanly |
| Antigravity plugin bundle & stdio smoke | `npm run release:antigravity:build && npx vitest run test/scripts/build-antigravity-plugin.test.ts` | U5, R1, R5 | `dist-antigravity-plugin/` builds and passes stdio `tools/list` smoke check outside repo root |
| Sigil contract check | `sigil check .` | U6 | No contract violations introduced on touched components |
| Manual runtime smoke (post-build) | Load `dist-antigravity-plugin` in Antigravity and run `delegate` -> `await` -> inspect `.agents/subzero/settles.jsonl` | F1, F2, AE1, AE2 | Background delegation completes on Pi without TTY blocking and writes a valid generic settle record |

---

## Definition of Done

- All 6 implementation units (U1–U6) are implemented with their corresponding test files and passing scenarios.
- `src/parent/`, `src/service/`, and `src/core/` contain zero Pi SDK imports, and the layer graph stays acyclic (`parent -> service -> store -> core`).
- `.agents/subzero/settles.jsonl` records every ended turn with generic Subzero lifecycle facts and caller `meta`, with zero Egg Mind-specific fields.
- Existing Claude Code (`test/mcp/server.test.ts`) and Pi parent (`test/pi-parent/`) suites pass with zero behavioral regressions.
- All Verification Contract checks pass.
- Any dead-end, temporary, or experimental code from implementation is removed before final commit/PR.

---

## Sources / Research

- `src/mcp/main.ts:26-27,43-72` & `src/mcp/parent-session.ts:14-24` — `Kernel` registration (`claude-code`), Claude readiness markers, `readParentSessionId`, and `parentIsNonInteractive()` TTY check.
- `src/mcp/server.ts:39-122,140-141,173-188,201-244,299,319-320,432-436,472-473` — 6 MCP tools, `PASS_BACK` prose, `argumentError` schema, Claude wake/typing markers, `wait` fallback, and `mark: false` / `markDelivered` delivery contract.
- `test/mcp/server.test.ts:9,309-310,512,594-609` & `design/claude-mcp-server.sigil:282-285,347-349,386-395,565-567` — Claude Code schema/behavior invariants preserved by scoping new extensions to `antigravity` mode.
- `src/pi-parent/settle-event.ts:1-44`, `src/pi-parent/heartbeat.ts:1-57`, `src/pi-parent/replies.ts:1-81`, `src/pi-parent/extension.ts:43-50` — verified zero Pi SDK imports; source for `src/parent/` and `src/service/settle-event.ts`.
- `src/service/task-meta.ts:1-31` & `src/service/task-key.ts:1-17` — existing shared validators already in `src/service/`.
- `src/service/delegation-service.ts:163-171,427-434,463-486,1034-1048` & `src/store/task-store.ts:236-252` — `SettleReport`, `track()` early return, `waitAny`, and `.agents/subzero/` `TaskStore` layout.
- `scripts/build-plugin.mjs:100-101`, `scripts/build-pi-package.mjs:41-50`, `package.json`, `build.mjs` — existing ESM `package.json`, `LICENSE`, and `esbuild` bundle conventions.
- Companion plans: `docs/plans/2026-12-22-1322-feat-antigravity-child-driver-plan.md` (same repo) and `egg-mind/docs/plans/2026-12-22-1322-feat-antigravity-plugin-plan.md` (sibling repo).
