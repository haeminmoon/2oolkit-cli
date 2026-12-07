import * as fs from 'fs';
import * as path from 'path';
import { ActionableError } from '../core/errors';
import { botDir, instancesRoot, isValidBotName, readJsonFile, validateBotName, writePrivateFile } from './paths';

/**
 * One bot: a name bound to a strategy, the account (profile) of each slot, and its settings. It holds profile names,
 * never a credential — keys are looked up in the profile at every start.
 */
export interface BotDefinition {
  name: string;
  /** Strategy id of the runtime catalog. */
  strategy: string;
  /** Slot → the profile that fills it. */
  accounts: Record<string, { exchange: string; profile: string }>;
  /** Setting name → value, as text. */
  settings: Record<string, string>;
  /** What the person calls this bot ("BTC grid, small"): shown next to its name, used nowhere else. */
  label?: string;
  createdAt: string;
  updatedAt: string;
}

const definitionFile = (name: string) => path.join(botDir(name), 'bot.json');

function check(name: string, raw: BotDefinition | undefined): BotDefinition | undefined {
  if (!raw) return undefined;
  const ok =
    raw.name === name &&
    typeof raw.strategy === 'string' &&
    raw.accounts !== null &&
    typeof raw.accounts === 'object' &&
    Object.values(raw.accounts).every((a) => a && typeof a.exchange === 'string' && typeof a.profile === 'string') &&
    raw.settings !== null &&
    typeof raw.settings === 'object' &&
    Object.values(raw.settings).every((v) => typeof v === 'string');
  if (!ok) throw new ActionableError(`${definitionFile(name)} is not a bot definition`, `remove it with \`2oolkit bot remove ${name} --yes\` and create the bot again`);
  if (raw.label !== undefined && !isBotLabel(raw.label)) delete raw.label; // shown to a person: plain text or nothing
  return raw;
}

/** What a person may call a bot: up to 60 characters of plain text (nothing a terminal or a page would act on). */
export function isBotLabel(value: unknown): value is string {
  // eslint-disable-next-line no-control-regex
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 60 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(value);
}

export function findBot(name: string): BotDefinition | undefined {
  return check(validateBotName(name), readJsonFile<BotDefinition>(definitionFile(name)));
}

export function loadBot(name: string): BotDefinition {
  const def = findBot(name);
  if (!def) throw new ActionableError(`there is no bot named "${name}"`, '2oolkit bot list');
  return def;
}

export function listBots(): BotDefinition[] {
  let names: string[];
  try {
    names = fs.readdirSync(instancesRoot());
  } catch {
    return [];
  }
  return names
    .filter(isValidBotName)
    .sort()
    .map((name) => findBot(name))
    .filter((d): d is BotDefinition => !!d);
}

export function saveBot(def: BotDefinition): void {
  writePrivateFile(definitionFile(def.name), `${JSON.stringify(def, null, 2)}\n`);
}

/** Delete the bot's folder: definition, settings file, logs and whatever the runtime wrote there. */
/**
 * Delete a bot's folder. A program that was stopped a moment ago can hold its folder a little longer (Windows does
 * not let go of the folder a process ran in until the process is fully gone), so the removal is tried for a few
 * seconds before it is reported as failed — with the folder named, so that nothing is left half-deleted unnoticed.
 */
export function deleteBot(name: string): void {
  const dir = botDir(name);
  const giveUp = Date.now() + 4_000;
  for (;;) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if (Date.now() > giveUp) {
        throw new ActionableError(`bot ${name} could not be removed completely: ${(err as NodeJS.ErrnoException).code ?? 'error'} on ${dir}`, 'a program may still be using that folder; try again in a moment');
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150); // a short pause, then again
    }
  }
}

/** Names of the bots bound to one profile (whether running or not). */
export function botsUsingProfile(exchange: string, profile: string): string[] {
  return listBots()
    .filter((d) => Object.values(d.accounts).some((a) => a.exchange === exchange && a.profile === profile))
    .map((d) => d.name);
}

/**
 * Refuse to delete or rename a profile that a bot is bound to: the bot would start with nothing, or — if a profile of
 * that name is created again later — with another account than the one the user chose for it.
 */
export function assertProfileUnused(exchange: string, profile: string, what: 'delete' | 'rename'): void {
  const bots = botsUsingProfile(exchange, profile);
  if (!bots.length) return;
  throw new ActionableError(
    `${exchange}:${profile} is the account of bot ${bots.join(', ')}; it cannot be ${what}d while a bot is bound to it`,
    `point the bot at another account (2oolkit bot set ${bots[0]} --account <slot>=<profile>) or remove the bot (2oolkit bot remove ${bots[0]})`,
  );
}

/** A name for a new bot of `strategy` that is not taken: `grid-v2-1`, `grid-v2-2`, … */
export function suggestBotName(strategy: string): string {
  // a name starts with a letter or a digit, whatever the strategy's name starts with
  const base = strategy.toLowerCase().replace(/[^a-z0-9_-]/g, '').replace(/_/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 26) || 'bot';
  const taken = new Set(listBots().map((d) => d.name));
  for (let i = 1; ; i++) {
    const name = `${base}-${i}`;
    if (!taken.has(name)) return name;
  }
}
