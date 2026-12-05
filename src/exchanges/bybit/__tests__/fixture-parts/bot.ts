import type { DryRunFixture } from '../../../../__tests__/dry-run-types';

/** Dry-run sweep entries for the bot commands. */
export const botFixture: DryRunFixture = {
  args: {
    'bot futures-combo create': [
      '--leverage',
      '3',
      '--init-margin',
      '1000',
      '--adjust-mode',
      'time-or-percent',
      '--adjust-interval',
      '4H',
      '--adjust-percent',
      '0.05',
      '--symbols',
      'BTCUSDT:0.5:long,ETHUSDT:0.5:short',
    ],
    'bot dca create': ['--quote-coin', 'USDT', '--frequency', '1h', '--pairs', 'BTC:10,ETH:5', '--max-invest', '2000'],
  },
};
