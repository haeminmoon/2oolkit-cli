import type { Command } from 'commander';
import { registerAccountCommands, registerPositionCommands } from './account';
import { registerAlgoCommands } from './algo';
import { registerDcaCommands, registerGridCommands, registerRecurringCommands, registerSignalCommands } from './bots';
import { registerMarketCommands } from './market';
import { registerOrderCommands } from './order';
import { registerRawCommand } from './raw';
import { registerRfqCommands } from './rfq';
import { registerSpreadCommands } from './spread';
import { registerStatsCommands, registerSystemCommands } from './stats';
import { registerStreamCommands } from './stream';
import { registerSubaccountCommands } from './subaccount';
import { registerConvertCommands, registerWalletCommands } from './wallet';
import { registerWsTradeCommand } from './wstrade';

/**
 * `2oolkit okx …`
 *
 *   market      instruments, tickers, books, candles, trades, funding, OI, mark/index, limits, tiers (public)
 *   stats       trading statistics: OI history, taker volume, long/short ratios (public)
 *   system      server time, maintenance status, announcements (public)
 *   account     balance, config, max size/avail, fees, bills, interest, account settings
 *   position    positions, leverage get/set, margin add/reduce, position mode, close
 *   order       place/amend/cancel (single + batch), cancel-all, cancel-all-after, mass-cancel, history, fills
 *   algo        TP/SL, OCO, trigger, trailing, TWAP, iceberg, chase
 *   grid        spot / contract grid bots (+ public calculators)
 *   dca         spot / contract DCA bots
 *   signal      signal bots
 *   recurring   recurring buy
 *   rfq         block trading: RFQs, quotes, executions, public block trades
 *   spread      spread trading
 *   wallet      funding balances, transfers, deposits, withdrawals
 *   convert     RFQ convert, dust conversion, one-click repay
 *   subaccount  list, balances, transfers, API keys
 *   stream      WebSocket channels (public + business + private) as NDJSON
 *   ws-trade    WebSocket trading ops (order, cancel, amend, batch-*, mass-cancel, sprd-*)
 *   raw         any documented endpoint
 */
export function registerOkxCommands(cmd: Command): void {
  registerMarketCommands(cmd);
  registerStatsCommands(cmd);
  registerSystemCommands(cmd);
  registerAccountCommands(cmd);
  registerPositionCommands(cmd);
  registerOrderCommands(cmd);
  registerAlgoCommands(cmd);
  registerGridCommands(cmd);
  registerDcaCommands(cmd);
  registerSignalCommands(cmd);
  registerRecurringCommands(cmd);
  registerRfqCommands(cmd);
  registerSpreadCommands(cmd);
  registerWalletCommands(cmd);
  registerConvertCommands(cmd);
  registerSubaccountCommands(cmd);
  registerStreamCommands(cmd);
  registerWsTradeCommand(cmd);
  registerRawCommand(cmd);
}

export { bookRows, candleRows } from './market';
export { buildAttachAlgoOrds, buildOkxOrder, defaultTdMode, qtyToSz, resolveOrdType, sizeUnitNote, PRICED_ORD_TYPES } from './order';
export { buildOkxDcaOrder, buildOkxGridOrder, buildOkxRecurringBuy, buildOkxSignalBot, parseRecurringList } from './bots';
export { buildOkxQuote, buildOkxRfq } from './rfq';
export { buildOkxSpreadAmend, buildOkxSpreadOrder } from './spread';
export { buildWsTradeRequest } from './wstrade';
export { buildOkxAlgoOrder } from './algo';
export { accountId, buildOkxTransfer, buildOkxWithdrawal } from './wallet';
export { buildRawRequest } from './raw';
export { planStream } from './stream';
export { flagFor, collectParams } from './shared';
