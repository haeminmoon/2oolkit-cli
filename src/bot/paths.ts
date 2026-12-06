import * as fs from 'fs';
import * as path from 'path';
import { getConfigDir } from '../core/config';
import { ActionableError } from '../core/errors';

/**
 * Everything about bots lives under `<config dir>/bots/`:
 *
 *   runtime/<version>/    the downloaded executable, its strategy catalog and `runtime.json`
 *   runtime/current.json  which version new starts use
 *   instances/<name>/     one bot: `bot.json` (strategy, accounts by profile name, settings — never a key),
 *                         `run.json` (the last start), `work/` (the folder the runtime runs in), `logs/`
 */
export function botsRoot(): string {
  return path.join(getConfigDir(), 'bots');
}

export function runtimeRoot(): string {
  return path.join(botsRoot(), 'runtime');
}

export function instancesRoot(): string {
  return path.join(botsRoot(), 'instances');
}

const BOT_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function isValidBotName(name: string): boolean {
  return BOT_NAME.test(name);
}

export function validateBotName(name: string): string {
  if (!BOT_NAME.test(name)) throw new ActionableError(`invalid bot name "${name}"`, 'use 1-32 lowercase letters, digits, "_" or "-"');
  return name;
}

export function botDir(name: string): string {
  return path.join(instancesRoot(), validateBotName(name));
}

/** Owner-only directory (the folders hold settings, logs and what the runtime writes about an account). */
export function ensurePrivateDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Write a small file atomically with owner-only permissions. */
export function writePrivateFile(file: string, content: string): void {
  ensurePrivateDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function readJsonFile<T>(file: string): T | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new ActionableError(`cannot read ${file}: ${(err as Error).message}`);
  }
  try {
    return JSON.parse(text) as T;
  } catch (err) {
    throw new ActionableError(`${file} is not valid JSON: ${(err as Error).message}`, 'move the file away and create the bot again');
  }
}
