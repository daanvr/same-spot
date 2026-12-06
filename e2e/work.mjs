/**
 * The work itself, in a real browser: choose an item, mark where it is in the
 * photos, export, and save to Commons.
 *
 *   npm run test:e2e        (after the other walk-throughs)
 *   node e2e/work.mjs
 *
 * It does what a user does, with the mouse and the keys: finds the item by
 * its name, drags a rectangle from the middle of the thing, uses E, Q, the
 * arrows and WASD, Space for the full window, moves an area, undoes, exports
 * for QuickStatements, logs in and saves.
 *
 * Nothing leaves this computer and no account is involved: Wikidata and
 * Commons are played by a fake wiki (e2e/fakewiki.mjs), which also takes the
 * edits; logging in is done at the stand-in, whose made-up token no real
 * server would accept; and the browser cannot find any other host.
 *
 * Needs Chrome, Chromium or Edge; set CHROME_PATH if it is not found.
 */
import { ITEM, makeWiki } from './fakewiki.mjs';
import { check, failures, launch, logIn, openTab, part, sleep, startSite, until } from './lib.mjs';

const { server, origin: ORIGIN } = await startSite(5192);
const chromium = await launch();
const wiki = makeWiki();
const seen = { complaints: [], left: [] };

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

  part('Export');
  await page.click('.hdr__save button[aria-label="Export"]');
  await page.waitForSelector('.export__text');
  const lines = await page.evaluate(() => document.querySelector('.export__text').value.split('\n'));
  const expected = (mid, region) => `${mid}\tP180\t${ITEM}\tP2677\t"${region}"`;
  check('for QuickStatements: one line per area, none for "not in this photo"', lines.length === 3 && !lines.some((l) => l.startsWith('M104')), lines);
  check('each line says: this file depicts the item, in this part of the image',
    /^M101\tP180\tQ1001\tP2677\t"pct:\d+(\.\d+)?,\d+(\.\d+)?,\d+(\.\d+)?,\d+(\.\d+)?"$/.test(lines.find((l) => l.startsWith('M101')) ?? '')
    && lines.includes(expected('M108', 'pct:0,0,100,100')), lines);
  await page.keyboard.press('Escape');
  check('the dialog closes', await until(async () => !(await dialogShown(page, 'export-dialog'))));

  part('Saving to Commons');
  await page.click('.hdr__save button:not([aria-label])');
  await page.waitForSelector('.cdx-dialog.publish-dialog');
  check('logged out: the dialog asks to log in, and cannot save',
    await page.evaluate(() => !document.querySelector('.pub__go') && [...document.querySelectorAll('.publish-dialog button')].some((b) => b.textContent.trim() === 'Log in')));
  await page.keyboard.press('Escape');
  await until(async () => !(await dialogShown(page, 'publish-dialog')));
  check('nothing was sent to Commons so far', wiki.edits.length === 0);

  check('logged in at the stand-in', await logIn(page));
  await page.click('.hdr__save button:not([aria-label])');
  await page.waitForSelector('.pub__go');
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
  await page.evaluate(() => [...document.querySelectorAll('.publish-dialog button')].find((b) => b.textContent.trim() === 'Close').click());
  await until(async () => !(await dialogShown(page, 'publish-dialog')));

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
