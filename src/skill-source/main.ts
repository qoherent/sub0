#!/usr/bin/env node
// @sigil implements design/skill-source.sigil SkillSource (standalone entry)
//
// The entry of the standalone bundle `dist/skill-source.js` that the pi package ships next to
// its extension: the extension bundle cannot run under plain node, so pi's agent runs this file
// with its own bash tool. It imports no pi or typebox package. The project root is
// SUBZERO_PROJECT_DIR, as for the `subzero` command line, or the working directory.
import path from 'node:path';
import { runSkillVerb } from './verbs.js';

const root = path.resolve(process.env.SUBZERO_PROJECT_DIR ?? process.cwd());
const code = await runSkillVerb(process.argv.slice(2), root, {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
});
process.exitCode = code;
