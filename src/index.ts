import './core/no-optional-addons'; // must stay first: see the file
import { Command } from 'commander';
import { registerBotCommands } from './commands/bot';
import { registerConnectCommand } from './commands/connect';
import { registerConfigCommands, registerExchangesCommand } from './commands/config';
import { registerMcpCommand } from './commands/mcp';
import { registerProfilesCommands } from './commands/profiles';
import { registerSetupCommand } from './commands/setup';
import { attachProfileOption } from './core/cli';
import { EXCHANGES } from './exchanges/registry';
import { installPipeGuard, installTerminalGuard } from './core/output';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { version } = require('../package.json') as { version: string };

export function buildProgram(): Command {
  const program = new Command('2oolkit')
    .description('One CLI for every exchange — market data, accounts, orders, positions and transfers.\nWrite commands are dry runs unless --yes is given.')
    .version(version)
    .showHelpAfterError('(add --help for usage)');

  registerExchangesCommand(program);
  registerConfigCommands(program);
  registerProfilesCommands(program);
  registerSetupCommand(program, version);
  registerConnectCommand(program);
  registerBotCommands(program);
  registerMcpCommand(program, buildProgram, version);

  for (const ex of EXCHANGES) {
    const cmd = program.command(ex.id).description(`${ex.name} — ${ex.description}`);
    attachProfileOption(cmd, ex.id, ex);
    ex.register(cmd);
  }
  return program;
}

if (require.main === module) {
  installPipeGuard();
  installTerminalGuard();
  buildProgram()
    .parseAsync(process.argv)
    .catch((err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    });
}
