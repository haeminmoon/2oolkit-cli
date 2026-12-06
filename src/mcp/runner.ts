import { spawn } from 'child_process';
import { NO_FILE_INPUT_ENV } from '../core/cli';

export interface RunResult {
  /** Exit code; `null` when the process was killed. */
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  /** The command printed more than the limit and was stopped. */
  overflow: boolean;
}

/** Runs the CLI with the given argv (after the program name) and collects what it prints. */
export type CliRunner = (argv: string[], opts: { timeoutMs: number; signal?: AbortSignal }) => Promise<RunResult>;

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

/**
 * Each command runs in its own child process of this same CLI (`node <this script> <argv>`), never in the server
 * process: the MCP protocol owns the server's stdout, and a command can then neither write into it nor leave state
 * behind (active profile, exit code, an open socket). stdin is closed, so nothing can wait for a prompt.
 */
export function childProcessRunner(entry: string = process.argv[1], execArgv: string[] = process.execArgv): CliRunner {
  return (argv, { timeoutMs, signal }) =>
    new Promise<RunResult>((resolve) => {
      const child = spawn(process.execPath, [...execArgv, entry, ...argv], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, [NO_FILE_INPUT_ENV]: '1' } });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let size = 0;
      let timedOut = false;
      let aborted = false;
      let overflow = false;
      let settled = false;

      const kill = () => {
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 2_000).unref();
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, timeoutMs);
      const onAbort = () => {
        aborted = true;
        kill();
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });

      const collect = (into: Buffer[]) => (chunk: Buffer) => {
        size += chunk.length;
        if (size <= MAX_OUTPUT_BYTES) into.push(chunk);
        else if (!overflow) {
          overflow = true; // a command that prints without end is not a result
          kill();
        }
      };
      child.stdout.on('data', collect(out));
      child.stderr.on('data', collect(err));

      const finish = (code: number | null, extra = '') => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') + extra, timedOut, aborted, overflow });
      };
      child.on('error', (e) => finish(null, `could not start the CLI: ${e.message}`));
      child.on('close', (code) => finish(code));
    });
}

/**
 * At most `max` commands at a time; the rest wait their turn. A tool call is one child process, and nothing else
 * bounds how many a client starts at once.
 */
export function limitConcurrency(run: CliRunner, max = 4): CliRunner {
  let active = 0;
  const waiting: Array<() => void> = [];
  const release = () => {
    active -= 1;
    waiting.shift()?.();
  };
  return async (argv, opts) => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    active += 1;
    try {
      return await run(argv, opts);
    } finally {
      release();
    }
  };
}
