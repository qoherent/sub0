# Changelog

## 0.2.0-preview.5

- Documentation: added [docs/pi-setup.md](docs/pi-setup.md) as a step-by-step setup and usage guide for pi, updated [README.md](README.md) with pi verification, pi update steps, agent listing, skill import, and activity-aware heartbeat details, and refreshed [docs/status.md](docs/status.md).
- New command to write an agent: the plugin gains `/subzero:new-agent` and pi gains `/subzero new-agent [brief]`. It is person-only (the model cannot start it), asks its questions, shows every file, and after one confirmation writes an entry in the project's `.agents/subzero.yaml` and a role skill under `.agents/subzero-skills/<role>/`, using the measured presets of `skills/new-agent/archetypes.md`. It never touches the global file, `models.tiers` or `models.parallel`, and stops for a project that `init` has not set up. It checks the file after the write and fixes a load error. On Claude Code, start a new session to see the new agents; on pi the `subagent` agent list refreshes after the run.
- `new-agent` can build an agent on an existing skill: add `with skill: <source>` to the brief, where the source is a `github.com` folder link of a public repository or a local folder path. The skill's files are copied unchanged into `.agents/subzero-skills/<name>/` after the confirmation, which first shows the files, the commit they were read at and flags (scripts, links left out, tool names, size against the model's context window, licence files); the flags are not a security scan. The copy is meant to be committed, a comment above the `skills:` entry records the source and commit, and nothing is fetched again. It adds the commands `subzero skill stage` and `subzero skill install` (the plugin pre-approves only these two for it, and they reach only `github.com` over `https` with no credentials), and the pi package gains a second file, `dist/skill-source.js`, that pi's agent runs with its `bash` tool.

- The `general` and `fallback` entries that `subzero init <model>` writes now carry containment limits: `max_turns` and `max_tokens` of 140 and 40,000,000 for `general` and 50 and 20,000,000 for `fallback`, and the init report names them. No starter entry carries `idle_timeout`. Existing project files, the built-in agents (which still carry no limit) and the `await` default are unchanged, and an entry already in a file is never rewritten. A file written by this version is rejected with an unknown-key error by versions before 0.2.0-preview.3.

## 0.2.0-preview.4

- A pi `subzero_await` now waits past the heartbeat while every running task it waits on has had a pi event in the last 60 seconds, and returns the usual snapshot at a ceiling of 3 × the heartbeat at the latest (30 minutes by default), with the time actually waited in its headline. A quiet task still surfaces at the first heartbeat. The new optional `await.max_heartbeat` setting (seconds, merged by key like `heartbeat`) sets the ceiling, and a value equal to `heartbeat` keeps the old behavior of one fixed interval; a value smaller than `heartbeat` fails to load. A global file that holds `await.max_heartbeat` is rejected with an unknown-key error by older subzero versions. The `subzero_await` tool description now states the project's own interval and ceiling. Claude Code's `await` is unchanged.

## 0.2.0-preview.3

- Opt-in containment for a runaway child: an agent may set `idle_timeout`, `max_turns` and `max_tokens`, each off unless set, and a run that passes one fails as `idle_timeout`, `max_turns` or `max_tokens` with its session and worktree kept. A cancelled or limit-stopped run now kills the processes it left behind, even ones reparented away from pi, and a settled run lists them. The settle event stays at version 1 and its `failureKind` gains the three values.
- Coordinator view on pi. `subzero_await` now returns a status snapshot (the heartbeat) after 10 minutes with every result so far, a status line for each task still running and no task stopped, instead of waiting without limit. The interval is the new `await.heartbeat` setting in seconds (default 600, a positive number up to 2147483, merged by key like `routing`), is not a tool parameter, and does not affect Claude Code's `await`. A global file that holds `await` needs this version: an older subzero refuses it as an unknown key.
- A running task's status line now ends with a live line: the active tool and how long it has run, the pi-turn count, the age of the last event, tokens and context percent, or `no live status reported yet`. It appears in pi `subzero_tasks` and `subzero_await`, Claude Code `tasks` and `await`, and `subzero tasks`.
- pi's `subzero_tasks` with no arguments lists running and queued tasks first and counts the settled ones on one line. A new optional `status` takes `running`, `settled` or `all` (newest first); `/subzero` lists the `all` view.
- pi's `subzero_discard` takes one task id or a list. Each id gets its own outcome line, a refusal does not stop the others, and `force` applies to all.
- A cancel made through the `subzero_cancel` tool no longer sends the coordinator a `subzero-stopped` notice. Escape, `/subzero cancel` and every other stop keep it.
- Wording: the still-running reply of `subzero_await` no longer says not to await again; it says how many tasks are still running and that the coordinator should call `subzero_await` again if it needs their results before finishing its turn. The error for `subagent(action: 'continue')` now names `subzero_continue`.

## 0.2.0-preview.2

- `waitAny` no longer reports a false idle reply when a task settles between its first read and its wait; the result is returned.
- A task continued after a restart now matches an identical unkeyed delegation while it runs, so the call returns that task instead of starting a second child.
- A discard and a continuation in different processes can no longer overlap: a discard marks the task in the store and removes nothing if another process claimed a turn, and a continuation cancels its new turn when it finds the mark. Only one discard holds the mark at a time.

## 0.2.0-preview.1

- Safer task controls and worktree cleanup: malformed cancellation arguments
  return errors, discard checks a worktree's current HEAD, and cleanup reports
  uncertain or partial loss. Tool descriptions and provider setup guidance now
  reflect the actual workspace and extension behavior.

- Agent execution timeouts are optional; existing configured values still apply.

- pi's `subzero_await` waits until its tasks settle. It no longer takes `timeout_s`, so the parent model cannot send
  a timeout and gets no "still running" reply from one; typing a message still ends the wait and Escape still stops the
  session's tasks. A queued task now shows its model and its place and no elapsed time, on pi, Claude Code and the CLI.
  Claude Code's `await` keeps its 30-second default and 600-second cap.

- pi's `subzero_await` takes `wait_for: "any"` to return at the first result instead of waiting for the slowest task;
  the others are listed by status line and report by completion notice, and a result already collected never ends the
  wait. A malformed task id, or one no task has, now fails the call with an error that names the position
  (`tasks[0]`), never the value, and lists the session's task ids; this holds for pi's `subzero_await`, `subzero_tasks`,
  `subzero_continue` and `subzero_discard` and for Claude Code's `await` and `continue`.

- Start a child on top of earlier work with a fresh context. `subagent` (pi) and `delegate` (Claude Code) take an
  optional `base`: a task id (the branch `subzero/<id>` of any task) or any git ref or commit. The worktree is cut from
  that commit instead of the project root's `HEAD`, resolved once when you make the call, and the brief says where it
  starts. `base` implies a worktree. A base that is queued or running, or whose work was not fully recorded, is refused
  before any task is made. A refused `discard` of a stacked task counts new and inherited commits separately.

- A structured event for each ended turn (pi). The pi parent now publishes one
  event on pi's extension event bus, channel `subzero:turn-settled`, whenever a
  turn of one of its tasks ends, in addition to the prose notice. It carries the
  task, turn, agent, status, failure kind, duration, usage, the worktree branch
  and commit, and your own `meta`, so an extension such as `pi-egg-memory` can
  release a lease or record a timeout without the parent model reading
  anything. Pass `meta` (up to 8 short text values, for example
  `{goal_id: "g7"}`) to `subagent`; it is kept with the task, echoed in every
  event of the task and never shown to the child. Claude Code has no structured
  event.
- Priority for waiting tasks. `delegate` and `continue` (Claude Code) and
  `subagent` and `subzero_continue` (pi) take an optional `priority` of `low`,
  `normal` (the default) or `high`. On a model whose slots are full, the waiting
  task with the highest priority starts first and equal priorities keep their
  order, so an urgent critic task no longer waits behind a queue of builds. A
  running child is never stopped, and a steady stream of `high` tasks can hold a
  `low` task back.
- The parent sees your agents. The `delegate` description (Claude Code) and the
  `subagent` description (pi) now list the agents your project's agent file
  defines, one line each with the agent's description and a `(worktree)` mark for
  an agent that runs in its own worktree, so the parent can pass a name instead
  of guessing. At most 10 agents are listed, each description is folded to one
  line and cut to 100 characters, and a last line says how many are not shown.
  `general` and `fallback` are never listed. The text reaches the parent model's
  prompt, so read a cloned repository's agent file before you use it. Claude
  Code refreshes the list at every tool listing and pi at session start.
- Git worktrees for parallel writers: set `workspace: worktree` on an agent, or
  pass `workspace` to `delegate` (Claude Code) or `worktree` to `subagent` (pi),
  and the task runs in its own worktree on a branch `subzero/<task id>` cut from
  the project root's `HEAD`. When the run ends subzero commits what the child
  left onto that branch and the result names the branch, the commit, the start
  commit and the worktree path. A task that changed nothing has its worktree
  removed; any other stays until you discard it with the new `discard` tool,
  `subzero_discard` and `/subzero discard` (pi) or `subzero discard <task id>`,
  which refuse unmerged commits and uncommitted changes unless you pass `force`.
  `SUBZERO_PROJECT_ROOT` still names the shared project root. A worktree holds
  tracked files only, and submodules, LFS and sparse checkouts are not
  supported. Claude Code's own `isolation: "worktree"` Agent spawns still stay on
  Claude. pi's `isolation` and `fork` requests are still refused.
- Every pi child of a task starts with `SUBZERO_AGENT_NAME` (the agent's name,
  never with a tier), `SUBZERO_TASK_ID` and `SUBZERO_PROJECT_ROOT`, so an
  extension can tell which agent it runs inside. Processes that belong to no
  task, such as the model listing and the model check, carry none of them, and
  `subzero attach` and `/subzero attach` set them with the child variables and
  print them before the command. A task record written before this change uses
  its recorded agent name.
- Per-agent extensions: the global file may hold `hosts.pi.named_extensions`, a
  map from a name to a path, and an agent in the project file may list
  `extensions: [name]`. A child loads the always-on `extensions` list plus its
  agent's named files. The project file picks names and never paths, so a
  repository still cannot load code into your children. A name the global file
  lacks, or a missing file, fails that agent's tasks with an error that names the
  extension. pi's `--tools` filters extension tools too, so list each one in the
  agent's `tools`. Older subzero builds reject the new keys, so a Claude Code
  plugin and a pi package that share these files must both be updated.
- Behavior change: the global file is read at the start of every run of a task,
  so a queued turn and a turn that opens on its own use your current
  `hosts.pi` options too, as a continued turn did. A global file that stops
  loading fails the run with its load error.
- Documented what `--offline` stops (pi's own start-up jobs) and that extension
  and `bash` network calls still work in a child.
- `continue` on both parents: the Claude Code tool `continue` and the pi tool
  `subzero_continue` take a task id and a self-contained message. A task whose
  child has not started holds the message and delivers it right after the
  prompt; a running child is steered and the task stays one turn with one
  result; a finished task gets a new turn in the same child session, on the
  task's own agent, model and thinking level. The reply names which happened.
  Each turn returns one result, named from turn 2, and collecting a task returns
  every turn not yet delivered, oldest first. Each new turn gets the full agent
  `timeout`, and each delivered steering message restarts it. Only tasks of the
  current conversation can be continued. After a pi reload or resume, the next
  turn gets one notice of the tasks the session end stopped and the messages
  that never reached them.
- A message you type ends a waited call. On pi, it ends a waited `subagent`
  (`async: false`), `subzero_continue` or `subzero_await`. On Claude Code, it
  ends a waited `delegate`, `continue` or `await` made by the main conversation,
  through a new UserPromptSubmit prompt hook and a PreToolUse call marker; a call
  made inside a subagent never ends early. The children keep running and report
  by completion notice or wake marker. Limits: a message submitted before a
  waited call started does not end it, and after `/clear` the server can follow
  the old session id for up to 5 seconds.
- Parallel limits per model: `models.parallel` maps a full model id to a limit,
  in the global file and the agent file. A limit belongs to one model id and is
  shared by every tier that names it. A model with no entry has no limit, a
  continued task's model included. An agent-file limit for a model no tier or
  tier override uses is a load error that names the model; a global-file limit
  no tier of the project uses is ignored. An empty value (`local/qwen:`) in the
  agent file removes an inherited limit. `subzero config` takes
  `--limit <model>=<n>` and `--no-limit <model>`.
- Behavior change: the `endpoints:` key is removed. A file that holds it fails to
  load until guided init repairs it. The error names the file, says
  `models.parallel` replaced it and lists each old limit with the models it
  covered. `/subzero:init` and `/subzero init` pre-fill each model's limit with
  the old value, show the diff and write only after you confirm, repairing first
  the file that the chosen scope does not write. `init <model>` does not repair.
- Behavior change: the Claude Code MCP server no longer offers MCP tasks.
  Claude Code never selected them, so the branch was never used. A background
  result always arrives through the wake hook.
- The Claude Code MCP server is declared in `.claude-plugin/plugin.json`
  instead of a root `.mcp.json`, so a session opened inside this repository no
  longer loads a broken project server named `subzero`.
- Behavior change: on Claude Code, `delegate` and `continue` run in the
  background unless the call sets `wait: true`, as `subagent` and
  `subzero_continue` already do on pi. A non-interactive or unidentified
  session still always waits.
- A project can require a named agent: `require_agent: true` in the project
  agent file refuses a delegation with no agent, `general` or `fallback` that the
  file does not declare, and an unknown name, on pi, Claude Code and `subzero run`
  (decision 71). Claude Code's generic routing is then off and the session-start
  text says so. The `agent` parameter text no longer says an omitted agent runs
  `general`; that sentence moved to the tool description.
- A delegation that matches a queued or running task of the same session starts
  nothing and returns that task with a notice. pi's `subagent` takes an optional
  `key` (1 to 64 characters) that is compared alone; without one the agent,
  model, workspace, base and brief must all match. Distinct keys start distinct
  tasks.

## 0.1.0-preview.1

- Initial preview of subzero delegation and its pi parent extension.
- Guided setup: `/subzero:init` with no model in Claude Code and `/subzero init`
  in pi list the child host's models, suggest a model for each tier, ask the
  endpoint limits, can check that each model answers, and write
  `.agents/subzero.yaml` only after you confirm the diff. `init <model>` stays
  as the quick path. The plugin's init skill uses the new `subzero config`
  commands.
- Global config file: `~/.agents/subzero.yaml` (or the path in
  `SUBZERO_GLOBAL_CONFIG`) holds `models.tiers`, endpoint `parallel` limits and
  `routing` for every project. A project's `.agents/subzero.yaml` is read over it
  and merged by name; a project entry replaces the global one whole, and
  `large:` or `local:` with nothing after the colon removes an inherited tier or
  limit. Any other key in the global file is a load error.
- Behavior change: a global file with a `medium` tier turns subzero on in every
  project, with or without a project file, using built-in `general` and
  `fallback` agents. Put `enabled: false` in a project's `.agents/subzero.yaml`
  to switch subzero off there.
- Guided init asks first whether the models are for every project or only this
  one, and writes tiers and limits only, never agents. `subzero config preview`
  and `apply` take `--scope global|project`, and `config show` marks where each
  tier and limit comes from. `init <model>` is unchanged.
- Load errors name the file they come from, the global file or the project file.
- Global file key `hosts.pi.extensions`: a list of pi extension files (absolute or
  `~/` paths) that every pi process of subzero loads with `-e` next to `-ne`:
  child runs, `subzero config models` and `subzero config check`. A project file
  with a `hosts` key is a load error. The process environment, including
  `SUBZERO_GLOBAL_CONFIG`, is trusted. The pi driver, not the config, checks the
  section. A path
  that names no file loads, and pi is not started for it: the child run, listing
  or check fails with a message that names the path.
