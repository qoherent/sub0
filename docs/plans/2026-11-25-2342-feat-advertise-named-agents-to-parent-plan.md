---
title: Advertise Named Agents to the Parent - Plan
type: feat
date: 2026-11-25
topic: advertise-named-agents-to-parent
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Advertise Named Agents to the Parent - Plan

## Goal Capsule

- **Objective:** A parent model (Claude Code or pi) can pick the right named agent, and see which ones work in a worktree, from the delegate tool text it already reads, instead of guessing agent names.
- **Means:** One shared formatter turns the merged agent configuration into a bounded list that each parent appends to its delegate tool description (KTD1, KTD4).
- **Authority:** This plan's Product Contract, then decision 65 in `docs/decisions.md` (written by U1), then `design/*.sigil` (79-column prose), then the Planning Contract, then the code. This plan covers area D of the six additions requested for `pi-egg-memory`. Areas A and B are shipped and area C is not active scope (see How This Work Fits Together).
- **Product Contract preservation:** Restructured, no scope change: the two questions the brainstorm deferred to planning (the caps and the line format, and whether the parents share a formatter) are answered in KTD1 to KTD3 and removed from the Product Contract. R8 is added for the documentation changes the confirmed scope already named. R1 and the descriptions Key Decision were corrected after the document review: agents come from the project's agent file only, because the global file cannot define agents. R2 to R7 keep their meaning.
- **Execution profile:** A small code change across the agent configuration module, one new pure module, the Claude MCP server and the pi extension, led by the decision record and contracts. Tests use the existing parent test harnesses with real temporary agent files.
- **Stop conditions:** Stop and ask if the Claude description stops being rebuilt at each tool listing, or if the pi description cannot be refreshed in place without a new tool registration. Also stop if a settled decision proves infeasible in code.
- **Open blockers:** None.
- **Who finishes:** `ce-work` implements U1 to U5. A person runs the live checks in the Verification Contract on both parents.

---

## Product Contract

### Summary

Each parent's delegate tool description gains a list of the named agents the configuration defines. Each line gives the agent's name, a one-line description, and a worktree marker when the agent runs in its own worktree by default. The parent can then choose an agent by name from text it already reads.

### Problem Frame

Today a parent learns the model tiers from the delegate tool text but not the agent names. The Claude `delegate` tool says only "Name of an agent in .agents/subzero.yaml", and the pi `subagent` tool lists tier phrases only. A parent that does not already know an agent's name either omits the agent or guesses. A name the configuration does not hold runs the read-only fallback agent with a notice on the Result, so a wrong guess gives a weaker child instead of an error. Every agent except `general` and `fallback` already has a required description, so the text exists and is not shown.

### How This Work Fits Together

<!-- ce-section: work-relationships -->

This plan covers one area: telling the parent which named agents exist. The six additions requested for `pi-egg-memory` group into four areas, and the breakdown is the current understanding, not a committed roadmap.

- Area A, per-child git worktree isolation: shipped on the same branch, see `docs/plans/2026-11-25-1805-feat-per-child-git-worktree-isolation-plan.md`.
  - This plan shows the agent's `workspace: worktree` default that area A added.
- Area B, per-agent launch settings: shipped on the same branch, see `docs/plans/2026-11-25-1557-feat-per-agent-child-launch-settings-plan.md`.
- Area C, a priority queue or slot visibility and structured settle events: not yet planned.
  - Can proceed independently of this plan.

### Actors

- A1. The parent model (Claude Code or pi) that reads the tool text and chooses an agent.
- A2. The author of the agent file, who wrote each agent's description.

### Key Decisions

- **List in the existing tool description.** Both parents already rebuild that text from the agent file, so no new tool or hook is added. (session-settled: user-directed — chosen over a separate listing tool and over both: a listing tool moves the discovery problem one step, and two surfaces per parent cost more than they earn.) Governs R1, R3, R6.
- **List every described agent, with no opt-out key.** The description is already a required field, so it is text the author wrote to say what the agent is for. An agent that should not be offered is still callable by name. (session-settled: user-directed — chosen over an `advertise: false` key: no config key is asked for today and it would need validation, docs and tests.) Governs R1, R2.
- **Bound the always-loaded text.** The Claude `delegate` tool is always loaded, so each agent line costs context every turn; the list is capped and each description is cut to one short line. (session-settled: user-approved — proposed with the per-turn cost shown; chosen over listing everything in full.) Governs R4, R5.
- **Flatten descriptions to plain single-line text, with no stricter trust gate.** Descriptions come from the project's agent file (the global file cannot define agents) and now reach the parent's prompt; the author already wrote them as the agent's purpose. (session-settled: user-approved — proposed with the prompt-exposure tradeoff shown; chosen over escaping or an allow-list gate.) Governs R4, R8.

### Requirements

**What the parent sees**

- R1. The delegate tool description of each parent lists the agents the project's agent file defines, one line each in the order the file holds them: the agent's name, its description, and a worktree marker when the agent's default workspace is worktree.
- R2. `general` and `fallback` are never listed. When no other agent is defined, the text is the same as it is today.
- R3. The list appears on both parents: the Claude `delegate` tool and the pi `subagent` tool.
- R4. A listed description is reduced to a single line of plain text and cut to a bounded length before it is shown. An agent's tier, model, tools, skills and extensions are not listed.
- R5. The number of listed agents is capped. When the configuration defines more, the text ends with a line that gives how many are not shown and says any defined agent can still be passed by name.

**Freshness and failure**

- R6. The list reflects the agent file when the description is rebuilt: at every tool listing on Claude, and at session start and after an init write on pi, the same moments the tier text is rebuilt today.
- R7. When the agent file does not load, the description falls back to the text it has today with no list, and the failure does not stop the tool from being listed.

**Documentation**

- R8. The configuration docs say that both parents now see the listed agents and what the list shows and omits, that an agent's description reaches the parent's prompt (so a repository's agent file now writes into it), and they no longer say that Claude does not see agents or that `workspace` is an unsupported agent key.

### Acceptance Examples

- AE1. **Covers R1, R3.** The configuration defines `reviewer` ("Reviews a diff for bugs") and `builder` (workspace worktree, "Builds a prototype"). Both parents show a line for each, and the `builder` line carries the worktree marker.
- AE2. **Covers R4.** An agent's description holds a line break and runs to several hundred characters. The listed line is one line and is cut to the bound.
- AE3. **Covers R5.** The configuration defines more agents than the cap. The list shows the capped number and a final line says how many are not shown and that any agent can still be passed by name.
- AE4. **Covers R2, R7.** Only `general` and `fallback` are defined, or the agent file does not load. The tool description has no agent list and is otherwise the same as today.
- AE5. **Covers R6.** An agent is added to the agent file. The next Claude tool listing shows it; pi shows it from the next session or the next init write.
- AE6. **Covers R8.** A reader of the configuration docs learns that the parents see the agent list, which agents and fields it holds, that descriptions are shown to the parent model, and that `workspace` is a supported agent key.

### Success Criteria

- A parent can choose a defined agent by name from the delegate tool text alone, without prior knowledge of the agent file.
- The always-loaded Claude description stays bounded however many agents the configuration defines.

### Scope Boundaries

- A name the configuration does not hold still runs the read-only fallback agent with a notice; that behavior is unchanged.
- The Claude routing hook text and the tier lists are unchanged.
- No listing tool and no opt-out key (see Key Decisions).
- Deferred for later: refreshing the pi text when the agent file is hand-edited mid-session.

### Dependencies / Assumptions

- Builds on the `workspace` agent key from area A and the required agent description, both already in the agent file contract.
- Assumes the agent file author's descriptions are one or two sentences; the length bound exists for the ones that are not.

### Sources / Research

- `src/mcp/server.ts`: the Claude `delegate` description is rebuilt at every tool listing and holds the tier list only.
- `src/pi-parent/extension.ts`: the pi `subagent` description is rebuilt at session start and after an init write, and holds the tier phrases only.
- `src/config/agent-config.ts`: agent entries carry a required description (except `general` and `fallback`) and a `workspace`; `listAgentNames` already lists the names.
- `design/agent-config.sigil`: `general` and `fallback` are never "offered to a parent model for routing".
- `src/service/delegation-service.ts`: a name the configuration does not hold runs the fallback agent with a notice.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **One catalog read and one pure formatter, shared by both parents.** `src/config/agent-config.ts` gains a function that returns the listable agents of the loaded catalog, which holds only the project file's agents because the global file cannot define them (name, description, workspace; `general` and `fallback` left out), and a new `src/config/agent-list.ts` turns that list into the text. Both parents import them. This follows the existing rule that the tier word text lives in the agent configuration and not in a parent adapter. Governs R1, R2, R3. Chosen over formatting in each parent (the two texts would drift).
- KTD2. **Bounds: 10 agents, 100 characters of description, 40 of name.** Each value is flattened first: every run of whitespace and control characters becomes one space and the ends are trimmed. A value over its bound is cut at the bound and ends in `…`. At most 10 agents are listed in the catalog's own order, and when more exist a last line gives the number not shown. The worst case is about 1.8 KB (ten lines of up to 155 characters, plus the header, legend and tail) of always-loaded Claude text. Governs R4, R5. The caps were left to planning; a name must stay exact enough to pass back, so it is cut only when it is implausibly long.
- KTD3. **Line and legend shape.** A one-line header says the names are values for `agent`; each line reads `- <name>: <description>` with ` (worktree)` after the name for a worktree agent; one legend line says a `(worktree)` agent runs in its own git worktree unless the call sets `workspace`; the tail line reads `N more agents are defined and not shown; any defined agent can still be passed by name.` The legend appears only when a listed agent carries the marker. Tests pin the structure with patterns, not the whole string. Governs R1, R5.
- KTD4. **Each parent composes the list into its own existing text, and the list is independent of the tiers.** On Claude the delegate description is the base sentence, then the tier sentence when there are routable tiers, then the agent block when there are listable agents; each part is optional. On pi the agent block follows the tier phrases inside the same guarded build, so a load error returns the base text with neither. The Claude build reads the catalog a second time for the agents; the cost is one small file read per tool listing, and a hand edit between the two reads can make the parts disagree for one listing. Governs R6, R7. Chosen over changing `routableTiers` to return both (it would couple two unrelated lists).
- KTD5. **No filter by host or tier.** An agent whose tier resolves to an unsupported host is still listed, and a call that names it fails with the usual tier error. (session-settled: user-approved — proposed with the trade-off shown; chosen over hiding such agents: hiding needs a tier resolution per agent per listing for a rare configuration.) Governs R1.
- KTD6. **The `agent` input text points at the list.** On Claude the `agent` property description says the agents are listed in the description of the tool, as the `tier` one already does; the pi `agent` field gets the same short description. No behavior changes. Governs R1, R3.
- KTD7. **The decision is recorded as decision 65 before the code,** with its rejected alternatives, and the three affected contracts say it. Governs R1 to R8.

### High-Level Technical Design

The text a parent reads after the change, for a project that defines `reviewer` and a worktree agent `builder` (directional, not the exact wording):

```text
Delegate a task to a subzero agent running on another model. ... (today's text)
Tiers you can pass as tier: medium → local/qwen (host pi); ...
Agents you can pass as agent:
- reviewer: Reviews a diff for bugs
- builder (worktree): Builds a prototype
(worktree) runs in its own git worktree unless the call sets workspace.
```

```mermaid
flowchart LR
  A[project agent file] --> B[describedAgents: loaded catalog, minus general and fallback]
  B --> C[agentListText: flatten, cut, cap, legend, tail]
  C --> D[Claude: delegate description at every tool listing]
  C --> E[pi: subagent description at session start and after init]
  A -. load error, including a global file with agents .-> F[base text, no list]
```

### Assumptions

- The catalog's entry order follows the project file and is stable between loads of the same file, so the 10 listed agents do not reorder between listings.
- A description is one or two sentences in real files; the 100-character bound will cut some and the docs say so.
- The pi description refresh points (session start and after an init write) are the only ones; a hand edit mid-session appears next session. The brainstorm deferred that.

### Risks

- **Context growth on Claude.** The delegate tool is always loaded, so the list costs context every turn; KTD2's caps bound it (KTD2 gives the figure), and the tail line says when agents are hidden.
- **Prompt exposure.** Descriptions from a repository's agent file reach the parent's prompt. The agent file is already executable configuration (the docs' Limits section says so); R8 adds the sentence for descriptions, and KTD2's flattening removes line structure only.
- **Agents listed that cannot run** (KTD5). The failure is a clear tier error, and the case is rare.
- **Brittle text tests.** Wording tests that pin whole sentences break on any edit; KTD3 says tests pin the structure.

### Sequencing

U1 first, so the decision record and contracts lead the code. U2 next. U3 and U4 need U2 and are independent of each other. U5 is last.

---

## Implementation Units

### U1. Decision record and contracts

- **Goal:** Record the decision and update the contracts before any code, following the repo's order of authority.
- **Requirements:** R1 to R8 (contract text), KTD1 to KTD7.
- **Dependencies:** none.
- **Files:** `docs/decisions.md`, `design/agent-config.sigil`, `design/claude-mcp-server.sigil`, `design/pi-extension.sigil`.
- **Approach:**
  - Append decision 65 after decision 64: where the list lives, every described agent with no opt-out key, the bounds and flattening, and the no-filter rule, with each rejected alternative (a listing tool, both surfaces, an `advertise: false` key, escaping or a gate).
  - `design/agent-config.sigil`: add the *agent list* term (the listable agents of the merged configuration, leaving out general and fallback), its bounds and flattening, and the interface entry for the function that returns it; keep the sentence that general and fallback are never offered to a parent for routing.
  - `design/claude-mcp-server.sigil`: the tool-listing flow also lists each listable agent, independent of the routable tiers, and a failed load gives the static text with no list; add a case for a listing with agents.
  - `design/pi-extension.sigil`: the subagent description also lists the agents, at the same refresh points as the tier text.
  - Keep prose lines within 79 characters.
- **Patterns to follow:** decision 64's layout in `docs/decisions.md`; how `design/agent-config.sigil` already words the routable tier listing.
- **Test scenarios:** Test expectation: none -- documents and contracts. A `sigil-align` pass on the changed components follows the code (Verification Contract).
- **Verification:** Decision 65 and the three contracts say what the Product Contract says, with no contradiction in the changed files.

### U2. The agent list: catalog read and formatter

- **Goal:** One function returns the listable agents and one pure function renders them within the bounds.
- **Requirements:** R1, R2, R4, R5; KTD1, KTD2, KTD3.
- **Dependencies:** U1.
- **Files:** `src/config/agent-config.ts`, `src/config/agent-list.ts` (new), `test/config/agent-list.test.ts` (new), `test/config/agent-config.test.ts`.
- **Approach:**
  - Add an exported function next to `configuredTierNames` that loads the catalog through the existing `lookup` and returns the entries other than `general` and `fallback` as name, description and workspace, in catalog order. Do not wrap the load error: the callers' existing guards turn it into the static text.
  - `src/config/agent-list.ts` exports the bounds as named constants and a pure function from that list to the text block, or to an empty string for an empty list: flatten, cut, cap, marker, legend, tail.
  - The function does not read files or the environment.
- **Patterns to follow:** `configuredTierNames` and `routableTiers` for the catalog read; `src/config/tier-words.ts` for a small pure module beside the agent configuration.
- **Test scenarios:**
  - Covers AE1. Two agents, one with `workspace: worktree`: both lines appear in order and only the worktree one carries the marker and the legend.
  - Covers AE2. A description with a line break and tabs becomes one line; a 300-character description is cut at 100 characters and ends in `…`; a name over 40 characters is cut.
  - Covers AE3. Twelve agents list ten and end with a line that says two are not shown and that any agent can still be passed by name; exactly ten agents list ten with no tail line.
  - Covers AE4. A catalog with only `general` and `fallback`, and one whose entries are built-in, give an empty block.
  - A description made only of whitespace after flattening still produces a line with the name (the description is required by the load, so this guards a hand-built list).
  - A catalog whose project file also gets tiers from a global file lists only the project's agents.
  - A global file that holds an `agents` key fails the load (an existing rule), and the loader function raises the same load error, so the parents fall back to the static text (R7).
  - The loader function leaves out `general` and `fallback` even when the file defines `general` with a tier override.
- **Verification:** `npm test` passes the new and existing config tests, and the formatter has no import of a file or environment API.

### U3. Claude parent: the delegate description

- **Goal:** The Claude `delegate` tool lists the agents at every tool listing.
- **Requirements:** R1, R3, R6, R7; KTD4, KTD6.
- **Dependencies:** U2.
- **Files:** `src/mcp/server.ts`, `test/mcp/server.test.ts`.
- **Approach:**
  - In the description builder, read the listable agents and append the block after the tier sentence; each part is optional and a failure in either read returns the static description, as today.
  - Change the `agent` property description to say the listed agents are in the description of this tool.
  - Add the new text to nothing else: the `tasks`, `await`, `continue`, `cancel` and `discard` tools are unchanged.
- **Patterns to follow:** the existing description builder and its fallback in `src/mcp/server.ts`; the listing tests at the `AE2` global medium case.
- **Test scenarios:**
  - Covers AE1. With the tiered fixture plus a worktree `builder`, the delegate description lists `reviewer` and `builder` and the marker.
  - Covers AE4. A project with only the starter entries has a description with no agent block; a broken agent file lists the tools with the static description and no list.
  - Covers AE5. The agent file gains an agent between two `listTools` calls on one server, and the second description shows it.
  - Agents are listed when no tier is routable (a host with no driver), and tiers still list when there are no agents.
  - The `agent` property description mentions the tool description; `required` is still only `brief`.
- **Verification:** `npm test` passes the MCP server tests.

### U4. pi parent: the subagent description

- **Goal:** The pi `subagent` tool lists the agents at session start and after an init write.
- **Requirements:** R1, R3, R6, R7; KTD4, KTD6.
- **Dependencies:** U2.
- **Files:** `src/pi-parent/extension.ts`, `test/pi-parent/extension.test.ts`.
- **Approach:**
  - Extend the function that builds the subagent description so the agent block follows the tier phrases, inside the same guarded build; rename it to say it builds more than tiers.
  - Give the `agent` field a short description that points at the listed agents.
  - The two existing refresh points (session start and the init refresh callback) already call the builder, so no new refresh is added.
- **Patterns to follow:** the existing builder, `refreshTierText` and the `prepareLoadout` description tests.
- **Test scenarios:**
  - Covers AE1. The loadout description for the tiered fixture plus `builder` lists both agents and the marker after the tier phrases.
  - Covers AE4. A project with only the starter entries has no agent block; a switched-off project (`enabled: false`) keeps the base description.
  - Covers AE5. After an init write that adds an agent entry, the next loadout description lists it.
  - The existing assertions on the tier phrases still match.
- **Verification:** `npm test` passes the pi extension tests.

### U5. Documentation and changelog

- **Goal:** The docs say what ships and stop saying what is no longer true.
- **Requirements:** R8; KTD2.
- **Dependencies:** U3, U4.
- **Files:** `docs/configuration.md`, `docs/status.md`, `CHANGELOG.md`, `test/release/configuration-doc.test.ts`.
- **Approach:**
  - `docs/configuration.md`: change the `description` row (it is shown to the parent, cut to one line of at most 100 characters), replace the Limits item "Claude does not see your agents", add a short "What the parent sees" subsection under `agents` (the list, the marker, the cap and tail, what is omitted, when it refreshes on each parent, and that the text reaches the parent's prompt), and remove `workspace` from the unsupported agent fields list in "Not supported yet".
  - `docs/status.md`: add the agent list to the built entries.
  - `CHANGELOG.md`: one entry.
- **Patterns to follow:** the "Worktrees" section and the `extensions` row of `docs/configuration.md`; the configuration doc test's pins.
- **Test scenarios:**
  - The configuration doc test pins the new subsection's heading, the 10-agent and 100-character bounds, and the absence of the old "Claude does not see your agents" sentence and the `workspace` entry in the unsupported fields list.
- **Verification:** `npm test` passes the release tests, and a reader can learn what the parent sees from the docs alone.

---

## Verification Contract

| Check | Command or action | Applies to |
|---|---|---|
| Types | `npm run typecheck` | every unit |
| Tests | `npm test` | every unit |
| Build | `npm run build` | before the live checks |
| Contract alignment | `sigil-align` on `agent-config`, `claude-mcp-server` and `pi-extension` | after U5 |
| L1 | Live, Claude Code: with a project agent file that defines two agents (one `workspace: worktree`), open `/mcp` or ask Claude which agents it can delegate to; the delegate description shows both lines and the marker, and a delegate call naming one runs it | U3 |
| L2 | Live, pi parent: the same list in the subagent tool's description, and a `subagent` call naming an agent runs it | U4 |
| L3 | Live, both parents: a file with 12 agents shows 10 and the "2 more" line | U3, U4 |

L1 to L3 are live acceptance run by a person; they are not CI. L1 and L3 run on Claude Code and L2 on pi, with L3 repeated on pi.

## Definition of Done

- U1 to U5 are complete and `npm run typecheck`, `npm test` and `npm run build` pass.
- Every requirement R1 to R8 and acceptance example AE1 to AE6 is covered by a test or by a live check.
- Decision 65, the three contracts and the docs agree with the code, and `sigil-align` reports no drift on the changed components.
- Live checks L1 to L3 are done as the Verification Contract assigns them, or the ones not done are named in the hand-off.
- Abandoned-attempt code is removed from the diff.
