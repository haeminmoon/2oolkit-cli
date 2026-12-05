/**
 * Response shapes of the most used Pacifica endpoints (docs field tables, checked against live responses
 * 2026-12-04). Decimal values are strings; timestamps are epoch ms. Fields the docs mark optional or
 * that were added recently are optional here.
 */

/** Cursor-paginated responses keep these keys next to `data`. */
export interface PacificaCursorPage<T> {
  data: T[];
  next_cursor?: string | null;
  has_more?: boolean;
}

/** Snapshot responses (`/positions`, `/orders`, `/trades`) carry the set-level Last ID. */
export interface PacificaSnapshot<T> {
  data: T[];
  last_order_id: number | null;
}

export interface PacificaMarket {
  symbol: string;
  tick_size: string;
  min_tick: string;
  max_tick: string;
  lot_size: string;
  max_leverage: number;
  isolated_only: boolean;
  /** USD */
  min_order_size: string;
  /** USD */
  max_order_size: string;
  funding_rate: string;
  next_funding_rate: string;
  created_at: number;
  instrument_type?: 'perpetual' | 'spot' | string;
  base_asset?: string;
  execution_modes?: string[];
}

export interface PacificaPrice {
  symbol: string;
  funding: string;
  next_funding: string;
  mark: string;
  mid: string;
  oracle: string;
  open_interest: string;
  volume_24h: string;
  yesterday_price: string;
  timestamp: number;
}

export interface PacificaBookLevel {
  p: string;
  a: string;
  n: number;
}

export interface PacificaOrderbook {
  s: string;
  /** [bids, asks], up to 10 levels each. */
  l: [PacificaBookLevel[], PacificaBookLevel[]];
  t: number;
}

export interface PacificaCandle {
  t: number;
  T: number;
  s: string;
  i: string;
  o: string;
  c: string;
  h: string;
  l: string;
  v: string;
  n: number;
}

export type PacificaTradeSide = 'open_long' | 'open_short' | 'close_long' | 'close_short';

export interface PacificaPublicTrade {
  event_type: 'fulfill_taker' | 'fulfill_maker';
  price: string;
  amount: string;
  side: PacificaTradeSide;
  cause: string;
  created_at: number;
}

export interface PacificaFundingRate {
  oracle_price: string;
  bid_impact_price: string;
  ask_impact_price: string;
  funding_rate: string;
  next_funding_rate: string;
  created_at: number;
}

export interface PacificaSpotBalance {
  symbol: string;
  amount: string;
  available_to_withdraw: string;
  pending_balance: string;
  daily_withdraw_amount_usd?: string;
  effective_daily_deposit_limit_usd?: string;
  effective_daily_withdraw_limit_usd?: string;
}

export interface PacificaAccountInfo {
  balance: string;
  fee_level: number;
  maker_fee: string;
  taker_fee: string;
  account_equity: string;
  available_to_spend: string;
  available_to_withdraw: string;
  pending_balance: string;
  total_margin_used: string;
  cross_mmr: string;
  positions_count: number;
  orders_count: number;
  stop_orders_count: number;
  updated_at: number;
  pending_interest?: string;
  spot_collateral?: string;
  cross_account_equity?: string | null;
  spot_market_value?: string;
  print_order_equity?: string;
  total_account_equity?: string;
  spot_balances?: PacificaSpotBalance[];
}

export interface PacificaAccountSettings {
  auto_lend_disabled: boolean | null;
  privacy_mode?: 'none' | 'anonymous' | 'hidden';
  margin_settings: Array<{ symbol: string; isolated: boolean; leverage: number; created_at: number; updated_at: number }>;
  spot_settings?: Array<{ symbol: string; unified_margin_excluded: boolean }>;
}

export interface PacificaPosition {
  id?: string;
  symbol: string;
  side: 'bid' | 'ask';
  amount: string;
  entry_price: string;
  margin?: string;
  funding: string;
  isolated: boolean;
  liquidation_price: string | null;
  realized_pnl?: string | null;
  created_at: number;
  updated_at: number;
  li?: number | null;
}

export type PacificaOrderType =
  | 'limit'
  | 'market'
  | 'stop_limit'
  | 'stop_market'
  | 'take_profit_limit'
  | 'stop_loss_limit'
  | 'take_profit_market'
  | 'stop_loss_market';

export type PacificaOrderStatus = 'open' | 'partially_filled' | 'filled' | 'cancelled' | 'rejected';

export interface PacificaOpenOrder {
  order_id: number;
  client_order_id: string | null;
  parent_id?: string | null;
  symbol: string;
  side: 'bid' | 'ask';
  price: string;
  initial_amount: string;
  filled_amount: string;
  cancelled_amount: string;
  stop_price: string | null;
  order_type: PacificaOrderType;
  stop_parent_order_id: number | null;
  trigger_price_type?: string | null;
  reduce_only: boolean;
  order_expiry?: number | null;
  instrument_type?: string;
  created_at: number;
  updated_at: number;
  li?: number | null;
}

export interface PacificaOrderHistoryItem {
  order_id: number;
  client_order_id: string | null;
  parent_id?: string | null;
  symbol: string;
  side: 'bid' | 'ask';
  initial_price: string;
  average_filled_price: string;
  amount: string;
  filled_amount: string;
  order_status: PacificaOrderStatus;
  order_type: PacificaOrderType;
  stop_price: string | null;
  stop_parent_order_id: number | null;
  reduce_only: boolean;
  trigger_price_type?: string | null;
  reason: string | null;
  instrument_type?: string;
  created_at: number;
  updated_at: number;
}

export interface PacificaOrderEvent {
  history_id: number;
  order_id: number;
  client_order_id: string | null;
  symbol: string;
  side: 'bid' | 'ask';
  price: string;
  initial_amount: string;
  filled_amount: string;
  cancelled_amount: string;
  event_type: string;
  order_type: PacificaOrderType;
  order_status: PacificaOrderStatus;
  stop_price: string | null;
  stop_parent_order_id: number | null;
  reduce_only: boolean;
  created_at: number;
}

export interface PacificaFill {
  history_id: number;
  order_id: number;
  client_order_id: string | null;
  symbol: string;
  amount: string;
  price: string;
  entry_price: string;
  fee: string;
  spot_fee?: string | null;
  pnl: string;
  event_type: 'fulfill_taker' | 'fulfill_maker';
  side: PacificaTradeSide;
  cause: string;
  created_at: number;
}

export interface PacificaFundingPayment {
  history_id: number;
  symbol: string;
  side: 'bid' | 'ask';
  amount: string;
  payout: string;
  rate: string;
  created_at: number;
}

/** `{order_id}` from create/edit endpoints. */
export interface PacificaOrderResult {
  order_id: number;
}

export interface PacificaBatchResult {
  results: Array<{ success: boolean; order_id: number | null; error: string | null }>;
}
