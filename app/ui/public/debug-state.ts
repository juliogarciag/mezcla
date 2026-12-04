/**
 * The state browser code offers to the debug handle (`window.__app`, set in entry.ts). The handle
 * exists in development builds only; in production the state is recorded and nothing reads it.
 */
const stateReaders = new Map<string, () => unknown>();

interface DebugStateOptions {
  /** The field of `window.__app.readState()`. One live component for each name. */
  name: string;
  readState: () => unknown;
  /**
   * The component's `handle.signal`, read during setup: the state is forgotten when the
   * component is removed. Read later, the signal of a component already removed never aborts.
   */
  signal: AbortSignal;
}

/**
 * Call it from a queued task or an event handler, which run in the browser only. A component
 * that can be on a page more than once puts what tells its instances apart in the name.
 */
export function recordDebugState(options: DebugStateOptions): void {
  // A component removed before its queued task ran has nothing to offer.
  if (options.signal.aborted) {
    return;
  }
  if (stateReaders.has(options.name)) {
    throw new Error(`Debug state "${options.name}" is already recorded by a live component.`);
  }
  stateReaders.set(options.name, options.readState);
  options.signal.addEventListener('abort', () => {
    stateReaders.delete(options.name);
  });
}

export function readDebugState(): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  for (const [name, readState] of stateReaders) {
    state[name] = readState();
  }
  return state;
}
