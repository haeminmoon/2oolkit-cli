import type { DryRunFixture } from '../../../__tests__/dry-run-types';

/**
 * Kiwoom dry-run sweep fixture. Every Kiwoom write builds its body offline (no private read before the preview),
 * so only argv the generator cannot guess is listed here: US commands need a US ticker and an exchange code
 * (ND/NY/NA), fractional buys need a 1,000-won-step amount, and the generic `api` command needs a write TR id.
 */
const US = ['--symbol', 'AAPL', '--exchange', 'ND'];

export const fixture: DryRunFixture = {
  args: {
    'frac buy': ['--symbol', '005930', '--amount', '5000'],
    'us buy': [...US, '--qty', '1', '--price', '190.25'],
    'us sell': [...US, '--qty', '1', '--type', 'stop', '--trigger-price', '180'],
    'us modify': ['--order-id', '0000123', ...US, '--price', '191'],
    'us cancel': ['--order-id', '0000123', ...US],
    'us reserve buy': [...US, '--qty', '1', '--price', '190'],
    'us reserve sell': [...US, '--qty', '1', '--type', 'moc', '--kind', 'period-fixed', '--start', '20261207', '--end', '20261211'],
    'us reserve cancel': ['--reservation-no', '26', '--date', '20261207', ...US],
    api: ['kt10000', '--params', '{"dmst_stex_tp":"KRX","stk_cd":"005930","ord_qty":"1","ord_uv":"70000","trde_tp":"0","cond_uv":""}'],
  },
};
