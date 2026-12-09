import { DEFAULT_PROFILE, credentialSource, getConfigPath, isSensitiveSpec, isValidProfileName, listProfiles, loadConfigFile, maskId, profileSection, resolveCredentials, setConfigValue, unsetConfigValue, checkEndpoint } from '../core/config';
import { assertProfileUnused } from '../bot/store';
import { ActionableError } from '../core/errors';
import { markStore, secretBackend, type SecretBackend } from '../core/secrets';
import type { CredentialSpec, ExchangeModule, KeyHelp } from '../core/types';

/**
 * What the key registration page shows and stores, as plain data. Nothing here returns a stored secret: a long secret
 * is reported by its first and last four characters (`secretEnds`), a passphrase or a short secret as present or
 * absent, a key identifier by its ends (`maskId`), and only non-sensitive settings in full.
 */

const httpsOnly = (address: unknown): string | undefined => (typeof address === 'string' && /^https:\/\/[^\s"'<>]+$/.test(address) ? address : undefined);

/** The help of an exchange as the page gets it: an address that is not plain `https` is left out, never passed on. */
export function pageHelp(help: KeyHelp | undefined): KeyHelp | undefined {
  if (!help) return undefined;
  const signup = httpsOnly(help.signup?.url);
  const manage = httpsOnly(help.manage);
  const guide = httpsOnly(help.guide);
  const out: KeyHelp = {
    ...(signup ? { signup: { url: signup, ...(help.signup?.partner ? { partner: true } : {}) } } : {}),
    ...(manage ? { manage } : {}),
    ...(guide ? { guide } : {}),
    ...(help.steps?.length ? { steps: [...help.steps] } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/** A problem with what the page sent; answered with 400 and the message. */
export class SetupInputError extends Error {}

/** `secret`: never shown. `id`: key identifier, shown masked. `setting`: plain setting (environment, host, fee code). */
export type FieldKind = 'secret' | 'id' | 'setting';

export interface FieldInfo {
  key: string;
  /** What the exchange's own key page calls the setting, where the module says so; the page derives a name otherwise. */
  label?: string;
  description: string;
  kind: FieldKind;
  required: boolean;
  /** Shown for every account. Any other setting is shown only where it holds a value; it is set in a terminal (`2oolkit config set`). */
  main: boolean;
  /** Shown as it is and never changed from the page (`isTerminalOnly`). */
  locked?: boolean;
  default?: string;
}

export interface ExchangeInfo {
  id: string;
  name: string;
  description: string;
  docs: string[];
  /** How to get the key: links to the exchange and steps. Only `https` addresses reach the page. */
  help?: KeyHelp;
  /** `default` first, then the stored named profiles. */
  profiles: Array<{ name: string; stored: boolean }>;
  fields: FieldInfo[];
}

export interface FieldStatus {
  /** Where the effective value comes from; `unset` = nothing stored and no default. */
  source: 'env' | 'keychain' | 'dpapi' | 'config' | 'default' | 'unset';
  /**
   * A setting's stored value, a key identifier's masked form (`maskId`), or a stored secret's ends (`secretEnds`):
   * never more of a secret than that, and nothing of a passphrase or a short one.
   */
  shown?: string;
}

/** The shortest secret whose ends are shown: four characters at each end are a third of it at most. */
export const SECRET_ENDS_MIN = 24;

/** Secrets whose ends are never shown, by name: what a person chose, a phrase of words, an address with a key in it. */
const NO_ENDS = /pass|pwd|pin|otp|mnemonic|seed|phrase|recovery|url|uri|endpoint|host/i;

/** Whether a secret of this name may be pictured by its ends at all — decided before anything is read from the store. */
export function mayShowEnds(spec: CredentialSpec): boolean {
  return !NO_ENDS.test(spec.key);
}

/**
 * What the page shows of a stored secret, so that a person can tell which key is stored: the first and the last four
 * characters of a key the exchange made, the rest as dots — `abcd••••••••wxyz` (`0x` is not counted). Nothing for
 * what a person chose (a passphrase, a password: often short, and the ends are much of it), for a phrase of words (a recovery phrase pasted where a key
 * goes: four letters name a word of its list), for an address with a key in it, for a value shorter than
 * `SECRET_ENDS_MIN`, or for a PEM block (its ends are the same for every key).
 */
export function secretEnds(spec: CredentialSpec, value: string | undefined): string | undefined {
  if (!value || !mayShowEnds(spec) || /\s/.test(value) || value.includes('-----') || value.includes('://')) return undefined;
  const hex = /^0x/i.test(value);
  const body = hex ? value.slice(2) : value;
  if (body.length < SECRET_ENDS_MIN) return undefined;
  return `${hex ? value.slice(0, 2) : ''}${body.slice(0, 4)}••••••••${body.slice(-4)}`;
}

export interface ProfileStatus {
  exchange: string;
  profile: string;
  /** Required settings that have no value. */
  missing: string[];
  ready: boolean;
  fields: Record<string, FieldStatus>;
}

export interface SaveResult {
  saved: string[];
  cleared: string[];
  failed: Array<{ key: string; message: string; hint?: string }>;
  status: ProfileStatus;
}

/** Longest value the page may send (an RSA-4096 PEM is about 3.3 KB). */
export const MAX_VALUE_LENGTH = 16_384;

export function fieldKind(spec: CredentialSpec): FieldKind {
  return spec.secret ? 'secret' : isSensitiveSpec(spec) ? 'id' : 'setting';
}

/**
 * Optional settings that still belong on the page, because the usual way to use the exchange needs them — what the
 * steps of the exchange's `KeyHelp` tell a person to copy: where "one of two keys" is required no single key is
 * marked `required` (Binance HMAC secret, Pacifica account key vs. agent key and the account address that goes with
 * an agent key), a Hyperliquid API wallet needs the account address next to its key, a GRVT key belongs to one
 * trading account, and an Arcus key comes with its public key and the wallet address.
 */
export const MAIN_OPTIONAL: Record<string, string[]> = {
  arcus: ['secretKey', 'apiKey', 'address'],
  binance: ['secretKey'],
  grvt: ['subAccountId'],
  hyperliquid: ['walletAddress'],
  pacifica: ['agentPrivateKey', 'account', 'privateKey'],
};

/** Exchanges whose steps name the required settings in another order than the module lists them. */
export const FIELD_ORDER: Record<string, string[]> = {
  lighter: ['apiPrivateKey', 'apiKeyIndex', 'accountIndex'],
};

/**
 * The order of the settings on the page — the order the exchange's steps name them in: the required ones (as
 * FIELD_ORDER says, else as the module lists them), then the ones of MAIN_OPTIONAL in the order written there, then
 * the rest.
 */
function pageOrder(ex: ExchangeModule): CredentialSpec[] {
  const first = FIELD_ORDER[ex.id] ?? [];
  const listed = MAIN_OPTIONAL[ex.id] ?? [];
  const rank = (spec: CredentialSpec): number =>
    first.includes(spec.key) ? first.indexOf(spec.key) : spec.required ? 100 : listed.includes(spec.key) ? 200 + listed.indexOf(spec.key) : 1_000;
  return ex.credentials.map((spec, i) => ({ spec, i })).sort((a, b) => rank(a.spec) - rank(b.spec) || a.i - b.i).map((x) => x.spec);
}

/**
 * On the page: every required setting, the ones listed in MAIN_OPTIONAL, and — for an exchange that marks no secret as
 * required and is not listed there — every secret, since one of them is needed and which one is the user's choice.
 * There is no "advanced" part (the page stays simple): environment switches, hosts,
 * fee codes and alternative key formats are set in a terminal, and the page shows such a setting only once it holds
 * a value.
 */
export function isMainField(ex: ExchangeModule, spec: CredentialSpec): boolean {
  if (spec.required) return true;
  const listed = MAIN_OPTIONAL[ex.id];
  if (listed?.includes(spec.key)) return true;
  if (ex.credentials.some((c) => c.required && c.secret)) return false;
  return !listed && !!spec.secret;
}

/**
 * Settings the page never changes, whatever a request to it says: which environment an account is for (a test
 * account turned live), where its requests go, a key read from a file, and what is attached to orders or paid to
 * someone else (builder, broker, referral and partner fees and the approval of them). They are set in a terminal
 * (`2oolkit config set`); the page shows one only where it holds a value, and then as it is.
 */
export function isTerminalOnly(spec: CredentialSpec): boolean {
  return /^(env|environment|testnet|demo)$/i.test(spec.key) || spec.endpoint !== undefined || /builder|broker|referral|integrator|autoSetup|path$|file$/i.test(spec.key);
}

/** Where secrets end up, for the page's explanation. */
export function storeInfo(): { backend: SecretBackend; path: string } {
  return { backend: secretBackend(), path: getConfigPath() };
}

export function describeExchanges(modules: ExchangeModule[]): ExchangeInfo[] {
  const config = loadConfigFile();
  const stored = listProfiles(config);
  return modules.map((ex) => {
    const named = stored.filter((p) => p.exchange === ex.id && p.profile !== DEFAULT_PROFILE).map((p) => p.profile);
    const hasAny = (profile: string) => Object.keys(config[profileSection(ex.id, profile)] ?? {}).length > 0;
    return {
      id: ex.id,
      name: ex.name,
      description: ex.description,
      docs: ex.docs,
      ...(pageHelp(ex.keyHelp) ? { help: pageHelp(ex.keyHelp) } : {}),
      profiles: [DEFAULT_PROFILE, ...named].map((name) => ({ name, stored: hasAny(name) })),
      fields: pageOrder(ex).map((spec) => ({
        key: spec.key,
        ...(spec.label ? { label: spec.label } : {}),
        description: spec.description,
        kind: fieldKind(spec),
        required: !!spec.required,
        main: isMainField(ex, spec),
        ...(isTerminalOnly(spec) ? { locked: true } : {}),
        ...(spec.default !== undefined ? { default: spec.default } : {}),
      })),
    };
  });
}

export function findModule(modules: ExchangeModule[], exchange: unknown): ExchangeModule {
  const ex = typeof exchange === 'string' ? modules.find((m) => m.id === exchange) : undefined;
  if (!ex) throw new SetupInputError(`unknown exchange ${JSON.stringify(exchange)}`);
  return ex;
}

export function checkProfile(profile: unknown): string {
  if (profile === undefined || profile === null || profile === '') return DEFAULT_PROFILE;
  if (typeof profile !== 'string' || !isValidProfileName(profile)) throw new SetupInputError('account name: use 1-32 lowercase letters, digits, "_" or "-"');
  return profile;
}

/** `pictures: false`: where each value comes from, without reading any stored key (for checks that need no more). */
export function profileStatus(ex: ExchangeModule, profile: string, pictures = true): ProfileStatus {
  const section = loadConfigFile()[profileSection(ex.id, profile)] ?? {};
  const fields: Record<string, FieldStatus> = {};
  for (const spec of ex.credentials) {
    const source = credentialSource(ex.id, spec, profile);
    const status: FieldStatus = { source };
    const kind = fieldKind(spec);
    if (kind === 'setting') {
      const raw = section[spec.key];
      const env = profile === DEFAULT_PROFILE ? process.env[spec.env] : undefined;
      if (source === 'env' && env) status.shown = env;
      else if (source === 'config' && raw) status.shown = raw;
    } else if (pictures && kind === 'id' && source !== 'unset' && source !== 'default') {
      try {
        // One spec only: reading a key identifier must not fetch the secrets stored next to it.
        status.shown = maskId(resolveCredentials(ex.id, [spec], profile)[spec.key]);
      } catch {
        // locked keychain or a profile that vanished meanwhile: report presence only
      }
    } else if (pictures && kind === 'secret' && mayShowEnds(spec) && (source === 'config' || source === 'keychain' || source === 'dpapi')) {
      try {
        const ends = secretEnds(spec, resolveCredentials(ex.id, [spec], profile)[spec.key]);
        if (ends) status.shown = ends;
      } catch {
        // as above: presence only
      }
    }
    fields[spec.key] = status;
  }
  const missing = ex.credentials.filter((c) => c.required && fields[c.key].source === 'unset').map((c) => c.key);
  return { exchange: ex.id, profile, missing, ready: missing.length === 0, fields };
}

function messageOf(err: unknown): { message: string; hint?: string } {
  if (err instanceof ActionableError) return { message: err.message, ...(err.hint ? { hint: err.hint } : {}) };
  return { message: err instanceof Error ? err.message : String(err) };
}

/**
 * Store the values the user typed. Everything is validated before the first write, so bad input stores nothing; a
 * storage failure on one key (locked keychain, value too large for one keychain item) is reported per key.
 */
export function applySave(ex: ExchangeModule, profile: string, values: unknown, clear: unknown, opts: { create?: boolean } = {}): SaveResult {
  if (values !== undefined && (values === null || typeof values !== 'object' || Array.isArray(values))) throw new SetupInputError('values must be an object of setting → value');
  if (clear !== undefined && (!Array.isArray(clear) || clear.some((k) => typeof k !== 'string'))) throw new SetupInputError('clear must be a list of setting names');
  // Only what the page shows can be changed through it: a main setting, or one that holds a value — never one that is
  // set in a terminal. A request that names another (a script with the page's token) changes nothing.
  const held = profileStatus(ex, profile, false).fields;
  // A new account never goes into one that is there: the fields of a new account show none of its keys, so nothing
  // on the screen would say that they are about to be replaced.
  if (opts.create && Object.values(held).some((f) => ['config', 'keychain', 'dpapi'].includes(String(f?.source)))) {
    throw new SetupInputError(`an account named "${profile}" is already registered for ${ex.name}: change its keys with Edit on its row`);
  }
  const specOf = (key: string): CredentialSpec => {
    const spec = ex.credentials.find((c) => c.key === key);
    if (!spec) throw new SetupInputError(`${ex.id} has no setting "${key}"`);
    const shown = isMainField(ex, spec) || ['config', 'keychain', 'dpapi', 'env'].includes(String(held[key]?.source));
    if (isTerminalOnly(spec) || !shown) throw new SetupInputError(`${key} is not changed on this page: set it in a terminal with 2oolkit config set ${ex.id} ${key}${profile === 'default' ? '' : ` --profile ${profile}`}`);
    return spec;
  };

  const writes: Array<{ spec: CredentialSpec; value: string }> = [];
  for (const [key, raw] of Object.entries((values ?? {}) as Record<string, unknown>)) {
    const spec = specOf(key);
    if (typeof raw !== 'string') throw new SetupInputError(`${key}: the value must be text`);
    const value = raw.replace(/\r\n?/g, '\n').trim();
    if (value === '') continue; // an empty field means "leave it as it is"
    if (value.length > MAX_VALUE_LENGTH) throw new SetupInputError(`${key}: the value is too long (${value.length} characters)`);
    if (markStore(value)) throw new SetupInputError(`${key}: "${value}" cannot be stored as a value`);
    // The page shows a stored key as a picture (dots, or an identifier by its ends). Whatever the page does, a
    // picture never becomes the key.
    if (isSensitiveSpec(spec) && (/[•…]/.test(value) || /^\*+$/.test(value) || value === '(not set)')) throw new SetupInputError(`${key}: that is how a stored value is shown, not a key — type the key itself`);
    try {
      checkEndpoint(ex.id, spec, value);
    } catch (err) {
      throw new SetupInputError((err as Error).message);
    }
    writes.push({ spec, value });
  }
  const clears = ((clear ?? []) as string[]).map(specOf).filter((spec) => !writes.some((w) => w.spec.key === spec.key));

  const result: Omit<SaveResult, 'status'> = { saved: [], cleared: [], failed: [] };
  for (const { spec, value } of writes) {
    try {
      setConfigValue(ex.id, spec.key, value, { profile, secret: isSensitiveSpec(spec) });
      result.saved.push(spec.key);
    } catch (err) {
      result.failed.push({ key: spec.key, ...messageOf(err) });
    }
  }
  for (const spec of clears) {
    try {
      unsetConfigValue(ex.id, spec.key, profile);
      result.cleared.push(spec.key);
    } catch (err) {
      result.failed.push({ key: spec.key, ...messageOf(err) });
    }
  }
  return { ...result, status: profileStatus(ex, profile) };
}

/** Delete every stored setting of one profile (keychain items included). */
export function removeProfile(ex: ExchangeModule, profile: string): ProfileStatus {
  try {
    assertProfileUnused(ex.id, profile, 'delete');
  } catch (err) {
    throw new SetupInputError(err instanceof ActionableError ? `${err.message} — ${err.hint}` : String(err));
  }
  unsetConfigValue(ex.id, undefined, profile);
  return profileStatus(ex, profile);
}
