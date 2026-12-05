import type { DryRunFixture } from '../../../../__tests__/dry-run-types';

/** Dry-run sweep entries for the event commands. */
export const eventFixture: DryRunFixture = {
  args: {
    'event quote': ['-s', 'ETHUSDT-28AUG26-2450-2570-OUT', '--client-id', 'sweep-quote-1', '--payout-ratio', '1.95', '--amount', '500', '--cancel-after-ms', '0'],
    'event cancel-all': ['-s', 'ETHUSDT-28AUG26-2450-2570-OUT'],
  },
};
