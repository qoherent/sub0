import { describe, expect, it } from 'vitest';
import { agyArgs, parseAgyHostOptions } from '../../src/antigravity/launch.js';
import { parseAgyModels } from '../../src/antigravity/models.js';
import { AgyStreamParser } from '../../src/antigravity/stream-json.js';

describe('antigravity launch & models & stream-json', () => {
  it('validates hosts.antigravity options and rejects unknown keys', () => {
    expect(parseAgyHostOptions({ sandbox: true, mode: 'accept-edits' })).toEqual({
      config: { sandbox: true, mode: 'accept-edits' },
    });
    const bad = parseAgyHostOptions({ bogus: true });
    expect('error' in bad && bad.error).toContain('bogus');
  });

  it('forces --mode plan without --disable-slash-commands for read-only agents', () => {
    const args = agyArgs({
      agent: { model: 'gemini-4-neon-high', thinking: 'high', tools: ['read', 'grep', 'find', 'ls'] },
      prompt: 'review code',
      workingDirectory: '/repo',
      hostConfig: { mode: 'auto', dangerouslySkipPermissions: true },
      conversationId: 'conv-1',
    });
    expect(args).toContain('--mode');
    expect(args[args.indexOf('--mode') + 1]).toBe('plan');
    expect(args).not.toContain('--disable-slash-commands');
    expect(args).not.toContain('--dangerously-skip-permissions');
    expect(args).toContain('--resume=conv-1');
    expect(args.at(-1)).toBe('--print=review code');
    expect(args.indexOf('--output-format')).toBeLessThan(args.indexOf('--print=review code'));
  });

  it('uses hosts.antigravity.mode and --disable-slash-commands for write-capable agents', () => {
    const args = agyArgs({
      agent: { model: 'gemini-4-hydrogen-low', thinking: 'off', tools: ['read', 'edit', 'bash'] },
      prompt: 'fix bug',
      workingDirectory: '/wt',
      hostConfig: { mode: 'accept-edits', sandbox: true, dangerouslySkipPermissions: true },
    });
    expect(args[args.indexOf('--mode') + 1]).toBe('accept-edits');
    expect(args[args.indexOf('--effort') + 1]).toBe('none');
    expect(args).toContain('--disable-slash-commands');
    expect(args).toContain('--sandbox');
    expect(args).toContain('--dangerously-skip-permissions');
  });

  it('parses tab-separated agy models output and skips headers', () => {
    const models = parseAgyModels('Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\ngemini-4-hydrogen-low\tGemini Hydrogen (Low)\n');
    expect(models.map((m) => m.name)).toEqual(['gemini-4-neon-high', 'gemini-4-hydrogen-low']);
    expect(models[0]).toMatchObject({ endpoint: 'gemini-4-neon-high', reasoning: true, input: ['text'] });
  });

  it('parses chunked agy stream-json NDJSON events accurately', () => {
    const parser = new AgyStreamParser();
    const e1 = parser.push('noise header\n{"event":"init","conversation_id":"c-1","init":{}}\n{"event":"step_');
    const e2 = parser.push('update","step_update":{"step_type":"agent_response","text_delta":"hel"}}\n');
    const e3 = parser.push('{"event":"result","result":{"conversation_id":"c-1","status":"SUCCESS","response":"hello\\n","num_turns":2,"usage":{"input_tokens":10,"output_tokens":5,"cache_read_tokens":2,"total_tokens":15}}}\n');
    expect(e1.map((e) => e.kind)).toEqual(['prompt_sent']);
    expect(e2).toEqual([]);
    expect(e3.map((e) => e.kind)).toEqual(['agent_message', 'turn_settled']);
    expect(parser.summary()).toMatchObject({
      conversationId: 'c-1',
      status: 'SUCCESS',
      response: 'hello\n',
      turns: 2,
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, totalTokens: 15 },
    });
  });
});
