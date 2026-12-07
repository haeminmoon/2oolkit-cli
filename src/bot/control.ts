import { spawn } from 'child_process';

/**
 * Starting and stopping a bot for the bot page. A start is everything `2oolkit bot start` is — a newer bot program
 * fetched first, the port, the keys handed to that one process, the wait for the first seconds — so it is exactly
 * that: this program run once more with the arguments a person would type, and its answer passed on. Nothing of a
 * start is written a second time here, and what the page shows before a start is that command's own preview.
 */
export interface BotControl {
  /** What a start would do, as `bot start` without `--yes` says it: nothing is started. */
  preview(name: string): Promise<Record<string, unknown>>;
  /**
   * `update`: the newer bot program the question showed — fetched first, and no other; without it the installed one
   * starts. `updatedAt`: the bot as it was asked about — a bot changed since is not started.
   */
  start(name: string, how?: { update?: string; updatedAt?: string }): Promise<Record<string, unknown>>;
  stop(name: string): Promise<Record<string, unknown>>;
}

/** What went wrong, as the command said it. */
export class BotControlError extends Error {}

const MAX_OUTPUT = 256 * 1024;

const asObject = (text: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * What a run of the command printed, as its answer. An answer that says whether the bot started or stopped is one
 * also when the command ended with an error code (a bot that ended right after starting is reported that way, with
 * its last lines); anything else that ended with an error is the error it printed.
 */
export function answerOf(code: number | null, stdout: string, stderr: string): Record<string, unknown> {
  const answer = asObject(stdout);
  if (answer && (code === 0 || typeof answer.started === 'boolean' || typeof answer.stopped === 'boolean')) return answer;
  if (code === 0) return {};
  const said = asObject(stderr);
  const message = typeof said?.message === 'string' ? said.message : stderr.trim().split('\n').pop() || `the command ended with code ${code}`;
  throw new BotControlError(typeof said?.hint === 'string' ? `${message} (${said.hint})` : message);
}

function runSelf(how: Required<Pick<ControlOptions, 'entry' | 'execArgv' | 'timeoutMs'>>, args: string[]): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    // No terminal, no file read on anyone's request, no note about versions: a command run for the page.
    const env = { ...process.env, TOOLKIT_NO_UPDATE_CHECK: '1', TOOLKIT_NO_FILE_INPUT: '1' };
    // its own process group: Ctrl-C at the terminal reaches the page's server, which lets a start under way finish
    // and answer — it does not cut the start itself off halfway
    const child = spawn(process.execPath, [...how.execArgv, how.entry, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32', env });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => (out = (out + d.toString('utf8')).slice(-MAX_OUTPUT)));
    child.stderr.on('data', (d: Buffer) => (err = (err + d.toString('utf8')).slice(-MAX_OUTPUT)));
    const timer = setTimeout(() => {
      child.kill();
      reject(new BotControlError('the command did not answer in time; look at the bot’s state again'));
    }, how.timeoutMs);
    child.once('error', (e) => {
      clearTimeout(timer);
      reject(new BotControlError(`could not run the command: ${e.message}`));
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      try {
        resolve(answerOf(code, out, err));
      } catch (problem) {
        reject(problem);
      }
    });
  });
}

export interface ControlOptions {
  /** The file this program is started from (default: the one this process was started from). */
  entry?: string;
  /** What Node.js is given before it (default: what this process was given). */
  execArgv?: string[];
  /** How long a command may take: a start waits for the bot's first seconds. */
  timeoutMs?: number;
}

/**
 * The control the page uses: this program's own `bot start` and `bot stop`. Each option is one fixed argument and
 * the bot's name comes last, after `--`: a name can never be read as an option.
 */
export function cliBotControl(opts: ControlOptions = {}): BotControl {
  const how = { entry: opts.entry ?? process.argv[1], execArgv: opts.execArgv ?? process.execArgv, timeoutMs: opts.timeoutMs ?? 120_000 };
  return {
    preview: (name) => runSelf(how, ['bot', 'start', '--json', '--', name]),
    // `--background`: a newer bot program is fetched by a run of its own, and the bot starts when that is done
    start: (name, opts) =>
      runSelf(how, [
        'bot',
        'start',
        '--yes',
        '--json',
        '--background',
        ...(opts?.update ? [`--expect-version=${opts.update}`] : ['--no-update']),
        ...(opts?.updatedAt ? [`--expect-updated=${opts.updatedAt}`] : []),
        '--',
        name,
      ]),
    stop: (name) => runSelf(how, ['bot', 'stop', '--yes', '--json', '--', name]),
  };
}
