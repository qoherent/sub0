// @sigil implements design/skill-source.sigil SkillSource (verbs)
//
// The two verbs, `skill stage` and `skill install`, shared by both entries: the `subzero`
// command line of the plugin and the standalone bundle of the pi package. Each prints one
// JSON document; a refusal prints `ok: false` with a `code` and a `message`.
import { parseArgs } from 'node:util';
import { install, type InstallDeps } from './install.js';
import { SourceError } from './parse.js';
import { stage, type StageDeps } from './stage.js';

export const SKILL_USAGE = `usage:
  subzero skill stage <source> [--taken <name,name>] [--tools <tool,tool>] [--context-window <tokens>]
  subzero skill install <stage id> [--replace]`;

export interface VerbIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

export interface VerbDeps {
  stage?: StageDeps;
  install?: InstallDeps;
}

const list = (value: string | undefined): string[] => (value === undefined ? [] : value.split(',').map((word) => word.trim()).filter((word) => word !== ''));

/** Runs `stage` or `install` with the words after `skill`; resolves the exit status. */
export async function runSkillVerb(args: string[], projectRoot: string, io: VerbIo, deps: VerbDeps = {}): Promise<number> {
  const [verb, ...rest] = args;
  try {
    if (verb === 'stage') {
      const parsed = parseArgs({ args: rest, options: { taken: { type: 'string' }, tools: { type: 'string' }, 'context-window': { type: 'string' } }, allowPositionals: true, strict: true });
      const [source, ...extra] = parsed.positionals;
      const window = parsed.values['context-window'];
      if (source === undefined || extra.length > 0 || (window !== undefined && !/^[1-9][0-9]*$/.test(window))) throw new UsageError();
      const summary = await stage({
        source,
        projectRoot,
        taken: list(parsed.values.taken),
        ...(parsed.values.tools !== undefined ? { tools: list(parsed.values.tools) } : {}),
        ...(window !== undefined ? { contextWindow: Number(window) } : {}),
      }, deps.stage);
      io.out(JSON.stringify(summary, null, 2));
      return 0;
    }
    if (verb === 'install') {
      const parsed = parseArgs({ args: rest, options: { replace: { type: 'boolean' } }, allowPositionals: true, strict: true });
      const [id, ...extra] = parsed.positionals;
      if (id === undefined || extra.length > 0) throw new UsageError();
      io.out(JSON.stringify(await install({ id, projectRoot, replace: parsed.values.replace === true }, deps.install), null, 2));
      return 0;
    }
  } catch (err) {
    if (err instanceof SourceError) {
      io.out(JSON.stringify({ ok: false, code: err.code, message: err.message }, null, 2));
      return 1;
    }
    if (!(err instanceof UsageError) && !(err as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')) throw err;
  }
  io.err(SKILL_USAGE);
  return 2;
}

class UsageError extends Error {}
