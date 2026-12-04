/**
 * The state browser code offers to the debug handle (`window.__app`, see entry.dev.ts). The
 * handle exists in development builds only; in production the state is recorded and nothing
 * reads it.
 */
const stateReaders = new Map<string, () => unknown>();

/** Call it from a queued task or an event handler, which run in the browser only. */
export function recordDebugState(name: string, readState: () => unknown): void {
  stateReaders.set(name, readState);
}

export function readDebugState(): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  for (const [name, readState] of stateReaders) {
    state[name] = readState();
  }
  return state;
}
