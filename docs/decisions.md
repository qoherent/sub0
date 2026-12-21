# Open decisions and pitfalls

Each decision has a **recommendation** so work can start. Change the recommendation if you disagree, but
make each choice explicitly.

## Decisions

| # | Decision | Options | Recommendation | Why |
|---|---|---|---|---|
| D1 | **What problem is primary?** | (a) context hygiene; (b) heterogeneous models and hosts; (c) one portable config | (b) + (c), with (a) as the shared benefit | Native `context: fork` (Claude) and Codex subagents already give (a) within a single host. subzero's real reason to exist is cross-host and cross-model use. |
| D2 | Implementation language | TS / Rust / Go / Python | **TypeScript** | The pi extension, ACP SDK 1.0, Claude Agent SDK, Codex SDK and MCP SDK are all native TS. A pi parent can import the core in-process. |
| D3 | Where the core runs | (a) per parent session (inside MCP server / extension); (b) shared local daemon; (c) remote | **(a)** in v1, with state mirrored to the task store `.agents/subzero/tasks/` (design §3.6) | No daemon lifecycle to manage. Live processes die with the parent, which matches "clean up after the task". The task store keeps auditing, `subzero logs` and later `continue` possible. |
| D4 | Parent tool shape | one `delegate` tool with an agent enum / **one tool per agent** | One generic tool + a catalog in its description; optional per-agent tools later | Per-agent tools route better but cost context per agent, which is the problem we're solving. Claude's tool search softens this, but not on every host. |
| D5 | Child transport | native CLI / ACP / both | **Both, behind one ChildPort.** Native drivers first (pi → codex → claude), generic ACP driver next | ACP has no skills concept, so provisioning is per host either way. ACP gives the long tail cheaply. See [feasibility.md](feasibility.md#what-this-means-for-the-acp-or-cli-question). |
| D6 | How skills reach the child | (a) host-native discovery from an isolated dir; (b) inline the skill bodies into the system prompt; (c) both | **(a)**; add (b) only where the host can't load skills from an overlay dir without losing the user's login (Claude: `--disable-slash-commands` turns off all skills, so the declared ones are inlined and `--add-dir` keeps their files readable; design §6.1) | (a) keeps `scripts/` and `references/` with their relative paths working. A single-purpose child can safely be told "you have skills X, Y; use them". |
| D7 | Process vs session lifetime | throw everything away / keep the process alive / **end the process, keep the session** | `process: exit` + `record: keep` by default; `process: keep` (ttl) for chatty follow-ups; `record: none` for sensitive work | The *context* is what must be cleaned, and it dies with the process. The *session record* is what makes runs inspectable, rerunnable and resumable (design §6.3). |
| D8 | Workspace and write policy | two settings: `workspace` (where: shared cwd / git worktree) and `permissions` (what: read-only / workspace-write / full) | **`workspace: shared` + `permissions: read-only` by default**; `workspace-write` on the shared cwd as an opt-in; `workspace: worktree` for parallel writers. subzero enforces nothing beyond the host's own sandbox or tool list. No snapshots or copies of workspace files: git is the record, subzero records no changed files, and the user reviews and reverts with git (the README warns) | Two agents writing the same tree at the same time is the most common way this goes wrong (P6). |
| D9 | Permissions in a headless child | (a) static policy only; (b) forward to parent / user; (c) auto-approve | **(a)** in v1: the YAML `permissions` maps to the host sandbox. Anything outside it gives `InputRequested` → result `needs_input` (kind `permission`) | Parents can't reliably show a dialog from inside a tool call (Claude elicitation works only in interactive sessions; Codex has none). pi and ACP can do (b) later. |
| D10 | Model reference format | free string / `provider/model` + named endpoints | `provider/model` + an `endpoints:` block (named endpoints defined once and reused, each holding its `parallel` limit and, in v0.2, its `base_url`, `api` and `api_key`); validate host × provider when the config is resolved | `qwen-23` alone is ambiguous: which server, which API format? Codex needs the Responses API and Claude needs the Anthropic API. |
| D11 | Reasoning scale | per-host values / one normalized enum | Normalized enum `off…max`, mapped per host, with the value actually applied reported back | Users write it once; any loss in the mapping is visible instead of silent. |
| D12 | Compile to native when possible? | always spawn / compile (e.g. Claude parent + Claude child → a `context: fork` skill) | Not in v1, with one exception: `host: native` agents (a parent-host subagent that reaches its `delegates:` through subzero) are hand-written in the spike and generated in v0.2 | It is cheaper and faster when it applies, but it is a second code path. Keep it in mind so subzero doesn't fight native features. The sigil spike shows the two combine: a native Claude subagent keeps the main conversation clean, and subzero gives it the sub-agents Claude can't nest. |
| D13 | Skill sources | local only / + git / + npm / + registry | Local + git (pinned in `subzero.lock`) | It matches compose's `build:` and image usage. A registry is out of scope. |
| D14 | Recursion | allow children to use subzero / forbid | Allow, but only to the agents listed in the child's `delegates:`, with `maxDepth: 2` passed down via env (`SUBZERO_DEPTH`). Nested children share the parent's parallel limit; a waiting run lends its place under that limit to its child. | Real skills need it once they are delegated whole: sigil-evaluate on pi would start its own interpreter children, and sigil-write starts a fresh evaluator. The spike avoids it by running sigil-evaluate as a native Claude subagent (target-claude-pi.md §6.1); it lands in v0.2. The allow-list and depth limit stop fork bombs and cycles; lending a place under the parallel limit stops a depth-2 deadlock on a single local GPU. |
| D15 | Trigger mechanism | explicit tool / proxy skill / host interception hooks | Explicit tool + **proxy skills** (work on all hosts); hooks are optional extras | Interception depends on undocumented schemas (Claude `Skill` tool input). A proxy `SKILL.md` is portable and cheap. |
| D16 | Result contract | free text / text + structured / full transcript | The child's whole final message as the summary, never cut (the 2k-token bounded summary was reversed by 24 below) + optional JSON (via `--json-schema`, `--output-schema`, or validated by the core for pi) + `runId`. No changed-file list: the user reviews the tree with git | The transcript stays in the run log. Returning it would recreate the problem. |
| D17 | Where agent definitions come from | workspace `.agents/subzero.yaml` only / skill manifest only / **both, layered** | **Both.** A skill ships a recommended `agents/subzero.yaml`; the workspace and user config override it or turn it off. Skill manifests use model tiers, can't grant permissions and can't add skill sources. | Skill authors know how their skill should run, and the workspace owns endpoints, permissions and trust. This is the same split as a Dockerfile (author) and a compose file (operator). See design §4.1. |
| D18 | Isolation boundary | (a) throwaway config home per run; (b) **real home + launch flags + skill overlay**; (c) persistent per-agent home | **(b)**; (c) only as a fallback for a host whose flags can't isolate skills; never (a) | (b) keeps the user's login (no API keys needed), keeps sessions where the host's own resume/fork tools find them, and never copies credentials. pi can do (b) today (tested); claude has the flags but CLAUDE.md loading is unverified; codex needs a spike for *adding* overlay skills. |
| D19 | Identity the parent holds | run id (one process) / child session id / **task id 1:1 with a child session** | **Task id** (`sz-xxxxxx`), also used as the child's session id where the host accepts one (pi); claude (UUID only) and codex (assigns its own) are mapped in the task index. Runs (processes) and turns sit under it. A new session always means a new task with lineage. | The parent needs one handle that survives the child exiting, respawning, compaction and `/clear`. A 1:1 task–session mapping keeps "continue X" unambiguous. Fork and rerun stay traceable. |
| D20 | How the parent learns what a child did | return the transcript / a summarized transcript / **result + report + ask** | Result per turn (bounded); `tasks(detail: report)` built from events with **no LLM**; `ask` answers from a **read-only probe fork** of the child session | The child already holds the context, so asking it is the best and cheapest way to analyse its work. Forking keeps the main session clean. The parent only ever pays for the answer. |

## Pitfalls and risks

### Product
- **P1. Overlap with native features.** Claude Code `context: fork` skills and Codex subagents cover
  same-host delegation. If the pitch is "clean context", users will ask why not use the native feature.
  Lead with cross-host, cross-model, and one config.
- **P2. Delegation overhead.** Each run pays for process start-up, a cold prompt cache, a fresh system
  prompt and skill loading: seconds of time and thousands of tokens. For small tasks, delegating costs
  more than loading the skill. Guide this through agent descriptions, and measure it.
- **P3. Context starvation.** The child knows nothing the parent knew. Thin briefs give confident but
  wrong results. Mitigate with tool description guidance, a `Brief` with `files` and `expectedOutput`
  fields, and letting the child return `questions` instead of guessing.
- **P4. The result pollutes the parent anyway.** A long result costs parent context. The child is told
  a reply budget in its brief; the core never cuts the result, because a cut answer or cut JSON is worse
  than a long one (decision 24 below).
- **P5. Trusting the child's result.** The parent can't see the child's work. Return the task id, so the
  parent can `ask` about the work or read its report, and the user can `subzero show` or `attach` it.
  subzero does not return a changed-file list: git is the record, and the README warns the user to review
  the tree with git (decision made while writing the spike contracts, below).

### Technical
- **P6. Concurrent writes.** Parent and child, or two children, editing the same files at once. Use the
  default read-only mode (D8) or worktrees for parallel writers.
- **P6b. "Read-only" is rarely true.** Skills write caches, run directories and answer files (sigil's
  compute skill writes a claims store and starts interpreter children that each write one file).
  Declaring them read-only breaks them. Give them the tools they need, and rely on git, which is the
  record of what changed.
- **P7. Parent tool timeouts.**
  - Codex: `tool_timeout_sec` defaults to 60s.
  - Claude: idle timeout of 5 min (http) or 30 min (stdio). Calls are auto-backgrounded after 2 min,
    and backgrounded results are lost under `-p`.
  - Send progress notifications always, and support `background` + `await`.
- **P8. Shared login means shared quota.** Children run under the user's own login (D18), so no API
  keys are needed. But they draw on the same subscription limits as the parent: five parallel children
  can use up the plan and stall the parent too. Set concurrency limits per host account.
  - Never copy auth files. OAuth refresh tokens rotate, so a copy that refreshes can log out the original.
  - Don't use Claude `--bare` for children: it skips keychain reads, so subscription logins fail.
- **P9. Skill leakage.** Hosts discover skills from many roots: user home, repo `.agents/skills`,
  `.claude/skills`, bundled system skills, plugins, and AGENTS.md / CLAUDE.md context files. Isolation
  must be **checked at start-up** (§6.2 of the design) rather than assumed.
- **P10. Skill portability.** Skills written for one host refer to its tools ("use the Task tool",
  `allowed-tools`, `$skill` syntax). A skill bound to a pi + Qwen agent may not work there.
  `subzero validate` should lint for host-specific references, and agents should be tested per host.
- **P11. Model and host mismatch.** Claude children are Anthropic models only (gateways to other models
  are unsupported). Codex needs Responses-API servers. pi is the flexible host for local and other
  models. Reject invalid combinations when resolving the config.
- **P12. Small models and agent loops.** Local models (e.g. Qwen) handle long tool-use loops and large
  skill instructions less reliably. Pair them with narrow skills, tool allow-lists and `maxTurns`.
- **P13. Host CLI churn.** Within months, `codex mcp-server`, `--full-auto` and Codex `wire_api=chat`
  were removed, pi gained MCP, and the Claude `-p` default permission mode changed.
  - Pin host versions in `subzero.lock`.
  - Probe capabilities at start (`--version`, init events).
  - Keep **contract tests with recorded event fixtures** for each driver.
- **P14. Headless permission dead-ends.** A child that hits an approval prompt either hangs or is
  denied silently. Every driver must run with an explicit permission mode. Detect denials and report
  `needs_input` (kind `permission`); never hang.
- **P15. Process hygiene.**
  - Kill the child's whole process group on cancel or timeout. Children start MCP servers and shells.
  - Clean up skill overlays on crash, using a start-up sweep of stale `.agents/subzero/tasks/*/skills`.
  - Cap parallel children per model endpoint with an optional `parallel` limit in `endpoints:`. It counts
    only one process's children, so a terminal run or a second window is not counted. A single local GPU
    serializes requests anyway.

- **P19. The parent bypasses subzero.** A skill managed by subzero that also sits in the parent's
  own skill directories gets loaded directly into the parent context. Keep managed skills outside host
  discovery paths, or turn them off in the parent (design §4.1).
- **P20. Agent name collisions.** Two skill manifests that declare the same agent name, or a manifest
  that collides with a workspace agent, must fail loudly. Silently letting the last one win would
  change behaviour whenever a skill is updated.

- **P21. Resuming outside subzero breaks isolation.** A plain `claude --resume <id>` or `codex resume`
  on a child session loads the user's full skill set into it. Always go through `subzero continue` or
  `subzero attach`, which reuse the task's recorded launch spec.
- **P22. Child sessions clutter the user's history.** Claude and codex children land in the user's
  normal `/resume` picker. Name them `subzero:<agent>:<task-id>`, archive them when the task is archived (`codex
  archive`), and give pi its own `--session-dir`.

### Security
- **P16. Config is code.** `.agents/subzero.yaml` in a cloned repo can start agents with write permissions and
  pull git skills. Require trust per repo and config hash, as pi and Codex do for project config.
- **P17. Skill supply chain.** Git skills carry scripts that the child executes. Pin to commit SHAs,
  show a diff when the lock changes, and never auto-update.
- **P18. Secret leakage through run logs and kept sessions.** Run logs *and* host transcripts record
  tool outputs, which may contain secrets from `.env` files and similar. Store logs under `.agents/subzero/tasks/`
  (gitignored by default) and support redaction. `retention`/`prune` must also delete the host-side
  sessions, not only subzero's run records.

## Missing from the original sketch

1. `description` per agent. Without it the parent cannot route. It is the single most important field.
2. The result contract and its size budget (D16).
3. Workspace and permission policy (D8, D9).
4. Session lifetime and follow-ups (D7).
5. What a model name means: endpoint, API format and credentials (D10).
6. Skill sources and pinning (D13).
7. Timeouts, budgets, concurrency and recursion limits.
8. Trust model for repo configs (P16).
9. Task identity and observability: a task id mapped to the child session, so a task can be continued,
   respawned, forked, asked about or attached (D19, D20). Plus `subzero tasks`, `report`, `logs` and the
   task store.

## Suggested phasing

1. **Spike (~5 days):** core + pi child driver (rpc) + MCP parent server + sub-agent routing. Prove
   with Claude Code running sigil-evaluate in a native Claude subagent whose interpreter children are
   delegated to pi + local Qwen: routing works, the main conversation grows by only the evaluator's
   report, and the planted-problem scores are usable next to an all-Claude run. The prototype is subzero in its smallest form. The
   detailed plan is in [target-claude-pi.md](target-claude-pi.md) §6.
2. **v0.1 (the preview release, `0.1.0-preview.N`):** the spike's core, pi child driver and MCP server,
   tiered subagent routing for compound-engineering, and the Claude Code plugin with its `qoherent`
   marketplace. Built; see [status.md](status.md). Built since, ahead of the old phasing: the pi parent
   extension (planned for v0.3), guided `init` in both parents, and the global config file
   `~/.agents/subzero.yaml` with `enabled: false` (part of the old v0.2 config layering).
3. **v0.2 (narrowed 2026-11-23, decisions 35–57):** `continue` with steering on both parents (Claude
   Code and pi), and parallel limits per model (`models.parallel`) in place of limits per endpoint.
   Nothing else.
4. **v0.3:** the rest of the former v0.2: YAML schema + `validate`/`lock`, the rest of the task model
   (`ask`, `fork`, `rerun`, `report`), nested delegation (D14), `record: none` runs, read-only and
   workspace-write, proxy skills, generated `host: native` subagents (D12), skill manifests
   (`agents/subzero.yaml`, D17), `subzero.local.yaml`, `result.report_file`, `process: keep`, sigil-write
   as the second workload (writer → evaluator → interpreters); plus the Codex child driver, the Claude
   child driver (bare and non-bare auth paths) and the Codex parent plugin. This is too much for one
   release and will be split when v0.2 ships.
5. **v0.4:** generic ACP driver, worktree mode, structured outputs everywhere, plus D12 (compile to
   native) if it is worth it.

## Decisions made while writing the spike's Sigil contracts (2026-11)

These were decided one at a time with the user while the contracts in `design/*.sigil` were written. They
apply to the spike; the contracts win where they differ from the rest of these documents.

1. The plugin's allow rule stays a stated assumption: the README and each delegating experiment arm's
   allow-list supply it. A setup command is left to a later version.
2. The driver hands the launch spec to its caller in the run-started event; the core writes it into the
   task record. Attach on a task with no recorded launch spec is refused. The skill overlay is kept as
   long as the record. The launch spec is a neutral shape defined by the core.
3. A swept task gets its own status `abandoned`; `parent_gone` is not a failure kind. The owner process
   (pid and start time) is recorded on the task's first index line, and the sweep never signals a process.
   It runs at every start-up and again before a collect, a cancel and a listing. A stored result
   outranks a later `abandoned` line, and the result is written in one step before its index line.
4. A new component, the **Delegation service**, owns the delegation, the live task registry, the start-up
   sequence, the agent lookup and the connection of the parts. The core takes an agent definition, not a
   name, and does not depend on a child driver. The agent file is read on each delegation. An unknown
   agent or a load error makes no task.
5. The project root is resolved once per process and handed to every part. It is absolute with symbolic
   links resolved; an empty `SUBZERO_PROJECT_DIR` counts as unset; the first reported root wins; with no
   root every call returns an error that names `SUBZERO_PROJECT_DIR`.
6. Files and expected output are rendered after the brief text, only when present. An empty brief text is
   refused. Progress is one line from the latest event, at most once a second, with a 30 s heartbeat.
7. No git status recording and no changed-file list. The user is warned in the README and reviews the tree
   with git.
8. `cancelled` is a status only; failure kinds are timeout, crashed, error and skill_mismatch. `truncated`
   means only the stop reason `length`; a result is never cut (24).
9. The store folder `.agents/subzero/` is owner-only and holds its own `.gitignore` containing `*`; the
   user's own `.gitignore` is never edited.
10. `timeout` is required, in seconds, from spawn to settlement, and does not count time spent `Pending`.
11. Endpoint slots with lock files were removed: other agents or hosts may use the same server, and
    nothing outside one process can be controlled. Instead an optional `parallel` limit per model endpoint
    (`endpoints:`) is counted from one process's own `Starting` or `Live` children; further delegations
    stay `Pending`, first come first served. An endpoint entry that no tier or override model uses is a load error.
12. A task listing shows task id, agent, status and creation time, at most 50 tasks, running first.
13. A collect or cancel of a running task owned by another process says so and changes nothing.
14. The experiment has five arms; B-low runs the interpreter at thinking `low` with its own agent
    definition. The measurement row records context use at settle (not a peak), the declared thinking
    level and any interpreter write outside its answer file.

15. (2026-11-09) **Microkernel.** A small Kernel holds a registry of child drivers by host and the names of parent
    adapters. No core service, including the CLI and the Delegation service, names or imports a driver or an
    adapter. Each process's entry point registers the ones it needs. A driver receives the project root, the
    sessions folder and its driver-files folder through the child port and does not depend on the task store.
    The Kernel keeps parent adapter names only to refuse a duplicate; a use for them waits for a second parent.
16. (2026-11-09) **General and fallback agents.** A delegation that names no agent, or names `general`, runs
    `general` with its full tools. An agent name that is not configured runs the `fallback` agent, which is a
    config entry whose tool list `subzero init` writes read-only, and the reply says the name is not configured.
    Without a `fallback` entry the unknown agent error stands. `general` and `fallback` are entries of
    `agents:` with no description (see 18; their host, model and thinking come from tiers, see 21). `init` takes the tool lists from the host's child driver, so the core names no tool, and the load
    cannot enforce read-only.
17. (2026-11-09) **Pass-back.** When `delegate` is refused or returns a tool error with no task, Claude passes the
    subagent back to its own Agent tool with a short description that begins with `passback`. The hook allows
    it only when its deny memory holds that prompt, which makes it a deliberate, bounded exception to "a denied
    prompt stays denied". A task id that came back is never passed back. A server-verified permit and a hook-side
    host check were left for later.
18. (2026-11-09) **Round 10 answers.** Entry points register child drivers and parent adapters, and the hook process
    registers none; `Cli` and `ClaudeMcpServer` (then `McpServer`) do not own their entry points. `init` takes an optional timeout (default
    1200 seconds, CE's reviewer budget) and thinking level (default `medium`) and uses the project root that the
    Delegation service hands over. `general` and `fallback` moved under `agents:` as entries with no description, so no
    agent name is reserved and an explicit `fallback` runs without a "not configured" notice. `skills map` is a Tag.
19. (2026-11-09) **Round 11 answers.** Naming `general` when no `general` entry exists returns the unknown agent error (it
    never runs `fallback`). `subzero run` may omit the agent, which runs `general`. A parent adapter may ask the Kernel only
    for the supported hosts it passes to the agent config load. `subzero init` passes the supported hosts to that load (superseded by 23). The
    example cases that name pi, claude and tools stay as illustrations.
20. (2026-11-09) **Round 12 answers.** `subzero run` and `subzero init` take their optional parts as named options (`--agent`;
    `--host`, `--timeout`, `--thinking`), so a lone argument is always the brief or the model. `init` refuses when no
    host is registered. `host` is a Tag owned by Kernel and `model` a Tag owned by AgentConfig, imported where used.
21. (2026-11-09) **Tiers hold host, model and thinking.** `models.tiers` gives each tier a host, a model and a thinking
    level, with a required `default` tier; agent entries never set them. An agent runs on the tier a call names, else its
    own `tier:`, else `default`, and its `tiers:` block overrides a tier's fields for it alone (compose-style). Any agent
    may take a tier (`<agent>:<tier>`), so `general` has a default plus one variant per tier. A tier whose host has no
    driver loads, is not routable and fails only when used. CE dispatches only generic subagents with a tier, so the
    hook still routes to `general`. Supersedes the per-host tier map of design.md §4 and the tier-only-for-general rule.
22. (2026-11-09) **Round 13 answers.** Routable tiers exist only while `agents:` holds a `general` entry. `subzero init` refuses,
    naming both hosts, when the file already has a `default` tier on another host. The sigil experiment file is described as
    `default`, `low` and `control` tiers with three agents each on its tier; old agent files with host/model/thinking on an
    agent fail the load and must be migrated (no compatibility mode). Per-host tool lists wait for a second host.
23. (2026-11-09) **Round 14 answers.** `subzero init` no longer passes supported hosts to the load (an unsupported-host tier loads
    anyway); it adds a missing `default` tier to a file that holds agents and refuses, naming both hosts, when the file has a
    `default` tier on another host. The driver-registry error is kept as a defensive duplicate of the tier error and returns
    with the same pass-back pointer. `agent name` stays plain prose.
24. (2026-11-10) **Results are never cut.** A result's summary is the child's whole last assistant message: the 2000-token
    result budget and its cut with a marker are gone. `await` returns each collected result whole, in the order asked,
    while the joined reply stays within the MCP tool result limit; the first is always whole, and a later one that does
    not fit is not cut but listed on one line that says to read it whole with `tasks(<id>)`. The tool result limit is
    Claude Code's MCP inline limit, 50,000 characters, and the child is told a reply budget of that size less a reserve
    for the reply's own lines (48,000) in a "Reply size" section of its brief, which the MCP server passes and the CLI
    does not; the core holds no size. Why: a cut result made whether the parent got a whole answer depend on how long
    the child wrote, and cut JSON did not parse, while Claude Code does not truncate an MCP result over its limit but
    saves it to a file in the session's tool-results folder and gives Claude the path (code.claude.com/docs/en/mcp,
    "MCP output limits and warnings"), so nothing is lost by sending it whole. This reverses the equal share of the
    result limit per `await` section (KTD11 and R22 of the tiered routing plan) and the earlier result budget (D16).

## Decisions made while adding pi as a parent host (2026-11-12)

These supersede the `default` tier, the optional `general` and `fallback` entries and the routable-tier rule of
16, 19, 21, 22 and 23 above. The contracts are `design/pi-extension.sigil`, `design/claude-plugin-commands.sigil`
and the revised `design/*.sigil`; the plan is `plans/2026-11-11-1012-feat-pi-parent-extension-plan.md`.

25. **Parent host and child host.** A *parent host* is where you work (Claude Code, pi) and a *child host* is what
    subzero starts (pi today). The bare word "host" is retired from shared components and docs; the agent-file key
    `host:` stays and means the child host. The model working inside a parent host is the *parent model*. Host
    names (Claude Code, pi) appear only in host-specific components (child drivers, the Claude hooks and MCP
    server, the pi extension) and in cases and decisions. The contracts `mcp-server` and `routing-hooks` became
    `claude-mcp-server` and `claude-routing-hooks`.
26. **pi is a second parent host.** One pi package, installed from a git branch, holds the extension. Its factory
    builds a Kernel and registers the pi child driver; each pi session builds its own Delegation service (the
    session core). The `subagent` tool takes the name compound-engineering asks for and replaces pi-subagents for
    CE, with a clash warning when both are loaded. Why: pi-subagents' tool name would otherwise be bypassed.
27. **Background by default, one wake for each finished child.** A finished background task wakes the parent model
    with a completion notice that names the task and its status, says how to collect the result, lists the
    session's tasks still running and says to wait for them. The notice carries no result text, so a long result
    is fetched once. A stopped task does not wake the model; the model gets one stop notice for each stopped task
    on its next turn, which says the task was stopped and does not say who stopped it (the model can cancel too).
28. **Cancel.** Aborting a turn cancels every child of the pi session; `/subzero cancel` does it when pi is idle
    (pi has no idle Escape event); the end of a pi session for any reason cancels all and shows a count. On Claude
    Code, Escape does not stop background tasks, so a user-only `/subzero:cancel` plugin skill (its own contract,
    `claude-plugin-commands`) and the `cancel` tool with no task id run a session cancel; a session change cancels
    the old session's tasks.
29. **No session-model fallback; `medium` is the default tier.** There is no special `default` tier. The model tier named
    `medium` runs a request that names no tier and whose agent names none. The file must hold `medium`, `general`
    and `fallback`, or the load fails and names the missing one; `subzero init` creates all three. A pi project
    with no agent file is refused with an error that says to run `subzero init`. An unmatched tier value is ignored
    on pi (the reply says it was not used) and returned as a tier error with a pass-back on Claude Code. An
    endpoint with no entry has no parallel limit. Why: a session-model fallback needed a starter general agent, a
    session agent definition, a fallback child host and a second limit, which was more than the feature earned.
30. **Claude parity.** When Claude Code advertises MCP task support and the session is interactive, a `delegate`
    call that does not set `wait` becomes an MCP task and `wait` defaults to false; otherwise it defaults to true.
    While the readiness marker holds no task mode, the routing text and the deny reason use mode-neutral wording:
    dispatch without asking to wait and collect any task id with `await`. If a platform check shows MCP tasks do
    not work, a Stop hook watches per-session completion markers and wakes Claude with the result. The
    Claude Code 2.1.322 probe did not select MCP tasks, so this fallback is in use.
31. **Ownership moved.** The routing settings (`routing.hook`, `routing.generic_agents`) belong to the Claude hook
    processes, not to the agent configuration. The server owns the rule that records the Claude session id.
32. **pi 1.5.2.** The pi RPC client targets pi 1.5.2, and the child flags, tested on 0.87, are verified on 1.5.2
    before use (plan unit U3).
33. **The CE tier word stays.** `session model` is compound-engineering's phrase and maps to `large`; it is not a
    fallback to the model of the parent session.
34. **The approval boundary.** A pi child gets the tools its agent entry lists. The starter `general` entry may
    write files and run shell commands, children run isolated from pi's own extensions, and installing the package
    is the opt-in. Capping a child to the parent's active tools is left for later.

## Decisions for v0.2: continue, steering and limits per model (2026-11-23)

These were decided one at a time with the user. They supersede TaskCore's one-brief rule ("continue, ask, fork
and rerun are not offered"), the "a task request produces exactly one result" constraint (now one result per
turn), the rule of design.md §3.1 that a `continue` arriving during a turn is queued as pi `follow_up` or
refused as `busy`, and the per-endpoint parallel limit of 11 and 29. The Sigil contracts are revised next.

35. **v0.2 is narrowed** to `continue` with steering on both parents and parallel limits per model. The rest of the
    former v0.2 moves to v0.3 (see "Suggested phasing"). Why: the former v0.2 held about twenty independent items,
    and none of them is needed to ship these.
36. **One tool, `continue`** (`subzero_continue` on pi), takes a task id and a message, and the task's state decides
    what it does. On a Pending or Starting task it holds the message (39); on a running task it steers the current
    turn (37); on a settled task it starts a new turn in the same child session. The reply says which happened, so
    the parent knows whether to expect the current turn's result or a new one. Why: with separate `steer` and
    `continue` tools, a child that settles just before a steer arrives forces a second call with the same text,
    and the parent would have to know a task's state, which it sees only through status lines. The one thing
    lost is queueing a separate next turn while a turn runs (pi `follow_up`); the parent waits for the result
    and continues instead.
37. **The parent model steers.** The intended flow is: the user tells the parent something while a child works,
    and the parent decides whether a child needs it and writes it a self-contained message, under the same rule
    as the brief. Steering uses pi `steer`, not `follow_up`, so a steered turn still settles once with one
    result. There is no user command to steer or continue (no `/subzero continue`, no CLI command).
38. **Waits end early on pi.** When the user types while the parent is blocked in a subzero wait (`subagent` with
    `async: false`, or `subzero_await`), the pi extension sees the `input` event with `streamingBehavior: "steer"`
    and ends the wait with the status lines of the tasks still running; the children keep running and the parent
    reads the message at once. A `subagent` call ended that way returns its task id, and its result comes as a
    completion notice. On Claude Code, waits are unchanged: the MCP server cannot see a message typed during a
    blocking call, and cancelling such a call within 120 seconds runs a session cancel. A probe must show whether
    a Claude Code hook sees a message typed mid-turn; until then this is a documented limit there.
39. **A message for a task that has not started is held.** For a Pending or Starting task, TaskCore keeps the
    messages in order and sends them as steering right after the brief. The brief stays as written, so the
    task record and the one-brief check do not change. The reply says the message is queued.
40. **A task that never started can be continued.** `continue` on a settled task with no child session (cancelled
    while Pending, or failed before the brief: skill_mismatch, a host-option check, a crash during start-up)
    releases it with its original brief and sends the message right after it.
41. **Only the current parent session's tasks.** `continue` reaches the tasks of the current parent session id.
    A task of another parent session gets "not delivered" with its status line, and its result is not repeated.
    pi `/reload` and `/resume` keep or restore the session id, so their tasks stay reachable; tasks from before
    a Claude Code `/clear`, a new pi session or a fork do not. Continuing any settled task of the project, with
    ownership taken over, is left for later; it needs no change to the tool.
42. **No overrides.** A continued turn runs on the task's frozen agent definition, model and thinking level, even
    if the agent file has changed, and the reply does not mention a change. Escalating to a larger tier is a new
    delegation; an optional tier on `continue` can be added later.
43. **Timeouts.** Each new turn gets the agent's full timeout, and each delivered steering message restarts the
    timeout clock of the current turn. There is no ceiling on a task's total run time: the user and the cancel
    tool are the limit, and the pi session widget shows elapsed time.
44. **Results.** Every turn returns exactly one result, task id first. From turn 2 on, the result names its turn.
    It carries no count of steering messages. `await` on a task id returns its latest turn; earlier turns stay in
    the task record. The completion notice and the stop notice work per turn as they do per task today.
45. **The record.** Every message a child receives, the brief and each later one, is written whole as a domain
    event, and the task record keeps each turn with its message and result. Cancelling stops the current turn;
    the task can still be continued.
46. **Running a new turn.** `continue` on a settled task waits or runs in the background by the same rules as
    `delegate` on each parent, and its result arrives the same way. A new turn goes through its model's parallel
    queue like a new task; steering does not queue. The child exits after each turn, and a new turn starts pi
    again on the same session; `process: keep` stays out.
47. **Optional per child host.** Steering and new turns are optional offerings of a child driver, like the attach
    command. The pi driver offers both; a parent asking a child host without them gets a refusal. On Claude Code
    the `continue` tool is loaded on demand like `tasks` and `cancel`, and only `delegate` and `await` stay
    always loaded.
48. **Parallel limits per model.** `models.parallel` maps a full model id (`local/qwen3-coder-30b`) to its limit, a
    positive whole number; tiers that name the same model share one counter, and a model with no entry has no
    limit. The count stays per parent session, first come first served. It merges by model id like the old
    endpoint entries: the agent file's entry wins; a global entry that no tier of the project uses is ignored,
    and an agent-file entry that no tier uses is a load error (52). `endpoints:` is removed
    and is now a load error that names the file, says `endpoints` was replaced by `models.parallel` and lists the
    models of that endpoint its old limit covered (53). Guided init repairs such a file: it pre-fills each model's
    limit with the old endpoint value, shows the change in its diff and writes only after the user confirms, in
    the file of the scope chosen. `init <model>` does not repair. Why per model: it fits cloud providers with
    limits per model and servers that run each model in its own process. What is lost: one limit shared by
    several models on one server (the one-GPU case) can no longer be written; such a setup gives each model
    its own limit, which the diff makes visible.

49. **Held messages whose turn ends first.** A follow-up message held for a child run that sent its prompt and then
    settled, or that pi refused because the run had settled, opens a new turn as for a settled task. Held
    messages of a child run that failed or was cancelled before its prompt are not delivered, and that turn's
    result says so in one line. Why: a message the caller was told is queued must not vanish, and a task that
    fails at every start (skill_mismatch) must not loop.
50. **Abandoned tasks.** A task of the current parent session whose owner died mid-turn is continued like a settled
    one: a new turn on its child session, or a release with its brief when it never sent its prompt. Why: the
    partial work is kept, and every task that is not running can be continued.
51. **Taking a task over.** A process that continues a task of the same parent session takes ownership of it. Only a
    turn that is running in a live owner blocks this, because only that owner holds the child's stdin; a settled
    or abandoned task can be taken over even while its owner lives. The rule is in DelegationService and holds on
    both parents, because no core service names a parent host. This refines 41, which deferred only continuing
    tasks of other parent sessions.
52. **An unused limit in the agent file is a load error.** A `models.parallel` entry in the agent file that no tier or
    tier override uses fails the load; in the global file it is ignored. Why: a model id is easy to mistype, and a
    silently ignored limit would flood a one-GPU server. This corrects the wording of 48.
53. **What the `endpoints:` error lists.** For each endpoint it lists the models its old limit covered: for the agent
    file, the models of this project's merged configuration; for the global file, the models of its own tiers.
    Guided setup pre-fills from the same list.

54. **A turn that opens on its own reaches Claude Code by a wake marker.** When held messages open a turn with no
    call waiting for it, the MCP server records a wake marker for that turn whatever the task mode, and the wake
    hook wakes Claude with its result. A wake marker therefore names a turn, not only a task. Why: no MCP task
    exists for such a turn, and a parent told only "queued" would otherwise never be prompted to collect it.

55. **The Claude Code `continue` tool never answers with an MCP task.** It always replies at once with the delivery
    outcome, whatever the task mode; its `wait` defaults to true, as `delegate`'s does while task mode is off, and a
    new turn it does not wait for reports back through a wake marker for that turn. Why: "steered" needs no
    follow-up and the parent should know it at once, and `continue` then behaves the same whether task mode is on
    or off.

56. **Guided init repairs `endpoints:` in the other file first.** When `endpoints:` is in the file the chosen scope does
    not write (the global file for "only this project", or the agent file for "every project"), guided init first
    offers to repair that file in its own step, with its own preview and confirmation, writing per-model limits
    pre-filled from the old value and removing `endpoints:`, and then goes on with the chosen scope. Why: otherwise
    the load error stays in every project, and each write still has exactly one preview and one confirm.

57. **Waits end early on Claude Code too.** This replaces the Claude Code half of 38. A UserPromptSubmit hook (the
    prompt hook) writes a prompt marker for its parent session id each time the user submits a message. While a
    waited `delegate`, `continue` or `await` call blocks, the MCP server watches that marker, and when the user
    has typed since the call started it ends the wait without cancelling anything: `delegate` and `continue`
    return the task id with its status line and say the user sent a message, `await` returns the status lines of
    the tasks still running, and each task left running reports back by wake marker. Why: Claude Code calls wait
    by default, so without this a message reaches the parent only after the child settles. A probe on Claude Code
    2.1.322 (spike-results.md) showed the hook fires at submit time during a blocking MCP call.

58. **Every uncollected turn reaches the parent.** When a later turn opens before an earlier turn's result was
    collected, collecting the task (a collect, an `await`, or the notice's collect hint) returns every uncollected
    turn's result, oldest first, then the latest turn's status line. A result whose held messages opened a new turn
    says so in one line, and a notice never lists its own task as running. A turn counts as collected once any path
    has delivered its result to the parent, and that mark is durable, so a restarted or taking-over process
    neither repeats nor skips a turn. Why: a message held for a task that settles first opens a turn of its own,
    and returning only the latest turn would hide the answer to the brief behind it.
59. **On Claude Code, only the main conversation's waits end early.** The prompt marker of 57 is per parent session,
    and a subagent shares its parent's session id yet cannot see the user's message, so ending its wait would only
    break its work. The PreToolUse hook therefore also matches subzero's tools and records each call's agent id,
    keyed by the tool-use id that Claude Code gives both the hook and the MCP request (probe below). The server
    ends a wait early only for a call whose marker is found and records no agent id; a call with an agent id, or
    with no marker found, keeps waiting. Why: this decides between breaking subagents and not ending waits at all,
    and the probe shows the safe trigger exists.
60. **Messages that did not reach a child are replayed, and a reload reports what stopped.** When a turn is abandoned
    before its child sent its prompt, its messages are replayed in order before the next turn's own message, and the
    reply says so. After a pi reload or resume, the parent's next turn carries one notice that lists the tasks a
    session end stopped and the messages that did not reach them, once. Why: a message the parent wrote must not
    vanish silently with a stopped child, and a parent that is not told cannot repeat it.
61. **The Claude Code server offers no MCP tasks.** This replaces the MCP-task part of 30 (decided 2026-11-24). The
    server no longer advertises the tasks capability or marks `delegate` as task-capable, and the SDK refuses a
    task-augmented call without starting a child. `wait` defaults to true, the readiness marker holds no task mode,
    and the routing text and deny reason always ask for `wait: false` and then `await`. A background result reaches
    Claude only through a wake marker, so the "whatever the task mode" clauses of 54 and 55 no longer qualify
    anything. Why: Claude Code 2.1.322 never sent the task parameter, interactive or under `claude -p`, so the branch
    was never used. It still had to be accounted for in every v0.2 rule, and it left a waited task-mode `delegate`
    that could not end early when the user typed. If a later Claude Code selects MCP tasks, the branch is rebuilt
    against what that version actually does.
62. **On Claude Code, `delegate` and `continue` run in the background unless asked to wait.** This replaces the
    `wait` default of 30 and of 55 (decided 2026-11-24). `wait` defaults to false on both tools; `wait: true` returns
    the result inline. A non-interactive or unidentified session still always waits, because a background result
    there is lost when Claude exits. The routing text and deny reason no longer spell out `wait: false`. Why: the wake
    hook delivered and cleared background results correctly in the live checks, waiting by default dated from before
    that was known, and pi's `subagent` and `subzero_continue` already run in the background by default.

Checked on pi 1.5.2 on 2026-11-23, with subzero's child flags and a real model: relaunching with
`--session-id <task id>` and the same `--session-dir`, without `--session`, reopens the existing session (the child
recalled a word from turn 1); a `steer` sent during the turn's last model call, with no tools, is answered
`disposition: "queued"` and read before `agent_settled`, in the same turn; `/reload` (through `ctx.reload()`, the
same flow) keeps the pi session id. pi's `steer` reply does not promise the message stays queued (`clear_queue`
drops it), so "delivered" means accepted before `agent_settled`, as PiDriver says.

Checked on Claude Code 2.1.330 on 2026-11-23 (spike-results.md): a PreToolUse hook for an MCP tool call carries
`tool_use_id`, and `agent_id` and `agent_type` only when a subagent made the call; the MCP server receives the same id
as `params._meta["claudecode/toolUseId"]`. So the call marker of 59 is keyed by the tool-use id alone, and no
input-hash fallback is needed.

## Decisions for per-agent child launch settings (2026-11-25)

These were decided one at a time with the user while planning `pi-egg-memory` (`egg_mind`) support; the plan is
[plans/2026-11-25-1557-feat-per-agent-child-launch-settings-plan.md](plans/2026-11-25-1557-feat-per-agent-child-launch-settings-plan.md).
They extend decision 14's "passed down via env" idea to identity, and relax the global-only rule for `hosts.pi.extensions`
by name only.

63. **Every pi child of a task knows who it is, and an agent opts into extensions by name.**
    - **Identity.** Every pi child run of a task starts with `SUBZERO_AGENT_NAME`, `SUBZERO_TASK_ID` and
      `SUBZERO_PROJECT_ROOT`, replacing any inherited value of the same name. `SUBZERO_AGENT_NAME` is the bare agent
      entry name (`critic`, never `critic:large`; `fallback` when an unknown agent fell back), a key from the committed
      project file, so it is repository-chosen free text. Runs that belong to no task (model listing and check,
      prerequisites, version check, session export) have all three removed from their environment. Subzero never
      reads the three as inputs. The names are a stable contract for extension authors, and a signed integrity token
      can be added later without renaming them. Why: egg_mind's `critic != author` rule must not depend on a model
      passing `actor: "critic"` itself. Chosen over a signed token or brokered state writes now: a child with bash can
      still write the state file or run `subzero run --agent critic`, which is accepted and named in the docs.
    - **Named extensions.** The global file may hold `named_extensions` under `hosts.pi`, a map from a name
      (`[a-z0-9][a-z0-9._-]*`) to an absolute path, beside the unchanged always-on `extensions` list. An agent in the
      project file may list `extensions: [name, …]`. The project file never holds a path, so a cloned repository can
      only pick code the user already trusts, and a `hosts` key in the project file stays a load error. Chosen over
      project-file paths behind the unbuilt trust step (P16) and over project-file paths with no gate.
      Chosen over a per-entry `always` flag and over opt-in only: existing global files keep working.
    - **Resolution.** The pi driver resolves the names at the start of every child run, before spawn: always-on files
      first, then the agent's named files in its order, duplicates removed by real path. A name the map lacks, or a
      file that does not exist, fails that run with the failure kind `error` and a message that names the extension
      and the global file; a task id is returned, so Claude Code never passes the work back to its own Agent tool,
      and other agents keep working. Chosen over refusing the `delegate` call itself. Child host options are read
      fresh from the global file at each run start (first, queued, continued and auto-opened turns alike), so a
      continued task keeps the extension names of the agent it started with and resolves them against the global file
      as it is at each turn. This also fixes auto-opened and queued turns reading stale always-on options.
    - **Models.** Named extensions take no part in the model listing or model check. An extension that registers a
      model provider belongs in the always-on list.
    - **Attach.** `subzero attach` and `/subzero attach` use the task's identity and the `CHILD_ENV` variables: the
      attach capability returns the command with its environment assignments, which the CLI sets and prints in its
      non-interactive mode and the pi parent prints. Chosen over stripping identity: whoever attaches acts inside that
      agent's session.
    - **Versions.** Older builds reject `named_extensions` under `hosts.pi` and the `extensions` agent field, and no
      key placement exists that they would tolerate, so a Claude Code plugin and a pi package that share these files
      must both run this version or later.
    - **Network.** Children stay offline. pi's offline mode stops only package installs and updates, the model catalog
      refresh, the version check and helper binary downloads; it does not stop network calls by extensions or bash,
      so no per-agent network setting is added. `--tools` is an allowlist that also filters extension-registered
      tools, so an agent lists each extension tool it should be offered.

## Decisions for per-child worktree isolation (2026-11-25)

These were decided one at a time with the user while planning parallel `pi-egg-memory` (`egg_mind`) builders; the plan is
[plans/2026-11-25-1805-feat-per-child-git-worktree-isolation-plan.md](plans/2026-11-25-1805-feat-per-child-git-worktree-isolation-plan.md).
They implement D8's `workspace: worktree` for parallel writers and narrow its "no snapshots" sentence.

64. **A task can run in its own git worktree, and subzero commits what the child left onto a task branch.**
    - **Opt-in.** An agent entry sets `workspace: worktree` (default `shared`), and a delegate call overrides it in either
      direction (`workspace` on Claude Code's `delegate`, `worktree` on pi's `subagent`). The project file may set it
      because it only narrows where a child writes. Chosen over agent-only and call-only. `fork` and `isolation`
      requests stay refused on pi, and Claude's own `isolation: worktree` Agent spawns stay on Claude's Agent tool.
    - **Layout and start.** The worktree is `<store folder>/worktrees/<task id>` on the branch `subzero/<task id>`, cut
      from the project root's HEAD when the child starts and locked while a run uses it. Uncommitted edits in the
      root are not carried over, and the reply and the Result say so. A root that is a folder inside the repository
      maps to the same folder in the worktree. Chosen over the OS temp directory (it does not survive a reboot, so a
      crashed run would lose its uncommitted files), over refusing a dirty root, and over snapshotting it.
    - **Identity.** `SUBZERO_PROJECT_ROOT` keeps naming the shared project root, so a child in a worktree still writes
      the one shared state file. The attach command takes that root from the task, not from the launch spec's working
      directory.
    - **Capture.** When a run ends in any end state except a forced cancel, subzero stages everything not ignored and
      commits it as `subzero` with signing and hooks off, but only while the worktree is still on the task branch. The
      Result names the branch, the commit, the start commit, the path and whether anything changed. This narrows D8:
      subzero still keeps no copies or snapshots of workspace files; the settle commit is git's own record.
    - **Removal.** A task that changed nothing (branch still at its start commit, tree clean) has its worktree and
      branch removed at settle. Any other worktree stays until discarded. A crash, an abandoned task or a forced
      shutdown commits nothing and leaves the worktree, and the task's status shows where it is. Continue recreates a
      missing directory on the task branch, or a fresh one from HEAD when the branch is gone.
    - **Discard.** A discard action on both parents removes a settled task's worktree and branch. It refuses a running
      task, and refuses unmerged commits (not reachable from the root's HEAD) or uncommitted changes unless the caller
      passes force. A parent's tools accept force, so an unattended parent can drop the builder it did not merge; the
      output names the loss. Chosen over a person-only force, which would leave that parent unable to clean up. A squash
      or rebase merge is not seen as merged and needs force.
    - **Failure.** A worktree that cannot be created (not a git repository, a bare one, no commits, git missing) fails
      that task with the reason, and never falls back to the shared root.
    - **Limits.** A worktree holds tracked files only, so there is no `node_modules`, build output or `.env`; submodules,
      LFS and sparse checkouts are not supported; `git add -A` commits whatever is not ignored; each parallel builder
      costs a full checkout. Setting up untracked files is deferred until real swarms show what is needed.

## Decisions for advertising named agents to the parent (2026-11-25)

These were decided one at a time with the user while planning area D of the `pi-egg-memory` additions; the plan is
[plans/2026-11-25-2342-feat-advertise-named-agents-to-parent-plan.md](plans/2026-11-25-2342-feat-advertise-named-agents-to-parent-plan.md).

65. **Each parent's delegate tool description lists the agents the project's agent file defines.**
    - **Where.** The list is appended to the existing description: the Claude `delegate` description, which is rebuilt at
      every tool listing, and the pi `subagent` description, which is rebuilt at session start and after an init write.
      Chosen over a separate listing tool (the parent would still have to know to call it) and over both surfaces (two
      surfaces per parent cost more than they earn).
    - **What.** Every agent except `general` and `fallback`, in the order the project file holds them (the global file
      cannot define agents). Each line gives the name, a one-line description and a `(worktree)` marker for an agent
      whose default workspace is worktree. Chosen over an `advertise: false` key: the description is already required
      text the author wrote for the agent, and no config key is asked for. An agent that should not be offered is still
      callable by name.
    - **Bounds.** At most 10 agents are listed, each description is cut to 100 characters and each name to 40, with
      every run of whitespace and control characters folded to one space. When more agents exist, the last line says how
      many are not shown and that any defined agent can still be passed by name. The Claude `delegate` tool is always
      loaded, so the list costs context every turn; the worst case is about 1.8 KB.
    - **Trust.** Descriptions come from the project's agent file, which is already executable configuration, and now reach
      the parent model's prompt. They are flattened to plain single-line text and nothing stricter: no escaping and no
      allow-list gate. The docs say that the text reaches the prompt.
    - **No filter.** An agent whose tier resolves to a host that has no child driver is still listed, and a call that
      names it fails with the usual tier error. Chosen over hiding it, which needs a tier resolution per agent per
      listing for a rare configuration.
    - **Unchanged.** A name the agent file does not hold still runs the read-only fallback agent with a notice, and the
      Claude routing hook text and the tier lists are as they were.

## Decisions for structured settle events and queue priority (2026-11-26)

These were decided one at a time with the user while planning area C of the `pi-egg-memory` additions; the plan is
[plans/2026-11-26-1941-feat-structured-settle-events-and-queue-priority-plan.md](plans/2026-11-26-1941-feat-structured-settle-events-and-queue-priority-plan.md).

66. **The pi parent publishes a structured event when a turn ends, and a waiting turn can carry a priority.**
    - **Where.** One event per ended turn, on the pi extension event bus, channel `subzero:turn-settled`, next to the
      prose completion notice, which is unchanged. Chosen over a Claude-readable record and over a tool both parents call
      (a polling tool spends the tokens this exists to save, and the Claude parent has no consumer yet). The Claude
      parent keeps its text notice and has no structured event.
    - **When.** For every ended turn of a task of the session, whatever opened it: completed, truncated, failed and
      cancelled, including a turn a waited call or `subzero_await` collected and a continuation a session cancel stopped
      while it claimed its turn. Not for a task abandoned across a reload (its reload report stays prose), not for another
      session, and not after the session closed. The event follows the write of the turn's result, so a listing shows the
      same state.
    - **Shape.** Version 1: session id, task id, turn, agent, status, failure kind and message when there are any,
      duration when there is one, usage, the worktree facts when there are any, and the caller's metadata. A turn
      cancelled before its child started has no usage, so its usage is all unavailable, never zero and never absent. The
      child's summary is left out, because the event stays small.
    - **Metadata.** The pi `subagent` tool takes an optional `meta` map of short text values (at most 8 keys, keys of 1 to
      40 letters, digits, `_`, `.` and `-`, values of at most 200 characters; a call over a bound is refused with the
      limit named). It is kept in the task record, so a task continued in another process echoes it, and it is never given
      to the child. Chosen over a single label string and over free JSON (several ids need no packing format, and a
      bounded map is hard to misuse as a side channel). The Claude parent takes no metadata.
    - **Priority.** `low`, `normal` (the default) and `high` on the start and continue tools of both parents. A waiting
      turn with the highest priority starts first, and equal priorities start in the order they queued. A running child is
      never preempted, and a priority has no effect while a slot is free. The priority is fixed when the turn queues; a
      turn opened by held messages or unread steering messages takes the priority of the turn before it, so a critic whose
      follow-up opens a turn does not fall behind the builds. A steady stream of `high` turns can hold a `low` turn back
      without bound; that is accepted. Chosen over slot counts (an ordering fixes the starvation, counts do not) and over
      an integer range (a model picks a word reliably). The queue is still per process.

67. **Optional execution timeout.** An agent may omit its timeout; built-in
    agents and setup without a timeout have none. Existing numeric timeouts
    and saved task definitions retain their behavior. This supersedes the
    required timeout and 1200-second default in decisions 10 and 43.

68. **The pi await has no cap, and a queued task shows its place and no clock.**
    - **Await on pi.** `subzero_await` waits until every task it names has a result. It has no timeout and no
      parameter to set one, so the pi tool call line shows none and the parent model cannot send one. It still ends
      early when the user types (the children keep running) or presses Escape (which stops the session's tasks), as
      decision 38 says. Chosen over keeping the 30-second default with the number hidden, and over a longer default: the
      parent model sent a timeout of its own and treated the "still running" reply as trouble. A hung child with no
      execution timeout (decision 67) now keeps the parent blocked until the user types or presses Escape; that is
      accepted. A task another process owns is still answered at once with its status line.
    - **Claude Code.** `await` there keeps its 30-second default and 600-second cap, because Claude Code ends a wait
      through a hook (decision 57) and has call limits of its own. Chosen over removing the cap there too. The service
      wait takes an optional bound, so the two front ends share it.
    - **Queued status.** A queued task's status line names its model and its place, or the model and "another
      session's queue", and gives no time waited. The wording belongs to the Delegation service, so it changes on pi,
      Claude Code and the CLI together. Chosen over showing the wait once when the task starts, and over a clock
      refreshed only when the place changes: a growing number reads as a stall while the task only waits for a slot.
      A running task keeps its elapsed time from launch, and the Claude Code progress line keeps its own.
    Plan: [plans/2026-12-04-1256-feat-pi-await-wait-and-queued-status-plan.md](plans/2026-12-04-1256-feat-pi-await-wait-and-queued-status-plan.md).
    Amended by decision 73: the await has no model-set timeout, and a fixed heartbeat returns a snapshot.

69. **A worktree task can start from a base, an earlier task branch or any ref, instead of the project root's HEAD.**
    This amends decision 64's "cut from the project root's HEAD" and "a fresh one from HEAD when the branch is gone".
    Capture, removal, discard and the settle event (decisions 64 and 66) otherwise stand.
    - **Where.** An optional `base` on pi's `subagent` and Claude Code's `delegate`; there is no new tool and no `fresh`
      option on `subzero_continue`. A coordinator whose builder overflowed its context starts a new child with a fresh
      context on top of the unverified branch, without merging it into `main` and without writing git steps into the
      brief. Chosen over a `fresh` flag on `subzero_continue`: a second way to do one thing, and a rule would be needed
      for what "the same agent" means once the agent file has changed. The command line takes no `base`.
    - **What it names.** A well-formed task id means the branch `subzero/<id>` of any task in the store, also one of
      another session; any other value is a git ref or commit in the project root. Chosen over task ids only and over refs
      only: a swarm stacks tasks in one session, and a restarted session or a feature branch needs the ref form.
    - **Resolved once.** The base is resolved to a commit when the call is made and stored in the task record, so a task
      that waits in the queue, or is continued after its worktree was removed or its branch deleted, still starts from
      that commit and never from HEAD. The branch is cut by commit, so a base branch that another worktree has checked out
      is no obstacle. `base` implies a worktree: it is refused with `worktree: false` or `workspace: shared`, and an agent
      whose default is shared runs in a worktree with a notice that says so.
    - **Refused before any task is made.** A base naming a task that is queued or running, because a running task's branch
      holds only its last commit and the base would be quietly stale; a base whose work was not fully recorded (a capture
      note, no worktree facts after a forced cancel, or an abandoned task), because a child on a base with missing work is
      hard for the coordinator to notice, with the advice to continue or discard that task; and each of an unknown task, a
      shared task, a discarded task, a task that made no changes, a gone branch and a value that names no commit, with a
      plain message that never repeats a value that is not a well-formed task id. Chosen over allowing a running or
      incomplete base with a notice, and over ignoring it.
    - **The running check is by branch name only.** `base: "subzero/<id>"` and the task id are checked; a raw commit id is
      not. Chosen over comparing commits: a builder that just started has its start commit as its tip, often the same
      commit as `main`, so a commit check would refuse `base: "main"`. The commit-id backdoor is accepted and documented.
      A stacked task also needs its base commit to exist: if its only branch is discarded and git collects the commit, a
      later worktree creation fails with the usual error.
    - **Told to the child and the parent.** The stored brief ends with `Workspace starts from <ref> at commit <sha>`, the
      reply notice names the ref and commit instead of "the HEAD of the project root", and the worktree facts, status text
      and listing name the base ref next to the start commit.
    - **Discard keeps its rule and adds counts.** When the start commit of a task with a base is not reachable from the
      project root's HEAD, the refusal reports the commits new since the start and those inherited from the base
      separately; `force` is unchanged. Chosen over treating the base's commits as owned by the base: that could delete
      work nobody else holds once the base branch is discarded.
    Plan: [plans/2026-12-04-1728-feat-branch-based-fresh-context-worktrees-plan.md](plans/2026-12-04-1728-feat-branch-based-fresh-context-worktrees-plan.md).

70. **pi's `subzero_await` can return at the first result, and every tool that takes a task id checks it first.**
    This extends decision 68 (pi's await waits with no cap and no timeout parameter) and does not reverse it; decision 38
    (a typed message ends a wait, Escape stops the session) stands.
    - **Where.** An optional `wait_for` of `all` or `any` on pi's `subzero_await` only. `all`, also the default, is the
      wait of decision 68. `any` returns when at least one named task has a result that was not collected before. Claude
      Code's `await` gets no `wait_for`: the 37-minute block in the `q-fleet-egg` swarm was a pi symptom, and Claude
      Code's await is bounded by its 600-second cap and its hook. Chosen over both parents.
    - **A dedicated wait, not a race.** `DelegationService.waitAny` peeks at every task without marking, waits for the
      first live task to settle, and then collects again, which marks exactly the turns it returns. Chosen over a
      `Promise.race` over `waitFor`: the single-task wait marks its task collected, so every losing task would be marked
      collected without its result being read.
    - **Settled and uncollected results end it at once, and all are returned.** Chosen over returning only the first: a
      result that is already there should not cost another call. A collected result never ends an `any` wait. When no
      named task can ever produce a result (all collected, in another process or abandoned) the call returns their status
      lines at once with a note and never waits.
    - **The reply starts with one line.** It says how many named tasks have a result and that the rest report by
      completion notice, so a weak model does not await them again. Chosen over bare per-task blocks.
    - **A completion notice does not mark a turn collected.** `notice()` only builds text; the result stays uncollected
      until an await or collect returns it, once. So an await after a notice returns the result, and a loser of an `any`
      wait gets its notice and loses no result.
    - **A bad id rejects the whole call before any waiting.** Malformed ids and well-formed ids that no task in the store
      has fail with `isError: true` on pi's `subzero_await`, `subzero_tasks`, `subzero_continue` and `subzero_discard`, and
      on Claude Code's `await` and `continue`. The error names the argument and position (`tasks[0]`), never the value,
      and lists this session's task ids, newest first, at most 20 and then a count. Chosen over rejecting only the bad id,
      and over echoing a prefix: a long result hides a partial error from a weak model, and echoed hallucinated text kept
      the loop going (a garbled 260-character string came back as a normal result and was answered with 269 calls).
    - **Unknown means not in the store at all.** An id of another session's task still works, so a restarted session reads
      its predecessor's tasks. Who may read what is a separate decision. Chosen over "not this session's task".
    - **The other id tools change wording only.** pi's `subzero_cancel` and Claude Code's `tasks` and `cancel` use the same
      shape wording, without the value; they get no list and no existence check. The slash commands keep their messages.
    Plan: [plans/2026-12-04-1729-feat-pi-await-any-and-task-id-hardening-plan.md](plans/2026-12-04-1729-feat-pi-await-any-and-task-id-hardening-plan.md).
    Amended by decision 73: the reply no longer says the others need no further await.

71. **A project can require a named agent, and a repeated delegation does not start the same work twice.**
    This narrows decision 16 (an omitted agent or `general` runs `general`) and decision 19 (`subzero run` may omit the
    agent) for projects that opt in, and adds duplicate suppression. Decision 66 (`meta` stays opaque) stands, which is why
    `key` is a separate field. Decisions 69 and 70 hold their numbers; this one is 71.
    - **The guard is an opt-in project key, `require_agent: true`.** Chosen over on by default whenever a project has named
      agents, and over a soft notice that still runs `general`: a default would change every existing project and the Claude
      routing hook, which rely on an omitted agent running `general`. Only the project file can set it (the global file
      refuses it like any key it does not hold), because the project file defines the agents and a requirement with no
      agents to require means nothing. `require_agent: true` with no agent beyond `general` and `fallback` is a load error,
      except in the lenient loads that guided setup uses to repair a file.
    - **It covers omission, `general`, `fallback` and an unknown name.** Chosen over covering omission only: a typo that
      silently runs a weaker read-only agent is the same failure. `general` and `fallback` count as defined only when the
      project file declares them; the built-in ones the loader fills in do not. `delegate` and the empty string count as
      omitted. The refusal makes no task and lists the named agents.
    - **One rule everywhere, including `subzero run`.** Chosen over exempting the command line: a second code path for a
      person who can pass `--agent`. The check sits in the agent chooser of the delegation service, before any base work.
    - **Claude Code's generic routing is switched off under the guard, and says so.** The hook sends generic spawns with no
      agent and passes them back to Claude when `delegate` is refused, so the guard would turn routing off with no signal.
      Chosen over rejecting the combination at load time, and over exempting the hook's call, which would leave `general`
      open to any model. The hook allows every spawn, the session-start text says routing is off because the project
      requires a named agent, and a refusal carries no advice to pass the spawn back.
    - **The agent parameter text becomes neutral for everyone.** The pi schema text is fixed when the tool is registered, so
      "no agent runs the general agent" moves to the tool description, which is rebuilt per project and leaves it out under
      the key. Chosen over a per-project parameter description.
    - **Duplicates are suppressed by a key and by an identical call, with the key first.** A call matches an active task
      (queued or running) of the same session. With a `key` only the key is compared. Without one, the resolved agent, the
      model, the workspace, the base commit and the rendered brief must all be the same, and the earliest started task is
      returned. Chosen over brief matching alone, which would have caught none of the three `a4` spawns of the
      `q-fleet-egg` swarm (their briefs differed in a few words), and over a key alone, which a weak model omits.
    - **`key` is a separate field on pi's `subagent` only.** 1 to 64 characters of letters, digits, `_`, `.`, `-` and `:`.
      It is kept in memory with the task and never written to the task record. Chosen over reading a `meta` value, and over
      giving Claude Code's `delegate` one: that tool still gets the identical-call match, which lives in the service.
    - **A repeated key with a different brief returns the existing task.** Chosen over refusing: a retrying model gets a
      usable answer and not an error it may retry again. The notice names the task, says the brief, files, priority and
      metadata of the call were not used, and says that cancelling the task first replaces it.
    - **A suppressed call owns nothing.** It attaches no abort cancel, no event, no queue admission and does not report a
      task to its front end; a waited one waits on the existing task. A task with a result never suppresses a call, and a
      settled task reopened by a continuation counts as active while its new turn runs. The lookup, the start and the
      record are one run with no wait, so two calls made together match each other. A call with no session is never
      suppressed, and the match looks only at this process.
    - **Best-of-N needs distinct keys.** A caller that wants the same brief run several times on the same model gets
      suppression unless it passes distinct keys; the notice says so and the key is the way out.
    Plan: [plans/2026-12-04-1730-feat-require-agent-guard-and-active-task-dedup-plan.md](plans/2026-12-04-1730-feat-require-agent-guard-and-active-task-dedup-plan.md).

## Decisions for child containment (2026-12)

72. **Opt-in containment limits and a sweep of the processes a child leaves behind.** This adds three optional limits
    next to decision 67's optional `timeout`, and changes neither it nor the rest of decision 43.
    - **Three optional agent keys.** `idle_timeout` (seconds), `max_turns` and `max_tokens`. An agent that omits one has
      no such limit; built-in and generated agents carry none, and no setup path writes a value. _Amended by decision 75:
      the `general` and `fallback` entries that `init <model>` writes carry `max_turns` and `max_tokens`; the built-in
      agents still carry none and no starter entry carries `idle_timeout`._ A value that is not
      positive, not finite, or (for the two counts) not a whole number fails to load with the agent named. They are
      frozen with the task, so a continuation keeps the values the task was created with. Chosen over a default-on
      `idle_timeout` and over defaults for all three: a slow local model can spend many minutes prefilling a long
      context, and a surprise kill costs more than the one setup line.
    - **`idle_timeout` resets on any pi event.** Streamed tool output and model deltas count, so only a silent child
      trips it. It starts at spawn, so queue time never counts, and a steer does not touch it. Chosen over resetting on
      tool and settle events only, and over a cap on a single tool call: a noisy but healthy test run must survive.
      pi sends nothing during prefill or the model call of a compaction, so a short value can trip there; the docs say so.
    - **The budgets are per turn.** `max_turns` counts pi turns (model rounds) at `turn_start`; `max_tokens` is the
      turn's tokens as the `usage: tokens` line measures them, read from pi's `get_session_stats` after each finished
      message, cache reads included. Both start at zero on each new turn and a steer does not reset them. Chosen over
      a per-task total and over restarting on a steer: a steered runaway must still trip. A figure pi cannot supply
      leaves `max_tokens` unenforced with a warning, never a wrong trip.
    - **A trip fails the run with its own failure kind** (`idle_timeout`, `max_turns`, `max_tokens`) and keeps the session
      and any worktree, so the coordinator can continue the task or start from its branch. Chosen over reusing
      `timeout` and over killing only the hung tool: the coordinator must tell hung, ran too long and spent too much
      apart. The settle event stays at version 1 and gains the three values.
    - **Leftover processes.** A child run carries a new variable, `SUBZERO_RUN_TASK=<task id>`. It is not one of the
      three identity variables (decision 63's contract that the driver never reads those stays true, and a terminal
      attach to a task is never mistaken for its run); the attach command and every other pi process never set it.
      After pi has exited, a cancel, a trip, a `timeout` or a crash sends `SIGTERM` to every process that still carries
      the tag, `SIGKILL` after a short grace, by PID and after a start-time recheck, and the result names what it
      killed. A normal settle kills nothing and lists what still runs, with PID, command and memory. Chosen over killing
      on every end and over never killing: a settled builder may have started a process on purpose, and a stopped one
      must not leave 15 GB behind.
    - **macOS limit.** `ps -E` shows the environment of the user's own processes except Apple-signed binaries, so a
      leftover `/bin/sh` or `sleep` is not attributable. In a worktree task only, an unreadable process whose parent is
      PID 1 and whose working directory is inside the worktree is matched and marked. A shared workspace has no such
      fallback.
    - **Live status.** The driver emits a throttled `live_status` event with the pi-turn count, the active tool, the
      time of the last event and the tokens and context percent. It is written to the running turn's file and never
      to `events.jsonl`, for the coordinator view to read.
    Plan: [plans/2026-12-18-1728-feat-child-containment-plan.md](plans/2026-12-18-1728-feat-child-containment-plan.md).

## Decisions for the coordinator view (2026-12-18)

73. **pi's await returns a heartbeat snapshot, task listings show live status, and several coordinator wordings and
    notices change.** This narrows decision 68's "no timeout" to "no model-set timeout" and keeps its other bullets (the
    Claude Code await, the queued status). It replaces decision 70's "so a weak model does not await them again" with a
    neutral clause. Decisions 38 and 57 and the `any` semantics of decision 70 stand.
    - **The heartbeat is a fixed interval from configuration (KTD1 to KTD3).** _Amended by decision 74: the interval is
      the point where the wait is checked, and it can extend while every running task is active._ A pi `subzero_await` that has waited the
      interval without every named task finishing returns, for `all` and for `any`. It returns every result already
      there, whole and marked delivered as after a typed message, and the status line with the live line of each task
      still running. It says the pause is routine, that no task was stopped, and that the coordinator may await again,
      steer or cancel. The tasks keep running and each still reports by completion notice when it ends. The interval is
      the `await.heartbeat` key, in seconds, default 600, in the agent file or the global file and merged by key like
      `routing`; it is not a tool parameter. A typed message wins over the timer, and a timer that fires as every task
      settles returns plainly. Chosen over an optional `max_wait_s` parameter, over both a key and a parameter, and over
      a timeout per wait inside the service: the timeout a model chose is what decision 68 removed, a parameter that a
      model never sets leaves the hang in place, and one timer in the extension ends the existing wait without any
      service change. The key sits in its own `await` block, not under `hosts.pi` (child host options owned by the child
      driver, with no per-project value), not on `routing` (Claude Code's block) and not in an environment variable (no
      per-project value). There is no off switch: a value of a day or more is the way to wait long. A global file that
      holds `await` is refused as an unknown key by an older subzero.
    - **Claude Code is unchanged.** Its `await` already returns after 30 seconds by default and 600 at most, so the
      heartbeat is on pi only. Chosen over a snapshot on every "still running" reply there.
    - **One live line in every listing and status reply.** A running task's status line ends with the active tool and
      its run time, the pi-turn count, the age of the last event, the tokens and the context percent. A figure with no
      value reads `unavailable`; a task with no live status yet reads `no live status reported yet`. It reaches pi,
      Claude Code `tasks`, the command line listing, the single-task status and the heartbeat reply through the shared
      status text, and reads only what the child containment work stores for a running task (decision 72). A last event
      that is five minutes old or older adds a neutral note and never advice to cancel. Chosen over pi only, and over a
      fallback read of the event log: one change removes the blind spot everywhere and the log holds none of it.
    - **The default `subzero_tasks` view is what is happening now.** Running and queued tasks come first, with the
      settled ones counted on one line and the way to list them; `status` takes `running`, `settled` or `all`, and any
      other value or a `task` given together with `status` is an error. `all` lists newest first, and `/subzero` uses it.
      Chosen over keeping the full list and over a capped full list: nothing parses this text and results stay reachable
      by id. Claude Code `tasks` and the command line keep their lists and gain only the live line.
    - **`subzero_discard` takes a list.** `task` is one id or a list. Every id is checked first, so one bad id fails the
      whole call before anything is discarded. Each id then gets its own outcome line, one refusal does not stop the
      others, and `force` applies to all. Chosen over a separate batch tool, over a `tasks` array beside `task` and over
      parallel discards, which would all take git locks in the project root. A single id keeps its reply. A list is an
      error only when every id was refused.
    - **Only the coordinator's own cancel skips the stopped notice.** `subzero_cancel` sends no `subzero-stopped`
      notice, because its result already says what happened and the notice used to arrive a turn or more late. Escape,
      `/subzero cancel` and every other stop keep it. Chosen over suppressing it on every cancel path and over
      delivering it at once: a cancel by a person is news to the coordinator.
    - **The `continue` hint.** The error for `subagent(action: 'continue')` names `subzero_continue`.
    - **Neutral still-running wording.** Every reply and tool description that said running tasks need no further await
      now says how many are still running and that the coordinator should call `subzero_await` again if it needs their
      results before finishing the turn, or end its turn to receive completion notices in an interactive session.
      Chosen over wording that depends on the session mode: the audited coordinators stayed in one long turn and had to
      await again in most calls.
    Plan: [plans/2026-12-18-1728-feat-coordinator-view-plan.md](plans/2026-12-18-1728-feat-coordinator-view-plan.md).

## Decisions for the activity-aware heartbeat (2026-12-19)

74. **A pi `subzero_await` waits past the heartbeat while every running task is active, up to a ceiling.** This amends
    decision 73's "fixed interval": the interval is now where the wait is checked, and the tool description no longer
    calls it fixed. Claude Code's `await` is unchanged.
    - **Activity check with a hard ceiling.** When the heartbeat passes and every running task the call waits on has had a
      pi event in the last 60 seconds, the call waits one more interval, and returns at the ceiling at the latest.
      Chosen over a check with no ceiling, over a config-only change in the egg-bench profiles, and over a higher default
      heartbeat: with no ceiling the 302.6-minute blind wait on `sz-r3mgzr` comes back while the guardrails are off, and
      the other two also delay the snapshot for a quiet child.
    - **The default ceiling is 3 × heartbeat,** capped at 2147483, and the optional key `await.max_heartbeat` (seconds)
      overrides it. Chosen over `max(1800, heartbeat)` and `heartbeat + 1200`: `max(1800, heartbeat)` lets a short
      heartbeat wait 30 minutes unseen and does nothing at a heartbeat of 1800 or more.
    - **Only running tasks are checked.** A queued task never has events, so requiring every unfinished task to be active
      would wake the coordinator at every interval whenever an await included a queued task. A running task with no live
      status yet counts as quiet.
    - **Minimal surface.** The 60-second window is fixed and sits well above the child's 5-second live-status update.
      `max_heartbeat` is the only new key and the heartbeat reply keeps its wording, except that the headline gives the
      time actually waited.
    - **The check runs only at each interval.** Checking in between would wake the coordinator more often; the cost is a
      lag of up to one interval before a task that went quiet is seen.
    - **`max_heartbeat` equal to the heartbeat turns the check off, and a smaller value is a load error** that names both
      values, checked after the layers merge. No separate switch.
    - **The timer decides and the wait is never restarted (KTD1).** The extension peeks each awaited task without marking
      anything delivered and either aborts the wait or arms the next timer. Chosen over aborting and waiting again:
      `waitFor` and `waitAny` mark a collected result delivered, so a second wait on the same ids would answer
      `delivered` instead of the result text.
    - **The tool description states the project's own figures.** The `subzero_await` description gives the interval and
      the ceiling from the project's `await` settings, read each time pi declares the tools (`prepareLoadout`, as the
      `subagent` description already is; corrected by decision 76: the `subagent` text is cached and rebuilt only by the
      extension), and the defaults when the agent file does not load. With `max_heartbeat` equal to
      `heartbeat` it names the interval only. Chosen over a fixed text with the default figures, which misstates the wait
      in a configured project, and over a text with no figures, which tells the model nothing about how long a wait runs.
      A change to the agent file shows in the description the next time the tools are declared.
    - **A global file that holds `await.max_heartbeat` is refused as an unknown key by an older subzero.**
    Plan: [plans/2026-12-19-1533-feat-activity-aware-await-heartbeat-plan.md](plans/2026-12-19-1533-feat-activity-aware-await-heartbeat-plan.md).

## Decisions for optimized default agent parameters (2026-12-20)

75. **The starter `general` and `fallback` entries carry containment limits, and the built-in agents still carry none.**
    This amends decision 72's statements that built-in and generated agents carry none of the three limits and that no
    setup path writes a value. It keeps the rest of decision 72: the three keys are opt-in at runtime, a trip fails the
    task and keeps the session, and a slow local model can be killed by a short idle limit.
    - **Backstops go into new files, not into the built-ins.** `init <model>` writes visible, editable `max_turns` and
      `max_tokens` into the `general` and `fallback` entries it adds. The built-ins and every existing project file run
      as before. Chosen over changing no default, which leaves the 204M-token runaway (`sz-mwsdto`, 826 consecutive
      calls) unprotected for anyone who never reads the docs, and over runtime caps on the built-ins, which kill runs
      that used to work and are the surprise decision 72 rejected.
    - **Starter `general` is 140 turns and 40,000,000 tokens; starter `fallback` is 50 turns and 20,000,000 tokens.**
      Chosen over 100 turns: three heavy MiniTorch builders (`tensor_ops`, `tensor_functions`, `fast_ops`) tripped
      `max_turns: 100` in final testing, while 140 and 40M still stop the 250 to 826 turn and 75M to 204M token
      runaways. A trip is recoverable (the session and any worktree stay), so a cap that is a little tight costs less
      than none. The fallback is read-only and reached only by a mistyped agent name.
    - **No starter entry carries `idle_timeout`.** A model that prefills a long context or compiles quietly sends no pi
      event, and a short idle limit would kill it. This keeps decision 72's safety reason for the one key it still
      applies to. The archetypes carry one, because their author knows the role.
    - **The `await` default stays.** Heartbeat 600 with the ceiling of 3 × 600 seconds was validated on MiniTorch and
      Spaceship Titanic, so starter files get no `await:` block.
    - **The limits are constants of AgentConfig, written by the starter writer (KTD1, KTD2).** `StarterSpec`, the CLI
      and the pi quick path do not change, and the init report names the limits from the same constants. Chosen over
      passing the numbers through `StarterSpec`, which makes both callers repeat them and lets them drift.
    - **One archetype table with provenance, scaled to the model (KTD5, KTD8).** `skills/new-agent/archetypes.md` holds
      explorer, builder, reviewer and trainer presets with the benchmark behind each, and scales `max_tokens` by the
      usable context over 200K, with floors of 5M (read-only) and 10M (writer). A test loads every preset. Chosen over a
      table copied without provenance and over a formula alone: `max_tokens` counts cache reads, so the same 40M means
      very different things on a 32K and a 500K model.
    - **Guided init is unchanged.** It writes tiers and limits only and cannot add a `general` or a `fallback`.
    - **A file written by this version is rejected by versions before 0.2.0-preview.3,** which treat `max_turns` and
      `max_tokens` as unknown keys.
    Plan: [plans/2026-12-20-2204-feat-optimized-default-agent-parameters-plan.md](plans/2026-12-20-2204-feat-optimized-default-agent-parameters-plan.md).

## Decisions for the new-agent authoring skill (2026-12-20)

76. **`/subzero:new-agent` and `/subzero new-agent` guide a person from a goal to an agent entry and a role skill.**
    The command is new on both parents. It changes no config key and no setup-service operation, and it corrects decision
    74's sentence about when pi reads the `subagent` description.
    - **The command edits the files itself, then validates (KTD2).** It uses the parent's own edit and write tools after
      one confirmation, then checks the result and fixes a load error before it finishes. Chosen over new setup-service
      operations with preview and apply, which match `init` exactly but touch the AgentConfig, Cli and PiExtension
      contracts and cost about three times the work, and over a separate `agent apply` command. The loss is the
      stale-preview check and the refusal logic. Revisit if people break their files.
    - **One command per parent, person-only.** `disable-model-invocation: true`, as `init`, `cancel` and `tasks` have.
      It writes project files and changes what a coordinator can spawn, so only the person may start it. Chosen over a
      model-invocable command.
    - **Both parents in the same change.** Claude Code asks through `AskUserQuestion`. pi asks in plain chat, because a
      pi run has no per-turn grant that ends it, so no gated tool is needed. Chosen over Claude Code first and over a new
      gated ask tool for pi.
    - **Role skills live under `.agents/subzero-skills/<role>/SKILL.md`, always.** The path is read from the main project
      at task start and copied into the child's task folder, so a worktree needs no copy. It is not git-ignored, so a
      clone does not fail with `skill_mismatch`, and neither parent loads it: it is outside `.claude/skills/`, outside
      `.agents/skills/` and outside the git-ignored `.agents/subzero/` (P19). Chosen over `.claude/skills/` and
      `.agents/skills/`, which load a child's skill into the person's own session.
    - **One guide text, one owner (KTD1).** `skills/new-agent/guided-agent.md` owns the steps and the role skill
      sentences, and cites `archetypes.md` for every number. Both parents map its steps, as `guided-init.md` is mapped.
    - **State comes from three places (KTD3).** `config show` and `config models` (on pi, the extension's kickoff) give the
      status, tiers and context windows. The agent file text gives the agents and `skills:` names, because `config show`
      lists no agents. Chosen over adding agents to `config show`, which changes the Cli and setup contracts.
    - **The grants are limited paths (KTD4).** `Edit` and `Write` only on `/.agents/subzero.yaml` and
      `/.agents/subzero-skills/*/SKILL.md`, the two `config` reads, and the `cat` of its own guide files. No bare `Edit`,
      `Write` or `Bash(*)`. A grant that does not pre-approve in a live session is removed, never broadened.
    - **Writing rules (KTD5).** Make the smallest edit, say when a path is replaced, validate after the write and repair at
      most twice, then stop and report the file state.
    - **pi: the extension checks, composes the kickoff and registers no tool (KTD6, KTD7).** A new module reads the setup
      state, refuses like `init` for the statuses that need `init`, and sends one user message. After each settled run
      that changed the authored files it reads the state, checks each skill folder, sends the load error back as a
      follow-up at most twice in a row, and rebuilds the `subagent` text. Chosen over reusing the init tools, which are
      gated to a setup flow, over a new read-only tool, and over a hook on the agent's own write calls.
    - **`refused` is not sent to `init`.** Only `no-file`, `repairable`, `repair-other-first` and a missing `medium` tier
      are what `init` repairs. A refused file shows its load error with the fix-by-hand advice, as guided init does.
    - **The generated entry (KTD9).** `description` is 100 characters or fewer, `skills` lists the role skill, and a
      preset tier the project does not configure is replaced by a configured one. The kickoff is capped at 28,000
      characters (KTD10), about 7,000 tokens, for a small local model.
    - **Correction to decision 74.** pi's `subagent` text is cached and rebuilt at `session_start` and when the extension
      calls `refreshTierText`, not each time pi declares the tools, so a plain edit of the agent file shows in the next
      session. The agent file is read on every delegation, so a new agent can be named at once. Only its listing in the
      tool text is late, and the authoring command rebuilds it after a run that changed the file.
    - **Not changed.** `models.tiers`, `models.parallel`, `enabled` and the global file are never written by the command.
    Plan: [plans/2026-12-20-2205-feat-new-agent-new-swarm-authoring-skills-plan.md](plans/2026-12-20-2205-feat-new-agent-new-swarm-authoring-skills-plan.md).

## Decisions for importing an existing skill (2026-12-21)

77. **`new-agent` can build an agent on a skill from GitHub or from this machine, copied into the project unchanged.**
    This adds the `SkillSource` contract, the CLI verbs `skill stage` and `skill install`, and a second file in the pi
    package. It changes no config key and no setup-service operation.
    - **Explicit sources only (KTD14, KTD15, KTD18).** A `github.com` folder link of a public repository (branch, tag or
      full commit id) or a local folder path that starts with `/`, `~/`, `./` or `../`. Chosen over finding a skill by bare
      name, which needs a search path and a trust rule, and over accepting any URL, which needs a general fetch grant.
    - **Copied unchanged, and the generated role skill stays.** The agent lists both, so the role skill keeps the
      read-only and stop-when-done rules and the imported skill supplies the domain knowledge. Chosen over rewriting the
      copy for the child, which leaves model-edited third-party text that no longer matches upstream, and over importing
      the skill alone, which drops the scope rules that stopped a 28-minute prototype run.
    - **A summary with flags, and full text on request (KTD17).** The confirmation shows each file with its size, the
      commit and advisory flags (scripts and whether the agent has `bash`, links left out, tool names the agent lacks, size
      against the context window, licence files by name). Chosen over showing every file, a 34 KB dump per skill that
      people skim, and over copying markdown only, which breaks a skill that refers to its own script. The flags are not a
      security scan: the confirmation and the agent's `tools` are the limits.
    - **Git reads GitHub, and only its https transport on `github.com` (KTD14).** One commit is fetched without blobs, the
      folder is listed with modes and sizes, and each blob is read by id, so no checkout or filter touches the bytes. Every
      call runs with the person's git configuration off, no prompt, no credential helper and an environment from an
      allowlist, so a rewrite rule, a stored token or an askpass program cannot change the host or leak a credential.
      Chosen over the GitHub contents API, which needs `api.github.com` and `raw.githubusercontent.com` beside `github.com`,
      and over a tarball, which fetches the whole repository.
    - **Stage, then install, bound by a manifest (KTD16).** `stage` writes the files and a manifest (path, size, SHA-256,
      executable bit) into a short-lived folder of the OS temp folder; `install` hashes them again, copies into a sibling
      folder and renames it into place, refusing an existing folder unless `--replace`. What the person saw is what lands.
      Chosen over one verb that reads and writes, which cannot show the person anything in between.
    - **Ceilings are 200 files and 5 MiB, decided from the listing (KTD17).** A skill is text with small assets. The 20%
      share of the context window and the other thresholds are judgments, kept as named constants.
    - **The copy is made by code (KTD13).** Two entries run one module: the `skill` verbs of `subzero` on Claude Code and a
      standalone `dist/skill-source.js` that the pi package ships beside its extension and the agent runs with pi's `bash`.
      Chosen over sources named only in the brief on pi, which makes the parents differ, and over the agent running `git`
      itself from a recipe, which makes the listing, the flags and the checks vary from run to run.
    - **An imported skill is committed with the agent file.** It lives in `.agents/subzero-skills/<name>/`, the shared
      project folder, because the `skills:` entry points at it and a clone without it fails the first delegation. A
      provenance comment above the entry records the source and the commit. Nothing is fetched again after the copy.
    - **Claude Code pre-approves the two verbs, not a fetch tool (KTD20).** A `Bash` grant cannot name a host, so the
      command holds the limit: it refuses any source that is not a `github.com` link or an existing local folder before it
      opens a connection. No `WebFetch`, `curl`, `git` or `gh` grant is added.
    Plan: [plans/2026-12-20-2205-feat-new-agent-new-swarm-authoring-skills-plan.md](plans/2026-12-20-2205-feat-new-agent-new-swarm-authoring-skills-plan.md).
