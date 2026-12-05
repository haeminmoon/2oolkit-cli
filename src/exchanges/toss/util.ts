import { KR_SYMBOL_PATTERN } from './constants';

/** KRX codes start with a digit (005930, 0101N0); US tickers start with a letter (AAPL, BRK.B). */
export function isKrSymbol(symbol: string): boolean {
  return KR_SYMBOL_PATTERN.test(symbol.trim().toUpperCase());
}

const KST_OFFSET_MS = 9 * 3600_000;

/** Epoch ms → `YYYY-MM-DD` in KST (the API's date filters are KST dates). */
export function toKstDate(ms: number): string {
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Epoch ms → ISO 8601 with a +09:00 offset (`2026-03-25T09:00:00+09:00`), the API's date-time style. */
export function toKstIso(ms: number): string {
  return new Date(ms + KST_OFFSET_MS).toISOString().replace(/\.\d{3}Z$/, '+09:00').replace(/Z$/, '+09:00');
}
