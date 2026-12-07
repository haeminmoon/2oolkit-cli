import * as fs from 'fs';
import * as path from 'path';

/**
 * A bot's output, one file per day (owner, 2026-12-08: "일자별로 일주일치만 보관하고 지난건 그냥 정리"). The bot program
 * prints plain lines without a time; a bot runs for weeks. So its output does not go into a file directly: it goes
 * through a pipe to a small program of its own (`LOG_WRITER`, run by this Node.js with `-e`, detached like the bot) that
 * puts the time in front of each line, writes the lines of a day into `logs/<YYYY-MM-DD>.log` (the computer's own
 * date), and removes what is older than `KEEP_DAYS`. It ends when the bot's output ends — when the bot and whatever it
 * started are gone — and says so in the file. It gets no key: its environment is the bot's without the accounts.
 *
 * Nothing in it may throw while the bot runs — a writer that is gone makes the bot's next line fail. A day that
 * passes `DAY_LIMIT_BYTES` keeps one line saying so and nothing more until the next day. A file is opened without
 * following a link, and never written outside the folder it was given.
 *
 * The program is one plain string (no backtick, no dollar-brace) so that it can be handed to `node -e`; its body is
 * also exported as a function source for tests, which call it with a clock and an input of their own.
 */
export const KEEP_DAYS = 7;
export const DAY_LIMIT_BYTES = 64 * 1024 * 1024;

/** `YYYY-MM-DD.log`: one day of a bot's output. */
export const DAY_FILE = /^(\d{4})-(\d{2})-(\d{2})\.log$/;
/** `YYYYMMDD-HHMMSS.log`: one start's output, as versions before the day files wrote it. */
export const START_FILE = /^\d{8}-\d{6}\.log$/;

const BODY = [
  "function writeLog(dir, label, now, input, fs, path, keepDays, limit) {",
  "  'use strict';",
  "  var DAY = /^(\\d{4})-(\\d{2})-(\\d{2})\\.log$/;",
  "  var OLD = /^\\d{8}-\\d{6}\\.log$/;",
  "  var flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0);",
  "  var day = '';",
  "  var fd = -1;",
  "  var size = 0;",
  "  var full = false;",
  "  var atStart = true;",
  "  function two(n) { return (n < 10 ? '0' : '') + n; }",
  "  function dayOf(d) { return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()); }",
  "  function timeOf(d) { return two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()); }",
  "  function tidy(d) {",
  "    var first = new Date(d.getFullYear(), d.getMonth(), d.getDate() - (keepDays - 1));",
  "    var names = [];",
  "    try { names = fs.readdirSync(dir); } catch (e) { return; }",
  "    names.forEach(function (name) {",
  "      try {",
  "        var m = DAY.exec(name);",
  "        var old = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) < first : OLD.test(name) && fs.lstatSync(path.join(dir, name)).mtime < first;",
  "        if (old) fs.unlinkSync(path.join(dir, name));",
  "      } catch (e) { /* held, or gone already */ }",
  "    });",
  "  }",
  "  function open(d) {",
  "    var wanted = dayOf(d);",
  "    if (wanted === day && fd >= 0) return;",
  "    if (fd >= 0) { try { fs.closeSync(fd); } catch (e) { /* closed */ } }",
  "    fd = -1;",
  "    day = wanted;",
  "    full = false;",
  "    try {",
  "      fd = fs.openSync(path.join(dir, wanted + '.log'), flags, 384);",
  "      size = fs.fstatSync(fd).size;",
  "      // a file that ends inside a line (a writer that was killed): what comes now starts on a line of its own",
  "      if (size > 0) {",
  "        var last = Buffer.alloc(1);",
  "        var r = fs.openSync(path.join(dir, wanted + '.log'), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));",
  "        try { fs.readSync(r, last, 0, 1, size - 1); } finally { fs.closeSync(r); }",
  "        if (last[0] !== 10) { fs.writeSync(fd, '\\n'); size += 1; }",
  "      }",
  "    } catch (e) { if (fd < 0) fd = -1; }",
  "    tidy(d);",
  "  }",
  "  // always: a line of this program (where a start begins, where the output ended) — written also past the",
  "  // day's limit, since what is shown of a bot is read from the last start line",
  "  function put(text, always) {",
  "    if (fd < 0 || (full && !always)) return;",
  "    var data = Buffer.from(text, 'utf8');",
  "    if (!always && size + data.length > limit) {",
  "      full = true;",
  "      data = Buffer.from((atStart ? '' : '\\n') + timeOf(now()) + ' ---- 2oolkit: more than ' + Math.round(limit / 1048576) + ' MB today; the rest of this day is not kept ----\\n', 'utf8');",
  "    }",
  "    try { fs.writeSync(fd, data); size += data.length; } catch (e) { /* a full disk: the line is lost, the bot goes on */ }",
  "  }",
  "  function note(text) {",
  "    var d = now();",
  "    open(d);",
  "    put((atStart ? '' : '\\n') + timeOf(d) + ' ---- 2oolkit: ' + text + ' ----\\n', true);",
  "    atStart = true;",
  "  }",
  "  function take(chunk) {",
  "    var text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');",
  "    var out = '';",
  "    var d = now();",
  "    for (var i = 0; i < text.length; ) {",
  "      if (atStart) {",
  "        if (dayOf(d) !== day) { if (out) { put(out); out = ''; } open(d); }",
  "        out += timeOf(d) + ' ';",
  "        atStart = false;",
  "      }",
  "      var end = text.indexOf('\\n', i);",
  "      if (end < 0) { out += text.slice(i); break; }",
  "      out += text.slice(i, end + 1);",
  "      i = end + 1;",
  "      atStart = true;",
  "    }",
  "    if (out) put(out);",
  "  }",
  "  note(label);",
  "  input.on('data', function (chunk) { try { take(chunk); } catch (e) { /* never in the bot's way */ } });",
  "  input.on('error', function () { /* the end comes next */ });",
  "  input.on('end', function () {",
  "    try { note('the output of the bot ended'); } catch (e) { /* nothing to add */ }",
  "    if (fd >= 0) { try { fs.closeSync(fd); } catch (e) { /* closed */ } }",
  "    fd = -1;",
  "  });",
  "}",
].join('\n');

/** The writer as a function source: `new Function('return ' + LOG_WRITER_FUNCTION)()`. For tests. */
export const LOG_WRITER_FUNCTION = BODY;

/** The program handed to `node -e`; its arguments are the folder and the first line. */
export const LOG_WRITER = [
  BODY,
  "process.on('uncaughtException', function () { /* never in the bot's way */ });",
  "process.on('SIGINT', function () { /* the bot's output decides when this ends */ });",
  "process.on('SIGHUP', function () { /* the same */ });",
  "process.on('SIGTERM', function () { /* a broad kill (pkill node) would leave the bot writing into nothing: it ends with the output */ });",
  `writeLog(process.argv[1], process.argv[2], function () { return new Date(); }, process.stdin, require('fs'), require('path'), ${KEEP_DAYS}, ${DAY_LIMIT_BYTES});`,
].join('\n');

/** The day a file holds, for a day file. */
export function dayOfFile(name: string): string | undefined {
  return DAY_FILE.test(name) ? name.slice(0, 10) : undefined;
}

/** `YYYY-MM-DD` of a moment, by this computer's clock. */
export function localDay(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** Remove the output that is older than `KEEP_DAYS` days: day files by their day, files of earlier versions by their time. */
export function tidyLogFolder(dir: string, now: Date = new Date()): void {
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (KEEP_DAYS - 1));
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    try {
      const m = DAY_FILE.exec(name);
      const old = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) < first : START_FILE.test(name) && fs.lstatSync(path.join(dir, name)).mtime < first;
      if (old) fs.rmSync(path.join(dir, name), { force: true });
    } catch {
      // held, or gone already
    }
  }
}
