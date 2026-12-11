---
title: Per-Agent Child Launch Settings - Plan
type: feat
date: 2026-11-25
topic: per-agent-child-launch-settings
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Per-Agent Child Launch Settings - Plan

## Goal Capsule

- **Objective:** An extension a user trusts, `pi-egg-memory` first, knows which subzero agent and task it runs inside and loads only in the agents that want it. egg_mind's author and critic separation then holds against model drift, and the parent never has to restate roles in prompts.
- **Means:** One child-environment builder sets the identity variables (KTD1, KTD2). Named extensions in the global file are resolved by the pi driver at the start of each child run (KTD3, KTD4, KTD5). The docs state what offline mode does (R12).
- **Authority:** This plan's Product Contract, then decision 63 in `docs/decisions.md` (written by U1), then `design/*.sigil`, then the Planning Contract, then the code. This plan covers area B of the six additions requested for `pi-egg-memory`. Areas A, C and D are not active scope (see How This Work Fits Together).
- **Execution profile:** A code change across config, launch, driver, task core, delegation service, CLI and docs. U1 updates the decision record and contracts before any code changes, following the repo's order of authority. The scripted fake pi starts logging the identity variables (U4).
- **Stop conditions:** Stop and ask if a settled decision proves infeasible in code. Also stop if reading child host options at every run start (KTD5) breaks the existing continue, steer or held-message tests in a way that is not a test-fixture update.
- **Open blockers:** None.
- **Who finishes:** `ce-work` implements U1 to U7. A person runs the live checks in the Verification Contract on both parents.

---

## Product Contract

### Summary

Every pi child that subzero starts for a task gets three environment variables: `SUBZERO_AGENT_NAME`, `SUBZERO_TASK_ID` and `SUBZERO_PROJECT_ROOT`. An extension uses them to stamp author and actor itself and to hide tools by role. The global file gets named extensions next to the existing always-on list, and an agent in the project file opts into them by name. Children stay offline, and the docs state that offline mode does not block network use by extensions or bash.

### Problem Frame

egg_mind enforces a rule that a critic never passes work its own author wrote. Today a child cannot learn who it is from subzero: the only variables subzero adds are `PI_OFFLINE` and `PI_TELEMETRY` (`src/pi/launch.ts`). So the model itself would have to pass `actor: "critic"`, and a builder model can claim to be the critic as easily.

Extensions have a second gap. They come only from the global file, and each one loads into every pi child (`src/pi/launch.ts`, `docs/configuration.md` "Global file only"). `pi-egg-memory` would load into explorers and one-off general tasks that have no business writing egg state. The rule that keeps extension paths out of the project file is deliberate: a cloned repository must not be able to load code into your children. Any fix has to keep that rule.

Children also always launch with `--offline` and `PI_OFFLINE=1`. Users attaching a web-fetch extension to a research agent cannot tell whether offline mode disables it.

<!-- ce-section: work-relationships -->
### How This Work Fits Together

This plan covers area B: per-agent child launch settings, which were items 2 and 6 of the six requested additions. The breakdown below reflects current understanding, not a committed roadmap.

- A. Worktree isolation per child: an isolated git worktree for each child that writes, with its branch and commit in the result. Decision D8 already chose `workspace: worktree` for parallel writers.
  - Depends on this plan: it reuses `SUBZERO_PROJECT_ROOT` (R1) so a child inside a worktree still finds the one shared egg state file.
- C. Coordination for the parent: priority above `models.parallel`, or visible free slots, plus a structured completion event with user metadata such as a goal id.
  - Can proceed independently of this plan.
  - Shares: a later completion event may carry the same agent name and task id that R1 defines.
- D. Listing named agents and their descriptions in the `subagent` and `delegate` tool descriptions.
  - Can proceed independently of this plan.
- Still to decide: a signed identity token that would close the bash bypass (see Key Decisions). It extends R1 to R5 without renaming them.

### Actors

- A1. Agent-file author: writes `.agents/subzero.yaml` for a project, which is committed and shared with teammates.
- A2. User: owns the global `~/.agents/subzero.yaml` and decides which extension code is trusted.
- A3. Extension: code such as `pi-egg-memory` that loads into a pi child and reads its identity at startup.
- A4. Child model: the model inside a child. It may have bash and must not be able to change the identity the extension read.

### Key Decisions

- **Identity comes from environment variables now; tamper resistance comes later.** A child with bash can still bypass the extension by writing egg state directly. That is a known gap, not a requirement of this plan. Governs R1, R5. (session-settled: user-directed — chosen over requiring resistance to deliberate bypass now, through a signed token or subzero brokering state writes: stamping through the extension covers model drift today, and a token can be added later without breaking callers)
- **The project file picks extensions by name from the user's global set.** The project file never holds a path, so the rule that a repository cannot load code into your children still holds. Governs R6, R9. (session-settled: user-directed — chosen over project-file paths behind the not-yet-built trust step (P16), and over project-file paths with no gate: a repository should only be able to pick from code the user already trusts)
- **The always-on list stays, and named extensions are added beside it.** Existing global files keep working unchanged. Governs R7. (session-settled: user-directed — chosen over a per-entry always flag on one map, and over making every extension opt-in: no breaking change, and personal safety extensions stay global)
- **The three variables are agent name, task id and project root.** The root ships now even though it equals the child's working directory today, so egg_mind's contract does not change when worktrees (area A) land. Governs R1. (session-settled: user-directed — chosen over name and task only, and over also adding parent session and turn: the root is needed soon, while parent session and turn have no consumer yet)
- **A missing named extension fails that agent's tasks only.** A critic never runs without the extension that stamps its identity, and the rest of the config keeps working. Governs R10, R11. (session-settled: user-directed — chosen over running without it and warning, and over refusing to load the whole config: an unstamped critic defeats the point, and one teammate's missing entry should not stop every agent)
- **A continued task resolves its extension names against the current global file.** The task keeps the agent definition it started with, but the global file is read again at the start of each of its runs. Governs R11.
- **Item 6 becomes documentation and a live check, not a new setting.** Offline mode never blocked what research agents need, so a per-agent switch would add a setting with nothing to switch. Governs R12, R13.

### Requirements

**Child identity**

- R1. Every pi child run of a task starts with `SUBZERO_AGENT_NAME`, `SUBZERO_TASK_ID` and `SUBZERO_PROJECT_ROOT` in its environment. They hold the agent's name as the agent file gives it (`general` and `fallback` included), the task id, and the project root subzero resolved.
- R2. Subzero's values replace any variable of the same name inherited from the parent's environment.
- R3. Every turn of a task, including a continued or resumed one, starts with the same three values.
- R4. Runs that belong to no task, such as the model check and probes, carry none of the three variables.
- R5. The three variable names and their meanings are a documented, stable contract for extension authors, and leave room to add an integrity token later without renaming them.

**Extensions per agent**

- R6. The global file can define named extensions, each a name for one extension file, in addition to the existing always-on list.
- R7. The existing always-on list keeps its current meaning: each file in it loads into every pi child run.
- R8. An agent in the project file can list extension names, and its children load the always-on list plus the named extensions.
- R9. The project file can name extensions but never give a path, and the existing load error for a `hosts` key in the project file stays.
- R10. When an agent lists a name the global file does not define, or whose file does not exist, delegating to that agent fails with an error that names the extension and the global file. Other agents keep working and the config still loads.
- R11. A continued task loads the extension names its agent listed when the task started, resolved against the global file as it is at each turn. R10 applies to each turn.

**Network and offline**

- R12. Children keep launching in offline mode. The configuration docs state that offline mode stops only pi's package installs and updates, model catalog refresh, version check and helper binary downloads, and does not stop network calls from extensions or bash.
- R13. A live check confirms that a network-using extension listed on an agent can reach the network from inside a child.

### Acceptance Examples

- AE1. **Covers R1, R8.** **Given** the global file defines `egg-memory`, and the project's `builder` and `critic` list it but `explorer` does not, **when** the parent delegates to `critic`, **then** the child loads the always-on extensions plus `egg-memory` and sees `SUBZERO_AGENT_NAME=critic`. **When** the parent delegates to `explorer`, **then** `egg-memory` does not load.
- AE2. **Covers R10.** **Given** a teammate's global file does not define `egg-memory`, **when** they delegate to `critic`, **then** no child starts and the error names `egg-memory` and their global file. Delegating to `explorer` still works.
- AE3. **Covers R2.** **Given** the parent process already has `SUBZERO_AGENT_NAME=builder` in its environment, **when** it delegates to `critic`, **then** the child sees `critic`.
- AE4. **Covers R11.** **Given** a `critic` task finished its first turn with `egg-memory` loaded, **when** the user removes `egg-memory` from the global file and the parent continues the task, **then** that turn fails with R10's error. **When** the user instead points `egg-memory` at a new file, **then** the turn loads the new file.
- AE5. **Covers R9.** **Given** a project agent lists `./tools/evil.ts` as an extension, **then** it is treated as a name, and since no global entry has that name, delegation fails per R10. Nothing loads from the repository path.
- AE6. **Covers R1, R3.** **Given** a `critic` task with task id `sz-abc123`, **when** the parent sends a follow-up that starts a second turn, **then** that turn's child sees `SUBZERO_TASK_ID=sz-abc123` and `SUBZERO_AGENT_NAME=critic` again.

### Success Criteria

- In a `pi-egg-memory` session with no role text in the parent's prompts, a builder child's egg writes carry `author: builder` automatically, and only a critic child is offered `pass_critic`.
- The behavior is the same whether the parent is Claude Code or pi, because both start children through the same pi driver.

### Scope Boundaries

- Worktree isolation, priority or slot visibility, structured completion events, and listing agents in the tool description (areas A, C and D) are not in scope.
- Tamper resistance against a child that bypasses the extension through bash, whether a signed token or brokered state writes, is deferred.
- Free-form environment variables per agent in the project file are not accepted. A variable such as `NODE_OPTIONS` can load code, so this would reopen the hole R9 keeps closed.
- The repository trust step for the project file (P16) is not part of this work.
- No new setting turns network access on or off per agent.
- Parent session and turn number are not exposed as variables.

#### Deferred to Follow-Up Work

- Reporting a name that is missing from the global file earlier, in `/subzero` status, guided init or `subzero config check`, before any delegation fails on it.

### Dependencies / Assumptions

- `pi-egg-memory` reads the three variables when it loads. It treats a missing `SUBZERO_AGENT_NAME` as "not a subzero child" and maps agent names to egg roles. That work is in `pi-egg-memory`, not subzero.
- The critic check keys on an agent name that the project file chooses. A repository could name its builder `critic`. That is accepted at the chosen trust level.
- The offline-mode behavior in R12 was read from the installed pi package (`dist/main.js`, `dist/core/package-manager.js`, `dist/utils/tools-manager.js`). A later pi release could change it, and R13's live check guards against that.
- The design contract for the pi driver requires `PI_OFFLINE` and `PI_TELEMETRY` to be present but does not forbid other variables. The code and tests that pin exactly those two variables will change.

### Sources / Research

- `src/pi/launch.ts`: `CHILD_ENV`, `piExtensionsOf`, `childRpcArgs` (`-e` for every extension), `launchArgs` (`--name subzero:<agent>:<task>`), `attachCommand`.
- `src/config/agent-config.ts`: `AGENT_KEYS`, `validateAgent`, `resolveAgent` (names a tier run `<entry>:<tier>`), `fillBuiltInAgents`, the load error for `hosts` in the project file, `validateChildHostOptions`, `loadChildHostOptions`, `globalFile`.
- `src/core/task-core.ts`: `Task.setChildHostOptions`, `Task.requestFor`, `Turn.startRun`, `openFollowOn`, `TaskCore.load` (agent frozen from the record).
- `src/service/delegation-service.ts`: `chooseAgent`, `delegate`, `adoptAutoTurn` (auto-opened turns skip any config reload), `continueNow` with `beforeNewTurn`, `ModelLimiter`.
- `src/pi/driver.ts`: `PiChildRun.main` (extension problem becomes `failed('error')` before spawn), `spawnChild`, and the non-task spawns: `sessionExport`, `prerequisites`, `piVersion`, `PiProbe`.
- `src/store/task-store.ts`: `TaskJson.agent` is stored whole, and the store lives at `<projectRoot>/.agents/subzero`, so a task's project root cannot change between turns.
- pi 1.5.2 `dist/core/package-manager.js` `resolveExtensionSources`: the same `-e` path string loads once, but two spellings of one file both load.
- `docs/configuration.md` (`hosts.pi.extensions`, environment variables, Not supported yet), `docs/target-claude-pi.md` (the `--offline` row), `docs/decisions.md` (D8, D14, D18, P16, P21).

---

## Planning Contract

**Product Contract preservation:** Restructured, with no scope change. The Outstanding Questions were answered by KTD3, KTD9 and KTD6, and the early-reporting question moved to Deferred to Follow-Up Work. The Key Decision on continued tasks no longer claims that the always-on list is already re-read on every turn, because research showed it is re-read only on `continue`. R10's "delegating fails" is met by a failed task that never starts a child (KTD4).

### Key Technical Decisions

- KTD1. **The agent-name variable carries the bare entry name.** `resolveAgent` names a tier run `<entry>:<tier>`, and agent names are free text, so the name cannot be split safely. The resolved definition therefore carries the entry name as its own field, and the task record stores it. When the parent asks for an unknown agent, the run reports `fallback`. Governs R1, R3. (session-settled: user-approved — chosen over passing the recorded definition name, which carries the tier suffix: an extension's role map would miss `critic:large`)
- KTD2. **One builder makes the environment for every pi spawn.** It starts from the inherited environment, removes the three identity variables, adds `CHILD_ENV`, and adds identity only for a task run or an attach. Every spawn site uses it: child runs, probes, the model check, prerequisites, the version check and session export. The launch spec records the three names with the `CHILD_ENV` names. Subzero never reads the three variables as inputs, which keeps `SUBZERO_PROJECT_ROOT` apart from the `SUBZERO_PROJECT_DIR` input. Governs R1, R2, R4.
- KTD3. **Named extensions live under `hosts.pi` as `named_extensions`, and the agent field is `extensions`.** The `hosts.pi` map keeps its existing owner: the pi driver interprets it, and the config layer treats `hosts` as opaque. Its keys are names matching `[a-z0-9][a-z0-9._-]*` and its values are absolute file paths. A malformed map is a problem for every pi run, as a malformed always-on list is today, because it is the user's own file. The agent field is a list of non-empty strings with no duplicates, and any other shape is a load error. Any string of the right shape is accepted and resolved per KTD4. Governs R6, R8, R9.
- KTD4. **Names are resolved in the pi driver at the start of each child run, before spawn.** This is the same step where always-on problems are caught today. A name the map lacks, or a file that does not exist, fails the run with failure kind `error`. The message names the extension and the global file path, and adds a hint that extensions are given by name, not path, when the item contains `/` or starts with `.` or `~`. No new failure kind is added. Governs R10, R11. (session-settled: user-approved — chosen over refusing the `delegate` call itself: a returned task id keeps Claude Code from passing the work back to its own Agent tool, and one check point covers delegate, continue, queued and auto-opened turns)
- KTD5. **Child host options are read fresh at each run start.** `Task` gets a provider from the service in place of the snapshot that `setChildHostOptions` set. `requestFor` calls the provider, which reads only the global layer. If the global file fails to load at that point, the run fails with the load error. `continue` keeps its configuration check. This also fixes the existing gap where auto-opened and queued turns used stale always-on options. Governs R11.
- KTD6. **Always-on files load first, then the agent's named files.** Each list keeps its own order, and duplicates are removed by real path with the first occurrence kept. pi already loads a repeated path string once. Removing duplicates by real path also catches a symlink and a named entry that repeats an always-on file. Governs R7, R8.
- KTD7. **Old task records read as having no named extensions.** A record with no extension list continues with the always-on list only. A record with no entry name uses its definition name. Governs R11.
- KTD8. **`subzero attach` sets `CHILD_ENV` and the task's identity.** Attach still replays the recorded extension flags, as it does today. In non-interactive mode it prints the environment assignments with the command. Governs R1, R3. (session-settled: user-approved — chosen over stripping identity on attach: a person who attaches acts inside that agent's session)
- KTD9. **The reserved `general` and `fallback` agents may list extension names** when the project file defines them. The built-in fills have none. Governs R1, R8.
- KTD10. **Named extensions take no part in the model listing or the model check.** These checks use always-on files only, as they do today. An extension that registers a model provider belongs in the always-on list, and the docs say so. Governs R4.
- KTD11. **Mixed subzero versions are documented, not tolerated.** Older builds reject `named_extensions` under `hosts.pi` and the `extensions` agent field, and no placement exists that older builds would accept. When the Claude Code plugin and the pi package share these files, both must run this version or later. (session-settled: user-approved — chosen over a key placement that older builds would tolerate: none exists)

### High-Level Technical Design

Where each value comes from on every run of a task:

```mermaid
flowchart TB
  P[Project file] -->|delegate: resolve agent| R[Task record: frozen agent with entry name and extension names]
  G[Global file] -->|each run start: KTD5| H[hosts.pi: always-on list and named_extensions]
  R --> D[PiDriver child run start]
  H --> D
  D -->|resolve names: KTD4, KTD6| E{All names resolve and files exist?}
  E -->|no| F[Run fails with error naming the extension and global file]
  E -->|yes| S[Spawn pi with -e files]
  B[Environment builder: KTD2] -->|inherited env minus identity, plus CHILD_ENV, plus identity| S
  R -->|entry name, task id| B
  ST[Task store root] -->|project root| B
```

### Assumptions

- `subzero` supports only the pi child host today. An agent whose tier moves it to another host would have its extension names ignored there, under the existing "only pi" rule. This plan adds no non-pi host.

### Risks

- **Bypass paths remain.** A child with bash can write egg state directly. It can also run `subzero run --agent critic`, which starts a correctly stamped critic. Both fit the accepted trust level, and U7 documents them with the bash gap.
- **Mixed versions break loudly.** An older build that shares the files reports a load error or a `hosts.pi` problem rather than failing silently (KTD11). The CHANGELOG and the configuration docs call this out.
- **A behavior change for always-on extensions.** KTD5 makes auto-opened and queued turns pick up global-file edits that they ignored before. That is the intended behavior, and the CHANGELOG notes it.

### Sequencing

U1 comes first. U2 and U3 can proceed in parallel after it. U4 depends on U2 and U3. U5 and U6 depend on U4. U7 comes last and also records the live-check results.

---

## Implementation Units

### U1. Decision record and contracts

- **Goal:** Record decision 63 and update the Sigil contracts before any code changes.
- **Requirements:** R1 to R13. KTD1 to KTD11.
- **Dependencies:** None.
- **Files:** `docs/decisions.md`, `design/pi-driver.sigil`, `design/agent-config.sigil`, `design/task-core.sigil`, `design/delegation-service.sigil`, `design/kernel.sigil`, `design/cli.sigil`, `design/pi-extension.sigil`.
- **Approach:**
  1. Add decision 63 under a new dated heading in `docs/decisions.md`. Summarize the Product Contract Key Decisions and KTD1 to KTD11, and cite this plan.
  2. `design/pi-driver.sigil` changes:
     - The child environment includes the identity variables for task runs and drops them for other runs (KTD2).
     - The launch spec records the env names.
     - `hosts.pi` gains `named_extensions`, resolved per KTD3, KTD4 and KTD6.
     - Attach sets env (KTD8).
     - The listing and the check stay always-on only (KTD10).
  3. `design/agent-config.sigil`: the agent entry gains `extensions` (names). The resolved definition carries the entry name (KTD1). Reserved agents may list names (KTD9).
  4. `design/task-core.sigil` and `design/delegation-service.sigil`: child host options come from a provider read at each run start (KTD5), replacing "continue loads child host options".
  5. `design/kernel.sigil`, `design/cli.sigil` and `design/pi-extension.sigil`: the attach capability returns environment assignments with the command, and both attach paths use them (KTD8).
  6. In `design/pi-driver.sigil`, state with R5's identity contract that the agent-name value comes from the committed project file, so it is repository-chosen free text.
- **Patterns to follow:** The v0.2 decisions block (decisions 35 to 62) and how plan `docs/plans/2026-11-23-2054-feat-continue-steering-model-limits-plan.md` wrote contract changes first.
- **Test expectation:** None. This unit changes documentation and contracts only.
- **Verification:** Every KTD has a matching contract sentence, and no contract still says child host options are set only by `continue` or that the child environment is exactly two variables.

### U2. Agent config: extension names and entry name

- **Goal:** Project agents can list extension names, and every resolved definition carries its bare entry name.
- **Requirements:** R1, R8, R9. KTD1, KTD3, KTD9.
- **Dependencies:** U1.
- **Files:** `src/config/agent-config.ts`, `test/config/agent-config.test.ts`.
- **Approach:**
  1. Add `extensions` to `AGENT_KEYS` and the agent schema. Validate it as a list of non-empty strings with no duplicates, and reject any other shape as a load error naming the agent (KTD3).
  2. Add the entry name and the extension names to `AgentEntry` and `AgentDefinition`, and copy both in `resolveAgent`. A field left out there is lost.
  3. Allow `extensions` on the reserved `general` and `fallback` entries (KTD9). The built-in fills get an empty list.
  4. Leave the project-file `hosts` refusal unchanged (R9).
- **Patterns to follow:** How `skills` and `tools` are validated in `validateAgent`. The unknown-key and reserved-agent tests.
- **Test scenarios:**
  - An agent with `extensions: [egg-memory]` loads, and its resolved definition lists `egg-memory`.
  - An agent without `extensions` resolves with an empty list.
  - `extensions: egg-memory` (not a list), a list holding a number, an empty string, or a duplicate name is each a load error naming the agent.
  - `extensions: [./tools/evil.ts]` loads (resolution fails later, per KTD4). Covers AE5.
  - Resolving `critic` at tier `large` gives definition name `critic:large` and entry name `critic`.
  - An unknown agent resolves to `fallback` with entry name `fallback` and fallback's own extension list.
  - The project file defines `general` with `extensions: [x]`, and it resolves with that list.
  - A project file holding `hosts` is still a load error.
- **Verification:** Config tests pass, and the definition stored in a new task record holds both fields.

### U3. Named extension resolution and the environment builder

- **Goal:** The launch module turns always-on files, the named map and an agent's names into one ordered file list or a precise problem. It also builds every child environment.
- **Requirements:** R1, R2, R4, R6, R7, R8, R10. KTD2, KTD3, KTD4, KTD6.
- **Dependencies:** U1.
- **Files:** `src/pi/launch.ts`, `test/pi/launch.test.ts`.
- **Approach:**
  1. Extend `piExtensionsOf` to accept `named_extensions` beside `extensions` under `hosts.pi`, and keep rejecting any other key. Validate map keys against the name pattern and values as absolute paths (KTD3).
  2. Take the agent's names as input. Return always-on files then named files, duplicates removed by real path (KTD6), or a problem naming the first unresolved name, the global file path and, where it fits, the path hint (KTD4). How the global file path reaches this function is left to implementation.
  3. Add the environment builder (KTD2). It takes the inherited environment and an optional identity, removes the three identity variables, adds `CHILD_ENV`, and then adds the identity if given. It also exposes the names the launch spec records.
- **Patterns to follow:** The existing `problem` messages and absolute-path checks in `piExtensionsOf`, and the de-duplication it already does.
- **Test scenarios:**
  - Always-on `[a]`, named `{egg-memory: b}`, agent names `[egg-memory]` give `[a, b]`.
  - Agent names `[]` give always-on only. Covers AE1.
  - A name absent from the map gives a problem naming the extension and the global file. Covers AE2.
  - A named file that does not exist gives a problem naming the extension and the file.
  - Name `./tools/evil.ts` gives the not-found problem with the "names, not paths" hint. Covers AE5.
  - A named entry pointing at an always-on file, or at a symlink to one, loads once, in always-on position.
  - Two agent names pointing at one file load it once.
  - Map key `Egg Memory`, a relative path value, or a non-string value is a problem.
  - An unknown key under `hosts.pi` is still a problem.
  - Builder with identity on an inherited environment holding `SUBZERO_AGENT_NAME=builder` gives `critic`. Covers AE3.
  - Builder without identity removes all three inherited identity variables and keeps `PI_OFFLINE=1` and `PI_TELEMETRY=0`.
- **Verification:** The launch tests pass, and the resolution function and environment builder are exported for the driver and the attach path.

### U4. Driver: identity on task runs, stripped elsewhere

- **Goal:** Every child run starts with resolved extensions and identity, and every non-task pi spawn starts with identity stripped.
- **Requirements:** R1, R2, R3, R4, R10. KTD1, KTD2, KTD4, KTD10.
- **Dependencies:** U2, U3.
- **Files:** `src/pi/driver.ts`, `src/core/types.ts`, `test/pi/driver.test.ts`, `test/fake-pi/fake-pi.mjs`, `test/helpers.ts`.
- **Approach:**
  1. In `PiChildRun.main`, call the extended resolution with the agent's names. A problem fails the run with `failed('error', message)` before spawn (KTD4), at the existing extension-problem step.
  2. Build the spawn environment with the identity: the entry name (KTD1, falling back to the definition name per KTD7), the request's task id, and its project root. Record the env names in the launch spec.
  3. Use the builder without identity at `sessionExport`, `prerequisites`, `piVersion` and `PiProbe`. The listing and check keep passing always-on options only (KTD10).
  4. Make the fake pi log the three identity variables. Let `fakePiEnv` in `test/helpers.ts` inject inherited values for the override tests.
- **Patterns to follow:** The existing env assertions in `test/pi/driver.test.ts` (`spec.envNames`, `argv.env`, listing and check env) and the extension-run tests.
- **Test scenarios:**
  - A child run of `critic` for task `sz-abc123` sees the three variables with `critic`, `sz-abc123` and the project root. Covers AE1.
  - A tier run (`critic` at `large`) sees `critic`, not `critic:large`.
  - A resumed turn of the same task sees the same three values. Covers AE6.
  - An inherited `SUBZERO_AGENT_NAME=builder` is replaced. Covers AE3.
  - The listing and the check run with none of the three variables, even when the parent environment holds them.
  - The launch spec's env names are `PI_OFFLINE`, `PI_TELEMETRY` and the three identity names.
  - An agent naming an undefined extension fails the run with kind `error`, and the fake pi log shows no spawn. Covers AE2.
  - A task record definition without an entry name runs with its definition name.
- **Verification:** The driver tests pass, the updated exact-env assertions hold, and no driver spawn site (child run, probe, listing, check, prerequisites, version check, session export) assembles its environment by hand.

### U5. Fresh child host options at every run start

- **Goal:** Each run of a task reads the global file at the moment it starts, whether that run is a first turn, a queued turn, a `continue` or an auto-opened turn.
- **Requirements:** R10, R11. KTD5, KTD7.
- **Dependencies:** U4.
- **Files:** `src/core/task-core.ts`, `src/service/delegation-service.ts`, `test/core/task-core.test.ts`, `test/service/delegation-service.test.ts`.
- **Approach:**
  1. Replace the snapshot field on `Task` with a provider that `requestFor` calls. When the provider throws, `startRun` already turns the error into a failed run with the message.
  2. In `DelegationService`, supply a provider reading the global layer (`loadChildHostOptions` path) for `delegate`, for tasks loaded in `continueNow`, and for tasks whose turns `openFollowOn` and `adoptAutoTurn` open.
  3. Keep `beforeNewTurn`'s configuration check for `continue`, so a project file that no longer loads still refuses with `not_delivered`.
- **Patterns to follow:** The existing delegation-service tests for options passed to the port, launch spec `-e` on the fake pi, and `continue` with a broken config.
- **Test scenarios:**
  - Delegate, then edit the global file's named entry to a new file, then continue: the second turn loads the new file. Covers AE4.
  - Delegate, then remove the named entry, then continue: the turn fails with the extension error, and the parent's await gets it. Covers AE4.
  - A task queued behind `models.parallel: 1` whose named entry is removed before its slot frees fails at start with the extension error. It frees its slot, and the next queued task starts.
  - A held message that opens an auto turn after the global file changed uses the new always-on list.
  - A global file that stops loading between turns fails the next run with the load error rather than reusing old options.
  - A task record without an extension list continues with always-on files only (KTD7).
- **Verification:** The service and core tests pass, including the existing continue, steer and held-message suites, with fixture updates only.

### U6. Attach carries identity

- **Goal:** Both attach paths, `subzero attach` in the CLI and `/subzero attach` in the pi parent, reopen or print a task session with `CHILD_ENV` and the task's identity.
- **Requirements:** R1, R3. KTD8.
- **Dependencies:** U4.
- **Files:** `src/core/types.ts`, `src/kernel/kernel.ts`, `src/pi/driver.ts`, `src/pi/launch.ts`, `src/cli/cli.ts`, `src/service/delegation-service.ts`, `src/pi-parent/extension.ts`, `test/pi/launch.test.ts`, `test/cli/cli.test.ts`, `test/pi-parent/extension.test.ts`.
- **Approach:**
  1. Widen the driver's attach capability (the `AttachCommand` type that the kernel exposes) so it returns the command plus the environment assignments. The CLI's contract forbids it from depending on any particular child driver, so pi-specific environment code must stay in the pi driver.
  2. The pi driver builds those assignments with the KTD2 builder and the identity from the task record (entry name, falling back to the definition name per KTD7, task id, project root). It keeps replaying the recorded argument list unchanged.
  3. `src/cli/cli.ts` spawns with the returned environment, and in non-interactive mode prints the assignments before the command.
  4. `DelegationService.attachCommand` and the pi parent's `/subzero attach` print the same assignments before the command.
- **Patterns to follow:** The existing attach tests in `test/cli/cli.test.ts`, the `attachCommand` tests in `test/pi/launch.test.ts`, and how `src/cli/cli.ts` reaches attach only through the kernel.
- **Test scenarios:**
  - Interactive `subzero attach` to a `critic` task spawns with the three identity variables and `PI_OFFLINE=1`.
  - Non-interactive `subzero attach` prints the identity and `CHILD_ENV` assignments before the pi command.
  - `/subzero attach` in the pi parent prints the same assignments before the command.
  - Attach to a task whose record has no entry name uses the definition name.
- **Verification:** The CLI, launch and pi-parent tests pass, and `src/cli/cli.ts` still reaches attach only through the kernel.

### U7. Documentation and changelog

- **Goal:** Users and extension authors can configure named extensions, rely on the identity contract, and know what offline mode does.
- **Requirements:** R5, R12, R13. KTD3, KTD10, KTD11.
- **Dependencies:** U2 to U6.
- **Files:** `docs/configuration.md`, `docs/target-claude-pi.md`, `docs/status.md`, `CHANGELOG.md`.
- **Approach:**
  1. In `docs/configuration.md`:
     - Add `named_extensions` beside `extensions`, with the name rule and an example.
     - Add the `extensions` agent field to the agents table and remove it from "Not supported yet".
     - Add the three identity variables to the environment table as outputs that subzero never reads.
     - Add a short section for extension authors: the meaning of each variable, the unchanged names (R5), the bash and `subzero run` bypass, and the fact that tier runs carry the bare name. It also states that the agent name is a key from the committed project file. The repository chooses it as free text, so an extension must not treat it as proof of role across trust boundaries, or use it unescaped in file paths or commands.
     - State that pi's `--tools` flag, which subzero always passes from the agent's `tools`, is an allowlist that also filters extension-registered tools. An agent must list each extension tool it should be offered in `tools`. In the egg-memory example, `critic` lists the pass-critic tool and `builder` lists the egg write tools.
     - State that provider-registering extensions belong in the always-on list (KTD10).
     - State the offline-mode scope (R12).
     - Add the mixed-version note (KTD11).
     - Fix the existing drift: a relative path is caught when pi starts, not at load.
  2. In `docs/target-claude-pi.md`, extend the `--offline` row, and close open question R11 with what pi actually gates.
  3. In `docs/status.md`, add a row for this work.
  4. In `CHANGELOG.md`, add an Unreleased entry: identity variables, named extensions, global options read at every run start (a behavior change for auto-opened and queued turns), and the mixed-version note.
- **Test expectation:** None. This unit changes documentation only.
- **Verification:** Every R and KTD that a user or extension author sees is documented, and no doc still says child extensions load only from the always-on list.

---

## Verification Contract

| Gate | Command or check | Proves |
|---|---|---|
| Types | `npm run typecheck` | New fields are threaded through the config, task core, driver and CLI. |
| Unit and integration tests | `npm test` | U2 to U6 test scenarios, plus the existing suites unchanged apart from env-assertion fixtures. |
| Build | `npm run build` | The plugin and pi package bundles still build. |
| Contract alignment | `sigil-align` on AgentConfig, PiDriver, TaskCore, DelegationService, Kernel, Cli and PiExtension | The code matches the contracts U1 changed. |
| Live L1 (pi parent) | A fixture extension, listed in `named_extensions`, writes its environment to a file and registers one tool. `critic` names the extension and lists the tool in `tools`. `explorer` names neither. Delegate to each, then continue `critic`. Confirm the tool is offered to `critic` only. | AE1, AE6, R4, and the tool-offering half of the Success Criteria, against real pi. |
| Live L2 (Claude Code parent) | The same as L1 through `delegate` and `continue`. | Parity across parents (Success Criteria). |
| Live L3 (network) | A fixture extension listed on an agent fetches an HTTPS URL from inside an offline child. | R13. |
| Live L4 (missing name) | Remove the named entry, then delegate to `critic` and continue the earlier task. | AE2 and AE4 against real pi, with no pass-back on Claude Code. |

---

## Definition of Done

- U1 to U7 are complete, and each unit's verification holds.
- All Verification Contract gates pass. The live checks L1 to L4 are run by a person and their results are recorded in `docs/status.md`.
- Every R1 to R13 and AE1 to AE6 is covered by a unit test or a live check.
- No pi spawn site builds its environment outside the KTD2 builder.
- Dead-end and experimental code from abandoned approaches is removed from the diff.
