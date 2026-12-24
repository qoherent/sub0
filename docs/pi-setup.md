# Set up and run subzero in pi

This guide walks through installing pi, adding subzero, configuring your models, and running your first delegated task. Follow it from top to bottom on macOS or Linux. Windows is not supported.

## 1. Check prerequisites

You need:

- macOS or Linux.
- Node.js 22.19 or later (`node -v`).
- `git` (`git --version`), needed for installing packages and running worktree tasks.
- `ps`, included on macOS and standard Linux distributions (minimal containers may need `procps`).

## 2. Install pi and verify a model

Install pi with its installer or npm:

```sh
curl -fsSL https://pi.dev/install.sh | sh
```

Or with npm:

```sh
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
```

Check that pi is on your `PATH`:

```sh
pi --version
```

Next, give pi at least one model it can reach. Subzero does not install providers or edit your pi config; children reuse your own pi login and `~/.pi/agent/models.json`.

- **Hosted provider (Anthropic, OpenAI, Google, or another built-in pi provider):** start `pi` in any folder, run `/login`, follow the prompts, then exit with `/exit` or Ctrl+C.
- **Local or OpenAI-compatible server:** add the provider and model in `~/.pi/agent/models.json` following pi's docs.

Confirm that pi lists the model you want to delegate to:

```sh
pi --list-models
```

Note the exact `provider/model` name from that output (for example `local/qwen3-coder-30b` or `anthropic/claude-sonnet-4-6`).

## 3. Install subzero in pi

First check whether `pi-subagents` is installed:

```sh
pi list
```

Both `pi-subagents` and subzero register a tool named `subagent`. If `pi-subagents` appears in `pi list` or `~/.pi/agent/settings.json`, remove it before installing subzero:

```sh
pi remove <pi-subagents-source>
```

Now install subzero using one of these two methods.

### Option A: install from git

Install the published `pi` package branch from `qoherent/sub0`:

```sh
pi install git:github.com/qoherent/sub0@pi
```

### Option B: install from a local checkout

If you want the latest commits from `main` before the `pi` branch is republished, clone `qoherent/sub0`, build the pi package, and install the staged directory:

```sh
git clone https://github.com/qoherent/sub0.git
cd sub0
npm ci
npm run release:pi:build
pi install ./dist-pi-package
```

`pi install` registers the resolved local directory path in `~/.pi/agent/settings.json` without copying it. Whenever you pull new commits in `sub0`, rerun `npm run release:pi:build` and start a new pi session (or run `/reload`).

To test the extension for a single session without changing `~/.pi/agent/settings.json`, pass `-e`:

```sh
pi -e /path/to/sub0/dist-pi-package/dist/pi-extension.js
```

Confirm subzero loaded by starting `pi` in your project folder and typing `/subzero`. It should print the task list (empty on first run) with no clash warning.

## 4. Configure your models with `/subzero init`

Open `pi` in the project you want to work in and run:

```text
/subzero init
```

Guided setup asks a short sequence of questions using pi's interactive dialogs:

1. **Scope:** choose **every project** to write `~/.agents/subzero.yaml`, or **only this one** to write `.agents/subzero.yaml` in the current repository.
   - Setting up `~/.agents/subzero.yaml` once turns subzero on in every project using built-in `general` and `fallback` agents.
   - A project file `.agents/subzero.yaml` overrides the global file by tier name and limit name. Put `enabled: false` in a project's `.agents/subzero.yaml` to turn subzero off in that repository.
2. **Tiers:** choose a model and thinking level for `medium` (required). `small` and `large` are optional; leave them unset if you do not need them yet.
3. **Parallel limits:** set how many children may run at once on each model (`models.parallel`). Use `1` for a single-GPU local server.
4. **Reachability check:** optionally send one short prompt to each chosen model to confirm it answers.
5. **Confirm the diff:** review the exact YAML diff and approve it. Subzero writes nothing until you confirm.

Pi refreshes the `subagent` tool description immediately after the write, so you do not need to restart pi.

### Quick setup for one project

If you already know the exact `provider/model` name from `pi --list-models`, you can skip guided setup and write starter entries to `.agents/subzero.yaml` directly:

```text
/subzero init <provider/model>
```

Optional flags are `--thinking <level>` (default `medium`) and `--timeout <seconds>` (no deadline by default).

The quick path writes `.agents/subzero.yaml` only (never the global file) with a `medium` tier and starter `general` and `fallback` agents that include `max_turns` and `max_tokens` limits (140 turns and 40M tokens for `general`, 50 turns and 20M tokens for `fallback`).

## 5. Run your first delegated task

In the same pi session, ask pi to delegate a small task:

```text
Use a mid-tier subagent to list the files in this project and summarize what each top-level folder holds.
```

When you send that prompt:

- Pi calls the `subagent` tool with `model: "medium"`. By default, `subagent` runs in the background and returns a task ID (such as `sz-7jdvdw`).
- A live widget appears in pi showing the task ID, agent, tier, model, and current activity.
- When the child finishes, subzero delivers its final reply to pi as a completion notice.
- Run `/subzero` at any time to see every task in this session, its status, and its worktree branch if it used one.

## 6. Daily commands and tools in pi

### Slash commands (for you)

| Command | What it does |
|---|---|
| `/subzero` | List all tasks of this session (newest first) with live activity and worktree paths. |
| `/subzero init` | Run guided model and tier setup. |
| `/subzero init <model> [--thinking L] [--timeout S]` | Write starter entries to `.agents/subzero.yaml`. |
| `/subzero new-agent [brief]` | Create a named project agent and its role skill in `.agents/subzero-skills/`. |
| `/subzero cancel [id]` | Stop one running task, or stop all running tasks in this session. |
| `/subzero discard <id> [--force]` | Delete a finished task's git worktree and `subzero/<id>` branch. |
| `/subzero attach <id>` | Print the shell command (with `SUBZERO_*` variables) to reopen a pi child session in your terminal. |

Pressing Escape while pi is waiting stops the session's running subzero tasks. Typing a message while pi is waiting ends the wait so pi sees your message, while the children keep running in the background and report when they finish.

### Tools (for the pi model)

The extension registers six tools that pi calls during a session:

- `subagent`: starts a child task in the background by default (`async: false` waits for the result; print and JSON modes always wait). Options:
  - `agent`: a named agent from `.agents/subzero.yaml` (omit for `general`, unless the project sets `require_agent: true`).
  - `model`: a configured tier (`small`, `medium`, `large`, or a custom tier).
  - `worktree: true`: run the child in an isolated git worktree on branch `subzero/<task id>` cut from `HEAD`. When the task ends, subzero commits its changes to that branch so parallel writers do not collide.
  - `base`: start a worktree from an earlier task ID or any git ref/commit instead of `HEAD`, giving a fresh child that prior work without merging first.
  - `priority`: `low`, `normal` (default), or `high` for ordering tasks queued behind `models.parallel`.
  - `key`: deduplicate active tasks with the same key in this session.
  - `meta`: up to 8 short text key-value pairs echoed in `subzero:turn-settled` events, never shown to the child.
- `subzero_await`: wait for one or more task IDs. `wait_for: "all"` (default) waits for every listed task; `wait_for: "any"` returns as soon as one finishes. If tasks are still running, `subzero_await` returns a routine status snapshot after `await.heartbeat` seconds (default 600s / 10 minutes), or extends up to `await.max_heartbeat` (default 3 × `heartbeat`, 30 minutes) while every running task emits a pi event at least every 60 seconds.
- `subzero_continue`: send a self-contained follow-up message to a task. It holds the message if the task is queued, steers a running child in place, or starts a new turn in the same session if the task finished.
- `subzero_tasks`: list running and queued tasks with a count of settled tasks (or pass `status: "running" | "settled" | "all"`, or `task: "<id>"` to inspect one task).
- `subzero_cancel`: cancel one task by ID, or omit `task` to cancel all tasks in this session.
- `subzero_discard`: remove the worktree and branch of one finished task ID or a list of IDs. Refuses unmerged commits or uncommitted edits unless `force: true`.

## 7. Add a named agent with `/subzero new-agent`

Built-in `general` handles ad-hoc requests with full tool access. To restrict tools, attach a role skill, or set per-agent limits, define a named agent:

```text
/subzero new-agent code reviewer for TypeScript tests
```

`new-agent` checks that the project is set up, asks a few questions, starts from the measured presets in [skills/new-agent/archetypes.md](../skills/new-agent/archetypes.md) (explorer, builder, reviewer, trainer), shows the exact edits, and after one confirmation writes:

- an entry under `agents:` in `.agents/subzero.yaml`, and
- a role skill at `.agents/subzero-skills/<role>/SKILL.md`.

To base the agent on an existing skill from GitHub or a local directory, add `with skill: <source>` to the brief:

```text
/subzero new-agent security review with skill: https://github.com/<owner>/<repo>/tree/main/skills/security-review
```

Subzero stages the skill, lists every file and flag (scripts, non-text files, missing tools, size against the model's context window, license files), and copies the skill into `.agents/subzero-skills/<name>/` after you confirm.

Commit `.agents/subzero.yaml` and `.agents/subzero-skills/` to git so teammates get the same agents. Pi refreshes the `subagent` tool's agent list automatically after `new-agent` finishes.

## 8. Inspect what a child did

Subzero stores task records, sessions, and worktrees under `.agents/subzero/` (which ignores itself in git).

- **Reopen a pi child session in your terminal:** run `/subzero attach <task id>` inside pi, then copy and run the printed command in a shell after the task finishes. Do not type into a session file while the task is still running.
- **Export a read-only HTML transcript:** from the project root, find the task's file in `.agents/subzero/sessions/` and run:

  ```sh
  pi --export .agents/subzero/sessions/<file>.jsonl out.html
  ```

- **Subscribe to settled turns from a pi extension:** every ended turn of the current session emits a structured event on `pi.events.on('subzero:turn-settled', handler)` with task ID, turn, agent, status, failure kind, duration, usage, workspace branch/commit, and `meta`.

## 9. Update subzero in pi

- **Installed from git:** run `pi update --extensions`, then restart pi or run `/reload`.
- **Installed from a local checkout:** pull `main`, run `npm ci && npm run release:pi:build`, then restart pi or run `/reload`.

## 10. Troubleshooting

| Problem | Cause and fix |
|---|---|
| Warning about `pi-subagents` conflicting with `subagent` | Remove `pi-subagents` from `~/.pi/agent/settings.json` (or run `pi remove <source>`) and restart pi. |
| `agent file is missing` | Neither `.agents/subzero.yaml` nor `~/.agents/subzero.yaml` defines a `medium` tier. Run `/subzero init`. |
| `the agent file holds "endpoints:"` | Old `endpoints:` config was replaced by `models.parallel`. Run `/subzero init` to migrate it automatically. |
| `pi --list-models` is empty or missing your model | Log in inside pi with `/login`, or check `~/.pi/agent/models.json`. If a custom pi extension registers your model provider, list its path under `hosts.pi.extensions` in `~/.agents/subzero.yaml`. |
| `subzero_discard` refuses a worktree | The branch has commits not merged into `HEAD` (including squash or rebase merges) or uncommitted edits. Merge first, or pass `--force` (`/subzero discard <id> --force`) if you want to drop the changes. |
| Child stops with `failure: max_turns`, `max_tokens`, or `idle_timeout` | The agent hit its configured containment limit. The child session and worktree are kept, so you can continue the task with `subzero_continue`, stack a fresh task with `base`, or raise the limit in `.agents/subzero.yaml`. |

For every YAML key, global-vs-project merge rule, extension option, and error message, see the [configuration reference](configuration.md).
