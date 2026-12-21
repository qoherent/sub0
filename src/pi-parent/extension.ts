// @sigil implements design/pi-extension.sigil PiExtension
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import { AWAIT_HEARTBEAT_DEFAULT, awaitCeiling, configuredTierNames, describedAgents, getAwaitSettings, requiresAgent, type AwaitSettings } from '../config/agent-config.js';
import { AGENT_PARAM_DESCRIPTION, agentListText, DEFAULT_AGENT_SENTENCE } from '../config/agent-list.js';
import { TIER_WORDS } from '../config/tier-words.js';
import { isTaskId } from '../core/ids.js';
import type { Result } from '../core/types.js';
import type { Kernel } from '../kernel/kernel.js';
import type { CollectReply, DelegationService, DiscardReply } from '../service/delegation-service.js';
import { parsePriority } from '../service/priority.js';
import { badTaskIdAt, cancelWarnings, cancellationDetails, describeContinueReply, describeDiscardReply, describeTaskReply, formatAttachInvocation, invalidTaskIdText, pendingOf, uniqueIds, unknownTaskIdText, withNotice } from '../service/status-text.js';
import { AUTHORING_SYNTAX, registerPiAuthoring } from './authoring.js';
import { INIT_SYNTAX, registerPiInit } from './init.js';
import { mapPiRequest } from './request.js';
import { decideHeartbeat, secondsToMs, taskStateOf } from './heartbeat.js';
import { formatDiscardBatch, formatInterval, formatTaskListing, heartbeatHeadline, parseStatusFilter, STATUS_VALUES, stillRunningClause } from './replies.js';
import { SETTLE_CHANNEL, settleEvent } from './settle-event.js';
import { sendCompletion, sendReloadReport, sendStopped } from './notices.js';
import { clashWarning, SessionWidget } from './ui.js';

const names = { collect: 'subzero_await', cancel: 'subzero_cancel', read: 'subzero_tasks' };
const TYPED_NOTE = 'note: you sent a message, so this call stopped waiting; the child keeps running and its result arrives as a completion notice';
const result = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], details: {}, ...(isError ? { isError: true } : {}) });
const describe = (reply: Parameters<typeof describeTaskReply>[0]) =>
  withNotice(describeTaskReply(reply, undefined, names), 'notice' in reply ? reply.notice : undefined);
const TASKS_DESCRIPTION = 'List this session\'s running and queued tasks with what each is doing now, and count the settled ones; or give task to inspect one task. Give status to choose the list: running (running and queued), settled, or all (newest first).';
const STATUS_DESCRIPTION = 'running: running and queued tasks. settled: tasks that have ended. all: every task, newest first. Omit it for running and queued tasks and a count of the settled ones. Not with task.';
/** The model-facing text of subzero_await, with the interval and the ceiling of the project's await settings. */
function awaitDescription(settings: AwaitSettings): string {
  const interval = formatInterval(settings.heartbeat);
  const ceiling = awaitCeiling(settings);
  const wait = ceiling > settings.heartbeat
    ? `after an interval of ${interval}, and up to ${formatInterval(ceiling)} while every running task is still active`
    : `after an interval of ${interval}`;
  return `Collect task results. wait_for "all" (the default) waits until every named task has a result; "any" returns at the first result and lists the other tasks by status line, and each of them reports by completion notice when it ends; call this tool again if you need their results before finishing the turn. A message the user types ends either wait and the children keep running. The wait also returns ${wait}, with the results that are ready and a status line for each task still running; that is routine, no task is stopped, and you may call this tool again to keep waiting.`;
}
const WAIT_FOR_DESCRIPTION = 'all (the default): wait until every named task has a result. any: return as soon as one named task has a result that was not collected before.';
const IDLE_ANY_NOTE = 'note: no named task can produce a new result (each one was collected, belongs to another process or was abandoned), so this call did not wait';
const hasResult = (reply: CollectReply) => reply.kind === 'result' || reply.kind === 'results';
/** The first line of an `any` reply: how many named tasks have a result, and what becomes of the rest. */
function anyHeadline(replies: CollectReply[]): string {
  const have = replies.filter(hasResult).length;
  const running = replies.filter((reply) => !hasResult(reply) && pendingOf(reply) !== undefined).length;
  const rest = replies.length - have - running;
  return `any: ${have} of ${replies.length} named tasks have a result`
    + (running > 0 ? `; ${stillRunningClause(running)}` : '')
    + (rest > 0 ? `; ${rest} cannot be waited on here (see their status lines)` : '');
}
const DISCARD_USAGE = 'Usage: /subzero discard <id> [--force]';
const USAGE = `Usage: /subzero [attach <id> | cancel [id] | discard <id> [--force] | ${INIT_SYNTAX} | ${AUTHORING_SYNTAX}]`;
const CONTINUE_HINT = 'When the user gives information that a running or finished task needs, subzero_continue sends that task a follow-up message, written self-contained like a brief.';
const PRIORITY_DESCRIPTION =
  'Where the task waits for a free slot of its model: high starts before normal, normal before low, equal priorities in the order queued. It never stops a running child. Defaults to normal.';
const META_DESCRIPTION =
  'Your own bookkeeping, up to 8 short text values such as {goal_id: "g7"}. It is echoed in the structured event on subzero:turn-settled for each turn of this task and is never shown to the child.';
const KEY_DESCRIPTION =
  'Names this task. While a task of this session with the same key is queued or running, a call with that key starts nothing and returns that task, whatever its other arguments; use a different key for a task that should run as well. 1 to 64 characters of letters, digits, _, ., - and :.';
const BASE_DESCRIPTION = `Delegate a task to a child agent. Await background tasks with subzero_await before using their results. ${CONTINUE_HINT}`;

/**
 * The `subagent` description: each tier phrase, configured or not, then the agents the project's agent file
 * defines. A file that does not load gives the base text alone, with neither.
 */
function subagentDescription(root: string): string {
  try {
    const tiers = configuredTierNames(root);
    const agents = agentListText(describedAgents(root), 'worktree');
    return [requiresAgent(root) ? BASE_DESCRIPTION : `${BASE_DESCRIPTION} ${DEFAULT_AGENT_SENTENCE}`,
      ...TIER_WORDS.map(({ tier, phrase }) => tiers.includes(tier)
        ? `${phrase} (${tier}): pass model: "${tier}".`
        : `${phrase} (${tier}): not configured, omit model.`),
      ...(agents === '' ? [] : [agents]),
    ].join('\n');
  } catch {
    return BASE_DESCRIPTION;
  }
}

export function registerPiExtension(pi: ExtensionAPI, createService: (ctx: ExtensionContext) => DelegationService, killRemaining: () => void = () => {}, ownFile = fileURLToPath(import.meta.url), kernel?: Kernel): void {
  let service: DelegationService | undefined;
  let sessionId = '';
  let projectRoot = '';
  let session = { closed: true };
  let stopping: Promise<Awaited<ReturnType<DelegationService['cancelSession']>>> | undefined;
  let widget: SessionWidget | undefined;
  let warning: string | undefined;
  let description = BASE_DESCRIPTION;
  let stopNotices: (() => void) | undefined;
  let stopSettle: (() => void) | undefined;
  /** The waited calls a message typed mid-turn may end, each by its own signal. */
  const waits = new Set<AbortController>();
  const startWait = (): { until: AbortSignal; done: () => void; ended: () => boolean } => {
    const controller = new AbortController();
    waits.add(controller);
    return { until: controller.signal, done: () => waits.delete(controller), ended: () => controller.signal.aborted };
  };
  /** The subzero_await calls running now, by task id: a turn one of them returns needs no notice. */
  const awaiting = new Map<string, Set<Promise<void>>>();
  /** Once every subzero_await of the task has returned, true when one of them delivered the turn. */
  const deliveredByAwait = async (svc: DelegationService, taskId: string, turn: number): Promise<boolean> => {
    await Promise.all([...(awaiting.get(taskId) ?? [])]);
    return svc.store.isCollected(taskId, turn);
  };
  /** Send the completion notice of one turn once it settles, unless it was cancelled, collected, or the session closed. */
  const notified = new Set<string>();
  const notifyWhenSettled = (svc: DelegationService, taskId: string, turn: number, parentSessionId: string): void => {
    // A turn reports once, whichever call ended its wait or started it in the background.
    if (notified.has(`${taskId}:${turn}`)) return;
    notified.add(`${taskId}:${turn}`);
    const activeSession = session;
    const done = svc.resultOfTurn(taskId, turn);
    if (done === undefined) return;
    void done.then(async (settled) => {
      if (settled.status === 'cancelled' || activeSession.closed) return;
      if (await deliveredByAwait(svc, taskId, turn)) return;
      const notice = await svc.notice(taskId, settled.status, parentSessionId, names.collect, turn);
      if (!activeSession.closed) sendCompletion(pi, notice);
    }).catch(() => {});
  };
  const loadAwaitSettings = (): AwaitSettings => {
    try { return getAwaitSettings(projectRoot); }
    catch { return { heartbeat: AWAIT_HEARTBEAT_DEFAULT }; }
  };
  /** The heartbeat and the ceiling of a subzero_await in whole milliseconds, read for each call; the defaults when the agent file does not load. */
  const awaitTiming = (): { heartbeatMs: number; ceilingMs: number } => {
    const settings = loadAwaitSettings();
    return { heartbeatMs: secondsToMs(settings.heartbeat), ceilingMs: secondsToMs(awaitCeiling(settings)) };
  };
  const getService = () => {
    if (!service) throw new Error('subzero session has not started');
    return service;
  };
  /**
   * Fail with an error that names where the problem is, and never repeats the value, when a task id is malformed or no
   * task has it. It runs before a tool waits, sends or changes anything. `ids` is one id under `name`, or a list whose
   * positions are `name[i]`.
   */
  const checkTaskIds = async (svc: DelegationService, name: string, ids: readonly unknown[], single = false): Promise<void> => {
    const where = (index: number) => (single ? name : `${name}[${index}]`);
    const bad = badTaskIdAt(name, ids);
    if (bad !== undefined) throw new Error(invalidTaskIdText(single ? name : bad, await svc.sessionTaskIds(sessionId)));
    const first = (await svc.missing(uniqueIds(ids as string[])))[0];
    if (first !== undefined) throw new Error(unknownTaskIdText(where(ids.indexOf(first)), await svc.sessionTaskIds(sessionId)));
  };
  const respond = async (fn: () => Promise<string>) => {
    try { return result(await fn()); }
    catch (err) { return result((err as Error).message, true); }
  };
  const stopSession = (svc: DelegationService, ctx: ExtensionContext, quiet = false): Promise<Awaited<ReturnType<DelegationService['cancelSession']>>> => {
    if (stopping) return stopping;
    const activeSession = session;
    stopping = (async () => {
      const cancelled = await svc.cancelSession(sessionId);
      if (cancelled.count && !activeSession.closed) {
        // The parent model gets one stop notice for each stopped task on its next turn, unless its own cancel call made the stop.
        if (!quiet) for (const taskId of cancelled.taskIds) sendStopped(pi, await svc.notice(taskId, 'cancelled', sessionId, names.collect));
        if (ctx.hasUI) ctx.ui.notify(`${cancelled.count} subzero tasks cancelled${cancelWarnings(cancelled.warnings)}`);
      }
      return cancelled;
    })().finally(() => { stopping = undefined; });
    return stopping;
  };
  pi.on('session_start', async (event, ctx) => {
    stopNotices?.();
    stopSettle?.();
    service = createService(ctx);
    sessionId = ctx.sessionManager.getSessionId();
    projectRoot = ctx.cwd;
    session = { closed: false };
    const activeSession = session;
    widget = new SessionWidget(service, sessionId, ctx);
    description = BASE_DESCRIPTION;
    await service.start();
    // A turn that held messages opened reports here, since no call waits for it.
    const svc = service;
    stopNotices = svc.onNotice((notice) => {
      if (notice.phase !== 'settled' || notice.parentSessionId !== sessionId || notice.result.status === 'cancelled' || activeSession.closed) return;
      void (async () => {
        if (await deliveredByAwait(svc, notice.taskId, notice.turn)) return;
        const text = await svc.notice(notice.taskId, notice.result.status, sessionId, names.collect, notice.turn);
        if (!activeSession.closed) sendCompletion(pi, text);
      })().catch(() => {});
    });
    // Every ended turn of this session's tasks is published as a structured event, next to the notices.
    const ownSession = sessionId;
    stopSettle = svc.onSettle((report) => {
      if (report.parentSessionId !== ownSession || activeSession.closed) return;
      try {
        pi.events.emit(SETTLE_CHANNEL, settleEvent(report));
      } catch { /* A failing subscriber must not break the session. */ }
    });
    if (event?.reason === 'reload' || event?.reason === 'resume') {
      try {
        const report = await svc.reloadReport(sessionId);
        if (report !== undefined) sendReloadReport(pi, report);
      } catch { /* A report that cannot be built must not stop the session from starting. */ }
    }
    description = subagentDescription(ctx.cwd);
    pi.setActiveTools(pi.getActiveTools());
    warning = clashWarning(pi, ownFile);
    if (warning) {
      if (ctx.hasUI) ctx.ui.notify(warning, 'warning');
      else process.stderr.write(`subzero: ${warning}\n`);
    }
  });
  pi.on('session_shutdown', async (_event, ctx) => {
    const svc = service;
    if (!svc) return;
    session.closed = true;
    widget?.close();
    const live = await svc.listLiveSession(sessionId);
    const settled = new Map<string, Result>();
    for (const { taskId, turn } of live) {
      const currentTurn = turn ?? svc.runningTurn(taskId) ?? 1;
      void svc.resultOfTurn(taskId, currentTurn)?.then((result) => { settled.set(taskId, result); }).catch(() => {});
    }
    stopNotices?.();
    stopNotices = undefined;
    stopSettle?.();
    stopSettle = undefined;
    // The session ends here, so each stopped turn is recorded as stopped by a session end.
    void svc.cancelSession(sessionId, 'session_end');
    if (!(await svc.shutdown())) killRemaining();
    const warnings = live.flatMap(({ taskId, turn }) => {
      const saved = svc.store.readResult(taskId);
      const result = settled.get(taskId) ?? (saved !== null && (saved.turn ?? 1) === (turn ?? 1) ? saved : null);
      return result === null ? [] : cancellationDetails(result).map((message) => ({ taskId, message }));
    });
    service = undefined;
    if (live.length && ctx.hasUI) ctx.ui.notify(`${live.length} subzero tasks cancelled${cancelWarnings(warnings)}`);
    else if (!ctx.hasUI && warnings.length) process.stderr.write(`subzero: cancellation warnings${cancelWarnings(warnings)}\n`);
  });
  // A message typed while the parent is blocked in a wait ends that wait, cancelling nothing.
  pi.on('input', (event) => {
    if (event.streamingBehavior === 'steer') for (const controller of waits) controller.abort();
    return { action: 'continue' as const };
  });
  pi.on('agent_settled', async (event, ctx) => {
    if (!event.aborted || !service) return;
    await stopSession(service, ctx);
  });
  pi.registerTool({
    name: 'subagent', label: 'Subagent', description,
    executionMode: 'parallel',
    prepareLoadout: () => ({ descriptions: { subagent: description } }),
    parameters: Type.Object({
      task: Type.String({ description: 'A self-contained brief: the child cannot see this conversation.' }),
      agent: Type.Optional(Type.String({ description: AGENT_PARAM_DESCRIPTION })),
      model: Type.Optional(Type.String({ description: 'A configured model tier, such as medium; the tiers are listed in the tool description.' })),
      async: Type.Optional(Type.Boolean({ description: 'Run in the background by default; set false to wait for the result. Print and JSON modes always wait.' })),
      files: Type.Optional(Type.Array(Type.String(), { description: 'Paths the child should read.' })),
      expected_output: Type.Optional(Type.String({ description: 'What the result should contain.' })),
      worktree: Type.Optional(Type.Boolean({ description: 'Override the agent workspace: true uses a git worktree starting at the project root HEAD without uncommitted changes; false uses the shared project root. Omit to use the agent setting.' })),
      base: Type.Optional(Type.String({ description: 'Start the worktree from an earlier task (its task id) or from any git ref or commit, instead of the project root HEAD, so a fresh child sees that work without a merge. Implies a worktree. A task that is still running, or whose work was not fully recorded, is refused.' })),
      isolation: Type.Optional(Type.String()), context: Type.Optional(Type.String()),
      priority: Type.Optional(Type.String({ description: PRIORITY_DESCRIPTION })),
      meta: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: META_DESCRIPTION })),
      key: Type.Optional(Type.String({ description: KEY_DESCRIPTION })),
      action: Type.Optional(Type.String()), workflow: Type.Optional(Type.Unknown()),
    }),
    async execute(_id, args, signal, _update, ctx) {
      return respond(async () => {
        const svc = getService();
        const mapped = mapPiRequest(args, () => configuredTierNames(projectRoot), sessionId);
        if ('error' in mapped) throw new Error(mapped.error);
        const forced = ctx.mode === 'print' || ctx.mode === 'json';
        const wait = forced || args.async === false;
        const activeSession = session;
        const activeWidget = widget;
        const abort = () => void stopSession(svc, ctx);
        if (wait && signal) {
          if (signal.aborted) throw new Error('task was stopped; no action is needed');
          signal.addEventListener('abort', abort, { once: true });
        }
        const typing = wait && !forced ? startWait() : undefined;
        const response = svc.delegate(mapped.delegation, {
          wait,
          ...(wait && signal ? { signal } : {}),
          ...(typing ? { until: typing.until } : {}),
          ...(forced ? { followOn: true } : {}),
          onState: (state) => {
            void activeWidget?.refresh();
            if (wait) return;
            if (state !== 'Settled' && state !== 'Failed' && state !== 'Cancelled') return;
            queueMicrotask(() => void (async () => {
              const dispatched = await response;
              const id = dispatched.kind === 'result' ? dispatched.result.taskId : dispatched.taskId;
              if (dispatched.kind === 'result' || activeSession.closed) return;
              notifyWhenSettled(svc, id, 1, mapped.delegation.parentSessionId!);
            })().catch(() => {}));
          },
        });
        const reply = await response.finally(() => { signal?.removeEventListener('abort', abort); typing?.done(); });
        let text = describe(reply);
        if (typing?.ended() && reply.kind !== 'result') {
          text += `\n${TYPED_NOTE}`;
          notifyWhenSettled(svc, reply.taskId, svc.runningTurn(reply.taskId) ?? 1, mapped.delegation.parentSessionId!);
        }
        if (mapped.notice) text = withNotice(text, mapped.notice);
        if (forced && args.async === true) text += '\nnotice: this mode waits for the result.';
        return text;
      });
    },
  });
  pi.registerTool({
    name: 'subzero_await', label: 'Await subzero tasks',
    description: awaitDescription({ heartbeat: AWAIT_HEARTBEAT_DEFAULT }),
    // The figures are the project's own, read when the tools are declared to the model.
    prepareLoadout: () => ({ descriptions: { subzero_await: awaitDescription(loadAwaitSettings()) } }),
    parameters: Type.Object({
      tasks: Type.Array(Type.String()),
      wait_for: Type.Optional(Type.String({ enum: ['all', 'any'], description: WAIT_FOR_DESCRIPTION })),
    }),
    async execute(_id, args, signal, _update, ctx) {
      return respond(async () => {
        if (args.wait_for !== undefined && args.wait_for !== 'all' && args.wait_for !== 'any') throw new Error('wait_for must be "all" or "any"');
        if (args.tasks.length === 0) throw new Error('await needs at least one task id');
        const svc = getService();
        await checkTaskIds(svc, 'tasks', args.tasks);
        const ids = uniqueIds(args.tasks);
        const any = args.wait_for === 'any';
        const abort = () => void stopSession(svc, ctx);
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
        const typing = startWait();
        // The heartbeat ends the wait through the same signal path as a typed message, and cancels nothing. When an interval
        // ends it checks the tasks without marking any result collected, and either aborts `beat` or arms the next interval.
        const beat = new AbortController();
        const { heartbeatMs, ceilingMs } = awaitTiming();
        let waitedMs = 0;
        let ended = false;
        let timer: NodeJS.Timeout | undefined;
        const check = async (delayMs: number): Promise<void> => {
          if (ended) return;
          waitedMs += delayMs;
          try {
            if (waitedMs < ceilingMs) {
              const peeks = await Promise.all(ids.map((id) => svc.collect(id, { onlyNew: true, mark: false })));
              if (ended) return;
              const decision = decideHeartbeat({ waitedMs, heartbeatMs, ceilingMs, nowMs: Date.now(), tasks: peeks.map(taskStateOf) });
              if (decision.kind === 'defer') { arm(decision.delayMs); return; }
            }
          } catch {
            // A check that cannot be made returns the snapshot.
            if (ended) return;
          }
          beat.abort();
        };
        const arm = (delayMs: number) => { timer = setTimeout(() => void check(delayMs), delayMs); };
        arm(heartbeatMs);
        let returned!: () => void;
        const call = new Promise<void>((resolve) => (returned = resolve));
        for (const id of ids) awaiting.set(id, (awaiting.get(id) ?? new Set()).add(call));
        try {
          let replies: CollectReply[];
          let idle = false;
          const until = AbortSignal.any([typing.until, beat.signal]);
          if (any) ({ replies, idle } = await svc.waitAny(ids, { until }));
          else replies = await Promise.all(ids.map((id) => svc.waitFor(id, undefined, { until })));
          const unfinished = replies.filter((reply) => pendingOf(reply) !== undefined).length;
          // A heartbeat: the timer fired, no message was typed and a named task is unfinished. An any wait that has a result is not one.
          const heartbeat = beat.signal.aborted && !typing.ended() && unfinished > 0 && !(any && (idle || replies.some(hasResult)));
          let text = replies.map(describe).join('\n\n');
          if (heartbeat) text = `${heartbeatHeadline({ seconds: waitedMs / 1000, results: replies.filter(hasResult).length, running: unfinished })}\n\n${text}`;
          else if (any) text = `${idle ? IDLE_ANY_NOTE : anyHeadline(replies)}\n\n${text}`;
          if (typing.ended()) text += `\n\n${TYPED_NOTE}`;
          // A task that is still running reports by completion notice: after a typed message, a heartbeat, and an any wait that returned early.
          if (typing.ended() || heartbeat || (any && !idle)) {
            for (const reply of replies) {
              const pending = pendingOf(reply);
              if (pending !== undefined) {
                const turn = svc.runningTurn(pending.taskId);
                if (turn !== undefined) notifyWhenSettled(svc, pending.taskId, turn, sessionId);
              }
            }
          }
          return text;
        } finally {
          ended = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          typing.done();
          for (const id of ids) {
            const calls = awaiting.get(id);
            calls?.delete(call);
            if (calls?.size === 0) awaiting.delete(id);
          }
          returned();
        }
      });
    },
  });
  pi.registerTool({
    name: 'subzero_continue', label: 'Continue a subzero task',
    description:
      'Send a follow-up message to a task of this session. A running child is steered, one that has not started holds the message, and a finished child starts a new turn in the same session. Write the message self-contained: the child sees nothing else.',
    parameters: Type.Object({
      task: Type.String(), message: Type.String(), async: Type.Optional(Type.Boolean()),
      priority: Type.Optional(Type.String({ description: PRIORITY_DESCRIPTION })),
    }),
    async execute(_id, args, signal, _update, ctx) {
      return respond(async () => {
        const svc = getService();
        await checkTaskIds(svc, 'task', [args.task], true);
        const priority = parsePriority(args.priority);
        if ('error' in priority) throw new Error(priority.error);
        const forced = ctx.mode === 'print' || ctx.mode === 'json';
        const wait = forced || args.async === false;
        const abort = () => void stopSession(svc, ctx);
        if (wait && signal) {
          if (signal.aborted) throw new Error('task was stopped; no action is needed');
          signal.addEventListener('abort', abort, { once: true });
        }
        const typing = wait && !forced ? startWait() : undefined;
        try {
          const reply = await svc.continue(
            { taskId: args.task, message: args.message, ...(args.priority !== undefined ? { priority: priority.priority } : {}), parentSessionId: sessionId },
            { wait, ...(typing ? { until: typing.until } : {}), ...(forced ? { followOn: true } : {}), onState: () => void widget?.refresh() },
          );
          let text = describeContinueReply(reply, names);
          if (reply.kind === 'new_turn' && reply.status.kind !== 'result') {
            if (typing?.ended()) text += `\n${TYPED_NOTE}`;
            // A new turn nobody waits for reports by completion notice.
            notifyWhenSettled(svc, args.task, reply.turn, sessionId);
          }
          if (reply.kind === 'new_turn' && forced && args.async === true) text += '\nnotice: this mode waits for the result.';
          return text;
        } finally {
          signal?.removeEventListener('abort', abort);
          typing?.done();
        }
      });
    },
  });
  pi.registerTool({
    name: 'subzero_tasks', label: 'Subzero tasks', description: TASKS_DESCRIPTION,
    parameters: Type.Object({
      task: Type.Optional(Type.String()),
      status: Type.Optional(Type.String({ enum: [...STATUS_VALUES], description: STATUS_DESCRIPTION })),
    }),
    async execute(_id, args) {
      return respond(async () => {
        // Both checks come before anything is read.
        if (args.task && args.status !== undefined) throw new Error('give a task id or a status, not both');
        const parsed = parseStatusFilter(args.status);
        if ('error' in parsed) throw new Error(parsed.error);
        if (args.task) {
          const svc = getService();
          await checkTaskIds(svc, 'task', [args.task], true);
          return describe(await svc.collect(args.task));
        }
        return formatTaskListing(await getService().list(sessionId), parsed.filter);
      });
    },
  });
  pi.registerTool({
    name: 'subzero_cancel', label: 'Cancel subzero tasks', description: 'Cancel one task or omit task to cancel all tasks in this session.',
    // Keep an explicit null visible to execute; Pi coerces null for optional string fields to omission.
    parameters: Type.Object({
      task: Type.Optional(Type.Union([Type.String(), Type.Null()], { description: 'The task ID. Omit this field to cancel the session. An explicit null is invalid.' })),
    }, { additionalProperties: false }),
    async execute(_id, args, _signal, _update, ctx) {
      return respond(async () => {
        const svc = getService();
        if (args.task === undefined) {
          // The coordinator asked for this stop, and its result reaches it in this tool result: no stopped notice.
          const cancelled = await stopSession(svc, ctx, true);
          return `${cancelled.count} tasks cancelled${cancelWarnings(cancelled.warnings)}`;
        }
        if (typeof args.task !== 'string' || !isTaskId(args.task)) throw new Error(invalidTaskIdText('task'));
        return describe(await svc.cancel(args.task));
      });
    },
  });
  pi.registerTool({
    name: 'subzero_discard', label: 'Discard a subzero worktree',
    description: 'Remove the worktree and branch of a finished worktree task of this session. Give one task id, or a list of ids to clean up several in one call: each id is checked and reported on its own line, and a refusal of one does not stop the others. It refuses a running task, a branch whose commits the HEAD of the project root does not reach (a squash or rebase merge is not seen as merged) and a worktree with uncommitted changes, unless force is true; force applies to every id of the call. Force loses those commits and changes for good.',
    parameters: Type.Object({ task: Type.Union([Type.String(), Type.Array(Type.String())]), force: Type.Optional(Type.Boolean()) }),
    async execute(_id, args) {
      return respond(async () => {
        const svc = getService();
        const list = Array.isArray(args.task);
        const asked = (list ? args.task : [args.task]) as string[];
        if (asked.length === 0) throw new Error('discard needs at least one task id');
        await checkTaskIds(svc, 'task', asked, !list);
        const discard = (taskId: string) => svc.discard({ taskId, ...(args.force === true ? { force: true } : {}), parentSessionId: sessionId });
        if (!list) {
          const reply = await discard(asked[0]!);
          if (reply.kind === 'refused') throw new Error(describeDiscardReply(reply));
          return describeDiscardReply(reply);
        }
        // One after another: every discard takes git locks in the project root. A refusal or a failure is a line, not the end.
        const replies: DiscardReply[] = [];
        for (const taskId of uniqueIds(asked)) {
          try { replies.push(await discard(taskId)); }
          catch (err) { replies.push({ kind: 'refused', taskId, reason: (err as Error).message }); }
        }
        const text = formatDiscardBatch(replies);
        if (replies.every((reply) => reply.kind === 'refused')) throw new Error(text);
        return text;
      });
    },
  });
  // Guided init and its quick path; the tier text is rebuilt after a write, so new tiers show at once.
  const init = kernel && registerPiInit(pi, {
    kernel,
    projectRoot: async () => {
      const svc = getService();
      await svc.start();
      return svc.projectRoot ?? projectRoot;
    },
    refreshTierText: () => {
      description = subagentDescription(projectRoot);
      pi.setActiveTools(pi.getActiveTools());
    },
  });
  // The authoring command registers no tool: the agent writes the files with pi's own tools.
  const authoring = kernel && registerPiAuthoring(pi, {
    kernel,
    ownFile,
    projectRoot: async () => {
      const svc = getService();
      await svc.start();
      return svc.projectRoot ?? projectRoot;
    },
    refreshAgentText: () => {
      const next = subagentDescription(projectRoot);
      if (next === description) return;
      description = next;
      pi.setActiveTools(pi.getActiveTools());
    },
  });
  pi.registerCommand('subzero', {
    description: 'List or cancel subzero tasks for this session, set subzero up with init, or write a new agent with new-agent.',
    async handler(args, ctx) {
      const words = args.trim().split(/\s+/);
      const [first, ...rest] = words;
      if (first === 'init') {
        if (!init) { ctx.ui.notify('subzero init is not available in this session'); return; }
        await init.command(rest, ctx);
        return;
      }
      if (first === 'new-agent') {
        if (!authoring) { ctx.ui.notify('subzero new-agent is not available in this session'); return; }
        await authoring.command(rest.join(' '), ctx);
        return;
      }
      if (first === 'discard') {
        const [, id, ...flags] = words;
        if (!id || flags.some((flag) => flag !== '--force')) { ctx.ui.notify(DISCARD_USAGE); return; }
        const reply = await getService().discard({ taskId: id, ...(flags.length ? { force: true } : {}), parentSessionId: sessionId });
        ctx.ui.notify(describeDiscardReply(reply));
        return;
      }
      const [action, id, ...extra] = words;
      if (extra.length) { ctx.ui.notify(USAGE); return; }
      if (action === 'attach') {
        if (!id) { ctx.ui.notify('Usage: /subzero attach <id>'); return; }
        const attach = await getService().attachCommand(id);
        ctx.ui.notify(attach.kind === 'command' ? formatAttachInvocation(attach) : attach.message);
        return;
      }
      if (action === 'cancel' && id) {
        const svc = getService();
        const live = (await svc.listLiveSession(sessionId)).some((task) => task.taskId === id);
        if (!live) { ctx.ui.notify(`task ${id} not found among this session's running tasks`); return; }
        const reply = await svc.cancel(id);
        if (reply.kind === 'result' && reply.result.status === 'cancelled') {
          sendStopped(pi, await svc.notice(id, 'cancelled', sessionId, names.collect));
          ctx.ui.notify(`1 subzero task cancelled${cancelWarnings(cancellationDetails(reply.result).map((message) => ({ taskId: id, message })))}`);
        } else ctx.ui.notify(describe(reply));
        return;
      }
      if (action === 'cancel') {
        const svc = getService();
        const count = (await svc.listLiveSession(sessionId)).length;
        const cancelled = await stopSession(svc, ctx);
        if (ctx.hasUI && count === 0) ctx.ui.notify('0 subzero tasks cancelled');
        if (!ctx.hasUI) process.stderr.write(`subzero: ${count} tasks cancelled${cancelWarnings(cancelled.warnings)}\n`);
        return;
      }
      if (action) { ctx.ui.notify(USAGE); return; }
      const tasks = await getService().list(sessionId);
      const listing = formatTaskListing(tasks, 'all');
      ctx.ui.notify(warning ? `${listing}\n${warning}` : listing);
    },
  });
}
