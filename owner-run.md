# The owner's runs against real Apple Music (2026-12-04)

## 1. connect.mjs: the sign-in on a localhost page in Safari

```
Sign-in page: http://localhost:8791/
Waiting for you to click "Connect Apple Music" and sign in (Ctrl+C gives up)...
Apple signed you in. The sign-in (a token of 246 characters) is stored in ~/.config/mezcla/user-token.json, readable by you only.
```

An earlier build served the page with `Referrer-Policy: no-referrer`, and Apple answered
`AUTHORIZATION_ERROR / Unauthorized`. Without that header the sign-in completes (commit e875888).

## 2. check.mjs: the token works from a script

```
The developer token alone (GET /v1/storefronts/us): status 200
Signed in 0.0 days ago (2026-12-05T02:53:45.276Z).
Your storefront: ….
A catalog search: found Billie Jean by Michael Jackson.
Your library: answered.
The mezcla folder: not there yet: the first save creates it.
The sign-in works from a script: Apple answered the catalog and the library.
```

The prove-first build also printed: `The token is opaque (246 characters, not a JWT): it does not say when it ends.`

## 3. search.mjs: ten songs, one of them made up

Input: Hyperballad / Björk, Under Pressure / Queen, Blue / Joni Mitchell, Halo / Beyonce,
The Sound of Silence / Simon and Garfunkel, One / U2, Dog Days Are Over / Florence and the Machine,
La Flor de la Canela / Chabuca Granda, Paranoid Android / Radiohead,
A Song That Does Not Exist Zzyzx / Nobody At All.

```
Hyperballad / Björk  →  Hyperballad / Björk  (title ok, artist ok)
Under Pressure / Queen  →  Under Pressure (Live At Wembley Stadium / July 1986) / Queen  (title ok, artist ok)
Blue / Joni Mitchell  →  Blue / Joni Mitchell  (title ok, artist ok)
Halo / Beyonce  →  Halo / Beyoncé  (title ok, artist ok)
The Sound of Silence / Simon and Garfunkel  →  The Sound of Silence / Simon & Garfunkel  (title ok, artist ok)
One / U2  →  One / U2  (title ok, artist ok)
Dog Days Are Over / Florence and the Machine  →  Dog Days Are Over / Florence + the Machine  (title ok, artist ok)
La Flor de la Canela / Chabuca Granda  →  La Flor de la Canela / Chabuca Granda  (title ok, artist ok)
Paranoid Android / Radiohead  →  Paranoid Android / Radiohead  (title ok, artist ok)
A Song That Does Not Exist Zzyzx / Nobody At All  →  NO MATCH  (title DIFFERENT, artist DIFFERENT)

9 of 10 have a match; 9 are the songs asked for and go into playlist.json.
```

"Under Pressure" came back as a live recording: the title fits once its bracket is set aside, so it is not flagged.

## 4. save.mjs

First run, refused:

```
Apple Music refused the stored sign-in (status 403). Run connect.mjs to sign in again. If it keeps happening, the Apple ID may have no Apple Music subscription, or Sync Library may be off.
```

Second run, a minute later, same input, no new sign-in:

```
{
  "name": "Mezcla skill test",
  "trackCount": 9,
  "folder": "mezcla",
  "playlistId": "…",
  "isFolderCreated": true
}
```

Which request Apple refused the first time is not known: the message did not say then. It does now.
