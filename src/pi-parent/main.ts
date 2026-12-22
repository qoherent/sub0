// @sigil implements design/pi-extension.sigil PiExtension (entry point)
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { fileURLToPath } from 'node:url';
import { ANTIGRAVITY_HOST, AntigravityDriver } from '../antigravity/driver.js';
import { Kernel } from '../kernel/kernel.js';
import { PI_HOST, PiDriver } from '../pi/driver.js';
import { DelegationService } from '../service/delegation-service.js';
import { registerPiExtension } from './extension.js';

export default function subzero(pi: ExtensionAPI): void {
  const kernel = new Kernel();
  const piDriver = new PiDriver({ log: () => {} });
  const agy = process.env.SUBZERO_AGY?.trim();
  const agyDriver = new AntigravityDriver({ ...(agy ? { agyCommand: [agy] } : {}), log: () => {} });
  kernel.registerChildDriver(PI_HOST, piDriver);
  kernel.registerChildDriver(ANTIGRAVITY_HOST, agyDriver);
  kernel.registerParentAdapter('pi');
  registerPiExtension(pi, (ctx) => new DelegationService({
    kernel, env: { SUBZERO_PROJECT_DIR: ctx.cwd }, roots: () => [],
    warn: (message) => { if (ctx.hasUI) ctx.ui.notify(message, 'warning'); else process.stderr.write(`subzero: ${message}\n`); },
  }), () => { piDriver.killAll(); agyDriver.killAll(); }, fileURLToPath(import.meta.url), kernel);
}
