import { clientEntry, on, type Handle } from 'remix/component';

import { recordDebugState } from '../../ui/public/debug-state.ts';

interface ClickCounterProps {
  initialCount: number;
}

/**
 * A button that counts its clicks in the browser and forgets them on reload. It is the first
 * component that runs in the browser: its id is the URL its module is served at, then its export.
 */
export const ClickCounter = clientEntry(
  '/assets/app/actions/public/click-counter.js#ClickCounter',
  function ClickCounter(handle: Handle<ClickCounterProps>) {
    let count = handle.props.initialCount;
    const signal = handle.signal;

    // A queued task runs in the browser only, once the component is in the page.
    handle.queueTask(() => {
      recordDebugState({
        name: 'clickCounter',
        readState: () => ({ count }),
        signal,
      });
    });

    function handleClick(): void {
      count += 1;
      handle.update();
    }

    return () => (
      <button type="button" mix={on('click', handleClick)}>
        Count in the browser <output data-click-count>{count}</output>
      </button>
    );
  },
);
