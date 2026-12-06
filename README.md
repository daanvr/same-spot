# Same Spot

Say **where in a photo something is**. Choose a Wikidata item, get the photos on Wikimedia
Commons that may show it, and drag a rectangle around it on each one. Every rectangle becomes
a *depicts* statement (P180) with the qualifier *relative position within image* (P2677) in
the photo's structured data.

**Live: <https://daanvr.github.io/same-spot/>**

It is a static web app (Vue 3, TypeScript, [Codex](https://doc.wikimedia.org/codex/), Leaflet).
There is no server: photos and search results come straight from Commons and Wikidata, and
your work is kept in your browser until you save it to Commons or export it.

## What it does

**1. Choose the item.** One item at a time, in one of three ways:

- **By name** – type ordinary words and pick the item from the suggestions. They go by the
  beginning of a name, as on Wikidata itself, and by the words when no name begins like
  that: *eiffel tower paris* finds the Eiffel Tower. A Q-id works too.
- **On the map** – click where the thing is. The items Wikidata has around that point are
  listed, nearest first. On top come the items that *photos point at*: photos on Commons
  whose subject is located within 25 m of the item, which nearly always means they show it.
  A photo counts for the item nearest to its subject only, so that a busy square does not
  credit every item on it with the same photos.
- **From a category** – choose a Commons category. The tool offers the item the category is
  about and the items its photos already say they depict; the category is then one of the
  places photos are looked for.

**2. Look at the photos that may show it.** They come straight as a gallery, the likeliest
first. Each of these sides can be switched on and off above the gallery:

| Side | What it finds |
| --- | --- |
| Depicts it | Photos whose structured data already says they depict the item. |
| Near | Photos located within 25 m to 1 km of the item (100 m to start with): by where their subject is when Commons knows that, otherwise by where the camera stood. |
| In view | Photos taken up to 250 m to 4 km away whose camera looked towards the item. Off to start with. |
| Category | Photos in the item's Commons category, with or without its subcategories. |
| Same photographer | What the uploader of a photo that shows the item uploaded right before and after it. Off to start with. |

A slider sets how high the photos are, ten pixels at a time: from a wall of small ones to a
photo that fills the window. Every photo in the list is exactly that high; rows fill up from
the left and are not stretched, so the size never changes in jumps. *To do* shows what is
left, *Done* what you decided about and the photos that turned out to have an area on
Commons already. An item always opens on *To do*: whether Commons has an area for a photo
shows when the photo's structured data is read, and that happens as the list is gone
through. A map beside the gallery shows where the photos are when the item has a place; it
can be hidden.

**3. Mark.** Press where the middle of the thing is and drag: the rectangle grows around that
point, wide when you drag sideways, tall when you drag up or down. Let go and it is set; the
next photo is ready.

| Mouse or key | What it does |
| --- | --- |
| Drag on the photo | Draw the area, from its middle outwards |
| Drag on the area, its edges or corners | Move it, resize it |
| <kbd>E</kbd> | The whole photo shows the item (`pct:0,0,100,100`) |
| <kbd>Q</kbd> | The item is not in this photo |
| <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> or <kbd>A</kbd> <kbd>D</kbd> <kbd>W</kbd> <kbd>S</kbd> | To the photo before, after, above, below |
| <kbd>Space</kbd> | Show the current photo in the full window, and back |
| Scroll wheel | Zoom the photo under the pointer. <kbd>+</kbd> and <kbd>−</kbd> zoom too, <kbd>0</kbd> shows the whole photo again |
| <kbd>Shift</kbd> + drag, or the middle button | Move a photo that is zoomed in |
| <kbd>Backspace</kbd> | Take back what was decided about the photo |
| <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Z</kbd> | Undo |
| <kbd>M</kbd>, <kbd>?</kbd> | Show or hide the map; list the shortcuts |

The photo the keys act on is the one under the pointer. Going on to the next photo by itself
and zooming with the wheel can be switched off in the settings.

**4. Save or export.** *Save to Commons* makes the edits under your own name, after showing
what it is about to do. *Export* gives the same as statements for
[QuickStatements](https://quickstatements.toolforge.org/), as a table (CSV) or as a file
(JSON).

The interface is available in English and Dutch, in light and dark mode.

## What is written to Commons

Only this: *file M… depicts item Q…, in this part of the image*.

- A photo that does not say it depicts the item gets the statement with the qualifier, in
  one edit (`wbsetclaim`).
- A photo that says so already gets the qualifier on that statement (`wbsetqualifier`).
  Nothing else on the statement is touched.
- **What others put there is never changed.** A photo that has an area for the item gets
  yours next to it. The one exception is an area you saved from here yourself and moved
  afterwards: that one is replaced, and the review says so.
- **Nothing is ever removed.** "Not in this photo" is remembered in your browser only.

The area is written as the IIIF region `pct:x,y,w,h`, in percent of the image from its top
left corner, with at most two decimals: `pct:23.26,20.76,50.49,56.71`. The whole photo is
`pct:0,0,100,100`. An area always has a width and a height, of a hundredth of a percent at
the least.

Every edit is made as the logged-in user and never anonymously (`assert=user`), names the
revision it was based on, waits when the servers are behind (`maxlag=5`), and has an edit
summary that names the tool. Edits go one at a time, one a second. Each photo is read again
right before it is changed, so that what someone else did meanwhile is kept; a statement
someone removed meanwhile is not put back. An edit that got no answer is not sent again
blindly: the photo is read again, and that shows whether it arrived. A new statement keeps
one id through every try, so that sending it once more cannot make a second one. *Stop*
takes effect between two edits, and is looked at one last time right before an edit goes
out.

## How the photos are ranked

Every side gives a photo a reason, and each reason counts for so much. The numbers are not
measured probabilities; they put the sides in an order that holds in practice.

| Reason | Counts for |
| --- | --- |
| Says it depicts the item | 1 |
| Subject located near the item | 0.95 right there, down to 0.6 at the edge of the circle |
| Camera looked the item's way | up to 0.85: less the further off the middle of the view and the further away |
| In the category | 0.7 |
| Same photographer | 0.6 when taken at the same minute, halving about every 7 minutes; 0.5 for the next upload when the photos do not say when they were taken |
| Camera stood near the item | 0.45 next to it, 0.22 at 100 m: it may as well have looked the other way |

A photo with several reasons gets them combined: each takes away part of the doubt the
others leave. Photos that are equally likely stay in the order they were found, so a list
that is still growing does not reshuffle.

**In view** takes the view of a camera to be a cone around the direction it looked. That
direction comes from the photo's structured data when it states a heading (P7787 on P1259),
and otherwise from the camera's position to the position of its subject. An item in the
middle of the cone and close by counts fully; 30° off the middle about a third is left, and
beyond 45° the photo is not offered. At 300 m half is left, at 600 m a third.

## Where your work is kept

In the browser, in `localStorage`: `samespot:items` (the items you worked on),
`samespot:work:<Q-id>` (what you decided per photo: the area as fractions of the image, or
"not in this photo", and what was saved) and `samespot:prefs`. Nothing leaves the device
until you save or export. The tool can be open in several tabs; they follow each other.

What is read back in is checked: areas have to lie inside the image, ids have to look like
ids, and nothing of it is ever interpreted as HTML.

## Sign-in

Sign-in uses OAuth 2.0 (authorization code with PKCE) against Meta-Wiki, entirely in the
browser: there is no client secret and no backend.

*Log in* opens Wikimedia's own page in a small window; you never type a password into the
tool. When the browser blocks that window, the whole page goes to Wikimedia instead and
comes back to where you were. The tool keeps the session in this browser until you log out,
renews it in the background, and follows other tabs: log out in one and all are logged out.
A lost connection does not end the session; only Wikimedia saying no does.

> **Status:** the OAuth client for the public site has not been registered yet, so on
> <https://daanvr.github.io/same-spot/> *Save to Commons* and *Log in* explain that this is
> not available yet and offer the export instead. Everything else works.

What has and has not been tested:

- **The sign-in flow** (the window, the callback page, PKCE, the token exchange, renewal,
  logging out, popups blocked) is tested against a stand-in for Meta-Wiki: in unit tests,
  and in a real browser by `npm run test:e2e`.
- **What is sent to Commons** is unit-tested (`npm test`): which of the two edits a photo
  gets and every parameter of it, and what happens when the answer does not come, cannot be
  read, says the servers are behind, says the photo changed meanwhile, or says no. What the
  tool reads there is real: the structured data of two files as Commons gave it in December
  2026 ([`tests/fixtures/`](tests/fixtures)). What the fake answers to an edit follows the
  documentation of the API.
- **Saving** is tested in a real browser against a fake Commons that takes the two write
  calls and checks who makes them (`npm run test:e2e`). What Commons sends and takes was
  read off the live API: the shape of a statement with its qualifier, `lastrevid`, the two
  write modules.
- **Not tested:** an edit on Commons itself, and the round trip with Meta-Wiki and a
  registered client. The first real save is best made on one photo, checked on its file
  page.

To switch it on:

1. Go to <https://meta.wikimedia.org/wiki/Special:OAuthConsumerRegistration/propose/oauth2>.
2. Fill in:
   - **Application name:** Same Spot
   - **Callback URL:** `https://daanvr.github.io/same-spot/callback.html`
   - **Client is confidential:** *unchecked* (a public client; PKCE is used)
   - **Allowed grant types:** authorization code, refresh token
   - **Applicable project:** `commonswiki`
   - **Grants:** *Edit existing pages* (plus the basic rights). Nothing else is needed: the
     tool only changes the structured data of files that exist.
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
npm run test:e2e     # headless Chrome: logging in, the top bar at every width, marking and saving
npm run build        # type-check and build into dist/
npm run preview      # serve the build on http://localhost:5184
npm run check:secrets
```

### Signing in locally

Copy `oauth_config.example.json` to `oauth_config.local.json` (git-ignored) and fill in one of:

- `accessToken` – an *owner-only* OAuth 2.0 access token from Meta-Wiki. The dev server
  then acts as you without any sign-in step; the header shows a `DEV` badge. **Saving from
  that build makes real, public edits under your name.**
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

### Unit tests

`npm test` runs some 470 tests in about a second, without a browser and without the network.
Commons and Wikidata are played by fakes that keep what they were asked. Where it matters
what the real ones say, the fakes answer with real answers, kept in
[`tests/fixtures/`](tests/fixtures): the structured data and the descriptions of two files
as Commons gave them on 6 December 2026.

Whether the tests notice a mistake was tried: over a hundred mistakes were built into the
source, one at a time (an edit sent twice, someone else's area replaced, a wait left out, a
photo counted for the wrong item). All but two made a test fail, and those two change
nothing the tool does.

### The walk-throughs in a real browser

`npm run test:e2e` drives headless Chrome through three walk-throughs. Nothing leaves the
computer and no account is involved: the stand-in hands out made-up tokens, Wikidata and
Commons are played by a small fake wiki ([`e2e/fakewiki.mjs`](e2e/fakewiki.mjs)) that also
takes the edits, and the browser cannot find any other host. A request the fake does not
know fails the run, so the tool cannot start asking something new unnoticed. It needs
Chrome, Chromium or Edge (`CHROME_PATH` to point at one).

`SLOW=6` in front of a walk-through (`SLOW=6 node e2e/work.mjs`) makes the browser six times
slower, as a busy test machine is. A step that only works while the browser is quick then
fails on your own computer too, and not only on the machine that runs the tests for a push.

- [`e2e/signin.mjs`](e2e/signin.mjs) – logging in: the sign-in window, Cancel, Allow,
  renewal, a second tab, popups blocked, logging out.
- [`e2e/header.mjs`](e2e/header.mjs) – the top bar from 320 to 1920 px, in both languages,
  logged out and logged in, with the longest label on the save button and when the browser
  refuses to store. It checks what has to hold with any font and any wording: the page is
  never wider than the window, every control is inside the bar and wide enough for what is
  in it, the title keeps room, and no word is cut off while there is room. `--show` prints
  what the bar looks like at each width, `--shots=<folder>` saves pictures of it, and a URL
  as argument sweeps a site that is running.
- [`e2e/work.mjs`](e2e/work.mjs) – the work itself, with the mouse and the keys: finding the
  item by name, dragging a rectangle from its middle, <kbd>E</kbd>, <kbd>Q</kbd>, the arrows
  and WASD, the full window, moving and resizing an area, zooming with the wheel and drawing
  while zoomed in, the size slider, undo, the export, logging in from the save dialog,
  saving, and what the
  fake Commons received: which write call per photo, under whose name, and that someone
  else's area was left alone. A dialog has to keep the keyboard: Escape closes it a moment
  after it opened, after selecting a piece of its text with the mouse, and after the button
  that was pressed has made place for another (Log in, then Save, then Close). At the end it
  looks at the start page and the photos at 360 and 768 px in both languages: nothing may
  be cut off or out of reach. `--font=Verdana` does that in another typeface.

### Finding photos by location

[`src/api/located.ts`](src/api/located.ts) asks Commons' location search (`geosearch` of the
GeoData extension) for the files in a box of latitudes and longitudes, with all the
coordinates of each file, so that both the camera's and the subject's location are known.
The server gives at most 500 files per box, the ones nearest to its middle, and has no next
page. A box that comes back full is therefore cut into four and asked again, from the middle
of the area outwards, until every box is complete or 24 boxes or 2,000 files have been
fetched. Requests go one at a time; answers are kept in memory for ten minutes.

The search behind a wiki now and then answers that it is too busy. Every read then waits and
asks again, up to five times ([`src/api/http.ts`](src/api/http.ts)).

### Layout

```
src/
  api/          Commons, Wikidata, structured data (sdc.ts: reading and the two edits), OAuth
  lib/          areas, ranking, line of sight, gallery layout, exports – no DOM, unit-tested
  stores/       work.ts (what was decided, per item), finder.ts (which photos, ranked),
                publish.ts (saving), ui.ts (preferences)
  components/   StartView (choose the item), WorkView (sides, gallery, map),
                PhotoGallery, PhotoCanvas (drawing and zooming), PhotoFull, dialogs/
  i18n/         en.json, nl.json, qqq.json (message documentation)
public/         callback.html (OAuth redirect target)
dev/            the stand-in for Wikimedia's sign-in (development server only)
tests/          vitest; fixtures/ holds real answers of Commons
e2e/            the walk-throughs in a real browser, and the fake wiki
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

Every push to `main` runs the unit tests and the walk-throughs, builds, runs the secrets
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
- **Edits happen only when you press Save** in the dialog that lists them, only to the
  structured data of the photos listed, under your own name.
- **What third parties see:** Wikimedia (photos, search), Esri (satellite imagery) and
  OpenStreetMap (street map) receive ordinary requests from your browser, and with them your
  IP address. There is no analytics and no other server.

## Limits

- One item at a time, and one area per photo for it. An item that is in a photo twice needs
  the second area added on Commons itself.
- The area is a rectangle with its sides along the image's.
- Photos only: audio, video and PDF files are left out.
- Photos without a statement, a location or a category that leads to the item are not found.
  *Near* and *In view* look in a circle of up to 4 km and fetch at most 2,000 located files;
  where there are more, the tool says the list is incomplete.
- *In view* asks at most 400 photos per item which way their camera looked. A heading that
  is only in a photo's EXIF data, and not in its structured data, is not used.
- Drawing in the gallery needs a mouse or a pen: a finger scrolls there. In the full-window
  view a finger draws and two fingers zoom.
- Saving to Commons from the public site needs the OAuth client to be registered (see
  *Sign-in*). Until then the export for QuickStatements does the same.

## Earlier version

Until December 2026 the tool marked circular "spots" across a set of photos, with a Wikidata
item and coordinates per spot, and saved sets to a user page. That version is commit
[`9217f06`](https://github.com/daanvr/same-spot/tree/9217f06).

## Credits

Built with [Codex](https://doc.wikimedia.org/codex/), the Wikimedia design system, and with
[Vue](https://vuejs.org/) and [Leaflet](https://leafletjs.com/). Satellite imagery © Esri and
its data providers; street map © OpenStreetMap contributors.

No licence has been chosen for this repository yet.
