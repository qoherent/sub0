// @sigil implements design/antigravity-driver.sigil AntigravityDriver (prerequisites, models)
//
// Synchronous prerequisite check (`agy --version`), `agy models` parser, and single-prompt model check.
import { spawn, spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { modelEndpoint, type ThinkingLevel } from '../config/agent-config.js';
import type { HostModel, ModelCheckRequest, ModelCheckResult } from '../core/types.js';
import { agyEnvironment, parseAgyHostOptions } from './launch.js';
import { AgyStreamParser } from './stream-json.js';

const AGY_THINKING_LEVELS: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];
const CHECK_PROMPT = 'Reply with the single word: ok';
const UNKNOWN_MODEL = /model\b.*\b(not found|unknown|invalid)/i;
const AUTH_ERROR = /(not (logged|signed) in|unauthenticated|agy login|unauthorized)/i;

export function agyCommandOf(override?: readonly string[]): string[] {
  return override && override.length > 0 ? [...override] : ['agy'];
}

export function checkAgyPrerequisites(command: readonly string[], env: NodeJS.ProcessEnv = process.env): string | undefined {
  const [bin, ...lead] = command;
  if (!bin) return 'agy command is empty';
  const result = spawnSync(bin, [...lead, '--version'], {
    env: agyEnvironment(env),
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return 'agy CLI is not installed or not on PATH. Install it and sign in with `agy login`.';
    }
    return `failed to run agy --version: ${result.error.message}`;
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    return `agy --version exited with code ${result.status}${detail ? `: ${detail}` : ''}. Check installation and run \`agy login\`.`;
  }
  return undefined;
}

/**
 * Parse tab-separated output from `agy models`:
 *   Fetching available models...
 *   gemini-4-neon-high\tGemini Neon (High)
 */
export function parseAgyModels(stdout: string): HostModel[] {
  const models: HostModel[] = [];
  const seen = new Set<string>();
  for (const raw of stdout.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const tab = line.indexOf('\t');
    if (tab === -1) continue;
    const id = line.slice(0, tab).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({
      name: id,
      endpoint: modelEndpoint(id),
      reasoning: true,
      thinkingLevels: [...AGY_THINKING_LEVELS],
      input: ['text'],
    });
  }
  return models;
}

export async function listAgyModels(
  command: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = 30_000,
): Promise<HostModel[]> {
  const prereq = checkAgyPrerequisites(command, env);
  if (prereq !== undefined) throw new Error(prereq);
  const [bin, ...lead] = command;
  return await new Promise<HostModel[]>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(bin!, [...lead, 'models'], {
      env: agyEnvironment(env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      reject(new Error(`agy models timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    timer.unref();
    const outDec = new StringDecoder('utf8');
    const errDec = new StringDecoder('utf8');
    child.stdout.on('data', (chunk) => { stdout += typeof chunk === 'string' ? chunk : outDec.write(chunk); });
    child.stderr.on('data', (chunk) => { stderr += typeof chunk === 'string' ? chunk : errDec.write(chunk); });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`failed to run agy models: ${err.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const detail = (stderr || stdout).trim();
        const hint = AUTH_ERROR.test(detail) ? ' Run `agy login` to authenticate.' : '';
        reject(new Error(`agy models exited with code ${code}${detail ? `: ${detail}` : ''}.${hint}`));
        return;
      }
      const parsed = parseAgyModels(stdout);
      if (parsed.length === 0) {
        reject(new Error('agy models returned no models. Run `agy login` and confirm account access.'));
        return;
      }
      resolve(parsed);
    });
  });
}

export async function checkAgyModel(
  command: readonly string[],
  request: ModelCheckRequest,
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = 60_000,
): Promise<ModelCheckResult> {
  if (request.signal?.aborted) {
    return { ok: false, kind: 'cancelled', message: 'model check cancelled' };
  }
  const parsedOpts = parseAgyHostOptions(request.childHostOptions);
  if ('error' in parsedOpts) return { ok: false, kind: 'failed', message: parsedOpts.error };
  const [bin, ...lead] = command;
  const cwd = request.projectRoot ?? process.cwd();
  const effort = request.thinking === 'off' ? 'none' : request.thinking === 'minimal' ? 'low' : request.thinking;
  const args = [
    ...lead,
    '--output-format', 'stream-json',
    '--model', request.model,
    '--effort', effort,
    '--mode', 'plan',
    '--add-dir', cwd,
  ];
  if (parsedOpts.config.sandbox === true) args.push('--sandbox');
  if (parsedOpts.config.agent !== undefined) args.push('--agent', parsedOpts.config.agent);
  if (parsedOpts.config.settings !== undefined) args.push('--settings', parsedOpts.config.settings);
  args.push(`--print=${CHECK_PROMPT}`);
  return await new Promise<ModelCheckResult>((resolve) => {
    const parser = new AgyStreamParser();
    const outDec = new StringDecoder('utf8');
    const errDec = new StringDecoder('utf8');
    let stderr = '';
    let settled = false;
    const finish = (result: ModelCheckResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const child = spawn(bin!, args, { cwd, env: agyEnvironment(env), stdio: ['ignore', 'pipe', 'pipe'] });
    const onAbort = () => {
      child.kill('SIGTERM');
      finish({ ok: false, kind: 'cancelled', message: 'model check cancelled' });
    };
    request.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish({ ok: false, kind: 'timeout', message: `agy model check timed out after ${Math.round(timeoutMs / 1000)}s` });
    }, timeoutMs);
    timer.unref();
    child.stdout.on('data', (chunk) => { parser.push(typeof chunk === 'string' ? chunk : outDec.write(chunk)); });
    child.stderr.on('data', (chunk) => { stderr += typeof chunk === 'string' ? chunk : errDec.write(chunk); });
    child.on('error', (err) => finish({ ok: false, kind: 'failed', message: err.message }));
    child.on('close', (code) => {
      parser.push(outDec.end());
      stderr += errDec.end();
      parser.flush();
      const summary = parser.summary();
      if (code === 0 && summary.status === 'SUCCESS' && summary.response !== null) {
        finish({ ok: true });
        return;
      }
      const detail = (summary.errorMessage || stderr || '').trim();
      if (UNKNOWN_MODEL.test(detail)) {
        finish({ ok: false, kind: 'unknown_model', message: detail || `unknown model ${request.model}` });
        return;
      }
      const hint = AUTH_ERROR.test(detail) ? ' Run `agy login` to authenticate.' : '';
      finish({
        ok: false,
        kind: 'failed',
        message: (detail || `agy exited with code ${code}`) + hint,
      });
    });
  });
}
