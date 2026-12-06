import { Command } from 'commander';
import { action, confirmWrite, readCommand, writeCommand } from '../../core/cli';
import { Catalog } from '../catalog';
import type { CliRunner, RunResult } from '../runner';

/** A small command tree shaped like a real exchange module: reads, trading writes, a funds write, a stream, raw. */
export function demoProgram(): Command {
  const program = new Command('2oolkit');
  const demo = program.command('demo');
  demo.option('-P, --profile <name>', 'profile');

  const market = demo.command('market');
  readCommand(market, 'ticker <symbol>', 'Latest price').option('--limit <n>', 'rows').action(action(async () => undefined));
  readCommand(market, 'candles <symbol> [more...]', 'Candles').action(action(async () => undefined));
  const account = demo.command('account');
  readCommand(account, 'balance', 'Balances').option('--ccy <ccy>', 'currency').action(action(async () => undefined));
  writeCommand(account, 'set-mode', 'Change the account mode').action(action(async () => undefined));

  const order = demo.command('order');
  readCommand(order, 'list', 'Open orders').action(action(async () => undefined));
  writeCommand(order, 'place', 'Place an order')
    .requiredOption('-s, --symbol <symbol>', 'instrument')
    .option('--side <side>', 'buy | sell')
    .option('-q, --qty <qty>', 'size')
    .option('--reduce-only', 'only reduce')
    .option('--no-check', 'skip the pre-send checks')
    .option('--tag <tag...>', 'tags')
    .option('--tp [price]', 'take profit, market when no price')
    .action(action(async (opts) => void confirmWrite(opts, { exchange: 'demo', action: 'order.place', request: {} })));
  const position = demo.command('position');
  writeCommand(position, 'close <symbol>', 'Close a position').action(action(async () => undefined));

  const wallet = demo.command('wallet');
  readCommand(wallet, 'history', 'Deposits and withdrawals').action(action(async () => undefined));
  writeCommand(wallet, 'withdraw', 'Withdraw').option('--amount <a>', 'amount').action(action(async () => undefined));
  const stream = demo.command('stream');
  readCommand(stream, 'trades <symbol>', 'Live trades').action(action(async () => undefined));
  writeCommand(demo, 'raw <method> <path>', 'Any endpoint').action(action(async () => undefined));
  return program;
}

export const demoCatalog = () => new Catalog(demoProgram(), ['demo']);

export const ran = (over: Partial<RunResult> = {}): RunResult => ({ code: 0, stdout: '', stderr: '', timedOut: false, aborted: false, overflow: false, ...over });

/** A runner that records every argv and answers from `respond` (never starts a process). */
export function fakeRunner(respond: (argv: string[]) => Partial<RunResult> = () => ({})) {
  const calls: string[][] = [];
  const run: CliRunner = async (argv) => {
    calls.push(argv);
    return ran(respond(argv));
  };
  return { calls, run };
}
