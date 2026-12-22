---
name: subzero
description: Delegate background tasks to isolated child agents via Subzero MCP tools (delegate, tasks, await, continue, cancel, discard).
---

# Subzero Delegation Skill

Use the Subzero MCP tools to offload bounded work to child agents running on configured hosts and models in `.agents/subzero.yaml` (or `~/.agents/subzero.yaml`).

## Tools

- `delegate`: Start a child task in the background (returns the task ID) or pass `wait: true` to block for its reply.
  - Pass `agent` (or `tier`), a self-contained `brief`, optional `files`, `expected_output`, `workspace` (`shared` | `worktree`), `base`, `priority` (`low` | `normal` | `high`), `key` (active-task dedup), and `meta` (up to 8 short text values echoed in `.agents/subzero/settles.jsonl`).
- `tasks`: Inspect one task by `task`, or list tasks filtered by `status` (`running` | `settled` | `all`).
- `await`: Collect results for one or more task IDs with `wait_for: "all"` (default) or `wait_for: "any"`. When `timeout_s` is omitted, waits use the project's activity-aware heartbeat interval.
- `continue`: Send a self-contained follow-up message to a task (steers running, holds queued, or resumes finished).
- `cancel`: Stop one task by `task`, or omit `task` to cancel all tasks of this session.
- `discard`: Remove the git worktree and branch of one finished task (`task`) or a batch (`tasks`). Pass `force: true` only when intentionally dropping unmerged commits or uncommitted changes.

## Workflow

1. Delegate independent tasks in parallel (using `workspace: "worktree"` for writers).
2. Track progress with `tasks` or wait for completion with `await`.
3. Steer or follow up with `continue` instead of spawning duplicate work.
4. Discard finished worktree branches with `discard` once merged or abandoned.
