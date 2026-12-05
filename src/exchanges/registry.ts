import type { ExchangeModule } from '../core/types';
import { exchange as arcus } from './arcus';
import { exchange as backpack } from './backpack';
import { exchange as binance } from './binance';
import { exchange as bithumb } from './bithumb';
import { exchange as bybit } from './bybit';
import { exchange as flipster } from './flipster';
import { exchange as grvt } from './grvt';
import { exchange as hyperliquid } from './hyperliquid';
import { exchange as kiwoom } from './kiwoom';
import { exchange as lighter } from './lighter';
import { exchange as okx } from './okx';
import { exchange as pacifica } from './pacifica';
import { exchange as qfex } from './qfex';
import { exchange as toss } from './toss';
import { exchange as upbit } from './upbit';
import { exchange as variational } from './variational';

/** Every exchange, in CLI help order. */
export const EXCHANGES: ExchangeModule[] = [
  // crypto derivatives
  hyperliquid,
  lighter,
  grvt,
  pacifica,
  backpack,
  flipster,
  qfex,
  arcus,
  variational,
  okx,
  bybit,
  binance,
  // Korean spot
  upbit,
  bithumb,
  // stocks
  kiwoom,
  toss,
];

export function findExchange(id: string): ExchangeModule | undefined {
  return EXCHANGES.find((e) => e.id === id);
}
