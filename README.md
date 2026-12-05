# Same Spot

Point out the **same real-world spot on several photos** from Wikimedia Commons: an exact
point such as a crack in a wall, or an area such as a whole building. Give the spot a size, a
Wikidata item and coordinates with a radius, and see it light up on every photo and on the
map at once.

**Live: <https://daanvr.github.io/same-spot/>** — open it and choose *Try the example*.

It is a static web app (Vue 3, TypeScript, [Codex](https://doc.wikimedia.org/codex/), Leaflet).
There is no server: photos and search results come straight from Commons and Wikidata, and
your work is kept in your browser until you choose to save it to your Commons user page.

## What it does

**1. Collect photos** of one place, in any mix of these ways:

- **Depicts** – type what the photos show in plain words, pick the matching Wikidata item
  from the suggestions, and get every file whose structured data says it depicts that item
  (`haswbstatement:P180=…`). The suggestions go by the beginning of a name, as on Wikidata
  itself, and by the words when no name begins like that: *eiffel tower paris* finds the
  Eiffel Tower. The item's Commons category is offered alongside, because not every photo
  has structured data.
- **Category** – with autocomplete; step into subcategories or include them all (five levels
  deep).
- **Map** – find photos by where they are. Click a point and set a radius (10 m to 10 km),
  or draw an area of any shape. Every photo on Commons with a location inside it shows as a
  dot on the map and in the list, nearest first. Commons can hold two locations for a photo:
  where the subject is (the *object location*) and where the camera stood. The tool goes by
  the subject's location and, for photos that have none, by the camera's; you can also go by
  one of the two only. Click a dot to see the photos at that place, hover over a photo to
  find its dot, or add everything in the area at once. A spot that has coordinates offers
  *Find photos near this spot*, which opens this map around it.
- **Uploader** – everything one person uploaded, newest first.
- **Search** – Commons full-text search, including keywords such as `incategory:`.
- **Paste a list** – file names, file page links or M-ids.

A set holds up to 60 photos; ten or twelve fit on one screen without scrolling.

**2. Mark the spot.** Click the same spot in every photo. Drag the ring to say how large it
is; a radius of zero is an exact point. Scroll to zoom up to 8× for pixel precision, nudge
with the arrow keys by one image pixel, or say *not visible here*. **Hover over a spot and it
lights up on every photo and on the map**; *Close-up* zooms all photos in on the selected
spot so you can compare them side by side.

**3. Place it on the map.** Set coordinates on satellite imagery (or a street map) and drag
the circle's handle to say how coarse the location is. Coordinates can also be pasted, taken
from the linked Wikidata item or from a photo's object location; camera positions of the
photos can be shown too. Once a spot has coordinates, *Find photos near this spot* looks for
more photos of it on the map (see *Map* above).

**Keep and share it.** Sets are stored in the browser as you work, with undo and redo. They
can be saved as a page under your own Commons user page, opened again on another device,
and shared with a link that anyone can open read-only and copy. Export as a JSON file, a
CSV table, or as *depicts* statements with the marked area (QuickStatements format).

The interface is available in English and Dutch, in light and dark mode, and can be used
with the keyboard (press <kbd>?</kbd> for the shortcuts).

## How positions are stored

Positions are **fractions of the original image**, never thumbnail pixels: `x` from the left
edge (of the width), `y` from the top edge (of the height) and the radius `r` as a fraction of
the image **width**. They hold at any zoom level and at any resolution. The file's
dimensions and SHA-1 at the time of marking are kept too, so pixel values can be derived and
an overwritten file is noticed.

```jsonc
{
  "schema": "same-spot/1",
  "id": "exampledomtower",
  "title": "Dom Tower of Utrecht (example)",
  "description": "optional",
  "files": [
    {
      "mid": "M23817054",                 // MediaInfo id: survives a file rename
      "title": "File:Example.jpg",
      "width": 4000, "height": 3000,       // of the original that was marked
      "mime": "image/jpeg", "sha1": "…", "timestamp": "…",
      "url": "https://upload.wikimedia.org/…", "thumb": "https://upload.wikimedia.org/…",
      "artist": "…", "license": "CC BY-SA 4.0",
      "camera": { "lat": 52.09, "lon": 5.12 }, "object": null
    }
  ],
  "spots": [
    {
      "id": "k3m9x2pa",
      "label": "Whole tower",
      "color": "#00b3ff",
      "item": { "id": "Q3368242", "label": "Dom Tower of Utrecht" },   // optional
      "geo": { "lat": 52.09065, "lon": 5.121319, "radius": 15 },      // optional, radius in metres
      "note": "optional",
      "marks": {
        "M23817054": { "x": 0.5123, "y": 0.4071, "r": 0.18 },   // r = 0: an exact point
        "M1234567": { "absent": true }                           // looked for, not visible
        // no entry: not looked at yet
      }
    }
  ],
  "created": "2026-12-05T00:00:00.000Z",
  "modified": "2026-12-05T00:00:00.000Z"
}
```

Everything that is read back in (from browser storage, an imported file or a wiki page) goes
through `normalizeSet` in [`src/lib/model.ts`](src/lib/model.ts): unknown fields are dropped,
numbers are range-checked and media URLs must point at Wikimedia's upload hosts.

### Exports

| Export | Contents |
| --- | --- |
| Complete file (JSON) | The set as above. Can be imported again anywhere. |
| Table (CSV) | One row per spot per photo: spot, Wikidata item, coordinates, file, M-id, status, `x` `y` `radius` as fractions, the same in pixels on the original, and the area as a IIIF `pct:` region. |
| Depicts statements | For spots with a Wikidata item: `M… P180 Q… P2677 "pct:x,y,w,h"` lines for QuickStatements – *depicts* with *relative position within image* as qualifier. Nothing is edited by the tool itself. |

## Where your work is kept

**In the browser first.** Every change is written to `localStorage` (`samespot:index`,
`samespot:set:<id>`, `samespot:prefs`). Nothing leaves the device. The tool can be open in
several tabs: a tab that changed nothing never writes, and tabs follow each other's changes.

**On Commons, when you ask for it.** *Save to Commons* writes the set to

```
User:<your name>/Same Spot/<title>-<id>
```

as an ordinary wikitext page: a short summary (title, description, the spots with their
Wikidata items and coordinates, a gallery of the files, a link that opens the set in the
tool) followed by the JSON in a `<syntaxhighlight>` block. Text that came from a person is
wrapped in `<nowiki>` and wikitext-significant characters inside the JSON are written as
`\uXXXX`, so nothing in a set can act as wikitext. An ordinary page was chosen over a
`.json` page because it needs only the *edit pages* grants, not the far more sensitive *edit
your user CSS/JSON/JavaScript* grant.

Saving is always an explicit action – it is a public edit under your name. The tool
remembers which revision it last saw; if the page was changed elsewhere since, it asks which
version to keep instead of overwriting. Reading a saved set needs no account.

## Sign-in

Sign-in uses OAuth 2.0 (authorization code with PKCE) against Meta-Wiki, entirely in the
browser: there is no client secret and no backend.

*Log in* opens Wikimedia's own page in a small window; you never type a password into the
tool. When the browser blocks that window, the whole page goes to Wikimedia instead and
comes back to where you were. The tool keeps the session in this browser until you log out,
renews it in the background, and follows other tabs: log out in one and all are logged out.
A lost connection does not end the session; only Wikimedia saying no does. If logging in
does not work, the tool says why (cancelled, could not be verified, not accepted, or what
the server answered).

> **Status:** the OAuth client for the public site has not been registered yet, so on
> <https://daanvr.github.io/same-spot/> *Save to Commons* and *Log in* explain that this is
> not available yet. Everything else works, including opening sets other people saved.
> Registering the client is the only step left; until then the flow below has not run
> against Meta-Wiki itself.

What has and has not been tested:

- **Saving and opening pages on Commons** with an OAuth 2.0 access token was done for real,
  from the development build with an owner-only token.
- **The sign-in flow** (the window, the callback page, PKCE, the token exchange, renewal,
  logging out, popups blocked) is tested against a stand-in for Meta-Wiki: in unit tests,
  and in a real browser by `npm run test:e2e`. The requests are the ones [MediaWiki
  documents](https://www.mediawiki.org/wiki/OAuth/For_Developers#OAuth_2.0) for a
  non-confidential client, the same that Wikimedia's own browser example
  ([apiclient-wiki](https://github.com/wikimedia/apiclient-wiki)) sends.
- **Not tested:** the round trip with Meta-Wiki and a registered client. Try *Log in* once
  after registering.

To switch it on:

1. Go to <https://meta.wikimedia.org/wiki/Special:OAuthConsumerRegistration/propose/oauth2>.
2. Fill in:
   - **Application name:** Same Spot
   - **Callback URL:** `https://daanvr.github.io/same-spot/callback.html`
   - **Client is confidential:** *unchecked* (a public client; PKCE is used)
   - **Allowed grant types:** authorization code, refresh token
   - **Applicable project:** `commonswiki`
   - **Grants:** *Edit existing pages* and *Create, edit, and move pages* (plus the basic
     rights). Nothing else is needed.
3. Put the client ID you get in `oauthClientId` in [`src/config.ts`](src/config.ts) and push.
   The client ID is public; there is no secret to keep.

Until the consumer is approved it only works for the account that registered it.

## Development

Requires Node 22 or newer.

```bash
npm install
npm run dev          # http://localhost:5183
npm run dev:standin  # the same, with a stand-in for Wikimedia's sign-in (see below)
npm test             # unit tests (vitest)
npm run test:e2e     # headless Chrome: logging in against the stand-in, the top bar at every width
npm run build        # type-check and build into dist/
npm run preview      # serve the build on http://localhost:5184
npm run check:secrets
```

### Signing in locally

Copy `oauth_config.example.json` to `oauth_config.local.json` (git-ignored) and fill in one of:

- `accessToken` – an *owner-only* OAuth 2.0 access token from Meta-Wiki. The dev server
  then acts as you without any sign-in step; the header shows a `DEV` badge.
- `clientId` – the client ID of a consumer whose callback is
  `http://localhost:5183/callback.html`, to exercise the real sign-in flow.

That file is read **at run time, by a development build, on a loopback host only**
([`src/api/devOverride.ts`](src/api/devOverride.ts)). It is not imported, not a `VITE_*`
variable and not in `public/`, so neither the token nor the code path can end up in a
production bundle. `npm run check:secrets` fails if anything token-shaped is found in `dist/`
or in a tracked file; CI runs it before every deploy.

### Trying the sign-in flow without a registered client

`npm run dev:standin` runs the development server with a stand-in for Meta-Wiki's
authorization server ([`dev/oauth-standin.ts`](dev/oauth-standin.ts)). *Log in* then goes
through the whole flow on your own computer: a page that says it is not Wikimedia asks
*Allow* or *Cancel*, and the tool trades the code for tokens with PKCE, exactly as it will
with Meta-Wiki. The terminal shows what the stand-in saw.

- With an `accessToken` in `oauth_config.local.json`, *Allow* hands that token to the tool,
  so after logging in it talks to the real Wikimedia Commons under your name: **saving is a
  real, public edit**. Log out when you are done; that removes the token from the browser.
- Without one, the tool gets a made-up token. Commons does not accept it, so logging in
  ends with "did not accept the login"; everything up to that point is the real flow.

The stand-in exists in the development server only, answers only when asked for by
`localhost`, `127.0.0.1` or `[::1]`, and never writes a code or a token to its log.

`npm run test:e2e` drives headless Chrome through that flow (the sign-in window, Cancel,
Allow, renewal, a second tab, popups blocked, logging out) with made-up tokens and with
"who am I" answered locally: nothing leaves the computer and no account is involved. It
needs Chrome, Chromium or Edge (`CHROME_PATH` to point at one).

### Finding photos by location

[`src/api/located.ts`](src/api/located.ts) asks Commons' location search (`geosearch` of the
GeoData extension) for the files in a box of latitudes and longitudes, with all the
coordinates of each file, so that both the camera's and the subject's location are known.
The server gives at most 500 files per box, the ones nearest to its middle, and has no next
page. A box that comes back full is therefore cut into four and asked again, from the middle
of the area outwards, until every box is complete or 24 boxes or 2,000 files have been
fetched. Requests go one at a time. When the search answers that it is too busy, the tool
waits and tries again (up to five times per box) and keeps what it already found; answers
are kept in memory for ten minutes, so trying again continues where it stopped.
[`src/lib/area.ts`](src/lib/area.ts) holds the geometry (circles, polygons, boxes), without
the DOM and unit-tested. Whether a file counts as in the area is decided in the browser,
from the location that was chosen: the subject's, the camera's, or the subject's when there
is one.

### The top bar at every width

The same command then sweeps the top bar from 320 to 1920 px ([`e2e/header.mjs`](e2e/header.mjs)),
in both languages, logged out and logged in, with the longest label on the save button, while
the title is being edited, and when the browser refuses to store. It checks what has to hold
with any font and any wording: the page is never wider than the window, every control is
inside the bar and wide enough for what is in it, the title keeps room, and no word is cut off
for want of a fraction of a pixel. `node e2e/header.mjs --show` prints what the bar looks like
at each width, `--shots=<folder>` saves pictures of it, and a URL as argument sweeps a site
that is running.

### Layout

```
src/
  api/          Commons, Wikidata, OAuth and the wiki page store
  lib/          data model, page format, exports, geometry – no DOM, unit-tested
  stores/       the sets in this browser (undo, persistence), sync with Commons, UI state
  components/   collect/ (step 1), mark/ (step 2: photos, spots, map), dialogs/
  i18n/         en.json, nl.json, qqq.json (message documentation)
public/         callback.html (OAuth redirect target), the bundled example set
dev/            the stand-in for Wikimedia's sign-in (development server only)
tests/          vitest
e2e/            in a real browser: the sign-in flow, the top bar at every width
scripts/        check-no-secrets.mjs, i18n-keys.mjs
```

### Translations

Messages are in the banana format used across Wikimedia (`$1` parameters,
`{{PLURAL:$1|one|other}}`), one file per language in `src/i18n/`, documented in `qqq.json`.
To add a language, add `<code>.json`, register it in `src/i18n/index.ts` and in
`tests/i18n.test.ts`. The tests check that every language has every message with the same
parameters, that every message is documented, and that the source uses no key that does
not exist.

### Deployment

Every push to `main` runs the unit tests and the browser test, builds, runs the secrets
check and publishes `dist/` to GitHub Pages
([`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)).

## Security and privacy

- **No access token in the published site.** See *Signing in locally* above.
- **Signing in:** the code Wikimedia sends back is only traded in by the browser that asked
  for it (PKCE and a `state` check), it is taken out of the address bar at once, and the
  callback page hands it to this site only. A session ends when you log out; nothing of a
  sign-in attempt is kept once it is over.
- **Content-Security-Policy** on the built page: scripts only from the site itself; requests
  only to Commons, Wikidata and Meta-Wiki; images only from Wikimedia's media hosts and the
  two map tile services.
- **Nothing from a set is trusted**: sets are validated on every read, and labels, notes
  and file names are never interpreted as HTML or wikitext.
- **Edits happen only when you press Save**, only to pages under your own user page, with an
  edit summary that names the tool.
- **What third parties see:** Wikimedia (photos, search), Esri (satellite imagery) and
  OpenStreetMap (street map) receive ordinary requests from your browser, and with them your
  IP address. There is no analytics and no other server.

## Limits

- The spot is a circle, not an outline.
- Photos only: audio, video and PDF files are left out of search results.
- A set holds up to 60 photos.
- The map search covers an area up to about 45 km across and fetches at most 2,000 located
  files, in at most 24 boxes. Where there are more, it says the list is incomplete and shows
  what it found, working outwards from the middle; make the area smaller to see the rest.
  Photos without coordinates on Commons cannot be found this way.
- Clicking a point and drawing an area on the map need a mouse or a touch screen. With the
  keyboard, search for a place on the map or start from a spot, and set the radius with the
  slider.
- Saving to Commons from the public site needs the OAuth client to be registered (see
  *Sign-in*).
- The *depicts* export produces statements for QuickStatements; the tool does not write
  structured data itself.

## Credits

Built with [Codex](https://doc.wikimedia.org/codex/), the Wikimedia design system, and with
[Vue](https://vuejs.org/) and [Leaflet](https://leafletjs.com/). Satellite imagery © Esri and
its data providers; street map © OpenStreetMap contributors. Photos in the example are by
their authors on Wikimedia Commons, under the licences shown in the tool.

No licence has been chosen for this repository yet.
