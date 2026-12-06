/**
 * The structured data of files: reading what a file says it depicts and
 * where, and the one kind of edit the tool makes. Commons is played by a fake
 * (tests/fakeCommons.ts says what is real about it and what is not).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API, areaSnak, Commons, copy, depicts, hashOfArea, PHOTO, REAL_ENTITIES, TOKEN } from './fakeCommons';
import {
  applyChange, areasOf, depictsOf, editSummary, editToken, newStatementId, parseDepicts, planChange, readFileData, saveAreas,
  withStatement, type FileData, type SaveOptions, type Saved, type ToSave,
} from '../src/api/sdc';
import { PCT_FORMAT, parsePct, WHOLE, type Region } from '../src/lib/region';

/** What is on the real photo with areas on it. */
const PHOTO_REVISION = 1297754749;
/** An item the photo depicts, with an area someone drew. */
const FLAG = 'Q96755216';
const FLAG_STATEMENT = 'M80857522$d6ef9dc4-471e-1e40-9c1a-f57b57bfdf33';
const FLAG_AREA = 'pct:49.9398,11.2206,26.2982,33.6188';
const FLAG_AREA_HASH = '0bf119002b50041fd74a6750f75ce3b36121ec4a';
/** An item it depicts without saying where. */
const PARADE = 'Q65964216';
const PARADE_STATEMENT = 'M80857522$2424C26B-88E7-4E63-A0C4-2457EC7615F3';
/** An item it does not depict. */
const BRIDGE = 'Q1001';
/** The real photo that says where the camera stood. */
const SKYLINE = 'M4222127';

/** An area in percent, as a region. */
const area = (x: number, y: number, w: number, h: number): Region => ({ x: x / 100, y: y / 100, w: w / 100, h: h / 100 });

let commons: Commons;

/** Let the pauses and waits pass at once. */
async function run<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const result = work.finally(() => { done = true; });
  result.catch(() => {});
  while (!done) await vi.advanceTimersByTimeAsync(250);
  return result;
}

const save = (item: string, files: ToSave[], opts: Partial<SaveOptions> = {}): Promise<Saved[]> =>
  run(saveAreas(item, files, { getToken: async () => TOKEN, ...opts }));

/** Run something once, the first time it is called. */
const once = (fn: () => void) => {
  let did = false;
  return () => {
    if (did) return;
    did = true;
    fn();
  };
};

beforeEach(() => {
  commons = new Commons();
  vi.stubGlobal('fetch', commons.fetch);
  // The clock too, so that the fake can say when a request came.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('reading what a file says', () => {
  it('reads the depicts statements of a real file, with the areas on them', async () => {
    commons.realPhoto();

    const data = (await readFileData([PHOTO])).get(PHOTO)!;

    expect(data.mid).toBe(PHOTO);
    expect(data.revid).toBe(PHOTO_REVISION);
    expect(data.depicts).toEqual([
      { id: PARADE_STATEMENT, item: PARADE, areas: [] },
      { id: FLAG_STATEMENT, item: FLAG, areas: [{ value: FLAG_AREA, region: expect.anything(), hash: FLAG_AREA_HASH }] },
      {
        id: 'M80857522$ef0fdfd5-4961-33cf-f6ec-1fc6c3a5de45',
        item: 'Q51401',
        areas: [{ value: 'pct:6.85894,49.9251,20.8779,33.6724', region: expect.anything(), hash: '571622eda863ede214d47cfbfbc7583e568df295' }],
      },
      {
        id: 'M80857522$901fffe6-4a20-489d-e394-fd25e9f4a2fc',
        item: 'Q1426529',
        areas: [{ value: 'pct:21.1523,51.531,11.1215,24.3576', region: expect.anything(), hash: '7840effd4f573bf9a26e5dbb130c538adaf10ea8' }],
      },
    ]);
    // More decimals than the tool writes itself: read as they are.
    const flag = areasOf(data, FLAG)[0].region!;
    expect(flag.x).toBeCloseTo(0.499398, 9);
    expect(flag.y).toBeCloseTo(0.112206, 9);
    expect(flag.w).toBeCloseTo(0.262982, 9);
    expect(flag.h).toBeCloseTo(0.336188, 9);
    expect(data.camera).toBeUndefined();
    expect(data.heading).toBeUndefined();
    expect(data.object).toBeUndefined();
  });

  it('reads where the camera stood, which way it looked and where the subject is, from a real file', async () => {
    commons.entities[SKYLINE] = copy(REAL_ENTITIES[SKYLINE]);

    const data = (await readFileData([SKYLINE])).get(SKYLINE)!;

    expect(data.camera).toEqual({ lat: 22.278386, lon: 114.146633 });
    expect(data.heading).toBe(45);
    expect(data.object).toEqual({ lat: 22.278386, lon: 114.146633 });
    expect(data.depicts).toEqual([{ id: 'M4222127$d2521cf3-4e93-0863-ebd5-f595fd4a7ab8', item: 'Q8646', areas: [] }]);
    expect(data.revid).toBe(1029422586);
  });

  it('asks for the statements and the revision: as anyone, or as the user', async () => {
    commons.realPhoto();

    await readFileData([PHOTO]);
    await readFileData([PHOTO], { token: TOKEN });

    const [anyone, user] = commons.of('read');
    expect(anyone.q.get('action')).toBe('wbgetentities');
    expect(anyone.q.get('ids')).toBe(PHOTO);
    expect(anyone.q.get('origin')).toBe('*');
    expect(anyone.headers.Authorization).toBeUndefined();
    // As the user: an answer of its own, not one that was kept from before an edit.
    expect(user.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(user.href.startsWith(`${API}?crossorigin=&`)).toBe(true);
    expect(user.q.has('origin')).toBe(false);
  });

  it('leaves out a file that is gone, and reads a file without statements as saying nothing', async () => {
    commons.file('M101');

    const data = await readFileData(['M101', 'M999']);

    expect([...data.keys()]).toEqual(['M101']);
    expect(data.get('M101')).toEqual({ mid: 'M101', revid: commons.entities.M101.lastrevid, depicts: [] });
  });

  it('asks for fifty files at a time, for each file once, and for nothing that is not a file', async () => {
    const mids = Array.from({ length: 120 }, (_, i) => `M${i + 1}`);
    for (const mid of mids) commons.file(mid);

    const data = await readFileData([...mids, 'M7', 'Q42', 'M0', 'File:A.jpg', '']);

    expect(data.size).toBe(120);
    expect(commons.of('read').map((r) => r.q.get('ids')!.split('|').length)).toEqual([50, 50, 20]);
  });

  it('does not count a statement without an item, or one that is marked as wrong', () => {
    const unknown = { ...depicts('M101', BRIDGE), mainsnak: { snaktype: 'somevalue', property: 'P180', hash: 'x' } };
    const wrong = { ...depicts('M101', BRIDGE), rank: 'deprecated' };

    expect(parseDepicts(unknown)).toBeNull();
    expect(parseDepicts(wrong)).toBeNull();
    expect(parseDepicts({ ...depicts('M101', BRIDGE), id: undefined })).toBeNull();
    expect(parseDepicts(null)).toBeNull();
    expect(parseDepicts({ ...depicts('M101', BRIDGE), rank: 'preferred' })).toMatchObject({ item: BRIDGE });
  });

  it('keeps an area it cannot make sense of as it is, and skips one without a value', () => {
    const statement: any = depicts('M101', BRIDGE, ['pct:10,10,20,20', 'the top left corner', 'pct:120,0,10,10']);
    statement.qualifiers.P2677.push({ snaktype: 'somevalue', property: 'P2677', hash: 'y' });

    expect(parseDepicts(statement)!.areas).toEqual([
      { value: 'pct:10,10,20,20', region: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, hash: hashOfArea('pct:10,10,20,20') },
      { value: 'the top left corner', region: null, hash: hashOfArea('the top left corner') },
      { value: 'pct:120,0,10,10', region: null, hash: hashOfArea('pct:120,0,10,10') },
    ]);
  });

  it('takes the preferred position, not one that is marked as wrong, and no position on another globe', async () => {
    const position = (property: string, lat: number, lon: number, rank = 'normal', globe = 'http://www.wikidata.org/entity/Q2') => ({
      mainsnak: { snaktype: 'value', property, datavalue: { value: { latitude: lat, longitude: lon, altitude: null, precision: 1e-6, globe }, type: 'globecoordinate' } },
      type: 'statement',
      id: `M101$${randomUUID()}`,
      rank,
    });
    const looking = (statement: any, amount: string) => ({
      ...statement,
      qualifiers: { P7787: [{ snaktype: 'value', property: 'P7787', datavalue: { value: { amount, unit: 'http://www.wikidata.org/entity/Q28390' }, type: 'quantity' } }] },
    });
    commons.file('M101');
    commons.change('M101', (statements) => {
      statements.P1259 = [position('P1259', 1, 1, 'deprecated'), looking(position('P1259', 52.0907, 5.1214), '-10'), looking(position('P1259', 3, 3, 'preferred'), '+370.5')];
      statements.P9149 = [position('P9149', 4, 4, 'normal', 'http://www.wikidata.org/entity/Q405')];
    });

    const data = (await readFileData(['M101'])).get('M101')!;

    expect(data.camera).toEqual({ lat: 3, lon: 3 });
    expect(data.heading).toBeCloseTo(10.5, 9); // a direction is between 0 and 360
    expect(data.object).toBeUndefined(); // on the Moon
  });
});

describe('what has to change', () => {
  let photo: FileData;

  beforeEach(async () => {
    commons.realPhoto();
    photo = (await readFileData([PHOTO])).get(PHOTO)!;
  });

  it('a file that does not say it depicts the item gets the statement, with the area', () => {
    expect(planChange(PHOTO, photo, BRIDGE, area(10, 20, 30, 40))).toEqual({ kind: 'add', mid: PHOTO, item: BRIDGE, value: 'pct:10,20,30,40' });
    expect(planChange('M101', undefined, BRIDGE, WHOLE)).toEqual({ kind: 'add', mid: 'M101', item: BRIDGE, value: 'pct:0,0,100,100' });
  });

  it('a file that says so already gets the area on that statement', () => {
    expect(planChange(PHOTO, photo, PARADE, area(10, 20, 30, 40))).toEqual({ kind: 'qualify', mid: PHOTO, statement: PARADE_STATEMENT, value: 'pct:10,20,30,40' });
  });

  it('an area someone else put there is never changed: the new one comes next to it', () => {
    const change = planChange(PHOTO, photo, FLAG, area(10, 20, 30, 40));

    expect(change).toEqual({ kind: 'qualify', mid: PHOTO, statement: FLAG_STATEMENT, value: 'pct:10,20,30,40' });
    // Not even when the user saved another area from here before, which is no longer there.
    expect(planChange(PHOTO, photo, FLAG, area(10, 20, 30, 40), 'pct:1,2,3,4')).toEqual(change);
  });

  it('nothing changes when the area is there already', () => {
    const there = parsePct(FLAG_AREA)!;

    expect(planChange(PHOTO, photo, FLAG, there)).toBeNull();
    // The same to a hundredth of a percent, which is as fine as the tool writes.
    expect(planChange(PHOTO, photo, FLAG, { ...there, x: there.x + 0.00002 })).toBeNull();
    expect(planChange(PHOTO, photo, FLAG, area(49.94, 11.22, 26.3, 33.62))).toBeNull();
    // Whatever was saved from here before.
    expect(planChange(PHOTO, photo, FLAG, there, 'pct:1,2,3,4')).toBeNull();
    expect(planChange(PHOTO, photo, FLAG, there, FLAG_AREA)).toBeNull();
  });

  it('the area that was saved from here before is replaced, and only that one', () => {
    const data: FileData = {
      mid: 'M101',
      revid: 7,
      depicts: [{
        id: 'M101$A',
        item: BRIDGE,
        areas: [
          { value: 'pct:20,30,40,25', region: area(20, 30, 40, 25), hash: 'hash-of-theirs' },
          { value: 'pct:1,2,3,4', region: area(1, 2, 3, 4), hash: 'hash-of-mine' },
        ],
      }],
    };

    expect(planChange('M101', data, BRIDGE, area(2, 3, 3, 4), 'pct:1,2,3,4')).toEqual({
      kind: 'replace', mid: 'M101', statement: 'M101$A', hash: 'hash-of-mine', was: 'pct:1,2,3,4', value: 'pct:2,3,3,4',
    });
    // Without knowing which one was saved from here, nothing is replaced.
    expect(planChange('M101', data, BRIDGE, area(2, 3, 3, 4))).toEqual({ kind: 'qualify', mid: 'M101', statement: 'M101$A', value: 'pct:2,3,3,4' });
  });

  it('with two statements for the item, looks at both', () => {
    const data: FileData = {
      mid: 'M101',
      revid: 7,
      depicts: [
        { id: 'M101$A', item: BRIDGE, areas: [] },
        { id: 'M101$OTHER', item: FLAG, areas: [] },
        { id: 'M101$B', item: BRIDGE, areas: [{ value: 'pct:1,2,3,4', region: area(1, 2, 3, 4), hash: 'hash-of-mine' }] },
      ],
    };

    expect(depictsOf(data, BRIDGE).map((d) => d.id)).toEqual(['M101$A', 'M101$B']);
    expect(planChange('M101', data, BRIDGE, area(1, 2, 3, 4))).toBeNull();
    expect(planChange('M101', data, BRIDGE, area(5, 5, 5, 5), 'pct:1,2,3,4')).toMatchObject({ kind: 'replace', statement: 'M101$B', hash: 'hash-of-mine' });
    expect(planChange('M101', data, BRIDGE, area(5, 5, 5, 5))).toMatchObject({ kind: 'qualify', statement: 'M101$A' });
  });
});

describe('the edit that is sent', () => {
  const access = { token: TOKEN, csrf: '' };

  beforeEach(() => {
    access.csrf = commons.csrf;
  });

  it('a new statement is shaped like the ones Commons has', async () => {
    commons.realPhoto();
    commons.file('M101');

    const applied = await applyChange({ kind: 'add', mid: 'M101', item: FLAG, value: FLAG_AREA }, access, { baserevid: 123 });

    const [edit] = commons.edits;
    const sent = JSON.parse(edit.q.get('claim')!);
    expect(sent.id).toMatch(/^M101\$[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
    // The real statement on the real photo, without what the server adds itself: the hashes.
    const theirs = copy(REAL_ENTITIES[PHOTO].statements.P180.find((s: any) => s.id === FLAG_STATEMENT));
    delete theirs.mainsnak.hash;
    delete theirs.qualifiers.P2677[0].hash;
    expect({ ...sent, id: theirs.id }).toEqual(theirs);

    expect(Object.fromEntries(edit.q)).toEqual({
      action: 'wbsetclaim',
      claim: edit.q.get('claim'),
      token: commons.csrf,
      assert: 'user',
      maxlag: '5',
      summary: 'area in the image marked with Same Spot (https://daanvr.github.io/same-spot/)',
      baserevid: '123',
      format: 'json',
      formatversion: '2',
    });
    expect(edit.href).toBe(`${API}?crossorigin=`);
    expect(edit.headers).toEqual({ Authorization: `Bearer ${TOKEN}`, 'Api-User-Agent': 'SameSpot/0.1 (https://daanvr.github.io/same-spot/)' });

    expect(applied.revid).toBe(commons.entities.M101.lastrevid);
    expect(applied.statement).toEqual({ id: sent.id, item: FLAG, areas: [{ value: FLAG_AREA, region: parsePct(FLAG_AREA), hash: hashOfArea(FLAG_AREA) }] });
    expect(commons.areas('M101', FLAG)).toEqual([FLAG_AREA]);
  });

  it('uses the id it is given for a new statement', async () => {
    commons.file('M101');
    const id = 'M101$11111111-2222-3333-4444-555555555555';

    await applyChange({ kind: 'add', mid: 'M101', item: BRIDGE, value: 'pct:1,2,3,4' }, access, { id });

    expect(commons.depicting('M101', BRIDGE).map((s) => s.id)).toEqual([id]);
    expect(commons.edits[0].q.has('baserevid')).toBe(false);
  });

  it('an area on a statement that is there names the statement, and leaves the rest of it alone', async () => {
    commons.realPhoto();

    const applied = await applyChange({ kind: 'qualify', mid: PHOTO, statement: PARADE_STATEMENT, value: 'pct:10,20,30,40' }, access, { baserevid: PHOTO_REVISION });

    expect(Object.fromEntries(commons.edits[0].q)).toEqual({
      action: 'wbsetqualifier',
      claim: PARADE_STATEMENT,
      property: 'P2677',
      snaktype: 'value',
      value: '"pct:10,20,30,40"',
      token: commons.csrf,
      assert: 'user',
      maxlag: '5',
      summary: editSummary(),
      baserevid: String(PHOTO_REVISION),
      format: 'json',
      formatversion: '2',
    });
    expect(applied.statement).toMatchObject({ id: PARADE_STATEMENT, item: PARADE, areas: [{ value: 'pct:10,20,30,40' }] });
    // Every other statement is as it was.
    const now = commons.entities[PHOTO].statements;
    const was = REAL_ENTITIES[PHOTO].statements;
    expect(Object.keys(now)).toEqual(Object.keys(was));
    for (const property of Object.keys(was)) {
      expect(now[property].filter((s: any) => s.id !== PARADE_STATEMENT)).toEqual(was[property].filter((s: any) => s.id !== PARADE_STATEMENT));
    }
  });

  it('replacing an area names the one it replaces', async () => {
    commons.file('M101', [depicts('M101', BRIDGE, ['pct:20,30,40,25', 'pct:1,2,3,4'])]);
    const [statement] = commons.depicting('M101', BRIDGE);

    await applyChange({ kind: 'replace', mid: 'M101', statement: statement.id, hash: hashOfArea('pct:1,2,3,4'), was: 'pct:1,2,3,4', value: 'pct:2,3,3,4' }, access);

    expect(commons.edits[0].q.get('action')).toBe('wbsetqualifier');
    expect(commons.edits[0].q.get('snakhash')).toBe(hashOfArea('pct:1,2,3,4'));
    expect(commons.areas('M101', BRIDGE)).toEqual(['pct:20,30,40,25', 'pct:2,3,3,4']);
  });

  it('comes back with the server\'s own word when it is refused', async () => {
    commons.file('M101');
    commons.endings = [{ refuse: 'permissiondenied', info: 'You are not allowed to edit this page.' }];

    const outcome = applyChange({ kind: 'add', mid: 'M101', item: BRIDGE, value: 'pct:1,2,3,4' }, access);

    await expect(outcome).rejects.toMatchObject({ name: 'ApiError', code: 'permissiondenied', message: 'You are not allowed to edit this page.' });
    expect(commons.areas('M101', BRIDGE)).toEqual([]);
  });

  it('is not taken for done when the answer does not say so', async () => {
    commons.file('M101');
    commons.endings = ['unconfirmed'];

    await expect(applyChange({ kind: 'add', mid: 'M101', item: BRIDGE, value: 'pct:1,2,3,4' }, access)).rejects.toMatchObject({ code: 'nosuccess' });
  });

  it('is sent once, whatever comes of it', async () => {
    commons.file('M101');
    const change = { kind: 'add', mid: 'M101', item: BRIDGE, value: 'pct:1,2,3,4' } as const;

    commons.endings = ['dropped'];
    await expect(run(applyChange(change, access))).rejects.toMatchObject({ code: 'network' });
    expect(commons.edits).toHaveLength(1);

    commons.endings = ['gateway'];
    await expect(run(applyChange(change, access))).rejects.toMatchObject({ code: 'http', status: 502 });
    expect(commons.edits).toHaveLength(2);

    commons.endings = ['unreadable'];
    await expect(run(applyChange(change, access))).rejects.toMatchObject({ code: 'badjson' });
    expect(commons.edits).toHaveLength(3);
  });

  it('makes up a statement id as Wikibase wants one', () => {
    const id = newStatementId('M123');

    expect(id).toMatch(/^M123\$[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
    expect(newStatementId('M123')).not.toBe(id);
  });

  it('asks for the edit token that goes with the login', async () => {
    expect(await editToken(TOKEN)).toBe(commons.csrf);

    const [asked] = commons.of('token');
    expect(asked.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(asked.q.get('meta')).toBe('tokens');
    expect(asked.q.get('type')).toBe('csrf');
    // A login that has lapsed gets the token for anonymous edits: that is no edit token.
    commons.user = null;
    await expect(editToken(TOKEN)).rejects.toMatchObject({ code: 'notoken' });
  });

  it('puts the statement an edit left into what is known of the file', () => {
    const before: FileData = { mid: 'M101', revid: 7, depicts: [{ id: 'M101$A', item: BRIDGE, areas: [] }, { id: 'M101$B', item: FLAG, areas: [] }] };
    const changed = { id: 'M101$A', item: BRIDGE, areas: [{ value: 'pct:1,2,3,4', region: area(1, 2, 3, 4), hash: 'h' }] };

    expect(withStatement(before, 'M101', { revid: 8, statement: changed })).toEqual({ mid: 'M101', revid: 8, depicts: [changed, before.depicts[1]] });
    expect(before.depicts[0].areas).toEqual([]); // what was known before is not touched
    expect(withStatement(undefined, 'M101', { revid: 8, statement: changed })).toEqual({ mid: 'M101', revid: 8, depicts: [changed] });
    expect(withStatement(before, 'M101', { revid: 0, statement: null })).toEqual(before);
    const added = { id: 'M101$C', item: 'Q5', areas: [] };
    expect(withStatement(before, 'M101', { revid: 9, statement: added }).depicts.map((d) => d.id)).toEqual(['M101$A', 'M101$B', 'M101$C']);
  });
});

describe('saving areas, one file after the other', () => {
  it('gives a file that does not say it depicts the item the statement, with the area', async () => {
    commons.file('M101');

    const saved = await save(BRIDGE, [{ mid: 'M101', region: area(10, 20, 30, 40) }]);

    expect(saved).toEqual([{ mid: 'M101', ok: true, did: 'add', data: expect.anything() }]);
    expect(commons.kinds).toEqual(['token', 'read', 'edit']);
    expect(commons.areas('M101', BRIDGE)).toEqual(['pct:10,20,30,40']);
    expect(commons.depicting('M101', BRIDGE)).toHaveLength(1);
    // What is known of the file afterwards is what Commons has.
    expect(saved[0].data).toEqual((await readFileData(['M101'])).get('M101'));
  });

  it('reads each file as the user right before changing it, and names the revision it read', async () => {
    commons.file('M101');
    commons.file('M102', [depicts('M102', BRIDGE)]);
    const revisions = [commons.entities.M101.lastrevid, commons.entities.M102.lastrevid];

    const saved = await save(BRIDGE, [{ mid: 'M101', region: area(1, 2, 3, 4) }, { mid: 'M102', region: WHOLE }]);

    expect(saved.map((s) => [s.mid, s.ok, s.did])).toEqual([['M101', true, 'add'], ['M102', true, 'qualify']]);
    expect(commons.kinds).toEqual(['token', 'read', 'edit', 'read', 'edit']);
    expect(commons.of('read').map((r) => [r.q.get('ids'), r.headers.Authorization])).toEqual([['M101', `Bearer ${TOKEN}`], ['M102', `Bearer ${TOKEN}`]]);
    expect(commons.edits.map((e) => Number(e.q.get('baserevid')))).toEqual(revisions);
    expect(commons.areas('M102', BRIDGE)).toEqual(['pct:0,0,100,100']);
  });

  it('writes areas that Wikidata takes as a position in an image', async () => {
    const regions = [area(0, 0, 100, 100), area(99.996, 99.996, 5, 5), area(12.3456, 0.004, 33.3333, 66.6666), { x: -0.2, y: 0.5, w: 0.5, h: 0.9 }];
    regions.forEach((_, i) => commons.file(`M${i + 1}`));

    await save(BRIDGE, regions.map((region, i) => ({ mid: `M${i + 1}`, region })));

    const written = regions.map((_, i) => commons.areas(`M${i + 1}`, BRIDGE)[0]);
    expect(written).toEqual(['pct:0,0,100,100', 'pct:99.99,99.99,0.01,0.01', 'pct:12.35,0,33.33,66.67', 'pct:0,50,30,50']);
    for (const value of written) expect(value).toMatch(PCT_FORMAT);
  });

  it('adds an area next to the one someone else drew on the real photo, and changes nothing else', async () => {
    commons.realPhoto();

    const saved = await save(FLAG, [{ mid: PHOTO, region: area(5, 5, 10, 10) }]);

    expect(saved[0]).toMatchObject({ ok: true, did: 'qualify' });
    const [edit] = commons.edits;
    expect(edit.q.get('action')).toBe('wbsetqualifier');
    expect(edit.q.get('claim')).toBe(FLAG_STATEMENT);
    expect(edit.q.has('snakhash')).toBe(false);
    expect(edit.q.get('baserevid')).toBe(String(PHOTO_REVISION));
    expect(commons.areas(PHOTO, FLAG)).toEqual([FLAG_AREA, 'pct:5,5,10,10']);
    const others = (statements: any) => statements.P180.filter((s: any) => s.id !== FLAG_STATEMENT);
    expect(others(commons.entities[PHOTO].statements)).toEqual(others(REAL_ENTITIES[PHOTO].statements));
  });

  it('leaves someone else\'s area alone even when the user saved one from here before', async () => {
    commons.file('M101', [depicts('M101', BRIDGE, ['pct:20,30,40,25'])]);

    const saved = await save(BRIDGE, [{ mid: 'M101', region: area(2, 3, 3, 4), replaces: 'pct:1,2,3,4' }]);

    expect(saved[0]).toMatchObject({ ok: true, did: 'qualify' });
    expect(commons.edits[0].q.has('snakhash')).toBe(false);
    expect(commons.areas('M101', BRIDGE)).toEqual(['pct:20,30,40,25', 'pct:2,3,3,4']);
  });

  it('replaces the area that was saved from here before and moved since', async () => {
    commons.file('M101', [depicts('M101', BRIDGE, ['pct:20,30,40,25', 'pct:1,2,3,4'])]);

    const saved = await save(BRIDGE, [{ mid: 'M101', region: area(2, 3, 3, 4), replaces: 'pct:1,2,3,4' }]);

    expect(saved[0]).toMatchObject({ ok: true, did: 'replace' });
    expect(commons.edits).toHaveLength(1);
    expect(commons.edits[0].q.get('snakhash')).toBe(hashOfArea('pct:1,2,3,4'));
    expect(commons.areas('M101', BRIDGE)).toEqual(['pct:20,30,40,25', 'pct:2,3,3,4']);
    expect(areasOf(saved[0].data, BRIDGE).map((a) => a.value)).toEqual(['pct:20,30,40,25', 'pct:2,3,3,4']);
  });

  it('makes no edit when Commons has the area already', async () => {
    commons.realPhoto();

    const saved = await save(FLAG, [{ mid: PHOTO, region: parsePct(FLAG_AREA)! }]);

    expect(saved).toEqual([{ mid: PHOTO, ok: true, did: 'none', data: expect.objectContaining({ revid: PHOTO_REVISION }) }]);
    expect(commons.edits).toHaveLength(0);
  });

  it('says so when a file is no longer there, and goes on with the next', async () => {
    commons.file('M102');

    const saved = await save(BRIDGE, [{ mid: 'M101', region: WHOLE }, { mid: 'M102', region: WHOLE }]);

    expect(saved).toMatchObject([{ mid: 'M101', ok: false, code: 'missing' }, { mid: 'M102', ok: true, did: 'add' }]);
    expect(commons.edits).toHaveLength(1);
  });

  it('tells how far it is after every file, and pauses between two edits', async () => {
    for (const mid of ['M101', 'M102', 'M103']) commons.file(mid);
    const progress: Array<[number, number, string, boolean]> = [];

    await save(BRIDGE, ['M101', 'M102', 'M103'].map((mid) => ({ mid, region: WHOLE })), {
      pause: 1000,
      onProgress: (done, total, last) => progress.push([done, total, last.mid, last.ok]),
    });

    expect(progress).toEqual([[1, 3, 'M101', true], [2, 3, 'M102', true], [3, 3, 'M103', true]]);
    const [first, second, third] = commons.edits.map((e) => e.at);
    expect(second - first).toBe(1000);
    expect(third - second).toBe(1000);
  });

  describe('an edit that got no answer', () => {
    it('is looked up on the file, and counts as saved when it is there: it is not sent twice', async () => {
      commons.file('M101');
      commons.endings = ['lost'];

      const saved = await save(BRIDGE, [{ mid: 'M101', region: area(10, 20, 30, 40) }]);

      expect(saved).toMatchObject([{ mid: 'M101', ok: true, did: 'add' }]);
      expect(commons.kinds).toEqual(['token', 'read', 'edit', 'read']);
      expect(commons.depicting('M101', BRIDGE)).toHaveLength(1);
      expect(commons.areas('M101', BRIDGE)).toEqual(['pct:10,20,30,40']);
      expect(areasOf(saved[0].data, BRIDGE).map((a) => a.value)).toEqual(['pct:10,20,30,40']);
      // It gives the server a moment before it looks.
      const [, read, edit, again] = commons.asked;
      expect(edit.at).toBe(read.at);
      expect(again.at - edit.at).toBe(2000);
    });

    it('does the same for an answer that cannot be read', async () => {
      for (const ending of ['unreadable', 'gateway', 'unconfirmed'] as const) {
        commons = new Commons();
        vi.stubGlobal('fetch', commons.fetch);
        commons.file('M101', [depicts('M101', BRIDGE)]);
        commons.endings = [ending];

        const saved = await save(BRIDGE, [{ mid: 'M101', region: area(10, 20, 30, 40) }]);

        expect(saved, ending).toMatchObject([{ mid: 'M101', ok: true, did: 'qualify' }]);
        expect(commons.edits, ending).toHaveLength(1);
        expect(commons.areas('M101', BRIDGE), ending).toEqual(['pct:10,20,30,40']);
      }
    });

    it('is sent again when the file shows that it never arrived', async () => {
      commons.file('M101');
      commons.endings = ['dropped'];

      const saved = await save(BRIDGE, [{ mid: 'M101', region: area(10, 20, 30, 40) }]);

      expect(saved).toMatchObject([{ mid: 'M101', ok: true, did: 'add' }]);
      expect(commons.kinds).toEqual(['token', 'read', 'edit', 'read', 'edit']);
      expect(commons.depicting('M101', BRIDGE)).toHaveLength(1);
      expect(commons.areas('M101', BRIDGE)).toEqual(['pct:10,20,30,40']);
    });

    it('makes one statement, not two, when the file does not show yet that it arrived', async () => {
      commons.file('M101');
      commons.endings = ['lost'];
      commons.behind = 1;

      const saved = await save(BRIDGE, [{ mid: 'M101', region: area(10, 20, 30, 40) }]);

      expect(saved).toMatchObject([{ mid: 'M101', ok: true, did: 'add' }]);
      // Sent twice, as the same statement: the second time sets it once more.
      expect(commons.edits).toHaveLength(2);
      const ids = commons.edits.map((e) => JSON.parse(e.q.get('claim')!).id);
      expect(ids[1]).toBe(ids[0]);
      expect(commons.depicting('M101', BRIDGE)).toHaveLength(1);
      expect(commons.areas('M101', BRIDGE)).toEqual(['pct:10,20,30,40']);
    });

    it('puts one area on a statement, not two, when the file does not show yet that it arrived', async () => {
      commons.file('M101', [depicts('M101', BRIDGE)]);
      commons.endings = ['lost'];
      commons.behind = 1;

      const saved = await save(BRIDGE, [{ mid: 'M101', region: area(10, 20, 30, 40) }]);

      // The second try is told "it has that already"; the file is read once more, and there it is.
      expect(saved).toMatchObject([{ mid: 'M101', ok: true, did: 'qualify' }]);
      expect(commons.kinds).toEqual(['token', 'read', 'edit', 'read', 'edit', 'read']);
      expect(commons.areas('M101', BRIDGE)).toEqual(['pct:10,20,30,40']);
    });

    it('gives up after four tries, says why, and goes on with the next file', async () => {
      commons.file('M101');
      commons.file('M102');
      commons.endings = ['dropped', 'dropped', 'dropped', 'dropped'];

      const saved = await save(BRIDGE, [{ mid: 'M101', region: WHOLE }, { mid: 'M102', region: WHOLE }]);

      expect(saved).toMatchObject([{ mid: 'M101', ok: false, code: 'network' }, { mid: 'M102', ok: true, did: 'add' }]);
      expect(commons.edits).toHaveLength(5);
      expect(commons.areas('M101', BRIDGE)).toEqual([]);
      // Longer each time: two, four and six seconds.
      const tries = commons.edits.slice(0, 4).map((e) => e.at);
      expect([tries[1] - tries[0], tries[2] - tries[1], tries[3] - tries[2]]).toEqual([2000, 4000, 6000]);
    });
  });

  describe('a file that someone else changes meanwhile', () => {
    it('is read again, and gets what is still missing', async () => {
      commons.file('M101');
      commons.strict = true;
      // Between the read and the edit, someone says that the photo depicts the item.
      commons.beforeEdit = once(() => commons.change('M101', (statements) => { statements.P180 = [depicts('M101', BRIDGE, ['pct:50,50,10,10'])]; }));

      const saved = await save(BRIDGE, [{ mid: 'M101', region: area(10, 20, 30, 40) }]);

      expect(saved).toMatchObject([{ mid: 'M101', ok: true, did: 'qualify' }]);
      expect(commons.kinds).toEqual(['token', 'read', 'edit', 'read', 'edit']);
      expect(commons.edits.map((e) => e.q.get('action'))).toEqual(['wbsetclaim', 'wbsetqualifier']);
      expect(commons.depicting('M101', BRIDGE)).toHaveLength(1);
      expect(commons.areas('M101', BRIDGE)).toEqual(['pct:50,50,10,10', 'pct:10,20,30,40']);
    });

    it('is left as it is when the other put the very same area there', async () => {
      commons.file('M101', [depicts('M101', BRIDGE)]);
      commons.strict = true;
      commons.beforeEdit = once(() => commons.change('M101', (statements) => { statements.P180[0].qualifiers = { P2677: [areaSnak('pct:10,20,30,40')] }; }));

      const saved = await save(BRIDGE, [{ mid: 'M101', region: area(10, 20, 30, 40) }]);

      expect(saved).toMatchObject([{ mid: 'M101', ok: true }]);
      expect(commons.edits).toHaveLength(1); // the one that was refused
      expect(commons.areas('M101', BRIDGE)).toEqual(['pct:10,20,30,40']);
    });

    it('gets the new area next to the rest when the one saved from here was taken away', async () => {
      commons.file('M101', [depicts('M101', BRIDGE, ['pct:1,2,3,4'])]);
      commons.beforeEdit = once(() => commons.change('M101', (statements) => {
        delete statements.P180[0].qualifiers;
        delete statements.P180[0]['qualifiers-order'];
      }));

      const saved = await save(BRIDGE, [{ mid: 'M101', region: area(2, 3, 3, 4), replaces: 'pct:1,2,3,4' }]);

      expect(saved).toMatchObject([{ mid: 'M101', ok: true, did: 'qualify' }]);
      expect(commons.edits.map((e) => e.q.has('snakhash'))).toEqual([true, false]);
      expect(commons.areas('M101', BRIDGE)).toEqual(['pct:2,3,3,4']);
    });

    it('does not get back a statement that was taken away meanwhile: that is said, and left to the user', async () => {
      commons.file('M101', [depicts('M101', BRIDGE)]);
      commons.beforeEdit = once(() => commons.change('M101', (statements) => { statements.P180 = []; }));

      const saved = await save(BRIDGE, [{ mid: 'M101', region: area(2, 3, 3, 4) }]);

      expect(saved).toMatchObject([{ mid: 'M101', ok: false, code: 'no-such-claim', error: 'Could not find the statement.' }]);
      expect(commons.edits).toHaveLength(1);
      expect(commons.depicting('M101', BRIDGE)).toEqual([]);
    });

    it('is given up on when it keeps changing', async () => {
      commons.file('M101');
      commons.endings = Array.from({ length: 4 }, () => ({ refuse: 'editconflict', info: 'Edit conflict.' }));

      const saved = await save(BRIDGE, [{ mid: 'M101', region: WHOLE }]);

      expect(saved).toMatchObject([{ mid: 'M101', ok: false, code: 'editconflict', error: 'Edit conflict.' }]);
      expect(commons.edits).toHaveLength(4);
    });
  });

  describe('a server that asks for patience', () => {
    it('waits five seconds when the databases are behind, and tries again', async () => {
      commons.file('M101');
      commons.endings = [{ refuse: 'maxlag', info: 'Waiting for a database server: 7 seconds lagged.' }];

      const saved = await save(BRIDGE, [{ mid: 'M101', region: WHOLE }]);

      expect(saved).toMatchObject([{ mid: 'M101', ok: true, did: 'add' }]);
      expect(commons.edits).toHaveLength(2);
      expect(commons.edits[1].at - commons.edits[0].at).toBe(5000);
      expect(commons.depicting('M101', BRIDGE)).toHaveLength(1);
    });

    it('waits twenty seconds when it edits too fast', async () => {
      commons.file('M101');
      commons.endings = [{ refuse: 'ratelimited', info: "You've exceeded your rate limit. Please wait some time and try again." }];

      const saved = await save(BRIDGE, [{ mid: 'M101', region: WHOLE }]);

      expect(saved).toMatchObject([{ mid: 'M101', ok: true }]);
      expect(commons.edits[1].at - commons.edits[0].at).toBe(20_000);
    });

    it('asks for a new edit token when the one it has is no longer good', async () => {
      commons.file('M101');
      commons.beforeEdit = once(() => { commons.csrf = 'a-new-edit-token-0123456789abcdef+\\'; });

      const saved = await save(BRIDGE, [{ mid: 'M101', region: WHOLE }]);

      expect(saved).toMatchObject([{ mid: 'M101', ok: true, did: 'add' }]);
      expect(commons.kinds).toEqual(['token', 'read', 'edit', 'token', 'read', 'edit']);
      expect(commons.edits[1].q.get('token')).toBe('a-new-edit-token-0123456789abcdef+\\');
    });
  });

  describe('a refusal that would repeat for every file', () => {
    const three = ['M101', 'M102', 'M103'].map((mid) => ({ mid, region: WHOLE }));

    beforeEach(() => {
      for (const mid of ['M101', 'M102', 'M103', 'M104', 'M105']) commons.file(mid);
    });

    it('never makes an edit without a name when the login has lapsed: it stops', async () => {
      commons.user = null;
      // The edit token was handed out while the login was still good.
      const getToken = async () => TOKEN;
      commons.afterRead = once(() => { commons.user = null; });
      commons.user = 'Example';

      const saved = await save(BRIDGE, three, { getToken });

      expect(saved.map((s) => [s.mid, s.ok, s.code])).toEqual([
        ['M101', false, 'assertuserfailed'], ['M102', false, 'assertuserfailed'], ['M103', false, 'assertuserfailed'],
      ]);
      expect(commons.kinds).toEqual(['token', 'read', 'edit']);
      for (const edit of commons.edits) expect(edit.q.get('assert')).toBe('user');
      for (const mid of ['M101', 'M102', 'M103']) expect(commons.depicting(mid, BRIDGE)).toEqual([]);
    });

    it('asks nothing of Commons when there is no login at all', async () => {
      const saved = await save(BRIDGE, three, { getToken: async () => null });

      expect(saved.map((s) => [s.ok, s.code])).toEqual([[false, 'signedout'], [false, 'signedout'], [false, 'signedout']]);
      expect(commons.asked).toHaveLength(0);
    });

    it('stops when the login gives no edit token', async () => {
      commons.user = null;

      const saved = await save(BRIDGE, three);

      expect(saved.map((s) => [s.ok, s.code])).toEqual([[false, 'notoken'], [false, 'notoken'], [false, 'notoken']]);
      expect(commons.kinds).toEqual(['token']);
    });

    it.each(['blocked', 'autoblocked', 'readonly', 'mwoauth-invalid-authorization'])('stops at "%s"', async (code) => {
      commons.endings = [{ refuse: code, info: `Refused: ${code}` }];
      const progress: string[] = [];

      const saved = await save(BRIDGE, three, { onProgress: (_done, _total, last) => progress.push(`${last.mid} ${last.code}`) });

      expect(saved).toMatchObject([
        { mid: 'M101', ok: false, code, error: `Refused: ${code}` },
        { mid: 'M102', ok: false, code, error: `Refused: ${code}` },
        { mid: 'M103', ok: false, code, error: `Refused: ${code}` },
      ]);
      expect(commons.edits).toHaveLength(1);
      expect(commons.of('read')).toHaveLength(1);
      expect(progress).toEqual([`M101 ${code}`, `M102 ${code}`, `M103 ${code}`]);
    });

    it('goes on after a file that may not be edited, and stops when there are three in a row', async () => {
      const denied = { refuse: 'permissiondenied', info: 'You are not allowed to edit this page.' };
      const five = ['M101', 'M102', 'M103', 'M104', 'M105'].map((mid) => ({ mid, region: WHOLE }));

      // One protected file among others.
      commons.endings = [denied];
      const first = await save(BRIDGE, five.slice(0, 3));
      expect(first.map((s) => [s.mid, s.ok])).toEqual([['M101', false], ['M102', true], ['M103', true]]);

      // Three in a row: a login that may not edit at all.
      commons = new Commons();
      vi.stubGlobal('fetch', commons.fetch);
      for (const f of five) commons.file(f.mid);
      commons.endings = [denied, denied, denied];
      const second = await save(BRIDGE, five);
      expect(second.map((s) => [s.ok, s.code])).toEqual(Array.from({ length: 5 }, () => [false, 'permissiondenied']));
      expect(commons.edits).toHaveLength(3);

      // Two, then one that works: the count starts again.
      commons = new Commons();
      vi.stubGlobal('fetch', commons.fetch);
      for (const f of five) commons.file(f.mid);
      commons.endings = [denied, denied];
      commons.endings[3] = denied;
      commons.endings[4] = denied;
      const third = await save(BRIDGE, five);
      expect(third.map((s) => s.ok)).toEqual([false, false, true, false, false]);
      expect(commons.edits).toHaveLength(5);
    });

    it('reports another refusal for that file only', async () => {
      commons.endings = [{ refuse: 'failed-save', info: 'The save has failed.' }];

      const saved = await save(BRIDGE, three);

      expect(saved.map((s) => [s.ok, s.code])).toEqual([[false, 'failed-save'], [true, undefined], [true, undefined]]);
      expect(commons.edits).toHaveLength(3); // no second try for an edit that was refused outright
    });
  });

  describe('stopping', () => {
    const three = ['M101', 'M102', 'M103'].map((mid) => ({ mid, region: WHOLE }));

    beforeEach(() => {
      for (const f of three) commons.file(f.mid);
    });

    it('finishes the edit that is under way, and makes no further one', async () => {
      const stop = new AbortController();
      commons.beforeEdit = () => stop.abort();

      const saved = await save(BRIDGE, three, { signal: stop.signal, pause: 1000 });

      expect(saved).toMatchObject([{ mid: 'M101', ok: true, did: 'add' }]);
      expect(commons.kinds).toEqual(['token', 'read', 'edit']);
      // An edit cannot be broken off half-way: what was done is always known.
      expect(commons.edits[0].stoppable).toBe(false);
      expect(commons.of('read')[0].stoppable).toBe(true);
      expect(commons.depicting('M101', BRIDGE)).toHaveLength(1);
      expect(commons.depicting('M102', BRIDGE)).toHaveLength(0);
    });

    it('during the pause after an edit: the next file is not begun', async () => {
      const stop = new AbortController();
      const outcome = saveAreas(BRIDGE, three, { getToken: async () => TOKEN, signal: stop.signal, pause: 1000 });
      await vi.advanceTimersByTimeAsync(500);
      expect(commons.edits).toHaveLength(1);

      stop.abort();
      const saved = await run(outcome);

      expect(saved.map((s) => s.mid)).toEqual(['M101']);
      expect(commons.edits).toHaveLength(1);
    });

    it('right after a file was read: the run ends there, and what was done has been told', async () => {
      const stop = new AbortController();
      const progress: string[] = [];
      let reads = 0;
      commons.afterRead = () => { if (++reads === 2) stop.abort(); };

      const outcome = save(BRIDGE, three, { signal: stop.signal, onProgress: (_done, _total, last) => progress.push(last.mid) });

      // The second file was read when the stop came: nothing is done with what was read.
      await expect(outcome).rejects.toMatchObject({ name: 'AbortError' });
      expect(progress).toEqual(['M101']);
      expect(commons.kinds).toEqual(['token', 'read', 'edit', 'read']);
      expect(commons.depicting('M102', BRIDGE)).toHaveLength(0);
    });

    it('while a file is being read: the same', async () => {
      const stop = new AbortController();
      const fetch = commons.fetch;
      let reads = 0;
      // A request that is broken off ends with an error of its own, as in a browser.
      vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
        if (new URL(String(input)).searchParams.get('action') === 'wbgetentities' && ++reads === 2) {
          stop.abort();
          throw new DOMException('Aborted', 'AbortError');
        }
        return fetch(input, init);
      });

      await expect(save(BRIDGE, three, { signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' });
      expect(commons.edits).toHaveLength(1);
    });

    it('while waiting to see what became of an edit: the run ends, and the edit is not sent again', async () => {
      const stop = new AbortController();
      commons.endings = ['lost'];
      const outcome = saveAreas(BRIDGE, three, { getToken: async () => TOKEN, signal: stop.signal });
      outcome.catch(() => {});
      await vi.advanceTimersByTimeAsync(1000);
      expect(commons.kinds).toEqual(['token', 'read', 'edit']);

      stop.abort();

      await expect(run(outcome)).rejects.toMatchObject({ name: 'AbortError' });
      expect(commons.edits).toHaveLength(1);
    });

    it('before anything was asked: nothing happens', async () => {
      const stop = new AbortController();
      stop.abort();

      expect(await save(BRIDGE, three, { signal: stop.signal })).toEqual([]);
      expect(commons.asked).toHaveLength(0);
    });
  });

  it('reports an error that is not the server\'s as one, for that file', async () => {
    commons.file('M101');
    commons.file('M102');
    let calls = 0;
    const getToken = async () => {
      if (++calls === 1) throw new Error('The browser lost the login');
      return TOKEN;
    };

    const saved = await save(BRIDGE, [{ mid: 'M101', region: WHOLE }, { mid: 'M102', region: WHOLE }], { getToken });

    expect(saved).toMatchObject([{ mid: 'M101', ok: false, code: 'error', error: 'The browser lost the login' }, { mid: 'M102', ok: true }]);
  });

  it('says which error it was when the file cannot be read', async () => {
    commons.file('M101');
    const fetch = commons.fetch;
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      if (new URL(String(input)).searchParams.get('action') === 'wbgetentities') throw new TypeError('Failed to fetch');
      return fetch(input, init);
    });

    const saved = await save(BRIDGE, [{ mid: 'M101', region: WHOLE }]);

    expect(saved).toMatchObject([{ mid: 'M101', ok: false, code: 'network' }]);
    expect(commons.edits).toHaveLength(0);
  });
});
