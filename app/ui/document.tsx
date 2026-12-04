import type { Handle, RemixNode } from 'remix/component';

/** Where tools/build-browser.ts writes app/ui/public/entry.ts. */
const ENTRY_SCRIPT_URL = '/assets/app/ui/public/entry.js';

interface DocumentProps {
  title: string;
  /** The request's content security policy nonce: `getCspNonce(context)`. */
  nonce: string | undefined;
  children: RemixNode;
}

export function Document(handle: Handle<DocumentProps>) {
  return () => (
    <html lang="en">
      <head>
        <meta charSet="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>{handle.props.title}</title>
        <script type="module" src={ENTRY_SCRIPT_URL} nonce={handle.props.nonce}></script>
      </head>
      <body>{handle.props.children}</body>
    </html>
  );
}
