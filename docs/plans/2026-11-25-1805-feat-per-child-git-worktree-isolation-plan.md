---
title: Per-Child Git Worktree Isolation - Plan
type: feat
date: 2026-11-25
topic: per-child-git-worktree-isolation
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Per-Child Git Worktree Isolation - Plan

## Goal Capsule

- **Objective:** Several write-capable children can work on the same project at once without overwriting each other's files, and the parent gets each child's work back as a commit on its own branch that it can inspect, integrate and discard.
- **Means:** A host-neutral workspace component, reached by the task core through a port, creates the worktree before a child starts, commits its changes when the run ends, and discards it on request (KTD1, KTD3, KTD7, KTD9). The child driver only learns a working directory (KTD1).
- **Authority:** This plan's Product Contract, then decision 64 in `docs/decisions.md` (written by U1), then `design/*.sigil`, then the Planning Contract, then the code. This plan covers area A of the six additions requested for `pi-egg-memory`. Areas B (shipped), C and D are not active scope (see How This Work Fits Together).
- **Product Contract preservation:** Changed after the user confirmed the planning scope checkpoint: R5, R7, R9, R10, R11, R12, R13, F1 and AE5 to AE7 were refined, and R14, R16 to R19 and AE8 to AE12 were added (R15 is unused). R1 to R4, R6 and R8 keep their meaning. The document review then aligned the Summary, the "lives until discarded" decision, R9 and R17 with the removal and forced-shutdown rules the user confirmed, and dropped the two Outstanding Questions that the plan now answers.
- **Execution profile:** A code change across config, a new workspace module, task core, store, pi driver, delegation service, both parents and the command line. U1 updates the decision record and contracts first. Git behavior is tested against real temporary repositories, not mocks.
- **Stop conditions:** Stop and ask if making worktree creation asynchronous (KTD3) breaks the limiter's slot accounting or the cancel and settle tests in a way that is not a fixture update. Also stop if a settled decision proves infeasible in code.
- **Open blockers:** None.
- **Who finishes:** `ce-work` implements U1 to U8. A person runs the live checks in the Verification Contract on both parents.

---

## Product Contract

### Summary

A task can run in its own git worktree. An agent entry sets the default and a single delegate call overrides it. When the task settles, subzero commits what the child left onto its task branch, unless the child moved the worktree to another branch, and reports the branch and commit in the Result. The worktree and branch stay until someone discards them with a discard action on both parents, except that a task that changed nothing has both removed at settle.

### Problem Frame

Every child runs in the one shared project root. Two builders that prototype competing implementations of the same code write the same files, so the later write silently wins and neither result can be trusted. Decision D8 in `docs/decisions.md` reserved a `workspace: shared | worktree` setting for this "parallel writers" case, but nothing reads it: the pi parent refuses `worktree` requests, and no code under `src/` runs a git command. The parent's only workaround is to run writers one at a time, which defeats the parallel swarms subzero exists to run.

### How This Work Fits Together

<!-- ce-section: work-relationships -->

This plan covers one area: isolating a child's files in a git worktree. The six additions requested for `pi-egg-memory` group into four areas, and the breakdown is the current understanding, not a committed roadmap.

- Area B, per-agent launch settings (identity variables, named extensions, the offline note): shipped on the same branch, see `docs/plans/2026-11-25-1557-feat-per-agent-child-launch-settings-plan.md`.
  - This plan depends on its `SUBZERO_PROJECT_ROOT` variable, which keeps naming the shared root for a child that runs elsewhere.
- Area C, a priority queue or slot visibility above `models.parallel` and structured settle events: not yet planned.
  - Can proceed independently of this plan.
  - Shares the Result: a structured settle event would carry the branch and commit this plan adds.
- Area D, advertising named agents to the parent: not yet planned.
  - Can proceed independently of this plan.

### Actors

- A1. The parent (Claude Code or pi) that delegates tasks and reads Results.
- A2. The child, a pi process doing the work in whatever directory subzero gives it.
- A3. The user, who may attach to a task, review its branch, and discard it.

### Key Decisions

- **Opt in at both levels, call over agent.** An agent entry sets the default workspace and a delegate call overrides it in either direction. (session-settled: user-directed — chosen over agent-only and call-only: the agent default saves the parent from remembering a flag, the call override handles one-off needs.) Governs R1, R2.
- **subzero commits for the child on settle.** The Result's branch and commit exist even when the child never ran git. (session-settled: user-directed — chosen over child-commits-itself and report-only: an uncommitted result would be silently missing from the reported commit.) Governs R9, R16.
- **A worktree lives until discarded, unless nothing changed.** Continue, attach and review keep working after settle, and no work is deleted behind the user's back. (session-settled: user-directed — chosen over removal at settle and removal at session end: a settled task can be continued, and session-end removal risks losing unmerged work.) Governs R10, R11.
- **A worktree starts from HEAD of the project root.** Uncommitted edits in the root are not carried over, and the child is told so. (session-settled: user-directed — chosen over refusing a dirty root and snapshotting it: refusing blocks swarms whenever the parent has a pending edit, and a snapshot reverses D8's rule that subzero keeps no copies of workspace files.) Governs R4, R5.
- **Discard is its own action on both parents.** (session-settled: user-directed — chosen over an option on cancel and manual git commands: cancel means stop a running task, and untracked worktrees pile up in swarm use.) Governs R11.
- **Setting up untracked files is out of this cycle.** A worktree holds tracked files only and the docs say so. (session-settled: user-directed — chosen over a link list and a setup command: real swarms should show what is needed before subzero runs commands or symlinks installs.) Governs R13.
- **Worktrees live in the project's gitignored store folder.** (session-settled: user-directed — chosen over the OS temp directory: the folder survives reboots, so a crashed run's uncommitted files stay until discarded, at the cost of a second copy of the repo under the project root that tools ignoring `.gitignore` can see.) Governs R4, R17.
- **A parent may force a discard.** The parent's discard tools accept an explicit force that names the loss, so a parent can drop the builder it did not merge. (session-settled: user-approved — proposed over a person-only force: person-only force leaves an unattended parent unable to clean up the loser of a competition, which is the flow this work exists for.) Governs R19.
- **A worktree is removed per task, when nothing changed.** Its branch is still at its start commit and its tree is clean; a later continue recreates both. (session-settled: user-approved — proposed over a per-turn rule: a per-turn rule would remove a worktree whose earlier turn committed unmerged work.) Governs R10, R18.
- **Crash, abandon and forced shutdown commit nothing.** The worktree stays and status shows where it is. (session-settled: user-approved — proposed over a second process committing for a dead owner: committing in a tree whose owner may still be alive is unsafe.) Governs R17.

### Requirements

**Opting in**

- R1. An agent entry in `.agents/subzero.yaml` can set `workspace: worktree`, so every task of that agent runs in its own worktree; `shared` stays the default.
- R2. A delegate call on either parent can set the workspace for that task, overriding the agent's setting in either direction.
- R3. The pi parent's tool accepts `worktree` as this feature; `fork` and `isolation` requests stay refused.

**Running in the worktree**

- R4. A worktree task runs in a new worktree on the task branch `subzero/<task id>`, cut from the project root's HEAD when the child starts and kept in the project's gitignored store folder, and the child's working directory is the worktree.
- R5. The delegate reply says a worktree child starts from HEAD without the root's uncommitted changes, and the Result names the start commit and says so when the root had uncommitted changes at that moment.
- R6. `SUBZERO_PROJECT_ROOT` keeps naming the shared project root for a child in a worktree, so the child can still write the project's shared state there.
- R7. If the worktree cannot be created (not a git repository, a bare repository, no commits yet, git missing), that task fails with the reason and says no worktree or branch remains; it never falls back to the shared root.
- R8. A continued or auto-opened turn of a task reuses its worktree and branch, and `subzero attach` opens in the worktree.
- R14. When the project root is a subfolder of the repository, the child's working directory is the same subfolder inside the worktree. A root that is itself a linked worktree uses its own HEAD, and a detached HEAD is allowed.

**Capturing the result**

- R9. When a worktree task settles in any end state (done, failed, timed out, or cancelled with the process waiting for the child to exit), uncommitted changes in its worktree are committed onto the task branch, only while the worktree is still on that branch.
- R10. When a settled task's worktree has no changes, its worktree and its empty branch are removed and the Result says so.
- R16. The Result and settle notice name the branch, the commit, the start commit, the worktree path and whether anything changed, also for failed, timed-out and cancelled runs; a commit failure or a switched branch keeps the Result's status and says what was left where.
- R17. A crash, an abandoned task or a forced shutdown (a cancel that ends without waiting for the child to exit) commits nothing and leaves the worktree in place, and the task's status shows its path and branch.

**Discarding and recovery**

- R11. A discard action on both parents (tool, command, and slash command) removes a settled task's worktree and branch, and refuses a task that is running, in this process or another.
- R12. A task's status shows its worktree path and branch while the worktree exists, and says when it was removed or its directory is missing.
- R18. Continuing a task whose worktree directory is missing recreates it on the task branch, or a fresh one from HEAD when the branch is gone; attach refuses and names the path; continuing a discarded task is refused.
- R19. Discard refuses a branch whose commits are not reachable from the project root's HEAD, and a worktree with uncommitted changes, unless the caller passes an explicit force; the refusal and a forced discard both name what is lost. A parent's tools reach only tasks of its own conversation, and the command line reaches any task.

**Documentation**

- R13. The docs state that a worktree holds tracked files only (no `node_modules`, build output or `.env`), that shared state is reached through `SUBZERO_PROJECT_ROOT`, and that submodules, LFS and sparse checkouts are not supported. They also state that briefs should use relative paths, that each parallel builder costs a full checkout, that `git add -A` commits whatever is not ignored, and what discard deletes. Decision D8 is updated to match what ships.

### Key Flows

- F1. Parallel competing builders
  - **Trigger:** The parent delegates two tasks to a `workspace: worktree` agent against the same project.
  - **Actors:** A1, A2
  - **Steps:** Each task gets its own worktree and branch; both children edit the same file; each settles with a commit; the parent diffs the two branches, merges one, and force-discards the other, then discards the merged one normally.
  - **Outcome:** Neither child saw the other's edits and the project root was never touched.
  - **Covered by:** R1, R4, R9, R11, R19

### Acceptance Examples

- AE1. **Covers R1, R2.** Given an agent set to `workspace: worktree`, when a call asks for `shared`, the task runs in the project root; when a call names no workspace, it runs in a worktree.
- AE2. **Covers R4, R6, R9.** Given two parallel tasks that both edit `src/app.ts`, each settles with its own branch and commit holding only its own edit, the project root file is unchanged, and each child saw the same `SUBZERO_PROJECT_ROOT`.
- AE3. **Covers R5.** Given a project root with an uncommitted edit, a worktree task starts from HEAD, and its delegate reply and Result say the edit was not visible.
- AE4. **Covers R7.** Given a project directory that is not a git repository, a worktree task fails with the reason, no child ran in the project root, and the Result says no worktree remains.
- AE5. **Covers R8, R9.** Given a settled task, when the parent continues it and the child edits again, the same branch gains a second commit and the new Result names it.
- AE6. **Covers R10, R18.** Given a task whose child made no changes, the worktree and branch are gone after settle and the Result says nothing changed; continuing it later creates a fresh worktree from the then-current HEAD.
- AE7. **Covers R11, R19.** Given a running task, discard refuses; given a settled task with unmerged commits, discard without force refuses and names the commits, and discard with force removes the worktree and branch.
- AE8. **Covers R19, F1.** Given two builders where the parent merged one, a parent's discard of the unmerged one succeeds only with force, and succeeds for the merged one without it.
- AE9. **Covers R17.** Given a task whose server process is killed mid-run, nothing is committed, the worktree stays, and the task's status shows its path and branch.
- AE10. **Covers R16.** Given a child that switched its worktree to another branch, subzero commits nothing, and the Result names the branch the worktree is on and keeps its status.
- AE11. **Covers R14.** Given a project root that is a subfolder of the repository, the child's working directory is that subfolder inside the worktree.
- AE12. **Covers R18.** Given a task whose worktree directory was deleted by hand, a continue recreates it on the task branch, and an attach refuses and names the path.

### Success Criteria

- Two competing builders run in parallel against one project and each hands back its own commit with no overwritten files, checked live on both parents.
- A parent can go from Result to diff to merge to discard using only subzero's output and plain git.

### Scope Boundaries

- Merging or integrating task branches stays with the parent or user, using git.
- D8's `permissions` setting (read-only versus write) and any enforcement beyond file isolation are not part of this plan.
- Installing or linking untracked files (`node_modules`, `.env`) into a worktree is not handled; R13 documents the gap.
- Claude Code's own `isolation: worktree` Agent spawns still stay on Claude's Agent tool; only subzero's delegate gains the worktree option.
- A project agent in the untrusted project file may set `workspace: worktree`; the docs state that this creates branches and commits in the user's repository.

#### Deferred to Follow-Up Work

- A `/subzero:discard` plugin skill for Claude Code; the discard tool covers it for now.
- A size or file cap on the settle commit.
- Committing an abandoned task's work on its behalf.
- Setup of untracked files in a worktree.

### Dependencies / Assumptions

- Depends on `SUBZERO_PROJECT_ROOT` from the per-agent launch settings plan (see "How This Work Fits Together").
- Assumes git is installed wherever subzero runs a worktree task; R7 covers its absence.
- Assumes a nested subzero run inside a worktree is out of scope; the docs say so.

### Sources / Research

- Worktree and isolation requests are refused at `src/pi-parent/request.ts:22`, and `src/routing/routing.ts:266` always lets fork and isolated Agent spawns through.
- No git command runs anywhere under `src/`.
- `Result` has no branch, commit or working-directory field (`src/core/types.ts:92`).
- `workspace` and `permissions` are unknown agent keys today (`src/config/agent-config.ts:240`); `docs/decisions.md` D8 reserves both.
- A child's working directory flows from the project root through the launch spec's `cwd`; `subzero attach` reads the stored `cwd` (`src/cli/cli.ts:433`) and `src/pi/driver.ts` builds the attach identity from it.
- The MCP `delegate` tool has no worktree property (`src/mcp/server.ts:31`).
- Nothing removes a child's working directory today; subzero's own bookkeeping folders are the only directories it deletes.
- Verified in a scratch repository: `git worktree add` accepts a path inside the repository's own tree, the root's `git status` stays clean when the store folder ignores itself, and `git clean -fdx` skips such a worktree while `git clean -ffdx` removes the whole folder.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **The workspace is a host-neutral component behind a port.** A new module under `src/workspace/` owns every git command. TaskCore holds it as an opaque port, like the child port, and passes the child port only a working directory. Governs R4, R9, R10. Chosen over putting git in the pi driver (a second child host would copy it) and over putting it in TaskCore (`design/task-core.sigil` forbids TaskCore from computing changed files or copying workspace files). Decision 64 records that D8's "no snapshots" rule still holds: the settle commit is git's own record, not a copy.
- KTD2. **Git runs as the git program, never through a shell, with a clean environment.** Each call uses `-C <dir>`, drops `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and the other variables that repoint git, and sets `GIT_TERMINAL_PROMPT=0`. Every call that can run a hook (`worktree add`, `worktree remove` and the settle commit) also gets an empty hooks path, because a repository's `post-checkout` hook can fail `worktree add` after it created the worktree. Any creation failure therefore removes whatever the call left behind before it reports. Calls are asynchronous so that a large checkout never blocks the server. Governs R7.
- KTD3. **Creation runs inside the Starting state and is cancellable.** The turn's release step starts an asynchronous preparation, then the child port; a cancel or forced cancel during preparation stops it, removes the half-made worktree and ends the turn cancelled. A forced cancel is a cancel or shutdown that ends the run without waiting for the child to exit (R17); it runs no capture. The asynchronous continuation checks whether the turn already has a result before it calls the child port and before it reports capture facts, so a forced cancel never starts a child and a late capture never writes into a finished turn. A failure after creation (spawn, skill mismatch, prompt refusal) runs the same settle steps as any end. Governs R4, R7, R9, R17. Chosen over synchronous creation, which would block the event loop for the length of a checkout and stall other children's cancels and timers.
- KTD4. **The effective workspace is decided once, at delegate time, and stored in the task record.** The call's value wins over the agent's, which wins over `shared`. The record also holds the worktree path, branch and start commit once they exist, and a continued or loaded task reads the record, never the agent file. Governs R1, R2, R8, R12.
- KTD5. **Layout and locking.** The worktree is `<store folder>/worktrees/<task id>` on the branch `subzero/<task id>`, and it is `git worktree lock`ed while a turn runs, so a prune or a `git worktree remove` without force cannot take it. A crash leaves the lock in place, so `prepare` reads the lock state first, skips locking when it is already held, and unlocks and prunes before re-adding when the directory is missing but its registration is still locked. Governs R4, R17, R18. The location was the user's choice over the OS temp directory (see Key Decisions).
- KTD6. **The base is read when the worktree is created, and the dirty fact when each run is released, never at delegate time.** The start commit is the commit the branch was cut from: it is recorded once, when the worktree is created or recreated from HEAD, and a reused worktree keeps it, so a second turn that edits nothing cannot make an earlier turn's commits look unchanged. The dirty fact is read at each release. Both are reported in the Result; a queued task's delegate reply states the rule without a fact. A root that is a subfolder maps through the repository's relative prefix; a linked-worktree root and a detached HEAD use their own HEAD. Governs R5, R14.
- KTD7. **The settle commit is guarded.** After the child exits, subzero checks that the worktree's HEAD is the task branch. If it is not, it commits nothing and reports where HEAD is. If it is, `git add -A`, then one commit as `subzero` with signing off, hooks skipped (`--no-verify` and an empty hooks path) and a message naming the task and turn. A commit failure keeps the Result's status, keeps the worktree, and says so. `changed` is true when the branch tip differs from the start commit or the tree was dirty before the commit. Governs R9, R10, R16.
- KTD8. **The Result gains one optional `workspace` field, and the text carries the rest.** It holds kind, path, branch, start commit, commit, changed and an optional note. `formatResult` and the completion notice print it; no existing field changes. Governs R5, R16.
- KTD9. **Discard is a DelegationService action over the workspace, one per task at a time.** It runs on the existing per-task serial chain, reads the store owner to decide whether a task is running in another process, and is idempotent: unlock, remove the worktree, delete the branch, prune stale registrations, and report each step. A parent's tools check the task's conversation as `continue` does; the command line does not. Governs R11, R18, R19. "Reachable from the project root's HEAD" is the whole test for merged, so a squash or rebase merge needs force, and the output says that.
- KTD10. **A locked git operation is retried briefly, then fails the run as retryable.** Creation and discard retry up to three times, 200 ms apart, on a lock error, and a creation that still fails ends the run failed with a message that says it can be retried. A repository, permission or worktree-lock error is not retried. Governs R7. Concurrent creation in two processes is safe because each task has its own name.
- KTD11. **Attach takes the project root from the record, not from the launch spec's working directory.** Today the driver builds the attach identity from the spec's `cwd`; with a worktree that would put the worktree path in `SUBZERO_PROJECT_ROOT`. The attach step receives the project root explicitly. Governs R6, R8.

### High-Level Technical Design

The life of a worktree turn, with the new steps marked. Prose in the Product Contract and the KTDs governs if this disagrees.

```mermaid
flowchart TB
  A[delegate: resolve workspace, write record] --> B{queued?}
  B -->|slot free| C[release]
  B -->|waiting| W[Pending] --> C
  C --> D[prepare: lock, add worktree on subzero/id from HEAD]
  D -->|fails| F[failed Result: nothing remains]
  D -->|cancelled| K[remove half-made worktree, cancelled Result]
  D --> E[child port start with the working directory]
  E -->|spawn, skill or prompt failure| H
  E --> G[child runs; SUBZERO_PROJECT_ROOT is the shared root]
  G --> H[run ends: done, failed, timeout, cancelled]
  H --> I{HEAD is the task branch?}
  I -->|no| J[commit nothing, Result names the branch]
  I -->|yes| L[git add -A, commit as subzero]
  L -->|fails| M[keep status and worktree, say so]
  L --> N{branch at start commit and clean?}
  N -->|yes| O[remove worktree and branch, Result: no changes]
  N -->|no| P[Result: branch, commit, start commit, path]
  P --> Q[continue reuses it, or discard removes it]
```

### Assumptions

- A `git worktree` inside the repository's own tree is acceptable git usage; verified in a scratch repository (see Sources).
- The pi session folder is set by launch flags, not by the child's working directory, so a child's session survives a change of cwd. Verify during U4.
- Forced shutdown after the 8 second deadline is a rare path; its worktree is simply left for attach or discard (R17).

### Risks

- **Asynchronous start races.** Cancel, shutdown or the limiter slot accounting can interleave with preparation. U4 tests cancel during preparation and a failed preparation freeing its slot.
- **Attach identity.** The launch spec's `cwd` becomes the worktree, which would break `SUBZERO_PROJECT_ROOT` on attach unless KTD11 lands in the same change.
- **Data loss through force.** A parent that forces a discard loses unmerged commits; this is the user-approved cost of R19, and the output names the loss.
- **Secrets and large files.** `git add -A` commits what the child wrote that is not ignored; R13 warns, and a cap is deferred.
- **Two copies of the repo under the root.** Tools that ignore `.gitignore` see the worktrees; R13 says so, and `git clean -ffdx` in the root deletes them.
- **A forced cancel landing mid-flight.** Cancel or forced cancel can arrive while preparation or capture is running; KTD3 makes the continuation check the turn's result first, and U4 tests both windows.
- **Stale index lock after a hard kill.** A SIGKILL during the settle commit can leave a lock in the worktree's git directory; the commit then fails and R16 reports it. Clearing it is a manual step named in the docs.

### Sequencing

U1 first, so the contracts and the decision record lead the code. U2 and U3 are independent after U1. U4 needs U3. U5 needs U2 and U4. U6 and U7 need U5 and are independent of each other. U8 is last.

---

## Implementation Units

### U1. Decision record and contracts

- **Goal:** Record the decision and update the contracts before any code, following the repo's order of authority.
- **Requirements:** R1 to R19 (contract text), KTD1, KTD2, KTD3, KTD7, KTD11.
- **Dependencies:** none.
- **Files:** `docs/decisions.md`, `design/workspace.sigil` (new), `design/task-core.sigil`, `design/delegation-service.sigil`, `design/agent-config.sigil`, `design/task-store.sigil`, `design/pi-driver.sigil`, `design/pi-extension.sigil`, `design/claude-mcp-server.sigil`, `design/cli.sigil`, `design/claude-routing-hooks.sigil`.
- **Approach:**
  - Append decision 64 after decision 63: the opt-in levels, the settle commit, removal rules, the force rule and the layout, with each rejected alternative. State that it narrows D8's "no snapshots" sentence to "no copies".
  - Write `design/workspace.sigil` as a new component whose interface is prepare, capture and discard, with the constraints from KTD2, KTD3 and KTD7.
  - Amend the TaskCore constraint at `design/task-core.sigil` about workspace files so that a settle commit through the workspace port is allowed and TaskCore still computes nothing itself.
  - Add the `workspace` key, the discard action, the `worktree` request field and the refusal text change to the other contracts. Keep Claude's own `isolation: worktree` spawns on the Agent tool in the routing contract.
  - Keep prose lines in each design file within 79 characters.
- **Patterns to follow:** decision 63's layout in `docs/decisions.md`; the section order of `design/task-store.sigil`.
- **Test scenarios:** Test expectation: none -- documents and contracts. A `sigil-align` pass on the changed components follows the code (Verification Contract).
- **Verification:** Decision 64 and the contracts say what the Product Contract says, with no contradiction in the changed files.

### U2. Agent config: the workspace key

- **Goal:** An agent entry can set `workspace`, validated and carried on the resolved definition.
- **Requirements:** R1; KTD4 (the agent default), session-settled opt-in decision.
- **Dependencies:** U1.
- **Files:** `src/config/agent-config.ts`, `test/config/agent-config.test.ts`, `test/release/configuration-doc.test.ts`.
- **Approach:**
  - Add `workspace` to the agent keys with the values `shared` and `worktree`; any other value is a load error naming the entry.
  - Carry it on the entry and on the resolved definition as an optional field, absent meaning `shared`, so an older task record loads unchanged.
  - A project file may set it; the global file's `agents` map follows the same merge rules as other agent fields.
- **Patterns to follow:** `validateExtensionNames` and the `extensions` field added by the launch settings plan.
- **Test scenarios:**
  - An entry with `workspace: worktree` resolves with `workspace: 'worktree'`; an entry with none resolves with it absent.
  - `workspace: copy` is a load error naming the entry and the allowed values.
  - The tier suffix does not affect the field (`builder:large` keeps `worktree`).
  - The `configuration-doc` test no longer lists `workspace` among unknown agent keys, and still lists `process`, `record` and `retention`.
  - A task record written without the field loads and resolves as `shared`.
- **Verification:** `npm run typecheck` and the config tests pass; the doc test still pins the unknown keys that remain.

### U3. The workspace component

- **Goal:** One module that prepares, captures and discards a worktree with git, tested against real repositories.
- **Requirements:** R4, R7, R9, R10, R14, R16, R17, R18, R19; KTD2, KTD5, KTD6, KTD7, KTD9, KTD10.
- **Dependencies:** U1.
- **Files:** `src/workspace/git.ts` (new), `src/workspace/worktree.ts` (new), `test/workspace/worktree.test.ts` (new), `test/workspace/helpers.ts` (new).
- **Approach:**
  - `git.ts` runs git asynchronously with the clean environment and the lock retry of KTD10, and maps failures to short reasons (not a repository, bare, no commits, git missing, locked).
  - `prepare` resolves the repository's toplevel and relative prefix from the project root, reads HEAD and dirtiness, adds and locks the worktree on the task branch, and returns the working directory, the start commit and the dirty fact. It reuses an existing worktree, and recreates a missing directory on the existing branch or a fresh branch from HEAD (R18).
  - `capture` follows KTD7 and returns the workspace facts for the Result, removing the worktree and branch when nothing changed.
  - `discard` follows KTD9 as a function of the task's recorded workspace and a force flag, and reports each step.
  - Every function takes the project root and the store folder; none reads global state.
- **Execution note:** Build `test/workspace/helpers.ts` first: it makes a temporary repository with a committed file, a repository in a subfolder, a linked-worktree root, a bare repository, and a repository with no commits.
- **Patterns to follow:** the temporary repository in `test/store/task-store.test.ts`; the git runner shape in `scripts/publish-pi-branch.mjs`.
- **Test scenarios:**
  - **Covers AE2.** Two prepares for two task ids give two worktrees on `subzero/<id>` that share HEAD, and an edit in one does not appear in the other or in the root.
  - **Covers AE3.** A dirty root reports the dirty fact and the start commit, and the worktree does not contain the edit.
  - **Covers AE4.** A non-repository, a bare repository and a repository with no commits each fail with their reason and leave no worktree or branch.
  - **Covers AE11.** A root that is a subfolder of the repository gives the same subfolder inside the worktree.
  - A root that is a linked worktree bases the new worktree on that checkout's HEAD; a detached HEAD works.
  - Capture commits an edit and an untracked file onto the task branch as `subzero`, with a hook that always fails and `commit.gpgsign=true` in the repository both ignored.
  - **Covers AE10.** Capture with the worktree switched to another branch commits nothing and reports that branch.
  - A capture whose commit fails (an index lock held) keeps the worktree and reports the failure.
  - **Covers AE6.** A worktree with no changes is removed with its branch; one whose child committed by itself with a clean tree is kept, because the tip differs from the start.
  - **Covers AE5.** A second capture adds a second commit to the same branch.
  - **Covers AE7, AE8.** Discard refuses unmerged commits and a dirty tree without force, succeeds with force, and succeeds without force once the branch is reachable from the root's HEAD; a squash-merged branch needs force.
  - Discard is idempotent: a hand-deleted directory, a branch already gone and a stale registration each finish with every step reported.
  - **Covers AE12.** Prepare on a hand-deleted directory recreates it on the existing branch; with the branch also gone it creates a fresh one from HEAD.
  - A lock error on `worktree add` is retried and then reported as retryable; two prepares at once for different tasks both succeed.
  - Variables such as `GIT_DIR` in the caller's environment do not redirect any call.
  - A repository whose `post-checkout` hook always fails still gets a started worktree, and a creation that fails for any reason leaves no worktree or branch behind.
  - **Covers AE9, AE12.** Prepare for a task whose worktree is still locked after a simulated crash skips the lock and reuses it; with the directory also deleted by hand, it unlocks, prunes and re-adds on the existing branch. A lock error is not retried.
  - **Covers AE5, AE6.** Turn 1 commits, turn 2 makes no edits: the worktree and branch both remain, and the start commit is still the one the branch was cut from.
- **Verification:** The component tests pass on real repositories, and no function uses a shell.

### U4. Task core, store and pi driver

- **Goal:** The core runs a turn in a prepared working directory, captures at settle, and the driver spawns there while the identity keeps the shared root.
- **Requirements:** R4, R6, R8, R9, R12, R16, R17; KTD1, KTD3, KTD4, KTD8, KTD11.
- **Dependencies:** U3.
- **Files:** `src/core/types.ts`, `src/core/task-core.ts`, `src/store/task-store.ts`, `src/pi/driver.ts`, `src/pi/launch.ts`, `src/service/status-text.ts`, `src/service/delegation-service.ts` (its `attachCommand` caller only), `src/cli/cli.ts` (its `attach` caller only), `test/core/task-core.test.ts`, `test/store/task-store.test.ts`, `test/pi/driver.test.ts`, `test/service/status-text.test.ts`.
- **Approach:**
  - Types: a workspace port (prepare, capture), an optional `workingDirectory` on the child run request, an optional `workspace` field on the Result (KTD8), and the effective workspace on the task request.
  - TaskCore: when the task's workspace is `worktree`, the release step awaits preparation before the child port starts and passes the returned working directory. It captures after the outcome and before the result is written, merges the workspace facts into the Result, and skips capture on a forced cancel. Cancel during preparation aborts it.
  - Store: write the effective workspace and the prepared facts into the task record, and surface path and branch on the task view for R12.
  - Driver: spawn and the launch spec use the working directory when present, and the identity still takes the project root. The attach invocation receives the project root explicitly (KTD11); because the signature changes, both callers (`DelegationService.attachCommand`, used by the pi parent, and the command line's `attach`) pass it in this unit so the tree typechecks.
  - Both attach paths refuse a worktree task whose directory is missing, naming the path (R18); the service check and the command line's separate check are covered by U6 and U7 tests.
  - The asynchronous release continuation checks the turn's result before it calls the child port and before it reports capture facts (KTD3).
  - `formatResult` and the completion notice print the workspace lines.
- **Technical design:** The release step becomes a short async sequence (prepare, start port, wire outcome) whose returned run handle forwards a cancel that arrives early to the preparation. The sequence is directional; its exact shape is the implementer's.
- **Patterns to follow:** the `childHostOptionsSource` seam added by the launch settings plan; `SessionMissingError` handling in `Turn.startRun`.
- **Test scenarios:**
  - **Covers AE2.** A task with a fake workspace port starts its child with the returned working directory, and the fake pi's logged `cwd` is that directory while its `SUBZERO_PROJECT_ROOT` is the shared root.
  - A shared task never calls the port and spawns in the project root as before.
  - Preparation failing ends the turn failed with the reason and frees its limiter slot, so the next queued task starts.
  - A cancel during preparation ends the turn cancelled, calls the port's abort path, and starts no child.
  - A failure after preparation (skill mismatch) still runs capture and reports its facts.
  - Capture runs for completed, failed, timed-out and cancelled turns, and not for a forced cancel.
  - **Covers AE9.** A forced cancel and an abandoned record leave the record's path and branch intact and show them on the task view.
  - **Covers AE5.** A continued turn of a loaded task reads its workspace from the record and reuses it.
  - **Covers AE3.** The Result text prints the start commit and the dirty note.
  - A task record without workspace fields loads and runs as shared.
  - Attach identity: `SUBZERO_PROJECT_ROOT` on attach is the shared root, not the worktree path, from both attach callers.
  - A forced cancel that lands while preparation runs starts no child and leaves no half-made worktree; one that lands during capture leaves the turn's cancelled Result unchanged and the record's path and branch intact.
- **Verification:** The core, store, driver and status-text tests pass, including the existing steer, held-message and limiter tests unchanged.

### U5. Delegation service: workspace resolution, wiring and discard

- **Goal:** The service resolves the effective workspace, wires the port into the core, and exposes discard.
- **Requirements:** R1, R2, R5, R8, R11, R12, R17, R18, R19; KTD4, KTD6, KTD9.
- **Dependencies:** U2, U4.
- **Files:** `src/service/delegation-service.ts`, `src/service/status-text.ts`, `test/service/delegation-service.test.ts`, `test/service/status-text.test.ts`.
- **Approach:**
  - `Delegation` gains an optional workspace. `delegate` resolves it (call, then agent, then shared) and hands it to the core.
  - The connected service builds the workspace port over the project root and the store folder.
  - Replies: a started worktree task says it starts from HEAD without the root's uncommitted changes; a queued one states the rule only (KTD6).
  - `discard(taskId, { force, parentSessionId })` follows KTD9 on the per-task serial chain, refuses a running task including one owned by another process, refuses another conversation's task when a conversation is given, and returns a text of each step.
  - Continue refuses a discarded task (R18); the task listing and status show path and branch, or that the directory is missing or removed (R12).
- **Patterns to follow:** `continueNow` for conversation scoping and owner checks; `attachCommand` for record reads.
- **Test scenarios:**
  - **Covers AE1.** The agent's `worktree` is the default; a call's `shared` overrides it; a call's `worktree` overrides an agent that has none.
  - **Covers AE3.** A delegate reply for a started worktree task carries the start-from-HEAD sentence; a queued one carries the rule without a fact.
  - **Covers AE7.** Discard refuses a running task, and a task running in another process (owner alive), and succeeds once it settled.
  - **Covers AE8.** A parent's discard of an unmerged task needs `force`; the refusal names the commits and says how to force.
  - Discard by a conversation that does not own the task is refused; with no conversation (the command line) it works.
  - **Covers AE6, AE12.** Continue after the worktree was removed or deleted recreates it; continue of a discarded task is refused with the reason.
  - A task listing shows path and branch while the worktree exists and "removed" or "directory missing" afterwards.
  - A discard racing a continue on one task is serialized: one of them wins and the other reports the state it found.
- **Verification:** Service tests pass, including the existing continue, queued and auto-turn tests.

### U6. Claude Code parent and the command line

- **Goal:** The MCP server and the command line expose the workspace option and discard.
- **Requirements:** R2, R8, R11, R19; KTD9, KTD11.
- **Dependencies:** U5.
- **Files:** `src/mcp/server.ts`, `src/mcp/format.ts`, `src/cli/cli.ts`, `test/mcp/server.test.ts`, `test/cli/cli.test.ts`, `test/service/status-text.test.ts`.
- **Approach:**
  - The `delegate` tool gains a `workspace` property (`shared` or `worktree`); a new `discard` tool takes a task id and an optional `force`, scoped to the current conversation, and its description says that force loses unmerged commits.
  - The command line gains `subzero discard <task> [--force]`, which reaches any task; `subzero attach` runs in the task's working directory and refuses a missing directory naming its path (the attach interface change itself landed in U4).
  - The usage text lists the new command.
- **Patterns to follow:** the `cancel` tool and its tests; the attach invocation printing added by the launch settings plan.
- **Test scenarios:**
  - **Covers AE1.** A `delegate` call with `workspace: worktree` reaches the service with it; an unknown value is refused with the allowed values.
  - **Covers AE8.** The `discard` tool refuses an unmerged task without `force` and names the loss, and succeeds with it.
  - The `discard` tool refuses a task of another conversation.
  - `subzero discard sz-xxxxxx` removes a settled task's worktree; `--force` is needed for unmerged work; an unknown id fails with the usual message.
  - **Covers AE12.** `subzero attach` for a task with a missing directory fails naming the path.
  - `subzero attach` for a worktree task spawns with the worktree as cwd and `SUBZERO_PROJECT_ROOT` set to the shared root.
- **Verification:** MCP and CLI tests pass; the tool list snapshot in the MCP test is updated.

### U7. pi parent

- **Goal:** The pi tool accepts `worktree`, and discard is a tool and a slash command.
- **Requirements:** R2, R3, R8, R11, R19.
- **Dependencies:** U5.
- **Files:** `src/pi-parent/request.ts`, `src/pi-parent/extension.ts`, `test/pi-parent/request.test.ts`, `test/pi-parent/extension.test.ts`, `test/pi-parent/ui.test.ts`.
- **Approach:**
  - `mapPiRequest` maps `worktree: true` to the worktree workspace and `worktree: false` to shared; `fork` and `isolation` keep their refusal, with the message reworded to name only those two.
  - Add a `subzero_discard` tool (task, optional `force`) scoped to the session, and `/subzero discard <id> [--force]` for the person; update the usage text.
- **Patterns to follow:** `subzero_cancel` and `/subzero cancel` in the same file.
- **Test scenarios:**
  - **Covers AE1.** `worktree: true`, `worktree: false` and no value map to the three delegation states.
  - `isolation: "worktree"` and `context: "fork"` still return the refusal and start no child.
  - `subzero_discard` and `/subzero discard` follow the unmerged and force rules of R19, and a task of another session is refused.
  - The usage text lists `discard`.
  - **Covers AE12.** `/subzero attach` for a task whose worktree directory is missing prints the refusal with the path instead of a command.
- **Verification:** pi parent tests pass; the existing refusal test is updated for the new wording only.

### U8. Documentation and changelog

- **Goal:** The docs say what ships, including every limit R13 names.
- **Requirements:** R13; Key Decisions.
- **Dependencies:** U6, U7.
- **Files:** `docs/configuration.md`, `docs/decisions.md`, `docs/status.md`, `docs/design.md`, `docs/target-claude-pi.md`, `README.md`, `CHANGELOG.md`, `test/release/configuration-doc.test.ts`, `test/release/docs.test.ts`.
- **Approach:**
  - `docs/configuration.md`: a `workspace` row in the agents table and a "Worktrees" section covering opt-in, the branch, the settle commit, the Result lines, discard and force, recovery, and the limits of R13 (tracked files only, submodules, LFS, sparse, relative paths in briefs, disk cost, `git add -A`, what discard deletes, `git clean -ffdx`), plus four statements the plan promises: shared state is reached through `SUBZERO_PROJECT_ROOT`; an untrusted project agent that sets `workspace: worktree` creates branches and commits in the user's repository; a nested subzero run inside a worktree is out of scope; and a stale index lock after a hard kill is cleared by hand, with the lock's location and the command that removes it.
  - `docs/status.md`: move the worktree entries from deferred to built; update `docs/design.md` and the README line that says worktree spawns stay on Claude so it names only Claude's own Agent spawns.
  - `CHANGELOG.md`: one entry.
- **Patterns to follow:** the sections the launch settings plan added to `docs/configuration.md`.
- **Test scenarios:**
  - The configuration doc test pins the `workspace` row and the limits list.
  - The docs test that scans for stale "worktree is refused" wording passes.
- **Verification:** `npm test` passes the release tests, and a reader can follow Result to diff to merge to discard from the docs alone.

---

## Verification Contract

| Check | Command or action | Applies to |
|---|---|---|
| Types | `npm run typecheck` | every unit |
| Tests | `npm test` | every unit |
| Build | `npm run build` | before the live checks |
| Contract alignment | `sigil-align` on the changed components | after U8 |
| L1 | Live, Claude Code: delegate two `workspace: worktree` builders that edit the same file; each Result names its branch and commit; the root file is unchanged | U6 |
| L2 | Live, pi parent: the same with `worktree: true` | U7 |
| L3 | Live, both parents: merge one branch, discard it, force-discard the other, and confirm both directories and branches are gone | U5 to U7 |
| L4 | Live, both parents: kill the server mid-run, confirm the worktree stays and status shows its path and branch, then `subzero discard --force` | U4, U6, U7 |
| L5 | Live, both parents: a project root that is a subfolder of a repository | U3 |

L1 to L5 are live acceptance run by a person; they are not CI. L1 runs on Claude Code and L2 on pi; L3 to L5 run on both.

## Definition of Done

- U1 to U8 are complete and `npm run typecheck`, `npm test` and `npm run build` pass.
- Every requirement R1 to R19 (R15 is unused) and acceptance example AE1 to AE12 is covered by a test or by a live check.
- Decision 64, the contracts and the docs agree with the code, and `sigil-align` reports no drift on the changed components.
- Live checks L1 to L5 are done as the Verification Contract assigns them (L1 on Claude Code, L2 on pi, L3 to L5 on both), or the ones not done are named in the hand-off.
- Abandoned-attempt code is removed from the diff.
