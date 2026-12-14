---
title: Require-Agent Guard and Active-Task Dedup - Plan
type: feat
date: 2026-12-04
deepened: 2026-12-04
topic: require-agent-guard-and-active-task-dedup
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Require-Agent Guard and Active-Task Dedup - Plan

## Goal Capsule

- **Objective:** A project that defines named agents can make sure its delegations run on them, and a parent that retries a delegation does not start the same work twice while the first is still active.
- **Means:** An opt-in `require_agent` key in the project agent file enforced at agent selection, and active-task duplicate suppression in the delegation service with an optional `key` on pi's `subagent` (KTD1 to KTD12).
- **Product authority:** This Product Contract narrows decision 16 (an omitted agent or `general` runs `general`) and decision 19 (`subzero run` may omit the agent) for projects that opt in, and adds duplicate suppression; it becomes decision 71. Decision 66 (`meta` stays opaque) stands, which is why `key` is a separate field.
- **Execution profile:** One change set in six units, checked against HEAD `e1a5ddc`. Contracts lead (U1), then the config key (U2), the guard (U3), the Claude Code routing switch (U4), duplicate suppression in the service (U5), and the `key` argument on pi (U6). Run the units in that order: U3 and U5 both edit `src/service/delegation-service.ts` and `test/service/delegation-service.test.ts`, and U3 and U6 both edit `src/pi-parent/extension.ts`.
- **Who finishes:** Implementation and local verification belong to the executor.
- **Stop conditions:** Stop before U5 if Plan A (`docs/plans/2026-12-04-1728-feat-branch-based-fresh-context-worktrees-plan.md`) has not landed, which shows as `Worktrees.resolveBase` missing from `src/workspace/worktree.ts`, because the duplicate match includes the resolved base commit (U1 to U4 do not need it; U6 depends on U5, so it waits too). Stop if a call to `mapRequest` outside `src/pi-parent/request.ts` and `src/mcp/server.ts` appears that relies on `general` becoming an omitted agent. Stop if, once Plan A has landed, an `await` sits between the last base check of `delegate()` and `core.start` that cannot be moved above the match lookup (KTD11).
- **Open blockers:** None. The questions this plan could have raised (an explicit built-in `fallback` under the guard, the front ends' abort rules, two calls made at the same moment) are settled in R3, KTD7 and KTD11 from the live code.

## Product Contract

### Summary

With `require_agent: true` in the project agent file, a delegation must name an agent the project defines: an omitted agent, `general` or `fallback` that the project did not declare, and an unknown name are refused, on pi, Claude Code and the command line alike. Claude Code's generic routing is switched off for such a project, with a line that says why. Separately, a delegation that matches a queued or running task of the same session starts nothing and returns that task; a `key` on pi's `subagent` lets a coordinator say which tasks count as the same.

### Problem Frame

In a live swarm (`q-fleet-egg`) the project defined `builder`, `explorer` and `critic`, yet a weaker parent model started 11 of 11 builders as `general`. That agent has no worktree, no extensions and no agent name in the child's environment, so the project's setup was silently bypassed. A misspelled agent name does the same in another way: it runs the read-only `fallback` agent with only a notice.

In the same run the task `a4` was started three times within 11 minutes, with briefs that differed in a few words (`build_a4_contract`, `_final`, `_retry`). Each retry queued behind the one before it. A brief match alone would have caught none of them, but a weak model also does not reliably pass an optional argument, so both identities are needed.

### Key Decisions

- **The guard is an opt-in project key, `require_agent: true`.** (session-settled: user-directed — chosen over on by default whenever a project has named agents, and over a soft notice that still runs `general`: a default would change every existing project and the Claude routing hook, which rely on an omitted agent running `general`.) Governs R1, R2, R4.
- **The key covers omission, `general` and an unknown name.** (session-settled: user-directed — chosen over covering omission only: a typo that silently runs a weaker read-only agent is the same failure.) Governs R2, R3.
- **Only the project file can set it.** (session-settled: user-approved — chosen over a global setting: the project file defines the agents, and a requirement with no agents to require means nothing.) Governs R1.
- **Claude Code's generic routing is switched off under the guard, and says so.** (session-settled: user-directed — chosen over rejecting the combination at load time, and over exempting the hook's call: the hook sends generic spawns with no agent and passes them back to Claude when `delegate` is refused, so the guard would turn routing off with no signal, and an exemption would leave `general` open to any model.) Governs R7, R8.
- **One rule everywhere, including `subzero run`.** (session-settled: user-directed — chosen over exempting the command line: a second code path for a person who can pass `--agent`.) Governs R5.
- **The agent parameter text becomes neutral for everyone.** (session-settled: user-approved — chosen over a per-project parameter description: the pi schema text is fixed when the tool is registered, so "none runs the general agent" moves to the tool description, which is rebuilt per project.) Governs R6.
- **Duplicates are suppressed by both a key and an identical call, with the key first.** (session-settled: user-directed — chosen over brief matching alone, which would have caught none of the `a4` spawns, and over a key alone, which a weak model omits.) Governs R9, R11, R12.
- **`key` is a separate field, not `meta`.** (session-settled: user-approved — chosen over reading a `meta` value: decision 66 keeps `meta` opaque and never interpreted.) Governs R10.
- **`key` is on pi's `subagent` only.** (session-settled: user-directed — chosen over both parents: the swarm was pi, and Claude Code's `delegate` still gets the identical-call match, which lives in the service.) Governs R10, R16.
- **A repeated key with a different brief returns the existing task.** (session-settled: user-directed — chosen over refusing: a retrying model gets a usable answer and not an error it may retry again.) Governs R11, R15.

### Requirements

**The `require_agent` guard**

- R1. The project agent file accepts `require_agent` as a boolean; an absent key means false and changes no behavior, and the global file refuses it like any other key it does not hold.
- R2. With `require_agent: true`, a delegation that names no agent, or names an agent the project file does not define, is refused with no task made; the error lists the project's named agents. `general` and `fallback` count as defined only when the project file declares them under `agents:`; the built-in ones the loader fills in do not.
- R3. An agent named `delegate` or the empty string counts as omitted; `general` or `fallback` declared in the project file is allowed when named.
- R4. `require_agent: true` in a project file that defines no named agent beyond `general` and `fallback` is a configuration load error, except in the lenient loads that guided setup uses to repair a file.
- R5. R2 applies on pi, on Claude Code and on `subzero run`.
- R6. With `require_agent: true`, no tool description says that an omitted agent runs `general`; the `agent` parameter text is the same neutral sentence for every project.
- R7. With `require_agent: true`, Claude Code's hook no longer denies generic Agent spawns, and the SessionStart text says routing is off because the project requires a named agent; an explicit `delegate` with an agent still works.
- R8. A guard refusal on Claude Code carries no advice to pass the spawn back to the Agent tool.

**Duplicate suppression**

- R9. A delegation that matches an active task of the same session starts no task and returns the reply of the existing one, with a notice that says so. A task is active while its latest turn is queued or running. Two calls made at the same moment match each other.
- R10. pi's `subagent` accepts an optional `key` of 1 to 64 characters from letters, digits, `_`, `.`, `-` and `:`; any other value is refused.
- R11. When the call has a `key`, only the key is compared, against the active tasks of the same session; the other arguments, including the brief, are ignored.
- R12. When the call has no `key`, it matches when the resolved agent, the model, the workspace, the base commit and the rendered brief are all the same as those of an active task. Of several matches the earliest started is returned.
- R13. A task that has a result, collected or not and failed or not, never suppresses a call, and a settled task reopened by a continuation counts as active while its new turn runs.
- R14. A suppressed call owns nothing in the service: aborting its signal does not cancel the existing task, and a waited call waits on the existing task and returns its result.
- R15. The notice of a suppressed call names the existing task, says that the brief, files, priority and metadata of this call were not used, and says that cancelling the task first replaces it.
- R16. Claude Code's `delegate` takes no `key` and gets the match of R12; a call with no session, such as the command line, is never suppressed.

**Documentation**

- R17. The affected design files, the configuration doc, the decisions log and the changelog state the new behavior.

### Acceptance Examples

- AE1. **Covers R1, R2.** With `require_agent: true`, `subagent` with no agent is refused, and the error lists `builder`, `explorer` and `critic`; with the key absent the same call runs `general`.
- AE2. **Covers R2, R3.** `agent: "general"` and `agent: "fallback"` are refused unless the project declares them; `agent: "buidler"` is refused and does not run `fallback`; `agent: "delegate"` is refused as an omission; a declared `general` is allowed when named and refused when omitted.
- AE3. **Covers R4.** A project file with `require_agent: true` and no named agent fails to load with an error that says why.
- AE4. **Covers R1.** `require_agent` in the global file fails with the existing "holds only" message.
- AE5. **Covers R5.** `subzero run` with no `--agent` is refused under the key and runs `general` without it.
- AE6. **Covers R6.** Under the key the pi and Claude Code tool descriptions do not mention `general` as a default; without it they say that no agent runs `general`.
- AE7. **Covers R7, R8.** Under the key a generic Agent spawn is allowed through the hook, the SessionStart text says routing is off because the project requires a named agent, and a refused `delegate` returns an error with no pass-back advice.
- AE8. **Covers R9, R10, R11.** `a4` is started with `key: "a4"` and again, while it runs, with `key: "a4"` and a different brief; the second call starts nothing and returns the first task with the notice.
- AE9. **Covers R12.** Two calls with the same agent, model, workspace, base and brief while the first runs start one task; a call with a different model starts another.
- AE10. **Covers R12, R11.** Two calls with the same brief and different keys start two tasks, which is how a caller asks for N identical tasks.
- AE11. **Covers R13.** After the first task settles with a failure, the same call starts a new task.
- AE12. **Covers R14.** Aborting the signal of a suppressed waited call leaves the existing task running; a waited duplicate returns the existing task's result.
- AE13. **Covers R10.** A `key` of 65 characters, an empty one, or one with a space is refused.
- AE14. **Covers R16.** A command-line call identical to an active task starts its own task.
- AE15. **Covers R9.** Two identical calls issued together, as pi does for parallel tool calls, start one task and both replies name it.

### Scope Boundaries

- Plan A (`docs/plans/2026-12-04-1728-feat-branch-based-fresh-context-worktrees-plan.md`) and Plan B (`docs/plans/2026-12-04-1729-feat-pi-await-any-and-task-id-hardening-plan.md`) are separate plans and are out of scope here; Plan A is a prerequisite for the base commit in R12.
- Parked area D, worktree setup for untracked files, is out of scope.
- Parked area E, process-group leaks after a normal settle, is out of scope.
- The `fallback` agent and unknown-agent behavior without `require_agent` do not change.
- A `key` is not stored in the task record or the store, and is not part of the settle event.
- Claude Code's `delegate` gets no `key`.
- Duplicate suppression looks only at tasks of the same session in this process.
- Each front end's own abort rule is unchanged and still applies to a suppressed call: Claude Code cancels the session's tasks when a waited `delegate` or `continue` call is aborted within 120 seconds of its start (`src/mcp/server.ts`, `onAbort`), and pi's `execute` runs `stopSession`, which calls `cancelSession`, when the signal of a waited `subagent` call aborts (`src/pi-parent/extension.ts`). R14 and AE12 hold at the `DelegationService` level only, so the AE12 test belongs in `test/service/delegation-service.test.ts`, not in a front-end test.
- The Claude Code server instructions text (`SERVER_INSTRUCTIONS`) is not a tool description and does not change.

### How This Work Fits Together

<!-- ce-section: work-relationships -->

This plan covers the agent guard and duplicate suppression. The breakdown below is the current understanding, not a committed roadmap.

- Plan A, branch-based worktrees, is a prerequisite for U5: the duplicate match includes its resolved base commit, and both plans edit `DelegationService.delegate()`, the `Delegation` type, `toolError` in `src/mcp/server.ts`, `mapPiRequest` and the `subagent` schema. Line numbers below are at `e1a5ddc` and shift when Plan A lands; anchor by symbol.
- Plan B, await `any` and task-id hardening, can proceed independently of this plan; a suppressed call returns an existing task id that its checks accept.
- Decision numbers: Plan A takes 69, Plan B 70, this plan 71.
- Parked areas D and E are still to decide and do not depend on this plan.

## Planning Contract

### Key Technical Decisions

- KTD1. **One enforcement point, the agent chooser.** `chooseAgent` (`src/service/delegation-service.ts:615`) applies R2 first, when `catalog.requireAgent` is true: it throws `AgentRequiredError` when `delegation.agent` is undefined, when `catalog.entries.get(name)` is missing, or when that entry has `starter === true`, before the `named === GENERAL_AGENT` branch at line 624 and before the fallback branch at line 631 (which the guard never reaches). With the key off, the function is byte-for-byte as it is. `AgentCatalog` (`agent-config.ts:117`) gains a required `requireAgent: boolean`, read from the project layer only; the global layer already refuses unknown keys (`GLOBAL_LAYER_KEYS`, line 437), which gives AE4 with no new code. `AgentEntry` (line 53) gains `starter?: true`, set by `fillBuiltInAgents` (line 571) on the entries it adds, so a `general` or `fallback` declared in the project file differs from a filled-in one. The one literal catalog outside `agent-config.ts`, `emptyCatalog` at `src/config/agent-setup.ts:361`, gets `requireAgent: false`. Serves R1, R2, R3, R5.
- KTD2. **Stop erasing the explicit `general`.** `mapRequest` (`src/config/tier-words.ts:14`) turns `general`, `delegate` and the empty string into an omitted agent before the service sees them. It now maps only `delegate` and the empty string, so an explicit `general` reaches `chooseAgent`, which already treats it as the default agent when the key is off (identical result, no notice). Its two callers are `mapPiRequest` and the Claude `delegate` handler; the command line already passes `--agent` straight to the service. The one test that pins the old mapping is `test/config/tier-words.test.ts:16`. Serves R2, R3.
- KTD3. **A new error with its own handling.** `AgentRequiredError` (`code = 'agent_required'`) sits next to `UnknownAgentError` (`agent-config.ts:182`). Constructor `(agent: string | undefined, named: string[])`. Message for no agent: `this project requires a named agent; pass agent as one of: <list>`. Message for a refused name: `agent "<name>" is not an agent this project defines; this project requires a named agent: <list>`. `<list>` is the non-starter entry names in file order, each through the existing flatten and cut of `agent-list.ts` (40 characters, exported as `listName`), at most `MAX_LISTED_AGENTS` of them with `and N more` after; `<name>` goes through the same cut. `agent-config.ts` imports the helper at runtime from `agent-list.ts`, which only imports a type back, so no runtime cycle forms. The Claude Code server (`toolError`, `src/mcp/server.ts:143`) returns it as plain text in the branch of `UnknownAgentError` with no pass-back; the command line adds it to `knownError` (`src/cli/cli.ts:73`); pi's `respond` already returns any thrown message as `isError` text. Serves R2, R8.
- KTD4. **Neutral parameter text, one sentence moved.** `AGENT_PARAM_DESCRIPTION` (`agent-list.ts:18`) becomes `Name of an agent in .agents/subzero.yaml, listed in the description of this tool`, which keeps the phrase that `test/pi-parent/extension.test.ts:690` and `test/mcp/server.test.ts:1171` match. The sentence `With no agent it runs the general agent.` moves out of `DELEGATE_DESCRIPTION` (`server.ts:30`) into a separate constant, and is added to the pi description. Both description builders (`subagentDescription`, `extension.ts:40`, and `delegateDescription`, `server.ts:258`) append it only when a new `requiresAgent(projectRoot)` in `agent-config.ts` returns false; it is `lookup(projectRoot).requireAgent` and throws as the other lookups do, which both builders already catch. The static fallback text when the file does not load keeps the sentence, so `DELEGATE_DESCRIPTION` as a whole string and the pi `BASE_DESCRIPTION` prefix tests at `extension.test.ts:184` and `:673` hold. Serves R6.
- KTD5. **Routing off by a separate check, not through `routableTiers`.** `routableTiers` also feeds the tier phrases of the Claude Code `delegate` description, so it stays as it is. In `src/routing/routing.ts`: `routingContext` (line 103) calls `requiresAgent` after the `tiers.length === 0` return and before `lockReady()`, and returns a new `buildRequireAgentNotice()` line (one line, in the style of `buildWarning`: routing is off because `require_agent: true` is set in `.agents/subzero.yaml`, subagents stay on Claude, and `delegate` takes only a named agent); `decideAgentSpawn` (line 250) returns `ALLOW` right after the hook-switch check when `requiresAgent` is true, which skips the deny memory and the pass-back logic. An error from `requiresAgent` falls into the existing catch (a load error warning in `routingContext`, allow in `decideAgentSpawn`). Serves R7.
- KTD6. **"Active" is read from what the service already keeps.** A `WeakMap<Task, { key?: string; identity: string }>` records each task `delegate()` starts, set right after `core.start` and never edited; it holds no ids, so a task that leaves the registry takes its entry with it. Candidates are the task ids of `this.sessions.get(parentSessionId)` (`delegation-service.ts:337`), which `track` fills and empties as turns settle, resolved through `this.registry`. A candidate is active when `task.settledResult === undefined` (the test `runningTurn` and `cancelSession` already use), so a settled task is out at once even before the session set catches up, and a task reopened by `continue` (which calls `track` again, line 742) is back in. A call with no `parentSessionId`, or an empty one (as `cancelSession` treats it), skips the lookup. Serves R9, R12, R13.
- KTD7. **A suppressed call attaches nothing.** It returns `liveReply(existing)` or, when waited, `waitTurn(existing, existing.latest, options)` (the latter marks the existing result collected, as any waited call does). It does not call `attachTurn`, so no `cancelOnAbort`, no `onEvent`, no `onState` and no limiter admission are added, and it does not call `onTask`, which the Claude Code server uses to cancel its own task. pi's `onState` hook that arms a completion notice is not attached either; the first call armed it. Claude's `armWake` for an unwaited suppressed reply throws on the existing marker and is caught by its own `try`, so it adds nothing. The abort rules of the two front ends (Claude's 120-second session cancel, pi's `stopSession`) are outside the service and unchanged (Scope Boundaries). Serves R14.
- KTD8. **The key is checked on the front end and kept in memory.** A new `src/service/task-key.ts` (beside `task-meta.ts` and `priority.ts`) exports `MAX_KEY_LENGTH = 64` and `validateKey(value: unknown): { key: string | undefined } | { error: string }` for the charset `[A-Za-z0-9_.:-]` and length 1 to 64; `undefined` gives `{ key: undefined }`, any other type, an empty string, or a bad character or length gives an error that names the limit and does not echo the value. `mapPiRequest` calls it as it does `validateMeta`; `Delegation.key?: string` is trusted by the service. Nothing is written to `task.json`. Serves R10, R16.
- KTD9. **The match data is exact.** The identity is one string from the resolved agent name (`agent.name`, which carries `:<tier>` when one was requested), `agent.model`, the final `workspace` value, the base commit from Plan A (or none), and the rendered brief (`renderBrief` output, which already holds files, expected output, the reply-size line and Plan A's workspace line). With a key the comparison is `key` alone, within the session, and a task started with no key never matches a keyed call. A call with no key compares identity against every active task of the session, keyed or not, and the earliest started wins. Serves R11, R12.
- KTD10. **R4 sits in the strict load only.** `build()` (`agent-config.ts:450`) throws the `LoadError` of R4 when the project layer's `require_agent` is true and no key of `project.agents` is other than `general` and `fallback`, checked on the project's own entries before `fillBuiltInAgents` runs and only when `options.allowMissingStarter !== true`. The lenient loads (`LENIENT` at line 324, which `loadChildHostOptions` and guided setup use) skip it, so a child run's start is never blocked by it. `addStarterEntries` (`agent-config.ts:952`) validates its result with a strict `buildCatalog`, so init refuses to write into a `require_agent: true` file that has no named agent, with the R4 message; init edits only the lines it adds, so the key and its position survive. The key parse mirrors `enabled` (line 606): a strict boolean, `require_agent must be true or false` otherwise. `Layer` gets `requireAgent: boolean`. Serves R1, R4.
- KTD11. **The lookup, the start and the record are one synchronous run.** `delegate()` is async, and pi runs its tool calls in parallel, so two identical calls reach it at once. The active-match lookup, `core.start`, `attachTurn` (whose `track` fills the session set) and the `WeakMap` write run with no `await` between them; the only awaits after that are `waitTurn`'s. Once Plan A lands, `delegate()` awaits `this.connect()` and its base checks before `core.start`, so the lookup goes after the last of those awaits, directly above `core.start`, and the base is resolved before it (the identity needs the commit). The order in `delegate()` is: empty-brief check, `chooseAgent` (the guard, before any base work), Plan A's base steps, the active-match lookup, `core.start`, `attachTurn`, the record. Serves R9, R12.
- KTD12. **One notice text, built from what the match knows.** `no new task started: <id> is already <queued|running> (matched on key "<key>" | matched as an identical call); this call's brief, files, priority and meta were not used; cancel <id> first to replace it`, where `queued` is `existing.startedAt === null`. The reply carries only this notice (no agent or worktree notice, since nothing started), through the same `{ ...reply, notice }` shape `withFlags` uses. Serves R9, R15.

### High-Level Technical Design

> This illustrates the intended approach and is directional guidance for review, not implementation specification.

Where each rule sits on the path of one call:

```text
front end                     service delegate()                         config
pi mapPiRequest ──────────┐
  validateKey (U6)        │   empty-brief check
  mapRequest (U3)         ├─▶ chooseAgent ──── requireAgent? ─────────▶ catalog.requireAgent
Claude delegate handler ──┤     refuse omitted / unknown / starter        entry.starter
  mapRequest (U3)         │     (AgentRequiredError, no task)             (U2)
subzero run (no mapping) ─┘   [Plan A: resolve and check base]
                              active-match lookup (U5): same session,
                                key ─▶ key only  |  no key ─▶ identity
                                hit ─▶ liveReply / waitTurn(existing), notice, done
                                miss ─▶ core.start ─▶ attachTurn ─▶ record in WeakMap
                              (lookup ... record: no await)

Claude hook (U4):  require_agent ─▶ SessionStart says routing is off; PreToolUse allows
```

### Risks

- A caller that wants the same brief run several times on the same model, such as best-of-N sampling, gets suppression unless it passes distinct keys; the notice says so, and R11 gives the way out.
- A parent with `require_agent: true` and Claude routing loses generic routing; this is the stated behavior, made visible by the SessionStart line.
- A project with `require_agent: true` and no named agent cannot be changed through guided init until a named agent is added by hand, because init validates its result strictly (KTD10).
- A call that matches a keyed task without a key is answered with that task (KTD9); a coordinator that runs keyed tasks and also issues an unkeyed identical call gets the keyed task back.
- The match lives in one process; a second process (another pi session on the same project) never suppresses.
- Tests that change: the `mapRequest` expectation at `test/config/tier-words.test.ts:16`; no test pins the old `AGENT_PARAM_DESCRIPTION` sentence apart from the phrase KTD4 keeps; the `emptyCatalog` literal changes with the new field.

## Implementation Units

### U1. Contracts, decision and docs

- **Goal:** State the guard and duplicate suppression before any code changes.
- **Requirements:** R17, and the behavior of R1 to R16.
- **Dependencies:** None.
- **Files:**
  - `design/agent-config.sigil` (`state` near lines 40-41, where the enabled switch is named: a *require-agent switch* of the project file; `logic` near lines 184-208: it is read from the project layer only, the load error of R4, `fill each default agent` marks the ones it fills as *starter*; `constraints` near lines 312-330: the global file refuses it like any key outside its list; interface near lines 686-745: *requires agent* is provided to the callers that build descriptions and the hook)
  - `design/delegation-service.sigil` (`state` near lines 49-54: a delegation holds an optional *key*; `logic` near lines 224-240: the agent choice refuses under the switch before the fallback rule, and a new paragraph for the active-match lookup, its order after the base steps, and the notice; `constraints` near lines 462-475: the sentence that a name no entry holds runs the fallback agent gains "unless the switch is on", and a suppressed call attaches nothing; `cases` near lines 575-593 and 630-645: the guard and duplicate cases of AE1, AE2, AE8 to AE12 and AE15)
  - `design/pi-extension.sigil` (lines 160-166: the description names the default agent only without the switch; lines 176-186: "so that an agent alias names the general agent" becomes "so that the alias `delegate` and the empty name name no agent", the *key* argument and its refusal; `cases` near line 382: the refusal under the switch)
  - `design/claude-mcp-server.sigil` (lines 228-236: the same mapping change; lines 301-318: the refusal under the switch is a tool error that names the named agents, with no pass-back; lines 450-455: the description case for the switch)
  - `design/claude-routing-hooks.sigil` (lines 119-129 SessionStart flow: under the switch add one line saying routing is off because the project requires a named agent, which ends the flow, placed before the lock-utility step; lines 131-152 Agent spawn flow: allow when the switch is on; lines 289-290: the constraint next to "When the hook switch is off")
  - `design/cli.sigil` (lines 34-46: `run` with no agent name runs the general agent only without the switch, and is refused with it; line 189-195: the case)
  - `docs/decisions.md` (decision 71 after the highest decision, with a `Plan:` link as decision 68 has)
  - `docs/configuration.md` (line 75 top-level keys gain `require_agent`; a `### require_agent` subsection after `### fallback` at line 205; the routing section at line 419 says the hook allows every spawn under the key; the errors table at line 899 gains the R4 message, the `agent_required` message and the duplicate notice)
  - `docs/design.md` (lines 34-35, 505 and 514: the general agent, fallback agent and `subzero run` rows say they hold without the key; line 627: the redirect hook allows under the key)
  - `README.md` (lines 282-286, the named-agents limits: "goes to `general`" and "A misspelled name runs `fallback`" gain "unless `require_agent: true`"; one short paragraph after the Named agents example for the key and for `key`)
  - `CHANGELOG.md` (one entry under `## Unreleased (v0.2)`, after the last entry)
  - `test/release/configuration-doc.test.ts` (add `'require_agent'` to the key list at line 294, so the doc must name it)
- **Approach:**
  - Write decision 71 in the style of decision 66: where, what, and why, citing the rejected alternative of each Key Decision above; it says it narrows decisions 16 and 19 for projects that opt in, and states the best-of-N consequence and its way out (distinct keys).
  - Decision number: write the next free number after the highest in `docs/decisions.md`. This plan calls it 71 because Plan A reserves 69 and Plan B reserves 70; if either is absent when you work, use the next free number and say so in the decision. Use the same number in the changelog, the design files and the Definition of Done check.
  - Say in the routing design that routing is off under the guard and that `routableTiers` is unchanged.
  - Keep the pins of `test/release/configuration-doc.test.ts` (lines 89-158, 199, 282-303) and `test/release/docs.test.ts` (lines 91-110) true; `Unknown top-level keys are ignored, not rejected` stays, since `require_agent` is now a known key.
- **Patterns to follow:** decisions 65 and 66 in `docs/decisions.md`; the optional-timeout changelog entry; how `docs/plans/2026-12-04-1256-feat-pi-await-wait-and-queued-status-plan.md` U1 edits the same design files.
- **Test scenarios:** Test expectation: none beyond the one key-list assertion above -- documentation only. `test/release/docs.test.ts` and `test/release/configuration-doc.test.ts` pin some wording, so they run with the rest of the suite.
- **Verification:** The design files, the docs and decision 71 agree with R1 to R17 and none says an omitted agent always runs `general`. Run `npx vitest run test/release`.

### U2. The `require_agent` key

- **Goal:** Read the key from the project file, validate it, and mark starter agents.
- **Requirements:** R1, R4; KTD1, KTD10.
- **Dependencies:** U1.
- **Files:**
  - `src/config/agent-config.ts` (`AgentEntry.starter` at line 53; `AgentCatalog.requireAgent` at line 117; `Layer.requireAgent` at line 422; the parse next to `enabled` in `parseLayer` at line 606 and the returned layer at line 664; `build()` at line 450 for the R4 check and the returned catalog; `fillBuiltInAgents` at line 571; a new exported `requiresAgent(projectRoot)` after `getRouting` at line 927)
  - `src/config/agent-setup.ts` (`emptyCatalog` at line 361 gets `requireAgent: false`; no other change, since init splices only the lines it adds)
  - `test/config/agent-config.test.ts` (the `enabled` tests at lines 713-721 and the global-key test at lines 633-645 are the patterns; `projectWith`, `withGlobal`, `errorOf` and `GLOBAL_TIERS` exist there)
  - `test/config/agent-setup.test.ts` (the `addStarterEntries` tests)
- **Approach:**
  - `parseLayer` accepts `require_agent` as a strict boolean (`require_agent must be true or false`, like `enabled`) in both layer kinds; the global layer never reaches it because its key list refuses it first. `build()` reads it from the project layer only.
  - R4 follows KTD10: in `build()` after `entries` is built from `project.agents`, before `fillBuiltInAgents`, only when `allowMissingStarter` is not true; the message names `require_agent`, says that the project defines no named agent beyond `general` and `fallback`, and names the agent file.
  - `fillBuiltInAgents` sets `starter: true` on each entry it adds.
  - `requiresAgent(projectRoot)` returns `lookup(projectRoot).requireAgent`.
- **Patterns to follow:** the `enabled` parse and its tests; `configuredTierNames` as a lookup helper.
- **Test scenarios:**
  - Covers AE4. The global file with `require_agent` fails with the "holds only" message naming the file and the key (add the key to the list at `agent-config.test.ts:635`).
  - Covers AE3. `require_agent: true` with only `general` and `fallback` declared, and with no agents at all, is a load error that names the key; the same text loaded with `allowMissingStarter: true` does not throw.
  - A non-boolean `require_agent` (`"true"`, `1`, empty) is a load error that names the project file; an absent key gives `requireAgent === false`; `true` with a named agent gives true.
  - A `general` declared in the project file has no `starter` mark, and a filled-in one has `starter: true` (the existing test at line 748 is the setup).
  - `requiresAgent` is false for a project with no file and a global medium, and true for a project that sets it.
  - A guided init write (`addStarterEntries`) into a file that holds `require_agent: true` and a named agent adds the missing starter entries, keeps the `require_agent` line byte-identical and in place; into one with no named agent it refuses with the R4 message and writes nothing.
- **Verification:** The catalog says `requireAgent` and which agents are starters, no write drops the key, and `npm run typecheck` is clean (the `emptyCatalog` literal compiles). Run `npx vitest run test/config`.

### U3. The guard at the agent chooser

- **Goal:** Refuse an omitted, undefined-by-the-project or unknown agent under the key, on every front end.
- **Requirements:** R2, R3, R5, R6, R8; KTD1 to KTD4.
- **Dependencies:** U2.
- **Execution note:** Test-first for the three refusals in the service test file (omitted, built-in `general`, typo), since they pin the rule every front end shares.
- **Files:**
  - `src/config/tier-words.ts` (`mapRequest` at line 14)
  - `src/config/agent-config.ts` (`AgentRequiredError` after `UnknownAgentError` at line 182)
  - `src/config/agent-list.ts` (`AGENT_PARAM_DESCRIPTION` at line 18; export the flatten-and-cut as `listName`)
  - `src/service/delegation-service.ts` (`chooseAgent` at line 615; the doc comment of `delegate` at line 486 names the new error)
  - `src/pi-parent/extension.ts` (`subagentDescription` at line 40)
  - `src/mcp/server.ts` (`DELEGATE_DESCRIPTION` at line 30, `delegateDescription` at line 258, `toolError` at line 143)
  - `src/cli/cli.ts` (`knownError` at line 73, the `run` usage line at line 61 and the header comment at line 8)
  - `test/config/tier-words.test.ts` (line 16 changes)
  - `test/config/agent-list.test.ts`
  - `test/service/delegation-service.test.ts` (the `recording` helper at line 521 and the fallback-notice test at line 596 are the patterns; `service()` at line 12)
  - `test/pi-parent/extension.test.ts` (the description tests at lines 184, 673 and 690; `start(WITH_BUILDER)`)
  - `test/mcp/server.test.ts` (`connect`, `WITH_BUILDER` at line 82, the general test at line 536, the schema test at line 1171)
  - `test/cli/cli.test.ts` (the `run` tests at lines 61 and 85)
- **Approach:**
  - `chooseAgent` follows KTD1; the thrown `AgentRequiredError` carries the non-starter entry names (KTD3). It runs before any other step that could make a task or touch a base.
  - `mapRequest` keeps `general` (KTD2) and still maps `delegate` and the empty string to omitted. The command line passes the name as typed, so under the key `--agent delegate` is refused as an unknown name, which is the same refusal.
  - The two description builders add the default-agent sentence only when `requiresAgent` is false (KTD4); `DELEGATE_DESCRIPTION` stays the whole static string for the broken-file path.
  - `toolError` adds `AgentRequiredError` to the plain-text branch of `UnknownAgentError`, so it carries no `PASS_BACK`; `knownError` adds it; the `run` usage and header say `--agent` is required under the key.
- **Patterns to follow:** how `UnknownAgentError` is handled in `src/mcp/server.ts` and `src/cli/cli.ts`; the tests that pin the unknown-agent fallback notice (`test/service/delegation-service.test.ts:596`, `test/cli/cli.test.ts:61`).
- **Test scenarios:**
  - Covers AE1. With the key, an omitted agent is refused with the named agents listed and `store.list()` empty; without the key it runs `general` with no notice.
  - Covers AE2. `general` and `fallback` are refused when the project does not declare them and allowed when it does; a typo is refused and does not run `fallback`; an omitted agent is refused even when `general` is declared; `delegate` through pi and Claude is refused as omitted.
  - A long or control-character agent name in the refusal, and a long agent entry name in the list, are flattened and cut to 40 characters; more than 10 named agents show `and N more`.
  - Covers AE5. `subzero run` with no `--agent` is refused under the key (stderr names the key's rule, exit code non-zero) and runs `general` without it.
  - Covers AE6. The pi and Claude Code descriptions under the key do not contain `general agent` as a default; without it they do; the parameter text is the same sentence in both cases and still matches `listed in the description of this tool`.
  - Covers AE7 (part). A refused `delegate` on Claude Code is `isError: true` text with no `passback` and no `subzero failed:` prefix, while a tier error still has the pass-back.
  - The `mapRequest` tests change: `general` passes through (`tier-words.test.ts:16`), `delegate` and the empty string map to omitted; an explicit `general` through pi and Claude with the key off still records `general` with no notice (`delegation-service.test.ts:544` and `server.test.ts:542` keep passing).
- **Verification:** One rule holds on all three front ends, and without the key every existing behavior is as before. Run `npm run typecheck` and `npx vitest run test/config test/service test/cli test/pi-parent test/mcp`.

### U4. Claude Code routing under the guard

- **Goal:** Switch generic routing off for a project that requires a named agent, and say so.
- **Requirements:** R7; KTD5.
- **Dependencies:** U2.
- **Files:**
  - `src/routing/routing.ts` (`routingContext` at line 103, `decideAgentSpawn` at line 250, a new `buildRequireAgentNotice` beside `buildLockWarning` at line 91)
  - `test/routing/routing.test.ts` (the `routingContext` tests from line 119 and the spawn-decision tests; `project`, `config`, `tier` and `useGlobalConfig` helpers exist there)
  - `test/routing/agent-hook.test.ts` (the hook entry, to prove an allow reaches the output)
- **Approach:**
  - Per KTD5: the notice line is returned by `routingContext` only when the project would otherwise route (`tiers.length > 0`), ahead of the lock-utility check, since the hook allows everything anyway; `decideAgentSpawn` allows when the key is on, before reading the deny memory or the marker.
  - `routableTiers`, `buildRoutingText` and the tier phrases of the `delegate` description are not touched.
- **Patterns to follow:** `buildWarning` and `buildLockWarning` for the wording style of a routing-off line.
- **Test scenarios:**
  - Covers AE7. Under the key `routingContext` returns the line that names `require_agent` and not the routing text, also when the lock utility is missing (`() => false`); without the key the text is as before.
  - Under the key a generic spawn that the alias table would deny (no `subagent_type`, model `sonnet`, a live readiness marker) is allowed and the deny memory stays empty; a pass-back spawn is allowed too.
  - A project that would not route anyway (no routable tier word) still gets no line, and a broken file still gets the load-error warning.
  - A `require_agent: true` file with no named agent gives the load-error warning from `routingContext` (R4 reaches the hook as the other load errors do).
- **Verification:** A generic spawn is never denied under the key, and the reason reaches the parent. Run `npx vitest run test/routing`.

### U5. Duplicate suppression in the service

- **Goal:** Return the existing task for a matching active call, owning nothing.
- **Requirements:** R9, R11, R12, R13, R14, R15, R16; KTD6, KTD7, KTD9, KTD11, KTD12.
- **Dependencies:** U1, U3, and Plan A for the base commit (stop condition).
- **Execution note:** Test-first for the same-moment case of AE15, which the synchronous run of KTD11 exists to satisfy.
- **Files:**
  - `src/service/delegation-service.ts` (`Delegation.key` at line 28; the `WeakMap` beside the other maps at line 335; `delegate` at line 490; a private match helper and the notice builder near `liveReply` at line 641)
  - `test/service/delegation-service.test.ts` (`recording` at line 521, `manualPort` from `test/helpers.ts:218`, `started[0]!.settle()` as the way to end a task)
- **Approach:**
  - After Plan A's base steps and directly above `core.start`, `delegate()` builds the identity (KTD9) and, when `parentSessionId` is a non-empty string, looks for an active match (KTD6). A hit returns `liveReply(existing)` or `waitTurn(existing, existing.latest, options)` with the notice of KTD12, and calls neither `attachTurn` nor `onTask`.
  - A miss starts the task as today and writes `{ key, identity }` into the `WeakMap` right after `core.start`, with no `await` from the lookup to that write (KTD11).
- **Patterns to follow:** `attachTurn`, `liveReply` and `waitTurn`; the notice flags in `delegate`.
- **Test scenarios:**
  - Covers AE8. A second call with the same key and a different brief returns the first task and the notice, and the store holds one task.
  - Covers AE9. Same agent, model, workspace, base and brief returns the first task; a different model, a different `files` list and a different workspace each start a second.
  - Covers AE10. Same brief with different keys starts two tasks; a keyed call does not match an unkeyed task, and an unkeyed identical call matches the earliest keyed one.
  - Covers AE11. After the first task settles, even with a failure or an uncollected result, the same call starts a new task; a cancelled task (`svc.cancel`) is replaced by the same call.
  - A settled task reopened by `svc.continue` suppresses a matching call while the new turn runs and stops when it settles.
  - A queued task (a model with a parallel limit of 1, the second call queued) suppresses a third matching call, and the reply is `queued` with its place.
  - Covers AE12. Aborting the signal of a suppressed waited call does not cancel the existing task, `onTask` is not called, and a waited duplicate returns the existing result once it settles and marks the turn collected.
  - Covers AE14. A call with no session, and one with an empty session id, starts its own task each time; a matching call from another session starts its own task.
  - Covers AE15. `Promise.all` of two identical `delegate()` calls starts one task and both replies name it.
  - The notice names the task, says queued or running, says `matched on key "a4"` or `as an identical call`, lists the ignored fields and gives the cancel-first advice; a suppressed reply has no worktree or agent notice.
  - A suppressed call writes nothing to the store (`task.json` of the first is unchanged, no second index line).
- **Verification:** A suppressed call changes nothing about the existing task, and a settled task never suppresses. Run `npm run typecheck` and `npx vitest run test/service`.

### U6. The `key` argument on pi

- **Goal:** Let a pi coordinator say which tasks count as the same.
- **Requirements:** R10, R16; KTD8.
- **Dependencies:** U5 (the service reads `Delegation.key`), U3 (same extension file).
- **Files:**
  - `src/service/task-key.ts` (new)
  - `src/pi-parent/request.ts` (`PiRequest.key` at line 7; `mapPiRequest` at line 25, after the `meta` check)
  - `src/pi-parent/extension.ts` (the `subagent` schema at line 201: a `key` optional string with a description that says it names the task, so a repeat call while it runs returns it, and that distinct keys start distinct tasks)
  - `test/service/task-key.test.ts` (new, modeled on `test/service/task-meta.test.ts`)
  - `test/pi-parent/request.test.ts`
  - `test/pi-parent/extension.test.ts`
  - `test/mcp/server.test.ts` (the schema test)
- **Approach:**
  - `validateKey` follows KTD8; `mapPiRequest` returns `{ error }` for a bad key before building the delegation and adds `key` to the delegation only when set, so the existing `toEqual` shapes in `request.test.ts` hold.
  - Claude Code's `delegate` schema, `argumentError` table and handler are not changed.
- **Patterns to follow:** `validateMeta` and `parsePriority`, and their tests.
- **Test scenarios:**
  - Covers AE13. A key of 65 characters, an empty key, a key with a space, a non-string key and one with a newline are refused with the limit named and the value not echoed; `a4`, `leaf-2.a:1` and exactly 64 characters pass.
  - Covers AE8. A pi call with a key reaches `svc.delegate` with `key` set (through the fake pi API of `test/pi-parent/fake-pi-api.ts`); a second pi call with the same key while the first runs returns the first task id with the notice in its text.
  - The `subagent` schema holds `key` as an optional string, and the Claude Code `delegate` schema does not.
- **Verification:** A bad key never reaches the service, and a good one reaches it unchanged. Run `npm run typecheck` and `npx vitest run test/service test/pi-parent test/mcp`.

## Verification Contract

| Check | Command | Applies to |
|---|---|---|
| Types | `npm run typecheck` | U2 to U6 |
| Config, service and CLI tests | `npx vitest run test/config test/service test/cli` | U2, U3, U5, U6 |
| Front-end and routing tests | `npx vitest run test/pi-parent test/mcp test/routing` | U3, U4, U6 |
| Docs tests | `npx vitest run test/release` | U1 and after any docs edit |
| Full suite | `npm test` | all |
| Design alignment | The Sigil skills for each named component: `sigil:sigil-compute-design` (`sigilc check` for design claims) over the six edited design files, then `sigil:sigil-compute-align` for AgentConfig, DelegationService, PiExtension, ClaudeMcpServer, ClaudeRoutingHooks and Cli; accept `Coherent` and `Converged` | U1 to U6 |

## Definition of Done

- R1 to R17 hold, and AE1 to AE15 are covered by passing tests.
- `npm run typecheck` and `npm test` pass.
- With `require_agent` absent, every behavior of agent selection, descriptions and routing is as before apart from the neutral parameter text and the moved default-agent sentence.
- A suppressed call changes nothing about the existing task, and nothing about duplicate suppression is written to the store.
- Decision 71, the six design files, `docs/configuration.md`, `docs/design.md`, `README.md` and the changelog agree with the code.
- No abandoned-attempt code is left in the diff.

## Sources

- `src/service/delegation-service.ts` — `chooseAgent` (615), `delegate` (490), `attachTurn` (525), `waitTurn` (555), `liveReply` (641), `track` (415), the `registry` and `sessions` maps (335-337), `continue`'s `track` call (742).
- `src/config/agent-config.ts` — `AgentEntry` (53), `AgentCatalog` (117), `UnknownAgentError` (182), `GLOBAL_LAYER_KEYS` (437), `LENIENT` (324), `build` (450), `fillBuiltInAgents` (571), the `enabled` parse (606), `getRouting` (927), `addStarterEntries` (952).
- `src/config/tier-words.ts` — `mapRequest` (14); `src/config/agent-list.ts` — `AGENT_PARAM_DESCRIPTION` (18), the flatten and cut rules; `src/config/agent-setup.ts` — `emptyCatalog` (361), `strictCatalogOf` (274).
- `src/routing/routing.ts` — `routingContext` (103), `decideAgentSpawn` (250); `src/mcp/server.ts` — `DELEGATE_DESCRIPTION` (30), `toolError` (143), `delegateDescription` (258), the delegate handler and its `onAbort` (289-376); `src/pi-parent/extension.ts` — `subagentDescription` (40), the `subagent` schema and `execute` (201-250); `src/pi-parent/request.ts` — `mapPiRequest` (25); `src/cli/cli.ts` — `knownError` (73), `run` (347).
- `docs/decisions.md` decisions 16, 19, 22, 65, 66 and 68; Plan A for the base contract (`Delegation.base`, `Worktrees.resolveBase`, decision 69) and Plan B for decision 70.
- The `q-fleet-egg` swarm runs on commit `e1a5ddc` that showed the bypass and the repeated `a4` spawns.
