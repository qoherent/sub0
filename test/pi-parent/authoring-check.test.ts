import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { registerPiExtension } from '../../src/pi-parent/extension.js';
import { DelegationService } from '../../src/service/delegation-service.js';
import { fakePi } from './fake-pi-api.js';
import { FAKE_PI_COMMAND, fakePiEnv, piKernel, tempDir, useGlobalConfig } from '../helpers.js';

const TIERS = 'models:\n  tiers:\n    small: { host: pi, model: local/qwen, thinking: low }\n    medium: { host: pi, model: local/qwen, thinking: medium }\n';
const ENTRY = (name: string, tier = 'medium', skill = name) => `agents:
  ${name}:
    description: Runs the ${name} checks and reports. Never edits files.
    skills: [${skill}]
    tools: [read, grep]
    tier: ${tier}
skills:
  ${skill}: subzero-skills/${skill}
`;
const SKILL = (name: string, description = 'Checks one thing.') => `---\nname: ${name}\ndescription: ${description}\n---\nYou are read-only.\n`;

async function started() {
  useGlobalConfig('');
  const root = tempDir('subzero-authoring-check-');
  mkdirSync(path.join(root, '.agents'), { recursive: true });
  const file = path.join(root, '.agents', 'subzero.yaml');
  writeFileSync(file, TIERS);
  const child = fakePiEnv();
  const fake = fakePi(root, 'tui');
  const { kernel } = piKernel({ piCommand: FAKE_PI_COMMAND, env: child.env, piAgentDir: tempDir(), killWaitMs: 300, log: () => {} });
  registerPiExtension(fake.api, () => new DelegationService({ env: { SUBZERO_PROJECT_DIR: root }, kernel, warn: () => {} }), () => {}, undefined, kernel);
  await fake.emit('session_start');
  await fake.command('subzero', 'new-agent');
  const kickoffs = fake.userMessages.length;
  const subagentText = () => fake.tools.get('subagent')!.prepareLoadout?.({} as any)?.descriptions?.subagent ?? '';
  const write = (yaml: string) => writeFileSync(file, TIERS + yaml);
  const skill = (name: string, text = SKILL(name)) => {
    mkdirSync(path.join(root, '.agents', 'subzero-skills', name), { recursive: true });
    writeFileSync(path.join(root, '.agents', 'subzero-skills', name, 'SKILL.md'), text);
  };
  const settle = (aborted = false) => fake.emit('agent_settled', { aborted });
  const followUps = () => fake.userMessages.slice(kickoffs).map(String);
  return { root, file, fake, subagentText, write, skill, settle, followUps };
}

describe('the after-run check of /subzero new-agent', () => {
  beforeEach(() => {
    useGlobalConfig('');
  });

  it('AE15: a tier that does not exist goes back to the agent once, and the fix is told to the user and listed at once', async () => {
    const { fake, write, skill, settle, followUps, subagentText } = await started();
    write(ENTRY('rust-runner', 'gigantic'));
    skill('rust-runner');
    await settle();
    expect(fake.notifications.at(-1)).toMatch(/gigantic/);
    expect(followUps()).toHaveLength(1);
    expect(followUps()[0]).toMatch(/gigantic/);
    expect(subagentText()).not.toContain('rust-runner');

    write(ENTRY('rust-runner'));
    await settle();
    expect(fake.notifications.at(-1)).toMatch(/subzero\.yaml loads, with the new agent rust-runner/);
    expect(followUps()).toHaveLength(1);
    expect(subagentText()).toContain('rust-runner');
  });

  it('AE15: after two follow-ups, a third failure in a row only notifies the user', async () => {
    const { fake, write, skill, settle, followUps } = await started();
    skill('rust-runner');
    for (const tier of ['bad-one', 'bad-two', 'bad-three']) {
      write(ENTRY('rust-runner', tier));
      await settle();
    }
    expect(followUps()).toHaveLength(2);
    expect(fake.notifications.filter((text) => /not usable yet/.test(text))).toHaveLength(3);
  });

  it('a settle with the files unchanged does nothing, and a settle that was aborted does nothing', async () => {
    const { fake, write, skill, settle, followUps } = await started();
    const notified = fake.notifications.length;
    await settle();
    expect(fake.notifications).toHaveLength(notified);
    expect(followUps()).toEqual([]);
    write(ENTRY('rust-runner', 'bad'));
    skill('rust-runner');
    await settle(true);
    expect(fake.notifications).toHaveLength(notified);
    expect(followUps()).toEqual([]);
  });

  it('changes the active tools only when the rebuilt text differs', async () => {
    const { fake, write, skill, settle } = await started();
    let calls = 0;
    const setActive = fake.api.setActiveTools.bind(fake.api);
    fake.api.setActiveTools = (names: string[]) => { calls += 1; setActive(names); };
    write(ENTRY('rust-runner'));
    skill('rust-runner');
    await settle();
    expect(calls).toBe(1);
    skill('rust-runner', SKILL('rust-runner', 'Checks one thing, differently.'));
    await settle();
    expect(calls).toBe(1);
  });

  it('a missing skill folder is reported by name and path, and creating only that SKILL.md is checked again', async () => {
    const { fake, root, write, skill, settle, followUps, subagentText } = await started();
    write(ENTRY('rust-runner'));
    await settle();
    expect(followUps()).toHaveLength(1);
    expect(followUps()[0]).toContain('skill "rust-runner" of agent "rust-runner"');
    expect(followUps()[0]).toContain(path.join(root, '.agents', 'subzero-skills', 'rust-runner'));
    expect(subagentText()).not.toContain('rust-runner');
    skill('rust-runner');
    await settle();
    expect(fake.notifications.at(-1)).toMatch(/loads, with the new agent rust-runner/);
    expect(subagentText()).toContain('rust-runner');
    // The failure count reset: a later failure sends a follow-up again.
    write(ENTRY('rust-runner', 'bad'));
    await settle();
    expect(followUps()).toHaveLength(2);
  });

  it('a SKILL.md with no description, or a name that differs from its folder, is reported and sent back', async () => {
    const { write, skill, settle, followUps } = await started();
    write(ENTRY('rust-runner'));
    skill('rust-runner', '---\nname: rust-runner\n---\nBody.\n');
    await settle();
    expect(followUps()[0]).toMatch(/has no description/);
    skill('rust-runner', SKILL('other-name'));
    await settle();
    expect(followUps()[1]).toMatch(/the name "other-name" .* differs from its folder name "rust-runner"/);
  });

  it('ignores a changed file after session_shutdown or a new session_start', async () => {
    const { fake, write, skill, settle, followUps } = await started();
    await fake.emit('session_shutdown');
    write(ENTRY('rust-runner', 'bad'));
    skill('rust-runner');
    await settle();
    expect(followUps()).toEqual([]);
  });

  it('a role skill and an agent written in one run load and refresh the text once', async () => {
    const { fake, write, skill, settle, followUps, subagentText } = await started();
    write(ENTRY('rust-runner'));
    skill('rust-runner');
    const before = fake.notifications.length;
    await settle();
    expect(followUps()).toEqual([]);
    expect(fake.notifications.slice(before)).toHaveLength(1);
    expect(subagentText()).toContain('rust-runner');
  });

  it('puts the loader text unchanged, with the file name, in the message and in the notification', async () => {
    const { fake, file, write, skill, settle, followUps } = await started();
    write(ENTRY('rust-runner', 'gigantic'));
    skill('rust-runner');
    await settle();
    const loader = /tier "gigantic" is not configured in models\.tiers/;
    expect(followUps()[0]).toMatch(loader);
    expect(followUps()[0]).toContain(file);
    expect(fake.notifications.at(-1)).toMatch(loader);
    expect(readFileSync(file, 'utf8')).toContain('gigantic');
  });
});
