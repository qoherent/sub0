---
title: Branch-Based Fresh-Context Worktrees - Plan
type: feat
date: 2026-12-04
deepened: 2026-12-04
topic: branch-based-fresh-context-worktrees
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Branch-Based Fresh-Context Worktrees - Plan

## Goal Capsule

- **Objective:** A coordinator can start a child with a fresh context on top of an existing, unverified task branch, without merging that branch into `main` and without writing git instructions into the brief.
- **Means:** An optional `base` on `subagent` (pi) and `delegate` (Claude Code) that sets the commit a worktree task starts from (KTD1 to KTD3).
- **Product authority:** This Product Contract amends decision 64's "cut from the project root's HEAD" in `design/workspace.sigil` and `docs/decisions.md`; it becomes decision 69. Decisions 64 (capture, removal, discard) and 66 (settle event) otherwise stand.
- **Execution profile:** One change set in five units, checked against HEAD `e1a5ddc`. Contracts lead (U1), then the workspace and task core (U2), the service (U3), the two front ends (U4), and the discard counts (U5). Run the units in that order: U3 and U5 both edit `src/service/delegation-service.ts` and `test/service/workspace.test.ts`.
- **Who finishes:** Implementation and local verification belong to the executor.
- **Stop conditions:** Stop if the first U2 test (a base commit whose branch another worktree has checked out) fails, because KTD2 rests on `git worktree add -b <new branch> <path> <commit>` never being blocked by another worktree's branch. Stop if a change would make a task with no base start from anything but the project root's HEAD, or would change what `discard` refuses.
- **Open blockers:** None. The earlier worry that the settle event copies worktree facts in a way an added field would break is closed: `src/pi-parent/settle-event.ts:41` copies `result.workspace` whole, so a `base` field is additive with no source change.

## Product Contract

### Summary

A delegate call can name a `base`: the id of an earlier task, or any git ref or commit. The child's worktree is cut from that commit, so the child sees the earlier work and nothing else about that task's context. The base is resolved once, when the call is made, and a task that waits in the queue or is continued later still starts from that commit. Calls that name a base that is still being written, or that is incomplete, are refused.

### Problem Frame

In a live swarm (`q-fleet-egg`) a builder overflowed its context at 261K to 320K tokens. A Critic round and a second leaf that builds on the first leaf had the same need: a new child with a fresh context on top of an unverified task branch such as `subzero/sz-7jdvdw`. Today every worktree is cut from the project root's HEAD, and `subzero_continue` always resumes the old session context. The coordinator could only merge the unverified branch into `main` or write brittle `git merge --no-ff` steps into the brief.

### Key Decisions

- **`base` is a task id or any ref.** A well-formed task id is a shortcut for `subzero/<id>`; anything else is a git ref in the project root. (session-settled: user-directed — chosen over task id only and over refs only: swarms need same-session stacking, and also continuation across a restart or from a feature branch.) Governs R1, R2.
- **No new tool for a fresh context.** `subagent` with `base` is the whole surface. (session-settled: user-directed — chosen over a `fresh` flag on `subzero_continue`: a second way to do one thing, with a rule needed for what "the same agent" means after the agent file changes.) Governs R1, R3, R8.
- **A running or queued base is refused.** (session-settled: user-directed — chosen over allowing it with a notice: a running task's branch holds only its last commit, so the base would be quietly stale.) Governs R5.
- **A base with an incomplete capture is refused.** (session-settled: user-directed — chosen over allowing it with a notice and over ignoring it: a child on a base with missing work is hard for the coordinator to notice.) Governs R6.
- **The running check is by branch name only.** (session-settled: user-approved — chosen over comparing commits: a builder that just started has its start commit as its tip, which is often the same commit as `main`, so a commit check would refuse `base: "main"`.) Governs R5.
- **A task id is not limited to the calling session.** (session-settled: user-approved — chosen over same-session only: it lets a restarted session continue the work of its predecessor.) Governs R2.
- **Discard keeps its rule and adds counts.** (session-settled: user-directed — chosen over treating the base's commits as owned by the base: that could delete work nobody else holds once the base branch is discarded.) Governs R13.

### Requirements

**Starting from a base**

- R1. `subagent` and `delegate` accept an optional `base`, and the worktree of the task starts from the commit it names instead of the project root's HEAD.
- R2. A well-formed task id names the branch `subzero/<id>` of any task in the store; any other value is resolved as a git ref or commit in the project root.
- R3. `base` implies a worktree; `base` with `worktree: false` (pi) or `workspace: shared` (Claude Code) is refused, and an agent whose default is shared runs in a worktree with a notice that says so.
- R4. The base is resolved to a commit once, when the call is made, and the task starts from that commit even if the ref has moved by the time the child starts, or the task is continued later.

**Refusals, all before any task is made**

- R5. A base naming a task whose latest turn is queued or running, or the branch `subzero/<id>` of such a task, is refused and names the task. A raw commit id is not checked.
- R6. A base naming a task, or its branch, whose work was not fully recorded is refused, with the advice to continue that task or discard it. Not fully recorded means: the last result carries a capture note, the last result carries no worktree facts (a forced cancel), or the latest turn has no result because its owner process died (an abandoned task).
- R7. A task whose worktree was removed because nothing changed or never made one, a discarded task, a task that has no worktree, an unknown task id, and a value that names no commit each get a plain refusal of their own. No refusal repeats a value that is not a well-formed task id.

**What the child and the parent are told**

- R8. The brief of a task with a base gains one line, `Workspace starts from <ref> at commit <short-sha>`, kept in the stored brief so a restarted or continued task still has it. `<ref>` is the task branch, or the short name of the branch, tag or remote ref git reports for the value; for a commit id or any other expression the line reads `Workspace starts from commit <short-sha>`.
- R9. The reply notice of a task with a base says which ref and commit it starts from, in place of "the HEAD of the project root".
- R10. The worktree facts of the result and the worktree line of the status text and listing name the base ref next to the start commit.

**Continuation and cleanup**

- R11. A task with a base that is continued after its worktree was removed, or whose branch is gone, is created again from the base commit and never from the project root's HEAD.
- R12. A task whose branch adds nothing to its base is removed at settle like any unchanged task, and the base task's branch is left alone.
- R13. When a task with a base has a start commit that is not reachable from the project root's HEAD, the refusal of `discard` reports the commits new since the start and the commits inherited from the base separately. The refusal rule and `force` do not change.

### Acceptance Examples

- AE1. **Covers R1, R2, R8.** A coordinator calls `subagent` with `base: "sz-7jdvdw"` for a settled task that committed work; the new child's worktree contains that work, and its brief ends with a line naming `subzero/sz-7jdvdw` and the short commit.
- AE2. **Covers R3.** `base` with `worktree: false` is refused with no task made; `base` with an agent whose default is shared starts a worktree task and says so in the notice.
- AE3. **Covers R4.** A task with `base: "feature/x"` waits in the queue while `feature/x` gains a commit; the child starts from the commit `feature/x` had when the call was made.
- AE4. **Covers R5.** While `sz-7jdvdw` runs, `base: "sz-7jdvdw"` and `base: "subzero/sz-7jdvdw"` are refused naming the task, and `base: "main"` is accepted even if a builder has just started from the same commit.
- AE5. **Covers R6.** A settled task ended with the note "could not commit the changes of the worktree"; `base` naming it is refused with the advice to continue or discard it. A task ended by a forced cancel, and an abandoned task, are refused the same way.
- AE6. **Covers R7.** `base` naming a task that made no changes is refused with "made no changes, so it has no branch; omit base", and a refusal for a garbled value does not contain that value.
- AE7. **Covers R11.** A stacked task that changed nothing is continued after its worktree was removed; the new worktree starts at the base commit, not at `main`.
- AE8. **Covers R12.** A stacked task that adds no commit leaves no worktree and no branch after it settles, and its base task's branch is intact.
- AE9. **Covers R13.** Discarding a stacked task whose branch holds 2 new and 3 inherited commits is refused with a message that gives both counts, and `force` still discards it.

### Scope Boundaries

- Plan B (`docs/plans/2026-12-04-1729-feat-pi-await-any-and-task-id-hardening-plan.md`) and Plan C (`docs/plans/2026-12-04-1730-feat-require-agent-guard-and-active-task-dedup-plan.md`) are separate plans and are out of scope here.
- Parked area D, setting up untracked files such as `.venv` and `node_modules` in a worktree, is out of scope.
- Parked area E, process-group leaks after a normal settle, is out of scope; the driver already kills the group at the end of a run.
- No new tool and no `fresh` option on `subzero_continue`; the old session context is only ever resumed by continuing the same task.
- The command line (`src/cli/cli.ts`, the `delegate` call at line 361) gets no `base` option; R1 names the two parent tools only.
- Subzero still never merges, rebases or pushes; a base is only a place to start from.
- Closing the commit-id backdoor of R5 is out of scope; it is documented, not prevented.

### How This Work Fits Together

<!-- ce-section: work-relationships -->

This plan covers branch-based worktrees. The breakdown below is the current understanding, not a committed roadmap.

- Plan B, await `any` and task-id hardening, can proceed independently of this plan.
- Plan C, the `require_agent` guard and duplicate suppression, depends on this plan: its duplicate match includes the resolved base commit, and both edit `DelegationService.delegate()` and the `Delegation` type.
- Parked area D, worktree setup for untracked files, still to decide; it would extend the worktree preparation this plan changes.

## Planning Contract

### Key Technical Decisions

- KTD1. **Resolve in the service, before any task exists.** `DelegationService.delegate()` (`src/service/delegation-service.ts:490`) resolves `base` through a new `Worktrees.resolveBase(value)` and reads the base task's record from the store for the checks of R5 to R7. A refusal throws `BaseRefusedError` (KTD9) like the unknown-agent and tier errors, so no task is made. The call sits after `chooseAgent` and before `core.start`. Serves R4, R5, R6, R7.
- KTD2. **Cut by commit, never by name.** `PrepareOptions` (`src/workspace/worktree.ts:31`) gains `base?: string` (a commit). `Worktrees.prepare()` reads `root.head` at three places and all three become `options.base ?? root.head`: the initial `startCommit` at line 110 (which keeps its `options.startCommit ??` first), the `worktree add -b <branch> <wt> <commit>` call at line 133, and the `startCommit = root.head` reset at line 136. A branch that is checked out in another worktree is never an obstacle, because the new task gets its own new branch. `capture()` is unchanged, since `startCommit` already equals the base, which also gives R12. Serves R1, R11, R12.
- KTD3. **The base lives in the task record and survives every workspace write that a later turn reads.** `WorkspaceRecord` (`src/core/types.ts:115`) gains `base?: { ref: string; commit: string }`, written when the task is created. `TaskRequest` gains the same optional `base`; `TaskCore.start` (`src/core/task-core.ts:711`) writes it into the record it creates (line 727) and into the `Task` it builds (line 744). `startInWorkspace` (line 213) passes `base?.commit` to `prepare` on every turn, also when a `startCommit` is recorded. The two `recordWorkspace` writes that replace the whole record, after `prepare` (line 243) and in `captureWorkspace` for a removal (line 405), copy `base` from the current record. Without that, the first of those writes would drop it and R11 would silently fall back to HEAD. The third replacing write, the discard write in `DelegationService.discard` (`delegation-service.ts:1014`), deliberately drops `base`: a discarded task takes no more turns. Serves R4, R10, R11.
- KTD4. **Name-based running check, read from the store.** After `store.sweep()`, a base task is refused as unfinished when `store.readTask(id).status === 'running'`, which is the same test `discard` uses (`delegation-service.ts:1009`) and covers a queued turn, a turn reopened by a continue, and a turn owned by another live process. For a ref, the check applies when `git rev-parse --symbolic-full-name <ref>` gives `refs/heads/subzero/<id>` with `<id>` a well-formed task id of a task in the store. A raw commit id has no symbolic name and is not compared; the docs say so. Serves R5.
- KTD5. **Incomplete means no result, no facts, or a note.** After the running check, a base task with a worktree is refused as not fully recorded when `record.status === 'abandoned'` (no result, owner died), or its latest `record.result` has no `workspace` facts (a forced cancel ends a run with no capture, `task-core.ts:398`), or `record.result.workspace.note` is set. A ref that is not a task branch cannot be checked and is not refused. Serves R6.
- KTD6. **The brief line is rendered once, stored, and last.** `renderBrief` (`delegation-service.ts:206`) takes an optional `base` and appends a `## Workspace` section with the single line of R8 after every other section, including the reply size, so AE1's "ends with" holds on both front ends. It is built after resolution, so it sits in the frozen `task.json` brief and a restarted task keeps it. The display `<ref>` is chosen by `resolveBase` (KTD10), never taken raw from the caller. Serves R8.
- KTD7. **Errors name the field, not an unchecked value.** Refusals say "base" and, for tasks, a task id that is well formed (a passed id, or one read from a `subzero/<id>` branch name git confirmed). They never contain any other string the caller sent. Serves R7.
- KTD8. **Discard counts come from the record, and only for a task with a base.** `DelegationService.discard` passes the task's recorded `startCommit` to `Worktrees.discard` only when the record holds a `base`, so a task with no base never gets the split text even when its start commit has become unreachable from HEAD (the root moved to another branch). `Worktrees.discard` counts `startCommit..branch` as new and `HEAD..startCommit` as inherited, and puts both in the refusal text only when the start commit is not reachable from HEAD. Serves R13.
- KTD9. **One refusal class.** `BaseRefusedError` (`code = 'base_refused'`) is exported from `delegation-service.ts` next to `EmptyBriefError`. `toolError` in `src/mcp/server.ts:143` returns its message as plain `isError` text, like `UnknownAgentError` and `EmptyBriefError`, so it gets neither the `subzero failed:` prefix nor the pass-back advice. pi's `respond` already returns any error message as `isError` text. Serves R3, R5, R6, R7.
- KTD10. **`resolveBase` guards before git and returns a display label.** `Worktrees.resolveBase(value)` returns `{ commit, ref, taskId? }` or `undefined` when the value names no commit. It refuses without calling git a value that is empty, longer than 256 characters, starts with `-`, or holds a control character, so no value is read as a flag and no version-dependent `--end-of-options` is needed. It runs `git rev-parse --verify <value>^{commit}` and `git rev-parse --symbolic-full-name <value>` in the project root through the existing `git()` helper after `locate(false)`, so a non-git root gives the usual `WorkspaceError`. `ref` is the short name when the full name starts with `refs/heads/`, `refs/tags/` or `refs/remotes/`, the full name for any other ref, and the 7-character commit when git reports no name. `taskId` is set when the full name is `refs/heads/subzero/<id>` with a well-formed id. Serves R2, R7, R8.
- KTD11. **Check order of a base, most specific message first.** For a well-formed task id: no record, no worktree (`workspace.kind !== 'worktree'`), discarded, unfinished (KTD4), never made a worktree or removed because nothing changed, not fully recorded (KTD5), then resolve `refs/heads/subzero/<id>` and refuse "branch is gone" when it names no commit. For any other value: resolve it; when `taskId` is set and the store holds that task, apply the same checks from "no worktree" on; otherwise accept it. The running check comes before the removed check because a continued task keeps `removed: true` until its next worktree is prepared. Serves R5, R6, R7.

### High-Level Technical Design

> This illustrates the intended approach and is directional guidance for review, not implementation specification.

Where the base lives, from the call to every later turn:

| Stage | Where | What it holds |
|---|---|---|
| Call | `Delegation.base` (the caller's string) | The value, only until resolved |
| Resolve | `Worktrees.resolveBase`, then the service checks | `{ commit, ref }` |
| Create | `TaskRequest.base` → `task.json` `workspace.base`; brief `## Workspace` line | `{ ref, commit }`, stored once |
| Each turn | `startInWorkspace` → `prepare({ startCommit?, base })` | `base.commit` cuts the branch when none exists |
| Settle | `captureWorkspace` → `WorkspaceFacts.base` (the ref) and the carried record | Result, event and status name the ref |

Service check of a `base` value (KTD11). Every refusal throws `BaseRefusedError` with its own text from the U3 table:

```text
well-formed task id:
  store checks ─▶ resolve refs/heads/subzero/<id> ─▶ accept
  (no record ▶ no worktree ▶ discarded ▶ running/queued ▶ never made or removed
   ▶ abandoned, no facts, or note)         └─ no commit ─▶ refuse "branch is gone"

any other value:
  guards ─▶ resolveBase ─ no commit ─▶ refuse "names no commit"
                │
                └─ taskId set and that task in the store? ─ no ─▶ accept (plain ref or raw commit)
                                                           └ yes ─▶ the same store checks, from "no worktree" on, then accept
```

### Risks

- A commit id of a running task's tip passes the check of R5 and gives a base that lacks that task's uncommitted work. This is accepted and documented (KTD4).
- The base commit is stored in the task record, but if the only branch holding it is discarded and git later collects the commit, a later creation of the worktree fails with the usual `could not create the worktree` error and leaves nothing behind. The docs say a stacked task needs its base commit to exist.
- A ref value that git resolves in a way the caller did not expect (a tag and a branch of the same name) is cut from what `git rev-parse` returns; the brief and the notice name the commit, so the coordinator can see it. The task-id form uses the full `refs/heads/subzero/<id>` name and has no such ambiguity.
- `base` with a non-git project root fails in `locate(false)` before any task is made, with the existing `the project root is not inside a git repository` message.

## Implementation Units

### U1. Contracts, decision and docs

- **Goal:** State the `base` behavior in the contracts and the decision log before any code changes.
- **Requirements:** The behavior of R1 to R13.
- **Dependencies:** None.
- **Files:**
  - `design/workspace.sigil` (`state`, lines 18-31: "cut from the head of the project root" at lines 20-21 gains "or from its base, a commit the caller named", the start commit "recorded once" stays; `logic`, lines 36-42: Prepare takes an optional base and a worktree created again after removal is cut from it, not from the head; `logic` Discard, lines 51-55: add the new and inherited counts to the unmerged refusal; `cases`: the stacked cases of AE7 to AE9)
  - `design/delegation-service.sigil` (`state`, lines 49-54: a delegation holds an optional *base*; a delegate flow paragraph for resolving and refusing it, placed with the other delegate flows; `constraints`, lines 448-460: a base refusal makes no task or task record, and the discard constraint gains the counts; `interface`, lines 733-739: the reply for a base task names its ref and commit)
  - `design/task-core.sigil` (lines 72-79: the workspace facts also name the base ref; lines 97-104: the task request and record also hold the base; `interface`, lines 368-381: the port is asked to prepare from the base)
  - `design/task-store.sigil` (lines 34-40: the workspace record also holds the base)
  - `design/pi-extension.sigil` (lines 164-166: the subagent tool describes `base`; lines 472-477: map `base` to the delegation and refuse it with `worktree: false`; line 486: the event's workspace facts include the base)
  - `design/claude-mcp-server.sigil` (lines 525-527: the delegate tool accepts an optional `base` and refuses it with `workspace: shared`; a refusal from the service is returned as an error without the pass-back advice)
  - `docs/decisions.md` (decision 69 after decision 68 at line 614, with a `Plan:` link as decision 68 has)
  - `docs/configuration.md` (the Worktrees section, lines 224-279: add a `**Starting from a base.**` paragraph and edit the "cuts a worktree from the project root's `HEAD`" and "A later `continue` cuts a fresh worktree from the then-current `HEAD`" sentences; the settle-event table row for `workspace` at line 814 gains "the base ref")
  - `README.md` (lines 39-41, the worktree paragraph: one clause that `base` starts a worktree from a task or ref)
  - `CHANGELOG.md` (one entry under `## Unreleased (v0.2)`, after the `subzero_await` entry)
- **Approach:**
  - Write decision 69 in the style of decision 64: where, what, and why, citing the rejected alternative of each Key Decision above, including the documented commit-id backdoor and the stale-after-gc risk. Name it as the amendment of decision 64's "cut from the project root's HEAD" and "a fresh one from HEAD when the branch is gone".
  - Change the sentences that say a worktree is cut from the project root's HEAD to say "or from the base". Keep the discard rule text as it is and add the counts.
  - Keep these `test/release/configuration-doc.test.ts` pins true when editing the Worktrees section (lines 492-517): "does not see the root's uncommitted edits", "A task that changed nothing .* removed at once", "A crash, an abandoned task or a forced shutdown commits nothing", "never falls back to the shared root", "A squash or rebase merge is not seen as merged", and the `workspace: "worktree"` ask sentence. Keep README's `worktree[^.]*fork[^.]*(stay|stays) on Claude` and `/subzero discard <id>` matches (`test/release/docs.test.ts:97-110`).
- **Patterns to follow:** decision 64 (`docs/decisions.md:517`) and decision 68 (line 614); the optional-timeout changelog entry; how `docs/plans/2026-12-04-1256-feat-pi-await-wait-and-queued-status-plan.md` U1 edits the same design files.
- **Test scenarios:** Test expectation: none -- documentation only. `test/release/docs.test.ts` and `test/release/configuration-doc.test.ts` pin some wording, so they run with the rest of the suite.
- **Verification:** The design files, the docs and decision 69 agree with R1 to R13 and none still says every worktree starts at HEAD. Run `npx vitest run test/release`.

### U2. Workspace and task core carry a base

- **Goal:** Cut a worktree from a commit and keep that commit through every later turn.
- **Requirements:** R1, R4, R10, R11, R12; KTD2, KTD3, KTD10.
- **Dependencies:** U1.
- **Execution note:** Test-first. The first test written is the checked-out-base case that the stop condition names.
- **Files:**
  - `src/workspace/worktree.ts` (new public `resolveBase` and `ResolvedBase`; `PrepareOptions.base` at line 31; the three `root.head` reads of `prepare` at lines 110, 133 and 136)
  - `src/core/types.ts` (`WorkspaceFacts.base?: string`, the ref, at line 93; `WorkspaceRecord.base?: { ref: string; commit: string }` at line 115; the `WorkspacePort.prepare` options at line 212 gain `base?: string`)
  - `src/core/task-core.ts` (`TaskRequest` gains `base?: { ref: string; commit: string }` near line 45; `TaskCore.start` lines 727 and 744; `startInWorkspace` lines 227-244; `captureWorkspace` lines 405-416, the facts take `base` from the task record)
  - `src/store/task-store.ts` (no logic change: `createTaskRecord` line 302 and `writeWorkspace` line 465 write the record whole; only the comment of `writeWorkspace` at line 208 gains "and its base")
  - `test/workspace/worktree.test.ts` (uses `makeRepo`, `git` and `commitAll` of `test/workspace/helpers.ts`)
  - `test/core/task-core.test.ts` (`fakeWorkspace` at line 649 records the options `prepare` gets, so it can assert `base`; the `TaskCore workspace` describe at line 690; the removed-then-continued test at line 883)
  - `test/store/task-store.test.ts`
- **Approach:**
  - `resolveBase` follows KTD10. It does not read the project root's HEAD, so it needs only `locate(false)`.
  - `prepare` takes `options.base ?? root.head` at the three reads (KTD2). A reused worktree and a worktree re-added on its existing branch are unchanged.
  - `TaskCore.start` accepts the base with the workspace; the record written at creation and the `Task` built from it include `base`; the two later `recordWorkspace` writes copy `base` from the current record (KTD3). `startInWorkspace` passes `base: record.base?.commit` whether or not `record.startCommit` is set.
  - `captureWorkspace` builds `WorkspaceFacts` with `base: record.base.ref` when the record has a base, so the result, the settle event and the status text name the ref (R10).
- **Patterns to follow:** the existing `prepare` and `capture` tests in `test/workspace/worktree.test.ts`; the workspace record tests in `test/store/task-store.test.ts`; the `removed` tests of `test/core/task-core.test.ts:883`.
- **Test scenarios:**
  - Covers AE1. `prepare` with a base commit creates the task branch at that commit and returns it as `startCommit`; `prepare` with no base still starts at HEAD.
  - A base branch that is checked out in another worktree does not stop `prepare` (the stop-condition test, written first).
  - `resolveBase` returns a commit and a short `ref` for a branch, a tag and a remote ref, the 7-character commit as `ref` for a SHA, and `taskId` for `refs/heads/subzero/sz-aaaaaa`; a value that begins with `-`, an empty value, one with a newline and one over 256 characters resolve to nothing and run no git command; a name that is no commit resolves to nothing.
  - `resolveBase` in a project root that is not a git repository throws the `WorkspaceError` of `locate`.
  - Covers AE7. A task whose worktree was removed because nothing changed is prepared again at the base commit; with the branch deleted as well it is still the base commit, not HEAD (the fake or real `prepare` gets `base` although the record has no `startCommit`).
  - Covers AE8. A task that adds nothing to its base is removed at settle with its branch, and the base task's branch still exists.
  - After `prepare` and after a removing `capture`, the task record still holds `base`; a task loaded from its record (`TaskCore.load`) still holds it.
  - `WorkspaceFacts` in the result carries `base` for a task with one and carries no `base` key for a task without.
- **Verification:** Every path that creates, reuses or recreates a worktree for a task with a base starts at the base commit, and the record keeps the base through every write that a later turn reads. Run `npm run typecheck` and `npx vitest run test/workspace test/core test/store`.

### U3. Service resolves, refuses and tells the child

- **Goal:** Make `delegate()` resolve and check a base before a task exists, and tell the child and the parent where it starts.
- **Requirements:** R2, R3, R4, R5, R6, R7, R8, R9, R10; KTD1, KTD4, KTD5, KTD6, KTD7, KTD9, KTD11.
- **Dependencies:** U2.
- **Execution note:** Test-first for the refusal order of KTD11.
- **Files:**
  - `src/service/delegation-service.ts` (`Delegation.base?: string` at line 28; `BaseRefusedError` near `EmptyBriefError` at line 61; `renderBrief` at line 206; the notice constant at line 190; `delegate` at lines 490-519, whose doc comment also names `BaseRefusedError`)
  - `src/service/status-text.ts` (`workspaceLines` at line 149 and `describeWorkspace` at line 131)
  - `test/service/delegation-service.test.ts` (`renderBrief` tests at lines 150-164 stay as they are and gain a base case)
  - `test/service/workspace.test.ts` (`gitProject` at line 19 and `settledBuilder` at line 35 build stacked tasks)
  - `test/service/status-text.test.ts` (lines 17-42)
- **Approach:**
  - `delegate()` runs, in order: the existing empty-brief and `chooseAgent` steps; when `delegation.base` is set, a refusal if `delegation.workspace === 'shared'` (an explicit shared), then `const { worktrees, store } = await this.connect()`, `store.sweep()`, the checks of KTD11 and `worktrees.resolveBase`. An agent whose own default is shared is moved to `worktree`.
  - It passes `base: { ref, commit }` to `core.start` and `base` to `renderBrief`; both are the resolved values, never the caller's string (KTD6, KTD7).
  - The notice for a base task replaces `WORKTREE_NOTICE`: `workspace: worktree; the child starts from <ref> at commit <short-sha>, not from the HEAD of the project root` (or `... from commit <short-sha> ...` when the ref is the short commit). When the agent default was shared it is preceded by `base needs a worktree, so this task runs in one`. A task with no base keeps `WORKTREE_NOTICE` exactly (`test/service/workspace.test.ts:81` pins it).
  - Refusal texts, each a `BaseRefusedError`, where `<id>` is a well-formed task id and no text contains any other caller string:

    | Case | Text |
    |---|---|
    | explicit shared workspace | `base needs a worktree, but the workspace is shared; omit base or use a worktree` |
    | unknown task id | `base names task <id>, which does not exist` |
    | shared task | `base names task <id>, which has no worktree and so no branch` |
    | discarded | `base names task <id>, whose worktree was discarded` |
    | queued or running | `base names task <id>, which has not finished (it is queued or running); wait for it to end, then try again` |
    | removed or never made | `base names task <id>, which made no changes, so it has no branch; omit base` |
    | not fully recorded | `base names task <id>, whose work was not fully recorded; continue that task to finish it, or discard it` |
    | branch gone | `base names task <id>, whose branch is gone` |
    | no commit | `base names no commit in this project` |

  - `workspaceLines` prints `start <sha> (base <ref>)` when `workspace.base` is set and `start <sha>` otherwise. `describeWorkspace` prints `worktree <path> (task branch <branch>, base <ref>)` when the record has a base and today's text otherwise. Only the line for a worktree whose directory exists gains the base; the missing-directory, removed and discarded texts do not, so no pinned text changes.
- **Patterns to follow:** the existing worktree tests in `test/service/workspace.test.ts`; the unknown-agent and tier error tests for "no task made" (`store.list()` stays empty, as `test/mcp/server.test.ts:501` asserts).
- **Test scenarios:**
  - Covers AE1. A task with a task-id base gets a brief that ends with the line of R8 (also when a reply budget is set), the stored `task.json` brief holds it, and the reply notice names the ref and the short commit; the task's first run starts in a worktree that holds the base task's file.
  - Covers AE2. `base` with `workspace: 'shared'` is refused with no task in the store; a shared-default agent with `base` starts a worktree task and the notice says so.
  - Covers AE3. The base ref is moved after the call while the task is queued; the child starts from the commit resolved at call time, and the record holds that commit.
  - Covers AE4. A running base task, a queued one (a model with a parallel limit), one reopened by a continue, and the same tasks named as `subzero/<id>` are refused naming the task id; `base: "main"` is accepted while a builder that started from the same commit runs; a raw commit id of a running task's tip is accepted.
  - Covers AE5. A base task whose last result has a capture note, one ended by a forced cancel (no facts), and an abandoned one are each refused with the continue-or-discard advice.
  - Covers AE6. A task that made no changes, a never-prepared worktree task, a shared task, a discarded task, an unknown task id and an unresolvable ref each give their own message from the table, and none contains the passed value unless it is a well-formed task id; a value with a newline and one starting with `-` are refused as naming no commit.
  - A task id from another session works as a base; a plain branch, a tag and a commit id work as a base; a ref that resolves to `refs/heads/subzero/<id>` of a task that is not in this store is accepted.
  - A base in a project root that is not a git repository fails with the `WorkspaceError` message and makes no task.
  - Status text: `formatResult` and `describeWorkspace` show the base ref for a task with one, and their output for a task without is byte-identical to today's (the existing tests at `test/service/status-text.test.ts:17-42` stay unchanged).
- **Verification:** No base call creates a task unless every check passes, every message avoids echoing an unchecked value, and the notice and brief name the resolved ref and commit. Run `npm run typecheck` and `npx vitest run test/service`.

### U4. Front ends take `base`

- **Goal:** Add `base` to the pi `subagent` tool and the Claude Code `delegate` tool, with the refusals of R3.
- **Requirements:** R1, R3, R7, R9, R10; KTD7, KTD9.
- **Dependencies:** U3.
- **Files:**
  - `src/pi-parent/extension.ts` (the `subagent` schema, lines 201-213: a new optional `base` string field with one description sentence; the `worktree` description at line 208 is pinned by `test/pi-parent/extension.test.ts:57` and does not change)
  - `src/pi-parent/request.ts` (`PiRequest.base` at line 7; `mapPiRequest` at line 25)
  - `src/mcp/server.ts` (the `delegate` schema at lines 38-60; `toolError` at line 143; the `argumentError` field table at line 166, adding `base: 'string'`; the delegate handler at lines 289-376, parsing `base`, refusing it with `workspace: shared`, and adding it to the `delegation` object at line 325)
  - `test/pi-parent/request.test.ts`
  - `test/pi-parent/extension.test.ts`
  - `test/pi-parent/settle-event.test.ts` (test only; `src/pi-parent/settle-event.ts:41` copies `result.workspace` whole, so it needs no source change)
  - `test/mcp/server.test.ts`
- **Approach:**
  - `base` is an optional string on both tools, with one sentence in the description: a task id, or a git ref or commit, that the child's worktree starts from; it implies a worktree.
  - `mapPiRequest` refuses `base` with `worktree: false` with `base needs a worktree, but worktree is false; omit base or omit worktree`; a non-string `base` is an argument error on pi (a type check in `mapPiRequest`) and on Claude Code (`argumentError`). The Claude handler refuses `base` with `workspace: shared` before calling the service. The service repeats the shared check, so a direct caller is covered too.
  - `toolError` adds `BaseRefusedError` to the branch that returns the plain message (KTD9), so no pass-back advice is added to a base refusal.
  - Add `base` to the `delegation` object only when it is a string, so a call without it is unchanged.
- **Patterns to follow:** how `worktree` and `workspace` are validated in `request.ts` and `server.ts`; `UnknownAgentError` in `toolError`.
- **Test scenarios:**
  - Covers AE2. pi with `worktree: false` and a `base` is refused by `mapPiRequest`; Claude with `workspace: shared` and a `base` is refused as an `isError` reply and the store holds no task.
  - A `base` that is not a string is refused by both tools; an empty string is passed on and refused by the service as naming no commit.
  - Covers AE1. A pi `subagent` call with `base` reaches the service with the field set (`mapPiRequest` result holds `delegation.base`); a Claude `delegate` call with `base` starts a task whose brief holds the Workspace line.
  - A service refusal (a running base) comes back from the Claude `delegate` as `isError: true` text that holds the refusal message, has no `subzero failed:` prefix and does not mention `passback`; on pi it comes back as `isError` text.
  - A settled stacked task's event carries the worktree facts including `base`, and an event for a task with no base is unchanged (`toEqual` of the existing shape).
  - The `delegate` input schema lists `base` as an optional string, and `required` is still `['brief']`.
- **Verification:** Both parents can pass `base`, and an invalid combination fails before the service is called. Run `npm run typecheck` and `npx vitest run test/pi-parent test/mcp`.

### U5. Discard reports new and inherited commits

- **Goal:** Make the discard refusal say how many commits are new and how many came from the base.
- **Requirements:** R13; KTD8.
- **Dependencies:** U2 (tests build stacked branches with `prepare({ base })`); run after U3, which edits the same service file.
- **Files:**
  - `src/workspace/worktree.ts` (`discard` at line 238, its options type, and the unmerged-branch refusal at lines 261-272)
  - `src/service/delegation-service.ts` (`discard` at line 999 passes `record.task.workspace.startCommit` to `worktrees.discard` at line 1012, only when `record.task.workspace.base` is set)
  - `test/workspace/worktree.test.ts`
  - `test/service/workspace.test.ts`
- **Approach:**
  - `Worktrees.discard` takes `startCommit` in its options. It already counts `HEAD..refs/heads/<branch>` for the total. When `startCommit` is given and `git merge-base --is-ancestor <startCommit> HEAD` exits 1, the refusal reads `the branch <branch> holds <N> commits that the project root's HEAD does not reach: <A> new since its start and <B> inherited from its base (a squash or rebase merge is not seen as merged)`, with `A` from `rev-list --count <startCommit>..refs/heads/<branch>` and `B` from `rev-list --count HEAD..<startCommit>`. When the start commit is reachable, or the ancestry check fails with a code above 1, the text is today's text.
  - The decision to refuse, the `reasons` list, the `lostBranch` text under `force`, and every step of a forced discard are unchanged.
- **Patterns to follow:** the existing refusal tests for an unmerged branch (`test/service/workspace.test.ts:97`, `test/workspace/worktree.test.ts`).
- **Test scenarios:**
  - Covers AE9. A stacked branch with 2 new and 3 inherited commits is refused with both counts, and `force` discards it and lists the loss.
  - A task cut from HEAD gets exactly today's refusal text (the existing assertion `1 commit.*force` still passes unchanged), also when the project root has since moved to another branch so that its start commit is not reachable from HEAD.
  - A stacked branch whose start commit was merged into HEAD (the base was merged) reports today's text with the total of its new commits.
  - A merged stacked branch is not refused.
- **Verification:** The refusal rule is unchanged, and only its text gains the split. Run `npm run typecheck` and `npx vitest run test/workspace test/service`.

## Verification Contract

| Check | Command | Applies to |
|---|---|---|
| Types | `npm run typecheck` | U2, U3, U4, U5 |
| Workspace, core, store and service tests | `npx vitest run test/workspace test/core test/store test/service` | U2, U3, U5 |
| Front-end tests | `npx vitest run test/pi-parent test/mcp` | U4 |
| Docs tests | `npx vitest run test/release` | U1 and after any docs edit |
| Full suite | `npm test` | all |
| Design alignment | The Sigil skills for each named component: `sigil:sigil-compute-design` (`sigilc check` for design claims) over the six edited design files, then `sigil:sigil-compute-align` for Workspace, TaskCore, TaskStore, DelegationService, PiExtension and ClaudeMcpServer; accept `Coherent` and `Converged` | U1 to U5 |

## Definition of Done

- R1 to R13 hold, and AE1 to AE9 are covered by passing tests.
- `npm run typecheck` and `npm test` pass.
- A task with a base starts from the base commit on every path that creates its worktree, and its record keeps the base through every write that a later turn reads.
- A task with no base behaves byte-for-byte as before: its notice, brief, status text, result facts, settle event and discard text.
- Decision 69, the six design files, `docs/configuration.md`, `README.md` and the changelog agree with the code.
- No abandoned-attempt code is left in the diff.

## Sources

- `src/workspace/worktree.ts` — `PrepareOptions` (31), `prepare` (102; the three reads of `root.head` at 110, 133, 136), `capture` (163), `discard` (238), `locate` (357).
- `src/core/task-core.ts` — `TaskRequest`, `startInWorkspace` (213), `captureWorkspace` (395), `Task.recordWorkspace` (511), `TaskCore.start` (711), `load` (756); the three writes that replace the whole workspace record are lines 243 and 405 here and `delegation-service.ts:1014`.
- `src/core/types.ts` — `WorkspaceFacts` (93), `WorkspaceRecord` (115), `WorkspacePort` (210).
- `src/service/delegation-service.ts` — `delegate` (490), `renderBrief` (206), `discard` (999), `WORKTREE_NOTICE` (190); the running test `record.status === 'running'` at line 1009.
- `src/store/task-store.ts` — `readTask` (682) and `view` (659) derive `status` from the latest turn; `sweep` (737).
- `src/pi-parent/request.ts`, `src/pi-parent/extension.ts`, `src/pi-parent/settle-event.ts`, `src/mcp/server.ts` — the two front ends and the whole-copy of workspace facts into the event.
- `docs/decisions.md` decisions 64 (517) and 66 (582); `docs/plans/2026-11-25-1805-feat-per-child-git-worktree-isolation-plan.md`.
- The `q-fleet-egg` swarm runs on commit `e1a5ddc` that showed the need.
