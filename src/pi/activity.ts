// @sigil implements design/pi-driver.sigil PiDriver (live capture)
//
// What one running child run has been doing, kept as plain fields so that noting an event costs a write and
// nothing else: the time of the last event, the tools that are open, the count of model rounds, and the latest
// tokens and context use. The driver feeds it every pi event and reads it back for the live status and for the
// message of a limit trip. It owns no timer and does no I/O, and takes its clock from the caller.
import type { LiveStatus, Measure } from '../core/types.js';

/** The part of a pi event this tracker reads. */
export interface ActivityEvent {
  type: string;
  toolCallId?: unknown;
  toolName?: unknown;
}

export class RunActivity {
  private lastEventMs: number;
  private readonly open = new Map<string, { tool: string; startedMs: number }>();
  private finishedTool: string | undefined;
  private rounds = 0;
  private tokenMeasure: Measure = { unavailable: 'pi has not reported tokens yet' };
  private contextMeasure: Measure = { unavailable: 'pi has not reported context use yet' };

  constructor(private readonly now: () => number = Date.now) {
    this.lastEventMs = now();
  }

  /**
   * Note one pi event. A response to a command of the driver is not activity of the child, so it never moves the
   * clock. An event of any other type does, including one the driver does not recognize. Returns the count of
   * model rounds after this event.
   */
  onEvent(event: ActivityEvent): number {
    if (event.type === 'response') return this.rounds;
    this.lastEventMs = this.now();
    switch (event.type) {
      case 'turn_start':
        this.rounds += 1;
        break;
      case 'tool_execution_start':
        if (typeof event.toolCallId === 'string') this.open.set(event.toolCallId, { tool: String(event.toolName), startedMs: this.lastEventMs });
        break;
      case 'tool_execution_end': {
        // An end for a call that never started is ignored.
        const call = typeof event.toolCallId === 'string' ? this.open.get(event.toolCallId) : undefined;
        if (call !== undefined && typeof event.toolCallId === 'string') {
          this.open.delete(event.toolCallId);
          this.finishedTool = call.tool;
        }
        break;
      }
    }
    return this.rounds;
  }

  get piTurns(): number {
    return this.rounds;
  }

  get lastEventAt(): number {
    return this.lastEventMs;
  }

  get tokens(): Measure {
    return this.tokenMeasure;
  }

  get contextPercent(): Measure {
    return this.contextMeasure;
  }

  setTokens(tokens: Measure): void {
    this.tokenMeasure = tokens;
  }

  setContextPercent(percent: Measure): void {
    this.contextMeasure = percent;
  }

  /** The earliest-started tool that is still open. */
  activeTool(): { tool: string; startedMs: number } | undefined {
    let earliest: { tool: string; startedMs: number } | undefined;
    for (const call of this.open.values()) if (earliest === undefined || call.startedMs < earliest.startedMs) earliest = call;
    return earliest;
  }

  /** The tool a message names: the earliest-started open one, else the last one that ended. */
  lastActiveTool(): string | undefined {
    return this.activeTool()?.tool ?? this.finishedTool;
  }

  /** The tool a message names, with a note when it is still open. */
  describeLastTool(): string {
    const open = this.activeTool();
    if (open !== undefined) return `${open.tool} (still running)`;
    return this.finishedTool ?? 'none';
  }

  status(): LiveStatus {
    const active = this.activeTool();
    return {
      piTurns: this.rounds,
      ...(active !== undefined ? { activeTool: { tool: active.tool, startedAt: new Date(active.startedMs).toISOString() } } : {}),
      lastEventAt: new Date(this.lastEventMs).toISOString(),
      tokens: this.tokenMeasure,
      contextPercent: this.contextMeasure,
      updatedAt: new Date(this.now()).toISOString(),
    };
  }
}
