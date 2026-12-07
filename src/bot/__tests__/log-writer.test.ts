import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { PassThrough } from 'stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { logDays, logFileOf, readLog, tidyLogs } from '../launch';
import { DAY_LIMIT_BYTES, KEEP_DAYS, LOG_WRITER, LOG_WRITER_FUNCTION, tidyLogFolder } from '../log-writer';
import { botDir, ensurePrivateDir } from '../paths';
import { tempHome } from './fixture';

type WriteLog = (dir: string, label: string, now: () => Date, input: NodeJS.ReadableStream, fsModule: typeof fs, pathModule: typeof path, keepDays: number, limit: number) => void;
// the writer's own source, as `node -e` runs it, called here with a clock and an input of the test's
const writeLog = new Function(`return ${LOG_WRITER_FUNCTION}`)() as WriteLog;

let home: string;
let dir: string;
beforeEach(() => {
  home = tempHome('bot-logs-');
  dir = ensurePrivateDir(path.join(botDir('b1'), 'logs'));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

/** A clock the test moves: local time, as the writer names its files by this computer's date. */
function clock(at: Date) {
  let now = at;
  return { now: () => now, set: (d: Date) => (now = d) };
}
const at = (y: number, mo: number, d: number, h = 12, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s);
const settle = () => new Promise((r) => setImmediate(r));
/** Ends the input and waits until the writer has seen the end (its listener was there first). */
const finish = (input: PassThrough) => new Promise((r) => {
  input.once('end', r);
  input.end();
});
const read = (name: string) => fs.readFileSync(path.join(dir, name), 'utf8');

describe('the log writer', () => {
  it('puts the time in front of each line — also of a line that came in pieces — and says where a start begins and its output ends', async () => {
    const c = clock(at(2026, 12, 8, 9, 5, 7));
    const input = new PassThrough();
    writeLog(dir, 'bot b1 started (bot program 1.2.3)', c.now, input, fs, path, KEEP_DAYS, DAY_LIMIT_BYTES);
    input.write('first\nsec');
    input.write('ond\r\nthird\n');
    await finish(input);
    expect(read('2026-12-08.log')).toBe(
      [
        '09:05:07 ---- 2oolkit: bot b1 started (bot program 1.2.3) ----',
        '09:05:07 first',
        '09:05:07 second\r',
        '09:05:07 third',
        '09:05:07 ---- 2oolkit: the output of the bot ended ----',
        '',
      ].join('\n'),
    );
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, '2026-12-08.log')).mode & 0o777).toBe(0o600);
  });

  it('starts a new file with the first line of a new day, and removes what is older than seven days', async () => {
    for (let d = 30; d <= 30; d += 1) fs.writeFileSync(path.join(dir, `2026-11-${d}.log`), 'x\n');
    for (let d = 1; d <= 6; d += 1) fs.writeFileSync(path.join(dir, `2026-12-0${d}.log`), 'x\n');
    // files of earlier versions, one per start: by when they were last written
    fs.writeFileSync(path.join(dir, '20261201-101010.log'), 'x\n');
    fs.utimesSync(path.join(dir, '20261201-101010.log'), at(2026, 12, 1), at(2026, 12, 1));
    fs.writeFileSync(path.join(dir, '20261207-101010.log'), 'x\n');
    fs.utimesSync(path.join(dir, '20261207-101010.log'), at(2026, 12, 7), at(2026, 12, 7));
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not ours\n');

    const c = clock(at(2026, 12, 7, 23, 59, 59));
    const input = new PassThrough();
    writeLog(dir, 'bot b1 started (bot program 1.2.3)', c.now, input, fs, path, KEEP_DAYS, DAY_LIMIT_BYTES);
    input.write('late\npart');
    await settle();
    // the first day file opened: seven days are kept, today among them
    expect(fs.readdirSync(dir).sort()).toEqual(['2026-12-01.log', '2026-12-02.log', '2026-12-03.log', '2026-12-04.log', '2026-12-05.log', '2026-12-06.log', '2026-12-07.log', '20261201-101010.log', '20261207-101010.log', 'notes.txt']);
    c.set(at(2026, 12, 8, 0, 0, 1));
    input.write('ial\nnew day\n');
    await finish(input);
    // a line begun before midnight ends where it began; the next one is of the new day
    expect(read('2026-12-07.log')).toBe('23:59:59 ---- 2oolkit: bot b1 started (bot program 1.2.3) ----\n23:59:59 late\n23:59:59 partial\n');
    expect(read('2026-12-08.log')).toBe('00:00:01 new day\n00:00:01 ---- 2oolkit: the output of the bot ended ----\n');
    expect(fs.readdirSync(dir).sort()).toEqual(['2026-12-02.log', '2026-12-03.log', '2026-12-04.log', '2026-12-05.log', '2026-12-06.log', '2026-12-07.log', '2026-12-08.log', '20261207-101010.log', 'notes.txt']);
  });

  it('keeps no more of a day than its limit, says so once, and starts again the next day', async () => {
    const c = clock(at(2026, 12, 8, 10));
    const input = new PassThrough();
    writeLog(dir, 'bot b1 started (bot program 1.2.3)', c.now, input, fs, path, KEEP_DAYS, 200);
    for (let i = 0; i < 20; i += 1) input.write(`line ${i} of a chatty bot\n`);
    await settle();
    const day = read('2026-12-08.log');
    expect(day.length).toBeLessThan(400);
    expect(day.match(/more than 0 MB today; the rest of this day is not kept/g)).toHaveLength(1);
    expect(day).not.toContain('line 19');
    c.set(at(2026, 12, 9, 0, 0, 5));
    input.write('a new day\n');
    await finish(input);
    expect(read('2026-12-09.log')).toContain('00:00:05 a new day\n');
  });

  it('marks a start also on a day that is full, so that what is shown is never an earlier start’s output', async () => {
    const first = new PassThrough();
    writeLog(dir, 'bot b1 started (bot program 1.2.3)', clock(at(2026, 12, 8, 9)).now, first, fs, path, KEEP_DAYS, 300);
    for (let i = 0; i < 20; i += 1) first.write(`made-up-OLD-SECRET-0001 line ${i}\n`);
    await finish(first);
    // started again the same day, with other keys
    const second = new PassThrough();
    writeLog(dir, 'bot b1 started (bot program 1.2.3)', clock(at(2026, 12, 8, 10)).now, second, fs, path, KEEP_DAYS, 300);
    second.write('the new start\n');
    await finish(second);
    const shown = readLog('b1', 50, []).lines.join('\n');
    expect(shown).toMatch(/^10:00:00 ---- 2oolkit: bot b1 started/);
    expect(shown).not.toContain('made-up-OLD-SECRET-0001');
  });

  it('starts a line of its own after a line that was cut off', async () => {
    fs.writeFileSync(path.join(dir, '2026-12-08.log'), '09:00:00 ---- 2oolkit: bot b1 started (bot program 1.2.2) ----\n09:00:01 made-up-OLD-SECRET-0002 progress 50%');
    const input = new PassThrough();
    writeLog(dir, 'bot b1 started (bot program 1.2.3)', clock(at(2026, 12, 8, 10)).now, input, fs, path, KEEP_DAYS, DAY_LIMIT_BYTES);
    input.write('new\n');
    await finish(input);
    expect(read('2026-12-08.log')).toContain('progress 50%\n10:00:00 ---- 2oolkit: bot b1 started (bot program 1.2.3) ----\n10:00:00 new\n');
    expect(readLog('b1', 50, []).lines.join('\n')).not.toContain('made-up-OLD-SECRET-0002');
  });

  it.skipIf(process.platform === 'win32')('does not write through a link put in the place of a day file', async () => {
    const elsewhere = path.join(home, 'elsewhere.txt');
    fs.writeFileSync(elsewhere, 'a file of the user\n');
    fs.symlinkSync(elsewhere, path.join(dir, '2026-12-08.log'));
    const input = new PassThrough();
    writeLog(dir, 'bot b1 started (bot program 1.2.3)', clock(at(2026, 12, 8, 10)).now, input, fs, path, KEEP_DAYS, DAY_LIMIT_BYTES);
    input.write('a line\n');
    await finish(input);
    expect(fs.readFileSync(elsewhere, 'utf8')).toBe('a file of the user\n');
  });

  it('runs as the program a start hands the bot’s output to', async () => {
    const child = spawn(process.execPath, ['-e', LOG_WRITER, dir, 'bot b1 started (bot program 1.2.3)'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let errors = '';
    child.stderr!.on('data', (d) => (errors += d));
    child.stdin!.write('hello\nworld\n');
    child.stdin!.end();
    const code = await new Promise((resolve) => child.once('exit', resolve));
    expect([code, errors]).toEqual([0, '']);
    const files = fs.readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{4}-\d{2}-\d{2}\.log$/);
    const lines = fs.readFileSync(path.join(dir, files[0]), 'utf8').trim().split('\n');
    expect(lines.map((l) => l.replace(/^\d\d:\d\d:\d\d /, ''))).toEqual(['---- 2oolkit: bot b1 started (bot program 1.2.3) ----', 'hello', 'world', '---- 2oolkit: the output of the bot ended ----']);
  });
});

describe('reading and tidying the day files', () => {
  const put = (name: string, text: string, when: Date) => {
    fs.writeFileSync(path.join(dir, name), text);
    fs.utimesSync(path.join(dir, name), when, when);
  };

  it('shows the lines of the last start only, also when it began the day before', () => {
    put('2026-12-07.log', '10:00:00 ---- 2oolkit: bot b1 started (bot program 1.0.0) ----\n10:00:01 an earlier start printed made-up-EARLIER-key\n23:00:00 ---- 2oolkit: bot b1 started (bot program 1.0.0) ----\n23:30:00 yesterday\n', at(2026, 12, 7, 23, 30));
    put('2026-12-08.log', '00:10:00 today\n', at(2026, 12, 8, 0, 10));
    expect(readLog('b1', 50, []).lines).toEqual(['23:00:00 ---- 2oolkit: bot b1 started (bot program 1.0.0) ----', '23:30:00 yesterday', '00:10:00 today']);
    expect(readLog('b1', 2, []).lines).toEqual(['23:30:00 yesterday', '00:10:00 today']);
    expect(logFileOf('b1')).toBe(path.join(dir, '2026-12-08.log'));
    expect(logDays('b1')).toEqual(['2026-12-08', '2026-12-07']);
  });

  it('takes a file of one start, as earlier versions wrote them, as that start’s whole output', () => {
    put('2026-12-07.log', '10:00:00 ---- 2oolkit: bot b1 started (bot program 1.0.0) ----\n10:00:01 older\n', at(2026, 12, 7, 10));
    put('20261208-001000.log', 'a bot started by an earlier version\nstill running\n', at(2026, 12, 8, 1));
    expect(readLog('b1', 50, []).lines).toEqual(['a bot started by an earlier version', 'still running']);
  });

  it('does not read a link in the log folder', () => {
    if (process.platform === 'win32') return;
    const elsewhere = path.join(home, 'elsewhere.log');
    fs.writeFileSync(elsewhere, 'a file of the user\n');
    fs.symlinkSync(elsewhere, path.join(dir, '2026-12-09.log'));
    put('2026-12-08.log', '10:00:00 ---- 2oolkit: bot b1 started (bot program 1.0.0) ----\n10:00:01 ours\n', at(2026, 12, 8, 10));
    expect(readLog('b1', 50, []).lines.join('\n')).not.toContain('a file of the user');
  });

  it('removes what is older than the days kept, for a bot that is not running too', () => {
    for (const d of ['2026-11-25', '2026-12-01', '2026-12-02', '2026-12-08']) put(`${d}.log`, 'x\n', at(2026, 12, 8));
    put('20261120-101010.log', 'x\n', at(2026, 11, 20));
    tidyLogFolder(dir, at(2026, 12, 8, 9));
    expect(fs.readdirSync(dir).sort()).toEqual(['2026-12-02.log', '2026-12-08.log']);
    tidyLogs('b1', at(2026, 12, 9, 9));
    expect(fs.readdirSync(dir).sort()).toEqual(['2026-12-08.log']);
  });
});
