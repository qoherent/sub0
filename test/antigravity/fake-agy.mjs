#!/usr/bin/env node
// Deterministic fake `agy` CLI for AntigravityDriver unit & integration tests.
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
const logFile = process.env.FAKE_AGY_LOG;
if (logFile) {
  appendFileSync(
    logFile,
    `${JSON.stringify({
      args,
      cwd: process.cwd(),
      SUBZERO_AGENT_NAME: process.env.SUBZERO_AGENT_NAME,
      SUBZERO_TASK_ID: process.env.SUBZERO_TASK_ID,
      SUBZERO_PROJECT_ROOT: process.env.SUBZERO_PROJECT_ROOT,
      SUBZERO_RUN_TASK: process.env.SUBZERO_RUN_TASK,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    })}\n`,
  );
}

if (args.includes('--version')) {
  console.log('1.5.32-fake');
  process.exit(0);
}

if (args[0] === 'models') {
  if (process.env.FAKE_AGY_AUTH_FAIL === '1') {
    console.error('Error: not logged in. Run agy login.');
    process.exit(1);
  }
  console.log('Fetching available models...');
  console.log('gemini-4-neon-high\tGemini Neon (High)');
  console.log('gemini-4-hydrogen-low\tGemini Hydrogen (Low)');
  process.exit(0);
}

const printArg = args.find((a) => a.startsWith('--print='));
const prompt = printArg ? printArg.slice('--print='.length) : '';
const resumeArg = args.find((a) => a.startsWith('--resume='));
const convId = resumeArg ? resumeArg.slice('--resume='.length) : 'conv-fake-1';
const turn = resumeArg ? 2 : 1;

if (process.env.FAKE_AGY_HANG === '1') {
  console.log(JSON.stringify({ event: 'init', conversation_id: convId, init: {} }));
  setTimeout(() => process.exit(0), 30_000);
} else if (process.env.FAKE_AGY_AUTH_FAIL === '1') {
  console.error('Error: unauthenticated user');
  process.exit(1);
} else {
  const response = `fake reply turn ${turn}: ${prompt}\n`;
  console.log(JSON.stringify({ event: 'init', conversation_id: convId, init: {} }));
  console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: convId, step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: response } }));
  console.log(JSON.stringify({
    event: 'result',
    result: {
      conversation_id: convId,
      status: 'SUCCESS',
      response,
      duration_seconds: 0.05,
      num_turns: turn,
      usage: { input_tokens: 100, output_tokens: 10, cache_read_tokens: 5, total_tokens: 110 },
    },
  }));
}
