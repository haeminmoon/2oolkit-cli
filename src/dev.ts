/**
 * Dev entry that loads ONE exchange only, so a half-written sibling module can't break your run.
 *
 *   npx tsx src/dev.ts upbit market ticker KRW-BTC
 */
import './core/no-optional-addons'; // must stay first: see the file
import { Command } from 'commander';
import type { ExchangeModule } from './core/types';
import { installPipeGuard, installTerminalGuard } from './core/output';
import { attachProfileOption } from './core/cli';

installPipeGuard();
installTerminalGuard();
const [id, ...rest] = process.argv.slice(2);
if (!id) {
  console.error('usage: npx tsx src/dev.ts <exchange> <command...>');
  process.exit(1);
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const mod = require(`./exchanges/${id}`) as { exchange: ExchangeModule };
const program = new Command('2oolkit').showHelpAfterError();
const cmd = program.command(mod.exchange.id).description(`${mod.exchange.name} — ${mod.exchange.description}`);
attachProfileOption(cmd, mod.exchange.id, mod.exchange);
mod.exchange.register(cmd);
program.parseAsync(['node', '2oolkit', id, ...rest]).catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
