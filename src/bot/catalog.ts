import { ActionableError } from '../core/errors';

/**
 * The strategy catalog of one bot runtime version: which strategies the executable contains and, for each, the
 * accounts it trades with and the settings it reads. It ships with the runtime release; the CLI knows the format,
 * never a strategy.
 *
 * The runtime is one executable for every strategy: a setting (`TRADING_TYPE`) selects which one runs, and everything
 * else it needs arrives as variables — settings from a file next to it, credentials from its environment.
 */
export const CATALOG_FORMAT = 1;

export type StrategyKind = 'trading' | 'simulator' | 'monitor';
export type SettingType = 'string' | 'number' | 'boolean' | 'list';

export interface SettingInfo {
  /** Variable the runtime reads, e.g. `TRADING_MARGIN`. */
  name: string;
  type?: SettingType;
  /** What the runtime uses when the setting is absent. */
  default?: string;
  /** The runtime refuses to start without it. */
  required?: boolean;
  /** No default is known: worth asking the user. */
  ask?: boolean;
  description?: string;
  choices?: string[];
}

/** One account a strategy trades with: a profile of `exchange`, handed over as the variables in `env`. */
export interface AccountSlot {
  /** `okx`, or `okx-a` / `okx-b` when the strategy uses two accounts of one exchange. */
  slot: string;
  exchange: string;
  optional?: boolean;
  /** Credential key of the profile → variable of the runtime, e.g. `{ apiKey: 'OKX_API_KEY_A' }`. */
  env: Record<string, string>;
}

export interface StrategyInfo {
  /** The `TRADING_TYPE` value. */
  id: string;
  title?: string;
  description?: string;
  kind: StrategyKind;
  /** Exchanges involved, for search. */
  exchanges: string[];
  accounts: AccountSlot[];
  settings: SettingInfo[];
  /** Secrets the runtime can read that no profile holds: listed for diagnosis, never supplied. */
  unmanagedSecrets: string[];
  /** The runtime also reads names this catalog could not enumerate: an unknown setting is passed on with a warning. */
  openSettings: boolean;
  /** Set when the strategy cannot be run through the CLI, with the reason. */
  unsupported?: string;
}

export interface BotCatalog {
  format: typeof CATALOG_FORMAT;
  /** Runtime version the catalog describes. */
  version: string;
  strategies: StrategyInfo[];
}

const STRATEGY_ID = /^[A-Z][A-Z0-9_]{1,63}$/;
const VARIABLE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SLOT = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const EXCHANGE = /^[a-z0-9]{1,32}$/;
const CREDENTIAL_KEY = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
export const RUNTIME_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;

const RESERVED = new Set([
  // set by the launcher
  'TRADING_TYPE', 'AUTO_UPDATE', 'ROOT_PATH', 'PORT',
  // what a process is, on any system: passed through from the user's own environment, never from a catalog or a setting
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'TMPDIR', 'TEMP', 'TMP', 'TZ', 'LANG', 'LANGUAGE', 'IFS', 'ENV', 'CDPATH', 'ZDOTDIR',
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'HOMEDRIVE', 'HOMEPATH', 'SYSTEMDRIVE', 'USERNAME', 'OS',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  // where its traffic goes and which certificates it trusts
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'FTP_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE',
  // options read by interpreters and tools it may start
  'BASH_ENV', 'BASHOPTS', 'SHELLOPTS', 'PROMPT_COMMAND', 'PS4', 'GLOBIGNORE', 'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'RUBYOPT', 'RUBYLIB', 'PERL5OPT', 'PERL5LIB', 'PERLLIB',
]);

const RESERVED_PREFIX = /^(NODE_|LD_|DYLD_|TOOLKIT_|ELECTRON_|NPM_|LC_|PYTHON|GIT_|CURL_|OPENSSL_|SSH_|GCONV_|XDG_)/;

/**
 * Names the launcher sets itself, or that change how a process starts, where its traffic goes, or what the programs
 * it starts do. A catalog is downloaded data and a setting comes from whoever asked: neither may use one of these, as
 * a setting or as the destination of a credential. Compared without regard to case — Windows does not distinguish.
 */
export function isReservedVariable(name: string): boolean {
  const upper = name.toUpperCase();
  return RESERVED.has(upper) || RESERVED_PREFIX.test(upper);
}

/**
 * Names that say they hold a secret. A strategy's settings are stored in plain files and shown in previews, so a
 * catalog may not list one of these as a setting. ("TOKEN" alone is not in it: in trading a token is also a coin.
 * For a name no catalog lists, `plan.ts` is stricter.)
 */
export const SECRET_LIKE =
  /(SECRET|PRIVATE|PASSPHRASE|PASSWORD|PASSWD|MNEMONIC|SEED_?PHRASE|API_?KEY|ACCESS_?KEY|SIGNING_?KEY|COOKIE|CREDENTIAL|(AUTH|ACCESS|API|BEARER|REFRESH|SESSION|BOT|NOTIFY)_?TOKEN)/i;

/** Variable prefixes the runtime uses for an exchange besides the one of the exchange's own settings. */
const EXTRA_PREFIXES: Record<string, string[]> = { hyperliquid: ['HL_'] };

/**
 * Whether a catalog may have the credential `spec` of `exchange` delivered in `variable`.
 *
 * The catalog says which variable each credential of an account lands in, and a catalog is a downloaded file. Left
 * free, it could put a secret key into a variable the runtime shows somewhere — a display name, a message it sends.
 * So a credential is delivered only in a variable named after its own exchange, and a secret only in a variable
 * whose name says it is one.
 */
export function credentialDestinationProblem(exchange: string, spec: { key: string; env: string; secret?: boolean }, variable: string): string | undefined {
  const own = `${spec.env.split('_')[0]}_`;
  const prefixes = [own, ...(EXTRA_PREFIXES[exchange] ?? [])];
  if (!prefixes.some((p) => variable.toUpperCase().startsWith(p))) return `${exchange}.${spec.key} may only be delivered in a variable named ${prefixes.map((p) => `${p}…`).join(' or ')}, not ${variable}`;
  if (spec.secret && !/(SECRET|PRIVATE|PASSPHRASE|PASSWORD|KEY|TOKEN)/i.test(variable)) return `${exchange}.${spec.key} is a secret and may only be delivered in a variable whose name says so, not ${variable}`;
  return undefined;
}

function fail(source: string, where: string, problem: string): never {
  throw new ActionableError(`${source}: ${where}: ${problem}`, 'the strategy catalog does not match this version of 2oolkit; update 2oolkit or install another runtime version');
}

/**
 * Text of a catalog: a string of limited length without anything a terminal or a reader would act on instead of
 * showing (control characters — line breaks included —, line separators, direction overrides). Catalog text is
 * printed in a terminal and handed to an AI model.
 */
function str(v: unknown, max = 2_000): v is string {
  return typeof v === 'string' && v.length <= max && !UNPRINTABLE.test(v);
}
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

/** Validate downloaded catalog data. Unknown fields are ignored; anything malformed is an error, never skipped. */
export function parseCatalog(value: unknown, source: string): BotCatalog {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(source, 'catalog', 'not an object');
  const c = value as Record<string, unknown>;
  if (c.format !== CATALOG_FORMAT) fail(source, 'format', `expected ${CATALOG_FORMAT}, got ${JSON.stringify(c.format)}`);
  if (!str(c.version) || !RUNTIME_VERSION.test(c.version)) fail(source, 'version', 'expected a version such as 1.2.3');
  if (!Array.isArray(c.strategies) || c.strategies.length > 2_000) fail(source, 'strategies', 'expected a list');
  const seen = new Set<string>();
  const strategies = c.strategies.map((raw, i): StrategyInfo => {
    if (raw === null || typeof raw !== 'object') fail(source, `strategies[${i}]`, 'not an object');
    const s = raw as Record<string, unknown>;
    if (!str(s.id) || !STRATEGY_ID.test(s.id)) fail(source, `strategies[${i}].id`, 'expected an upper-case name such as GRID_V2');
    const at = `strategy ${s.id}`;
    if (seen.has(s.id)) fail(source, at, 'listed twice');
    seen.add(s.id);
    const kind = s.kind === undefined ? 'trading' : s.kind;
    if (kind !== 'trading' && kind !== 'simulator' && kind !== 'monitor') fail(source, `${at}.kind`, 'expected trading, simulator or monitor');
    const list = (name: string, v: unknown, max: number): unknown[] => {
      if (v === undefined) return [];
      if (!Array.isArray(v) || v.length > max) fail(source, `${at}.${name}`, 'expected a list');
      return v;
    };
    const names = new Set<string>();
    const variable = (where: string, v: unknown): string => {
      if (!str(v) || !VARIABLE.test(v)) fail(source, `${at}.${where}`, `not a variable name: ${JSON.stringify(v)}`);
      if (isReservedVariable(v)) fail(source, `${at}.${where}`, `${v} is reserved`);
      return v;
    };

    const slots = new Set<string>();
    const accounts = list('accounts', s.accounts, 16).map((rawSlot, j): AccountSlot => {
      const a = (rawSlot ?? {}) as Record<string, unknown>;
      if (!str(a.slot, 40) || !SLOT.test(a.slot)) fail(source, `${at}.accounts[${j}].slot`, 'expected a name such as "okx" or "okx-a"');
      if (slots.has(a.slot)) fail(source, `${at}.accounts`, `slot ${a.slot} listed twice`);
      slots.add(a.slot);
      if (!str(a.exchange) || !EXCHANGE.test(a.exchange)) fail(source, `${at}.accounts[${j}].exchange`, 'expected an exchange id');
      if (a.env === null || typeof a.env !== 'object' || Array.isArray(a.env)) fail(source, `${at}.accounts[${j}].env`, 'expected an object');
      const env: Record<string, string> = {};
      for (const [key, target] of Object.entries(a.env as Record<string, unknown>)) {
        if (!CREDENTIAL_KEY.test(key)) fail(source, `${at}.accounts[${j}].env`, `not a credential key: ${JSON.stringify(key)}`);
        env[key] = variable(`accounts[${j}].env.${key}`, target);
      }
      if (Object.keys(env).length === 0) fail(source, `${at}.accounts[${j}].env`, 'empty');
      return { slot: a.slot, exchange: a.exchange, ...(a.optional === true ? { optional: true } : {}), env };
    });
    const credentialVariables = new Set(accounts.flatMap((a) => Object.values(a.env)));

    const settings = list('settings', s.settings, 500).map((rawSetting, j): SettingInfo => {
      const x = (rawSetting ?? {}) as Record<string, unknown>;
      const name = variable(`settings[${j}].name`, x.name);
      if (names.has(name)) fail(source, `${at}.settings`, `${name} listed twice`);
      if (credentialVariables.has(name)) fail(source, `${at}.settings`, `${name} is also a credential of an account`);
      if (SECRET_LIKE.test(name)) fail(source, `${at}.settings`, `${name} looks like a secret: settings are stored and shown in plain text`);
      names.add(name);
      if (x.type !== undefined && x.type !== 'string' && x.type !== 'number' && x.type !== 'boolean' && x.type !== 'list') fail(source, `${at}.settings.${name}.type`, 'unknown type');
      if (x.default !== undefined && !str(x.default, 200)) fail(source, `${at}.settings.${name}.default`, 'expected text');
      if (x.description !== undefined && !str(x.description)) fail(source, `${at}.settings.${name}.description`, 'expected text');
      const choices = x.choices === undefined ? undefined : list(`settings.${name}.choices`, x.choices, 100);
      if (choices && !choices.every((ch) => str(ch, 200))) fail(source, `${at}.settings.${name}.choices`, 'expected a list of text');
      return {
        name,
        ...(x.type !== undefined ? { type: x.type } : {}),
        ...(x.default !== undefined ? { default: x.default } : {}),
        ...(x.required === true ? { required: true } : {}),
        ...(x.ask === true ? { ask: true } : {}),
        ...(x.description !== undefined ? { description: x.description } : {}),
        ...(choices ? { choices: choices as string[] } : {}),
      };
    });

    const exchanges = list('exchanges', s.exchanges, 32);
    if (!exchanges.every((e) => str(e) && EXCHANGE.test(e))) fail(source, `${at}.exchanges`, 'expected exchange ids');
    const unmanaged = list('unmanagedSecrets', s.unmanagedSecrets, 200);
    if (!unmanaged.every((n) => str(n) && VARIABLE.test(n))) fail(source, `${at}.unmanagedSecrets`, 'expected variable names');
    if (s.title !== undefined && !str(s.title, 200)) fail(source, `${at}.title`, 'expected text');
    if (s.description !== undefined && !str(s.description)) fail(source, `${at}.description`, 'expected text');
    if (s.unsupported !== undefined && !str(s.unsupported, 500)) fail(source, `${at}.unsupported`, 'expected text');
    return {
      id: s.id,
      ...(s.title !== undefined ? { title: s.title } : {}),
      ...(s.description !== undefined ? { description: s.description } : {}),
      kind,
      exchanges: [...new Set([...(exchanges as string[]), ...accounts.map((a) => a.exchange)])].sort(),
      accounts,
      settings,
      unmanagedSecrets: unmanaged as string[],
      openSettings: s.openSettings === true,
      ...(s.unsupported !== undefined ? { unsupported: s.unsupported } : {}),
    };
  });
  return { format: CATALOG_FORMAT, version: c.version, strategies };
}

/** `demo grid v2`, `Demo-Grid-V2` → `DEMO_GRID_V2`. */
export function normalizeStrategyId(text: string): string {
  return text
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^A-Z0-9_]/g, '');
}

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[\s_,/-]+/)
    .filter(Boolean);

/**
 * Strategies whose name or exchanges contain every word of `query` (and that involve `exchange`, when given). `v1`
 * means "the one without a version suffix", which is how first versions are named. Closest names first.
 */
export function searchStrategies(catalog: BotCatalog, filter: { exchange?: string; query?: string } = {}): StrategyInfo[] {
  const wanted = words(filter.query ?? '');
  const exchange = filter.exchange?.toLowerCase();
  const scored: Array<{ s: StrategyInfo; extra: number }> = [];
  for (const s of catalog.strategies) {
    if (exchange && !s.exchanges.includes(exchange)) continue;
    const tokens = words(s.id);
    const hasVersion = tokens.some((t) => /^v\d+$/.test(t));
    const used = new Set<string>();
    const ok = wanted.every((w) => {
      if (w === 'v1' && !tokens.includes('v1')) return !hasVersion;
      const hit = tokens.find((t) => t === w) ?? tokens.find((t) => t.startsWith(w));
      if (hit) used.add(hit);
      return !!hit || s.exchanges.includes(w);
    });
    if (ok) scored.push({ s, extra: tokens.filter((t) => !used.has(t)).length });
  }
  return scored.sort((a, b) => a.extra - b.extra || a.s.id.localeCompare(b.s.id)).map((x) => x.s);
}

/** The strategy with exactly this id (after normalising spaces, dashes and case). */
export function findStrategy(catalog: BotCatalog, id: string): StrategyInfo | undefined {
  const wanted = normalizeStrategyId(id);
  return catalog.strategies.find((s) => s.id === wanted);
}
