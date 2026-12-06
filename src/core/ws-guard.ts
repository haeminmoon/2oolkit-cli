/**
 * What every WebSocket client wraps its frame handler in.
 *
 * A frame comes from the exchange. Whatever is in it — `null`, a number, an object without the field a handler
 * reaches into — handling it must not throw out of the socket callback: nothing catches an exception there, the
 * process ends, and a bot that had just sent an order ends with it. The frame that could not be handled is dropped
 * and the problem is handed to `report`, which each client connects to its own error channel (and which may itself
 * not throw out of the callback either).
 */
export function guarded<A extends unknown[]>(handle: (...args: A) => void, report: (err: Error) => void): (...args: A) => void {
  return (...args: A) => {
    try {
      handle(...args);
    } catch (err) {
      try {
        report(err instanceof Error ? err : new Error(String(err)));
      } catch {
        // an error listener that throws must not end the process either
      }
    }
  };
}

/** A decoded frame a handler may reach into: JSON `null`, numbers, strings and booleans are valid JSON and are not. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}
