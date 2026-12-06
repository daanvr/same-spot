/**
 * The work itself, in a real browser: choose an item, mark where it is in the
 * photos, export, and save to Commons.
 *
 *   npm run test:e2e        (after the other walk-throughs)
 *   node e2e/work.mjs
 *   node e2e/work.mjs --font=Verdana     (the narrow screens in another typeface: wider or narrower words)
 *
 * It does what a user does, with the mouse and the keys: finds the item by
 * its name, drags a rectangle from the middle of the thing, uses E, Q, the
 * arrows and WASD, Space for the full window, moves and resizes an area,
 * zooms with the wheel, makes the photos larger and smaller, undoes, exports
 * for QuickStatements, logs in and saves, and looks at the page on a narrow
 * screen in both languages.
 *
 * Nothing leaves this computer and no account is involved: Wikidata and
 * Commons are played by a fake wiki (e2e/fakewiki.mjs), which also takes the
 * edits; logging in is done at the stand-in, whose made-up token no real
 * server would accept; and the browser cannot find any other host.
 *
 * Needs Chrome, Chromium or Edge; set CHROME_PATH if it is not found.
 */
import { ITEM, makeWiki } from './fakewiki.mjs';
import { check, failures, launch, openTab, part, sleep, startSite, until } from './lib.mjs';

const { server, origin: ORIGIN } = await startSite(5192);
const chromium = await launch();
const wiki = makeWiki();
const seen = { complaints: [], left: [] };

const font = process.argv.slice(2).find((arg) => arg.startsWith('--font='))?.slice('--font='.length) ?? '';
const WORK = `samespot:work:${ITEM}`;
/** What the browser keeps about a photo. */
const kept = (page, mid) => page.evaluate((key, m) => JSON.parse(localStorage.getItem(key) || '{}').files?.[m] ?? null, WORK, mid);
const current = (page) => page.evaluate(() => document.querySelector('.tile--current')?.dataset.mid ?? null);
const order = (page) => page.evaluate(() => [...document.querySelectorAll('.tile')]
  .sort((a, b) => a.offsetTop - b.offsetTop || a.offsetLeft - b.offsetLeft).map((tile) => tile.dataset.mid));
const kindOf = (page, mid) => page.evaluate((m) => (document.querySelector(`.tile[data-mid="${m}"]`)?.className.match(/tile--(todo|area|whole|none|saved|commons)/) ?? [])[1] ?? null, mid);
/** Where the photo of a tile is in the window. */
const photoBox = (page, mid, within = '') => page.evaluate((m, inside) => {
  const box = document.querySelector(inside ? `${inside} .pc` : `.tile[data-mid="${m}"] .pc`).getBoundingClientRect();
  return { x: box.left, y: box.top, w: box.width, h: box.height };
}, mid, within);
const near = (a, b, by = 0.012) => Math.abs(a - b) <= by;
const says = (page, text) => until(() => page.evaluate((t) => document.body.innerText.includes(t), text));
const saveLabel = (page) => page.evaluate(() => document.querySelector('.hdr__save-label')?.textContent.trim() ?? '');
const dialogShown = (page, name) => page.evaluate((n) => !!document.querySelector(`.cdx-dialog.${n}`), name);
/**
 * A dialog that is open has the keyboard, and Escape closes it: also a moment after it opened, when a control
 * that is only shown at first (the scroll button of a row of tabs) has gone again.
 */
async function escapes(page, name) {
  await sleep(400);
  const inside = await page.evaluate((n) => !!document.querySelector(`.cdx-dialog.${n}`)?.contains(document.activeElement), name);
  await page.keyboard.press('Escape');
  return { inside, closed: await until(async () => !(await dialogShown(page, name)), 4000) };
}
/** The photos as they lie on the page: row by row, each row from left to right. */
const rows = (page) => page.evaluate(() => {
  const tiles = [...document.querySelectorAll('.tile')].map((tile) => ({ mid: tile.dataset.mid, top: tile.offsetTop, middle: tile.offsetLeft + tile.offsetWidth / 2 }));
  return [...new Set(tiles.map((tile) => tile.top))].sort((a, b) => a - b)
    .map((top) => tiles.filter((tile) => tile.top === top).sort((a, b) => a.middle - b.middle));
});
/** How far a photo is zoomed in (1: it just fills its box), and which point of it is under a point of the window. */
const look = (page, mid, x = 0, y = 0) => page.evaluate((m, px, py) => {
  const frame = document.querySelector(`.tile[data-mid="${m}"] .pc`).getBoundingClientRect();
  const photo = [...document.querySelectorAll(`.tile[data-mid="${m}"] .pc__img`)].at(-1).getBoundingClientRect();
  return { zoom: photo.width / frame.width, x: (px - photo.left) / photo.width, y: (py - photo.top) / photo.height };
}, mid, x, y);
const prefs = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('samespot:prefs') || '{}'));
/** What does not fit in the window: the page itself, a control, a photo. */
const outside = (page) => page.evaluate(() => {
  const wide = window.innerWidth;
  const wrong = [];
  if (document.documentElement.scrollWidth > wide) wrong.push(`the page is ${document.documentElement.scrollWidth} px wide`);
  for (const el of document.querySelectorAll('.hdr button, .hdr a, main button, main a, main select, main input, main label, .tile')) {
    const box = el.getBoundingClientRect();
    if (box.width < 1 || box.height < 1 || getComputedStyle(el).visibility === 'hidden') continue;
    if (box.left < -0.5 || box.right > wide + 0.5) wrong.push(`${String(el.className || el.tagName).split(' ')[0]} ${Math.round(box.left)}–${Math.round(box.right)}`);
  }
  // A label on a button that does not fit in the button.
  for (const el of document.querySelectorAll('.work__bar button')) {
    if (el.scrollWidth > el.clientWidth + 1) wrong.push(`cut off: ${el.textContent.trim().slice(0, 30)}`);
  }
  return wrong;
});

/** Press at a point of a photo, drag to another, and let go. Points are fractions of the photo. */
async function drag(page, box, from, to) {
  const at = (p) => [box.x + p.x * box.w, box.y + p.y * box.h];
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }), { steps: 4 });
  await page.mouse.move(...at(to), { steps: 4 });
  await page.mouse.up();
}

try {
  const page = await openTab(chromium.browser, wiki, ORIGIN, { seen });
  await page.goto(`${ORIGIN}/`, { waitUntil: 'load' });
  await page.waitForSelector('.start');

  part('Choosing the item');
  await page.click('.start__panel input');
  await page.keyboard.type('example br');
  // (The list holds a "No results." that is not shown while nothing has been found yet.)
  const options = () => page.evaluate(() => [...document.querySelectorAll('.start__panel .cdx-menu-item')].map((o) => o.textContent.replace(/\s+/g, ' ').trim()));
  await until(async () => (await options()).some((o) => o !== 'No results.'));
  const offered = await options();
  check('typing a name offers the item, with what it is', offered.length === 1 && offered[0].includes('Example Bridge') && offered[0].includes('bridge in Exampleland'), offered);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  check('choosing it opens its page', await until(async () => (await page.evaluate(() => location.hash)) === `#/item/${ITEM}`));
  check('its name is in the bar and in the title of the tab',
    await until(() => page.evaluate(() => document.querySelector('.hdr__title-text')?.textContent === 'Example Bridge' && document.title === 'Example Bridge – Same Spot')));

  part('The photos that may show it');
  await page.waitForSelector('.tile');
  // "Near" is searched a moment after the item's place is known.
  check('photos with the statement and photos located near the item are found',
    await until(async () => (await order(page)).length === 5), await order(page));
  const first = await order(page);
  check('the likeliest first: says so already, subject at the item, camera near, nearest first',
    first.join() === 'M101,M103,M108,M104,M105', first);
  check('a photo that Commons already has an area for is not among what is to do', !first.includes('M102'));
  const counts = await page.evaluate(() => [...document.querySelectorAll('.work__src .work__n')].map((n) => n.textContent.trim()));
  check('the sides say how many they found: depicts 2, near 6', counts[0] === '2' && counts[1] === '6', counts);
  check('the first photo is the one the keys act on', (await current(page)) === 'M101');
  check('the map is there, because the item has a place', await until(() => page.evaluate(() => !!document.querySelector('.work__map .leaflet-container'))));

  part('Drawing: press where the thing is, and drag');
  let box = await photoBox(page, 'M101');
  await drag(page, box, { x: 0.5, y: 0.4 }, { x: 0.7, y: 0.5 });
  let area = (await kept(page, 'M101'))?.region;
  check('the rectangle grows around the point that was pressed',
    !!area && near(area.x, 0.3) && near(area.y, 0.3) && near(area.w, 0.4) && near(area.h, 0.2), area);
  check('the photo counts as marked', (await kindOf(page, 'M101')) === 'area');
  check('and the next photo is the current one', (await current(page)) === 'M103');

  box = await photoBox(page, 'M103');
  await drag(page, box, { x: 0.2, y: 0.5 }, { x: 0.6, y: 0.55 });
  area = (await kept(page, 'M103'))?.region;
  check('near an edge the rectangle stops at the edge',
    !!area && near(area.x, 0) && near(area.w, 0.6) && near(area.y, 0.45) && near(area.h, 0.1), area);

  part('The keys');
  check('after two photos the third is current', (await current(page)) === 'M108');
  await page.keyboard.press('e');
  const whole = (await kept(page, 'M108'))?.region;
  check('E: the whole photo shows it', !!whole && whole.x === 0 && whole.y === 0 && whole.w === 1 && whole.h === 1 && (await kindOf(page, 'M108')) === 'whole', whole);
  check('and on to the next', (await current(page)) === 'M104');
  await page.keyboard.press('q');
  const none = await kept(page, 'M104');
  check('Q: it is not in this photo', none?.none === true && !none.region && (await kindOf(page, 'M104')) === 'none', none);
  check('and on to the next', (await current(page)) === 'M105');
  await page.keyboard.press('a');
  check('A goes back one photo', (await current(page)) === 'M104');
  await page.keyboard.press('ArrowLeft');
  check('and so does the left arrow', (await current(page)) === 'M108');
  await page.keyboard.press('d');
  await page.keyboard.press('ArrowRight');
  check('D and the right arrow go on', (await current(page)) === 'M105');
  await page.keyboard.press('Backspace');
  check('Backspace on a photo without a decision changes nothing', (await kept(page, 'M105')) === null);
  await page.keyboard.press('a');
  await page.keyboard.press('Backspace');
  check('Backspace takes a decision back', (await kept(page, 'M104')) === null && (await kindOf(page, 'M104')) === 'todo');
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  check('Ctrl+Z undoes that', (await kept(page, 'M104'))?.none === true);
  check('the bar offers to save the three areas', (await saveLabel(page)) === 'Save 3 to Commons', await saveLabel(page));

  part('The photo in the full window');
  await page.keyboard.press('a');
  await page.keyboard.press('a');
  check('back at the second photo', (await current(page)) === 'M103');
  await page.keyboard.press('Space');
  check('Space shows the current photo large', await until(() => page.evaluate(() => !!document.querySelector('.full .pc'))));
  await sleep(300); // the photo settles in its new size
  box = await photoBox(page, 'M103', '.full');
  // The photo is 4 by 3 and is shown whole, in the middle of its box.
  const shownW = Math.min(box.w, (box.h * 4) / 3);
  const shownH = (shownW * 3) / 4;
  const photo = { x: box.x + (box.w - shownW) / 2, y: box.y + (box.h - shownH) / 2, w: shownW, h: shownH };
  const before = (await kept(page, 'M103')).region;
  // Take the area by its middle and move it right and down.
  await drag(page, photo, { x: before.x + before.w / 2, y: before.y + before.h / 2 }, { x: before.x + before.w / 2 + 0.2, y: before.y + before.h / 2 + 0.25 });
  const movedTo = (await kept(page, 'M103')).region;
  check('a drag on the area moves it and keeps its size',
    near(movedTo.x, before.x + 0.2) && near(movedTo.y, before.y + 0.25) && near(movedTo.w, before.w, 0.002) && near(movedTo.h, before.h, 0.002), { before, movedTo });
  check('an area that is only adjusted stays in hand', (await current(page)) === 'M103');
  await page.keyboard.press('Escape');
  check('Escape closes the full window', await until(() => page.evaluate(() => !document.querySelector('.full'))));

  part('Resizing an area');
  // In the list the area of the second photo is low and wide: its corners resize it.
  box = await photoBox(page, 'M103');
  const low = (await kept(page, 'M103')).region;
  await drag(page, box, { x: low.x + low.w, y: low.y + low.h }, { x: low.x + low.w + 0.1, y: low.y + low.h + 0.15 });
  const grown = (await kept(page, 'M103')).region;
  check('a drag on a corner makes the area larger, and the corner across stays where it is',
    near(grown.x, low.x, 0.002) && near(grown.y, low.y, 0.002) && near(grown.w, low.w + 0.1) && near(grown.h, low.h + 0.15), { low, grown });
  await drag(page, box, { x: grown.x + grown.w / 2, y: grown.y }, { x: grown.x + grown.w / 2, y: grown.y - 0.2 });
  const taller = (await kept(page, 'M103')).region;
  check('a drag on a side moves that side only',
    near(taller.y, grown.y - 0.2) && near(taller.h, grown.h + 0.2) && near(taller.x, grown.x, 0.002) && near(taller.w, grown.w, 0.002), { grown, taller });
  check('and the photo stays in hand', (await current(page)) === 'M103');

  part('Up and down between the rows');
  for (let i = 0; i < 5; i++) await page.keyboard.press('a');
  const grid = await rows(page);
  const corner = grid[0][0];
  check('the photos lie in rows, and the first one is current', grid.length >= 2 && (await current(page)) === corner.mid, grid.map((row) => row.map((tile) => tile.mid).join(' ')));
  const nearestIn = (row, to) => row.reduce((best, tile) => (Math.abs(tile.middle - to.middle) < Math.abs(best.middle - to.middle) ? tile : best)).mid;
  await page.keyboard.press('s');
  check('S goes to the photo below', (await current(page)) === nearestIn(grid[1], corner), await current(page));
  await page.keyboard.press('w');
  check('W goes back up', (await current(page)) === corner.mid);
  await page.keyboard.press('ArrowDown');
  const wentDownTo = await current(page);
  await page.keyboard.press('ArrowUp');
  check('and so do the arrows down and up', wentDownTo === nearestIn(grid[1], corner) && (await current(page)) === corner.mid, wentDownTo);
  await page.keyboard.press('w');
  check('above the first row there is nowhere to go', (await current(page)) === corner.mid);

  part('Zooming');
  box = await photoBox(page, corner.mid);
  const pointer = [box.x + box.w * 0.25, box.y + box.h * 0.3];
  await page.mouse.move(...pointer);
  const scrolled = () => page.evaluate(() => document.querySelector('.gal__scroll').scrollTop);
  const scrolledBefore = await scrolled();
  const fitted = await look(page, corner.mid, ...pointer);
  const other = grid[0][1]?.mid ?? grid[1][0].mid;
  await page.mouse.wheel({ deltaY: -400 });
  await sleep(150);
  const zoomed = await look(page, corner.mid, ...pointer);
  check('the wheel zooms the photo under the pointer in', zoomed.zoom / fitted.zoom > 2.2 && zoomed.zoom / fitted.zoom < 2.7, { fitted, zoomed });
  check('around the pointer: what was under it still is', near(zoomed.x, fitted.x, 0.005) && near(zoomed.y, fitted.y, 0.005), { fitted, zoomed });
  check('the list does not scroll meanwhile, and the other photos stay as they were',
    (await scrolled()) === scrolledBefore && near((await look(page, other)).zoom, 1, 0.01), [await scrolled(), await look(page, other)]);
  // An area drawn on a photo that is zoomed in is an area of the photo, not of what is on screen.
  const areaBefore = (await kept(page, corner.mid)).region;
  await drag(page, box, { x: 0.25, y: 0.3 }, { x: 0.35, y: 0.4 });
  const small = (await kept(page, corner.mid)).region;
  const half = 0.1 / (zoomed.zoom / fitted.zoom);
  check('an area drawn while zoomed in lies where it was drawn on the photo',
    !!small && near(small.x + small.w / 2, fitted.x, 0.006) && near(small.y + small.h / 2, fitted.y, 0.006) && near(small.w, 2 * half, 0.008) && near(small.h, 2 * half, 0.008), { small, fitted, half });
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  check('Ctrl+Z gives the area back that was there before', JSON.stringify((await kept(page, corner.mid)).region) === JSON.stringify(areaBefore), await kept(page, corner.mid));
  await page.keyboard.press('0');
  check('0 shows the whole photo again', await until(async () => near((await look(page, corner.mid)).zoom, fitted.zoom, 0.005)), await look(page, corner.mid));
  await page.keyboard.press('+');
  check('+ zooms in', await until(async () => near((await look(page, corner.mid)).zoom / fitted.zoom, 1.5, 0.02)), await look(page, corner.mid));
  await page.keyboard.press('-');
  check('− zooms out again', await until(async () => near((await look(page, corner.mid)).zoom, fitted.zoom, 0.005)), await look(page, corner.mid));
  await page.mouse.wheel({ deltaY: -300 });
  await sleep(150);
  await page.keyboard.press('d');
  check('a photo that is left shows itself whole again',
    (await current(page)) !== corner.mid && await until(async () => near((await look(page, corner.mid)).zoom, fitted.zoom, 0.005)), await look(page, corner.mid));

  part('The size of the photos');
  const heights = () => page.evaluate(() => [...document.querySelectorAll('.tile__photo')].map((photo) => Math.round(photo.getBoundingClientRect().height)));
  const startHeight = (await prefs(page)).tileHeight ?? 260;
  check('every photo is as high as the slider says', (await heights()).every((h) => h === startHeight), [startHeight, await heights()]);
  await page.focus('.work__size input');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  check('the slider makes all of them larger, ten pixels at a time',
    await until(async () => (await prefs(page)).tileHeight === startHeight + 40 && (await heights()).every((h) => h === startHeight + 40)), [(await prefs(page)).tileHeight, await heights()]);
  await page.keyboard.press('ArrowLeft');
  check('and smaller', await until(async () => (await heights()).every((h) => h === startHeight + 30)), await heights());
  await page.keyboard.press('End');
  check('at its largest a photo fills the window: one per row',
    await until(async () => (await rows(page)).every((row) => row.length === 1) && Math.min(...await heights()) > 400), [(await rows(page)).map((row) => row.length), await heights()]);
  await page.keyboard.press('Home');
  check('at its smallest the photos are a wall of small ones',
    await until(async () => (await rows(page)).length < grid.length && (await heights()).every((h) => h === 90)), [(await rows(page)).map((row) => row.length), await heights()]);
  for (let i = 0; i < (startHeight - 90) / 10; i++) await page.keyboard.press('ArrowRight');
  check('and back at the size it had, the photos lie as they did',
    await until(async () => (await prefs(page)).tileHeight === startHeight && JSON.stringify((await rows(page)).map((row) => row.map((tile) => tile.mid))) === JSON.stringify(grid.map((row) => row.map((tile) => tile.mid)))),
    [await prefs(page), (await rows(page)).map((row) => row.map((tile) => tile.mid).join(' '))]);
  await page.evaluate(() => document.activeElement.blur());

  part('Export');
  await page.click('.hdr__save button[aria-label="Export"]');
  await page.waitForSelector('.export__text');
  const lines = await page.evaluate(() => document.querySelector('.export__text').value.split('\n'));
  const expected = (mid, region) => `${mid}\tP180\t${ITEM}\tP2677\t"${region}"`;
  check('for QuickStatements: one line per area, none for "not in this photo"', lines.length === 3 && !lines.some((l) => l.startsWith('M104')), lines);
  check('each line says: this file depicts the item, in this part of the image',
    /^M101\tP180\tQ1001\tP2677\t"pct:\d+(\.\d+)?,\d+(\.\d+)?,\d+(\.\d+)?,\d+(\.\d+)?"$/.test(lines.find((l) => l.startsWith('M101')) ?? '')
    && lines.includes(expected('M108', 'pct:0,0,100,100')), lines);
  const exportDialog = await escapes(page, 'export-dialog');
  check('the keyboard is in the dialog, and stays there', exportDialog.inside);
  check('Escape closes it', exportDialog.closed);
  await page.keyboard.press('?');
  await page.waitForSelector('.cdx-dialog.shortcuts-dialog');
  await sleep(400);
  // Selecting a piece of its text with the mouse. The focus is nowhere then, and has to be left there while the mouse is down.
  const line = await page.evaluate(() => {
    const text = [...document.querySelectorAll('.shortcuts-dialog dd')].find((dd) => dd.textContent.trim().length > 12);
    const range = document.createRange();
    range.selectNodeContents(text);
    const box = range.getClientRects()[0];
    return { text: text.textContent.trim(), x: box.left, y: box.top + box.height / 2, w: box.width };
  });
  await page.mouse.move(line.x + 1, line.y);
  await page.mouse.down();
  await sleep(100);
  await page.mouse.move(line.x + line.w - 1, line.y, { steps: 6 });
  await page.mouse.up();
  const selected = (await page.evaluate(() => String(getSelection()))).trim();
  check('? lists the shortcuts, and a piece of that text can be selected with the mouse', selected.length > 8 && line.text.includes(selected), { selected, line: line.text });
  const shortcuts = await escapes(page, 'shortcuts-dialog');
  check('Escape closes the list, also after pressing on its text', shortcuts.closed, shortcuts);

  part('Saving to Commons');
  await page.click('.hdr__save button:not([aria-label])');
  await page.waitForSelector('.cdx-dialog.publish-dialog');
  check('logged out: the dialog asks to log in, and cannot save',
    await page.evaluate(() => !document.querySelector('.pub__go') && [...document.querySelectorAll('.publish-dialog button')].some((b) => b.textContent.trim() === 'Log in')));
  const publishDialog = await escapes(page, 'publish-dialog');
  check('Escape closes it', publishDialog.inside && publishDialog.closed, publishDialog);
  check('nothing was sent to Commons so far', wiki.edits.length === 0);

  // Logging in from the dialog: the first time, that is where someone finds out it is needed.
  await page.click('.hdr__save button:not([aria-label])');
  await page.waitForSelector('.cdx-dialog.publish-dialog');
  const signInWindow = new Promise((resolve) => page.once('popup', resolve));
  await (await page.evaluateHandle(() => [...document.querySelectorAll('.publish-dialog button')].find((b) => b.textContent.trim() === 'Log in'))).click();
  const allowOrCancel = await signInWindow;
  await allowOrCancel.waitForSelector('button[value="allow"]');
  await allowOrCancel.click('button[value="allow"]');
  check('logged in at the stand-in, from the dialog', await until(() => page.evaluate(() => !!document.querySelector('.hdr__account'))));
  await page.waitForSelector('.pub__go');
  await sleep(400);
  // (The button that was pressed is gone: Save took its place.)
  check('the dialog stays open and keeps the keyboard', await page.evaluate(() => !!document.querySelector('.cdx-dialog.publish-dialog')?.contains(document.activeElement)),
    await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120)));
  const review = await page.evaluate(() => ({
    lead: document.querySelector('.pub__lead')?.textContent.trim(),
    who: document.querySelector('.publish-dialog .cdx-message')?.textContent.trim(),
    rows: [...document.querySelectorAll('.publish-dialog .pub__list li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim()),
  }));
  check('first what is about to happen: three photos, under whose name',
    review.lead === '3 photos get a “depicts” statement for Example Bridge, with the area you drew.' && review.who === 'The edits are made under your name, Example.', review);
  check('and which area each photo gets', review.rows.length === 3 && review.rows.some((r) => r.startsWith('Party on the bridge.jpg') && r.endsWith('whole photo')), review.rows);
  const revisionBefore = wiki.file(103).revid;
  await page.click('.pub__go');
  check('all three are reported as saved', await says(page, 'All 3 photos are on Commons.'), await page.evaluate(() => document.querySelector('.publish-dialog')?.innerText.slice(0, 300)));

  const edits = wiki.edits;
  const byFile = Object.fromEntries(edits.map((e) => [e.file, e]));
  check('one edit per photo', edits.length === 3 && !!byFile.M101 && !!byFile.M103 && !!byFile.M108, edits.map((e) => `${e.file} ${e.action}`));
  check('a photo that said "depicts" already only gets the area on that statement',
    byFile.M101?.action === 'wbsetqualifier' && byFile.M101.params.property === 'P2677' && !byFile.M101.params.snakhash
    && wiki.statementsOf(101).length === 1 && wiki.statementsOf(101)[0].qualifiers.P2677.length === 1);
  const claim = JSON.parse(byFile.M103?.params.claim ?? '{}');
  check('a photo that did not gets the statement with the area, in one edit',
    byFile.M103?.action === 'wbsetclaim' && claim.type === 'statement' && claim.rank === 'normal'
    && /^M103\$[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/.test(claim.id)
    && claim.mainsnak?.property === 'P180' && claim.mainsnak.datavalue?.value?.id === ITEM
    && claim.qualifiers?.P2677?.[0]?.datavalue?.value === wiki.statementsOf(103)[0]?.qualifiers.P2677[0].datavalue.value, claim);
  check('the whole photo is saved as pct:0,0,100,100', wiki.statementsOf(108)[0]?.qualifiers.P2677[0].datavalue.value === 'pct:0,0,100,100');
  check('every edit is made as the user who logged in, never anonymously, and names the tool',
    edits.every((e) => /^Bearer standin-access-\d+$/.test(e.bearer) && e.params.assert === 'user' && e.params.token === 'csrf-of-Example+\\'
      && e.params.summary.includes('Same Spot') && Number(e.params.maxlag) === 5), edits.map((e) => e.params.summary));
  check('every edit names the revision it was based on', byFile.M103 && Number(byFile.M103.params.baserevid) === revisionBefore, byFile.M103?.params.baserevid);
  check('"not in this photo" stays here: nothing is sent for it, and nothing is removed', !byFile.M104 && wiki.statementsOf(104, 'Q1002').length === 1);
  check('the photo with someone else\'s area was left alone', wiki.statementsOf(102)[0].qualifiers.P2677.map((q) => q.datavalue.value).join() === 'pct:20,30,40,25');

  await page.evaluate(() => [...document.querySelectorAll('.publish-dialog button')].find((b) => b.textContent.trim() === 'Close').click());
  await until(async () => !(await dialogShown(page, 'publish-dialog')));
  check('afterwards there is nothing left to save', (await saveLabel(page)) === 'Save to Commons' && await page.evaluate(() => document.querySelector('.hdr__save button').disabled), await saveLabel(page));
  check('and the photos are marked as saved', (await kindOf(page, 'M101')) === 'saved' && (await kindOf(page, 'M108')) === 'saved');

  part('An area that was saved and is moved afterwards');
  box = await photoBox(page, 'M101');
  const savedArea = (await kept(page, 'M101')).region;
  const savedValue = wiki.statementsOf(101)[0].qualifiers.P2677[0].datavalue.value;
  await drag(page, box, { x: savedArea.x + savedArea.w / 2, y: savedArea.y + savedArea.h / 2 }, { x: savedArea.x + savedArea.w / 2 + 0.1, y: savedArea.y + savedArea.h / 2 + 0.2 });
  check('counts as one to save again', await until(async () => (await saveLabel(page)) === 'Save 1 to Commons'), await saveLabel(page));
  await page.click('.hdr__save button:not([aria-label])');
  await page.waitForSelector('.pub__go');
  const moved = await page.evaluate(() => document.querySelector('.publish-dialog .pub__list li')?.textContent.replace(/\s+/g, ' ').trim());
  check('the dialog says which area it comes instead of', !!moved && moved.includes(`replaces ${savedValue}, saved from here before`), moved);
  await page.click('.pub__go');
  check('it is saved', await says(page, '1 photo is on Commons.'));
  const replaced = wiki.edits.at(-1);
  const now = wiki.statementsOf(101)[0].qualifiers.P2677.map((q) => q.datavalue.value);
  check('the area saved before is replaced, not kept next to the new one',
    replaced.action === 'wbsetqualifier' && !!replaced.params.snakhash && now.length === 1 && now[0] !== savedValue, now);
  // The button that was pressed is gone by now: Stop took its place, and then Close.
  const afterSaving = await escapes(page, 'publish-dialog');
  check('the keyboard is still in the dialog after saving, and Escape closes it', afterSaving.inside && afterSaving.closed, afterSaving);

  part('Another visit');
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.tile');
  check('what was decided is done: only the photo without a decision is still to do',
    await until(async () => (await order(page)).join() === 'M105'), await order(page));
  check('still logged in', await until(() => page.evaluate(() => !!document.querySelector('.hdr__account'))));
  await page.evaluate(() => [...document.querySelectorAll('.work__filter button')].find((b) => b.textContent.trim().startsWith('Done')).click());
  check('"Done" shows the others, also the one that had its area on Commons all along',
    await until(async () => (await order(page)).length === 5 && (await kindOf(page, 'M101')) === 'saved' && (await kindOf(page, 'M102')) === 'commons' && (await kindOf(page, 'M104')) === 'none'),
    [await order(page), await kindOf(page, 'M101'), await kindOf(page, 'M102'), await kindOf(page, 'M104')]);
  await page.goto(`${ORIGIN}/#/`, { waitUntil: 'load' });
  await page.waitForSelector('.start__card');
  const card = await page.evaluate(() => document.querySelector('.start__card')?.textContent.replace(/\s+/g, ' ').trim());
  check('the start page lists the item, to carry on with', !!card && card.includes('Example Bridge') && card.includes(ITEM), card);
  // The list was left on "Done". Opening the item again starts with what is to do, not with that list.
  await page.click('.start__card a');
  await page.waitForSelector('.tile');
  check('an item opens with what is to do, whichever list was shown last',
    await until(async () => (await order(page)).join() === 'M105' && await page.evaluate(() => /^To do/.test(document.querySelector('.work__filter [aria-pressed="true"], .work__filter .cdx-toggle-button--toggled-on')?.textContent.trim() ?? ''))),
    [await order(page), await page.evaluate(() => [...document.querySelectorAll('.work__filter button')].map((b) => `${b.textContent.trim()}${b.matches('[aria-pressed="true"], .cdx-toggle-button--toggled-on') ? ' *' : ''}`))]);

  part('On a narrow screen, in both languages');
  for (const lang of ['en', 'nl']) {
    const narrow = await openTab(chromium.browser, wiki, ORIGIN, { lang, typeface: font, seen });
    for (const width of [360, 768]) {
      await narrow.setViewport({ width, height: 740 });
      await narrow.goto(`${ORIGIN}/#/`, { waitUntil: 'load' });
      await narrow.waitForSelector('.start__card');
      const start = await outside(narrow);
      await narrow.goto(`${ORIGIN}/#/item/${ITEM}`, { waitUntil: 'load' });
      await narrow.waitForSelector('.tile');
      await narrow.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const work = await outside(narrow);
      const photos = await narrow.evaluate(() => [...document.querySelectorAll('.tile')].map((tile) => Math.round(tile.getBoundingClientRect().width)));
      check(`${lang}, ${width} px: the start page and the photos fit, and no control is cut off or out of reach`,
        start.length === 0 && work.length === 0 && photos.length > 0 && photos.every((w) => w >= 100 && w <= width), { start, work, photos });
    }
    check(`${lang}: the page is in that language`, (await narrow.evaluate(() => document.documentElement.lang)) === lang);
    await narrow.close();
  }

  part('Throughout');
  check('no errors in the browser', seen.complaints.length === 0, seen.complaints.slice(0, 5));
  check('nothing tried to leave this computer', seen.left.length === 0, [...new Set(seen.left)]);
  check('the fake wiki knew every question', wiki.unknown.length === 0, wiki.unknown.slice(0, 3));
  check('reading never used the login: only "who am I", the edit token and the edits did',
    wiki.asked.filter((r) => r.user && r.host === 'www.wikidata.org').length === 0);
} catch (err) {
  check('the walk-through ran to the end', false, err.message);
} finally {
  await chromium.close();
  await server.close();
}

console.log(failures.length ? `\n${failures.length} check(s) failed.` : '\nMarking photos, exporting and saving work in the browser.');
process.exit(failures.length ? 1 : 0);
