import { catalogOf, ensureDescribed } from '../bot/describe';
import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { Command, InvalidArgumentError, Option } from 'commander';
import { action, parseInteger, readCommand, readInputFile, writeCommand } from '../core/cli';
import { ActionableError } from '../core/errors';
import { isJson, output, toJson, type OutputOptions } from '../core/output';
import type { ExchangeModule } from '../core/types';
import { isSensitiveSpec } from '../core/config';
import { isAccountVariable, isEnvironmentVariable, isReservedVariable, normalizeStrategyId, runtimeExchanges, searchStrategies, selectsEnvironment, type BotCatalog, type StrategyInfo } from '../bot/catalog';
import { botStatus, clearStartCancel, logDays, networkWarning, reachableFromNetwork, readRun, requestStartCancel, showableLog, startBot, stopBot, takeStartCancel, tidyLogs, writeSettingsFile, type BotStatus } from '../bot/launch';
import { KEEP_DAYS } from '../bot/log-writer';
import { botDir, ensurePrivateDir, runtimeRoot, validateBotName } from '../bot/paths';
import { startPending } from '../bot/forms';
import { parseDotEnv } from './profiles';
import { accountChoices, describeStrategy, isCredentialName, looksSecret, planBot, resolveStrategy, summarizeStrategy, type BotPlan } from '../bot/plan';
import {
  currentRuntime,
  fetchRelease,
  installRuntime,
  installedRuntimes,
  isOlderVersion,
  planInstall,
  readDownloadState,
  releaseRepo,
  requireRuntime,
  runtimePinned,
  writeDownloadState,
  type DownloadState,
  type FetchLike,
  type InstallPlan,
  type ReleaseInfo,
} from '../bot/runtime';
import { deleteBot, findBot, isBotLabel, listBots, loadBot, saveBot, suggestBotName, type BotDefinition } from '../bot/store';
import { EXCHANGES } from '../exchanges/registry';
import { openInBrowser, type BrowserOpener } from '../setup/browser';
import { writePrivateFile } from '../core/files';
import { createKeySetup, describeChanges } from '../setup/launcher';
import { manualLines } from './setup';
import { startSetupSession } from '../setup/session';

export interface BotCommandDeps {
  modules: ExchangeModule[];
  /** The version of this program, shown to the bot settings page. */
  version?: string;
  /** Shows the bot settings page (default: the browser of this machine). */
  openBrowser?: BrowserOpener;
  fetchImpl?: FetchLike;
  /** How long a started bot must stay up before `start` reports success. */
  settleMs?: number;
  /** Run this CLI again, detached, with the given arguments; returns its pid. */
  spawnSelf?: (args: string[], logFile: string) => number;
  /** Which of this machine's network addresses a port answers on (default: a connect to each). */
  reachable?: (port: number) => Promise<string[]>;
}

function spawnSelfDetached(args: string[], logFile: string): number {
  const fd = fs.openSync(logFile, 'a', 0o600);
  try {
    const child = spawn(process.execPath, [...process.execArgv, process.argv[1], ...args], { detached: true, stdio: ['ignore', fd, fd], env: process.env, windowsHide: true });
    child.unref();
    return child.pid ?? -1;
  } finally {
    fs.closeSync(fd);
  }
}

type WriteOpts = OutputOptions & { yes?: boolean };

/** Print what a write command would do. Same shape as an exchange write preview: `dryRun: true`, nothing changed. */
function preview(opts: OutputOptions, body: Record<string, unknown>): void {
  if (isJson(opts)) {
    console.log(toJson({ dryRun: true, ...body, hint: 'add --yes to do it' }));
    return;
  }
  console.log('DRY RUN — nothing was changed. Add --yes to do it.');
  // a line that has nothing to say is not printed (as "note  undefined" it reads like a fault)
  output(Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)));
}

/** `--label`: what the person calls a bot. An empty one takes the label away (`bot set`). */
const labelOption = (value: string): string => {
  if (value !== '' && !isBotLabel(value)) throw new InvalidArgumentError('a label is up to 60 characters of plain text');
  return value.trim();
};
const LABEL_HELP = 'what you call this bot, e.g. "BTC grid, small" (shown next to its name)';

const pair = (what: string, pattern: RegExp) => (value: string, previous: Record<string, string> = {}) => {
  const i = value.indexOf('=');
  if (i <= 0 || !pattern.test(value.slice(0, i))) throw new InvalidArgumentError(`expected ${what}, got "${value}"`);
  return { ...previous, [value.slice(0, i)]: value.slice(i + 1) };
};
const collect = (value: string, previous: string[] = []) => [...previous, value];
const megabytes = (bytes: number) => Math.round(bytes / (1024 * 1024));
/** How long a start waits for the release server before it goes on with the installed version. */
const UPDATE_CHECK_MS = 8_000;
/** A newer release than the installed one (`plan`), or why it could not be looked for (`note`). */
interface PendingUpdate {
  release?: ReleaseInfo;
  plan?: InstallPlan;
  note?: string;
}
const percent = (s: DownloadState) => (s.totalBytes > 0 ? Math.floor((s.receivedBytes / s.totalBytes) * 100) : 0);

function downloadView(s: DownloadState | undefined) {
  if (!s) return undefined;
  return { state: s.state, version: s.version, percent: percent(s), receivedMB: megabytes(s.receivedBytes), totalMB: megabytes(s.totalBytes), updatedAt: s.updatedAt, ...(s.error ? { error: s.error } : {}) };
}

/** A plan as shown before anything is created or started: accounts by name with a masked identifier, never a key. */
function planView(name: string, plan: BotPlan, modules: ExchangeModule[], bots: BotDefinition[], runtimeVersion: string) {
  const accounts = plan.strategy.accounts.map((slot) => {
    const bound = plan.accounts[slot.slot];
    if (!bound) return { slot: slot.slot, account: null };
    const ex = modules.find((m) => m.id === bound.exchange);
    const choice = ex ? accountChoices(ex, bots).find((c) => c.profile === bound.profile) : undefined;
    // which of the account's keys the program is given: the strategy's list decides it, the person sees it
    const keys = Object.keys(slot.env)
      .filter((key) => !selectsEnvironment(key))
      .map((key) => ex?.credentials.find((c) => c.key === key))
      .filter((spec): spec is NonNullable<typeof spec> => !!spec && isSensitiveSpec(spec))
      .map((spec) => spec.label ?? spec.key);
    return {
      slot: slot.slot,
      account: `${bound.exchange}:${bound.profile}`,
      ...(choice?.keyId ? { keyId: choice.keyId } : {}),
      ...(keys.length ? { keys } : {}),
      ...(plan.chosenAutomatically.includes(slot.slot) ? { chosen: 'the only account with keys' } : {}),
    };
  });
  return {
    ready: plan.needs.length === 0,
    bot: { name, strategy: plan.strategy.id, kind: plan.strategy.kind, runtime: runtimeVersion, accounts, settings: plan.settings },
    ...(plan.needs.length ? { needs: plan.needs } : {}),
    ...(plan.unsetWithoutDefault.length ? { notSet: plan.unsetWithoutDefault.map((s) => ({ name: s.name, ...(s.type ? { type: s.type } : {}), ...(s.description ? { description: s.description } : {}) })) } : {}),
    ...(plan.warnings.length ? { warnings: plan.warnings } : {}),
  };
}

function needsError(plan: BotPlan): ActionableError {
  return new ActionableError(
    `not ready: ${plan.needs.map((n) => (n.what === 'account' ? `account ${n.name} (${n.reason})` : `setting ${n.name}`)).join('; ')}`,
    'run the command without --yes to see what is needed; choose accounts with --account <slot>=<profile>, give settings with --set NAME=VALUE',
  );
}

function statusRow(def: BotDefinition, status: BotStatus) {
  return {
    name: def.name,
    ...(def.label ? { label: def.label } : {}),
    strategy: def.strategy,
    state: status.state,
    accounts: Object.entries(def.accounts)
      .map(([slot, a]) => `${slot}=${a.exchange}:${a.profile}`)
      .join(', '),
    ...(status.state === 'running' ? { uptimeMinutes: Math.round((status.uptimeSeconds ?? 0) / 60), pid: status.pid, port: status.port } : {}),
    ...(status.startedAt ? { startedAt: status.startedAt } : {}),
    ...(status.stoppedAt ? { stoppedAt: status.stoppedAt } : {}),
    ...(status.version ? { runtime: status.version } : {}),
  };
}

/** Other running bots that trade with one of this bot's accounts. */
function runningOnSameAccounts(def: BotDefinition): string[] {
  const mine = Object.values(def.accounts).map((a) => `${a.exchange}:${a.profile}`);
  return listBots()
    .filter((b) => b.name !== def.name && Object.values(b.accounts).some((a) => mine.includes(`${a.exchange}:${a.profile}`)) && botStatus(b.name).state === 'running')
    .map((b) => b.name);
}

/** How many strategies a runtime's list has — or that it has none, which is said rather than shown as 0. */
function strategyList(catalog: BotCatalog): Record<string, unknown> {
  return catalog.absent ? { strategies: 'no list came with this runtime: name the strategy and its settings when you create a bot' } : { strategies: catalog.strategies.length };
}

/**
 * A `setting.env` as people keep it for the bot program: the strategy (`TRADING_TYPE`), its settings — and, usually,
 * the keys of the account. The keys are not taken: a bot's settings are a plain file, and its keys come from a
 * profile at each start. What was left out is reported by name, never by value.
 */
export function settingsFromFile(text: string): { strategy?: string; settings: Record<string, string>; leftOut: string[] } {
  const settings: Record<string, string> = {};
  const leftOut: string[] = [];
  let strategy: string | undefined;
  for (const { name, value } of parseDotEnv(text)) {
    if (name === 'TRADING_TYPE') strategy = value;
    else if (isAccountVariable(name) || isEnvironmentVariable(name) || isCredentialName(name, EXCHANGES) || looksSecret(name)) leftOut.push(/^[A-Z][A-Z0-9_]{0,63}$/.test(name) ? name : '(a name that is not a setting name)');
    else if (isReservedVariable(name) || value === '') continue; // set by 2oolkit itself (port, updates), or empty
    else settings[name] = value;
  }
  return { strategy, settings, leftOut: [...new Set(leftOut)] };
}

/**
 * What a start preview says about real money. The catalog's own word for a strategy ("simulator", "monitor") is
 * downloaded data: a strategy that is handed the keys of an account can place orders whatever it is called.
 */
function startNote(strategy: StrategyInfo): string | undefined {
  if (strategy.kind === 'trading') return 'this starts automated trading with real orders on the accounts above';
  if (strategy.accounts.length) return `the catalog calls this a ${strategy.kind}, but it is given the keys of the accounts above and can place real orders with them`;
  return undefined;
}

/** What a change does to a bot's settings, by name: set (new or another value) and removed. Values are settings, never keys. */
export function settingChanges(before: Record<string, string>, after: Record<string, string>): { set: Record<string, string>; removed: string[] } {
  const set = Object.fromEntries(Object.entries(after).filter(([name, value]) => before[name] !== value));
  return { set, removed: Object.keys(before).filter((name) => !(name in after)) };
}

/** A start that waits for a download uses the bot as it was when the start was asked for: until it runs, nothing of it is changed. */
function assertNotStarting(name: string): void {
  if (startPending(name)) throw new ActionableError(`bot ${name} is being started (a newer bot program is downloaded first)`, `change or remove it when it runs: 2oolkit bot status ${name}`);
}

const otherStrategy = (def: BotDefinition, given: string) =>
  new ActionableError(`bot ${def.name} runs ${def.strategy}; the text names ${normalizeStrategyId(given)}`, `a bot keeps its strategy — make another bot for another one: 2oolkit bot create <name> -s ${normalizeStrategyId(given)}`);

/**
 * A bot's settings as a person edits them: the text of a setting file. The strategy and the accounts are said in
 * comment lines — they are not changed here — and no key is in it.
 */
export function settingsText(def: BotDefinition): string {
  const accounts = Object.entries(def.accounts).map(([slot, a]) => `${slot}=${a.profile}`);
  return [
    `# Settings of bot ${def.name} (strategy ${def.strategy}). One NAME=value per line; a line that is removed removes the setting.`,
    `# Keys are not here and are not taken from here: they come from the account${accounts.length ? ` (${accounts.join(', ')})` : ''}.`,
    ...Object.keys(def.settings)
      .sort()
      .map((name) => `${name}=${def.settings[name]}`),
    '',
  ].join('\n');
}

export function registerBotCommands(program: Command, deps: BotCommandDeps = { modules: EXCHANGES }): void {
  const { modules } = deps;
  const probe = deps.reachable ?? reachableFromNetwork;
  const bot = program
    .command('bot')
    .description('Automated trading bots on this computer: install the bot runtime, bind a strategy to accounts (profiles), start, watch and stop it');

  /** Runtime, catalog and every defined bot: what almost every command starts from. */
  const context = () => {
    const runtime = requireRuntime();
    return { runtime, catalog: catalogOf(runtime), bots: listBots() };
  };
  /** The same, once the installed bot program has been asked what it has (the first time for that program only). */
  const described = async () => {
    await ensureDescribed(requireRuntime());
    return context();
  };

  /** Download a release, verified, with its progress written where `bot runtime`, `bot status` and `list_bots` read it. */
  async function fetchRuntime(release: ReleaseInfo, plan: InstallPlan, extra: { catalogFile?: string; pin?: boolean; startsBot?: string } = {}) {
    const state = (patch: Partial<DownloadState>): DownloadState => ({
      state: 'downloading',
      version: plan.version,
      asset: plan.asset.name,
      receivedBytes: 0,
      totalBytes: plan.asset.size,
      pid: process.pid,
      updatedAt: new Date().toISOString(),
      ...(extra.startsBot ? { startsBot: extra.startsBot } : {}),
      ...patch,
    });
    let last = 0;
    ensurePrivateDir(runtimeRoot());
    writeDownloadState(state({}));
    try {
      const installed = await installRuntime({
        release,
        catalogFile: extra.catalogFile,
        pin: extra.pin,
        fetchImpl: deps.fetchImpl,
        onProgress: (received, total) => {
          const now = Date.now();
          if (now - last < 500 && received < total) return;
          last = now;
          writeDownloadState(state({ receivedBytes: received }));
          if (process.stderr.isTTY) process.stderr.write(`\rdownloading ${megabytes(received)} / ${megabytes(total)} MB`);
        },
      });
      if (process.stderr.isTTY) process.stderr.write('\n');
      // what the new program has: asked now, while the person waits for the install anyway
      await ensureDescribed(installed);
      writeDownloadState(state({ state: 'done', receivedBytes: plan.asset.size }));
      return installed;
    } catch (err) {
      writeDownloadState(state({ state: 'failed', error: err instanceof Error ? err.message : String(err) }));
      throw err;
    }
  }

  /**
   * What the bot program does for itself when it is run by hand — look for a newer release, fetch it, run that — is
   * done here for a bot this CLI starts (the program's own updating is off: it would replace itself and start again
   * outside this CLI, without the keys). Nothing is looked for when updating was declined (`--no-update`) or a
   * version was asked for by number; an unreachable release server is a note, never a reason not to start.
   */
  async function newerRelease(declined: boolean): Promise<PendingUpdate> {
    const current = requireRuntime();
    if (declined || runtimePinned()) return {};
    try {
      const release = await fetchRelease({ fetchImpl: deps.fetchImpl, timeoutMs: UPDATE_CHECK_MS });
      if (!isOlderVersion(current.version, release.version)) return {};
      return { release, plan: planInstall({ release }) };
    } catch (err) {
      return { note: `could not look for a newer bot version (${err instanceof Error ? err.message : String(err)}); this start uses ${current.version}` };
    }
  }
  const updateView = (update: PendingUpdate) =>
    update.plan
      ? { runtimeUpdate: { from: requireRuntime().version, to: update.plan.version, sizeMB: megabytes(update.plan.asset.size), note: 'a newer bot version: it is downloaded and checked against its release first, then the bot starts with it' } }
      : {};

  async function start(def: BotDefinition, how: { update?: boolean; background?: boolean; expectVersion?: string } = {}) {
    const notes: string[] = [];
    // the detached run that fetches a newer version and then starts this bot — the one a `bot stop` can still cancel
    const pending = readDownloadState();
    let continuing = pending?.state === 'downloading' && pending.pid === process.pid && pending.startsBot === def.name;
    if (!continuing) clearStartCancel(def.name); // a cancel left by a stop meant an earlier start
    const update = await newerRelease(how.update === false);
    if (update.note) notes.push(update.note);
    if (update.plan && how.expectVersion !== undefined && update.plan.version !== how.expectVersion) {
      throw new ActionableError(`bot version ${update.plan.version} came out after this start was asked about (it named ${how.expectVersion})`, 'look at the start again');
    }
    if (update.release && update.plan) {
      const to = update.plan.version;
      const other = readDownloadState();
      if (other?.state === 'downloading' && other.pid !== process.pid) {
        notes.push(`bot version ${other.version} is being downloaded (${percent(other)}%); this start uses ${requireRuntime().version}, the next one the new version`);
      } else if (how.background) {
        // The download takes minutes: a second, detached run of this CLI fetches it and then starts the bot.
        ensurePrivateDir(runtimeRoot());
        const pid = (deps.spawnSelf ?? spawnSelfDetached)(['bot', 'start', '--yes', '--json', `--expect-version=${to}`, `--expect-updated=${def.updatedAt}`, '--', def.name], path.join(runtimeRoot(), 'install.log'));
        writeDownloadState({ state: 'downloading', version: to, asset: update.plan.asset.name, receivedBytes: 0, totalBytes: update.plan.asset.size, pid, updatedAt: new Date().toISOString(), startsBot: def.name });
        return {
          started: false,
          updating: true,
          name: def.name,
          runtime: to,
          sizeMB: megabytes(update.plan.asset.size),
          note: `bot version ${to} is downloaded first; ${def.name} starts when that is done — \`2oolkit bot status ${def.name}\` shows how far it is`,
        };
      } else {
        // this run downloads for this bot: a `bot stop` meanwhile cancels it like a background one
        continuing = true;
        try {
          await fetchRuntime(update.release, update.plan, { startsBot: def.name });
        } catch (err) {
          notes.push(`bot version ${to} could not be downloaded (${err instanceof Error ? err.message : String(err)}); this start uses ${requireRuntime().version}`);
        }
      }
    }
    if (continuing && takeStartCancel(def.name)) {
      return { started: false, cancelled: true, name: def.name, note: `the start was cancelled with \`bot stop\` while the new bot version was being downloaded; ${def.name} was not started` };
    }
    const { runtime, catalog } = await described();
    const strategy = resolveStrategy(catalog, def.strategy, Object.keys(def.accounts));
    const result = await startBot(def, { runtime, strategy, modules, settleMs: deps.settleMs });
    if (result.started) {
      // each bot is its own process in its own folder with its own port; whether that port answers beyond this
      // computer is the bot program's doing, so it is looked at (it may not be open yet this early: `bot status` looks again)
      const open = result.port ? await probe(result.port) : [];
      return {
        started: true,
        name: def.name,
        ...(notes.length ? { notes } : {}),
        strategy: strategy.id,
        pid: result.pid,
        port: result.port,
        folder: botDir(def.name),
        runtime: result.version,
        ...(open.length ? { warning: networkWarning(result.port!, open) } : {}),
        note: `it stayed up for the first seconds and now runs in the background; check \`2oolkit bot status ${def.name}\` and \`2oolkit bot logs ${def.name}\` again shortly — a strategy can still stop after its first requests. It stops when this computer sleeps or restarts.`,
      };
    }
    process.exitCode = 1;
    const shown = showableLog(def, modules, 30);
    const tail = shown.withheld ? [shown.withheld] : shown.lines;
    return {
      started: false,
      name: def.name,
      reason: result.exit?.error ? `could not be started: ${result.exit.error}` : `the bot ended right after starting (${result.exit?.signal ? `signal ${result.exit.signal}` : `exit code ${result.exit?.code}`})`,
      lastLines: tail,
      hint: 'the last lines usually say which setting or key it rejected; fix it with `2oolkit bot set` and start again',
    };
  }

  writeCommand(bot, 'install', 'Download the bot runtime for this computer and verify it against the checksum of its release')
    .option('--version <version>', 'a specific runtime version (default: the latest release); bots then stay on it instead of moving to a newer one when they start')
    .option('--no-pin', 'with --version: bots still move to a newer release when they start')
    .option('--catalog <file>', 'strategy catalog file, for a release that does not include one')
    .option('--background', 'return at once and download in the background (progress: `2oolkit bot runtime`)')
    .action(
      action(async (opts: WriteOpts & { version?: string; catalog?: string; background?: boolean; pin?: boolean }) => {
        const catalogFile = opts.catalog ? path.resolve(opts.catalog) : undefined;
        // a version asked for by number is kept: starts do not move bots to a newer release
        const pin = opts.version !== undefined && opts.pin !== false;
        const release = await fetchRelease({ version: opts.version, fetchImpl: deps.fetchImpl });
        const plan = planInstall({ release, catalogFile });
        const request = {
          version: plan.version,
          file: plan.asset.name,
          sizeMB: megabytes(plan.asset.size),
          sha256: plan.asset.sha256,
          source: `https://github.com/${release.repo}/releases/tag/${release.tag}`,
          catalog: plan.catalog === 'file' ? catalogFile : plan.catalog === 'release' ? 'included in the release' : 'none: the program is installed alone, and you name the strategy and its settings when you create a bot',
          ...(plan.alreadyInstalled ? { alreadyInstalled: true } : {}),
          ...(pin ? { pinned: 'bots stay on this version when they start, until `2oolkit bot install` is run without --version' } : {}),
        };
        // Installing selects the version that new starts use: going back to an older one is said, never silent.
        const current = currentRuntime();
        const older = current && isOlderVersion(plan.version, current.version) ? `this replaces runtime ${current.version} with the older ${plan.version} for every bot started from now on` : undefined;
        if (!opts.yes) return preview(opts, { action: 'bot.install', request, ...(older ? { warnings: [older] } : {}), note: 'the file is kept only if its size and SHA-256 match the release' });

        const running = readDownloadState();
        if (running?.state === 'downloading' && running.pid !== process.pid) {
          throw new ActionableError(`runtime ${running.version} is already being downloaded (${percent(running)}%)`, 'progress: 2oolkit bot runtime');
        }
        const state = (patch: Partial<DownloadState>): DownloadState => ({ state: 'downloading', version: plan.version, asset: plan.asset.name, receivedBytes: 0, totalBytes: plan.asset.size, pid: process.pid, updatedAt: new Date().toISOString(), ...patch });
        ensurePrivateDir(runtimeRoot());

        if (opts.background && !plan.alreadyInstalled) {
          // each option and its value as one argument: nothing after the option name can be taken for something else
          const args = ['bot', 'install', '--yes', `--version=${plan.version}`, ...(pin ? [] : ['--no-pin']), ...(catalogFile ? [`--catalog=${catalogFile}`] : [])];
          const pid = (deps.spawnSelf ?? spawnSelfDetached)(args, path.join(runtimeRoot(), 'install.log'));
          writeDownloadState(state({ pid }));
          return { started: true, version: plan.version, sizeMB: request.sizeMB, note: 'downloading in the background; check progress with `2oolkit bot runtime`' };
        }

        const installed = await fetchRuntime(release, plan, { catalogFile, pin });
        return {
          installed: true,
          version: installed.version,
          verified: `sha256 ${installed.sha256.slice(0, 16)}…`,
          ...strategyList(catalogOf(installed)),
          ...(installed.alreadyInstalled ? { note: plan.catalog === 'none' ? 'this version was already installed' : 'this version was already installed; its catalog was refreshed' } : {}),
        };
      }),
    );

  readCommand(bot, 'runtime', 'Installed runtime versions and the progress of a running download')
    .option('--check', 'also ask the release server for the latest version')
    .action(
      action(async (opts: OutputOptions & { check?: boolean }) => {
        const current = currentRuntime();
        const installed = installedRuntimes().map((r) => ({ version: r.version, current: r.version === current?.version, sizeMB: megabytes(r.sizeBytes), installedAt: r.installedAt }));
        const download = downloadView(readDownloadState());
        let latest: Record<string, unknown> | undefined;
        if (opts.check) {
          const release = await fetchRelease({ fetchImpl: deps.fetchImpl });
          latest = { latest: release.version, updateAvailable: release.version !== current?.version };
        }
        return {
          installed,
          ...(current ? { current: current.version, ...strategyList(catalogOf(current)) } : { hint: 'not installed: 2oolkit bot install' }),
          source: `https://github.com/${releaseRepo()}/releases`,
          ...(download && download.state !== 'done' ? { download } : {}),
          ...latest,
        };
      }),
    );

  readCommand(bot, 'strategies [words...]', 'Strategies of the installed runtime. With the words of one name (e.g. "grid v2") shows its accounts and settings')
    .option('-e, --exchange <id>', 'only strategies that involve this exchange')
    .option('--all', 'also list strategies that cannot be run through 2oolkit')
    .action(
      action(async (queryWords: string[], opts: OutputOptions & { exchange?: string; all?: boolean }) => {
        const { runtime, catalog, bots } = await described();
        if (catalog.absent) {
          return {
            runtime: runtime.version,
            count: 0,
            strategies: [],
            hint: `this runtime was installed without a list of its strategies, so none can be looked up: the strategy name (its TRADING_TYPE), the accounts and the settings come from whoever runs the bot. In a terminal: 2oolkit bot create -s <TRADING_TYPE> -a <exchange>=<profile> --set NAME=VALUE … (or --settings-file <setting.env>). Exchanges the bot program reads an account of: ${runtimeExchanges().join(', ')}`,
          };
        }
        const query = queryWords.join(' ');
        const exact = query ? catalog.strategies.find((s) => s.id === normalizeStrategyId(query)) : undefined;
        const found = exact ? [exact] : searchStrategies(catalog, { exchange: opts.exchange, query });
        const shown = exact || opts.all ? found : found.filter((s) => !s.unsupported);
        if (shown.length === 1) return { runtime: runtime.version, strategy: describeStrategy(shown[0], modules, bots) };
        if (shown.length === 0) {
          const exchanges = [...new Set(catalog.strategies.filter((s) => !s.unsupported).flatMap((s) => s.exchanges))].sort();
          return { runtime: runtime.version, count: 0, strategies: [], hint: `nothing matches; exchanges with strategies: ${exchanges.join(', ')}` };
        }
        const rows = shown.map(summarizeStrategy);
        return isJson(opts) ? { runtime: runtime.version, count: rows.length, strategies: rows, ...(found.length > shown.length ? { hidden: `${found.length - shown.length} more cannot be run through 2oolkit (--all)` } : {}) } : rows;
      }),
    );

  writeCommand(bot, 'create [name]', 'Define a bot: a strategy bound to accounts (profiles) and settings. Keys are not copied — only the profile names')
    .option('-s, --strategy <id>', 'strategy id (what TRADING_TYPE is set to); from `2oolkit bot strategies`, or from --settings-file')
    .option('-a, --account <slot=profile>', 'the account for a slot, e.g. okx=default or okx-a=main (repeatable)', pair('<slot>=<profile>', /^[a-z0-9-]+$/))
    .option('--set <NAME=VALUE>', 'a setting (repeatable)', pair('<NAME>=<VALUE>', /^[A-Za-z0-9_]+$/))
    .option('--settings-file <file>', 'take the settings (and TRADING_TYPE) from a setting.env file. Keys in it are not copied: they come from the account you name')
    .option('--start', 'start it right after creating it')
    .option('--no-update', 'with --start: start with the installed bot version without looking for a newer one')
    .option('--background', 'with --start, when a newer bot version is downloaded first: return at once, the bot starts when the download is done')
    .option('--label <text>', LABEL_HELP, labelOption)
    .action(
      action(async (nameArg: string | undefined, opts: WriteOpts & { strategy?: string; account?: Record<string, string>; set?: Record<string, string>; settingsFile?: string; start?: boolean; update?: boolean; background?: boolean; label?: string }) => {
        const { runtime, catalog, bots } = await described();
        const fromFile = opts.settingsFile ? settingsFromFile(readInputFile(opts.settingsFile, '--settings-file')) : undefined;
        const strategyId = opts.strategy ?? fromFile?.strategy;
        if (!strategyId) throw new ActionableError('which strategy? give --strategy <id>', opts.settingsFile ? `${opts.settingsFile} has no TRADING_TYPE line` : 'or --settings-file <setting.env> with a TRADING_TYPE line');
        const strategy = resolveStrategy(catalog, strategyId, Object.keys(opts.account ?? {}));
        const name = nameArg ? validateBotName(nameArg) : suggestBotName(strategy.id);
        if (findBot(name)) throw new ActionableError(`a bot named "${name}" already exists`, `change it with \`2oolkit bot set ${name}\`, or pick another name`);
        // a setting given on the command line wins over the same one in the file
        const plan = planBot({ strategy: strategy.id, accounts: opts.account, settings: { ...fromFile?.settings, ...opts.set } }, { catalog, modules, bots });
        if (fromFile?.leftOut.length) {
          plan.warnings.push(`not taken from ${opts.settingsFile}: ${fromFile.leftOut.join(', ')} — keys are never copied into a bot's settings. They come from the account you name (--account <exchange>=<profile>); register them with \`2oolkit profiles import ${opts.settingsFile}\` or \`2oolkit setup\``);
        }
        const update: PendingUpdate = opts.start && !opts.yes ? await newerRelease(opts.update === false) : {};
        if (update.note) plan.warnings.push(update.note);
        if (!opts.yes) return preview(opts, { action: opts.start ? 'bot.create+start' : 'bot.create', ...planView(name, plan, modules, bots, runtime.version), ...updateView(update), note: opts.start ? startNote(plan.strategy) : undefined });
        if (plan.needs.length) throw needsError(plan);
        const now = new Date().toISOString();
        const def: BotDefinition = { name, strategy: strategy.id, accounts: plan.accounts, settings: plan.settings, ...(opts.label ? { label: opts.label } : {}), createdAt: now, updatedAt: now };
        saveBot(def);
        writeSettingsFile(def);
        if (opts.start) return { created: true, ...(await start(def, { update: opts.update, background: opts.background })) };
        return { created: true, name, strategy: strategy.id, accounts: plan.accounts, hint: `start it with \`2oolkit bot start ${name} --yes\`` };
      }),
    );

  bot
    .command('setup [name]')
    .description('Bots on a page in your browser: make one (strategy, accounts, settings — or a setting.env pasted in), change one (also while it runs), copy one for another symbol, start and stop one, and watch what it prints. The page is served from this machine only')
    .option('-s, --strategy <id>', 'start a new bot of this strategy on the page')
    .option('--no-open', 'do not open a browser; print the address instead (it answers only on this machine — reach it from elsewhere through an SSH tunnel)')
    .option('--port <n>', 'port to serve on (default: a free one)', (v: string) => parseInteger(v, 'port'))
    .option('--timeout <minutes>', 'close after this many minutes without activity', (v: string) => parseInteger(v, 'timeout'), 10)
    .action(
      action(async (name: string | undefined, opts: { strategy?: string; open: boolean; port?: number; timeout: number }) => {
        if (name !== undefined) validateBotName(name);
        if (opts.timeout < 1 || opts.timeout > 30) throw new ActionableError('--timeout must be between 1 and 30 minutes', 'a page stays open for 30 minutes at most; run the command again for more time');
        if (opts.port !== undefined && (opts.port < 1 || opts.port > 65535)) throw new ActionableError('--port must be between 1 and 65535');
        requireRuntime(); // a bot is defined for the bot program that is installed: without one there is nothing to set up
        // the key registration page, opened from the bot page for an exchange that has no account yet: this terminal
        // is busy with the bot page, so a second command is not what the person should have to know about
        const keyPages = opts.open ? createKeySetup({ modules, version: deps.version ?? '', openBrowser: deps.openBrowser ?? openInBrowser, log: (line) => console.error(line) }) : undefined;
        const session = await startSetupSession({
          modules,
          version: deps.version ?? '',
          kind: 'bots',
          bot: name,
          strategy: opts.strategy,
          port: opts.port,
          idleMs: opts.timeout * 60_000,
          // the person at this terminal could start a bot here with --yes: the page's buttons are theirs too
          allowControl: true,
          ...(keyPages
            ? {
                openKeys: async (exchange: string) => {
                  await keyPages.open({ exchange });
                },
              }
            : {}),
        });
        const onSignal = () => session.close();
        process.once('SIGINT', onSignal);
        process.once('SIGTERM', onSignal);
        // Progress goes to stderr; the address appears only when the person has to open it by hand.
        const manual = () => console.error(manualLines(session.url, session.port));
        if (opts.open) {
          try {
            await (deps.openBrowser ?? openInBrowser)(session.url);
            console.error('The bot page is open in your browser. Press Done there when you are finished (Ctrl-C here closes it; bots that run keep running).');
          } catch (err) {
            console.error(`Could not open a browser (${err instanceof Error ? err.message : String(err)}).`);
            manual();
          }
        } else manual();
        const summary = await session.done;
        keyPages?.close(); // a key page opened from it does not outlive it
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
        const lines = describeChanges(summary);
        const ending = summary.reason === 'expired' ? `The page closed after ${opts.timeout} min without activity. ` : '';
        if (!lines.length) return `${ending}Nothing was changed.`;
        // a bot that was made or changed there and not started: how it is started from here
        const waiting = (summary.bots ?? [])
          .filter((b) => !b.what.includes('removed') && (b.what.includes('created') || b.what.includes('changed')) && botStatus(b.name).state !== 'running')
          .map((b) => `2oolkit bot start ${b.name} --yes`);
        return `${ending}Changes:\n${lines.map((l) => `  ${l}`).join('\n')}${waiting.length ? `\nTo start: ${waiting.join('  /  ')}` : ''}`;
      }),
    );

  readCommand(bot, 'settings <name>', 'Print a bot’s settings as the text of a setting file (no key is in it): to read them, keep them, or give them back with `bot set --settings-file`')
    .action(
      action((name: string, opts: OutputOptions) => {
        const def = loadBot(name);
        if (isJson(opts)) return { name: def.name, strategy: def.strategy, accounts: def.accounts, settings: def.settings };
        process.stdout.write(settingsText(def));
        return undefined;
      }),
    );

  bot
    .command('edit <name>')
    .description('Edit a bot’s settings in your editor ($VISUAL or $EDITOR; vi when neither is set): save and close to apply. For a machine without a browser — on one with a screen, `2oolkit bot setup` shows the same on a page')
    .action(
      action(async (name: string) => {
        const def = loadBot(name);
        assertNotStarting(name);
        const { catalog, bots } = await described();
        if (!process.stdin.isTTY || !process.stdout.isTTY) throw new ActionableError('bot edit opens an editor and needs a terminal', `without one: 2oolkit bot set ${name} --set NAME=VALUE, or --settings-file <setting.env>`);
        const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === 'win32' ? 'notepad' : 'vi');
        // In the bot's own folder, which only this user reads; removed again whatever happens.
        const file = path.join(botDir(name), 'settings.edit.env');
        const before = settingsText(def);
        writePrivateFile(file, before);
        let after: string;
        try {
          // The editor is the person's own choice and may carry options ("code -w"); the file is handed over as an argument, never as part of that text.
          const ran = process.platform === 'win32' ? spawnSync(editor, [file], { stdio: 'inherit', shell: true }) : spawnSync('/bin/sh', ['-c', `${editor} "$1"`, 'sh', file], { stdio: 'inherit' });
          if (ran.error || ran.status !== 0) throw new ActionableError(`the editor (${editor}) did not end normally; nothing was changed`, 'set another one: EDITOR=nano 2oolkit bot edit ' + name);
          after = fs.readFileSync(file, 'utf8');
        } finally {
          fs.rmSync(file, { force: true });
        }
        if (after === before || after.trim() === '') return 'Nothing was changed.';
        const text = settingsFromFile(after);
        if (text.strategy && normalizeStrategyId(text.strategy) !== def.strategy) throw otherStrategy(def, text.strategy);
        const plan = planBot({ strategy: def.strategy, settings: text.settings }, { catalog, modules, bots, current: { ...def, settings: {} } });
        if (plan.needs.length) throw needsError(plan);
        const changes = settingChanges(def.settings, plan.settings);
        if (!Object.keys(changes.set).length && !changes.removed.length) return text.leftOut.length ? `Nothing was changed (not taken: ${text.leftOut.join(', ')} — keys come from the account).` : 'Nothing was changed.';
        const next: BotDefinition = { ...def, settings: plan.settings, updatedAt: new Date().toISOString() };
        saveBot(next);
        writeSettingsFile(next);
        return {
          changed: true,
          name,
          set: changes.set,
          removed: changes.removed,
          ...(text.leftOut.length ? { notTaken: `${text.leftOut.join(', ')} — keys come from the account` } : {}),
          note: botStatus(name).state === 'running' ? 'the bot is running: it reads the new settings at its next checkpoint' : `start it with \`2oolkit bot start ${name} --yes\``,
        };
      }),
    );

  writeCommand(bot, 'copy <name> <new-name>', 'Make another bot from one that exists — same strategy, accounts and settings — to run it on another symbol: change what differs with --set')
    .option('--set <NAME=VALUE>', 'a setting that differs in the copy (repeatable)', pair('<NAME>=<VALUE>', /^[A-Za-z0-9_]+$/))
    .option('--unset <NAME>', 'a setting the copy does not get (repeatable)', collect)
    .option('-a, --account <slot=profile>', 'another account for a slot (repeatable)', pair('<slot>=<profile>', /^[a-z0-9-]+$/))
    .option('--label <text>', LABEL_HELP, labelOption)
    .action(
      action(async (name: string, newName: string, opts: WriteOpts & { set?: Record<string, string>; unset?: string[]; account?: Record<string, string>; label?: string }) => {
        const from = loadBot(name);
        const { runtime, catalog, bots } = await described();
        const target = validateBotName(newName);
        if (findBot(target)) throw new ActionableError(`a bot named "${target}" already exists`, 'pick another name');
        const settings = { ...from.settings, ...opts.set };
        for (const gone of opts.unset ?? []) delete settings[gone];
        const accounts = { ...Object.fromEntries(Object.entries(from.accounts).map(([slot, a]) => [slot, a.profile])), ...opts.account };
        const plan = planBot({ strategy: from.strategy, accounts, settings }, { catalog, modules, bots });
        if (!opts.yes) return preview(opts, { action: 'bot.copy', from: name, ...planView(target, plan, modules, bots, runtime.version) });
        if (plan.needs.length) throw needsError(plan);
        const now = new Date().toISOString();
        const def: BotDefinition = { name: target, strategy: plan.strategy.id, accounts: plan.accounts, settings: plan.settings, ...(opts.label ? { label: opts.label } : {}), createdAt: now, updatedAt: now };
        saveBot(def);
        writeSettingsFile(def);
        return { created: true, name: target, from: name, strategy: def.strategy, accounts: plan.accounts, settings: def.settings, hint: `start it with \`2oolkit bot start ${target} --yes\`` };
      }),
    );

  writeCommand(bot, 'set <name>', 'Change a bot’s settings or accounts. A running bot re-reads settings at its own checkpoints; account changes need a restart')
    .option('--set <NAME=VALUE>', 'set a setting (repeatable)', pair('<NAME>=<VALUE>', /^[A-Za-z0-9_]+$/))
    .option('--unset <NAME>', 'remove a setting (repeatable)', collect)
    .option('--settings-file <path>', 'make the settings those of this setting.env: what it does not list is removed (keys in the file are not taken)')
    .option('-a, --account <slot=profile>', 'change the account of a slot (repeatable)', pair('<slot>=<profile>', /^[a-z0-9-]+$/))
    .option('--label <text>', `${LABEL_HELP}; an empty one removes it`, labelOption)
    .action(
      action(async (name: string, opts: WriteOpts & { set?: Record<string, string>; unset?: string[]; account?: Record<string, string>; settingsFile?: string; label?: string }) => {
        const def = loadBot(name);
        assertNotStarting(name);
        const { runtime, catalog, bots } = await described();
        if (!opts.set && !opts.unset && !opts.account && !opts.settingsFile && opts.label === undefined) throw new ActionableError('nothing to change', `give --set NAME=VALUE, --unset NAME, --settings-file <setting.env>, --label <text> or --account <slot>=<profile> — or edit them: 2oolkit bot edit ${name}`);
        const fromFile = opts.settingsFile ? settingsFromFile(readInputFile(opts.settingsFile, '--settings-file')) : undefined;
        if (fromFile?.strategy && normalizeStrategyId(fromFile.strategy) !== def.strategy) throw otherStrategy(def, fromFile.strategy);
        // With a file the file is the whole of the settings; without one, what is given is laid over what is there.
        const plan = planBot(
          { strategy: def.strategy, accounts: opts.account, settings: { ...fromFile?.settings, ...opts.set }, unset: opts.unset },
          { catalog, modules, bots, current: fromFile ? { ...def, settings: {} } : def },
        );
        if (fromFile?.leftOut.length) plan.warnings.push(`not taken from ${opts.settingsFile}: ${fromFile.leftOut.join(', ')} — keys are never copied into a bot's settings`);
        const running = botStatus(name).state === 'running';
        if (!opts.yes) {
          return preview(opts, {
            action: 'bot.set',
            changes: { ...(fromFile ? { settings: settingChanges(def.settings, plan.settings) } : {}), ...(opts.set ? { set: opts.set } : {}), ...(opts.unset ? { unset: opts.unset } : {}), ...(opts.label !== undefined ? { label: opts.label } : {}), ...(opts.account ? { accounts: opts.account } : {}) },
            ...planView(name, plan, modules, bots, runtime.version),
            running,
          });
        }
        if (plan.needs.length) throw needsError(plan);
        const next: BotDefinition = { ...def, accounts: plan.accounts, settings: plan.settings, updatedAt: new Date().toISOString() };
        if (opts.label !== undefined) {
          if (opts.label) next.label = opts.label;
          else delete next.label;
        }
        saveBot(next);
        writeSettingsFile(next);
        return {
          changed: true,
          name,
          ...(next.label ? { label: next.label } : {}),
          settings: next.settings,
          accounts: next.accounts,
          note: running
            ? `the bot is running: its settings file was rewritten and the strategy applies it at its next checkpoint${opts.account ? '; the account change takes effect at the next start' : ''}. Restart to apply everything now.`
            : 'takes effect at the next start',
        };
      }),
    );

  writeCommand(bot, 'start <name>', 'Start a bot in the background with the keys of its accounts. A newer bot version is downloaded first')
    .option('--no-update', 'start with the installed bot version without looking for a newer one')
    .option('--background', 'when a newer bot version is downloaded first: return at once, the bot starts when the download is done')
    // What a start that was asked about first (the bot page, a background run) may start: the bot as it was shown,
    // and no other newer bot version than the one shown. Not for people: hidden.
    .addOption(new Option('--expect-updated <time>', 'start only the bot as it was at this change').hideHelp())
    .addOption(new Option('--expect-version <version>', 'fetch no newer bot version than this one').hideHelp())
    .action(
      action(async (name: string, opts: WriteOpts & { update?: boolean; background?: boolean; expectUpdated?: string; expectVersion?: string }) => {
        const def = loadBot(name);
        if (opts.yes && opts.expectUpdated !== undefined && def.updatedAt !== opts.expectUpdated) {
          throw new ActionableError(`bot ${name} was changed after its start was asked about`, 'look at it again and start it once more');
        }
        const { runtime, catalog, bots } = await described();
        const plan = planBot({ strategy: def.strategy }, { catalog, modules, bots, current: def });
        const status = botStatus(name);
        if (status.state === 'running') throw new ActionableError(`bot ${name} is already running`, `2oolkit bot stop ${name} --yes`);
        const sameAccount = runningOnSameAccounts(def);
        if (!opts.yes) {
          const update = await newerRelease(opts.update === false);
          const view = planView(name, plan, modules, bots, runtime.version);
          const warnings = [...(view.warnings ?? []), ...(sameAccount.length ? [`running now on the same account: ${sameAccount.join(', ')}`] : []), ...(update.note ? [update.note] : [])];
          return preview(opts, { action: 'bot.start', ...view, ...updateView(update), ...(warnings.length ? { warnings } : {}), note: startNote(plan.strategy) });
        }
        if (plan.needs.length) throw needsError(plan);
        return start(def, { update: opts.update, background: opts.background, expectVersion: opts.expectVersion });
      }),
    );

  writeCommand(bot, 'stop <name>', 'Stop a running bot. Its open orders and positions stay as they are')
    .action(
      action(async (name: string, opts: WriteOpts) => {
        const def = loadBot(name);
        const status = botStatus(name);
        const accounts = Object.values(def.accounts).map((a) => `${a.exchange}:${a.profile}`);
        const leftover = accounts.length ? `open orders and positions on ${accounts.join(', ')} are not closed by stopping: check them` : undefined;
        if (!opts.yes) return preview(opts, { action: 'bot.stop', bot: statusRow(def, status), ...(leftover ? { note: leftover } : {}) });
        const pending = readDownloadState();
        if (status.state !== 'running' && pending?.state === 'downloading' && pending.startsBot === name) {
          // a start that waits for a newer bot version: it is told not to start the bot when the download is done
          requestStartCancel(name);
          return { stopped: false, cancelled: true, name, note: `the start that was waiting for bot version ${pending.version} is cancelled: ${name} will not be started` };
        }
        const result = await stopBot(name);
        if (result.was !== 'running') return { stopped: false, name, state: result.was, note: 'it was not running' };
        if (!result.stopped) throw new ActionableError(`bot ${name} did not stop`, `its process id is ${readRun(name)?.pid}; end it from the system’s process list`);
        return { stopped: true, name, ...(leftover ? { note: leftover } : {}) };
      }),
    );

  writeCommand(bot, 'remove <name>', 'Delete a stopped bot: its definition, settings file, logs and the files it wrote')
    .action(
      action((name: string, opts: WriteOpts) => {
        const def = loadBot(name);
        assertNotStarting(name);
        const status = botStatus(name);
        if (status.state === 'running') throw new ActionableError(`bot ${name} is running`, `stop it first: 2oolkit bot stop ${name} --yes`);
        if (!opts.yes) return preview(opts, { action: 'bot.remove', bot: statusRow(def, status), note: 'its logs and the files the strategy wrote (trade records, state) are deleted too' });
        deleteBot(name);
        return { removed: true, name };
      }),
    );

  /** A running bot's row, with whether its port answers beyond this computer. Looked at for every running bot at once. */
  const rowsWithNetwork = async (defs: BotDefinition[]) => {
    const rows = defs.map((def) => ({ def, status: botStatus(def.name) }));
    return Promise.all(
      rows.map(async ({ def, status }) => {
        const open = status.state === 'running' && status.port ? await probe(status.port) : [];
        // a start that found a newer bot version: the bot is not running yet, its download is
        const download = status.state === 'running' ? undefined : readDownloadState();
        const updating = download?.state === 'downloading' && download.startsBot === def.name ? { state: 'updating', update: `bot version ${download.version} is being downloaded (${percent(download)}%); the bot starts when that is done` } : {};
        return { ...statusRow(def, status), ...updating, ...(open.length ? { network: networkWarning(status.port!, open) } : {}) };
      }),
    );
  };

  readCommand(bot, 'list', 'Every bot defined on this computer, whether it is running, and the port of each').action(
    action(async () => {
      const bots = listBots();
      for (const def of bots) tidyLogs(def.name); // what is older than the days kept goes, also of a bot that is not running
      return rowsWithNetwork(bots);
    }),
  );

  readCommand(bot, 'status <name>', 'One bot: state, accounts and settings').action(
    action(async (name: string) => {
      const def = loadBot(name);
      const status = botStatus(name);
      const [row] = await rowsWithNetwork([def]);
      return {
        ...row,
        folder: botDir(name),
        settings: def.settings,
        ...(status.state === 'exited' ? { note: `the process ended on its own; see \`2oolkit bot logs ${name}\`` } : {}),
      };
    }),
  );

  readCommand(bot, 'logs <name>', `The last lines a bot printed since its last start (keys of its accounts are masked); each day's output is kept for ${KEEP_DAYS} days`)
    .option('-n, --lines <n>', 'how many lines (1-500)', (v: string) => parseInteger(v, 'lines'), 40)
    .action(
      action((name: string, opts: OutputOptions & { lines: number }) => {
        const def = loadBot(name);
        if (opts.lines < 1 || opts.lines > 500) throw new ActionableError('--lines must be between 1 and 500');
        tidyLogs(name);
        const log = showableLog(def, modules, opts.lines);
        if (!isJson(opts)) {
          if (log.withheld) console.log(`(${log.withheld})`);
          else if (!log.lines.length) console.log('(no output yet)');
          for (const line of log.lines) console.log(line);
          const days = logDays(name);
          if (days.length) console.log(`(one file per day, ${KEEP_DAYS} days kept: ${days.length === 1 ? days[0] : `${days[days.length - 1]} … ${days[0]}`} in ${path.join(botDir(name), 'logs')})`);
          return undefined;
        }
        return { name, state: botStatus(name).state, ...(log.withheld ? { withheld: log.withheld } : {}), lines: log.lines };
      }),
    );
}
