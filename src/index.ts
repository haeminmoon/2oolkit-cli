import './core/no-optional-addons'; // must stay first: see the file
import { Command } from 'commander';
import { registerBotCommands } from './commands/bot';
import { registerConnectCommand } from './commands/connect';
import { registerConfigCommands, registerExchangesCommand } from './commands/config';
import { registerMcpCommand } from './commands/mcp';
import { registerProfilesCommands } from './commands/profiles';
import { keySetupOffer, registerSetupCommand } from './commands/setup';
import { registerUpdateCommand } from './commands/update';
import { attachProfileOption, setMissingKeysHandler } from './core/cli';
import { EXCHANGES } from './exchanges/registry';
import { installPipeGuard, installTerminalGuard } from './core/output';
import { startUpdateCheck, updateNote } from './core/update';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { version } = require('../package.json') as { version: string };

export function buildProgram(): Command {
  // No `.version()` here: commander would take `--version` for the program's own flag wherever it appears, also in
  // `2oolkit bot install --version 1.0.70`, where it names a runtime version. `2oolkit --version` is answered by `main`.
  const program = new Command('2oolkit')
    .description('One CLI for every exchange — market data, accounts, orders, positions and transfers.\nWrite commands are dry runs unless --yes is given.')
    .addHelpText('after', '\n2oolkit --version prints the version of this program.')
    .showHelpAfterError('(add --help for usage)');

  registerExchangesCommand(program);
  registerConfigCommands(program);
  registerProfilesCommands(program);
  registerSetupCommand(program, version);
  registerConnectCommand(program);
  registerUpdateCommand(program, version);
  registerBotCommands(program, { modules: EXCHANGES, version });
  registerMcpCommand(program, buildProgram, version);

  for (const ex of EXCHANGES) {
    const cmd = program.command(ex.id).description(`${ex.name} — ${ex.description}`);
    attachProfileOption(cmd, ex.id, ex);
    ex.register(cmd);
  }
  return program;
}

/** Run the CLI with the arguments after the program name. `--version` (or `-V`) alone prints the version. */
export async function main(args: string[]): Promise<void> {
  // "a newer version is out": asked beside the command, said after it, and only for a person at the terminal
  const update = startUpdateCheck({ version, entry: require.main?.filename ?? process.argv[1] });
  const note = async () => {
    if (args[0] === 'update') return; // `2oolkit update` has just dealt with it: what it says is the last word
    const lines = await updateNote(update);
    if (lines.length) console.error(['', ...lines].join('\n'));
  };
  if (args.length === 1 && (args[0] === '--version' || args[0] === '-V')) {
    console.log(version);
    await note();
    return;
  }
  // keys that are missing when a command needs them: a person at the terminal is offered the registration page
  setMissingKeysHandler(keySetupOffer(version));
  try {
    await buildProgram().parseAsync(args, { from: 'user' });
  } finally {
    await note();
  }
}

if (require.main === module) {
  installPipeGuard();
  installTerminalGuard();
  main(process.argv.slice(2)).catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
