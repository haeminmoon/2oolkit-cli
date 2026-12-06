/**
 * Keeps the named properties of an object out of what `console.log`, `util.inspect` and `JSON.stringify` show.
 *
 * A client holds the keys it was given — and what it derives from them: a signer, a session, a bearer token. A
 * program that uses the clients as a library logs objects now and then (a debug line, an error handler that dumps
 * its context), and a key printed that way ends up in a log file, a terminal scrollback or a crash report. The
 * properties stay what they are for the code that uses them; they are only no longer listed.
 *
 * Called first thing in a constructor (after `super()`): a property that does not exist yet is created hidden, so
 * a value assigned to it later stays hidden too.
 */
export function hideFromInspection(target: object, ...names: string[]): void {
  for (const name of names) {
    const existing = Object.getOwnPropertyDescriptor(target, name);
    if (existing) Object.defineProperty(target, name, { ...existing, enumerable: false });
    else Object.defineProperty(target, name, { value: undefined, writable: true, configurable: true, enumerable: false });
  }
}
