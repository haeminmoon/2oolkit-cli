import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askProgram, catalogOf, ensureDescribed } from '../describe';
import { runtimeRoot } from '../paths';
import { currentRuntime, fetchRelease, installRuntime, runtimeDir } from '../runtime';
import { TEST_REPO, fakeReleaseServer, tempHome, type Describe } from './fixture';

/**
 * The bot program describes itself (`--describe-strategies`): the CLI asks the program it installed, keeps what it
 * printed, and reads that through the rules of any strategy list, strategy by strategy. The program is the stand-in,
 * in each of the ways a real one can answer.
 */
let home: string;
beforeEach(() => {
  home = tempHome('bot-describe-');
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

const install = async (describe: Describe) => {
  fs.rmSync(path.join(home, 'bots'), { recursive: true, force: true });
  const server = fakeReleaseServer({ describe });
  await installRuntime({ release: await fetchRelease({ repo: TEST_REPO, fetchImpl: server.fetchImpl }), fetchImpl: server.fetchImpl });
  return currentRuntime()!;
};
const leftovers = () => fs.readdirSync(runtimeRoot()).filter((e) => e.includes('.describe-'));
const answerFile = () => path.join(runtimeDir('9.9.9'), 'described.json');
const kept = () => JSON.parse(fs.readFileSync(answerFile(), 'utf8')) as { sha256: string; cli: string; answer: Record<string, unknown> | null };

describe('a bot program that describes itself', () => {
  it('is asked once; what it printed is kept, and read as a list for the version installed', async () => {
    const runtime = await install('list');
    expect(catalogOf(runtime).absent).toBe(true); // not asked yet: nothing is known
    await ensureDescribed(runtime);
    const catalog = catalogOf(runtime);
    expect(catalog.absent).toBeFalsy();
    expect(catalog.version).toBe('9.9.9'); // the version installed — not the number the program printed (0.0.1)
    expect(catalog.strategies.find((s) => s.id === 'DEMO_MULTI')!.settings.find((x) => x.name === 'COIN')).toMatchObject({ list: { of: 'string', brackets: true }, example: '[BTC,ETH]' });
    // kept as it was printed (a newer CLI reads the same answer with its own rules), with what was asked and by whom
    expect(kept()).toMatchObject({ sha256: runtime.sha256, cli: expect.stringMatching(/^\d+\.\d+\.\d+/), answer: { format: 1, version: '0.0.1' } });
    const first = fs.statSync(answerFile()).mtimeMs;
    await ensureDescribed(runtime);
    expect(fs.statSync(answerFile()).mtimeMs).toBe(first); // not asked again
    expect(leftovers()).toEqual([]);
  });

  it('is asked with no key, its updating off, from a folder that holds nothing but itself', async () => {
    const runtime = await install('list');
    process.env.OKX_API_KEY = 'made-up-okx-key-of-the-shell-0001';
    process.env.TRADING_TYPE = 'DEMO_GRID';
    try {
      const said = await askProgram(runtime);
      expect(said.kind).toBe('answer');
      const seen = (said as unknown as { value: { seen: { env: string[]; autoUpdate: string; files: string[] } } }).value.seen;
      expect(seen.env).not.toContain('OKX_API_KEY'); // not this shell's keys
      expect(seen.env).not.toContain('TRADING_TYPE'); // nothing to start
      expect(seen.autoUpdate).toBe('false');
      expect(seen.files).toEqual([runtime.asset]); // no setting file next to it
      expect(leftovers()).toEqual([]);
    } finally {
      delete process.env.OKX_API_KEY;
      delete process.env.TRADING_TYPE;
    }
  });

  it('a strategy described in a way this version cannot use is offered as not runnable; the rest of the list stays', async () => {
    const runtime = await install('malformed');
    await ensureDescribed(runtime);
    const catalog = catalogOf(runtime);
    expect(catalog.absent).toBeFalsy();
    expect(catalog.strategies.find((s) => s.id === 'DEMO_BAD')).toMatchObject({ settings: [], accounts: [], unsupported: expect.stringMatching(/^its description is not one this version of 2oolkit can use \(.*NODE_OPTIONS is reserved.*\); update 2oolkit$/) });
    expect(catalog.strategies.find((s) => s.id === 'DEMO_GRID')!.unsupported).toBeUndefined();
  });

  it('a program from before it ran and said nothing: remembered for this program and this CLI version — asked again by another', async () => {
    const runtime = await install('none');
    await ensureDescribed(runtime);
    expect(catalogOf(runtime).absent).toBe(true);
    expect(kept()).toMatchObject({ sha256: runtime.sha256, answer: null });
    const first = fs.statSync(answerFile()).mtimeMs;
    await ensureDescribed(runtime);
    expect(fs.statSync(answerFile()).mtimeMs).toBe(first);
    // another version of the CLI asks again (it may read what this one could not)
    fs.writeFileSync(answerFile(), JSON.stringify({ ...kept(), cli: '0.0.0' }));
    await ensureDescribed(runtime);
    expect(kept().cli).not.toBe('0.0.0');
  });

  it('one that does not answer in time is ended, and asked again next time — nothing is remembered of it', async () => {
    const runtime = await install('hang');
    const started = Date.now();
    await ensureDescribed(runtime, 1_500);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(fs.existsSync(answerFile())).toBe(false);
    expect(catalogOf(runtime).absent).toBe(true);
    expect(await askProgram(runtime, 1_000)).toMatchObject({ kind: 'failed', why: 'no answer within 1 s' });
    expect(leftovers()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('one whose own program holds the output open past the time is not waited for', async () => {
    const runtime = await install('escape');
    const started = Date.now();
    expect(await askProgram(runtime, 500)).toMatchObject({ kind: 'failed', why: 'no answer within 1 s' });
    expect(Date.now() - started).toBeLessThan(6_000); // the program it left behind holds the output for 8 s
  });
});
