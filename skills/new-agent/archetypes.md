# Agent archetypes

Four measured starting points for an agent in `.agents/subzero.yaml`: an explorer,
a builder, a reviewer and a trainer. Each has a preset you can paste into
`agents:`, the numbers behind it, and the observation they came from. The numbers
are the ones from long benchmark runs on `0.2.0-preview.4`, not guesses.

## How to use this file

1. Copy the preset of the role you need into the `agents:` map of the project file.
2. Rename it and replace its `description`. The description is what a parent model
   reads when it picks an agent, so say what the agent is for.
3. Add the tiers it names to `models.tiers`. The presets assume `small`, `medium`
   and `large` exist. A tier your file does not define is a load error that names
   the tier.
4. Scale `max_tokens` to your model's context window if it is smaller than
   200K (see "Scaling to your model").

A trip of `max_turns`, `max_tokens` or `idle_timeout` fails the task with its own
failure kind and keeps the session and any worktree, so a cap that turns out a
little tight costs a continuation, while no cap at all cost one benchmark run
204M tokens. See "Containing a runaway child" in
[the configuration page](../../docs/configuration.md).

## The table

| Archetype | Role | `workspace` | `tools` | `tier` | `idle_timeout` | `max_turns` | `max_tokens` |
|---|---|---|---|---|---|---|---|
| explorer | read-only research | `shared` | `read, grep, find, ls` (add `bash` only when it must run something) | `small` | 900 | 50 | 20,000,000 |
| builder | writes code | `worktree` | `read, edit, write, bash, grep, find, ls` | `medium` | 1200 (1800 for ML or compile) | 140 | 40,000,000 |
| reviewer | verifies and critiques | `shared` | `read, bash, grep, find, ls` | `medium` or `large` | 1200 (1800 for heavy benchmarks) | 80 (40 to 50 for pure code or document review) | 30,000,000 |
| trainer | long compute and ML | `worktree` | `read, edit, write, bash, grep, find, ls` | `medium` | 1800 to 3600, or omitted with `PYTHONUNBUFFERED=1` | 120 to 140 | 40,000,000 |

Two model classes produced the figures:

- **512K class.** A reasoning and coding worker model with a 471,859-token usable
  context window and 8,192 maximum output tokens. The validated runs of
  `commit0/tinydb`, `commit0/minitorch` and `mle_bench/spaceship-titanic` used it.
- **256K class.** A model with a 235,929-token usable context window. The earlier
  runaway and exploration runs (early TinyDB, `q-fleet`, `qfm`) used it.

Where a run record names the class of a run group but not of a single task, the
provenance below says "not tied to a run group" instead of guessing.

## The presets

### explorer

Read-only research: reads, searches and reports, and changes nothing.

Provenance: a strict read-only rule with a tighter turn budget cut a report-audit
step on `mle_bench/spaceship-titanic` (512K class) from 38 turns, 31.5 minutes and
1.59M tokens to 7 turns, 4.7 minutes and 0.13M tokens, and removing
coordinator-only tools from worker `tools:` lists brought worker tool errors to 0
of 45 on `commit0/tinydb` and 0 of 132 on `mle_bench/spaceship-titanic`. A critic
that had `bash` and no turn budget spent 77 turns, 28.4 minutes and 5.16M tokens
building a throwaway `/tmp/proto` (not tied to a run group). No run tripped the 50
turn and 20M token budget of the explorer.

```yaml
agents:
  explorer:
    description: Reads and searches the project and reports what it finds. Changes nothing.
    workspace: shared
    tier: small
    tools: [read, grep, find, ls]   # add bash only when it must run something
    idle_timeout: 900
    max_turns: 50
    max_tokens: 20000000
```

### builder

Writes code for one module in a worktree of its own.

Provenance: an uncapped builder finished its module in 6 minutes, then made 826
consecutive calls over 2 hours 9 minutes and burned 204.74M tokens, 87.4% of its
run, and another uncapped worker ran 263 turns and 75.66M tokens over 5.56 hours
(both not tied to a run group). Three heavy builders (`tensor_ops`,
`tensor_functions` and `fast_ops`) tripped `max_turns: 100` during final testing
on `commit0/minitorch` (512K class) and were salvaged. 140 turns avoids that trip
and still stops runs of 250 to 826 turns.

```yaml
agents:
  builder:
    description: Implements one module in its own worktree.
    workspace: worktree
    tier: medium
    tools: [read, edit, write, bash, grep, find, ls]
    idle_timeout: 1200   # 1800 for ML or compile work
    max_turns: 140
    max_tokens: 40000000
```

### reviewer

Verifies and critiques work that already exists. It may run commands to check
something, and it does not edit.

Provenance: the report-audit results of the explorer apply here as well (the 38
turn step that fell to 7 turns on `mle_bench/spaceship-titanic`, and the 77 turn
critic with `bash` and no turn budget). A reviewer needs `bash` to run tests, so
the read-only rule is stated in its `description` and its tool list leaves out
`edit` and `write`. Use 40 to 50 turns when it only reads code or documents, and
`large` for a review that needs the strongest model.

```yaml
agents:
  reviewer:
    description: Reviews finished work and runs checks. Never edits files.
    workspace: shared
    tier: medium         # large for the hardest reviews
    tools: [read, bash, grep, find, ls]
    idle_timeout: 1200   # 1800 for heavy benchmarks
    max_turns: 80        # 40 to 50 for pure code or document review
    max_tokens: 30000000
```

### trainer

Long compute: training a model, a compile step, a long benchmark.

Provenance: the builder numbers applied to long compute. No run tripped or
validated a cap made for a trainer, so these are the builder baseline with a wider
idle limit. Output that is block-buffered when stdout is not a terminal is the
main risk: an activity-aware heartbeat cut heartbeats from 15 to 2 (a drop of
86.7%) during active builds on `commit0/minitorch` and
`mle_bench/spaceship-titanic` (512K class), and a buffered Python script was still
caught at 10 minutes. Set `PYTHONUNBUFFERED=1` for the child's scripts, or omit
`idle_timeout`.

```yaml
agents:
  trainer:
    description: Runs long training and compile jobs in its own worktree.
    workspace: worktree
    tier: medium
    tools: [read, edit, write, bash, grep, find, ls]
    idle_timeout: 1800   # 1800 to 3600, or omit it and set PYTHONUNBUFFERED=1
    max_turns: 140       # 120 to 140
    max_tokens: 40000000

# A swarm that waits on long jobs opts into a longer await ceiling (project setting).
await: { heartbeat: 600, max_heartbeat: 3600 }
```

## Scaling to your model

The table targets models with a 200K to 500K context window, where one round costs
about 0.3 to 0.5M tokens including cache reads. It is not a universal number.

`max_tokens` counts cache reads, so the same limit means a different number of
rounds on a different model. For a smaller context, scale it down in proportion:

```text
max_tokens = baseline x min(1, usable context / 200K)
floor: 5,000,000 for a read-only role, 10,000,000 for a writer
```

| Usable context | Builder (baseline 40M) | Explorer (baseline 20M) |
|---|---|---|
| 200K or more | 40,000,000 | 20,000,000 |
| 64K | 12,800,000 | 6,400,000 |
| 32K | 10,000,000 (the floor) | 5,000,000 (the floor) |

At about 0.5M tokens a round, 40M is about 80 rounds. At a full context
`max_tokens` can therefore stop a builder before `max_turns` does. pi reports the
token figure after each finished message, so a run can pass the limit by one model
response before it stops.

Widen `idle_timeout`, or leave it out, for a slow local model, a training step or a
compile step: pi sends nothing while a provider prefills a long context, and a
child that computes quietly sends nothing either. Set `PYTHONUNBUFFERED=1` so a
Python script prints as it runs instead of when its buffer fills.

## Why the starter files carry no `idle_timeout`

`subzero init <model>` writes a `general` and a `fallback` entry with `max_turns` and
`max_tokens` and no `idle_timeout`. Those two agents must run on any model, and a
short idle limit would kill a model that is only prefilling or compiling. An
archetype is written for a role whose author knows what it runs, so the presets
above do carry one. The starter `general` has the builder's 140 turns and 40M
tokens, and the starter `fallback` has the explorer's 50 turns and 20M tokens.
