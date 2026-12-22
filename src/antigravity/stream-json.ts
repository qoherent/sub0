// @sigil implements design/antigravity-driver.sigil AntigravityDriver (stream-json parser)
//
// Parses NDJSON events from `agy --output-format stream-json`:
//   {"event":"init","conversation_id":"...","init":{...}}
//   {"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"..."}}
//   {"event":"result","result":{"conversation_id":"...","status":"SUCCESS","response":"...","usage":{...}}}
import { unavailableUsage, type DomainEvent, type SessionUsage } from '../core/types.js';

export interface AgyUsage {
  input_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  cache_read_tokens?: number;
  total_tokens?: number;
}

export interface AgyParsedSummary {
  conversationId: string | undefined;
  status: string | undefined;
  response: string | null;
  errorMessage: string | undefined;
  usage: SessionUsage;
  turns: number | undefined;
}

function toSessionUsage(raw: AgyUsage | undefined): SessionUsage {
  if (!raw || typeof raw !== 'object') return unavailableUsage('agy reported no usage');
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : { unavailable: 'not reported by agy' });
  const inputTokens = num(raw.input_tokens);
  const outputTokens = num(raw.output_tokens);
  const cacheReadTokens = num(raw.cache_read_tokens);
  const totalTokens = num(raw.total_tokens);
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens: { unavailable: 'not reported by agy' },
    totalTokens,
    cost: { unavailable: 'not reported by agy' },
    contextTokens: { unavailable: 'not reported by agy' },
    contextWindow: { unavailable: 'not reported by agy' },
    contextPercent: { unavailable: 'not reported by agy' },
  };
}

export class AgyStreamParser {
  private buffer = '';
  private conversationId: string | undefined;
  private status: string | undefined;
  private streamedText = '';
  private finalResponse: string | null = null;
  private errorMessage: string | undefined;
  private usage: AgyUsage | undefined;
  private turns: number | undefined;
  private sawPrompt = false;

  push(chunk: string): DomainEvent[] {
    const events: DomainEvent[] = [];
    this.buffer += chunk;
    while (true) {
      const nl = this.buffer.indexOf('\n');
      if (nl === -1) break;
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      events.push(...this.handleLine(line));
    }
    return events;
  }

  flush(): DomainEvent[] {
    const line = this.buffer.trim();
    this.buffer = '';
    if (!line) return [];
    return this.handleLine(line);
  }

  private handleLine(line: string): DomainEvent[] {
    let parsed: Record<string, unknown>;
    try {
      const val = JSON.parse(line);
      if (!val || typeof val !== 'object' || Array.isArray(val)) return [];
      parsed = val as Record<string, unknown>;
    } catch {
      return [];
    }

    const out: DomainEvent[] = [];
    const kind = parsed.event;

    if (kind === 'init') {
      if (typeof parsed.conversation_id === 'string' && parsed.conversation_id.length > 0) {
        this.conversationId = parsed.conversation_id;
      }
      if (!this.sawPrompt) {
        this.sawPrompt = true;
        out.push({ kind: 'prompt_sent' });
      }
      return out;
    }

    if (kind === 'step_update' && parsed.step_update && typeof parsed.step_update === 'object') {
      const step = parsed.step_update as Record<string, unknown>;
      if (typeof step.conversation_id === 'string' && step.conversation_id.length > 0) {
        this.conversationId = step.conversation_id;
      }
      if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
        this.streamedText += step.text_delta;
      }
      if (step.step_type === 'tool_call' || step.step_type === 'tool_use') {
        const tool = typeof step.tool_name === 'string' ? step.tool_name : 'tool';
        const phase = step.state === 'DONE' ? 'end' : 'start';
        out.push({ kind: 'tool_activity', phase, tool });
      }
      if (step.usage && typeof step.usage === 'object') {
        this.usage = step.usage as AgyUsage;
      }
      return out;
    }

    if (kind === 'result' && parsed.result && typeof parsed.result === 'object') {
      const res = parsed.result as Record<string, unknown>;
      if (typeof res.conversation_id === 'string' && res.conversation_id.length > 0) {
        this.conversationId = res.conversation_id;
      }
      if (typeof res.status === 'string') this.status = res.status;
      if (typeof res.response === 'string') this.finalResponse = res.response;
      if (typeof res.error === 'string') this.errorMessage = res.error;
      if (typeof res.message === 'string' && res.status !== 'SUCCESS') this.errorMessage = res.message;
      if (typeof res.num_turns === 'number' && Number.isFinite(res.num_turns)) this.turns = res.num_turns;
      if (res.usage && typeof res.usage === 'object') this.usage = res.usage as AgyUsage;
      if (this.finalResponse !== null) out.push({ kind: 'agent_message', text: this.finalResponse });
      out.push({ kind: 'turn_settled' });
      return out;
    }

    if (kind === 'error') {
      const err = typeof parsed.error === 'string' ? parsed.error : typeof parsed.message === 'string' ? parsed.message : undefined;
      if (err) this.errorMessage = err;
    }
    return out;
  }

  summary(): AgyParsedSummary {
    const response = this.finalResponse !== null ? this.finalResponse : (this.streamedText.length > 0 ? this.streamedText : null);
    return {
      conversationId: this.conversationId,
      status: this.status,
      response,
      errorMessage: this.errorMessage,
      usage: toSessionUsage(this.usage),
      turns: this.turns,
    };
  }
}
