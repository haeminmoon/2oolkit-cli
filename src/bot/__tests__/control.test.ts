import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BotControlError, answerOf, cliBotControl } from '../control';

/**
 * How the bot page starts and stops a bot: by running this program's own `bot start` / `bot stop`. The program is a
 * stand-in here — a script that writes down how it was called and answers what the test tells it to.
 */
let dir: string;
let entry: string;
const say = (answer: { code?: number; stdout?: unknown; stderr?: unknown; hangs?: boolean }) => fs.writeFileSync(path.join(dir, 'answer.json'), JSON.stringify(answer));
const called = () => JSON.parse(fs.readFileSync(path.join(dir, 'called.json'), 'utf8')) as { argv: string[]; noFile?: string; noNote?: string; stdinIsTerminal: boolean };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-control-'));
  entry = path.join(dir, 'stand-in.cjs');
  fs.writeFileSync(
    entry,
    `const fs = require('fs'); const path = require('path');
fs.writeFileSync(path.join(__dirname, 'called.json'), JSON.stringify({ argv: process.argv.slice(2), noFile: process.env.TOOLKIT_NO_FILE_INPUT, noNote: process.env.TOOLKIT_NO_UPDATE_CHECK, stdinIsTerminal: !!process.stdin.isTTY }));
const a = JSON.parse(fs.readFileSync(path.join(__dirname, 'answer.json'), 'utf8'));
if (a.hangs) setInterval(() => {}, 1000);
else {
  if (a.stdout !== undefined) console.log(typeof a.stdout === 'string' ? a.stdout : JSON.stringify(a.stdout, null, 2));
  if (a.stderr !== undefined) console.error(typeof a.stderr === 'string' ? a.stderr : JSON.stringify(a.stderr, null, 2));
  process.exitCode = a.code || 0;
}
`,
  );
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('bot page: starting and stopping is the program’s own command', () => {
  it('each action is one fixed line of arguments, with the bot’s name last and never read as an option', async () => {
    const control = cliBotControl({ entry });
    say({ stdout: { dryRun: true, ready: true } });
    expect(await control.preview('grid-1')).toEqual({ dryRun: true, ready: true });
    expect(called().argv).toEqual(['bot', 'start', '--json', '--', 'grid-1']); // no --yes: nothing is started by a look
    say({ stdout: { started: true, name: 'grid-1' } });
    expect(await control.start('grid-1')).toEqual({ started: true, name: 'grid-1' });
    // a question that showed no newer bot program: the start uses the one that is installed
    expect(called().argv).toEqual(['bot', 'start', '--yes', '--json', '--background', '--no-update', '--', 'grid-1']);
    // one that showed a newer one: that one and no other, for the bot as it was asked about
    await control.start('grid-1', { update: '1.2.4', updatedAt: '2026-12-08T01:02:03.000Z' });
    expect(called().argv).toEqual(['bot', 'start', '--yes', '--json', '--background', '--expect-version=1.2.4', '--expect-updated=2026-12-08T01:02:03.000Z', '--', 'grid-1']);
    say({ stdout: { stopped: true, name: 'grid-1' } });
    expect(await control.stop('grid-1')).toEqual({ stopped: true, name: 'grid-1' });
    expect(called().argv).toEqual(['bot', 'stop', '--yes', '--json', '--', 'grid-1']);
    // a name that looks like an option is still the name
    say({ stdout: { stopped: false } });
    await control.stop('--yes');
    expect(called().argv).toEqual(['bot', 'stop', '--yes', '--json', '--', '--yes']);
    // run for the page: no terminal to ask at, no file read on request, no note about versions
    expect(called()).toMatchObject({ noFile: '1', noNote: '1', stdinIsTerminal: false });
  });

  it('a bot that ended right after starting is an answer; any other failure is the error the command printed', async () => {
    const control = cliBotControl({ entry });
    say({ code: 1, stdout: { started: false, name: 'grid-1', reason: 'the bot ended right after starting (exit code 3)', lastLines: ['rejected setting'] } });
    expect(await control.start('grid-1')).toMatchObject({ started: false, reason: expect.stringMatching(/ended right after starting/) });
    say({ code: 1, stderr: { error: 'ActionableError', message: 'not ready: account okx (no account has keys)', hint: 'run the command without --yes' } });
    await expect(control.start('grid-1')).rejects.toThrow(new BotControlError('not ready: account okx (no account has keys) (run the command without --yes)'));
    say({ code: 1, stderr: 'Error: something else\n' });
    await expect(control.stop('grid-1')).rejects.toThrow(/something else/);
    say({ code: 7 });
    await expect(control.stop('grid-1')).rejects.toThrow(/ended with code 7/);
  });

  it('reads the answer and nothing else of what was printed', () => {
    expect(answerOf(0, '{"started":true}', '')).toEqual({ started: true });
    expect(answerOf(0, 'not json', '')).toEqual({});
    expect(answerOf(0, '[1,2]', '')).toEqual({});
    // an error code with an answer that is not about a start or a stop is an error
    expect(() => answerOf(1, '{"dryRun":true}', '')).toThrow(BotControlError);
    expect(() => answerOf(null, '', '')).toThrow(/ended with code null/);
  });

  it('a command that does not answer is ended, and said to be so', async () => {
    say({ hangs: true });
    await expect(cliBotControl({ entry, timeoutMs: 400 }).start('grid-1')).rejects.toThrow(/did not answer in time/);
  });
});
