import type { DryRunFixture } from '../../../__tests__/dry-run-types';
import { alphaFixture } from './fixture-parts/alpha';
import { botFixture } from './fixture-parts/bot';
import { coreFixture } from './fixture-parts/core';
import { eventFixture } from './fixture-parts/event';
import { rfqFixture } from './fixture-parts/rfq';

/** Dry-run sweep fixture (src/__tests__/dry-run-sweep.test.ts): one part per product line, merged here. */
const parts: DryRunFixture[] = [coreFixture, rfqFixture, eventFixture, botFixture, alphaFixture];

export const fixture: DryRunFixture = {
  args: Object.assign({}, ...parts.map((p) => p.args ?? {})),
  responses: parts.flatMap((p) => p.responses ?? []),
  readPost: parts.flatMap((p) => p.readPost ?? []),
  skip: Object.assign({}, ...parts.map((p) => p.skip ?? {})),
};
