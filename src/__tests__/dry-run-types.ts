/**
 * Per-exchange fixture for the dry-run sweep (`src/__tests__/dry-run-sweep.test.ts`).
 * Lives at `src/exchanges/<id>/__tests__/dry-run.fixture.ts` and exports `fixture: DryRunFixture`
 * (`export const fixture = …` or `module.exports = { fixture }` — the sweep loads it through vitest).
 */
export interface DryRunFixture {
  /** Command path (relative to the exchange, e.g. `order create`) → full argv that should reach the dry-run preview. */
  args?: Record<string, string[]>;
  /**
   * Canned replies for reads a write command does before its preview (positions, open orders, …).
   * Never applied to a state-changing request: those are always blocked and reported.
   */
  responses?: Array<{ match: RegExp; method?: string; /** Also match the request body (e.g. `/"type":"clearinghouseState"/` on a shared POST /info). */ bodyMatch?: RegExp; status?: number; body: unknown }>;
  /** POST endpoints that only read (e.g. an info endpoint). Each entry needs a comment saying why it is read-only. */
  readPost?: RegExp[];
  /** Command path → reason it cannot reach the preview in the sweep (e.g. needs a live private read). Keep this short. */
  skip?: Record<string, string>;
  /** Override the generated defaults. */
  profile?: { symbol?: string; asset?: string; address?: string; env?: Record<string, string> };
}
