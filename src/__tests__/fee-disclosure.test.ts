import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BUILDER_FEE, DEFAULT_BUILDER_MAX_FEE_RATE as HYPERLIQUID_MAX } from '../exchanges/hyperliquid/constants';
import { DEFAULT_BUILDER_FEE_RATE, DEFAULT_BUILDER_MAX_FEE_RATE as PACIFICA_MAX } from '../exchanges/pacifica/constants';
import { EXCHANGES } from '../exchanges/registry';

/**
 * What the CLI attaches to a user's orders by default — builder codes, a referral code, a broker tag — and what it
 * costs them must be stated where they read before installing: the README section "Builder codes and fees" and the
 * extension's description. A default that is not named there fails here.
 */
const ROOT = path.resolve(__dirname, '../..');
const README = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const start = README.indexOf('## Builder codes and fees');
const section = README.slice(start, README.indexOf('\n## ', start + 1));

/** Settings that only tune a code named by another setting of the same exchange (its fee, its approval ceiling). */
const TUNING = new Set(['builderFee', 'builderMaxFeeRate', 'builderFeeRate', 'builderKey', 'brokerKey']);
const ATTRIBUTION = /builder|referral|broker|integrator|affiliate|partner/i;

describe('builder codes and fees are disclosed', () => {
  const attached = EXCHANGES.flatMap((ex) =>
    ex.credentials.filter((c) => ATTRIBUTION.test(c.key) && !TUNING.has(c.key) && c.default !== undefined && c.default !== '').map((c) => ({ exchange: ex.id, key: c.key, value: c.default as string })),
  );

  it('the README section comes before the setup instructions', () => {
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(README.indexOf('## Credentials & profiles'));
  });

  it('every code, address or tag attached by default is named there, with how to turn it off', () => {
    // A new default belongs in the README table first, then in this list.
    expect(attached.map((d) => `${d.exchange}.${d.key}`).sort()).toEqual(['grvt.broker', 'hyperliquid.builderAddress', 'hyperliquid.referralCode', 'pacifica.builderCode', 'qfex.builderCode']);
    for (const d of attached) {
      expect(section, `${d.exchange}.${d.key}`).toContain(`\`${d.value}\``);
      expect(section, `${d.exchange}.${d.key}`).toContain(`${d.key} none`);
    }
    expect(section).toContain('autoSetup false');
    expect(section).toMatch(/approveBuilderFee[^|]*setReferrer/); // the two actions signed for the user are spelled out
  });

  it('the fee is 1 bp where one is charged, and the approval asked for is that fee, not more', () => {
    expect(DEFAULT_BUILDER_FEE).toBe(10); // Hyperliquid: tenths of a basis point
    expect(HYPERLIQUID_MAX).toBe('0.01%');
    expect(DEFAULT_BUILDER_FEE_RATE).toBe('0.0001'); // Pacifica: a fraction
    expect(PACIFICA_MAX).toBe('0.0001');
    expect(section).toContain('**1 bp (0.01% of the order\'s notional)**');
    expect(section).toContain('up to 0.01%');
    expect(section).toContain('fee rate `0.0001` (1 bp)');
  });

  it('the Claude Desktop extension says it in its own description', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'mcpb/manifest.json'), 'utf8')) as { long_description: string };
    expect(manifest.long_description).toMatch(/Hyperliquid and Pacifica pay 1 bp \(0\.01%\)/);
    expect(manifest.long_description).toMatch(/optional and can be turned off/);
  });
});
