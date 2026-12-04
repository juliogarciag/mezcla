# 2. Access is an invite on the session or a key in the browser

Status: accepted (2026-12-04, ticket #6)

## Context

Building a playlist costs an Anthropic API call, and Mezcla is public. The owner decided how it is paid for before this ticket: a visitor either brings their own Anthropic API key, which stays in their browser and never reaches Mezcla's server, or redeems an invite code and uses the owner's key through the server, up to a daily quota for each code. There are no accounts: no login and no `users` table.

The ticket fixed the tables, that a code is random and stored only as its SHA-256, that redeeming is a POST with the code carried in the URL fragment, that the invite is checked on every request, that the quota is one conditional SQL statement, and that invites are managed by scripts. It left open the route names, the shape of `context.access`, and what happens when a visitor has both a key and an invite. This record settles those and the choices that came up while building.

## Decision

- **Routes.** `GET /invite` shows the page that redeems (`routes.invite.show`), `POST /invite` redeems (`routes.invite.redeem`) and `POST /invite/leave` stops using the invite (`routes.invite.leave`). An invite link is `/invite#<code>`. The three belong to one controller, `app/actions/invite/controller.tsx`.
- **`context.access` has two states, not three.** `{ kind: 'none' }` or `{ kind: 'invite', invite: { inviteId, label, dailyQuota, remainingToday } }`. The server cannot see a key in local storage and must not be told about one, so "own key" is not a state the server knows. The third state exists in the browser only, in the `OwnKeyPanel` client entry.
- **The invite wins when a visitor has both.** A session with a valid invite uses the owner's key; the visitor's own key stays saved and unused, and the home page says so. The invite costs the visitor nothing, and a rule decided on the server needs no setting to store. To use their own key, a visitor presses "Stop using this invite". When the invite's quota for the day is used up, whether to fall back to the visitor's own key is the playlist builder's decision: this ticket builds nothing that calls Anthropic.
- **The session stores the invite's id and nothing else.** `app/data/session-invite.ts` owns the key. `app/middleware/access.ts` reads the id, asks the database for the invite and today's usage in one query, and puts the answer on the context. A session whose invite is revoked or deleted has the id removed, so un-revoking a row by hand does not silently give access back to sessions that lost it. A session that then holds nothing is destroyed: its row is deleted and its cookie emptied. A visitor without an invite costs no query, no cookie and no session row.
- **Controllers read `context.access` and never the session's invite.** The id in the session says what was once redeemed. Only the middleware's answer says the invite still stands.
- **A code is 128 random bits written as 32 hexadecimal digits**, made with `crypto.getRandomValues`. The table stores its SHA-256 in hex under a unique index. The hash is plain, without salt or stretching: those defend guessable secrets, and there is nothing to guess in 128 random bits. For the same reason redeeming has no rate limit and the lookup is an ordinary indexed comparison.
- **The script and the app share the code's module.** `tools/invite.ts` is TypeScript that Node runs as it is, and it imports `app/data/invite-code.ts`. A test creates an invite with the script's SQL and redeems it through the router.
- **Invites are written by the owner's scripts only.** `tools/invite-commands.ts` holds the SQL that creates, lists and revokes; the app has no code that writes to `invites`. `wrangler d1 execute` takes SQL as text with no bound parameters, so the module puts in only numbers it checked and text it quoted, and a test stores a label written like SQL.
- **Invite ids are `integer primary key autoincrement`**, so an id is never reused and a session that holds a deleted invite's id cannot match a later invite. They are short enough to type after `pnpm invite:revoke`.
- **The quota is counted per UTC day in `invite_usage`**, one row for each invite and day. `consumeInvitePlaylist` is a single `insert ... on conflict do update ... where playlist_count < daily_quota ... returning`: it adds the day's row at 1 or raises the count while it is under the quota, and returns no row when the quota is used up or the invite is revoked. The quota is read inside the statement, so a quota the owner changes applies to the next call. The playlist builder calls it before spending the owner's key; a playlist that then fails has still used one.
- **Redeeming gives the session a new id** (`session.regenerateId(true)`), so a session id planted in the browser before redeeming gains nothing. Leaving destroys a session that held only the invite, and gives a new id to one that holds something else.
- **One message for every refused code**, malformed, unknown or revoked, with status 400 and no change to the session. A body that cannot be parsed or is over the form's limits gets the same status, not a server error.
- **The code leaves the address bar as it is read.** `RedeemInviteForm` takes a fragment shaped like a code, replaces the history entry with the same URL without it, puts the code in the form and submits it. It also listens for `hashchange`, because opening an invite link while the invite page is showing loads nothing. The same form, without JavaScript, redeems a code pasted by hand.
- **A link does not replace an invite by itself.** `cop()` refuses a POST from another site, but any site can send a visitor to `/invite#<code>`, and the form would then post from Mezcla's own origin. In a session that already has an invite the code is put in the field, the page names the invite it would replace, and the visitor presses Redeem or does not. In a session without one there is nothing to lose, and the link redeems at once.
- **The own key's field is not in a form and has no name**, and it is rendered only once the component has hydrated and read local storage. A field in a form is one edit away from a request that carries the key. `app/actions/public/own-key-storage.ts` is the only module that touches the local storage entry (`mezcla.anthropicApiKey`), and the page shows the key masked: `sk-ant-…` and its last four characters.
- **The redeem action parses its form itself.** `formData()` is that action's middleware, limited to a few small parts and no files, not a router-wide one: no other route has a body to parse.

## Consequences

- Every request from a session that redeemed an invite costs one more D1 query. In exchange, revoking takes effect on the next request, with no cache to expire.
- Anyone who has a code can redeem it in any number of browsers; all of them share the invite's daily quota. The owner sees the usage with `pnpm invite:list` and ends it with `pnpm invite:revoke`.
- A leaked database gives no codes. A leaked code is ended by revoking it.
- Rows in `invite_usage` are never deleted. One row for each invite and day stays small; a clean-up belongs with the one for expired sessions (#2).
- The server-rendered home page cannot say "you are using your own key": until `OwnKeyPanel` hydrates it says it is looking for a key. What the server does render, for a visitor without an invite, is both ways in and the link to the invite page. A visitor without JavaScript can redeem and leave an invite, and cannot use an own key at all, which is true of the product: the browser is what calls Anthropic with it.
- The content security policy is unchanged. The playlist builder adds `connect-src https://api.anthropic.com` when the browser first calls Anthropic.
- A session with an invite that opens another invite's link has one more button to press.
- The debug handle has `ownKey` and `redeemInviteForm`. Neither holds the key or the code.
- `tools/invite.ts` needs Node 24, which the repository already requires, to run TypeScript without a build.

## Alternatives considered

- **`context.access` with three states, the browser telling the server it has a key** (a cookie or a header saying so). It would let the server render the right sentence at once, and it would make a fact about the visitor's key part of every request for nothing the server needs.
- **Letting the visitor choose between key and invite.** A preference to store and a control to explain, for a case where one answer is free for the visitor and the other is not.
- **Keeping the invite's label and quota in the session** to save the query. Revoking would then wait for the session to expire or need a second mechanism.
- **Always destroying the session on leave.** It works while the invite is all a session holds; the next feature that keeps something in the session would lose it on leave. So the session is destroyed only when nothing else is in it.
- **The scripts' SQL in `app/data/`.** It would keep one folder for SQL and put code in `app/` that the app must never run.
- **Random text ids for invites.** Not guessable, and not needed: an id is never shown to a visitor and gives nothing without the session cookie's signature.
- **Posting the code with `fetch`.** The form does the same with no second mutation path, and still works without JavaScript.
