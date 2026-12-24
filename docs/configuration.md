# Configuring subzero

subzero reads one file per project, `.agents/subzero.yaml`, and can read a
global file, `~/.agents/subzero.yaml`, under it. The files say which models the
children run on, which agents you can ask for by name, and how routing behaves.
This page is the full reference for both, for version `0.2.0-preview.5`. Changes since `0.1.0-preview.1` (parallel
limits per model, `continue`) are marked as they come. The
README has the short path: install, then run `/subzero:init` in Claude Code or
`/subzero init` in pi. You do not have to write either file by hand; see
[Writing the file with init](#writing-the-file-with-init).

What is documented here is what the code accepts today. The design in
[design.md](design.md) §4 describes more (a personal override file, skill
manifests, model server connection fields). Those parts are not built; see
[Not supported yet](#not-supported-yet).

## Where the file lives

- The file is `.agents/subzero.yaml` under the project root. It is meant to be
  committed with the project.
- The project root is `SUBZERO_PROJECT_DIR`, which the plugin sets to the folder
  Claude Code was opened in. From the command line it is the working directory.
- The file is read again on every delegation, so an edit applies to the next
  task without restarting Claude Code. The session-start routing text is built
  once per session, so after you add or remove a tier, start a new session.
- A missing, unreadable or malformed file, or any invalid entry, is a load error.
  It fails the whole load and starts no task; the error names the file it comes
  from, the entry and the problem. A project with no file is the exception when
  the [global file](#the-global-file-one-setup-for-every-project) gives it a
  `medium` tier.
- The folder `.agents/subzero/` next to it is subzero's own store (task records,
  the task index and child sessions). It is created owner-only and ignores
  itself in git. Do not put skills or configuration in it.

A project with no agent file and no `medium` tier in the global file is not an
error for the plugin: the hooks do nothing, no routing text is added and every
subagent runs on Claude. With a `medium` tier in the global file, subzero is on
in that project; see
[the global file](#the-global-file-one-setup-for-every-project).

## A complete example

```yaml
skills:
  file-facts: ../subzero-skills/file-facts

models:
  tiers:
    small:   { host: pi, model: local/qwen3-4b, thinking: off }
    medium:  { host: pi, model: local/qwen3-coder-30b, thinking: medium }
  parallel:
    local/qwen3-coder-30b: 1

routing:
  hook: true
  generic_agents: [general-purpose, claude]

agents:
  general:
    tools: [read, bash, edit, write, grep, find, ls]
    timeout: 1200
  fallback:
    tools: [read, grep, find, ls]
    timeout: 1200
  file-facts:
    description: Reports three facts about one source file.
    skills: [file-facts]
    tools: [read, grep, find, ls]
    timeout: 120
    tier: medium
    tiers:
      medium: { thinking: high }
```

The top-level keys are `enabled`, `require_agent`, `skills`, `models`, `routing`, `await` and `agents`.
`models` holds `tiers` and `parallel`. A file that still holds an `endpoints`
key fails to load; see [`endpoints:` is a load error](#endpoints-is-a-load-error).
After merging with the global file, the configuration must contain
the `medium` tier. The `general` and `fallback` agents are required too, but a
project that does not define them gets built-in ones (see
[Built-in agents](#built-in-agents)).

`enabled` is optional. `enabled: false` switches subzero off in this project;
see [Switching subzero off in a project](#switching-subzero-off-in-a-project).
Any other value is an error.

## `models.tiers`: what runs a child

A tier names a host, a model and a thinking level. It is the only place that
says what runs a child; agents never set these themselves.

```yaml
models:
  tiers:
    small:   { host: pi, model: local/qwen3-coder-30b, thinking: low }
    medium:  { host: pi, model: local/qwen3-coder-30b, thinking: medium }
```

| Key | Required | Meaning |
|---|---|---|
| `host` | yes | The kind of child. `pi` is the only host that exists in this preview. |
| `model` | yes | `provider/model`, as `pi --list-models` shows it. The whole id is what a [parallel limit](#modelsparallel-limits-per-model) belongs to. |
| `thinking` | yes | One of `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. It is passed to pi's `--thinking`. |

Rules:
- `medium` is required. `init` adds it for you.
- A tier name is free text. The names `small`, `medium` and `large` have a
  meaning for routing (below); other names work only when a request names them.
- A tier whose host has no child driver still loads. It fails only when a
  request uses it, with an error that names the tier, the host, the supported
  hosts and the configured tiers.
- Any other key in a tier is an error.

## `agents`: what you can ask for by name

```yaml
agents:
  file-facts:
    description: Reports three facts about one source file.
    skills: [file-facts]
    tools: [read, grep, find, ls]
    timeout: 120
    tier: medium
    tiers:
      medium: { thinking: high }
```

| Key | Required | Meaning |
|---|---|---|
| `description` | yes, except on `general` and `fallback` | What the agent is for. The parent sees it in the agent list ([What the parent sees](#what-the-parent-sees)), folded to one line and cut to 100 characters. On `general` and `fallback` a description is an error. |
| `tools` | yes | The pi tools the child may use, at least one: `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`. Passed to pi's `--tools`. subzero does not check the names. |
| `timeout` | no | Optional seconds from the child's start until it settles; omission means no execution timeout. Time spent waiting in the queue does not count. A child past it is stopped and the task fails with `timeout`. A turn added by [`continue`](../README.md#continue-a-task-and-steer-a-running-one) gets the full timeout, and each steering message delivered to a running child restarts it; nothing caps the total time of a task. |
| `idle_timeout` | no | Optional seconds of silence: the run fails with `idle_timeout` when pi sends no event of any kind for that long. Omission means no idle limit. See [Containing a runaway child](#containing-a-runaway-child). |
| `max_turns` | no | Optional positive whole number: the run fails with `max_turns` when a turn passes this many pi turns (model rounds). Omission means no limit. |
| `max_tokens` | no | Optional positive whole number: the run fails with `max_tokens` when a turn passes this many tokens. Omission means no limit. |
| `skills` | no | Names from the top-level `skills:` map. Default none. |
| `extensions` | no | Names of the extensions this agent's children load, each defined under [`hosts.pi.named_extensions`](#hostspinamed_extensions-extensions-an-agent-opts-into) in your global file. Default none. A list of non-empty names without a repeat, each a name and never a path; any other shape is a load error that names the agent. |
| `workspace` | no | Where the agent's children work: `shared` (the project root, the default) or `worktree` (a git worktree of their own, see [Worktrees](#worktrees-a-child-in-a-git-worktree-of-its-own)). Any other value is a load error that names the agent. A request can override it either way. |
| `tier` | no | The agent's own tier when a request names none. Must exist in `models.tiers`. Default `medium`. |
| `tiers` | no | Per-tier overrides of `host`, `model` and `thinking` for this agent only, field by field. Each key must be a configured tier. |

Rules:
- `host`, `model` and `thinking` cannot be set on an agent. Put them in a tier,
  or override them with `tiers:`.
- Any key not in the table is an error.
- An agent name is free text; `general` and `fallback` are the two special names.

### Containing a runaway child

`timeout` ends a child that runs too long, but nothing in it notices a child that
has gone quiet or has spent too much. Three more keys on an agent do. All of them
are off unless you set them: an agent that omits them runs exactly as it did
before, and the built-in agents carry none. The one place subzero writes them for
you is the `general` and `fallback` entries that `subzero init <model>` adds when
a file lacks them: they carry `max_turns` and `max_tokens`, never `idle_timeout`. The values
are in [Built-in agents](#built-in-agents), and
[the archetypes](../skills/new-agent/archetypes.md) list measured values for
an explorer, a builder, a reviewer and a trainer.

```yaml
agents:
  builder:
    description: Builds a prototype
    tools: [read, bash, edit, write]
    timeout: 3600
    idle_timeout: 1800
    max_turns: 140
    max_tokens: 40000000
```

- **`idle_timeout`.** Seconds with no pi event of any kind. Streamed tool output
  and model tokens are events, so a `pytest` that prints a line every minute for
  40 minutes survives an `idle_timeout` of 1800, and a `bash` call that prints
  nothing for 30 minutes does not. The clock starts when the child starts, so time
  spent queued never counts, and a steering message does not restart it. pi sends
  nothing while a provider prefills a long context or while it compacts, and a
  child that computes quietly (a long training step, `torch.compile`, a Python
  script whose stdout is block-buffered because it is not a terminal) sends
  nothing either. A short `idle_timeout` can trip in all of these. Leave it out
  for an agent that trains models, or widen it and set `PYTHONUNBUFFERED=1`.
- **`max_turns`.** A pi turn is one model round inside a run, not a subzero turn.
  With `max_turns: 140` a child may run 140 pi turns and the 141st stops it before
  it spends tokens.
- **`max_tokens`.** The tokens of the turn, measured as the `usage: tokens` line
  of a result measures them, so `max_tokens` counts cache reads. A child at 491K
  context spends about 0.5M tokens a round, so `max_tokens: 40000000` is about 80
  rounds. pi reports the figure after each finished message, so a run can pass the
  limit by one model response before it stops. When pi gives no figure, or the
  usage of a resumed turn cannot be measured, the limit does not trip and the task
  records a warning that says so.

The `max_turns` and `max_tokens` budgets are per turn: each new turn, a first
prompt or a continuation, starts them at zero, and a delivered steering message does
not reset them. Each of the three limits is independent of `timeout`; whichever
stops the child first wins. A limit set above `timeout` is legal and simply never
fires.

A trip fails the task with its own failure kind, `idle_timeout`, `max_turns` or
`max_tokens`, and a message that names the limit, the value seen and the last tool
that was active. The child session and any worktree stay, so you can continue the
task or start a new one from its branch (see decision 72).

A task keeps the limits it was created with. A later edit of the agent file affects
only tasks created after it.

#### Processes a child leaves behind

A child run starts with an internal variable, `SUBZERO_RUN_TASK`, set to its task
id, which every process the child starts inherits, even one that was reparented
away from pi (`nohup pytest ... &`). When a run ends by cancel, by one of these
limits, by `timeout` or by a crash, subzero then sends `SIGTERM` to each process
that still carries the variable, so a long job can flush a checkpoint and release
its GPU, and `SIGKILL` to those that are still there after a short grace. The
result lists each killed process with its PID, its command and its memory. When a
run settles normally, subzero kills nothing and lists each process of the task that
still runs, with the same details.

Only your own processes are looked at. On macOS, `ps` does not show the environment
of Apple-signed programs, so a leftover `/bin/sh` or `sleep` cannot be attributed
to a task and is not touched; in a worktree task, an unreadable process whose
parent is PID 1 and whose working directory is inside the worktree is matched and
marked `(matched by working directory)`. A leftover Python, node or compiled test
runner is found everywhere.

### What the parent sees

Both parents read the agents of your project's agent file and list them in the
description of the tool that delegates: `delegate` on Claude Code and `subagent`
on pi. The parent can then pass an agent by name instead of guessing. Each line
holds the agent's name and its description, and an agent whose `workspace` is
`worktree` carries a `(worktree)` mark, with one line that says what the mark
means. For example:

```text
Agents you can pass as agent:
- reviewer: Reviews a diff for bugs
- builder (worktree): Builds a prototype
(worktree) means the agent runs in its own git worktree unless the call sets workspace.
```

That example is the Claude Code wording. On pi the last line names the
`worktree` field instead, because it is the per-call override on `subagent`.

- **Which agents.** Every agent except `general` and `fallback`, in the order the
  project file holds them. The global file cannot define agents, so the list is
  the project file's. There is no key to hide an agent: one you do not want
  offered is still callable by name, it is just not listed.
- **How much.** At most 10 agents are listed, each description is cut to 100
  characters and each name to 40, and every run of whitespace is folded to one
  space. When more agents exist the last line says how many are not shown and
  that any defined agent can still be passed by name. The Claude `delegate` tool
  is always loaded, so this text costs context on every turn, about 1.8 KB at
  most.
- **Known limit: a long or spaced name is listed in altered form.** A name
  longer than 40 characters is cut with an ellipsis, and a name that holds
  whitespace has each run folded to one space. The listed form is then not the
  name in the file, so passing it back runs the read-only `fallback` agent with
  a notice. Keep agent names to plain words of at most 40 characters, with no
  spaces, so the listed name is the callable name.
- **What it leaves out.** The agent's tier, model, tools, skills and extensions
  are not listed. An agent whose tier points at a host with no child driver is
  still listed, and calling it fails with the usual tier error.
- **When it refreshes.** Claude Code rebuilds the text at every tool listing. pi
  rebuilds it at the start of a session and after an init write, as it does the
  tier text, so a hand edit of the agent file shows in the next pi session.
- **When the file does not load.** The description is the plain text it was
  before, with no tiers and no agents.
- **The text reaches the parent's prompt.** A description you write, or that a
  repository you clone writes, is shown to the parent model. subzero folds it to
  one plain line and does nothing more, so read the agent file of a repository
  before you use it, as the [Limits](#limits) say.

A name the file does not hold still runs the read-only `fallback` agent, with a
notice on the result.

### `general`

The agent for work that names no agent, and for tiered work (CE's generic
subagents). A request with no agent runs it on `medium`; a request that names a
tier runs it on that tier and is recorded as `general:<tier>`. Give it the full
tool list if routed subagents must write files or run commands, as
compound-engineering's reviewers do. A project that does not define `general`
gets the built-in one.

### `fallback`

Runs a request whose agent name is not configured. Its reply starts with a
notice that the named agent is not configured and lists the configured ones.
A project that does not define `fallback` gets the built-in one, which is
read-only, so a mistyped name cannot write files or run commands. With
[`require_agent: true`](#require_agent) a name that is not configured is refused
instead.

### `require_agent`

```yaml
require_agent: true
```

Optional, `true` or `false`, and `false` when absent. With `true`, every
delegation must name an agent that this file defines: a call with no agent, a name
that is not configured, and `general` or `fallback` unless this file declares them
under `agents:` (the built-in ones do not count) are refused with an error that
lists the named agents, and no task is made. The rule holds on pi, on Claude Code
and for `subzero run`. `delegate` and the empty string count as no agent.

- **Only the project file** holds it. The global file refuses it like any key it
  does not hold.
- **A named agent is required.** `require_agent: true` in a file with no agent
  beyond `general` and `fallback` fails to load. Guided `init` does the same, so
  add a named agent by hand first.
- **Claude Code's generic routing is off.** The hook lets every Agent spawn
  through, and the session-start text says routing is off because the project
  requires a named agent. `delegate` with an agent still works.
- **The tool descriptions** no longer say that a call with no agent runs
  `general`.

### Resolving an agent to a model

For a request, the tier is the first of:
1. the tier the request names (`tier` on `delegate`, or the tier word Claude
   chose);
2. the agent's own `tier:`;
3. `medium`.

Then the agent's `tiers.<tier>` override, if any, is laid over that tier's
fields. The result is the host, model and thinking of the child. A request that
names a tier records the task as `<agent>:<tier>`, for example `general:medium`.

## Worktrees: a child in a git worktree of its own

Two children that write the same project at once overwrite each other's files. A
`worktree` task runs in a git worktree of its own instead, so parallel writers
(two builders trying competing implementations, say) stay apart.

**Asking for one.** Set `workspace: worktree` on an agent, so every task of that
agent gets a worktree, or ask per request: `workspace: "worktree"` (or `"shared"`)
on Claude Code's `delegate`, `worktree: true` (or `false`) on pi's `subagent`. A
request wins over the agent in either direction. The project file may set
`workspace` because it only narrows where a child writes, but it does let a cloned
repository make subzero create branches and commits in your repository, which is
what the settle commit below does. Claude Code's own `isolation: "worktree"`
Agent spawns still stay on Claude's Agent tool, and pi's `isolation` and `fork`
requests are still refused.

**What happens.**
- When the child starts, subzero cuts a worktree from the project root's `HEAD`
  (or from a `base`, below) on a branch `subzero/<task id>`, in `.agents/subzero/worktrees/<task id>/` (the
  store folder ignores itself, so the root's `git status` stays clean). The child's
  working directory is that worktree, or the same folder inside it when the
  project root is a folder inside the repository. The worktree is locked while a
  child run uses it.
- The child does not see the root's uncommitted edits. The `delegate` reply says
  so, and the result says so when the root had changes at that moment.
- `SUBZERO_PROJECT_ROOT` still names the shared project root, not the worktree, so
  an extension such as `egg_mind` keeps writing one shared state file there.
- When a run ends in any state but a forced cancel (done, failed, timed out,
  cancelled), subzero stages everything the child left that git does not ignore and
  commits it onto the task branch as `subzero`, with signing and every git hook off,
  but only while the worktree is still on that branch. The result and the
  completion notice name the branch, the commit, the start commit, the worktree
  path and whether anything changed, also after a failure, so partial work is not
  read as nothing. A failed commit, or a child that switched branches, keeps the
  result's status and says what was left where.
- A task that changed nothing (its branch is still at its start commit and its tree
  is clean) has its worktree and branch removed at once, and the result says so. A
  later `continue` cuts a fresh worktree from the then-current `HEAD`, or from the
  base commit when the task has a base. Every other worktree stays until you
  discard it.
- `continue` and steering reuse the worktree and its branch. If the directory was
  lost, `continue` adds it again on the task branch. `subzero attach` opens the
  session in the worktree and refuses, naming the path, when the directory is
  missing.
- A crash, an abandoned task or a forced shutdown commits nothing and leaves the
  worktree where it is. `subzero tasks` and `/subzero` show its path and branch, and
  say when it was removed, discarded, or its directory is missing.

**Starting from a base.** Pass `base` to `subagent` (pi) or `delegate` (Claude Code)
to cut the worktree from an earlier task or any ref instead of the project root's
`HEAD`, so a new child with a fresh context sees that work and nothing else of its
context, with no merge into `main`. A well-formed task id (`sz-7jdvdw`) names the
branch `subzero/<id>` of any task in the store, also one of an earlier session;
any other value is a git ref or commit in the project root. `base` implies a
worktree: it is refused with `worktree: false` or `workspace: "shared"`, and an
agent whose default is shared runs in a worktree and the reply says so. The base is
resolved to a commit when you make the call and recorded, so a task that waits in
the queue, or is continued after its worktree was removed, still starts from that
commit. The brief ends with a line `Workspace starts from <ref> at commit <sha>`, and
the result, status text and listing name the base ref. A call is refused, and no
task is made, when the base names a task that is queued or running, or whose work
was not fully recorded (a capture note, a forced cancel or an abandoned task:
continue or discard it first), or a task that does not exist, has no worktree, was
discarded or made no changes, or a value that names no commit. The running check
is by branch name only, so a raw commit id of a running task is not checked and
lacks that task's uncommitted work. A stacked task needs its base commit to exist:
if the base branch is discarded and git later collects the commit, creating the
worktree fails. Subzero still never merges, rebases or pushes.

**If a worktree cannot be made** (the project root is not inside a git repository,
a bare repository, a repository with no commits, git missing) the task fails with
the reason and reports any cleanup failure. It never falls back to the shared
root. A git lock held by another process is retried three times, then
reported as retryable.

**Discarding.** Merge what you want with plain git, then discard: the `discard`
tool on Claude Code, `subzero_discard` and `/subzero discard <id> [--force]` on
pi, and `subzero discard <task id> [--force]` on the command line. On pi,
`subzero_discard` takes one task id or a list of them: every id is checked before
any is discarded, each id gets its own outcome line, a refusal does not stop the
others, and `force` applies to every id in the call. It removes the
worktree and its branch, and refuses a task that is running (in this process or
another), a branch whose commits the project root's `HEAD` does not reach, and a
worktree with uncommitted changes, unless you pass `force`. It also checks the
worktree's current HEAD: a detached or switched HEAD that the project root does
not reach needs force. Force can make commits unreachable and lose uncommitted
changes; the reply reports the loss or says when it could not assess it. A
failed removal can be partial, and the reply reports what happened. A squash or
rebase merge is not seen as merged, so the merged branch needs force. For a task
with a base whose start commit the root's `HEAD` does not reach, the refusal counts
the commits new since the start and those inherited from the base separately. A parent's tools reach only
the tasks of their own conversation; the command line reaches any task. Discard
also deletes ignored files in the worktree, and running it twice is harmless.
If another checkout or directory has replaced the task worktree, Subzero keeps
that directory and reports its path.
When a cancellation reveals a cleanup problem, the cancelled task's result
records the warning. Session cancellation reports the affected task IDs and
warnings, and a background Claude task can wake with the warning. A forced
shutdown can finish before a slow cleanup reports its outcome. When a pi
session ends, it shows the warnings available by the shutdown deadline along
with the count of cancelled tasks, without starting another parent turn.

**Limits.**
- A worktree holds tracked files only: no `node_modules`, build output or `.env`.
  Put what a child needs in its prompt or its skills. Submodules, Git LFS and
  sparse checkouts are not supported.
- Tell the child to use relative paths: a brief that names an absolute path inside
  the project root makes the child write into the shared root.
- `git add -A` commits anything git does not ignore, including a secret or a large
  file the child wrote, so keep such files in `.gitignore`.
- Each parallel builder costs a full checkout. The copies sit under the project
  root, so a tool that ignores `.gitignore` can see them, and `git clean -ffdx` in
  the root deletes them.
- After a hard kill during the commit a stale lock can remain; the next commit
  then fails and says so. Remove the lock file named in the message, which sits in
  the worktree's git directory (`git -C <worktree> rev-parse --absolute-git-dir`),
  then discard or continue.
- Running subzero itself inside a worktree is not supported.

## `skills`: folders an agent loads

```yaml
skills:
  file-facts: ../subzero-skills/file-facts
```

Each entry maps a skill name to a folder, resolved against the folder that holds
the agent file (`.agents/`). The folder holds a `SKILL.md` as for any Agent
Skill. A child loads only the skills its agent lists, copied into its task
folder when it starts; a task keeps the copy it started with.

- An agent that lists a skill missing from this map fails the whole load.
- A skill folder that does not exist fails the task as `skill_mismatch` before
  the child starts work. So does a difference between the skills pi loaded and
  the ones declared.
- Keep skill folders out of `.claude/skills/` (Claude would load the skill
  itself) and out of `.agents/subzero/` (git ignores that folder).
- The `new-agent` command puts the role skill it writes at
  `.agents/subzero-skills/<role>/SKILL.md`, a folder neither Claude Code nor pi
  loads for you. See [Writing an agent with `new-agent`](#writing-an-agent-with-new-agent).

## `models.parallel`: limits per model

```yaml
models:
  tiers:
    small:  { host: pi, model: r9700/Qwen3.8, thinking: off }
    medium: { host: pi, model: r9700/Qwen3.8, thinking: medium }
  parallel:
    r9700/Qwen3.8: 1
```

The key is a full model id, as a tier's `model` writes it (`r9700/Qwen3.8`).
The value is the most children that run at once on that model; it must be a
positive whole number. The limit belongs to the one model id, so every tier that
names it shares the limit: in the example `small` and `medium` together run one
child at a time. Past the limit a delegation waits as queued, highest
[priority](#priority-which-waiting-task-starts-first) first and first come first
served among equal priorities, and starts when a child ends. A one-GPU model server usually wants 1 for
each model it serves; a server that runs several models at once needs a limit
for each of them.

- The count is per process. A second Claude Code window or pi session is not
  counted, and nothing is locked across processes.
- A model with no entry has no limit. That includes the model of a continued
  task: a task whose model has no limit runs unlimited when you continue it.
- A limit in the agent file for a model that no tier or tier override uses is
  a load error that names the model; it catches a mistyped id. A limit in the
  global file that no tier of the project uses is ignored in that project.
- A limit is not tied to a provider. Two models of one provider have separate
  limits, and a limit on `a/x` says nothing about `a/y`.
- The model server's address and key are in pi's own configuration
  (`~/.pi/agent/models.json`).
- `models.parallel` goes in the global file and in the agent file.

### Priority: which waiting task starts first

`delegate` and `continue` on Claude Code, and `subagent` and `subzero_continue` on
pi, take an optional `priority` of `low`, `normal` or `high`. It is `normal` when you
give none. It only matters while a model's slots are full: the waiting task with the
highest priority starts first, and tasks of equal priority start in the order they
queued. The queue place in a task listing follows that order.

- A priority never stops, pauses or replaces a child that is already running. A
  `high` critic task on a model with `parallel: 1` still waits for the build that is
  running now; it only goes ahead of the builds that are waiting.
- With a free slot a task starts at once, whatever its priority.
- The priority is fixed when the task's turn queues. A `continue` that only steers a
  running child, or holds its message for a turn that has not started, changes
  nothing. A turn that held messages open takes the priority of the turn before it.
- Strict order has a cost: while `high` tasks keep arriving, a `low` task can wait
  without bound. Send `high` only for work that must go first.
- Like the limit itself, the queue is per process.
- A value other than the three levels is refused with an error that names them.

### `endpoints:` is a load error

Earlier previews kept limits under a top-level `endpoints:` key, counted per
provider. It was replaced by `models.parallel`, and a file that holds it no
longer loads:

```yaml
endpoints:
  local:
    parallel: 1
```

The error names the file, says that `models.parallel` replaced it, lists each
old limit with the models it covered, and points to guided init. For the
agent file the models are those of the merged configuration (its tiers and tier
overrides, with the global file's tiers); for the global file they are the
models of the global file's own tiers, because another project's tiers are not
its business. An old limit that covered several models is offered as the default
for each of them, and you can give each model its own value. The key counts even
when it holds nothing (`endpoints: {}` or a bare `endpoints:`): the error then says
the map is empty and the key goes, and init removes it.

Guided init repairs the file. It pre-fills each listed model's limit with the
old value, shows the diff, and writes only after you confirm. When the file that
the chosen scope does not write holds `endpoints:`, init repairs that one first,
in its own confirmed step. `init <model>` does not repair it; it refuses a file
that fails to load for this reason. You can also edit the file by hand: replace
the `endpoints:` map with a `models.parallel` entry for each model that should
keep a limit.

## `routing`: Claude Code subagent routing

```yaml
routing:
  hook: true
  generic_agents: [general-purpose, claude]
```

| Key | Default | Meaning |
|---|---|---|
| `hook` | `true` | `false` keeps the session-start text but lets every Agent spawn through, so Claude's own subagents are never redirected. |
| `generic_agents` | `[general-purpose, claude]` | The Agent types the hook treats as generic, and so may redirect. A list here replaces the default. |

Both are optional, and any other key is an error. How routing uses the tiers:

- **Tier words.** `small` is "cheapest capable", `medium` is "mid-tier" and
  `large` is "session model". At session start Claude is told which of these
  words go to subzero: the ones whose tier is configured and routable. No
  routable word means no text.
- **The hook.** With [`require_agent: true`](#require_agent) the hook allows every
  spawn and routing is off. Otherwise a generic Agent spawn is denied, with an instruction to call
  `delegate`, when the tier its model maps to is configured: `haiku` is
  `small`, `sonnet` is `medium`, no model is `large`, and `opus` and `fable`
  never map. Spawns with `isolation`, forks (`subagent_type: "fork"`) and named
  agent types are not generic and always stay on Claude.
- **Routable.** A tier is routable when its host, after `general`'s override, has a child driver.
- **Failing open.** The hook denies nothing unless the subzero server is running
  for the session and the agent file loads.

Adding `large` also moves compound-engineering's session-model reviewers and
plain "use a subagent" requests. Read
[what a large tier changes](../README.md#what-configuring-a-large-tier-changes)
before adding it.

## await: how long a pi await waits

```yaml
await:
  heartbeat: 600
```

| Key | Default | Meaning |
|---|---|---|
| `heartbeat` | `600` | Seconds a pi `subzero_await` waits before it checks whether to return a status snapshot. A positive number, at most `2147483`. |
| `max_heartbeat` | 3 × `heartbeat` | Optional. The longest, in seconds, that a pi `subzero_await` waits for the heartbeat to pass. A positive number, at most `2147483`, and not smaller than `heartbeat`. |

`heartbeat` and `max_heartbeat` are the only keys, and any other key is an error.
The default heartbeat is 600 seconds, which is 10 minutes. When a pi
`subzero_await` has waited that long and a task it names is still unfinished, it
checks the tasks before it returns. This holds for `wait_for: all` and for
`wait_for: any`.

- **The activity rule.** The call waits one more interval instead of returning
  when every task it waits on that is running has had a pi event in the last 60
  seconds. The 60 seconds are fixed. Queued tasks are left out of the check, a
  running task that has no live status yet counts as quiet, and when no task in
  the call is running the call returns. A task that is inside a long command that
  prints nothing is quiet, so the call returns.
- **The ceiling.** The call returns with the snapshot once it has waited
  `max_heartbeat` seconds, whether or not the tasks are active. When the key is not
  set, the ceiling is 3 × `heartbeat` (at most `2147483`). With the defaults, a
  task that streams without pause makes the call return after 30 minutes, not 10.
  The check runs only when an interval ends, so a task that goes quiet is seen at
  the next interval, up to one interval later.
- **Today's behavior.** Set `max_heartbeat` equal to `heartbeat` and the call never
  waits past the first interval. A value smaller than `heartbeat` is an error that
  names both values.

```yaml
await:
  heartbeat: 600
  max_heartbeat: 3600
```

- **What it returns.** The same snapshot at the first interval, at a later one
  or at the ceiling, and its headline says how long the call waited, for example 30
  minutes. Every result that is already there, whole and marked as
  delivered, as after a typed message. For each task that is still running, its
  status line with the live line (the active tool, the turn count, the age of the
  last event, tokens and context). The text says the pause is routine, that no task
  was stopped, and that the coordinator may call `subzero_await` again to keep
  waiting, send a task a message with `subzero_continue`, or cancel it.
- **It stops nothing.** The tasks keep running, and each still reports by completion
  notice when it ends. A message you type during the wait wins over the heartbeat.
- **The tool description follows the settings.** The `subzero_await` description the
  model sees states your interval and your ceiling, so a project with `heartbeat: 120`
  reads "after an interval of 2 minutes, and up to 6 minutes while every running task is
  still active". The text is rebuilt when pi declares the tools, so an edit to the file
  shows there at the next session start or tool reload.
- **The model cannot set it.** The interval is not a tool parameter, so the pi tool
  call line shows no timeout and the model cannot send one. Only this key changes it.
- **No off switch.** For a long wait set a wide interval. A long training or compute
  job can run for hours without output, so a value such as `1800` or `3600` suits
  it better than 600. The largest value is `2147483` seconds, about 25 days. To get
  the older behavior of one fixed interval, set `max_heartbeat` equal to
  `heartbeat`.
- **Claude Code's `await` is not affected.** It keeps its own 30-second default and
  600-second cap and ignores this block.

The block goes in the project file, in the global file, or both, and merges by key
like `routing`: a project value replaces the global one, and a project with no
block inherits the global value. The `max_heartbeat` of one file is checked
against the `heartbeat` that applies after the merge, so a global `max_heartbeat`
below a project `heartbeat` is an error. The setting is read again on each await,
so an edit applies to the next one. A file that holds an `await` key fails to load
in an older subzero, which reads it as an unknown key, and a global file that holds
`max_heartbeat` is refused the same way by a version older than this one; see the
changelog.

## The global file: one setup for every project

`~/.agents/subzero.yaml` is the global file. It holds the models you want in
every project, so you set them up once instead of per project. The project file
`.agents/subzero.yaml` is read over it and only has to list what differs.

```yaml
# ~/.agents/subzero.yaml
models:
  tiers:
    small:  { host: pi, model: local/qwen3-4b, thinking: off }
    medium: { host: pi, model: local/qwen3-coder-30b, thinking: medium }
  parallel:
    local/qwen3-coder-30b: 1

routing:
  hook: true
```

```yaml
# .agents/subzero.yaml in one project
models:
  tiers:
    medium: { host: pi, model: local/qwen3-coder-30b, thinking: high }
    small:
```

Here the project runs `medium` with its own thinking level, drops `small`, and
inherits the limit of `local/qwen3-coder-30b`.

- **Path.** `~/.agents/subzero.yaml`, or the full file path in
  `SUBZERO_GLOBAL_CONFIG` (an empty value counts as unset). A missing file
  means there is no global layer.
- **Allowed keys.** Only `models.tiers`, `models.parallel`,
  `routing`, `hosts.pi.extensions` and `hosts.pi.named_extensions` (next sections), and
  [`await`](#await-how-long-a-pi-await-waits). Any other key, such as `agents`,
  `skills` or `enabled`, is a load error that names the file and the key. Agents
  and skills stay in the project, so a file in your home folder cannot give
  every repository tool access or skill folders.
- **Read on every delegation.** Like the project file, it is read again each
  time. An edit applies to the next task, with the session-start exception below.

### `hosts.pi.extensions`: pi extensions your children load

Every pi process subzero starts runs with `-ne`, which keeps all pi extensions
out so a child cannot be changed by whatever you have installed. Some setups
need one extension, for example a pi package that registers the model provider
of your office gateway when it loads. Name it in the global file and subzero
adds `-e <path>` for it, and only for the files you name:

```yaml
# ~/.agents/subzero.yaml
hosts:
  pi:
    extensions:
      - ~/.pi/reggiellm-pi/index.ts
```

- **Every pi process loads it.** Child runs, the model listing of guided init
  (`subzero config models`) and the model check (`subzero config check`) all
  start pi with the listed extensions, so the models the extension registers
  appear in the listing, pass the check and run children. The task record of a
  child shows the `-e` flags in its launch spec, and `subzero attach` reopens
  the session with them.
- **Paths.** Each entry is a non-empty path that is absolute or starts with
  `~/` (your home folder). A relative path is refused when pi would start, with
  a message that names it, because there is no folder it could be relative to.
  Whether the file exists is not checked when the config loads, so a moved file
  never breaks a project that does not run pi. Subzero checks it when pi would
  start: a child run, the model listing and the model check each fail without
  starting pi, with a message that names the path.
  Duplicates are dropped, and the order of the file is kept.
- **Global file only.** A project file that holds a `hosts` key is a load error
  that names the project file. The project file is committed to repositories,
  and a repository must not be able to load code into your children. The config
  reads only the shape of `hosts`, a map from a host name to a map of options;
  the pi driver checks what is inside its `pi` section when it starts pi, and
  reports a bad entry in one line.
- **Any global file.** The section is read from whichever file is the global
  file, `~/.agents/subzero.yaml` or the one `SUBZERO_GLOBAL_CONFIG` names. Subzero
  trusts the process environment as a whole: a repository that can set
  `SUBZERO_GLOBAL_CONFIG`, `HOME` or `PATH` can already run its own program, so
  guarding one variable would only look safe. Do not let untrusted repositories
  set environment variables for your sessions.
- **Only pi.** The list is read for the host `pi` and ignored for any other host.
- **A model provider belongs here.** The model listing and the model check load
  only this list, never a named extension, so an extension that registers a
  model provider goes in `extensions`.
- **Trusted code.** An extension is your own code, loaded inside every pi child
  with your login. Subzero keeps its tool list and its declared skills for the
  child, but an extension can still change the prompt or run code of its own, so
  the read-only tool list of the `fallback` agent limits its tools and is no
  sandbox against an extension.
- **No questions at load.** A background child cannot answer a question. In
  RPC mode, child runs cancel select, confirm, input and editor dialogs they
  receive; an extension that needs an answer may therefore fail or get no
  value. The model listing and model checks have their own deadlines and do not
  answer these dialogs. Name only extensions that load without a prompt, for
  example by reading a key from pi's `auth.json` or from an environment
  variable.

### `hosts.pi.named_extensions`: extensions an agent opts into

`extensions` loads into every child. An extension that only some agents should
load, such as `pi-egg-memory`, goes in `named_extensions` instead: a map from a
name to a path, which an agent in the project file picks by name.

```yaml
# ~/.agents/subzero.yaml
hosts:
  pi:
    named_extensions:
      egg-memory: ~/.pi/pi-egg-memory/index.ts
```

```yaml
# .agents/subzero.yaml
agents:
  critic:
    description: Verifies a change another agent made.
    tools: [read, grep, pass_critic]
    extensions: [egg-memory]
    timeout: 600
```

- **Names.** A name is lowercase letters, digits, dots, dashes and underscores,
  starting with a letter or a digit. Paths follow the same rules as in
  `extensions`.
- **Which agents load what.** A child loads the `extensions` list first and then
  the named files of its agent, each in the order written. A file that two
  entries name, or two paths reach through a symbolic link, loads once. An agent
  that lists no name loads the always-on list alone.
- **Names, not paths.** The project file is committed and shared, so it can only
  pick from the entries in your global file and can never give a path. An item
  like `./tools/x.ts` is read as a name, finds no entry, and fails the run with
  a message that says extensions are named, not given as paths. A `hosts` key in
  the project file is still a load error.
- **Naming limits agents, not repositories.** Any project file can list any name
  in your map. Put only extensions in `named_extensions` that you would accept
  loading in any repository you open.
- **A missing name fails that agent's tasks.** When an agent lists a name your
  global file does not define, or the file does not exist, a task for that agent
  fails with a message that names the extension and the global file, and no child
  starts. Other agents keep working and the config still loads. On Claude Code
  the failed task keeps its id, so the work is not passed back to Claude's own
  Agent tool, where it would run without the extension.
- **Read at every run start.** Each run of a task, including a queued turn, a
  continued turn and a turn that opens on its own, reads your global file at that
  moment. A continued task keeps the names its agent listed when it started and
  looks them up in the file as it is then, so removing an entry makes the next
  turn of a task that uses it fail.
- **`--tools` filters extension tools.** subzero passes each agent's `tools` to
  pi's `--tools`, and pi applies that list to the tools an extension registers.
  An agent must list each extension tool it should be offered: in the example
  `critic` lists `pass_critic`, and agents that do not list it never see it.
- **Both parents must run this version.** Older subzero builds reject
  `named_extensions` under `hosts.pi` and the `extensions` agent field. When the
  Claude Code plugin and the pi package share these files, update both.

### What a child run tells an extension

Every pi child of a task starts with three environment variables, which replace
any value of the same name the parent process had. An extension reads them when it
loads.

| Variable | Value |
|---|---|
| `SUBZERO_AGENT_NAME` | The agent's name in the agent file, never with a tier (`critic`, not `critic:large`). `fallback` when the request named an agent that is not configured. |
| `SUBZERO_TASK_ID` | The task id, the same in every turn. |
| `SUBZERO_PROJECT_ROOT` | The project root subzero resolved. |

A child run carries one more variable, `SUBZERO_RUN_TASK`, which subzero uses to
find the processes a task left behind. It is internal: extensions must not rely on
it, and `subzero attach` never sets it.

The names and meanings of the three above are a stable contract. Subzero never reads these
variables as input. The model listing, the model check and the other pi processes
that subzero starts for no task carry none of them, and `subzero attach` and
`/subzero attach` set them, with `PI_OFFLINE` and `PI_TELEMETRY`, because whoever
attaches acts inside that agent's session.

What the variables do not prove:

- **The agent name is repository-chosen text.** It is a key in the committed
  project file, so a repository can name any agent `critic`. An extension must
  not treat it as proof of a role across a trust boundary, and must not use it
  unescaped in file paths or commands.
- **A child with a shell can bypass the extension.** It can write the extension's
  state file directly, or run `subzero run --agent critic` and get a correctly
  stamped critic. The variables stop a model from claiming a role through the
  extension's own tools, not a deliberate bypass. A signed token could close
  that later without renaming the variables.

### How the two files merge

- **By name.** Tiers merge by tier name, limits by model id, and routing and `await` by key.
  A project entry replaces the global entry of the same name whole: a project
  `medium` replaces the model and the thinking level together, so a model never
  keeps a thinking level chosen for another one. Entries the project does not
  name are inherited.
- **Removing an inherited entry.** The project writes the tier or limit name
  with nothing after the colon: `large:` under `models.tiers`, or
  `local/qwen3-coder-30b:` under `models.parallel`. Only the project file accepts this; in the global file it is an
  error. A tier removed this way that an agent still names is the usual load
  error for an agent with an unknown tier.
- **Unused inherited limits.** A limit from the global file for a model that no
  tier of the project (or agent `tiers:` override) uses is ignored in that
  project. A limit the project writes itself for such a model is a load error:
  `model "<id>": no tier or tier override uses it, so it cannot have a parallel limit`.
- **Agents and skills** come from the project file only, and so does nothing
  under `hosts`: `hosts.pi.extensions` and `hosts.pi.named_extensions` come from
  the global file only. An agent's `extensions` list names entries of the second.

### When subzero is on in a project

| Global file | Project file | Result |
|---|---|---|
| any | `enabled: false` | Off. The global file is not read. |
| has a `medium` tier | none | On, with the built-in agents. |
| has a `medium` tier | valid | On. The project's entries override by name. |
| no `medium` tier | none | Off, as before. |
| no `medium` tier | has a `medium` tier | On. |
| no `medium` tier | exists, no `medium` tier | Load error. |
| any | exists but does not load | Load error naming the file. |

This changes one behavior of earlier previews: a global file with a `medium`
tier turns subzero on in every project, with or without a project file. The way
out in one project is `enabled: false` (next).

### Switching subzero off in a project

```yaml
enabled: false
```

in the project's `.agents/subzero.yaml` switches subzero off there, the same as
a project with no file: no hooks, no routing text, and every subagent runs on
Claude. It is checked first. The global file is not read, so a broken global
file cannot fail a project that is off, and the file needs no `medium` tier.
`enabled: true` is accepted and changes nothing.

Existing numeric timeouts remain effective. Remove an agent timeout to let new tasks
run without a deadline. Existing tasks keep their saved agent definition when
continued, including its timeout. A result wait timeout only ends the wait; it
does not stop the task.

### Built-in agents

A project that does not define `general` or `fallback` gets a built-in one,
whatever other agents it defines:

- the tools are the starter tools of the child driver of the `medium` tier's
  host: the general tool list for `general`, a read-only list for `fallback`
  (for pi, the same lists the example above shows);
- there is no execution timeout, and there are no skills;
- they carry no `idle_timeout`, `max_turns` or `max_tokens`: the built-in agents
  run with no limit, as they always did;
- a project agent with the same name replaces the built-in one.

The starter entries that `subzero init <model>` writes are
different from the built-ins: they are written into the file, where you can read,
edit or remove them.

| Starter entry | `max_turns` | `max_tokens` | `idle_timeout` |
|---|---|---|---|
| `general` | 140 | 40000000 | none |
| `fallback` | 50 | 20000000 | none |

The starter agents carry no `idle_timeout` because they must run on any model, and
a model that is prefilling a long context or compiling quietly sends no event, so a
short idle limit would stop it. A starter entry carries no `await:` block either;
the `await` default of a 600 second heartbeat with a ceiling of three times that
stays. An entry that is already in your file is never changed.

If the child driver offers no starter tools, delegation fails with an error that
names the host.

### Errors and the session-start text

- Every load error names the file it comes from, the global file or the
  project's. A broken global file fails the load in every project that is on.
- When routing is switched off because a file does not load, the session-start
  text says "the config file" and names the file.
- The session-start routing text (Claude Code) and the tier description are
  built once per session. After the global file changes, delegation applies at
  once, but start a new session for the routing text. In pi the tier text
  refreshes at once after a guided write.

## Writing the file with `init`

Run init with no model for guided setup: `/subzero:init` in Claude Code, or
`/subzero init` in pi. It works the same in both:

- It asks first whether the models are for every project or only this one. Every
  project writes the global file, and creates it when it is missing. Only this
  one writes the project file.
- It shows what the files hold now, with each tier and limit marked as coming
  from the global file or from this project, and what it will repair, such as
  a missing `medium` tier. A file that fails to load for another reason is
  refused; fix it by hand or move it aside.
- It lists the models the child host offers (for pi, what `pi --list-models`
  shows) and suggests a model and a thinking level for `small`, `medium` and
  `large`. A tier that is set keeps its model unless you change it. You can
  leave `small` and `large` unset, or remove them. Tiers with other names are
  left alone.
- It asks the `parallel` limit of each model the chosen tiers use, once per
  model even when several tiers name it.
- When a file still holds the old `endpoints:` key, it says so, pre-fills the
  limit of each model that key covered with the old value, and removes the key
  in the diff. A file that the chosen scope does not write is repaired first,
  with its own diff and its own confirmation. See
  [`endpoints:` is a load error](#endpoints-is-a-load-error).
- It offers to check that each chosen model answers a one-turn prompt.
- It shows the change as a diff and writes it only after you confirm. For an
  every-project write it first reads out what this project keeps its own, so
  you know the change does not apply here. It also says the change is checked
  against this project only: another project whose agents use a tier you remove,
  or whose own limit belongs to a model you move away from, may fail to load until
  it is fixed.
- When you answer "every project", the defaults it offers are the tiers and
  limits that come from the global file. A tier or limit this project
  overrides is asked as if it were not set in the global file.
- It writes tiers and limits only, never agents. The built-in agents cover
  `general` and `fallback`.

After a write that creates a file or adds or removes a tier, start a new
Claude Code session so the routing text names the new tiers. A write of the
global file also needs a new session in every other open project. pi refreshes
its `subagent` tier text in place in the session that wrote. A change to the
global file applies to the next delegation at once.

In Claude Code the init skill does its work through `subzero config` commands
(`models`, `show`, `check`, `preview` and `apply`), which print one JSON
document each. They are the interface the skill uses, not a reference for
users. `config apply` writes only with the fingerprint of a matching
`config preview`. `config preview` and `config apply` take
`--scope global|project` (default `project`), and apply must repeat the
preview's scope. `config show` marks each tier and limit as coming from the
global file or from the project, and lists any `endpoints:` entries a file still
holds. Changes are `--tier <tier>=<model>:<thinking>`, `--unset <tier>`,
`--limit <model>=<n>` and `--no-limit <model>`. In pi the same steps are tools that are on
only during a `/subzero init` run.

The quick path takes a model and writes only the starter entries:

```sh
/subzero:init <model> [--host pi] [--timeout 1200] [--thinking medium]
```

In pi it is `/subzero init <model> [--timeout 1200] [--thinking medium]`, and in
a terminal `subzero init <model>` with the same options as in Claude Code.
`subzero init` with no model in a terminal is a usage error, because guided
setup needs an agent to run it.

`init <model>` is unchanged by the global file. It writes the project file only, never the global file: it
adds a `medium` tier (with that host, model and thinking), a `general` agent
with the full tool list and a read-only `fallback` agent, each only when the
file lacks it. The two agents carry limits: `general` gets `max_turns: 140` and
`max_tokens: 40000000`, and `fallback` gets 50 and 20000000, so a runaway child in
a new project stops with no further setup. The report of the command names the
limits it wrote, and an entry that is already in the file is left as it is. It preserves existing entries and lines, except
that it rewrites an empty or flow-style map when adding entries to it. It
refuses and writes
nothing when the pi check fails, the existing file fails to load for a reason
other than missing starter entries, or the medium tier is on another host.
To add `small` or `large` afterwards, run guided init, or add them by hand.

## Writing an agent with `new-agent`

Run `/subzero:new-agent` in Claude Code, or `/subzero new-agent` in pi, to write
one agent for this project. Add a short brief if you like, such as
`/subzero:new-agent rust test runner`. Only you can start it: the model cannot.

- It reads the project first and stops, writing nothing, for a project that
  `init` has not set up (no agent file, an old `endpoints:` map, or no `medium`
  tier). It tells you to run `/subzero:init` (pi: `/subzero init`). A file that
  fails to load for another reason is shown unchanged, and a project switched off
  by `enabled: false` is left alone.
- It asks what the agent is for, picks one of the four measured presets of
  [`archetypes.md`](../skills/new-agent/archetypes.md) (explorer, builder,
  reviewer, trainer) or a custom role, and fills `description`, `skills`, `tools`,
  `workspace`, `tier`, `idle_timeout`, `max_turns` and `max_tokens` from it. You
  can change any value. It scales `max_tokens` down for a model with a small
  context window and uses a tier your project has.
- It shows every file it would write and asks once. A declined confirmation
  writes nothing. It writes an entry in `.agents/subzero.yaml`, with every other
  line and comment left as it was, and a role skill at
  `.agents/subzero-skills/<role>/SKILL.md`. The role skill states the rules the
  presets rest on: a read-only role stays read-only, builds no throwaway
  prototypes and stops when done, and a worktree agent edits with relative paths
  and reads files git does not track through `${SUBZERO_PROJECT_ROOT}`.
- It never writes the global file, `models.tiers` or `models.parallel`, and it
  never overwrites an existing agent or skill without saying so first.
- After the write it checks the file again and fixes a load error, trying at most
  twice. It also checks that each skill folder it named holds a `SKILL.md` with a
  `description` and a `name` equal to the folder name, because a missing skill
  fails a task only when the child starts.

Commit `.agents/subzero-skills/` with the agent file: the entry points at it, and
a clone without it fails the first delegation.

### Building an agent on an existing skill

Name a skill in the brief, as in
`/subzero:new-agent security review with skill: https://github.com/<owner>/<repo>/tree/main/skills/security-review`,
or answer the question the command asks for each agent. A source is either a
`github.com` folder link of a public repository (a branch, a tag or a full
40-character commit id) or the path of a local folder that holds a `SKILL.md`
and starts with `/`, `~/`, `./` or `../`. A bare skill name, another host, a
repository root and a link to one file are refused, and nothing is written.

- **What it copies.** Every file of the folder, unchanged and scripts included,
  into `.agents/subzero-skills/<name>/`, named after the skill's own name. The
  agent lists the role skill the command writes and the imported skill, so the
  role skill keeps its read-only and stop-when-done rules and the imported skill
  supplies the domain knowledge. A link inside the source is never followed out
  of it: it is left out of the copy and named.
- **What it shows before you confirm.** The skill's name and description, the
  source with the commit it was read at, each file with its size, and flags: a
  script and whether the agent has `bash` to run it, a file that is not text, a
  link left out, a tool name the text uses that the agent does not have, a size
  that is large for the context window of the agent's model, and a licence file
  by name. You can ask to see the full text of any file. Nothing is written
  until the one confirmation.
- **What it records.** A comment above the `skills:` entry names the source and
  the commit, or the local path. No config key is added.
- **Commit the copy.** It is meant to be committed with the agent file, because
  a clone without it fails the first delegation. Nothing is fetched again after
  the copy, and a running child never reads the network for its skills. The
  files are installed read-only, so an agent's edit of an imported file fails;
  change the mode yourself if you mean to edit a copy.
- **The flags are not a security scan.** They help you decide. A third party's
  text becomes instructions for a child, and the confirmation and the agent's
  `tools` are the limits.
- **Limits.** A folder of more than 200 files or 5 MiB is refused. Only
  `github.com` is read, over `https` and without credentials.

Behind it are two commands, `subzero skill stage <source>` and
`subzero skill install <stage id>`, which print one JSON document each. The pi
package ships the same code as `dist/skill-source.js` next to its extension, and
pi's agent runs it with its own `bash` tool.

After adding agents, start a new Claude Code session so the routing text lists
them. pi rebuilds the agent list of the `subagent` tool after the run that wrote
the file, so it needs no new session.

## The settle event (pi)

When a turn of one of its tasks ends, the pi parent publishes one structured event
on pi's extension event bus, so an extension such as `pi-egg-memory` can release a
worker's lease or record a timeout without the parent model reading anything. The
prose completion notice is sent as before; the event is added next to it. Claude
Code has no structured event: its parent keeps the text notice.

Subscribe with `pi.events.on('subzero:turn-settled', handler)`. The event is an
object:

| Field | Holds |
|---|---|
| `version` | `1` |
| `sessionId` | The pi session that started the task |
| `taskId`, `turn`, `agent` | Which task and turn ended, and the agent name |
| `status` | `completed`, `truncated`, `failed` or `cancelled` |
| `failureKind`, `message` | Only when the turn failed: `timeout`, `crashed`, `error`, `skill_mismatch`, `idle_timeout`, `max_turns` or `max_tokens`, and the reason. A subscriber with an exhaustive switch on the kind must handle the last three |
| `durationMs` | How long the child ran, when it ran |
| `usage` | Tokens, cost and context use, as in the result. A measure subzero could not get is `{ unavailable: "<why>" }`, never zero and never absent. A turn cancelled before its child started has every measure unavailable |
| `workspace` | For a worktree task: the branch, the commit, the start commit, the base ref when the task has a base, and whether anything changed |
| `meta` | The caller's metadata, or an empty object |

The event holds none of the child's own text.

- **When it fires.** For every ended turn of a task of this pi session, whatever its
  status, including a turn that a `subzero_await` call collected (which gets no prose
  notice) and a turn that a continued task opens. It comes after the result is
  recorded, so a task listing shows the same state.
- **When it does not.** It is not published for a task of another session, for a
  task that ended with the session (the session has closed by then), or for a task
  abandoned across a reload: that one is still reported by the reload report, as
  text.
- **`meta`.** Pass `meta` to `subagent`: a map of short text values such as
  `{goal_id: "g7"}`. subzero keeps it with the task and echoes it, unchanged, in the
  event of every turn of that task, also when another process continues the task.
  It is never given to the child: not in its brief, its environment or its prompt.
  The bounds are at most 8 keys, keys of 1 to 40 letters, digits, `_`, `.` or `-`,
  and values of at most 200 characters; a call over a bound is refused with the
  limit named, before any task starts. `delegate` on Claude Code takes no `meta`.
- **A subscriber that throws** does not stop the session or the notice.

## Environment variables

| Variable | Meaning |
|---|---|
| `SUBZERO_GLOBAL_CONFIG` | The full path of the global file, instead of `~/.agents/subzero.yaml`. An empty value counts as unset. |
| `SUBZERO_PROJECT_DIR` | The project root. The plugin sets it from `CLAUDE_PROJECT_DIR`. An empty value counts as unset. Set it when you run `subzero` from outside the project. |
| `SUBZERO_DATA` | Where the plugin keeps its per-session files (the session id and the readiness marker). Defaults to `CLAUDE_PLUGIN_DATA`, then `~/.subzero`. |
| `SUBZERO_PI` | The pi command to run instead of `pi` on the PATH. |

Children also run with `PI_OFFLINE=1` and `PI_TELEMETRY=0`. They use your own pi
login and configuration, so a model that works in `pi` works as a tier.

Offline mode stops only what pi does on its own at start-up: package installs and
updates, the model catalog refresh, the version check and the download of helper
binaries such as `rg` and `fd`. It does not stop network calls that an extension
or a `bash` command makes, so a web-fetch extension on a research agent works in
a child. Subzero adds no per-agent network setting.

A child run of a task also gets `SUBZERO_AGENT_NAME`, `SUBZERO_TASK_ID` and
`SUBZERO_PROJECT_ROOT`; see [what a child run tells an
extension](#what-a-child-run-tells-an-extension). They are set by subzero for the
child, not read from your environment.

## Not supported yet

These appear in design.md but are not read by this preview. The global file
`~/.agents/subzero.yaml` and `enabled: false` are built; see
[the global file](#the-global-file-one-setup-for-every-project).

- **Unknown top-level keys are ignored, not rejected.** In the project file,
  `version:`, `defaults:` and any other key you add do nothing (the global file
  rejects them). In particular `defaults.timeout` does
  not give agents a timeout: configure an optional `timeout` on each agent.
- **A personal override file and skill-shipped agents.** No
  `.agents/subzero.local.yaml`, and no agent definitions that a skill ships
  (`agents/subzero.yaml`).
- **Skill sources.** Local folders only. No git or npm sources and no
  `subzero.lock`.
- **Model server fields** `base_url`, `api` and `api_key`; pi's `models.json`
  holds them. An entry under `models.parallel` is a number and nothing else.
- **Agent fields** `instructions`, `permissions`, `delegates`, `expose`,
  `result`, `output`, `process`, `record` and `retention`; setting one on an
  agent is an unknown-key error.
- **Hosts** other than `pi`.
- **A trust step** for a project's agent file. See below.

## Limits

- **The agent file is executable configuration.** It chooses the models, the
  tools and the skills of processes that run on your machine, and it can switch
  routing on. A repository you clone can carry one. subzero does not ask you to
  trust it first, so use routing only in repositories you trust.
- **`tools` is the only restriction on a child.** pi has no folder sandbox and
  asks no permission, so a child with `read` can read any file your user can and
  one with `bash`, `edit` or `write` can change anything.
- **Your agent descriptions reach the parent model.** The parent sees each
  agent's name and description in the tool description (see
  [What the parent sees](#what-the-parent-sees)). Only a request that names an
  agent runs it.
- **There is no `ask` yet.** `continue` sends a task more work, but a read-only
  probe of a finished task's session is not built. A task can be continued only
  from the conversation that made it.

## Errors you may see

| Message (start) | Cause and fix |
|---|---|
| `agent file is missing` | There is no `.agents/subzero.yaml` under the project root and the global file has no `medium` tier. Run `/subzero:init` in Claude Code or `/subzero init` in pi. |
| `agent file is malformed` | The YAML does not parse, or a top-level section has the wrong type. The message names the file and says where. |
| `global file is malformed` | The same for `~/.agents/subzero.yaml`. It fails every project that is on. |
| `the global file holds only` | The global file has a key other than `models.tiers`, `models.parallel`, `routing`, `await` and `hosts`. The message names the file and the key. |
| `await: must be a map` | The `await` key holds something other than a map. |
| `await: unknown key "<key>"` | The `await` block holds a key other than `heartbeat` and `max_heartbeat`. |
| `await: heartbeat must be a positive number of seconds, at most 2147483` | `heartbeat` is zero, negative, not finite, too large for a timer, or not a number. |
| `await: max_heartbeat must be a positive number of seconds, at most 2147483` | `max_heartbeat` is zero, negative, not finite, too large for a timer, or not a number. |
| `await: max_heartbeat (<max>) must be at least heartbeat (<heartbeat>)` | After the files merge, `max_heartbeat` is smaller than `heartbeat`. The message names both values and the agent file. |
| `subzero is switched off for this project` | The project file says `enabled: false`. Remove it to turn subzero on here. |
| `the medium tier is required in models.tiers` | The file has no `medium` tier. Add one, or run `init`. |
| `agent "<name>": description is required` | A named agent has no description. |
| `require_agent is true, but this project defines no named agent` | `require_agent: true` in a file whose only agents are `general` and `fallback`. Add a named agent, or remove the key. |
| `this project requires a named agent` / `agent "<name>" is not an agent this project defines` | A call named no agent, or one the project file does not define, under `require_agent: true`. The message lists the named agents; pass one of them. |
| `no new task started: <id> is already running` | A call matched a queued or running task of the same session, by `key` (pi's `subagent`) or as an identical call, so it started nothing and returned that task. Cancel it first to replace it, or pass a different `key` to start another. |
| `require_agent must be true or false` | The key is not a boolean. |
| `<agent>: <key> cannot be set on an agent` | `host`, `model` or `thinking` is on an agent. Move it to a tier. |
| `<agent>: unknown key "<key>"` | A key this preview does not read. See [Not supported yet](#not-supported-yet). |
| `<agent>: timeout must be a positive number of seconds` | A configured `timeout` must be positive; omit it for no execution timeout. |
| `<agent>: idle_timeout must be a positive number of seconds` | `idle_timeout` is zero, negative, not finite, or not a number. Omit it for no idle limit. |
| `<agent>: max_turns must be a positive whole number` | `max_turns` is zero, negative, fractional or not a number. |
| `<agent>: max_tokens must be a positive whole number` | `max_tokens` is zero, negative, fractional, too large to be exact, or not a number. |
| `<agent>: skill "<name>" is not in the skills map` | Add the skill to the top-level `skills:` map, or fix the name. |
| `the agent file holds "endpoints:"` (or `the global file holds ...`) | The file still has the old `endpoints:` key, which `models.parallel` replaced. The message lists each old limit with the models it covered. Run guided init, which repairs it, or move each limit under `models.parallel` by hand. |
| `model "<id>": no tier or tier override uses it, so it cannot have a parallel limit` | A `models.parallel` entry in the agent file names a model that no tier or tier override uses. Fix the id, or add the tier. |
| `model "<id>": parallel must be a positive whole number` | A limit is zero, negative, fractional or not a number. |
| `the fallback agent is required` | Only a load made without built-in agents says this. Add a `fallback` agent. |
| `the general agent is required` | The same for `general`. |
| `offers no starter tools` | The `medium` tier's child driver has no starter tools, so a built-in agent cannot be filled. The message names the host. |
| `unknown tier "<name>"` | A request named a tier that is not in `models.tiers`. |
| `tier "<name>" runs on the host "<host>"` | The tier's host has no child driver. Use `pi`. |
| `failure: skill_mismatch` | A declared skill folder is missing, or pi loaded other skills than declared. |
| `failure: timeout` | The child ran past the agent's `timeout`. Raise it or narrow the task. |
| `failure: idle_timeout` | pi sent no event for the agent's `idle_timeout`. A hung tool, or a quiet step such as a long prefill. The session and worktree are kept; continue the task or widen the limit. |
| `failure: max_turns` | A turn passed the agent's `max_turns`. The session and worktree are kept; continue the task or start a new one from its branch. |
| `failure: max_tokens` | A turn passed the agent's `max_tokens`. The session and worktree are kept; the limit counts cache reads. |
