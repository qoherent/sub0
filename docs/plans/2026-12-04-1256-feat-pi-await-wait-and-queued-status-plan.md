---
title: Pi Await Wait and Queued Status - Plan
type: feat
date: 2026-12-04
topic: pi-await-wait-and-queued-status
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Pi Await Wait and Queued Status - Plan

## Goal Capsule

- **Objective:** Waiting on subagents in pi reads as waiting, not as a stall or a failure.
- **Means:** Remove the wait cap from pi's await tool and the running wait time from queued status text (KTD1, KTD3).
- **Product authority:** This Product Contract supersedes the 30-second default and 600-second cap of pi's await in `design/pi-extension.sigil`, and the "time waited" in the queued status line of `design/delegation-service.sigil`. The optional agent execution timeout (decision 67) is unchanged.
- **Execution profile:** One change set in three units; contracts lead implementation (U1), then the shared status text (U2), then the pi await tool (U3).
- **Who finishes:** Implementation and local verification belong to the executor.
- **Stop conditions:** Stop if pi rejects an unknown `timeout_s` argument in a way the tool cannot tolerate, or if a consumer parses the queued wait time that U2 removes.
- **Open blockers:** None.

## Product Contract

### Summary

On pi, `subzero_await` waits until the named tasks settle and has no timeout parameter. A queued task shows its place in the queue and no elapsed time, on every front end that shares the status text. Claude Code's `await` keeps its cap.

### Problem Frame

The parent model on pi sends a `timeout_s` of its own choosing to `subzero_await`. When it elapses the tool answers "still running", and the parent reads that as a problem and reacts to it. Since agents can now run with no execution timeout, the cap also looks like a stale setting beside the agent timeout, which is a different thing, and pi shows it as a raw argument in the tool call line.

A queued task's status says how long it has waited, and the pi widget refreshes every second, so the number counts up the whole time no child is running. The task is only waiting for a free slot on its model; a growing clock reads as a stall.

### Key Decisions

- **pi await has no cap and no parameter.** (session-settled: user-directed — chosen over keeping the 30-second default with the number hidden, and over a longer default: the parent model sends a timeout on its own and a "still running" reply only makes it panic.) Governs R1, R2, R3.
- **A queued task shows its place and no clock.** (session-settled: user-directed — chosen over showing the wait once when the task starts, and over a clock refreshed only when the place changes: a growing number reads as a stall while the task is only waiting for a slot.) Governs R5, R6, R7.
- **Claude Code's await keeps its cap.** (session-settled: user-approved — chosen over removing it there too: Claude Code ends a wait through a hook and has its own call limits, so changing it is a separate decision.) Governs R4.

### Requirements

**pi await**

- R1. On pi, `subzero_await` waits until every task it names has a result.
- R2. A message the user types ends the wait without cancelling any task, and Escape stops the session's tasks, as they do today.
- R3. `subzero_await` has no timeout parameter, so pi's tool call line shows none, and a parent that still sends `timeout_s` is not refused.
- R4. Claude Code's `await` keeps its 30-second default and 600-second cap.

**Queued status**

- R5. The status text of a queued task names its model and its place, and gives no elapsed time. A task queued in another process names its model only.
- R6. A running task keeps its elapsed time from its launch, and the pi widget keeps updating it.
- R7. R5 holds wherever the shared status text appears: the pi widget and replies, Claude Code replies and the CLI.

**Documentation**

- R8. The affected design files, the decisions log and the changelog state the new behavior.

### Acceptance Examples

- AE1. **Covers R1, R3.** A pi parent awaits a task that runs for several minutes; the call stays open and returns the result, with no "still running" reply in between and no `timeout_s` in the tool call line.
- AE2. **Covers R2.** The user types while two tasks are awaited; the call ends with their running status lines and both children keep running.
- AE3. **Covers R5, R6.** With a model limit of one, two further tasks show place 1 and place 2 with identical text a minute apart, while the running task shows its elapsed time.
- AE4. **Covers R4.** Claude Code's `await` with a short `timeout_s` on a running task still returns its status line when the wait elapses.

### Scope Boundaries

- The agent execution timeout, and the model discovery and health-check deadlines, are unchanged.
- Claude Code's progress notifications keep their elapsed time and their "waiting" line while a task is queued.
- Claude Code's routing text and the review skill still tell the parent to pass `timeout_s: 600` to `await`.

## Planning Contract

### Key Technical Decisions

- KTD1. **No bound means no timer.** `waitFor` in the delegation service takes an optional bound, and an absent bound waits for the task's result, the until signal, or the task leaving the registry. A bound of `Infinity` is not used, because Node clamps a timer delay above 2147483647 ms to 1 ms, so it would fire at once. Claude Code keeps passing a number. Serves R1, R4.
- KTD2. **Drop the parameter from the pi schema.** The parent model reads the schema, so removing `timeout_s` removes the argument and the display together. A stale `timeout_s` must not fail the call; TypeBox objects permit extra properties unless pinned, and U3 proves this against pi's argument validation. Serves R3.
- KTD3. **Remove the clock at the shared source.** `formatStatusLine` in `src/service/status-text.ts` owns the wording for every front end, so the clock is removed there and not masked in the pi widget. The sentence stays "queued, not launched yet: no child is running; it starts when model X has room", followed by "(place N in this session's queue)" or "(in another session's queue)". The phrase "queued, not launched yet" is what the routing text, the CLI tests and the docs match on. Serves R5, R7.
- KTD4. **The widget keeps its one-second refresh.** Running rows need it for their elapsed time, and queue places change when a task ahead settles. `src/pi-parent/ui.ts` does not change. Serves R6.

### Risks

- A hung child with no execution timeout and no await cap keeps the parent blocked until the user types or presses Escape. The user accepted this when choosing KTD1.
- An await of a task that another process owns returns at once with its status line, because only this process's live tasks are waited on. This is unchanged.

## Implementation Units

### U1. Contracts, decision and changelog

- **Goal:** State the new pi await and queued status behavior before any code changes.
- **Requirements:** R8, and the behavior of R1 to R7.
- **Dependencies:** None.
- **Files:**
  - `design/pi-extension.sigil` (the await timeout paragraph, and the widget paragraph's "elapsed time or queue place")
  - `design/delegation-service.sigil` (the status line block that gives the time waited; the wait handle and wait bounds wording)
  - `design/claude-mcp-server.sigil` (the reply wording that names the time waited)
  - `docs/design.md` (the status and results bullet that says queued carries its wait)
  - `docs/decisions.md` (decision 68)
  - `CHANGELOG.md` (one entry under Unreleased)
- **Approach:**
  - Write decision 68 after decision 67 in the style of 66: where, what, and why, citing the rejected alternatives of each Key Decision above.
  - In the Sigil files, change the sentences that name the await timeout and the time waited to the Product Contract's wording, and keep the Claude Code await cap in `design/claude-mcp-server.sigil` as it is.
  - Say in the delegation-service design that a wait handle's bound is optional.
- **Patterns to follow:** decision 66 and decision 67 in `docs/decisions.md`; the changelog entry for optional timeouts.
- **Test scenarios:** Test expectation: none -- documentation only. `test/release/docs.test.ts` and `test/release/configuration-doc.test.ts` pin some wording, so they run with the rest of the suite.
- **Verification:** The design files, `docs/design.md` and decision 68 agree with R1 to R7 and name no time waited and no pi await cap.

### U2. Queued status without a clock

- **Goal:** Drop the elapsed wait from the queued status line everywhere it is shown.
- **Requirements:** R5, R6, R7; KTD3, KTD4.
- **Dependencies:** U1.
- **Files:**
  - `src/service/status-text.ts`
  - `test/service/status-text.test.ts`
  - `test/service/delegation-service.test.ts`
  - `test/mcp/server.test.ts`
  - `test/cli/cli.test.ts`
  - `test/pi-parent/extension.test.ts`
- **Approach:**
  - `formatStatusLine` no longer formats a wait; the queued line ends with the place or the other-session wording of KTD3.
  - Remove the enqueue time from the queued status facts and from `statusFacts`, and drop the comment that counts the wait from the enqueue time. `formatElapsed` stays, because running lines and progress use it.
  - Leave the `enqueuedAt` field of the queued reply and of the task listing as it is; other code reads it.
  - `src/pi-parent/ui.ts` is not edited.
- **Patterns to follow:** the existing queued and running line tests in `test/service/status-text.test.ts`.
- **Test scenarios:**
  - Covers AE3. The queued line for a task in this session's queue names the model and its place and matches no `waiting` and no digit-then-`s` elapsed time.
  - Covers AE3. The same queued facts formatted at two `now` values a minute apart give identical text.
  - A task queued in another process names the model and "another session's queue" and gives no place.
  - A running task's line still ends with its `(Ns ago)` elapsed time.
  - The test that counts the wait from the enqueue time in `test/service/status-text.test.ts` is deleted, because it asserts the enqueue-time fact this unit removes.
  - The three server tests that matched `waiting \d+s` now match the new line, and the place moves from 2 to 1 when the first queued task is cancelled.
  - The refused continue on a queued task in `test/service/delegation-service.test.ts` still matches "queued, not launched yet" and names the model, with its `waiting` match removed.
  - The CLI list and the attach refusal still match "queued, not launched yet".
  - The pi `queues simultaneous calls at the model limit` test still matches "queued, not launched yet".
- **Verification:** No queued text produced by the service contains a time, and every existing queued assertion passes with the place wording.

### U3. pi await without a cap

- **Goal:** Make pi's `subzero_await` wait until its tasks settle and take no timeout.
- **Requirements:** R1, R2, R3, R4; KTD1, KTD2.
- **Dependencies:** U1.
- **Files:**
  - `src/service/delegation-service.ts` (`waitFor`)
  - `src/pi-parent/extension.ts` (the `subzero_await` tool)
  - `test/pi-parent/extension.test.ts`
  - `test/pi-parent/lifecycle.test.ts`
  - `test/service/delegation-service.test.ts`
- **Approach:**
  - `waitFor` takes an optional bound and starts its timer only when a bound is given; the race with the task's result and the until signal is unchanged (KTD1).
  - The pi await tool drops the `timeout_s` field and its 30-second default and 600-second cap, and its description says it waits until the named tasks settle, that typing ends the wait and that the children keep running. Its call to `waitFor` passes no bound.
  - The typed-message note, the completion-notice bookkeeping and the abort handler are unchanged.
  - Delete the extension test that proves a notice is still sent after an await timed out, since an await can no longer time out; the typed-message cases around it cover the same notice.
  - Remove `timeout_s` from every pi await call in the pi tests. Claude Code's tests in `test/mcp/` keep theirs.
- **Patterns to follow:** the existing typed-message await tests in `test/pi-parent/extension.test.ts`.
- **Test scenarios:**
  - Covers AE1. An await over a running task stays pending past what used to be the default and returns the result once the task settles.
  - Covers AE2. A message typed during an await over two running tasks ends it with both status lines, and both tasks keep running.
  - Escape during an await still stops the session's tasks and the await returns (`test/pi-parent/lifecycle.test.ts`).
  - The await tool's parameters hold `tasks` and no `timeout_s`, and its description no longer says "600 seconds".
  - A call that still carries `timeout_s` passes pi's argument validation and is ignored, and an empty `tasks` list is still refused.
  - `waitFor` with no bound does not return while the task runs, and returns when the task settles or the until signal fires.
  - `waitFor` with a bound still returns the current state when the bound passes, which Claude Code relies on.
  - Covers AE4. Claude Code's await tests with a short `timeout_s` pass unchanged.
- **Verification:** A pi await has no time limit of its own, ends only on settlement, typing or Escape, and no pi surface shows `timeout_s`.

## Verification Contract

| Check | Command | Applies to |
|---|---|---|
| Types | `npm run typecheck` | U2, U3 |
| Pi, service, MCP, CLI and docs tests | `npx vitest run test/pi-parent test/service test/mcp test/cli test/release` | U1, U2, U3 |
| Full suite | `npm test` | all |
| Design alignment | The repo's Sigil design check for PiExtension, DelegationService and ClaudeMcpServer, as the earlier design-first changes did | U1, U2, U3 |

## Definition of Done

- R1 to R8 hold, and AE1 to AE4 are covered by passing tests.
- `npm run typecheck` and `npm test` pass.
- No queued status text contains a time, and no pi surface shows `timeout_s`.
- Decision 68, the three design files, `docs/design.md` and the changelog agree with the code.
- No abandoned-attempt code is left in the diff.

## Sources

- `src/pi-parent/extension.ts`, `src/pi-parent/ui.ts` — the await tool and the session widget.
- `src/service/status-text.ts` — the queued and running status wording shared by every front end.
- `src/service/delegation-service.ts` — `waitFor`.
- `design/pi-extension.sigil`, `design/delegation-service.sigil`, `design/claude-mcp-server.sigil` — the contracts to update.
- `docs/decisions.md` decisions 38, 57, 66 and 67; `docs/plans/2026-11-27-1107-feat-optional-agent-timeout-plan.md` (R9, the wait is separate from the execution timeout).
