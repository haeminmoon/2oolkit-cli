import { DEFAULT_PROFILE, credentialSource, isSensitiveSpec, isValidProfileName, listProfiles, maskId, resolveCredentials } from '../core/config';
import { ActionableError } from '../core/errors';
import type { CredentialSpec, ExchangeModule } from '../core/types';
import { type AccountSlot, type BotCatalog, credentialDestinationProblem, environmentNotDelivered, findStrategy, isAccountVariable, isEnvironmentVariable, isReservedVariable, searchStrategies, SECRET_LIKE as SECRET_NAME, selectsEnvironment, type SettingInfo, type StrategyInfo, strategyWithoutCatalog } from './catalog';
import type { BotDefinition } from './store';

/**
 * Turns "run strategy X" into a complete bot definition — or into the list of what is still undecided. Nothing here
 * guesses: an account is filled in only when the exchange has exactly one profile with keys; with two or more the
 * caller must name one.
 */

/** One profile of an exchange as a candidate for a slot. No key is read except an identifier, which is shown masked. */
export interface AccountChoice {
  profile: string;
  /** Every credential the exchange requires is set. */
  ready: boolean;
  missing?: string[];
  /** Masked identifier (API key id, wallet address) to tell accounts apart. */
  keyId?: string;
  /** Bots already bound to this profile. */
  usedBy?: string[];
}

const IDENTIFIER_KEYS = /^(apiKey|accessKey|appKey|clientId|walletAddress|address|account|accountId|accountIndex|subAccountId)$/;

function isReady(ex: ExchangeModule, profile: string): { ready: boolean; missing: string[] } {
  const set = (c: CredentialSpec) => credentialSource(ex.id, c, profile) !== 'unset';
  const required = ex.credentials.filter((c) => c.required);
  const missing = required.filter((c) => !set(c)).map((c) => c.key);
  // an exchange with alternative keys declares none as required: at least one secret must be there
  const ready = missing.length === 0 && (required.length > 0 || ex.credentials.some((c) => c.secret && set(c)));
  return { ready, missing: missing.length || ready ? missing : ['a signing key'] };
}

/** The profiles of one exchange that could fill a slot: `default` when it holds anything, plus every named profile. */
export function accountChoices(ex: ExchangeModule, bots: BotDefinition[] = []): AccountChoice[] {
  const stored = listProfiles().filter((p) => p.exchange === ex.id);
  const names = stored.filter((p) => p.profile !== DEFAULT_PROFILE).map((p) => p.profile);
  const defaultHasSomething = stored.some((p) => p.profile === DEFAULT_PROFILE) || ex.credentials.some((c) => c.required && credentialSource(ex.id, c, DEFAULT_PROFILE) === 'env');
  return [...(defaultHasSomething ? [DEFAULT_PROFILE] : []), ...names.sort()].map((profile) => {
    const { ready, missing } = isReady(ex, profile);
    const usedBy = bots.filter((b) => Object.values(b.accounts).some((a) => a.exchange === ex.id && a.profile === profile)).map((b) => b.name);
    let keyId: string | undefined;
    if (ready) {
      const idSpec = ex.credentials.find((c) => !c.secret && IDENTIFIER_KEYS.test(c.key) && credentialSource(ex.id, c, profile) !== 'unset' && credentialSource(ex.id, c, profile) !== 'default');
      if (idSpec) keyId = maskId(resolveCredentials(ex.id, [idSpec], profile)[idSpec.key]);
    }
    return { profile, ready, ...(missing.length ? { missing } : {}), ...(keyId ? { keyId } : {}), ...(usedBy.length ? { usedBy } : {}) };
  });
}

export interface Need {
  what: 'account' | 'setting';
  /** Account slot, or setting name. */
  name: string;
  reason: string;
  exchange?: string;
  /** Profiles to choose from (account), with a masked identifier each. */
  choices?: AccountChoice[];
  /** What is known about the setting. */
  setting?: SettingInfo;
}

export interface BotRequest {
  strategy: string;
  /** Slot → profile name. */
  accounts?: Record<string, string>;
  settings?: Record<string, string>;
  unset?: string[];
}

export interface BotPlan {
  strategy: StrategyInfo;
  accounts: Record<string, { exchange: string; profile: string }>;
  /** Slots that were filled in because the exchange has a single profile with keys. */
  chosenAutomatically: string[];
  settings: Record<string, string>;
  /** What must be decided before the bot can be created; empty when the plan is complete. */
  needs: Need[];
  /** Settings without a known default that were left unset: worth asking about, not blocking. */
  unsetWithoutDefault: SettingInfo[];
  warnings: string[];
}

const VARIABLE = /^[A-Z][A-Z0-9_]{0,63}$/;
/** A name that may hold a secret, for a setting no catalog lists: the catalog's rule, plus KEY, TOKEN, PK or SK as a word. */
/**
 * For a name no catalog lists the net is wide: a setting is stored in plain files, shown in previews and returned
 * to an AI tool, so whatever may be a key, a password, a seed, a login or an address that carries one is not taken
 * as a setting. A word of the list counts at a word boundary and may carry a number (`KEY1`, `SECRET2`).
 */
const SECRET_WORD =
  /(^|_)(KEYS?|APPKEY|APIKEY|TOKENS?|PK|SK|PEM|CERT|PASS|PASSPHASE|PWD|PIN|SEED|JWT|AUTH|OTP|TOTP|2FA|SESSION|SIGNATURE|WEBHOOK|WALLET|LOGIN)\d*(_|$)/i;
const SECRET_ADDRESS = /(^|_)(RPC|WEBHOOK|WS|WSS)_?(URL|URI)$/i;
const SECRET_LIKE = { test: (name: string) => SECRET_NAME.test(name) || SECRET_WORD.test(name) || SECRET_ADDRESS.test(name) };
/** Whether a setting name says that it may hold a secret: such a setting is never taken, wherever it comes from. */
export const looksSecret = (name: string): boolean => SECRET_LIKE.test(name);

/**
 * Whether a name is the environment name of an exchange credential of this program (`OKX_API_KEY`, `KIWOOM_APPKEY`,
 * an RPC address…), also with `_A` / `_B` or a number after it. A setting file that carries such a line carries a key
 * or an account's own setting; neither is a setting of a bot.
 */
export function isCredentialName(name: string, modules: ExchangeModule[]): boolean {
  const upper = name.toUpperCase();
  const base = upper.replace(/_([AB]|\d+)$/, '');
  return modules.some((m) => m.credentials.some((c) => (isSensitiveSpec(c) || !!c.endpoint) && (c.env === upper || c.env === base)));
}
export const MAX_SETTING_LENGTH = 2_000;

/**
 * The strategy a bot runs: the catalog's entry — or, for a runtime that came without a catalog, the strategy as its
 * name and the accounts named for it describe it (`slots`: `bithumb`, `grvt-a`, …).
 */
export function resolveStrategy(catalog: BotCatalog, id: string, slots: string[] = []): StrategyInfo {
  return catalog.absent ? strategyWithoutCatalog(id, slots) : requireStrategy(catalog, id);
}

/** The strategy with this id, or an error that names the closest ones. */
export function requireStrategy(catalog: BotCatalog, id: string): StrategyInfo {
  const strategy = findStrategy(catalog, id);
  if (strategy) return strategy;
  const similar = searchStrategies(catalog, { query: id }).slice(0, 12).map((s) => s.id);
  throw new ActionableError(
    `runtime ${catalog.version} has no strategy "${id}"`,
    similar.length ? `similar: ${similar.join(', ')}` : 'list them with `2oolkit bot strategies`',
  );
}

function moduleOf(modules: ExchangeModule[], slot: AccountSlot, strategy: StrategyInfo): ExchangeModule {
  const ex = modules.find((m) => m.id === slot.exchange);
  if (!ex) throw new ActionableError(`strategy ${strategy.id} trades on "${slot.exchange}", which this version of 2oolkit does not know`, 'update 2oolkit');
  const unknown = Object.keys(slot.env).filter((key) => !ex.credentials.some((c) => c.key === key));
  if (unknown.length) throw new ActionableError(`strategy ${strategy.id} expects ${slot.exchange} settings this version of 2oolkit does not have: ${unknown.join(', ')}`, 'update 2oolkit');
  for (const [key, variable] of Object.entries(slot.env)) {
    const problem = credentialDestinationProblem(ex.id, ex.credentials.find((c) => c.key === key)!, variable);
    if (problem) throw new ActionableError(`the strategy catalog is not usable for ${strategy.id}: ${problem}`, 'install the runtime again with the catalog of its own release (2oolkit bot install)');
  }
  return ex;
}

/**
 * An account that is set for a test environment is given only to a bot that will be told so. Otherwise the runtime
 * would use the real environment — with a wallet key, which is valid on both, it would trade there.
 */
function assertEnvironmentReaches(ex: ExchangeModule, slot: AccountSlot, profile: string): void {
  const specs = ex.credentials.filter((c) => selectsEnvironment(c.key));
  if (!specs.length) return;
  const lost = environmentNotDelivered(specs, slot, resolveCredentials(ex.id, specs, profile));
  if (!lost) return;
  const told = Object.keys(slot.env).filter(selectsEnvironment);
  throw new ActionableError(
    `${ex.id}:${profile} is set to ${lost}, but the bot program is not told that setting for ${ex.id} accounts: it would use the real environment with this account`,
    told.length ? `the bot program reads ${told.join(', ')} for ${ex.id}; or use an account for the real environment` : 'use an account for the real environment',
  );
}

function checkValue(setting: SettingInfo | undefined, name: string, raw: string): string {
  if (typeof raw !== 'string') throw new ActionableError(`${name}: the value must be text`);
  const value = raw.trim();
  if (value === '') throw new ActionableError(`${name}: empty value`, 'to remove a setting use --unset');
  if (value.length > MAX_SETTING_LENGTH) throw new ActionableError(`${name}: longer than ${MAX_SETTING_LENGTH} characters`);
  if (/[\r\n\0]/.test(value)) throw new ActionableError(`${name}: a setting is one line of text`);
  // the settings file is read by a dotenv parser: these cannot be written so that every version reads them back the same
  if (value.includes("'") && value.includes('"')) throw new ActionableError(`${name}: a value cannot contain both kinds of quotes`);
  if (/[\\`]/.test(value)) throw new ActionableError(`${name}: a value cannot contain a backslash or a backtick`);
  if (setting?.type === 'number' && !Number.isFinite(Number(value))) throw new ActionableError(`${name} must be a number, got "${value}"`);
  if (setting?.type === 'boolean') {
    const lower = value.toLowerCase();
    if (lower !== 'true' && lower !== 'false') throw new ActionableError(`${name} must be true or false, got "${value}"`);
    return lower;
  }
  if (setting?.choices && !setting.choices.includes(value)) throw new ActionableError(`${name} must be one of: ${setting.choices.join(', ')}`);
  return value;
}

/**
 * Resolve a request against the catalog and the profiles on this machine. `current` is the bot being changed: its
 * accounts and settings are kept unless the request replaces them.
 */
export function planBot(request: BotRequest, ctx: { catalog: BotCatalog; modules: ExchangeModule[]; bots: BotDefinition[]; current?: BotDefinition }): BotPlan {
  const strategy = resolveStrategy(ctx.catalog, request.strategy, [...Object.keys(ctx.current?.accounts ?? {}), ...Object.keys(request.accounts ?? {})]);
  if (strategy.unsupported) throw new ActionableError(`strategy ${strategy.id} cannot be run through 2oolkit: ${strategy.unsupported}`);
  const others = ctx.bots.filter((b) => b.name !== ctx.current?.name);
  const needs: Need[] = [];
  const warnings: string[] = [];
  if (ctx.catalog.absent) {
    warnings.push(`runtime ${ctx.catalog.version} came without a list of its strategies: "${strategy.id}" and the settings are passed on as given — a misspelt name or a missing setting shows only when the bot starts`);
    if (!strategy.accounts.length) warnings.push('no account was named, so the bot gets no keys. If this strategy trades, name its account: --account <exchange>=<profile>');
  }

  // accounts
  const slotNames = strategy.accounts.map((a) => a.slot);
  for (const slot of Object.keys(request.accounts ?? {})) {
    if (!slotNames.includes(slot)) {
      throw new ActionableError(`strategy ${strategy.id} has no account "${slot}"`, slotNames.length ? `its accounts: ${slotNames.join(', ')}` : 'it uses no account');
    }
  }
  const accounts: BotPlan['accounts'] = {};
  const chosenAutomatically: string[] = [];
  for (const slot of strategy.accounts) {
    const ex = moduleOf(ctx.modules, slot, strategy);
    const choices = accountChoices(ex, others);
    const given = request.accounts?.[slot.slot] ?? ctx.current?.accounts[slot.slot]?.profile;
    if (given !== undefined) {
      if (!isValidProfileName(given)) throw new ActionableError(`${slot.slot}: "${given}" is not an account name`, 'account (profile) names are 1-32 lowercase letters, digits, "_" or "-"');
      const choice = choices.find((c) => c.profile === given);
      if (!choice) {
        throw new ActionableError(`${ex.id} has no account (profile) "${given}"`, choices.length ? `registered: ${choices.map((c) => c.profile).join(', ')}` : `register keys first: 2oolkit setup ${ex.id}`);
      }
      if (!choice.ready) {
        needs.push({ what: 'account', name: slot.slot, exchange: ex.id, reason: `${ex.id}:${given} is missing ${choice.missing?.join(', ')}; register the keys, or choose another account`, choices });
        continue;
      }
      assertEnvironmentReaches(ex, slot, given);
      accounts[slot.slot] = { exchange: ex.id, profile: given };
      continue;
    }
    // an account the strategy can do without is used only when it is named: "not used" stays not used
    if (slot.optional) continue;
    const ready = choices.filter((c) => c.ready);
    const sameExchange = strategy.accounts.filter((a) => a.exchange === slot.exchange).length;
    if (ready.length === 1 && sameExchange === 1) {
      assertEnvironmentReaches(ex, slot, ready[0].profile);
      accounts[slot.slot] = { exchange: ex.id, profile: ready[0].profile };
      chosenAutomatically.push(slot.slot);
    } else if (ready.length === 0) {
      needs.push({ what: 'account', name: slot.slot, exchange: ex.id, reason: `no ${ex.id} account has keys registered on this computer`, choices });
    } else {
      needs.push({ what: 'account', name: slot.slot, exchange: ex.id, reason: sameExchange > 1 ? `this strategy uses ${sameExchange} ${ex.id} accounts: name the one for ${slot.slot}` : `${ex.id} has ${ready.length} accounts: name one`, choices });
    }
  }
  const bySlot = Object.entries(accounts);
  for (const [slot, a] of bySlot) {
    const twin = bySlot.find(([other, b]) => other < slot && b.exchange === a.exchange && b.profile === a.profile);
    if (twin) warnings.push(`${twin[0]} and ${slot} are the same account (${a.exchange}:${a.profile})`);
    const usedBy = others.filter((b) => Object.values(b.accounts).some((x) => x.exchange === a.exchange && x.profile === a.profile)).map((b) => b.name);
    if (usedBy.length) warnings.push(`${a.exchange}:${a.profile} is also the account of bot ${usedBy.join(', ')}`);
  }

  // settings
  const credentialVariables = new Set(strategy.accounts.flatMap((a) => Object.values(a.env)));
  const known = new Map(strategy.settings.map((s) => [s.name, s]));
  const settings: Record<string, string> = { ...(ctx.current?.strategy === strategy.id ? ctx.current.settings : {}) };
  for (const name of request.unset ?? []) delete settings[name];
  for (const [name, raw] of Object.entries(request.settings ?? {})) {
    if (!VARIABLE.test(name)) throw new ActionableError(`"${name}" is not a setting name`, 'setting names are upper-case, e.g. TRADING_MARGIN');
    if (isReservedVariable(name)) throw new ActionableError(`${name} is set by 2oolkit and cannot be given as a setting`);
    if (credentialVariables.has(name) || isAccountVariable(name)) throw new ActionableError(`${name} comes from the account (profile), not from a setting`, 'choose the account with --account <slot>=<profile>');
    if (isCredentialName(name, ctx.modules)) throw new ActionableError(`${name} is a key or an account setting of an exchange: it comes from the account (profile), not from a setting`, 'choose the account with --account <slot>=<profile>');
    if (isEnvironmentVariable(name)) throw new ActionableError(`${name} says which environment an account is for: that comes from the account, not from a setting`, 'use an account (profile) that is registered for that environment');
    const info = known.get(name);
    if (strategy.unmanagedSecrets.includes(name) || (!info && SECRET_LIKE.test(name))) throw new ActionableError(`${name} is a secret: it cannot be passed as a setting`, 'secrets other than exchange keys are not supported yet');
    if (!info) {
      if (!strategy.openSettings) {
        const prefix = name.split('_')[0];
        const similar = strategy.settings.filter((s) => s.name.includes(prefix)).map((s) => s.name);
        throw new ActionableError(`strategy ${strategy.id} has no setting ${name}`, similar.length ? `similar: ${similar.slice(0, 12).join(', ')}` : `list them with \`2oolkit bot strategies ${strategy.id}\``);
      }
      if (!ctx.catalog.absent) warnings.push(`${name} is not a setting the catalog lists for ${strategy.id}; it is passed on as given`);
    }
    settings[name] = checkValue(info, name, raw);
  }
  // A setting that is read only when another one has a value (`requires`) is needed only then.
  const valueOf = (name: string) => settings[name] ?? known.get(name)?.default ?? '';
  const read = (s: SettingInfo, depth = 0): boolean => {
    if (!s.requires) return true;
    const lead = known.get(s.requires.name);
    if (lead && depth < 5 && !read(lead, depth + 1)) return false;
    return valueOf(s.requires.name).toUpperCase() === s.requires.value.toUpperCase();
  };
  for (const s of strategy.settings) {
    if (s.required && settings[s.name] === undefined && s.default === undefined && read(s)) needs.push({ what: 'setting', name: s.name, reason: 'the strategy does not start without it', setting: s });
  }
  const unsetWithoutDefault = strategy.settings.filter((s) => s.ask && !s.required && settings[s.name] === undefined);

  return { strategy, accounts, chosenAutomatically, settings, needs, unsetWithoutDefault, warnings };
}

/** A strategy as shown to someone choosing one: what it needs, and which registered accounts could fill each slot. */
export function describeStrategy(strategy: StrategyInfo, modules: ExchangeModule[], bots: BotDefinition[]) {
  return {
    id: strategy.id,
    ...(strategy.title ? { title: strategy.title } : {}),
    ...(strategy.description ? { description: strategy.description } : {}),
    kind: strategy.kind,
    exchanges: strategy.exchanges,
    runnable: !strategy.unsupported,
    ...(strategy.unsupported ? { reason: strategy.unsupported } : {}),
    accounts: strategy.accounts.map((slot) => {
      const ex = modules.find((m) => m.id === slot.exchange);
      return {
        slot: slot.slot,
        exchange: slot.exchange,
        ...(slot.optional ? { optional: true } : {}),
        registered: ex ? accountChoices(ex, bots) : [],
      };
    }),
    settings: strategy.settings,
    ...(strategy.openSettings ? { note: 'the strategy may read further settings that are not listed here' } : {}),
  };
}

/** One line per strategy, for a list. */
export function summarizeStrategy(strategy: StrategyInfo) {
  return {
    id: strategy.id,
    kind: strategy.kind,
    exchanges: strategy.exchanges.join(','),
    accounts: strategy.accounts.map((a) => a.slot).join(',') || '-',
    settings: strategy.settings.length,
    runnable: strategy.unsupported ? `no: ${strategy.unsupported}` : 'yes',
  };
}
