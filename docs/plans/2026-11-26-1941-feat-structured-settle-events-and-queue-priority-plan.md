---
title: Structured Settle Events and Queue Priority - Plan
type: feat
date: 2026-11-26
topic: structured-settle-events-and-queue-priority
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Structured Settle Events and Queue Priority - Plan

## Goal Capsule

- **Objective:** A coordinator extension such as `pi-egg-memory` can run its bookkeeping the moment a child's turn ends, and can have an urgent task start ahead of waiting bulk work on a full model, without the parent model reading prose or counting slots.
- **Means:** A new settle listener on the delegation service reports every turn, with the task's stored metadata, and the pi extension turns it into an event on pi's bus (KTD3, KTD4, KTD5). The model limiter orders its waiting queue by a three-level priority (KTD1).
- **Authority:** This plan's Product Contract, then decision 66 in `docs/decisions.md` (written by U1), then `design/*.sigil` (79-column prose), then the Planning Contract, then the code. This plan covers area C of the six additions requested for `pi-egg-memory`. Areas A, B and D are shipped; item 6 (offline flags and research agents) is not active scope (see How This Work Fits Together).
- **Product Contract preservation:** Restructured, no scope change: the four questions the brainstorm deferred to planning (the channel name and payload, the metadata bounds, how the limiter keeps equal priorities in order, and how each parent's schema carries `priority`) are answered in KTD1, KTD4, KTD5 and KTD6, and the Outstanding Questions section is removed. R1 to R17 and AE1 to AE8 keep their meaning.
- **Execution profile:** A code change across the delegation service, the task core and store (one new record field), both parents and the docs, led by the decision record and contracts. Tests use the existing service, core and parent harnesses; the pi parent test adds a fake event bus to its fake API.
- **Stop conditions:** Stop and ask if the limiter's slot accounting or its cancel-while-Pending handling breaks in a way that is not a fixture update, or if a settled decision proves infeasible in code.
- **Open blockers:** None.
- **Who finishes:** `ce-work` implements U1 to U7. A person runs the live checks in the Verification Contract and the `sigil-align` pass.

---

## Product Contract

### Summary

When a task turn ends, the pi parent publishes one structured completion event on pi's in-process event bus, next to the prose notice that stays as it is. The event carries the task, agent, status, failure kind, duration, usage, worktree branch and commit, and the caller's own metadata. A new `priority` of `low`, `normal` or `high` on both parents decides which waiting turn a full model starts next, first come first served within a level.

### Problem Frame

`pi-egg-memory` runs in the pi parent and has to react when a child ends: release the worker's lease, record a cap on a timeout, cancel orphaned workers. subzero already knows each ending exactly (status, failure kind, token and cost usage, duration), but it hands the parent only a prose notice. Reading that notice costs the parent model context tokens, and the bookkeeping then depends on the model doing it.

The second gap is the queue. On a model with `parallel: 1`, four builds queued ahead of a critic or reconcile task make the urgent task wait for all of them, because the queue releases strictly first come first served. A task can see its own queue place, but the parent cannot change it.

### How This Work Fits Together

<!-- ce-section: work-relationships -->

This plan covers area C, the structured event and the queue priority. The breakdown below is the current understanding, not a committed roadmap.

- Area A (worktree isolation, shipped): the event reports the branch and commit that area A records, so it depends on A.
- Area B (identity variables and named extensions, shipped): independent. The caller's metadata is separate from the identity variables a child receives.
- Area D (agent list for the parent, shipped): independent.
- Item 6 (offline flags and research agents): still to decide, not part of this plan.

### Actors

- A1. The parent model: starts and continues tasks and sets priority and metadata.
- A2. A coordinator extension in the pi parent (`pi-egg-memory`): subscribes to the event and acts on it without the model.
- A3. The child: runs the task. It never sees the metadata.

### Key Decisions

- **One plan for both parts.** The event and the priority share no rule but are small enough to plan together. (session-settled: user-directed — chosen over splitting into two plans: the user wanted both delivered in one pass.) Governs R1 to R16.
- **The event reaches the pi parent only.** It is published on pi's in-process event bus, where the coordinator lives. (session-settled: user-directed — chosen over a Claude-readable record and over a tool both parents call: a polling tool spends the tokens this work exists to save, and a Claude-side form has no consumer yet.) Governs R1, R17.
- **Metadata is a small string map.** The caller passes `meta`, subzero echoes it unchanged. (session-settled: user-directed — chosen over a single label string and over free JSON: several ids need no packing format, and a bounded map is hard to misuse as a side channel.) Governs R7 to R10.
- **Priority only, not slot counts.** The queue fix is an ordering, so the parent never has to count slots. (session-settled: user-directed — chosen over slot visibility and over both: ordering fixes the starvation directly, counts add surface without changing it.) Governs R11 to R16.
- **Three named priority levels.** `low`, `normal` (the default) and `high`. (session-settled: user-directed — chosen over an integer range: a model picks a word reliably and cannot invent a number convention.) Governs R11, R12, R16.
- **The event is additive.** The prose notice is unchanged, so the parent still wakes and reads results. The event serves bookkeeping, not a replacement for the notice. Governs R1.
- **Priority orders the waiting queue and nothing else.** A running child is never preempted, so a critic can still wait for a build already running. Governs R13.

### Requirements

**Structured settle event**

- R1. When a task turn ends on the pi parent, subzero publishes one structured completion event on pi's event bus, in addition to the prose notice.
- R2. The event fires for every ended turn of a task of this session: completed, truncated, failed and cancelled. That includes a turn whose result a `subzero_await` call collected, which gets no prose notice.
- R3. The event carries the task id, turn number, agent, status, failure kind when there is one, duration, usage, the worktree branch and commit when the task has them, and the caller's metadata. A measure the driver could not report stays "unavailable" and is never written as zero.
- R4. The event is published after the turn is recorded as ended, so a consumer reading the task listing then sees the same state the event reports.
- R5. An event names only tasks of the session that started them, and none is published after that session has closed.
- R6. A task abandoned across a reload gets no event; its reload report stays prose.

**Caller metadata**

- R7. The pi `subagent` tool accepts an optional `meta` map of short text values. subzero keeps it on the task and echoes it unchanged in every event of that task.
- R8. The map has a small bound on keys, key length and value length, and a call that exceeds it is refused with an error that names the limit.
- R9. The metadata never reaches the child: not its brief, its environment or its skills.
- R10. A continued turn echoes the metadata its task started with. The continue tool takes none.

**Queue priority**

- R11. The start and continue tools of both parents accept an optional `priority` of `low`, `normal` or `high`, and the default is `normal`.
- R12. When a model's slots are full, the waiting turn with the highest priority starts next, and turns of equal priority start in the order they queued.
- R13. A running child is never preempted or paused, and a priority has no effect while a slot is free.
- R14. A turn's priority is fixed when it queues. A continue call that only holds its message for an already queued turn does not change that turn's priority.
- R15. The queue place a task listing or status shows follows the new order.
- R16. A `priority` value other than the three levels is refused with an error that names them.

**Documentation**

- R17. The configuration and tool documentation say how a coordinator subscribes to the event, what it carries, how `meta` echoes, and how priority orders the queue, and they state that the Claude parent has no structured event.

### Key Flows

- F1. Settle bookkeeping
  - **Trigger:** A child's turn ends on the pi parent.
  - **Actors:** A2, A1
  - **Steps:** subzero records the end, publishes the event, then sends the prose notice unless the turn was collected or cancelled. The coordinator reads the event, releases the worker's lease or records the cap, and the parent model is not involved.
  - **Covered by:** R1 to R6

- F2. Urgent task on a full model
  - **Trigger:** The parent starts a `high` task while a build runs and three builds wait.
  - **Actors:** A1
  - **Steps:** The task queues ahead of the waiting builds and behind none, starts when the running build ends, and the three builds keep their order after it.
  - **Covered by:** R11 to R15

### Acceptance Examples

- AE1. **Covers R1, R3, R7.** **Given** the pi parent started a task in the background with `meta` `{goal_id: "g7"}` and the child's timeout passes, **when** the turn ends, **then** a listener on the event bus receives one event with status `failed`, failure kind `timeout`, the usage and duration, and `goal_id` `g7`, and the parent also gets the prose notice.
- AE2. **Covers R2.** **Given** a `subzero_await` call collects a turn's result, **when** the turn ends, **then** the event still fires once and no prose notice is sent.
- AE3. **Covers R2.** **Given** the parent cancels a running task, **when** the turn ends as cancelled, **then** an event with status `cancelled` is published.
- AE4. **Covers R11, R12, R15.** **Given** `parallel: 1`, one build running, and three `normal` builds waiting, **when** the parent starts a `high` critic task, **then** the critic is queue place 1, it starts when the running build ends, and the three builds start after it in their original order.
- AE5. **Covers R13.** **Given** the same setup, **when** the `high` critic is queued, **then** the running build is not interrupted.
- AE6. **Covers R12.** **Given** a free slot, **when** the parent starts a `low` task, **then** it starts at once.
- AE7. **Covers R16.** **Given** a start call with `priority` `urgent`, **when** it runs, **then** it is refused with an error naming `low`, `normal` and `high`, and no task starts.
- AE8. **Covers R6.** **Given** a task was abandoned across a reload, **when** the new session starts, **then** its reload report is sent as prose and no event is published for it.

### Success Criteria

- With a coordinator subscribed, an ended turn's lease release and cap recording happen with no parent-model turn spent on reading the notice.
- On a `parallel: 1` model, an urgent task starts ahead of every waiting lower-priority turn and behind none that is already running.

### Scope Boundaries

**Deferred for later**

- Per-model slot counts (how many are running of the limit). Priority alone was chosen.
- A structured event for the Claude parent.
- Raising the priority of a task that is already waiting.
- Letting a caller switch off the prose notice for a task.
- Budget enforcement. subzero has no budget, so the coordinator decides what counts as exhausted from the usage the event carries.

**Outside this plan**

- Item 6 of the six additions, the offline flags and research agents.
- Events for tasks of other sessions or other processes. The queue counts only this process's runs, and priority works within that same scope.

### Dependencies / Assumptions

- The pi extension API exposes an event bus with `emit` and `on` by channel name to every extension (`node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/types.d.ts:1451`, `dist/core/event-bus.d.ts`).
- `pi-egg-memory` subscribes to the channel on its side. That work is in `pi-egg-memory`, not subzero.
- The result of a turn already holds status, failure kind, usage, duration and workspace facts (`src/core/types.ts`), so the event adds no new measurement.
- Priority applies within one process, because the limiter counts only the runs of the process that holds it (`src/service/delegation-service.ts`, `ModelLimiter`).

### Sources / Research

- The limiter and its first come first served queue: `src/service/delegation-service.ts`, `ModelLimiter`.
- The completion notice and its delivery rules, including the collected and cancelled cases: `src/pi-parent/extension.ts`, `src/pi-parent/notices.ts`, `design/pi-extension.sigil` (completion notice).
- The turn result and failure kinds: `src/core/types.ts` (`Result`, `SessionUsage`, `FailureKind`).
- The earlier areas: `docs/plans/2026-11-25-1805-feat-per-child-git-worktree-isolation-plan.md`, `docs/plans/2026-11-25-1557-feat-per-agent-child-launch-settings-plan.md`, `docs/plans/2026-11-25-2342-feat-advertise-named-agents-to-parent-plan.md`.
- The pi event bus: `node_modules/@earendil-works/pi-coding-agent/dist/core/event-bus.d.ts` and `ExtensionAPI.events` in `dist/core/extensions/types.d.ts`.
- Where a turn's result is written before it resolves: `src/core/task-core.ts`, `Turn.finish` (the store write, then the state change, then `resolveResult`). R4 holds because the event is sent from that promise.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **A small priority module, and an ordered insert in the limiter.** `src/service/priority.ts` holds the three levels, their ranks and `parsePriority`, which returns the level or an error text that names the three levels. `ModelLimiter.admit` takes the turn's priority and inserts the turn into its model's queue before the first waiting turn of a lower rank, so equal ranks keep their arrival order. The queue holds only waiting turns, so a running turn is untouched, a free slot still releases at once, and `place` needs no change because it already reads the queue in order. Governs R11 to R16.
- KTD2. **A turn opened by held messages or unread steers takes the priority of the turn before it.** The service keeps a map from task id to the last priority it admitted, written in `attachTurn` and read in `adoptAutoTurn`, with `normal` when none is known. The map lives in memory, like the queue it serves. (session-settled: user-approved — proposed with the alternative shown; chosen over a plain `normal`: a critic whose follow-up opens a turn should not drop behind the builds.) Governs R12, R14.
- KTD3. **A new settle listener on the delegation service, separate from the notice sink.** `DelegationService.onSettle(sink)` registers a listener that hears every tracked turn when its result resolves: the task id, turn number, agent, parent session id, the task's metadata and the result. `track` already runs for every path that opens a turn (a delegation, a continuation, and a turn opened by held messages or unread steers), so the listener is attached there. One path does not reach `track` today: when a session cancel lands while a continuation is claiming its turn, `continueNow` cancels the claimed turn and returns before `attachTurn`. That branch calls `track` on the turn before it cancels it, so the cancelled turn reports its one settle too. The notice sink stays as it is: it is defined for turns no call opened, and the completion notice depends on that. Chosen over widening the notice sink to every turn. Governs R1, R2, R4, R5.
- KTD4. **The pi extension publishes the event on `pi.events`, channel `subzero:turn-settled`, with a versioned payload.** A pure function in `src/pi-parent/settle-event.ts` builds `{version: 1, sessionId, taskId, turn, agent, status, failureKind?, message?, durationMs?, usage, workspace?, meta}` from the listener's input. The `workspace` value and a present `usage` pass through unchanged, so an unavailable measure stays unavailable (R3). A turn cancelled before its child started has a result with no `usage`; the builder then fills `usage` with the core's all-unavailable usage (reason: the turn ended before a child run started), so `usage` is always present and a missing measure is never absent or zero. The child's summary is left out, because it is the output the parent reads and would defeat the point of a small event. The extension registers the listener at session start next to the notice sink, drops events whose parent session is not its own, publishes nothing once the session has closed, and wraps each publish in a try and catch so a failing subscriber cannot break the session. (session-settled: user-approved — proposed with the channel name shown; chosen over leaving the name open: `pi-egg-memory` subscribes by this name, so it is cheap to change now.) Governs R1, R3, R5, R17.
- KTD5. **Metadata lives in the task record and is checked at the pi edge.** `TaskJson` gets an optional `meta` map of text values, `TaskRequest` carries it, `core.start` writes it, `core.load` restores it, and the settle listener reads it from the task, so a task continued in another process still echoes it. `src/service/task-meta.ts` exports `validateMeta`: at most 8 keys, each key 1 to 40 characters from letters, digits, `_`, `.` and `-`, each value a string of at most 200 characters; a violation returns an error text that names the limit. The pi request mapping calls it and refuses the call before any task starts. The value is never given to the child: it is not in `renderBrief`, the launch environment or the child run request. (session-settled: user-approved — proposed with these bounds shown; chosen over leaving the numbers to the implementer: a caller needs the limit in the error and the docs.) Governs R7 to R10.
- KTD6. **Each parent's schema carries `priority` as text and the check is shared.** On Claude, `delegate` and `continue` get a `priority` property whose enum is the three levels; the server also runs `parsePriority` so a client that skips schema checks gets the same error (R16). On pi, `subagent` and `subzero_continue` take `priority` as an optional string, and `mapPiRequest` and the continue handler run `parsePriority`, so the error text is subzero's, not the schema validator's. `meta` is added to the pi `subagent` schema only. Governs R7, R11, R16.
- KTD7. **The decision is recorded as decision 66 before the code,** with its rejected alternatives, and the affected contracts say it. Governs R1 to R17.

### High-Level Technical Design

The flow of one turn's end on the pi parent (the prose notice path is unchanged and shown for orientation only):

```mermaid
flowchart TB
  A[a turn opens: delegation, continuation or auto turn] --> B[track: limiter admit by priority, settle listener attached]
  B --> C[child run ends; result written to the task record; state set]
  C --> D[turn.result resolves]
  D --> E[onSettle sink: task id, turn, agent, session id, meta, result]
  E --> F{session still open and the session id is ours?}
  F -->|yes| G[pi.events emit subzero:turn-settled, version 1]
  F -->|no| H[nothing published]
  D --> I[existing completion notice path, unchanged]
```

Queue order on a `parallel: 1` model, in the case of AE4 (a build running, three `normal` builds waiting, then a `high` critic):

| Place | Before the critic is queued | After |
|---|---|---|
| running | build 1 | build 1 |
| 1 | build 2 | critic (`high`) |
| 2 | build 3 | build 2 |
| 3 | build 4 | build 3 |
| 4 | none | build 4 |

### Assumptions

- `track` runs for every turn that has a parent session id, and the settle listener only needs those: a turn with no parent session has no session to publish to.
- The pi event bus delivers a published event to its subscribers synchronously and does not throw for the publisher; the try and catch is a guard, not a dependency.
- The pi extension API's `events` is present at runtime in every pi version this extension supports; the extension code does not need a fallback.
- Strict priority order can hold a `low` turn back for as long as `high` turns keep arriving. The docs say so (R17).

### Risks

- **Starvation of `low` work.** A steady stream of `high` turns on a one-slot model delays a `low` turn without bound. This is the accepted trade of strict priority; U7 documents it, and a coordinator that cares can stop sending `high` work.
- **Three units edit the delegation service.** U2, U3 and U4 each change `src/service/delegation-service.ts`; they run in order and each lands as its own commit.
- **A failing event subscriber.** KTD4's guard keeps it from breaking the session, and the unit tests a throwing subscriber.
- **Event shape drift.** The payload carries a version number, and the docs list every field, so a later change is visible to `pi-egg-memory`.
- **Cancelled-while-Pending turns.** A turn cancelled before it starts must still resolve with a cancelled result so that its event fires (AE3); U4 tests it rather than assuming it.

### Sequencing

U1 first, so the decision record and contracts lead the code. Then U2, U3 and U4 in that order, because all three edit the delegation service and U4 reads the metadata U3 adds. U5 needs U2 only. U6 needs U2, U3 and U4. U7 is last.

---

## Implementation Units

### U1. Decision record and contracts

- **Goal:** Record the decision and update the contracts before any code, following the repo's order of authority.
- **Requirements:** R1 to R17 (contract text), KTD1 to KTD7.
- **Dependencies:** none.
- **Files:** `docs/decisions.md`, `design/delegation-service.sigil`, `design/task-core.sigil`, `design/task-store.sigil`, `design/pi-extension.sigil`, `design/claude-mcp-server.sigil`.
- **Approach:**
  - Append decision 66 after decision 65: the structured event on the pi bus and not elsewhere, the additive prose notice, the string-map metadata and its bounds, priority only with three levels and no preemption, and the inherited priority of an automatic turn, each with its rejected alternative.
  - `design/delegation-service.sigil`: add the *priority* term and the queue order (highest first, arrival order within a level), the *settle sink* beside the notice sink, and the metadata a delegation carries and a settle report returns.
  - `design/task-core.sigil` and `design/task-store.sigil`: the task record holds the metadata, and a task loaded from its record has it.
  - `design/pi-extension.sigil`: the event, when it is published and when it is not, the `meta` and `priority` inputs.
  - `design/claude-mcp-server.sigil`: the `priority` input of `delegate` and `continue`.
  - Keep prose lines within 79 characters.
- **Patterns to follow:** decision 65's layout; how `design/delegation-service.sigil` words the notice sink and the queue place.
- **Test scenarios:** Test expectation: none -- documents and contracts. A `sigil-align` pass on the changed components follows the code (Verification Contract).
- **Verification:** Decision 66 and the five contracts say what the Product Contract says, with no contradiction in the changed files.

### U2. Priority in the limiter and the service

- **Goal:** A turn carries a priority and the model limiter releases waiting turns highest first.
- **Requirements:** R11 to R16 (the check and the order), AE4 to AE7; KTD1, KTD2, KTD6.
- **Dependencies:** U1.
- **Files:** `src/service/priority.ts` (new), `src/service/delegation-service.ts`, `test/service/priority.test.ts` (new), `test/service/delegation-service.test.ts`.
- **Approach:**
  - `priority.ts` exports the `Priority` type, the default, the rank, and `parsePriority(value)`, which returns the level, the default for an absent value, or an error text that names the three levels. It carries a `@sigil implements design/delegation-service.sigil DelegationService` header like its neighbors.
  - `Delegation` and `Continuation` gain an optional `priority`.
  - `ModelLimiter.admit` gains a priority argument and inserts before the first waiting turn of lower rank; the rest of the limiter is unchanged except its doc comment, which says first come first served and is reworded to the priority rule.
  - `attachTurn` passes the call's priority and records it per task; `adoptAutoTurn` reads the recorded one (KTD2).
  - A continue that only steers or holds reads no priority, so a held message never changes a queued turn's priority (R14).
- **Patterns to follow:** the limiter tests in `test/service/delegation-service.test.ts` that use a scripted child port and a `parallel` limit.
- **Test scenarios:**
  - Covers AE4. With limit 1, one running turn and three `normal` turns waiting, a `high` turn queues at place 1, starts first when the running turn ends, and the three `normal` turns then start in their original order.
  - Covers AE5. The running turn is not cancelled or paused when the `high` turn queues.
  - Covers AE6. With a free slot a `low` turn starts at once, and its start does not wait for any other priority.
  - Equal priorities: two `high` turns start in arrival order; a `low` turn queued before a `normal` one starts after it.
  - A `high` turn cancelled while waiting leaves the queue, and the places behind it move up.
  - Covers AE7. `parsePriority('urgent')` returns an error text that names `low`, `normal` and `high`; an absent value gives `normal`; each of the three levels parses.
  - A task whose turn ran at `high` and whose follow-up messages open an automatic turn queues that turn as `high` (KTD2); a task with no recorded priority queues it as `normal`.
  - Edge: a continue that steers a running child, or holds a message for a waiting turn, leaves the waiting turn's place unchanged.
  - Integration: the queue place a listing shows for a waiting turn matches the new order (R15).
- **Verification:** The queue order of AE4 is proven in a service test, and no existing limiter test changes except to pass the new argument.

### U3. Task metadata: the record, the core and the check

- **Goal:** A task can carry caller metadata that is validated, stored in its record, restored when the task is loaded, and never given to the child.
- **Requirements:** R7 to R10; KTD5.
- **Dependencies:** U2 (it edits the same service file after U2 lands).
- **Files:** `src/core/types.ts`, `src/core/task-core.ts`, `src/store/task-store.ts`, `src/service/task-meta.ts` (new), `src/service/delegation-service.ts`, `test/service/task-meta.test.ts` (new), `test/core/task-core.test.ts`, `test/service/delegation-service.test.ts`.
- **Approach:**
  - `types.ts` exports a `TaskMeta` type (a read-only map of text values). `TaskRequest` and `TaskJson` gain an optional `meta`; `core.start` writes it and `core.load` restores it onto the `Task`, which exposes it.
  - `task-meta.ts` exports the bounds as named constants and `validateMeta(value)`, which returns the cleaned map or an error text that names the limit that failed, per KTD5. It carries a `@sigil implements design/delegation-service.sigil DelegationService` header.
  - `Delegation` gains an optional `meta` that `delegate` passes to `core.start`.
  - Nothing in `renderBrief`, the launch environment or the child run request reads the metadata.
- **Patterns to follow:** how `workspace` is carried from `Delegation` through `TaskRequest` into `TaskJson` and back out of `core.load`.
- **Test scenarios:**
  - Happy path: a task started with `{goal_id: "g7"}` has it in its task record, and a task loaded from that record in a fresh core has it.
  - Covers AE1 (storage half). A continued turn of a loaded task still reports the same metadata.
  - Edge: nine keys, a 41-character key, a key with a space, and a 201-character value are each refused with an error that names the limit; exactly 8 keys, a 40-character key and a 200-character value pass.
  - Error: a non-string value is refused; an empty map and an absent map behave the same as no metadata.
  - Integration: the brief text a child receives, the launch environment names and the child run request contain none of the metadata keys or values.
- **Verification:** A record written by an earlier version, with no `meta`, still loads, and its tasks report an empty map.

### U4. The settle listener on the delegation service

- **Goal:** The service reports every ended turn, with its task's metadata, to a registered listener.
- **Requirements:** R1, R2, R4, R5 (the service side); AE2, AE3; KTD3.
- **Dependencies:** U3.
- **Files:** `src/service/delegation-service.ts`, `test/service/delegation-service.test.ts`.
- **Approach:**
  - Add `onSettle(sink)`, which returns a remover, with a `SettleReport` type: task id, turn, agent name, parent session id, metadata and result.
  - In `track`, once a turn has a parent session id, call the sinks when `turn.result` resolves; a failing sink is logged through `warn` and does not stop the others, like the notice sink.
  - In the `continueNow` branch that cancels a claimed turn because a session cancel landed mid-opening, call `track` on that turn before cancelling it (KTD3).
  - Nothing changes in the notice sink or in `markDelivered`.
- **Patterns to follow:** `onNotice`, `tell`, and the failing-sink handling already in the service.
- **Test scenarios:**
  - Covers AE1 (service half). A delegation with metadata that times out reports one settle with status `failed`, failure kind `timeout`, the usage, the duration and the metadata.
  - Covers AE2. A delegation whose result a waited call returns still produces one settle report.
  - Covers AE3. A running task cancelled by the caller reports one settle with status `cancelled`, and a turn cancelled while it is still waiting in the queue reports one too.
  - A continuation that opens a new turn, and a turn opened by held messages, each report their own settle with the right turn number.
  - Covers AE3. A session cancel that lands while a continuation is claiming its turn leaves the claimed turn cancelled, and that turn reports exactly one settle with status `cancelled`.
  - Edge: a delegation with no parent session id reports no settle.
  - Error: a sink that throws is warned about and a second registered sink still hears the settle.
  - Order (R4): when the sink runs, the task record already holds the turn's result and the task listing shows the ended state.
- **Verification:** The count of settle reports equals the count of turns opened in each scenario, never more.

### U5. Claude Code parent: priority on delegate and continue

- **Goal:** The Claude Code tools accept `priority` and the queue honors it.
- **Requirements:** R11, R16, AE7 (Claude side); KTD6.
- **Dependencies:** U2.
- **Files:** `src/mcp/server.ts`, `test/mcp/server.test.ts`.
- **Approach:**
  - Add a `priority` property with the three levels as its enum to the `delegate` and `continue` input schemas, with a one-line description that says it only orders a waiting task.
  - In both handlers run `parsePriority` and return its error text as a tool error before anything starts; pass the level to the service.
  - Leave the tool descriptions and the agent list text alone except for one short sentence on `priority`.
- **Patterns to follow:** how the handler validates `workspace` and returns `text(..., true)`.
- **Test scenarios:**
  - Covers AE7. A `delegate` call with `priority: "urgent"` returns an error that names the three levels and starts no task.
  - Happy path: a `delegate` call with `priority: "high"` on a full model reports place 1 when others wait, and a `continue` that opens a new turn passes its priority.
  - The `priority` property appears in both schemas with the three enum values; a call without it behaves as before.
- **Verification:** Existing server tests pass unchanged.

### U6. pi parent: priority, metadata and the settle event

- **Goal:** The pi tools accept `priority` and `meta`, and the extension publishes the structured event.
- **Requirements:** R1 to R10, R11, R16; AE1 to AE3, AE7, AE8; KTD4, KTD5, KTD6.
- **Dependencies:** U2, U3, U4.
- **Files:** `src/pi-parent/settle-event.ts` (new), `src/pi-parent/request.ts`, `src/pi-parent/extension.ts`, `test/pi-parent/settle-event.test.ts` (new), `test/pi-parent/request.test.ts`, `test/pi-parent/extension.test.ts`, `test/pi-parent/fake-pi-api.ts`.
- **Approach:**
  - `settle-event.ts` exports the channel name constant, the payload type and the pure builder of KTD4, with a `@sigil implements design/pi-extension.sigil PiExtension` header.
  - `PiRequest` and `mapPiRequest` take `priority` and `meta`, run `parsePriority` and `validateMeta`, and return `{ error }` for a violation before any task starts.
  - The `subagent` schema gains `priority` and `meta`; `subzero_continue` gains `priority`, passed to the continuation.
  - At session start register `svc.onSettle`, next to the notice sink, with a remover run at the next session start and at shutdown. The listener drops a report whose session id is not the extension's and publishes nothing once the session is closed; each publish is wrapped in a try and catch.
  - Add a fake bus (`emit`, `on`) to `fakePi` that records emitted events, so tests read them.
- **Patterns to follow:** how the notice sink is registered and removed at session start, and the `activeSession.closed` guard used for the completion notice.
- **Test scenarios:**
  - Covers AE1. A background `subagent` call with `meta` whose child times out publishes one event on `subzero:turn-settled` with status `failed`, failure kind `timeout`, usage, duration, `sessionId` and `goal_id` `g7`, and the completion notice is also sent.
  - Covers AE2. A turn whose result a `subzero_await` call collected publishes the event once and sends no completion notice.
  - Covers AE3. A cancelled task publishes an event with status `cancelled` and its stop notice is unchanged.
  - A worktree task's event carries the branch and the commit; a task with unavailable usage keeps the unavailable measure, never zero.
  - The payload holds no summary text and carries `version` 1.
  - A turn cancelled while still waiting in the queue has a result with no usage; its event carries an all-unavailable `usage` object and no duration, never an absent `usage`.
  - Covers AE7. A `subagent` call with `priority: "urgent"` and one with a 9-key `meta` are each refused with an error that names the limit, and no task starts.
  - Happy path: `priority: "high"` on `subagent` and on `subzero_continue` reaches the service; `meta` reaches the task.
  - Covers AE8. A reload that sends the reload report publishes no event for the abandoned task.
  - Edge: an event for a task of another parent session id is not published; after the session closes, a settling turn publishes nothing.
  - Error: a bus whose `emit` throws does not stop the completion notice or the session.
  - Integration: the extension's real `DelegationService` and a scripted child port produce the event for a continuation that opens a second turn, with `turn` 2.
- **Verification:** Existing extension tests pass with the fake bus added, and the notice behavior tests are unchanged.

### U7. Documentation and changelog

- **Goal:** The docs say how to subscribe to the event, what it carries, how `meta` echoes, and how priority orders the queue.
- **Requirements:** R17; KTD4, KTD5.
- **Dependencies:** U5, U6.
- **Files:** `docs/configuration.md`, `docs/design.md`, `docs/status.md`, `docs/target-claude-pi.md`, `CHANGELOG.md`, `test/release/configuration-doc.test.ts`.
- **Approach:**
  - `docs/design.md`: reword the parallel-limit bullet that says a delegation is released first come first served to the priority rule.
  - `docs/configuration.md`: in the `models.parallel` section replace "first come first served" with the priority rule and add a short subsection on `priority` (three levels, default `normal`, no preemption, starvation of `low`, per process). Add a section on the settle event: the channel name, every field, the version, when it fires and when it does not (reload report, closed session, other sessions), how `meta` is passed, its bounds, that the child never sees it, and that the Claude parent has no event.
  - `docs/target-claude-pi.md`: add `priority` and `meta` to the tool tables.
  - `docs/status.md`: a row for the settle event and priority, with the live checks and the `sigil-align` run listed as not yet done.
  - `CHANGELOG.md`: one entry for the event and one for priority.
  - Doc tests pin the section titles and the key sentences, not whole paragraphs.
- **Patterns to follow:** the "agent list documentation" tests in `test/release/configuration-doc.test.ts`; the changelog entry for the agent list.
- **Test scenarios:**
  - The configuration doc names the channel `subzero:turn-settled`, lists the payload fields, states the metadata bounds and says the child never sees `meta`.
  - It states that the Claude parent has no structured event, that priority never preempts, and that a `low` task can wait while `high` tasks keep arriving.
  - The `models.parallel` section no longer says the queue is only first come first served.
  - The changelog records both changes.
- **Verification:** The docs and the code agree on the channel name, the bounds and the field list.

---

## Verification Contract

| Check | Command or action | Applies to |
|---|---|---|
| Types | `npm run typecheck` | every unit |
| Tests | `npm test` | every unit |
| Build | `npm run build` | before the live checks |
| Contract alignment | `sigil-align` on `delegation-service`, `task-core`, `task-store`, `pi-extension` and `claude-mcp-server` | after U7 |
| L1 | Live, pi parent: load a throwaway extension that logs every event on `subzero:turn-settled`; run one task to completion with `meta`, one with a short timeout, and one cancelled; each logs one event with the right status, failure kind and metadata | U6 |
| L2 | Live, pi parent, a model with `parallel: 1`: start three `normal` tasks, then one `high`; the `high` task starts right after the one that is running, and the task listing shows its place as 1 | U2, U6 |
| L3 | Live, Claude Code: the same queue with `delegate` and `priority: "high"`; the task list shows the `high` task at place 1 | U2, U5 |

L1 to L3 are live acceptance run by a person; they are not CI. A full-suite run that fails on the known timing-sensitive pi driver steer-queue test is rerun on its own before it is counted as a regression.

## Definition of Done

- U1 to U7 are complete and `npm run typecheck`, `npm test` and `npm run build` pass.
- Every requirement R1 to R17 and acceptance example AE1 to AE8 is covered by a test or by a live check.
- Decision 66, the five contracts and the docs agree with the code, and `sigil-align` reports no drift on the changed components.
- Live checks L1 to L3 are done as the Verification Contract assigns them, or the ones not done are named in the hand-off.
- Abandoned-attempt code is removed from the diff.
