# Subzero Delegation Rules

When delegating work through Subzero MCP tools (`delegate`, `tasks`, `await`, `continue`, `cancel`, `discard`) — invoked via `call_mcp_tool` on server `subzero_subzero` when Antigravity loads plugin MCP tools lazily:

- Write self-contained briefs: state the goal, relevant file paths, constraints, and expected output. The child cannot see this conversation.
- Use `workspace: "worktree"` for parallel writers or isolated edits so workers do not overwrite each other. Use `base` to stack on an earlier task or git ref.
- Pick a named agent configured in `.agents/subzero.yaml` (or `~/.agents/subzero.yaml`) when one matches the role.
- Use `priority` (`high`, `normal`, `low`) to order queued work without interrupting running children.
- Use `key` when a task should be deduplicated while queued or running, and `meta` (up to 8 short text values) to attach bookkeeping echoed in `.agents/subzero/settles.jsonl`.
- Call `await` (with `wait_for: "all"` or `"any"`) to collect results from background tasks. Use `continue` to steer running tasks or start follow-up turns on completed tasks.
