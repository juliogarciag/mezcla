import type { Handle } from 'remix/component';

import { routes } from '../routes.ts';
import { Document } from '../ui/document.tsx';
import { ClickCounter } from './public/click-counter.tsx';

interface HomePageProps {
  /** The request's content security policy nonce, for the document's script tag. */
  nonce: string | undefined;
  /** How many times this session pressed the session button. */
  sessionCount: number;
}

/**
 * The skeleton's home page. It has no product on it yet, only one proof for each half of the
 * stack: a button that counts in the browser and a button that counts in the session.
 */
export function HomePage(handle: Handle<HomePageProps>) {
  return () => (
    <Document title="Mezcla" nonce={handle.props.nonce}>
      <h1>Mezcla</h1>
      <p>Turns a prompt into an Apple Music playlist. There is nothing to try yet.</p>
      <h2>In the browser</h2>
      <ClickCounter initialCount={0} />
      <h2>In the session</h2>
      <form method="post" action={routes.sessionCount.href()}>
        <button type="submit">Count in the session</button>{' '}
        <output data-session-count>{handle.props.sessionCount}</output>
      </form>
    </Document>
  );
}
