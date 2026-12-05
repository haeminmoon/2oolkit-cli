import type { Command } from 'commander';
import { registerAccountCommands } from './account';
import { registerApiCommands } from './api';
import { registerConditionCommands } from './condition';
import { registerFracCommands } from './frac';
import { registerMarketCommands } from './market';
import { registerOrderCommands } from './order';
import { registerRankCommands } from './rank';
import { registerReserveCommands } from './reserve';
import { registerSectorCommands } from './sector';
import { registerStreamCommands } from './stream';
import { registerUsCommands } from './us';

export function registerKiwoomCommands(cmd: Command): void {
  cmd.addHelpText(
    'after',
    '\nEvery Kiwoom TR needs a token (market data included): set appKey/secretKey with `2oolkit config set kiwoom …`.\n' +
      'env: real (default) or mock (모의투자, KRX only). Any documented TR: `kiwoom api <api-id> --params <json>`; browse with `kiwoom spec list`.',
  );
  registerMarketCommands(cmd);
  registerAccountCommands(cmd);
  registerOrderCommands(cmd);
  registerReserveCommands(cmd);
  registerFracCommands(cmd);
  registerRankCommands(cmd);
  registerSectorCommands(cmd);
  registerConditionCommands(cmd);
  registerStreamCommands(cmd);
  registerUsCommands(cmd);
  registerApiCommands(cmd);
}
