---
title: Pi Await Any and Task-Id Hardening - Plan
type: feat
date: 2026-12-04
deepened: 2026-12-04
topic: pi-await-any-and-task-id-hardening
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Pi Await Any and Task-Id Hardening - Plan

## Goal Capsule

- **Objective:** A parent model on pi can collect the first of several parallel tasks without waiting for the slowest, and a malformed or unknown task id stops the call with an error instead of being echoed back as a normal result.
- **Means:** A dedicated `any` wait in the delegation service behind a new `wait_for` option on pi's `subzero_await`, and one shared id check that runs before any wait or change on every tool that takes an id (KTD1 to KTD7).
- **Product authority:** This Product Contract extends decision 68 (pi's await waits with no cap and no timeout parameter) and does not reverse it; it becomes decision 70 (see U1 for the numbering rule). Decision 38 (a typed message ends a wait, Escape stops the session) stands.
- **Execution profile:** One change set in five units. Contracts lead (U1), then the id wording and the existence check (U2), the `any` wait (U3), the pi tools (U4), and the Claude Code tools (U5). U3 and U2 are independent of each other; U4 needs both; U5 needs U2.
- **Who finishes:** Implementation and local verification belong to the executor.
- **Verified against:** the live tree at HEAD `e1a5ddc`. Every anchor below was read there; if HEAD has moved, re-check the anchors named in each unit before editing.
- **Stop conditions:** Stop and report if `validateToolArguments` (pi's argument validation, used in `test/pi-parent/extension.test.ts`) rejects a call that omits `wait_for`, or drops a call that still carries an unknown field such as the stale `timeout_s`; or if a consumer outside the files named here parses the old "no such task" text that U4 replaces with an error.
- **Open blockers:** None. The one open point the earlier draft carried (does `svc.notice()` mark a turn collected) is answered below: it does not.

## Product Contract

### Summary

On pi, `subzero_await` takes an optional `wait_for` of `all` (the default, today's behavior) or `any`. With `any` it returns as soon as one named task has a result that was not collected before, and reports the others by status line. Every tool that takes a task id rejects a malformed id, and an id with no task, before it waits or changes anything, with an error that names where the problem is, never the value, and lists the session's real task ids.

### Problem Frame

In a live swarm (`q-fleet-egg`) one of three parallel builders finished early and `subzero_await` blocked for 37 more minutes, because it waits for every task named. In the same run a garbled 260-character string passed as a task id returned a normal result (`isError: false`) that echoed the string, and the model answered it with 269 further calls. Only `subzero_cancel` on pi checks the shape of an id; Claude Code's server checks it for `tasks` and `cancel` but not for `await` or `continue`.

### Key Decisions

- **`any` is a dedicated wait, not a race over the single-task wait.** (session-settled: user-directed — chosen over `Promise.race` over `waitFor`: the single-task wait marks its task collected, so every losing task would be marked collected without its result being read.) Governs R3, R4, R6.
- **Tasks that are already settled and uncollected end an `any` wait at once, and all of them are returned.** (session-settled: user-directed — chosen over returning only the first: a result that is already there should not cost another call.) Governs R3.
- **`wait_for` is on pi only.** (session-settled: user-directed — chosen over both parents: the 37-minute block was a pi symptom, and Claude Code's `await` is bounded by its 600-second cap and its hook.) Governs R1.
- **A bad id rejects the whole call before any waiting, and the error never repeats the value.** (session-settled: user-directed — chosen over rejecting only the bad id, and over echoing a short prefix: a long result hides a partial error from a weak model, and echoed hallucinated text kept the loop going.) Governs R9, R10.
- **Unknown means "not in the store at all".** (session-settled: user-directed — chosen over "not this session's task": a restarted session must still read its predecessor's tasks, and who may read what is a separate decision.) Governs R10.
- **The same errors apply on Claude Code's `await` and `continue`.** (session-settled: user-directed — chosen over pi only: both parents should treat a bad id alike.) Governs R9, R10, R13.
- **An `any` reply opens with a one-line summary.** (session-settled: user-approved — chosen over bare per-task blocks: one line tells a weak model that the rest will report by notice and it need not await again.) Governs R5.

### Requirements

**Await `any`**

- R1. pi's `subzero_await` accepts an optional `wait_for` of `all` or `any`; any other value is an error, and omitting it means `all`.
- R2. `wait_for: all` behaves exactly as it does today, including decision 68: no timeout, no `timeout_s`.
- R3. `wait_for: any` returns as soon as at least one named task has a result that was not collected before; every task that has such a result at that moment is returned, together with the status line of each other task.
- R4. A task whose result was already collected never satisfies an `any` wait.
- R5. An `any` reply starts with one line that says how many of the named tasks have a result and that the rest are still running and will report by notice.
- R6. A named task that is still running when an `any` wait returns reports by the usual completion notice when it settles, and collecting it afterwards loses no result.
- R7. When no named task can ever satisfy an `any` wait, because all are collected, in another process or abandoned, the call returns their status lines at once with a note, and never waits.
- R8. A message the user types ends an `any` wait without cancelling any task, and Escape stops the session's tasks, as for `all`.

**Task ids**

- R9. A malformed task id, passed to pi's `subzero_await`, `subzero_tasks`, `subzero_continue` or `subzero_discard`, or to Claude Code's `await` or `continue`, fails the call with `isError: true` before it waits or changes anything. The error names the argument and position, such as `tasks[0]`, and not the value.
- R10. A well-formed id that no task in the store has fails the same way. An id of another session's task still works wherever it worked before.
- R11. Both errors list this session's task ids, newest first, at most 20 and then a count of the rest, so the model can recover.
- R12. Repeated ids in one `tasks` list count once, and an empty list is still an error.
- R13. The shape errors of pi's `subzero_cancel` and of Claude Code's `tasks` and `cancel` use the same wording, without the value; their behavior does not otherwise change.

**Documentation**

- R14. The affected design files, the decisions log and the changelog state the new behavior.

### Acceptance Examples

- AE1. **Covers R1, R3, R5.** Three tasks run and one settles; `subzero_await` with `wait_for: any` returns that result, the status lines of the other two, and the summary line, while the other two keep running.
- AE2. **Covers R3.** Two of three named tasks settled earlier and were never collected; an `any` await returns both results at once.
- AE3. **Covers R4, R7.** All three named tasks were collected earlier; an `any` await returns their status lines immediately with a note and does not wait.
- AE4. **Covers R6.** After an `any` return, a task that was still running settles and its completion notice reaches the parent; a later await of it returns its result once.
- AE5. **Covers R8.** The user types during an `any` wait; the call ends with the running status lines and no task is cancelled.
- AE6. **Covers R9, R11.** `subzero_await` with `tasks: ["Status: timeout..."]` fails with `invalid task id at tasks[0]`, contains none of that text, lists this session's task ids, and waits for nothing.
- AE7. **Covers R9.** A list with one good and one malformed id waits for neither.
- AE8. **Covers R10.** `subzero_await` of `sz-aaaaaa`, which no task has, fails with the same kind of error and the list; an id from an earlier session still returns its task.
- AE9. **Covers R9, R10.** Claude Code's `await` and `continue` reject the same malformed and unknown ids.
- AE10. **Covers R2.** `wait_for: all` over two running tasks waits until both settle, and a call with no `wait_for` does the same.

### Scope Boundaries

- Plan A (`docs/plans/2026-12-04-1728-feat-branch-based-fresh-context-worktrees-plan.md`) and Plan C (`docs/plans/2026-12-04-1730-feat-require-agent-guard-and-active-task-dedup-plan.md`) are separate plans and are out of scope here.
- Parked area D, worktree setup for untracked files, is out of scope.
- Parked area E, process-group leaks after a normal settle, is out of scope.
- Claude Code's `await` gets no `wait_for`, and keeps its 30-second default and 600-second cap.
- pi's await gets no timeout and no `timeout_s`, per decision 68.
- Who may read which task does not change: `subzero_await` and `subzero_tasks` stay unscoped by session.
- The slash commands `/subzero attach`, `cancel` and `discard` are typed by a person and keep their messages.
- Claude Code's `tasks` and `cancel` keep their behavior beyond the wording of R13.

### How This Work Fits Together

<!-- ce-section: work-relationships -->

This plan covers pi's await modes and task-id checks. The breakdown below is the current understanding, not a committed roadmap.

- Plan A, branch-based worktrees, can proceed independently of this plan.
- Plan C, the `require_agent` guard and duplicate suppression, can proceed independently of this plan; a suppressed call returns an existing task id that this plan's checks accept like any other.
- Parked areas D and E are still to decide and do not depend on this plan.

## Planning Contract

### Evidence from the live tree (HEAD `e1a5ddc`)

These facts were read, not assumed, and the decisions below rest on them.

- `DelegationService.notice()` (`src/service/delegation-service.ts:1022`) only builds text. It never calls `markDelivered`. `completionNotice` (`src/service/status-text.ts:222`) ends "collect its result with subzero_await". So a notice does not collect a turn: the result stays uncollected until an await or `collect` returns it, and that call then returns it once and marks it. The earlier draft's open point is closed; nothing in this plan has to change the notice.
- `collect(taskId, { onlyNew, mark })` (`delegation-service.ts:803`) returns `result` or `results` for a task with an uncollected turn, otherwise the running, queued, abandoned or other-process status, `delivered` when the latest turn was collected and `onlyNew` is set, and `not_found` for an id with no index line. `waitFor` (`:856`) is `collect`, then a race of `live.result`, `untilPromise(until)` and an optional timer, then `collect` again.
- `markDelivered(taskId, turn)` is public (`:586`); `store.isCollected` and `store.readLatest()` are public on the store, reached through `svc.store` (`:365`, needs `start()`) or inside the service through `this.connect()`.
- pi's `notifyWhenSettled` (`src/pi-parent/extension.ts:82`) is already called for a background task when it settles (`onState`, `:237-243`), for a new turn from `subzero_continue` (`:332`) and for the pending tasks of a typed-message await (`:278-287`). It is de-duplicated by `notified`. It waits for every in-flight `subzero_await` of the task (`awaiting`, `:73-79`) and then skips the notice when the turn is collected. So a losing task of an `any` wait gets its notice without new code; KTD5's call is a de-duplicated safety net.
- `store.list()` (`task-store.ts:712`) returns rows in index-map order, not newest first; each row carries `createdAt`. Newest-first order must be sorted explicitly.
- `design/task-core.sigil:24` defines a task id as `sz-` plus six base32 characters, and `src/core/ids.ts` implements it with `isTaskId`. Wording of errors is not part of TaskCore; the wording of everything a parent reads about a task is owned by `src/service/status-text.ts` (`@sigil implements design/delegation-service.sigil DelegationService (status text)`).
- pi's tool argument validation is exercised in `test/pi-parent/extension.test.ts:59-65` with `validateToolArguments`; that test currently pins `Object.keys(awaitTool.parameters.properties)` to `['tasks']` and passes a stale `timeout_s` through unvalidated, so the await schema does not set `additionalProperties: false`.
- No existing test in `test/pi-parent`, `test/mcp` or `test/service` executes an await, tasks, continue or discard tool with a made-up well-formed id, and none asserts the text "no such task" for a tool call (the only matches are the CLI at `test/cli/cli.test.ts:552`, the slash command at `test/pi-parent/ui.test.ts:127`, `describeContinueReply` at `test/service/status-text.test.ts:117` and `discard` at `test/service/workspace.test.ts:142`, none of which change). Existing cancel-validation tests match `/valid task id/i` (`test/mcp/server.test.ts:100`) and `/task id/i` (`test/pi-parent/extension.test.ts:332`); the new wording "invalid task id" satisfies both.
- `docs/decisions.md` ends at decision 68 (line 614). Plan A reserves 69 and Plan C reserves 71, so this plan's decision is 70. `docs/design.md:675` still says pi's `subzero_await` has a "30 s default wait, 600 s cap", which decision 68 already superseded.

### Key Technical Decisions

- KTD1. **`waitAny` is its own service method.** `DelegationService.waitAny(taskIds, { until })` sits next to `waitFor` and returns `{ replies: CollectReply[]; idle: boolean }` with `replies` in the order of the unique ids. Algorithm, in order:
  1. Drop repeated ids, keeping first-seen order.
  2. Peek: `collect(id, { onlyNew: true, mark: false })` for every id (in parallel). A peek of kind `result` or `results` is a fresh result. A peek of kind `running` or `queued` whose task is in `this.registry` and unsettled is a live task.
  3. If nothing is fresh and nothing is live, return `{ replies: peeks, idle: true }` at once (KTD2). Nothing was marked, because the peek marks nothing.
  4. If nothing is fresh, wait on `Promise.race` of every live task's `result` and `untilPromise(until)`. Do not use a timer.
  5. Read every id again with `collect(id, { onlyNew: true })`, which marks exactly the turns it returns, and return those replies with `idle: false`. Several tasks that settle in the same tick are all returned, and a task that settled between the peek and this read is returned too.
  Nothing is marked collected unless its result is in the returned replies. Serves R3, R4, R6.
- KTD2. **It cannot hang.** Step 3 above returns at once when every named task is delivered, in another process, abandoned or not found. A task that is `queued` or `running` only in another process has kind `other_process` and is not live. Serves R7.
- KTD3. **`all` is untouched.** The `all` path stays `Promise.all` of `svc.waitFor(id, undefined, { until })` over the de-duplicated ids, so decision 68 and every existing await test hold. `wait_for` is declared as `Type.Optional(Type.String({ enum: ['all', 'any'], description }))`, which gives `{ type: 'string', enum: [...] }` as pi's `StringEnum` does (pi's extension docs prefer a plain string enum over a union of literals because some providers reject `anyOf`) and needs no new import in `src/pi-parent/extension.ts`; `execute` also rejects any other value itself (the fake pi API does not validate schemas), and a missing value means `all`. Serves R1, R2, R12.
- KTD4. **One id check, owned by the status text, run before any side effect.** The wording and shape helpers go in `src/service/status-text.ts`, which both front ends already import and which owns the wording a parent reads; `src/core/ids.ts` stays as it is (`isTaskId` is the only shape rule, and TaskCore needs no contract change). The existence step is a store read in the service. A front end runs, in this order and before it registers an abort listener, starts a wait, sends anything or marks anything: de-duplicate → empty-list check (existing text) → shape check → `await svc.missing(ids)`; the first failure returns `isError: true`. Serves R9, R10, R11, R12, R13.
  - `status-text.ts` exports `badTaskIdAt(name: string, values: readonly unknown[]): string | undefined` (the position `name[i]` of the first value that is not a string accepted by `isTaskId`), `invalidTaskIdText(position: string, sessionIds?: readonly string[]): string`, `unknownTaskIdText(position: string, sessionIds?: readonly string[]): string`, `sessionTasksText(sessionIds: readonly string[]): string`, and `uniqueIds(ids: readonly string[]): string[]`.
  - Exact wording (tests may match these strings):
    - invalid: `invalid task id at <position>; a task id is "sz-" followed by six letters or digits, such as sz-abc234`
    - unknown: `unknown task id at <position>; no task has that id`
    - when `sessionIds` is given, a second line from `sessionTasksText`: `this session's tasks, newest first: sz-a, sz-b` with `, and N more` after the 20th, or `this session has no tasks` when the list is empty. When `sessionIds` is `undefined` (Claude Code with no session id) there is no second line.
    - no message contains the value that was sent.
  - `DelegationService` gets `missing(ids: readonly string[]): Promise<string[]>` (`await this.connect()`, one `store.readLatest()`, returns the ids not in it, in order, marks nothing) and `sessionTaskIds(parentSessionId: string): Promise<string[]>` (`this.list(parentSessionId)`, sorted by `createdAt` descending then `taskId` descending, ids only, uncapped; the cap of 20 lives in `sessionTasksText`).
  - A well-formed id that belongs to another session is present in the store, so it passes (R10).
- KTD5. **Notices keep covering the losers.** After an `any` return, pi calls `notifyWhenSettled(svc, taskId, turn, sessionId)` for each reply for which `pendingOf` is defined and `svc.runningTurn(taskId)` returns a turn, exactly as the typed-message branch does. It is de-duplicated, so for a background task it adds nothing; `deliveredByAwait` still sees an uncollected loser as not delivered, so its notice is sent. Serves R6.
- KTD6. **The summary line is built on pi, from the replies.** The service returns replies and `idle`; the pi tool writes the wording so the service stays free of text only pi uses. With `n` = replies of kind `result` or `results`, `p` = replies where `pendingOf` is defined, `o` = the rest (delivered, other process, abandoned, not found), `m` = `n + p + o`:
  - Not idle: the first line is `any: <n> of <m> named tasks have a result` followed by `; <p> still running and will report by completion notice, so do not await them again` when `p > 0`, and `; <o> cannot be waited on here (see their status lines)` when `o > 0`. When `n` is 0 (only a typed message or Escape can cause that) the line still says `0 of <m>`.
  - Idle (R7): the first line is `note: no named task can produce a new result (each one was collected, belongs to another process or was abandoned), so this call did not wait`.
  - Then a blank line and the per-task blocks from `describe` in the order of `replies`, joined as `all` joins them, then the typed-message note and its `notifyWhenSettled` calls when `typing.ended()`.
  Serves R5, R7.
- KTD7. **Wording-only for the R13 tools, and the empty `subzero_tasks` id stays a listing.** pi's `subzero_cancel` shape error becomes `invalidTaskIdText('task')`; Claude Code's `cancel` shape error becomes `invalidTaskIdText('task') + '; omit task to cancel the session'`; Claude Code's `tasks` shape error becomes `invalidTaskIdText('task')`. None of the three adds a session list, none adds an existence check, and an unknown well-formed id keeps its present reply (`no such task` text, not an error) on pi `subzero_cancel` and Claude Code `tasks` and `cancel`. On pi `subzero_tasks`, `task` that is `undefined` or `''` still lists the session, as today; any other string goes through the full check. Serves R13 and the scope boundary that behavior is otherwise unchanged. (Planning decision, not a product change: R11 names the list for the R9 and R10 errors, and these tools are only in R13.)

### Risks

- A parent model that never sends `wait_for` gets today's behavior, so the 37-minute block remains for such a parent until its prompt asks for `any`. Accepted in the Product Contract; the `wait_for` description in U4 is the lever.
- Making `wait_for` a string enum in the schema means pi may reject a bad value before `execute` runs; the error text then comes from pi, not from this plan. The `execute` check covers callers that bypass validation. The U4 test pins both.
- A made-up well-formed id in a test that now reaches a checked tool fails with the unknown-id error. The grep in "Evidence" found no such test; if the full suite finds one, replace the id with a real task id rather than weakening the check.
- A race remains between the final `collect` of `waitAny` and a settle that lands afterwards: that result stays uncollected and is delivered by the completion notice or the next await (R6). This is the intended behavior, not a defect.
- Decision numbering depends on Plan A's decision 69 landing first; U1 states the rule for the other case.

## Implementation Units

### U1. Contracts, decision and changelog

- **Goal:** State the `any` wait and the id errors before any code changes.
- **Requirements:** R14, and the behavior of R1 to R13.
- **Dependencies:** None.
- **Files:**
  - `design/pi-extension.sigil` — the subzero-tools paragraph at lines ~53-67 (the `subzero_await` sentence "waits until every task it names has a result ...") and the typed-message paragraph at lines ~190-203 (the `subzero_await` clause of the mid-turn message flow); the `subzero_discard` sentence at lines ~492-495.
  - `design/delegation-service.sigil` — the wait paragraph at lines ~345-353 ("A waited delegation, a waited continuation and a wait up to a bound ...") for `waitAny`; the collect/await paragraph at lines ~379-386 for the no-marking peek; a new paragraph for `missing` and `sessionTaskIds`; the status-text ownership, so the id error wording is named there.
  - `design/claude-mcp-server.sigil` — the paragraph at lines ~356-360 ("The cancel tool must reject an invalid supplied task id ...") for the shared wording, and the same place for the new `await` and `continue` id checks.
  - `docs/decisions.md` — append decision 70 after decision 68 (the file's last entry, line ~614-632), with a `Plan:` link as decision 68 has.
  - `docs/design.md` — line ~675 (pi tools): replace "`subzero_await` (30 s default wait, 600 s cap)" with the no-cap wait and `wait_for`; leave the generic `await` table row at line ~558 alone.
  - `README.md` — the "A message you type ends a wait" section at lines ~372-380: one sentence that pi's `subzero_await` takes `wait_for: "any"` to return at the first result.
  - `CHANGELOG.md` — one entry under "Unreleased (v0.2)", after the pi await entry.
- **Approach:**
  - Decision number: write the next free number after the highest decision in `docs/decisions.md`. This plan calls it decision 70 because Plan A reserves 69; if 69 is absent when you work, use the next free number and say in the decision that Plan A's number is still free. Use the same number in the changelog, the design files and the Definition of Done check.
  - Write the decision in the style of decision 68: where, what, and why, citing the rejected alternative of each Key Decision above, and recording that `notice` does not mark a turn collected, so an await after a completion notice returns the result once.
  - State in the pi-extension design that `any` ends on the same signals as `all` (a typed message, Escape) and returns early only for results that were not collected.
  - State in the delegation-service design that the peek does not mark and the final read marks only what it returns, and that the id error wording is owned by the status text.
  - Keep the Claude Code await text as it is apart from the id checks.
  - Add one scenario to each design file's scenario section in the existing style (for example in `claude-mcp-server.sigil` near lines ~405-430): `any` returns the first result; a malformed id rejects the whole call; an unknown id rejects the call.
- **Patterns to follow:** decision 68 in `docs/decisions.md`; the pi await changelog entry; how commit `918dd84` (design-first unit of the previous plan) edited the same three design files.
- **Test scenarios:** Test expectation: none -- documentation only. `test/release/docs.test.ts` and `test/release/configuration-doc.test.ts` pin some wording, so they run with the rest of the suite.
- **Verification:** The design files, the docs and the decision agree with R1 to R14; none says pi's await has a timeout or a cap; `npx vitest run test/release` passes; the Sigil design check of the Verification Contract reports no new disjoint claim.

### U2. Id wording, the shape check and the existence step

- **Goal:** One place that decides whether an id list is acceptable, and what the error says.
- **Requirements:** R9, R10, R11, R12; KTD4.
- **Dependencies:** U1.
- **Files:**
  - `src/service/status-text.ts` — add `badTaskIdAt`, `invalidTaskIdText`, `unknownTaskIdText`, `sessionTasksText`, `uniqueIds` (import `isTaskId` from `../core/ids.js`).
  - `src/service/delegation-service.ts` — add `missing` and `sessionTaskIds` next to `list`/`listLiveSession` (~line 951-966).
  - `test/service/status-text.test.ts`
  - `test/service/delegation-service.test.ts`
  - Not touched: `src/core/ids.ts`, `test/core/ids.test.ts`.
- **Approach:**
  - `badTaskIdAt` returns `name[i]` for the first value that is not a string or fails `isTaskId`, and `undefined` when every value passes; it never returns or formats the value.
  - The text builders follow KTD4 exactly; `sessionTasksText` shows at most 20 ids then `, and N more`.
  - `missing` and `sessionTaskIds` follow KTD4; neither marks anything collected and neither calls `sweep` (they read the index only).
- **Patterns to follow:** `isTaskId` in `src/core/ids.ts`; `describeDiscardReply` and `formatStatusLine` in `status-text.ts` for wording style; the `collect` tests in `test/service/delegation-service.test.ts` (the `service(...)`, `manualPort`, `until` helpers at lines 1-30) for service setup.
- **Test scenarios:**
  - Covers AE6. `badTaskIdAt('tasks', ['Status: timeout ...'.repeat(10)])` is `'tasks[0]'`, and `invalidTaskIdText('tasks[0]', [...])` contains no part of the input.
  - A list with a good id then a bad one gives `tasks[1]`; non-strings (`42`, `null`) are bad; `[]` returns `undefined` (the empty-list error stays in the front ends).
  - `uniqueIds(['sz-aaaaaa', 'sz-bbbbbb', 'sz-aaaaaa'])` is `['sz-aaaaaa', 'sz-bbbbbb']`.
  - `sessionTasksText` with 25 ids shows the first 20 and `, and 5 more`; with 3 ids shows all three; with `[]` says `this session has no tasks`; `invalidTaskIdText(position)` with no ids has no second line.
  - Service: `missing(['sz-aaaaaa', realId])` returns `['sz-aaaaaa']`; a task created with parent session `'B'` is not reported missing; `missing` does not change `store.isCollected` of a settled, uncollected task (check before and after).
  - Service: `sessionTaskIds('A')` returns that session's ids newest first (create two tasks with `createdAt` apart) and excludes session `'B'`'s.
- **Verification:** No helper returns input text in its message, and `missing` has no side effect.

### U3. A dedicated `any` wait in the service

- **Goal:** Return the first collectable results without marking the tasks that did not settle, and without ever hanging.
- **Requirements:** R3, R4, R6, R7; KTD1, KTD2.
- **Dependencies:** U1.
- **Files:**
  - `src/service/delegation-service.ts` — add `waitAny` after `waitFor` (~line 870) and export its reply type next to `CollectReply`.
  - `test/service/delegation-service.test.ts`
- **Approach:**
  - Implement exactly the five steps of KTD1. Reuse `collect` for both reads so formatting and marking are those of `waitFor`; use `this.registry.get(id)` and `live.settledResult === undefined` to decide liveness, as `waitFor` and `cancelSession` do; reuse `untilPromise`.
  - The `until` signal ends the race and falls through to the final read, which returns the current statuses (plus any result that happened to land), cancelling nothing.
  - Do not add a timer or a timeout parameter.
- **Patterns to follow:** `waitFor`, `collect` and `cancelSession` in `src/service/delegation-service.ts`; the `waitFor` tests at `test/service/delegation-service.test.ts:36-75` (`manualPort`, `started[i].emit({ kind: 'prompt_sent' })`, `started[i].settle(...)`, `until`); the other-process and abandoned setups at `:248-281`.
- **Test scenarios:**
  - Covers AE1. Three live tasks, one settles; `waitAny` returns its result and the other two as `running`, and a later `collect` of each of the other two is still uncollected.
  - Covers AE2. Two settled uncollected results and one live task; both results return at once (the call resolves without any further settle).
  - Covers AE3. Three tasks collected earlier: `idle: true` at once, replies of kind `delivered`, nothing marked.
  - Two tasks settle in the same tick; both results return.
  - A task of another process and an abandoned one are never waited on; with only those, `idle: true` at once.
  - A repeated id appears once in `replies`.
  - The `until` signal ends the wait with `running` statuses, marks no turn, and cancels no task.
  - Covers AE4. After a loser settles later, `collect` returns its result once, and a second `collect` with `onlyNew` answers `delivered`.
  - Notice interaction: after `svc.notice(id, 'completed', 'A', 'subzero_await')` on a settled task, `store.isCollected(id, 1)` is still `false`, and `collect(id)` then returns the result and marks it. (This pins the verified fact in Evidence; it is not an open point.)
- **Verification:** No task is marked collected unless its result was returned, and no input can make the call wait with nothing to wait on.

### U4. pi tools: `wait_for` and id checks

- **Goal:** Give pi's await the `wait_for` option and make every pi tool that takes an id check it first.
- **Requirements:** R1, R2, R5, R6, R8, R9, R10, R11, R12, R13; KTD3, KTD4, KTD5, KTD6, KTD7.
- **Dependencies:** U2, U3.
- **Files:**
  - `src/pi-parent/extension.ts` — `subzero_await` (lines ~258-301), `subzero_continue` (~302-342), `subzero_tasks` (~343-353), `subzero_cancel` (~354-376, the throw at ~367), `subzero_discard` (~377-388).
  - `test/pi-parent/extension.test.ts` — the schema test at lines ~58-65 and new tests beside the typed-message tests at ~455-530 (they use the `session()`, `run`, `idOf`, `textOf`, `completions`, `STEER` helpers at ~395-421).
  - `test/pi-parent/lifecycle.test.ts` — beside the abort test at ~185-203.
- **Approach:**
  - `subzero_await` parameters: `tasks: Type.Array(Type.String())` and `wait_for: Type.Optional(Type.String({ enum: ['all', 'any'], description: ... }))` (not a union of literals, per KTD3; if `validateToolArguments` does not reject `'sometimes'` with this form, stop and report, per the stop condition). The tool description names both modes: `all` (the default) waits until every named task has a result; `any` returns at the first result and reports the rest by status line and later by completion notice; a message the user types ends either wait. It still gives no timeout.
  - In `execute`, in this order and before `signal` is read, `awaiting` is set or `startWait()` is called: reject a `wait_for` that is not `undefined`, `'all'` or `'any'`; keep the empty-list error; `uniqueIds`; `badTaskIdAt('tasks', ids)`; `await svc.missing(ids)` (position `tasks[<index of the first missing id in the original list>]`). A failure throws `new Error(invalidTaskIdText(...))` or `unknownTaskIdText(...)` with `await svc.sessionTaskIds(sessionId)` as the second argument (the existing `respond` turns a throw into `isError: true`).
  - The `any` branch calls `svc.waitAny(ids, { until: typing.until })`, builds the text of KTD6 from `describe` of each reply, appends `TYPED_NOTE` and the `notifyWhenSettled` calls when `typing.ended()` (as `all` does), and also calls `notifyWhenSettled` for each pending reply after a normal `any` return (KTD5). `awaiting` bookkeeping and the `finally` block are shared with `all`, so an `any` call is waited for by `deliveredByAwait` the same way.
  - `subzero_tasks`: if `args.task` is `undefined` or `''`, list as now; otherwise shape check, `missing`, then `describe(await svc.collect(task))`.
  - `subzero_continue`: shape check and `missing` for `args.task` first, before `parsePriority`, before any abort listener, before `svc.continue`.
  - `subzero_discard`: shape check and `missing` for `args.task` before `svc.discard`; the service's own `refuse` messages stay for the cases it still handles (another conversation's task, no worktree, running).
  - `subzero_cancel`: replace the throw with `invalidTaskIdText('task')` (no list, KTD7); nothing else changes.
- **Patterns to follow:** the typed-message await tests and `session()` helper in `test/pi-parent/extension.test.ts`; the `validateToolArguments` usage at lines ~58-65 and ~327-337; the abort test in `test/pi-parent/lifecycle.test.ts:185-203`.
- **Test scenarios:**
  - Schema test (update line 59): `Object.keys(awaitTool.parameters.properties)` is `['tasks', 'wait_for']`, the description names `all` and `any` and has no `timeout`; `validateAwait({ tasks: [...] })` and `validateAwait({ tasks: [...], wait_for: 'any' })` pass, `validateAwait({ tasks: [...], timeout_s: 0 })` still passes, `validateAwait({ tasks: [...], wait_for: 'sometimes' })` throws, and calling `execute` directly with `wait_for: 'sometimes'` returns `isError: true` and waits for nothing.
  - Covers AE1. `any` over three running tasks, one settled: the first line matches `/^any: 1 of 3 named tasks have a result; 2 still running and will report by completion notice/`, one result block, two running status lines, and the other two are not cancelled.
  - Covers AE2. Two settled uncollected tasks and one running task: both results and the summary `2 of 3`.
  - Covers AE3. All tasks collected earlier: the reply starts with the `note: no named task can produce a new result` line, returns at once, and is not an error.
  - Covers AE10. `wait_for: 'all'` and no `wait_for` both stay pending until every task settles (reuse the shape of the test at ~521).
  - Covers AE5. A typed message (`fake.emit('input', STEER)`) ends an `any` wait with running status lines and the typed note, cancels nothing (`runs.map((r) => r.cancelled)` all `false`), and each left-running task later yields exactly one completion notice. In `lifecycle.test.ts`, aborting the call's signal during an `any` wait stops the session's tasks and the call returns, as the existing `all` test does.
  - Covers AE4. A loser that settles after an `any` return sends exactly one completion notice naming it (`completions(fake)`), and a later `subzero_await` of it returns its result once and sends no second notice.
  - Covers AE6, AE7. `subzero_await` with `['Status: timeout ...']` alone, and with `[realId, 'garbage']`, returns `isError: true`, contains `invalid task id at tasks[0]` (resp. `tasks[1]`), contains none of the sent text, lists the session's real ids, and leaves the real task running and uncollected (assert with `svc.store.isCollected` or a later await).
  - Covers AE8. `subzero_await` of `sz-aaaaaa` returns `unknown task id at tasks[0]` and the list; a task created under another session id (create it through the service with that parent session id) is still returned by `subzero_await`.
  - `subzero_continue`, `subzero_discard` and `subzero_tasks` reject the same malformed and unknown ids before acting (assert no new turn, no discard, no `collect` marking); `subzero_tasks` with `task: ''` still lists.
  - `subzero_cancel` with `''`, `null`, `'x'` returns the new wording without the value and without a list; its existing assertions at ~327-337 still pass.
  - A list longer than 20 session tasks shows `, and N more` through the tool (one test is enough; the formatting is unit-tested in U2).
- **Verification:** Every pi id-taking tool checks its ids first, `all` is unchanged, and no error contains an input value.

### U5. Claude Code tools: id checks

- **Goal:** Make Claude Code's `await` and `continue` check ids as pi does, and bring the existing messages to the shared wording.
- **Requirements:** R9, R10, R11, R13; KTD4, KTD7.
- **Dependencies:** U2.
- **Files:**
  - `src/mcp/server.ts` — `argumentError` cancel branch (lines ~157-164), the `tasks` handler (~378-396, the message at ~381), the `await` handler (~398-435), the `continue` handler (~437-495, the message at ~440).
  - `test/mcp/server.test.ts` — beside the cancel validation tests at ~91-107 (helpers `connectManual`, `h.call`, `h.textOf`, `h.idIn`).
- **Approach:**
  - `await`: right after the existing empty-list check, and before `onAbort` is registered or `watchTyping` runs: `uniqueIds`, `badTaskIdAt('tasks', ids)`, `await service.missing(ids)`; on failure return `text(..., true)` with `invalidTaskIdText` or `unknownTaskIdText`, whose second argument is `currentSession === undefined ? undefined : await service.sessionTaskIds(currentSession)`. Because `args.tasks` is already known to be an array of strings by `argumentError`, `badTaskIdAt` only has to catch shape. Replace `ids` by the unique list for the wait. Keep `seconds`, the cap and everything after unchanged.
  - `continue`: replace the `"${task ?? ''}" is not a task id` message at ~440 with `invalidTaskIdText('task', ...)` (same session-list rule), then after the message and priority checks and before `service.start()`'s wait setup, `await service.missing([task])` and return `unknownTaskIdText('task', ...)` when it is missing. No abort listener or watch exists yet at that point.
  - `tasks` (~381): replace the message with `invalidTaskIdText('task')`. `cancel` (`argumentError`, ~161-163): replace the message with `invalidTaskIdText('task') + '; omit task to cancel the session'`. Neither gets a list or an existence check, and the `tasks` handler's `no such task` reply for an unknown id stays (KTD7).
  - `await` gets no `wait_for`; the schema, `MAX_AWAIT_SECONDS` and the 30-second default are untouched.
- **Patterns to follow:** the `cancel` validation in `argumentError`; `rejects invalid cancel task ids before synchronizing the session` at `test/mcp/server.test.ts:91-107`.
- **Test scenarios:**
  - Covers AE9. `await` with `['sz-aaaaaa']` and with `[realId, 'garbage']` returns `isError: true` with `invalid`/`unknown task id at tasks[...]`, none of the sent text, and (with a session id) the session's real ids; the real task is not waited on and stays uncollected. `continue` with a malformed and with an unknown id returns the same errors and sends no message (no new turn, `h.started` length unchanged).
  - A repeated id in `await` waits once.
  - With no session id (`connectManual` without one, or the unknown-session case) the error has no second line.
  - `tasks` and `cancel` with `'not-an-id'` give the new wording and none of the value; the existing cancel tests (which match `/valid task id/i`) still pass; `tasks` with an unknown well-formed id still returns the `no such task` text.
  - Claude Code's `await` tests with a short `timeout_s` pass unchanged.
- **Verification:** Claude Code treats a bad id as pi does, and nothing about its wait bounds changed.

## Verification Contract

| Check | Command | Applies to |
|---|---|---|
| Types | `npm run typecheck` | U2, U3, U4, U5 |
| Core, service and pi tests | `npx vitest run test/core test/service test/pi-parent` | U2, U3, U4 |
| Claude Code tests | `npx vitest run test/mcp` | U5 |
| Docs tests | `npx vitest run test/release` | U1 |
| Full suite | `npm test` | all |
| Design check | `sigilc check` for the workspace in `.sigil/config.json` (it includes `design/**/*.sigil`), run through the `sigil:sigil-compute-design` skill after U1; then the `sigil:sigil-compute-align` skill for PiExtension, DelegationService and ClaudeMcpServer after U5 | U1 to U5 |

## Definition of Done

- R1 to R14 hold, and AE1 to AE10 are covered by passing tests.
- `npm run typecheck` and `npm test` pass.
- No id error contains a value the caller sent, and no id-taking tool waits or acts before its ids pass.
- Decision 70 (or the next free number, per U1), the three design files, `docs/design.md` (including the corrected line ~675), `README.md` and the changelog agree with the code, and the decision states that `notice` does not mark a turn collected, so an await after a notice returns the result once.
- `src/core/ids.ts` and `design/task-core.sigil` are unchanged.
- No abandoned-attempt code is left in the diff.

## Sources

- `src/pi-parent/extension.ts` — the await (`:258-301`), continue (`:302-342`), tasks (`:343-353`), cancel (`:354-376`) and discard (`:377-388`) tools; `notifyWhenSettled` (`:82`); `deliveredByAwait` (`:76`); `awaiting` (`:74`).
- `src/service/delegation-service.ts` — `collect` (`:803`, the `onlyNew` and `mark` options), `waitFor` (`:856`), `markDelivered` (`:586`), `notice` (`:1022`), `list`/`listLiveSession` (`:951-966`), `store` getter (`:365`).
- `src/service/status-text.ts` — `completionNotice` (`:222`), `describeTaskReply`, `pendingOf` (`:11`).
- `src/store/task-store.ts` — `readLatest` (`:559`), `list` (`:712`), `isCollected` (`:449`).
- `src/core/ids.ts` — `isTaskId`; `design/task-core.sigil:24` — the id shape.
- `src/mcp/server.ts` — `argumentError` (`:157`), the `tasks`, `await`, `continue` and `cancel` handlers (`:378-510`).
- `docs/decisions.md` decisions 38, 57, 66, 67 and 68; `docs/plans/2026-12-04-1256-feat-pi-await-wait-and-queued-status-plan.md`.
- The `q-fleet-egg` swarm runs on commit `e1a5ddc` that showed the 37-minute block and the 269-call loop.
