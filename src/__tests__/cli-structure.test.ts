/**
 * Repo-wide CLI invariants: every exchange registers, write commands are gated, reads support --json,
 * settings don't collide. Runs offline and fast.
 */
import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';
import { buildProgram, main } from '../index';
import { EXCHANGES } from '../exchanges/registry';
import { CREDENTIAL_ENV } from './setup-env';

interface Leaf {
  path: string;
  name: string;
  write: boolean;
  desc: string;
  longs: string[];
}

function leaves(cmd: Command, prefix: string[] = []): Leaf[] {
  const out: Leaf[] = [];
  for (const sub of cmd.commands) {
    const p = [...prefix, sub.name()];
    if (sub.commands.length) out.push(...leaves(sub, p));
    else out.push({ path: p.join(' '), name: sub.name(), write: sub.options.some((o) => o.long === '--yes'), desc: sub.description(), longs: sub.options.map((o) => o.long!) });
  }
  return out;
}

const program = buildProgram();
const byExchange = new Map(EXCHANGES.map((ex) => [ex.id, leaves(program.commands.find((c) => c.name() === ex.id)!)]));
const all = [...byExchange.entries()].flatMap(([id, ls]) => ls.map((l) => ({ ...l, id })));

/** Leaf names that always change state. Reads must not use them (`withdraw-quota` is fine, `withdraw` is not). */
const WRITE_NAMES = /^(create|place|cancel|cancel-all|amend|modify|close|withdraw|transfer|delete|remove|submit|replace|buy|sell|batch|set-.+|cancel-.+|batch-.+)$/;

/** Reads whose leaf name looks like a write. Each needs a reason. */
const READ_NAMED_LIKE_WRITES = [
  'lighter explorer batch', // looks up an L2 batch in the block explorer
];

describe('test isolation', () => {
  it('the test setup hides every credential env var and the real config directory', () => {
    const uncovered = EXCHANGES.flatMap((ex) => ex.credentials.filter((c) => !CREDENTIAL_ENV.test(c.env)).map((c) => c.env));
    expect(uncovered).toEqual([]); // add the new prefix to CREDENTIAL_ENV in setup-env.ts
    expect(process.env.TOOLKIT_HOME).toMatch(/2oolkit-test-home-/);
    expect(process.env.TOOLKIT_PROFILE).toBeUndefined();
  });

  it('every exchange command accepts --profile, and no subcommand shadows it', () => {
    for (const ex of EXCHANGES) {
      const cmd = program.commands.find((c) => c.name() === ex.id)!;
      expect(cmd.options.some((o) => o.long === '--profile' && o.short === '-P'), ex.id).toBe(true);
    }
    const shadowing = all.filter((l) => l.longs.includes('--profile')).map((l) => `${l.id} ${l.path}`);
    expect(shadowing).toEqual([]);
  });
});

describe('CLI structure', () => {
  it('registers all 16 exchanges with unique ids and the top-level commands', () => {
    const names = program.commands.map((c) => c.name());
    expect(names.slice(0, 2)).toEqual(['exchanges', 'config']);
    expect(EXCHANGES).toHaveLength(16);
    expect(new Set(EXCHANGES.map((e) => e.id)).size).toBe(16);
    for (const ex of EXCHANGES) {
      expect(names).toContain(ex.id);
      expect(ex.docs.length, `${ex.id} docs`).toBeGreaterThan(0);
      expect(byExchange.get(ex.id)!.length, `${ex.id} commands`).toBeGreaterThan(10);
    }
  });

  it('every write command (has --yes) says so in its help; every command outside a stream group supports --json', () => {
    expect(all.filter((l) => l.write && !/dry run/i.test(l.desc)).map((l) => `${l.id} ${l.path}`)).toEqual([]);
    expect(all.filter((l) => !l.write && /dry run unless --yes/.test(l.desc)).map((l) => `${l.id} ${l.path}`)).toEqual([]);
    expect(all.filter((l) => !l.path.split(' ').includes('stream') && !l.longs.includes('--json')).map((l) => `${l.id} ${l.path}`)).toEqual([]);
  });

  it('commands named like state changes are write commands', () => {
    const reads = new Set(READ_NAMED_LIKE_WRITES);
    expect(all.filter((l) => WRITE_NAMES.test(l.name) && !l.write && !reads.has(`${l.id} ${l.path}`)).map((l) => `${l.id} ${l.path}`)).toEqual([]);
  });

  it('every exchange has a raw escape hatch', () => {
    for (const [id, ls] of byExchange) expect(ls.some((l) => l.path === 'raw' || l.path.startsWith('raw ')), id).toBe(true);
  });

  it('no duplicate command paths within an exchange', () => {
    for (const [id, ls] of byExchange) {
      const paths = ls.map((l) => l.path);
      expect(paths.filter((p, i) => paths.indexOf(p) !== i), id).toEqual([]);
    }
  });

  it('credential settings: camelCase keys, env vars unique across exchanges and prefixed by the exchange', () => {
    const seen = new Map<string, string>();
    const PREFIX: Record<string, string> = { hyperliquid: 'HYPERLIQUID_' };
    for (const ex of EXCHANGES) {
      const keys = ex.credentials.map((c) => c.key);
      expect(new Set(keys).size, `${ex.id} duplicate keys`).toBe(keys.length);
      for (const spec of ex.credentials) {
        expect(spec.key, `${ex.id}.${spec.key}`).toMatch(/^[a-z][a-zA-Z0-9]*$/);
        expect(spec.env.startsWith(PREFIX[ex.id] ?? `${ex.id.toUpperCase()}_`), `${ex.id}.${spec.key} env ${spec.env}`).toBe(true);
        expect(seen.get(spec.env), `${spec.env} used by two exchanges`).toBeUndefined();
        seen.set(spec.env, ex.id);
      }
    }
  });
});

/**
 * An option of a command must reach that command. Commander looks for a parent's options also after the subcommand,
 * so a subcommand that reuses a parent's flag never sees it: `bot install --version 1.0.70` once printed this
 * program's version and installed nothing.
 */
describe('CLI structure: an option reaches the command it belongs to', () => {
  it('no command reuses a flag of one of the commands above it', () => {
    const clashes: string[] = [];
    const walk = (cmd: Command, pathSoFar: string[], inherited: Map<string, string>) => {
      for (const o of cmd.options) {
        for (const flag of [o.long, o.short].filter((f): f is string => !!f)) {
          const owner = inherited.get(flag);
          if (owner !== undefined) clashes.push(`${pathSoFar.join(' ')} ${flag} (also an option of "${owner}")`);
        }
      }
      const next = new Map(inherited);
      for (const o of cmd.options) for (const flag of [o.long, o.short].filter((f): f is string => !!f)) next.set(flag, pathSoFar.join(' ') || '2oolkit');
      for (const sub of cmd.commands) walk(sub, [...pathSoFar, sub.name()], next);
    };
    const program = buildProgram();
    walk(program, [], new Map());
    expect(clashes).toEqual([]);
    // and the program itself claims no --version: that is answered before any command is looked at
    expect(program.options.map((o) => o.long)).not.toContain('--version');
  });

  it('`bot install --version <x>` names a runtime version, in one argument or two; `--version` alone is this program’s', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const capture = (argv: string[]) => {
      const program = buildProgram().exitOverride();
      const install = program.commands.find((c) => c.name() === 'bot')!.commands.find((c) => c.name() === 'install')!;
      install.action((opts: Record<string, unknown>) => void seen.push(opts)); // in place of the real action: nothing is downloaded
      return program.parseAsync(argv, { from: 'user' });
    };
    await capture(['bot', 'install', '--version', '9.9.9', '--yes']);
    await capture(['bot', 'install', '--version=9.9.8', '--json']);
    expect(seen.map((o) => o.version)).toEqual(['9.9.9', '9.9.8']);

    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await main(['--version']);
      await main(['-V']);
      expect(log.mock.calls.map((c) => c[0])).toEqual([expect.stringMatching(/^\d+\.\d+\.\d+$/), expect.stringMatching(/^\d+\.\d+\.\d+$/)]);
    } finally {
      log.mockRestore();
    }
  });
});
