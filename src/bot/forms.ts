import { ActionableError } from '../core/errors';
import type { ExchangeModule } from '../core/types';
import { isAccountVariable, isEnvironmentVariable, isReservedVariable, runtimeExchanges, runtimeSlotOfVariable, type BotCatalog } from './catalog';
import { botStatus, writeSettingsFile, type BotState } from './launch';
import { isValidBotName } from './paths';
import { accountChoices, isCredentialName, looksSecret, planBot, type AccountChoice } from './plan';
import { currentRuntime, loadCatalog, readDownloadState } from './runtime';
import { deleteBot, findBot, listBots, saveBot, type BotDefinition } from './store';

/**
 * What the bot settings page shows and stores, as plain data. A bot is a name, a strategy, the account (profile) of
 * each exchange it trades on, and settings. No key is here: an account is named, and shown by a key identifier's
 * ends — the keys themselves are looked up in the profile when a bot starts. The page changes definitions and
 * setting files; it starts and stops nothing.
 */

/** A problem with what the page sent; answered with 400 and the message. */
export class BotInputError extends Error {}
/** The page's copy of a bot is not the bot as it is now; answered with 409: the page shows the bot again before anything is saved. */
export class BotConflictError extends BotInputError {}

export interface BotRow {
  name: string;
  strategy: string;
  /** Slot (`grvt`, `grvt-a`) → exchange and profile name. */
  accounts: Record<string, { exchange: string; profile: string }>;
  settings: Record<string, string>;
  /**
   * `starting`: a start of this bot is under way (a newer bot program is being downloaded first). The start uses the
   * bot as it was when it was asked for, so nothing of it is changed until it is done.
   */
  state: BotState | 'starting';
  /** When the definition was last written: a change is taken only from a page that has seen this one. */
  updatedAt: string;
}

export interface BotsState {
  /** The installed bot program, or none: bots can be defined only for one that is there. */
  runtime?: { version: string; hasCatalog: boolean };
  /** Exchanges the bot program takes an account of, each with the accounts registered on this computer. */
  exchanges: Array<{ id: string; name: string; accounts: AccountChoice[] }>;
  /** Strategies the bot program lists, when it came with a list: names to choose from. */
  strategies: Array<{ id: string; title?: string }>;
  bots: BotRow[];
}

function catalogOf(): { runtime?: BotsState['runtime']; catalog?: BotCatalog } {
  const runtime = currentRuntime();
  if (!runtime) return {};
  const catalog = loadCatalog(runtime);
  return { runtime: { version: runtime.version, hasCatalog: !catalog.absent }, catalog };
}

/** Whether a start of this bot is waiting for a download of the bot program. */
export function startPending(name: string): boolean {
  const download = readDownloadState();
  return download?.state === 'downloading' && download.startsBot === name;
}

const rowOf = (def: BotDefinition): BotRow => ({
  name: def.name,
  strategy: def.strategy,
  accounts: def.accounts,
  settings: def.settings,
  state: startPending(def.name) ? 'starting' : botStatus(def.name).state,
  updatedAt: def.updatedAt,
});

export function describeBots(modules: ExchangeModule[]): BotsState {
  const { runtime, catalog } = catalogOf();
  const bots = listBots();
  const exchanges = runtimeExchanges()
    .map((id) => modules.find((m) => m.id === id))
    .filter((m): m is ExchangeModule => !!m)
    .map((m) => ({ id: m.id, name: m.name, accounts: accountChoices(m, bots) }));
  const strategies = catalog && !catalog.absent ? catalog.strategies.filter((s) => !s.unsupported).map((s) => ({ id: s.id, ...(s.title ? { title: s.title } : {}) })) : [];
  return { ...(runtime ? { runtime } : {}), exchanges, strategies, bots: bots.map(rowOf) };
}

/**
 * Names taken from a setting file that was pasted into the page — the names only: the page keeps the values to
 * itself and never sends a key. Says which of them are settings; which are left out because they are an account's
 * keys or may hold a secret; which say what environment an account is for (that comes from the account: the person
 * is told, so that a file written for a test environment is not quietly run on the real one); and which accounts
 * the file was written for.
 */
export function sortSettingNames(names: unknown, modules: ExchangeModule[]): { settings: string[]; leftOut: string[]; environment: string[]; slots: string[] } {
  if (!Array.isArray(names) || names.length > 500 || names.some((n) => typeof n !== 'string' || n.length > 200)) throw new BotInputError('names must be a list of setting names');
  const settings: string[] = [];
  const leftOut: string[] = [];
  const environment: string[] = [];
  const slots = new Set<string>();
  for (const name of new Set(names as string[])) {
    if (name === 'TRADING_TYPE') continue;
    const plain = /^[A-Z][A-Z0-9_]{0,63}$/.test(name);
    if (plain && isEnvironmentVariable(name)) environment.push(name);
    else if (isAccountVariable(name)) {
      leftOut.push(name);
      const slot = runtimeSlotOfVariable(name);
      if (slot) slots.add(slot);
    } else if (!plain || looksSecret(name) || isCredentialName(name, modules)) leftOut.push(plain ? name : '(a name that is not a setting name)');
    else if (!isReservedVariable(name)) settings.push(name);
  }
  // `grvt` next to `grvt-a` / `grvt-b` is the same exchange written two ways: two accounts win
  for (const slot of [...slots]) if (!slot.includes('-') && [...slots].some((other) => other.startsWith(`${slot}-`))) slots.delete(slot);
  return { settings, leftOut: [...new Set(leftOut)], environment, slots: [...slots].sort() };
}

export interface SaveBotResult {
  bot: BotRow;
  created: boolean;
  warnings: string[];
}

const record = (value: unknown, what: string): Record<string, string> => {
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.values(value).some((v) => typeof v !== 'string')) throw new BotInputError(`${what} must be an object of name → text`);
  return value as Record<string, string>;
};

/**
 * Create a bot, or replace the accounts and settings of one that exists (the page sends all of them, so a setting
 * that is no longer there is removed). Everything is checked by the same rules as `2oolkit bot create` and
 * `bot set` before anything is written; a plan with something left to decide stores nothing.
 */
export function saveBotFromPage(modules: ExchangeModule[], body: Record<string, unknown>): SaveBotResult {
  const { catalog } = catalogOf();
  if (!catalog) throw new BotInputError('the bot program is not installed yet: run `2oolkit bot install --yes` first');
  const name = body.name;
  if (typeof name !== 'string' || !isValidBotName(name)) throw new BotInputError('bot name: 1-32 lowercase letters, digits, "_" or "-", starting with a letter or digit');
  const accounts = record(body.accounts, 'accounts');
  const settings = record(body.settings, 'settings');
  const bots = listBots();
  const current = findBot(name);
  const create = body.create === true;
  if (create && current) throw new BotInputError(`a bot named "${name}" already exists: choose another name, or edit that one`);
  if (!create && !current) throw new BotInputError(`there is no bot named "${name}"`);
  if (current) {
    if (startPending(name)) throw new BotInputError(`bot ${name} is being started (a newer bot program is downloaded first): change it when it runs`);
    // The page sends the whole of a bot. From a page that has not seen the bot as it is now, that would undo what was
    // changed elsewhere meanwhile (a terminal, an AI tool) — on a running bot, at its next checkpoint.
    if (body.updatedAt !== current.updatedAt) throw new BotConflictError(`bot ${name} was changed elsewhere since this page read it; the page now shows it as it is — look, and save again`);
  }
  const strategy = create ? body.strategy : current!.strategy;
  if (typeof strategy !== 'string' || strategy.trim() === '') throw new BotInputError('which strategy? Enter its name (what TRADING_TYPE is set to)');
  try {
    // For a bot that exists the page's accounts and settings are the whole of them: what it no longer lists goes.
    const kept: BotDefinition | undefined = current ? { ...current, accounts: {}, settings: {} } : undefined;
    const plan = planBot({ strategy, accounts, settings }, { catalog, modules, bots, ...(kept ? { current: kept } : {}) });
    if (plan.needs.length) throw new BotInputError(plan.needs.map((n) => `${n.name}: ${n.reason}`).join(' · '));
    const now = new Date().toISOString();
    const def: BotDefinition = { name, strategy: plan.strategy.id, accounts: plan.accounts, settings: plan.settings, createdAt: current?.createdAt ?? now, updatedAt: now };
    saveBot(def);
    writeSettingsFile(def);
    return { bot: rowOf(def), created: !current, warnings: plan.warnings };
  } catch (err) {
    if (err instanceof BotInputError) throw err;
    if (err instanceof ActionableError) throw new BotInputError(err.hint ? `${err.message} (${err.hint})` : err.message);
    throw err;
  }
}

/** Delete a bot that is not running: its definition, settings file, logs and the files it wrote. */
export function removeBotFromPage(name: unknown): void {
  if (typeof name !== 'string' || !isValidBotName(name) || !findBot(name)) throw new BotInputError(`there is no bot named ${JSON.stringify(name)}`);
  if (startPending(name)) throw new BotInputError(`bot ${name} is being started (a newer bot program is downloaded first): stop it when it runs, then delete it`);
  if (botStatus(name).state === 'running') throw new BotInputError(`bot ${name} is running: stop it first (2oolkit bot stop ${name} --yes)`);
  deleteBot(name);
}
