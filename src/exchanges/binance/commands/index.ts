import type { Command } from 'commander';
import { registerAlgoCommands } from './algo';
import { registerConvertCommands } from './convert';
import { registerDerivativesCommands } from './derivatives';
import { registerMarginCommands } from './margin';
import { registerOptionsCommands } from './options';
import { registerPortfolioMarginCommands } from './pm';
import { registerSpotCommands } from './spot';
import { registerRawCommand, registerStreamCommands } from './stream';
import { registerSubAccountCommands, registerWalletCommands } from './wallet';
import { registerWsApiCommands } from './wsapi';

/**
 * `2oolkit binance …`
 *   spot        market · account · order · orderlist
 *   futures     USDⓈ-M: market · account · order (incl. algo) · position · convert
 *   coinm       COIN-M: market · account · order (incl. algo) · position
 *   wallet      coins, deposits, withdrawals, transfers, funding, dust, API key info
 *   subaccount  list, balances, transfers, futures enablement
 *   stream      spot|futures|coinm market streams, user data, listen-key
 *   wsapi       WebSocket API (spot / USDⓈ-M / COIN-M): call any method, list methods
 *   margin      cross / isolated margin: account, loans, orders (OCO/OTO/OTOCO), special keys, streams
 *   options     European options: market, orders, positions, block trades, MMP, streams, raw
 *   pm          Portfolio Margin (UM / CM / margin) + pm pro, streams, raw
 *   algo        spot / futures TWAP and VP algo orders
 *   convert     RFQ quotes and limit convert orders
 *   raw         any endpoint
 */
export function registerBinanceCommands(cmd: Command): void {
  registerSpotCommands(cmd);
  registerDerivativesCommands(cmd, 'futures');
  registerDerivativesCommands(cmd, 'coinm');
  registerWalletCommands(cmd);
  registerSubAccountCommands(cmd);
  registerStreamCommands(cmd);
  registerWsApiCommands(cmd);
  registerRawCommand(cmd);
  registerMarginCommands(cmd);
  registerOptionsCommands(cmd);
  registerPortfolioMarginCommands(cmd);
  registerAlgoCommands(cmd);
  registerConvertCommands(cmd);
}
