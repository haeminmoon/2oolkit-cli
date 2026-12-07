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
  /**
   * A value people start from, as the strategy's own sample setting file has it. Shown filled in where a bot is set
   * up; it is not what the runtime uses when the setting is absent (that is `default`).
   */
  example?: string;
  /*
   * What a page needs to ask for the value in a way a person cannot get wrong. All of it is optional and only shown
   * or checked by the bot page: the runtime is the authority on what it accepts. A CLI that does not know a field
   * ignores it, so a list with these fields still reads in older versions.
   */
  /** The heading the strategy's sample puts it under ("Coins & size"). */
  group?: string;
  /** What a number is counted in: "%", "x", "minutes", "USDT". */
  unit?: string;
  /** The values it takes, in the sample's words ("> 0", "1–20"). */
  range?: string;
  /** Bounds a page can check: only where the sample's range is exactly that. */
  min?: number;
  max?: number;
  minExclusive?: boolean;
  maxExclusive?: boolean;
  /** A whole number. */
  integer?: boolean;
  /**
   * Several values in one setting (`COIN=[BTC,ETH]`): what each one is, whether the program reads them in brackets,
   * and how many there must be when that is fixed (`RSI_RANGE=[20,70]`).
   */
  list?: SettingList;
  /** Read only when another setting of the strategy has this value (`GRID_DIRECTION=TREND`). */
  requires?: { name: string; value: string };
  /** What changing it does while the bot runs. */
  change?: string;
}

export interface SettingList {
  of: 'string' | 'number';
  integer?: boolean;
  brackets?: boolean;
  count?: number;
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
  /** What a person should know before running it (its own account, what a restart does). */
  caution?: string;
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
  /**
   * The runtime was installed without a list of its strategies. A bot is then described by the person who runs it —
   * the strategy's name, the accounts, the settings (`strategyWithoutCatalog`) — and nothing can be looked up.
   */
  absent?: boolean;
}

/** What `loadCatalog` returns for a runtime that came without a catalog. */
export function absentCatalog(version: string): BotCatalog {
  return { format: CATALOG_FORMAT, version, strategies: [], absent: true };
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

/**
 * The wide net: a setting is stored in plain files, shown in previews and returned to an AI tool, so whatever may be
 * a key, a password, a seed, a login or an address that carries one is never a setting — whether a list names it as
 * one or not. A word of the list counts at a word boundary and may carry a number (`KEY1`, `SECRET2`).
 */
const SECRET_WORD =
  /(^|_)(KEYS?|APPKEY|APIKEY|TOKENS?|PK|SK|PEM|CERT|PASS|PASSPHASE|PWD|PIN|SEED|JWT|AUTH|OTP|TOTP|2FA|SESSION|SIGNATURE|WEBHOOK|WALLET|LOGIN|SIGNER)\d*(_|$)/i;
const SECRET_ADDRESS = /(^|_)(RPC|WEBHOOK|WS|WSS)_?(URL|URI)$/i;
/** The same without TOKEN: a list that names `BASE_TOKEN` and says what it is means a coin. */
const SECRET_WORD_LISTED =
  /(^|_)(KEYS?|APPKEY|APIKEY|PK|SK|PEM|CERT|PASS|PASSPHASE|PWD|PIN|SEED|JWT|AUTH|OTP|TOTP|2FA|SESSION|SIGNATURE|WEBHOOK|WALLET|LOGIN|SIGNER)\d*(_|$)/i;
/** Whether a name no list knows says that it may hold a secret (the narrow rule, then the wide one). */
export const looksSecretName = (name: string): boolean => SECRET_LIKE.test(name) || SECRET_WORD.test(name) || SECRET_ADDRESS.test(name);
/** Whether a setting a list names says that it may hold a secret: the wide rule, a token being a coin there. */
export const listedLooksSecret = (name: string): boolean => SECRET_LIKE.test(name) || SECRET_WORD_LISTED.test(name) || SECRET_ADDRESS.test(name);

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
export function credentialDestinationProblem(
  exchange: string,
  spec: { key: string; env: string; secret?: boolean },
  variable: string,
  specs: Array<{ key: string; env: string }> = [],
): string | undefined {
  const own = `${spec.env.split('_')[0]}_`;
  const prefixes = [own, ...(EXTRA_PREFIXES[exchange] ?? [])];
  if (!prefixes.some((p) => variable.toUpperCase().startsWith(p))) return `${exchange}.${spec.key} may only be delivered in a variable named ${prefixes.map((p) => `${p}…`).join(' or ')}, not ${variable}`;
  if (spec.secret && !/(SECRET|PRIVATE|PASSPHRASE|PASSWORD|KEY|TOKEN)/i.test(variable)) return `${exchange}.${spec.key} is a secret and may only be delivered in a variable whose name says so, not ${variable}`;
  // a secret in the variable another setting of the exchange is read from (the secret key as OKX_API_KEY, which a
  // program prints and sends as the key's name) is not where it belongs
  const base = variable.toUpperCase().replace(/_[AB]$/, '');
  const other = specs.find((s) => s.key !== spec.key && s.env.toUpperCase() === base);
  if (spec.secret && other) return `${exchange}.${spec.key} is a secret and may not be delivered in ${variable}, the variable of ${exchange}.${other.key}`;
  return undefined;
}

/**
 * The variables the bot runtime reads the account of each exchange from (credential key → variable). They are the
 * same for every strategy of an exchange, so a bot can be given its keys without a catalog; a catalog, when there is
 * one, says the same and is what is used. Most names are the CLI's own; the runtime's differ for Bithumb, Hyperliquid
 * and Kiwoom. An exchange that is not listed here has no strategy in the runtime.
 *
 * The table follows the runtime's releases (last checked against 1.2.2): OKX and Lighter came with 1.2; Kiwoom and
 * Pacifica are read by the releases before it. How an account says which environment it is for is passed on only
 * where the runtime reads the same setting with the same values (Bybit, GRVT, Arcus): the runtime's OKX and Lighter
 * switches take other values than this program's, so they are left out here — and an account that is set for a demo
 * or test environment is then refused for a bot (`environmentNotDelivered`) instead of being run on the real one.
 */
const RUNTIME_ACCOUNT: Record<string, Record<string, string>> = {
  arcus: { apiKey: 'ARCUS_API_KEY', secretKey: 'ARCUS_SECRET_KEY', walletPrivateKey: 'ARCUS_WALLET_PRIVATE_KEY', accountIndex: 'ARCUS_ACCOUNT_INDEX', address: 'ARCUS_ADDRESS', keyLabel: 'ARCUS_KEY_LABEL', testnet: 'ARCUS_TESTNET' },
  backpack: { apiKey: 'BACKPACK_API_KEY', secretKey: 'BACKPACK_SECRET_KEY' },
  bithumb: { accessKey: 'BITHUMB_CONNECT_KEY', secretKey: 'BITHUMB_SECRET_KEY' },
  bybit: { apiKey: 'BYBIT_API_KEY', secretKey: 'BYBIT_SECRET_KEY', testnet: 'BYBIT_TESTNET' },
  flipster: { apiKey: 'FLIPSTER_API_KEY', secretKey: 'FLIPSTER_SECRET_KEY' },
  grvt: { apiKey: 'GRVT_API_KEY', apiSecret: 'GRVT_SECRET_KEY', env: 'GRVT_ENV', subAccountId: 'GRVT_SUB_ACCOUNT_ID' },
  hyperliquid: { privateKey: 'HL_WALLET_PRIVATE_KEY', walletAddress: 'HL_WALLET_ADDRESS' },
  kiwoom: { appKey: 'KIWOOM_APP_KEY', secretKey: 'KIWOOM_SECRET_KEY' },
  lighter: { apiPrivateKey: 'LIGHTER_API_PRIVATE_KEY', accountIndex: 'LIGHTER_ACCOUNT_INDEX', apiKeyIndex: 'LIGHTER_API_KEY_INDEX' },
  okx: { apiKey: 'OKX_API_KEY', secretKey: 'OKX_SECRET_KEY', passphrase: 'OKX_PASSPHRASE' },
  pacifica: { privateKey: 'PACIFICA_WALLET_PRIVATE_KEY', account: 'PACIFICA_WALLET_ADDRESS' },
  qfex: { apiKey: 'QFEX_API_KEY', secretKey: 'QFEX_SECRET_KEY', accountId: 'QFEX_ACCOUNT_ID' },
};

/** Settings of an account that say which environment it is for: shared by two accounts of one exchange, never suffixed. */
export const selectsEnvironment = (key: string): boolean => /^(env|environment|testnet|demo)$/i.test(key);

/** Exchanges the runtime can be given an account of without a catalog. */
export const runtimeExchanges = (): string[] => Object.keys(RUNTIME_ACCOUNT).sort();

/** Every variable an account of any exchange can be delivered in (also with `_A` / `_B`): none of them is a setting. */
export function isAccountVariable(name: string): boolean {
  const base = name.toUpperCase().replace(/_[AB]$/, '');
  return Object.values(RUNTIME_ACCOUNT).some((env) => Object.values(env).includes(base) || Object.values(env).includes(name.toUpperCase()));
}

/**
 * A name by which the bot program is told which environment an exchange account is for (`GRVT_ENV`, `OKX_DEMO`,
 * `LIGHTER_TESTNET`). That comes from the account — where the table above delivers it — and is never a setting: a
 * setting of that name would point a bot at another environment than its account's keys are for.
 */
export function isEnvironmentVariable(name: string): boolean {
  // whatever exchange it names — also one this table does not know yet (a bot program that describes itself may)
  if (/^[A-Z][A-Z0-9]*_(ENV|ENVIRONMENT|TESTNET|DEMO|MAINNET)(_[AB])?$/.test(name.toUpperCase())) return true;
  const m = /^([A-Z0-9]+)_(LIVE)(_[AB])?$/.exec(name.toUpperCase());
  if (!m) return false;
  const prefixes = Object.keys(RUNTIME_ACCOUNT).flatMap((exchange) => [exchange.toUpperCase(), ...(EXTRA_PREFIXES[exchange] ?? []).map((p) => p.replace(/_$/, ''))]);
  return prefixes.includes(m[1]);
}

/**
 * The slot an account variable belongs to — `GRVT_API_KEY` is `grvt`, `GRVT_API_KEY_B` is `grvt-b` — or `undefined`
 * for a name that is none. A setting file names its accounts this way without saying so.
 */
export function runtimeSlotOfVariable(name: string): string | undefined {
  const upper = name.toUpperCase();
  for (const [exchange, env] of Object.entries(RUNTIME_ACCOUNT)) {
    for (const variable of Object.values(env)) {
      if (upper === variable) return exchange;
      const suffix = /^(.*)_([AB])$/.exec(upper);
      if (suffix && suffix[1] === variable) return `${exchange}-${suffix[2].toLowerCase()}`;
    }
  }
  return undefined;
}

/**
 * The account slot of `slot` (`bithumb`, or `grvt-a` / `grvt-b` for two accounts of one exchange) as the runtime
 * reads it. With two accounts each one's variables end in `_A` / `_B`; the environment setting is one for both.
 */
export function runtimeSlot(slot: string): AccountSlot {
  const m = /^([a-z0-9]{1,32})(?:-([ab]))?$/.exec(slot);
  const env = m ? RUNTIME_ACCOUNT[m[1]] : undefined;
  if (!m || !env) {
    throw new ActionableError(
      `"${slot}" is not an account the bot program reads`,
      `name the exchange, e.g. --account bithumb=<profile> (two accounts of one exchange: grvt-a, grvt-b). Exchanges: ${runtimeExchanges().join(', ')}`,
    );
  }
  const suffix = m[2] ? `_${m[2].toUpperCase()}` : '';
  return { slot, exchange: m[1], env: Object.fromEntries(Object.entries(env).map(([key, variable]) => [key, selectsEnvironment(key) ? variable : `${variable}${suffix}`])) };
}

/**
 * An account can be set for a test environment. A runtime that is not told so — the slot carries no variable for that
 * setting — would use the real one, and where the same key is valid on both (a wallet key) it would trade there.
 * Returns the setting that would not arrive, as `name=value`.
 */
export function environmentNotDelivered(specs: Array<{ key: string; default?: string }>, slot: AccountSlot, values: Record<string, string | undefined>): string | undefined {
  for (const spec of specs) {
    if (!selectsEnvironment(spec.key) || slot.env[spec.key] !== undefined) continue;
    const value = values[spec.key]?.trim();
    if (!value || value === spec.default || /^(false|0|no|off)$/i.test(value)) continue;
    return `${spec.key}=${value}`;
  }
  return undefined;
}

/**
 * A strategy of a runtime that came without a catalog: its name is taken as given and its accounts are the ones the
 * person named. What it needs is not known here — a misspelt name or a missing setting shows when the bot starts.
 */
export function strategyWithoutCatalog(id: string, slots: string[]): StrategyInfo {
  // taken as written (letters, digits, spaces, "_" and "-"): with no list to compare it with, nothing else is tidied away
  const name = /^[A-Za-z0-9_ -]{2,64}$/.test(id) ? normalizeStrategyId(id) : '';
  if (!STRATEGY_ID.test(name)) throw new ActionableError(`"${id}" is not a strategy name`, 'a strategy name is what TRADING_TYPE is set to, e.g. GRID_V2');
  const accounts = [...new Set(slots)].sort().map(runtimeSlot);
  return { id: name, kind: 'trading', exchanges: [...new Set(accounts.map((a) => a.exchange))], accounts, settings: [], unmanagedSecrets: [], openSettings: true };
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

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The fields of a setting that only shape how a page asks for it; each checked like the rest of downloaded data. */
function presentation(x: Record<string, unknown>, fail: (field: string, why: string) => never): Partial<SettingInfo> {
  const out: Partial<SettingInfo> = {};
  for (const [field, max] of [['group', 80], ['unit', 24], ['range', 300], ['change', 1_000]] as const) {
    const v = x[field];
    if (v === undefined) continue;
    if (!str(v, max) || v.trim() === '') fail(field, 'expected text');
    out[field] = v;
  }
  for (const field of ['min', 'max'] as const) {
    const v = x[field];
    if (v === undefined) continue;
    if (!finite(v)) fail(field, 'expected a number');
    out[field] = v;
  }
  if (out.min !== undefined && out.max !== undefined && out.min > out.max) fail('max', 'below min');
  for (const field of ['minExclusive', 'maxExclusive', 'integer'] as const) {
    const v = x[field];
    if (v === undefined) continue;
    if (typeof v !== 'boolean') fail(field, 'expected true or false');
    if (v) out[field] = true;
  }
  if (x.list !== undefined) {
    const l = x.list as Record<string, unknown> | null;
    if (l === null || typeof l !== 'object' || Array.isArray(l) || (l.of !== 'string' && l.of !== 'number')) fail('list', 'expected { of: "string" | "number" }');
    for (const field of ['integer', 'brackets'] as const) if (l[field] !== undefined && typeof l[field] !== 'boolean') fail(`list.${field}`, 'expected true or false');
    if (l.count !== undefined && (!Number.isInteger(l.count) || (l.count as number) < 1 || (l.count as number) > 20)) fail('list.count', 'expected a whole number from 1 to 20');
    out.list = { of: l.of as 'string' | 'number', ...(l.integer === true ? { integer: true } : {}), ...(l.brackets === true ? { brackets: true } : {}), ...(l.count !== undefined ? { count: l.count as number } : {}) };
  }
  if (x.requires !== undefined) {
    const r = x.requires as Record<string, unknown> | null;
    if (r === null || typeof r !== 'object' || typeof r.name !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(r.name) || !str(r.value, 100)) fail('requires', 'expected { name, value }');
    out.requires = { name: r.name as string, value: r.value as string };
  }
  return out;
}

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
      if (listedLooksSecret(name)) fail(source, `${at}.settings`, `${name} looks like a secret: settings are stored and shown in plain text`);
      names.add(name);
      if (x.type !== undefined && x.type !== 'string' && x.type !== 'number' && x.type !== 'boolean' && x.type !== 'list') fail(source, `${at}.settings.${name}.type`, 'unknown type');
      if (x.default !== undefined && !str(x.default, 200)) fail(source, `${at}.settings.${name}.default`, 'expected text');
      if (x.description !== undefined && !str(x.description)) fail(source, `${at}.settings.${name}.description`, 'expected text');
      if (x.example !== undefined && !str(x.example, 200)) fail(source, `${at}.settings.${name}.example`, 'expected text');
      const shown = presentation(x, (field, why) => fail(source, `${at}.settings.${name}.${field}`, why));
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
        ...(x.example !== undefined ? { example: x.example } : {}),
        ...shown,
      };
    });
    // a condition names another setting of the same strategy, or it is no condition a page could follow
    for (const setting of settings) {
      if (setting.requires && (setting.requires.name === setting.name || !names.has(setting.requires.name))) fail(source, `${at}.settings.${setting.name}.requires`, `${setting.requires.name} is not a setting of this strategy`);
    }

    const exchanges = list('exchanges', s.exchanges, 32);
    if (!exchanges.every((e) => str(e) && EXCHANGE.test(e))) fail(source, `${at}.exchanges`, 'expected exchange ids');
    const unmanaged = list('unmanagedSecrets', s.unmanagedSecrets, 200);
    if (!unmanaged.every((n) => str(n) && VARIABLE.test(n))) fail(source, `${at}.unmanagedSecrets`, 'expected variable names');
    if (s.title !== undefined && !str(s.title, 200)) fail(source, `${at}.title`, 'expected text');
    if (s.description !== undefined && !str(s.description)) fail(source, `${at}.description`, 'expected text');
    if (s.caution !== undefined && !str(s.caution)) fail(source, `${at}.caution`, 'expected text');
    if (s.unsupported !== undefined && !str(s.unsupported, 500)) fail(source, `${at}.unsupported`, 'expected text');
    return {
      id: s.id,
      ...(s.title !== undefined ? { title: s.title } : {}),
      ...(s.description !== undefined ? { description: s.description } : {}),
      ...(s.caution !== undefined ? { caution: s.caution } : {}),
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
