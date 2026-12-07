import { ActionableError } from '../core/errors';
import type { ExchangeModule } from '../core/types';
import { isAccountVariable, isEnvironmentVariable, isReservedVariable, runtimeExchanges, runtimeSlotOfVariable, type BotCatalog, type SettingInfo } from './catalog';
import { botStatus, maskValues, readLog, readRun, tidyLogs, writeSettingsFile, type BotState } from './launch';
import { isValidBotName } from './paths';
import { accountChoices, isCredentialName, looksSecret, planBot, type AccountChoice } from './plan';
import { catalogOf as strategiesOf } from './describe';
import { currentRuntime, readDownloadState } from './runtime';
import { deleteBot, findBot, isBotLabel, listBots, saveBot, suggestBotName, type BotDefinition } from './store';

/**
 * What the bot settings page shows and stores, as plain data. A bot is a name, a strategy, the account (profile) of
 * each exchange it trades on, and settings. No key is here: an account is named, and shown by a key identifier's
 * ends — the keys themselves are looked up in the profile when a bot starts. The page changes definitions and
 * setting files, and shows what a bot printed with its keys masked. Starting and stopping is `control.ts`.
 */

/** A problem with what the page sent; answered with 400, the message, and the settings or account slots it is about. */
export class BotInputError extends Error {
  constructor(
    message: string,
    public readonly fields: string[] = [],
  ) {
    super(message);
  }
}
/** The page's copy of a bot is not the bot as it is now; answered with 409: the page shows the bot again before anything is saved. */
export class BotConflictError extends BotInputError {}

export interface BotRow {
  name: string;
  /** What the person calls it; the name is what commands use. */
  label?: string;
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
  /**
   * The strategies of the bot program, when it came with a list of them: what the page offers to choose from, the
   * accounts each one trades with (the exchanges, nothing of an account), and the settings its own sample names —
   * with what they mean and a value to start from.
   */
  strategies: StrategyOption[];
  bots: BotRow[];
}

/** A setting as the page is told of it: what it means, a value to start from, and how to ask for it (`SettingInfo`). */
export type StrategySetting = Pick<SettingInfo, 'name' | 'description' | 'default' | 'example' | 'type' | 'choices' | 'required' | 'group' | 'unit' | 'range' | 'min' | 'max' | 'minExclusive' | 'maxExclusive' | 'integer' | 'list' | 'requires' | 'change'>;

export interface StrategyOption {
  id: string;
  title?: string;
  description?: string;
  caution?: string;
  accounts: Array<{ slot: string; exchange: string; optional?: boolean }>;
  settings: StrategySetting[];
  /** Whether a setting the list does not name is passed on (with a warning) or refused. */
  openSettings: boolean;
}

function catalogOf(): { runtime?: BotsState['runtime']; catalog?: BotCatalog } {
  const runtime = currentRuntime();
  if (!runtime) return {};
  const catalog = strategiesOf(runtime);
  return { runtime: { version: runtime.version, hasCatalog: !catalog.absent }, catalog };
}

/** Whether a start of this bot is waiting for a download of the bot program. */
export function startPending(name: string): boolean {
  const download = readDownloadState();
  return download?.state === 'downloading' && download.startsBot === name;
}

const rowOf = (def: BotDefinition): BotRow => ({
  name: def.name,
  ...(def.label ? { label: def.label } : {}),
  strategy: def.strategy,
  accounts: def.accounts,
  settings: def.settings,
  state: startPending(def.name) ? 'starting' : botStatus(def.name).state,
  updatedAt: def.updatedAt,
});

export function describeBots(modules: ExchangeModule[]): BotsState {
  const { runtime, catalog } = catalogOf();
  const bots = listBots();
  for (const def of bots) tidyLogs(def.name); // output older than the days kept goes, also of a bot that is not running
  // the exchanges the program's own list takes accounts of, and those it takes without a list
  const named = catalog && !catalog.absent ? catalog.strategies.flatMap((s) => s.accounts.map((a) => a.exchange)) : [];
  const exchanges = [...new Set([...runtimeExchanges(), ...named])]
    .sort()
    .map((id) => modules.find((m) => m.id === id))
    .filter((m): m is ExchangeModule => !!m)
    .map((m) => ({ id: m.id, name: m.name, accounts: accountChoices(m, bots) }));
  // Only what the CLI can run, with an account of every exchange it knows; and of a strategy's settings the ones its
  // sample names (those have a description or a value to start from) — the rest stay settable by name.
  const strategies: StrategyOption[] =
    catalog && !catalog.absent
      ? catalog.strategies
          .filter((s) => !s.unsupported)
          .map((s) => ({
            id: s.id,
            ...(s.title ? { title: s.title } : {}),
            ...(s.description ? { description: s.description } : {}),
            ...(s.caution ? { caution: s.caution } : {}),
            accounts: s.accounts.map((a) => ({ slot: a.slot, exchange: a.exchange, ...(a.optional ? { optional: true } : {}) })),
            settings: s.settings
              .filter((x) => x.description !== undefined || x.example !== undefined || x.required)
              .map((x) => {
                const { name, description, default: fallback, example, type, choices, required, group, unit, range, min, max, minExclusive, maxExclusive, integer, list, requires, change } = x;
                return Object.fromEntries(Object.entries({ name, description, default: fallback, example, type, choices, required, group, unit, range, min, max, minExclusive, maxExclusive, integer, list, requires, change }).filter(([, v]) => v !== undefined && v !== false)) as StrategySetting;
              }),
            openSettings: s.openSettings,
          }))
      : [];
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
export function saveBotFromPage(modules: ExchangeModule[], body: Record<string, unknown>, opts: { changeRunning?: boolean } = {}): SaveBotResult {
  const { catalog } = catalogOf();
  if (!catalog) throw new BotInputError('the bot program is not installed yet: run `2oolkit bot install --yes` first');
  const create = body.create === true;
  // What the person calls the bot. A new bot may come with that alone: its name — what commands use — is then made
  // from the strategy (`grid-v2-1`).
  const label = body.label === undefined || (typeof body.label === 'string' && body.label.trim() === '') ? undefined : body.label;
  if (label !== undefined && !isBotLabel(label)) throw new BotInputError('the bot’s label: up to 60 characters of plain text');
  const given = body.name === undefined || body.name === '' ? undefined : body.name;
  if (given === undefined && !(create && typeof body.strategy === 'string' && /^[A-Za-z0-9_ -]{2,64}$/.test(body.strategy))) throw new BotInputError('which bot? A name is missing');
  const name = given ?? suggestBotName(String(body.strategy).trim().toUpperCase().replace(/[ -]+/g, '_'));
  if (typeof name !== 'string' || !isValidBotName(name)) throw new BotInputError('bot name: 1-32 lowercase letters, digits, "_" or "-", starting with a letter or digit');
  const accounts = record(body.accounts, 'accounts');
  const settings = record(body.settings, 'settings');
  const bots = listBots();
  const current = findBot(name);
  if (create && current) throw new BotInputError(`a bot named "${name}" already exists: choose another name, or edit that one`);
  if (!create && !current) throw new BotInputError(`there is no bot named "${name}"`);
  if (current) {
    if (startPending(name)) throw new BotInputError(`bot ${name} is being started (a newer bot program is downloaded first): change it when it runs`);
    // The page sends the whole of a bot. From a page that has not seen the bot as it is now, that would undo what was
    // changed elsewhere meanwhile (a terminal, an AI tool) — on a running bot, at its next checkpoint.
    if (body.updatedAt !== current.updatedAt) throw new BotConflictError(`bot ${name} was changed elsewhere since this page read it; the page now shows it as it is — look, and save again`);
    // A running bot reads its settings at its next checkpoint: a change is a change to what it trades now. That is
    // as much as a start, and is done only from a page that may start bots (`allowControl`).
    if (opts.changeRunning === false && botStatus(name).state === 'running') {
      throw new BotInputError(`bot ${name} is running, and this page was opened without the right to change a running bot: change it in a terminal (2oolkit bot edit ${name}) or stop it first`);
    }
  }
  const strategy = create ? body.strategy : current!.strategy;
  if (typeof strategy !== 'string' || strategy.trim() === '') throw new BotInputError('which strategy? Enter its name (what TRADING_TYPE is set to)');
  try {
    // For a bot that exists the page's accounts and settings are the whole of them: what it no longer lists goes.
    const kept: BotDefinition | undefined = current ? { ...current, accounts: {}, settings: {} } : undefined;
    const plan = planBot({ strategy, accounts, settings }, { catalog, modules, bots, ...(kept ? { current: kept } : {}) });
    if (plan.needs.length) throw new BotInputError(plan.needs.map((n) => `${n.name}: ${n.reason}`).join(' · '), plan.needs.map((n) => n.name));
    const now = new Date().toISOString();
    const def: BotDefinition = { name, strategy: plan.strategy.id, accounts: plan.accounts, settings: plan.settings, ...(label !== undefined ? { label: label.trim() } : {}), createdAt: current?.createdAt ?? now, updatedAt: now };
    saveBot(def);
    writeSettingsFile(def);
    return { bot: rowOf(def), created: !current, warnings: plan.warnings };
  } catch (err) {
    if (err instanceof BotInputError) throw err;
    // the settings and accounts the refusal names, so the page can mark them
    if (err instanceof ActionableError) {
      const named = [...Object.keys(settings), ...Object.keys(accounts)].filter((n) => new RegExp(`(^|[^A-Za-z0-9_-])${n.replace(/[^A-Za-z0-9_-]/g, '')}($|[^A-Za-z0-9_-])`).test(err.message));
      throw new BotInputError(err.hint ? `${err.message} (${err.hint})` : err.message, named);
    }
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

export interface BotMonitor {
  name: string;
  state: BotState | 'starting';
  /** When the bot's definition was last written: what a start from the page is held to. */
  updatedAt: string;
  pid?: number;
  startedAt?: string;
  uptimeSeconds?: number;
  /** The bot program version it runs with. */
  version?: string;
  /** The last lines it printed, keys masked — or none, with the reason, when a key in them could not be masked. */
  lines: string[];
  withheld?: string;
}

/**
 * What the page showed of a bot is the bot as it is now — asked before a start: a bot that was changed elsewhere
 * since (other accounts, other settings) is not the one the person agreed to start.
 */
export function assertUnchanged(name: unknown, updatedAt: unknown): BotDefinition {
  if (typeof name !== 'string' || !isValidBotName(name)) throw new BotInputError(`there is no bot named ${JSON.stringify(name)}`);
  const def = findBot(name);
  if (!def) throw new BotInputError(`there is no bot named ${JSON.stringify(name)}`);
  if (startPending(name)) throw new BotInputError(`bot ${name} is being started (a newer bot program is downloaded first): look again when it runs`);
  if (updatedAt !== def.updatedAt) throw new BotConflictError(`bot ${name} was changed elsewhere since this page read it; the page now shows it as it is — look, and start it again`);
  return def;
}

/**
 * The values a monitor masks a bot's output with, kept by the page session that asks: a page watching a chatty bot
 * asks every few seconds, and the keys are not read from the secret store each time. An entry belongs to one run of
 * the bot with one definition — a restart or a change reads them again — and lasts `MASK_KEEP_MS` at most; that
 * they could not be read is kept a minute (no lines are kept with it). The values stay in the memory of this process
 * for the session only.
 */
export type MaskCache = Map<string, { key: string; at: number; values: string[]; withheld?: string }>;
const MASK_KEEP_MS = 5 * 60_000;
const WITHHELD_KEEP_MS = 60_000;

function outputOf(def: BotDefinition, modules: ExchangeModule[], lines: number, cache?: MaskCache, now: number = Date.now()): { lines: string[]; withheld?: string } {
  const key = `${readRun(def.name)?.startedAt ?? ''}|${def.updatedAt}`;
  const kept = cache?.get(def.name);
  let values: string[];
  if (kept && kept.key === key && kept.withheld !== undefined && now - kept.at < WITHHELD_KEEP_MS) return { lines: [], withheld: kept.withheld };
  if (kept && kept.key === key && kept.withheld === undefined && now - kept.at < MASK_KEEP_MS) values = kept.values;
  else {
    const mask = maskValues(def, modules);
    if ('withheld' in mask) {
      // asked again a minute later, not at every look: reading a locked keychain may ask the person each time
      cache?.set(def.name, { key, at: now, values: [], withheld: mask.withheld });
      return { lines: [], withheld: mask.withheld };
    }
    values = mask.values;
    cache?.set(def.name, { key, at: now, values });
  }
  return { lines: readLog(def.name, lines, values).lines };
}

/** What a person watching a bot sees: whether it runs, since when, and the last lines it printed (through `showableLog`). */
export function monitorBot(modules: ExchangeModule[], name: unknown, lines = 120, cache?: MaskCache): BotMonitor {
  if (typeof name !== 'string' || !isValidBotName(name)) throw new BotInputError(`there is no bot named ${JSON.stringify(name)}`);
  const def = findBot(name);
  if (!def) throw new BotInputError(`there is no bot named ${JSON.stringify(name)}`);
  const status = botStatus(name);
  const log: { lines: string[]; withheld?: string } = lines > 0 ? outputOf(def, modules, Math.min(lines, 400), cache) : { lines: [] };
  return {
    name,
    state: startPending(name) ? 'starting' : status.state,
    updatedAt: def.updatedAt,
    ...(status.pid !== undefined ? { pid: status.pid } : {}),
    ...(status.startedAt ? { startedAt: status.startedAt } : {}),
    ...(status.uptimeSeconds !== undefined ? { uptimeSeconds: status.uptimeSeconds } : {}),
    ...(status.version ? { version: status.version } : {}),
    lines: log.lines,
    ...(log.withheld ? { withheld: log.withheld } : {}),
  };
}
