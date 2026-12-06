/**
 * Finding files on Commons and reading what it says about them. Commons is a
 * list of answers here; what is checked is what the tool asks and what it
 * makes of the answer.
 *
 * tests/fixtures/commons-files.json is real: what Commons answered on
 * 6 December 2026 to the request the tool makes for two files it knows by id.
 * The other answers are made up in the same shape.
 *
 * One thing is not the browser's: the reader of HTML. A stand-in takes the
 * tags out; a browser does the same with these values, and more.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  categoryFiles, categoryItem, deepCategoryFiles, depictsFiles, fileName, filePageUrl, htmlToText, lookupFiles,
  searchFiles, suggestCategories, toCommonsFile, uploadsAround,
} from '../src/api/commons';
import type { QueryPage } from '../src/api/http';
import real from './fixtures/commons-files.json';

const REAL = real.query.pages as unknown as QueryPage[];
const BERLIN = REAL.find((p) => p.pageid === 80857522)!;
const HONG_KONG = REAL.find((p) => p.pageid === 4222127)!;

/** What the tool asks about every file. */
const ABOUT_FILES = {
  prop: 'imageinfo|coordinates',
  iiprop: 'url|size|mime|mediatype|sha1|timestamp|user|extmetadata',
  iiextmetadatafilter: 'Artist|LicenseShortName|DateTimeOriginal|ImageDescription',
  iiurlwidth: '330',
  coprimary: 'all',
  coprop: 'type',
  colimit: 'max',
};

/** A page of a photo, as action=query gives it. */
const photo = (id: number, page: Record<string, unknown> = {}, info: Record<string, unknown> = {}) => ({
  pageid: id,
  ns: 6,
  title: `File:Photo ${id}.jpg`,
  imageinfo: [{
    timestamp: '2020-01-01T00:00:00Z',
    user: 'Photographer',
    width: 4000,
    height: 3000,
    url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/Photo_${id}.jpg`,
    thumburl: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Photo_${id}.jpg/330px-Photo_${id}.jpg`,
    mime: 'image/jpeg',
    mediatype: 'BITMAP',
    ...info,
  }],
  ...page,
});

/** A recording: a file without a picture size. */
const sound = (id: number) => ({
  pageid: id,
  ns: 6,
  title: `File:Sound ${id}.ogg`,
  imageinfo: [{ timestamp: '2020-01-01T00:00:00Z', user: 'Recorder', width: 0, height: 0, url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/Sound_${id}.ogg`, mime: 'audio/ogg', mediatype: 'AUDIO' }],
});

/**
 * Commons, giving its answers in order; when they run out, the last one again.
 * An answer can be worked out from what was asked.
 */
class Commons {
  answers: unknown[] = [{ batchcomplete: true, query: { pages: [] } }];
  asked: URLSearchParams[] = [];

  fetch = async (input: string | URL): Promise<Response> => {
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe('https://commons.wikimedia.org/w/api.php');
    this.asked.push(url.searchParams);
    const answer = this.answers[Math.min(this.asked.length, this.answers.length) - 1];
    const body = typeof answer === 'function' ? answer(url.searchParams) : answer;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  /** One request as an object, without what every request carries. */
  request(n = 0) {
    const { action, format, formatversion, origin, ...rest } = Object.fromEntries(this.asked[n]);
    expect({ action, format, formatversion, origin }).toEqual({ action: 'query', format: 'json', formatversion: '2', origin: '*' });
    return rest;
  }
}

/** The reader of HTML, as far as these values need it. */
class TagsOut {
  parseFromString(html: string) {
    const text = html
      .replace(/<[^>]*>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');
    return { body: { textContent: text } };
  }
}

let commons: Commons;

beforeEach(() => {
  commons = new Commons();
  vi.stubGlobal('fetch', commons.fetch);
  vi.stubGlobal('DOMParser', TagsOut);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a file as Commons describes it', () => {
  it('reads a real photo', () => {
    expect(toCommonsFile(BERLIN)).toEqual({
      mid: 'M80857522',
      title: 'File:CSD Berlin 2019 - Lucas Werkmeister - 15 - Country Pride Flags.jpg',
      width: 4160,
      height: 3120,
      mime: 'image/jpeg',
      mediatype: 'BITMAP',
      supported: true,
      url: 'https://upload.wikimedia.org/wikipedia/commons/8/8e/CSD_Berlin_2019_-_Lucas_Werkmeister_-_15_-_Country_Pride_Flags.jpg',
      thumb: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/8/8e/CSD_Berlin_2019_-_Lucas_Werkmeister_-_15_-_Country_Pride_Flags.jpg/330px-CSD_Berlin_2019_-_Lucas_Werkmeister_-_15_-_Country_Pride_Flags.jpg',
      sha1: 'b5571057889e9bdc5be4e17e697e7d8ca9b17880',
      timestamp: '2019-07-28T14:16:49Z',
      user: 'Lucas Werkmeister',
      artist: 'Lucas Werkmeister',
      license: 'CC BY 4.0',
      date: '2019-07-27 13:36:37',
      description: 'Christopher Street Day in Berlin 2019',
    });
  });

  it('reads where a real photo says its subject is, and the text of what is written as HTML', () => {
    const file = toCommonsFile(HONG_KONG)!;
    // The page gives one position, of the type "landmark": where the subject is.
    expect(file.object).toEqual({ lat: 22.278386, lon: 114.146633 });
    expect(file.camera).toBeUndefined();
    expect(file.artist).toBe('Base64, retouched by CarolSpears');
    expect(file.description).toBe('A 46 segment × 3 exposure HDR panorama of the Hong Kong night skyline. Taken from Lugard Road at Victoria Peak.');
    expect(file.license).toBe('CC BY-SA 3.0');
    expect(file.date).toBe('2008-06-15');
    expect(file.user).toBe('Base64');
  });

  it('leaves the tracking that Commons adds out of the addresses', () => {
    const file = toCommonsFile(HONG_KONG)!;
    expect(HONG_KONG.imageinfo![0].url).toContain('utm_source');
    expect(file.url).toBe('https://upload.wikimedia.org/wikipedia/commons/1/18/Hong_Kong_Night_Skyline.jpg');
    expect(file.thumb).toBe('https://thumb.wikimedia.org/wikipedia/commons/thumb/1/18/Hong_Kong_Night_Skyline.jpg/330px-Hong_Kong_Night_Skyline.jpg');
  });

  it('takes the camera and the subject from a page that gives both', () => {
    const file = toCommonsFile(photo(1, { coordinates: [
      { lat: 52.0906601, lon: 5.1213904, primary: true, type: 'camera' },
      { lat: 52.0911119, lon: 5.1222226, primary: false, type: 'object' },
    ] }) as QueryPage)!;
    expect(file.camera).toEqual({ lat: 52.09066, lon: 5.12139 });
    expect(file.object).toEqual({ lat: 52.091112, lon: 5.122223 });
  });

  it('is no file without a page, a description of the picture or a size', () => {
    expect(toCommonsFile({ ns: 6, title: 'File:Nothing.jpg', missing: true } as QueryPage)).toBeNull();
    expect(toCommonsFile({ pageid: 1, ns: 6, title: 'File:Photo 1.jpg' } as QueryPage)).toBeNull();
    expect(toCommonsFile({ ...photo(1), missing: true } as QueryPage)).toBeNull();
    expect(toCommonsFile(sound(2) as QueryPage)).toBeNull();
    expect(toCommonsFile(photo(3, {}, { height: 0 }) as QueryPage)).toBeNull();
    expect(toCommonsFile(photo(4, {}, { url: undefined }) as QueryPage)).toBeNull();
  });

  it('takes pictures only from the servers of Wikimedia, over https', () => {
    expect(toCommonsFile(photo(1, {}, { url: 'https://example.org/Photo_1.jpg' }) as QueryPage)).toBeNull();
    expect(toCommonsFile(photo(1, {}, { url: 'http://upload.wikimedia.org/wikipedia/commons/a/ab/Photo_1.jpg' }) as QueryPage)).toBeNull();
    expect(toCommonsFile(photo(1, {}, { url: 'javascript:alert(1)' }) as QueryPage)).toBeNull();
    // A thumbnail from elsewhere is not used: the original is shown instead.
    const file = toCommonsFile(photo(1, {}, { thumburl: 'https://example.org/330px-Photo_1.jpg' }) as QueryPage)!;
    expect(file.thumb).toBe(file.url);
    expect(toCommonsFile(photo(1, {}, { thumburl: undefined }) as QueryPage)!.thumb).toBe(file.url);
  });

  it('says whether an area can be drawn: on photos and drawings, not on documents or video', () => {
    const supported = (mediatype: unknown) => toCommonsFile(photo(1, {}, { mediatype }) as QueryPage)!.supported;
    expect(supported('BITMAP')).toBe(true);
    expect(supported('DRAWING')).toBe(true);
    expect(supported('OFFICE')).toBe(false);
    expect(supported('VIDEO')).toBe(false);
    expect(supported(undefined)).toBe(false);
    expect(toCommonsFile(photo(1, {}, { mediatype: undefined }) as QueryPage)!.mediatype).toBe('UNKNOWN');
  });

  it('keeps only what is filled in', () => {
    const file = toCommonsFile(photo(1, {}, { user: '', timestamp: undefined, extmetadata: { Artist: { value: '  ' }, LicenseShortName: { value: 7 } } }) as QueryPage)!;
    expect(Object.keys(file).sort()).toEqual(['height', 'mediatype', 'mid', 'mime', 'supported', 'thumb', 'title', 'url', 'width']);
  });

  it('cuts long texts short', () => {
    const long = 'word '.repeat(100);
    const file = toCommonsFile(photo(1, {}, { extmetadata: { Artist: { value: long }, ImageDescription: { value: long }, LicenseShortName: { value: long }, DateTimeOriginal: { value: long } } }) as QueryPage)!;
    expect([file.artist!.length, file.description!.length, file.license!.length, file.date!.length]).toEqual([120, 300, 60, 40]);
    expect(file.artist!.endsWith('…')).toBe(true);
  });
});

describe('text out of HTML', () => {
  it('gives the text without the tags, on one line', () => {
    expect(htmlToText('<a href="//commons.wikimedia.org/wiki/User:A">A</a>,\n   <b>B</b> &amp; C')).toBe('A, B & C');
    expect(htmlToText('  plain \n text ')).toBe('plain text');
  });

  it('gives nothing for what is no text', () => {
    expect(htmlToText(undefined)).toBe('');
    expect(htmlToText(null)).toBe('');
    expect(htmlToText(12)).toBe('');
    expect(htmlToText('')).toBe('');
  });

  it('cuts at the length asked for, the ellipsis included', () => {
    expect(htmlToText('abcdefghij', 10)).toBe('abcdefghij');
    expect(htmlToText('abcdefghijk', 10)).toBe('abcdefghi…');
  });
});

describe('the address of a file page', () => {
  it('is the title with underscores, readable where it can be', () => {
    expect(filePageUrl('File:Dom tower (Utrecht).jpg')).toBe('https://commons.wikimedia.org/wiki/File:Dom_tower_(Utrecht).jpg');
    expect(filePageUrl('File:A/B c.jpg')).toBe('https://commons.wikimedia.org/wiki/File:A/B_c.jpg');
  });

  it('cannot be broken by a title', () => {
    expect(filePageUrl('File:What? 100% #1 & more.jpg')).toBe('https://commons.wikimedia.org/wiki/File:What%3F_100%25_%231_%26_more.jpg');
    expect(filePageUrl('File:Café "Zürich".jpg')).toBe('https://commons.wikimedia.org/wiki/File:Caf%C3%A9_%22Z%C3%BCrich%22.jpg');
  });

  it('has a name without "File:"', () => {
    expect(fileName('File:File:Odd.jpg')).toBe('File:Odd.jpg');
    expect(fileName('Photo.jpg')).toBe('Photo.jpg');
  });
});

describe('the files that say they depict an item', () => {
  it('asks the search for the statement, among photos and drawings only', async () => {
    await depictsFiles('Q96755216');
    expect(commons.asked).toHaveLength(1);
    expect(commons.request()).toEqual({
      generator: 'search',
      gsrsearch: 'haswbstatement:P180=Q96755216 filetype:bitmap|drawing',
      gsrnamespace: '6',
      gsrlimit: '50',
      gsrinfo: 'totalhits',
      ...ABOUT_FILES,
    });
  });

  it('gives them in the order of the search, with how many there are in all', async () => {
    commons.answers = [{
      batchcomplete: true,
      continue: { gsroffset: 50, continue: 'gsroffset||' },
      query: { searchinfo: { totalhits: 120 }, pages: [photo(7, { index: 3 }), photo(5, { index: 1 }), photo(9, { index: 2 })] },
    }];
    const found = await depictsFiles('Q1');
    expect(found.files.map((f) => f.mid)).toEqual(['M5', 'M9', 'M7']);
    expect(found.total).toBe(120);
    expect(found.next).toEqual({ gsroffset: 50, continue: 'gsroffset||' });
  });

  it('goes on where the last page ended', async () => {
    commons.answers = [
      { batchcomplete: true, continue: { gsroffset: 50, continue: 'gsroffset||' }, query: { searchinfo: { totalhits: 51 }, pages: [photo(1, { index: 1 })] } },
      { batchcomplete: true, query: { searchinfo: { totalhits: 51 }, pages: [photo(2, { index: 51 })] } },
    ];
    const first = await depictsFiles('Q1');
    const second = await depictsFiles('Q1', first.next);
    expect(commons.request(1)).toMatchObject({ gsrsearch: 'haswbstatement:P180=Q1 filetype:bitmap|drawing', gsroffset: '50', continue: 'gsroffset||' });
    expect(second.files.map((f) => f.mid)).toEqual(['M2']);
    expect(second.next).toBeUndefined();
  });

  it('asks for the rest of what is known about the files before it gives them', async () => {
    // Commons gives the positions of a long list in parts.
    commons.answers = [
      { continue: { cocontinue: '2|100', continue: 'gsroffset||' }, query: { pages: [photo(1, { index: 1, coordinates: [{ lat: 1, lon: 2, primary: true, type: 'camera' }] }), photo(2, { index: 2 })] } },
      { batchcomplete: true, query: { pages: [photo(1, { index: 1 }), photo(2, { index: 2, coordinates: [{ lat: 3, lon: 4, primary: false, type: 'object' }] })] } },
    ];
    const found = await searchFiles('anything');
    expect(commons.asked).toHaveLength(2);
    expect(commons.request(1)).toMatchObject({ cocontinue: '2|100' });
    expect(found.files.map((f) => [f.mid, f.camera, f.object])).toEqual([
      ['M1', { lat: 1, lon: 2 }, undefined],
      ['M2', undefined, { lat: 3, lon: 4 }],
    ]);
    expect(found.next).toBeUndefined();
  });

  it('leaves out what has no picture', async () => {
    commons.answers = [{ batchcomplete: true, query: { pages: [photo(1, { index: 1 }), sound(2), { ns: 6, title: 'File:Gone.jpg', missing: true, index: 3 }] } }];
    expect((await depictsFiles('Q1')).files.map((f) => f.mid)).toEqual(['M1']);
  });
});

describe('the files of a category', () => {
  it('asks for the files directly in it', async () => {
    await categoryFiles('Category:Dom Tower, Utrecht');
    expect(commons.request()).toEqual({
      generator: 'categorymembers',
      gcmtitle: 'Category:Dom Tower, Utrecht',
      gcmtype: 'file',
      gcmlimit: '50',
      ...ABOUT_FILES,
    });
  });

  it('gives them by name, a 2 before a 10', async () => {
    commons.answers = [{
      batchcomplete: true,
      continue: { gcmcontinue: 'file|ABC|12', continue: 'gcmcontinue||' },
      query: { pages: [photo(10), photo(2), photo(1)] },
    }];
    const found = await categoryFiles('Category:X');
    expect(found.files.map((f) => f.title)).toEqual(['File:Photo 1.jpg', 'File:Photo 2.jpg', 'File:Photo 10.jpg']);
    expect(found.next).toEqual({ gcmcontinue: 'file|ABC|12', continue: 'gcmcontinue||' });
    expect(found.skipped).toBe(0);
  });

  it('says how many files it left out for having no picture', async () => {
    commons.answers = [{ batchcomplete: true, query: { pages: [photo(1), sound(2), sound(3), { ns: 6, title: 'File:Gone.jpg', missing: true }] } }];
    const found = await categoryFiles('Category:X');
    expect(found.files.map((f) => f.mid)).toEqual(['M1']);
    // The two recordings; a page that is not there was never a file of the category.
    expect(found.skipped).toBe(2);
  });

  it('asks the search for everything below a category too', async () => {
    await deepCategoryFiles('Category:Dom Tower, Utrecht');
    expect(commons.request()).toMatchObject({
      generator: 'search',
      gsrsearch: 'deepcategory:"Dom Tower, Utrecht" filetype:bitmap|drawing',
      gsrnamespace: '6',
    });
  });

  it('cannot have its search broken by a quote in a name', async () => {
    await deepCategoryFiles('Category:The "Old" Bridge');
    expect(commons.request().gsrsearch).toBe('deepcategory:"The Old Bridge" filetype:bitmap|drawing');
  });
});

describe('what someone uploaded around a moment', () => {
  it('asks for the uploads of that user from that moment on, in the direction asked', async () => {
    await uploadsAround('Lucas Werkmeister', '2019-07-28T14:16:49Z', 'descending', 8);
    expect(commons.request()).toEqual({
      generator: 'allimages',
      gaisort: 'timestamp',
      gaidir: 'descending',
      gaiuser: 'Lucas Werkmeister',
      gaistart: '2019-07-28T14:16:49Z',
      gailimit: '8',
      ...ABOUT_FILES,
    });
    await uploadsAround('Lucas Werkmeister', '2019-07-28T14:16:49Z', 'ascending', 50);
    expect(commons.request(1)).toMatchObject({ gaidir: 'ascending', gailimit: '50' });
  });

  it('gives them oldest first, whichever way they were asked for', async () => {
    commons.answers = [{ batchcomplete: true, query: { pages: [
      photo(2, {}, { timestamp: '2019-07-28T14:10:00Z' }),
      photo(3, {}, { timestamp: '2019-07-28T14:16:49Z' }),
      photo(1, {}, { timestamp: '2019-07-28T13:59:59Z' }),
    ] } }];
    expect((await uploadsAround('A', '2019-07-28T14:16:49Z', 'descending', 8)).map((f) => f.mid)).toEqual(['M1', 'M2', 'M3']);
    expect((await uploadsAround('A', '2019-07-28T13:59:59Z', 'ascending', 8)).map((f) => f.mid)).toEqual(['M1', 'M2', 'M3']);
  });
});

describe('the names of categories, while typing', () => {
  it('asks for categories that start with the text', async () => {
    await suggestCategories('Dom Tow');
    expect(commons.request()).toEqual({ generator: 'prefixsearch', gpssearch: 'Dom Tow', gpsnamespace: '14', gpslimit: '10', prop: 'categoryinfo' });
  });

  it('gives them in the order of the search, with how much is in them', async () => {
    commons.answers = [{ batchcomplete: true, query: { pages: [
      { pageid: 2, ns: 14, title: 'Category:Dom Tower from the north', index: 2, categoryinfo: { size: 14, pages: 0, files: 12, subcats: 2 } },
      { pageid: 1, ns: 14, title: 'Category:Dom Tower', index: 1, categoryinfo: { size: 903, pages: 1, files: 871, subcats: 31 } },
      { ns: 14, title: 'Category:Dom Tower drawings', index: 3, missing: true, categoryinfo: { size: 4, pages: 0, files: 4, subcats: 0 } },
      { ns: 14, title: 'Category:Dom Tower nothing', index: 4, missing: true },
    ] } }];
    expect(await suggestCategories('Dom Tow')).toEqual([
      { title: 'Category:Dom Tower', files: 871, subcats: 31, missing: false },
      { title: 'Category:Dom Tower from the north', files: 12, subcats: 2, missing: false },
      // No page, yet files are in it: a category all the same.
      { title: 'Category:Dom Tower drawings', files: 4, subcats: 0, missing: false },
      { title: 'Category:Dom Tower nothing', files: 0, subcats: 0, missing: true },
    ]);
  });

  it('gives nothing when nothing starts with it', async () => {
    commons.answers = [{ batchcomplete: true }];
    expect(await suggestCategories('Zzzzzz')).toEqual([]);
  });
});

describe('the Wikidata item of a category', () => {
  it('asks the page for its item, following a redirect', async () => {
    commons.answers = [{ batchcomplete: true, query: { pages: [{ pageid: 1, ns: 14, title: 'Category:Dom Tower', pageprops: { wikibase_item: 'Q1129' } }] } }];
    expect(await categoryItem('Category:Dom Tower')).toBe('Q1129');
    expect(commons.request()).toEqual({ titles: 'Category:Dom Tower', prop: 'pageprops', ppprop: 'wikibase_item', redirects: '1' });
  });

  it('has none when the page has none, or is not there', async () => {
    commons.answers = [{ batchcomplete: true, query: { pages: [{ pageid: 1, ns: 14, title: 'Category:Dom Tower' }] } }];
    expect(await categoryItem('Category:Dom Tower')).toBeNull();
    commons.answers = [{ batchcomplete: true, query: { pages: [{ ns: 14, title: 'Category:Nothing', missing: true }] } }];
    expect(await categoryItem('Category:Nothing')).toBeNull();
    commons.answers = [{ batchcomplete: true }];
    expect(await categoryItem('Category:Nothing')).toBeNull();
  });

  it('takes nothing but the id of an item', async () => {
    for (const odd of ['P180', 'Q0', 'q42', 'Q42 ', 'Q42|Q43', 42, { id: 'Q42' }]) {
      commons.answers = [{ batchcomplete: true, query: { pages: [{ pageid: 1, ns: 14, title: 'Category:X', pageprops: { wikibase_item: odd } }] } }];
      expect(await categoryItem('Category:X')).toBeNull();
    }
  });
});

describe('files asked for by id or by name', () => {
  it('asks for them the way the real answer was asked for', async () => {
    commons.answers = [real];
    const got = await lookupFiles([{ pageid: 80857522 }, { pageid: 4222127 }]);
    expect(commons.request()).toEqual({ pageids: '80857522|4222127', redirects: '1', ...ABOUT_FILES });
    // In the order asked for, not the order of the answer.
    expect(got.files.map((f) => f.mid)).toEqual(['M80857522', 'M4222127']);
    expect(got.notFound).toEqual([]);
  });

  it('says which ones are not there, or are no picture', async () => {
    commons.answers = [{ batchcomplete: true, query: { pages: [photo(1), sound(2), { pageid: 9, missing: true }] } }];
    const got = await lookupFiles([{ pageid: 9 }, { pageid: 2 }, { pageid: 1 }]);
    expect(got.files.map((f) => f.mid)).toEqual(['M1']);
    expect(got.notFound).toEqual(['9', '2']);
  });

  it('finds a file under the name it has now', async () => {
    commons.answers = [{
      batchcomplete: true,
      query: {
        normalized: [{ fromencoded: false, from: 'File:old name.jpg', to: 'File:Old name.jpg' }],
        redirects: [{ from: 'File:Old name.jpg', to: 'File:Photo 4.jpg' }],
        pages: [photo(4), { ns: 6, title: 'File:Nothing.jpg', missing: true }],
      },
    }];
    const got = await lookupFiles([{ title: 'File:old name.jpg' }, { title: 'File:Nothing.jpg' }]);
    expect(commons.request()).toEqual({ titles: 'File:old name.jpg|File:Nothing.jpg', redirects: '1', ...ABOUT_FILES });
    expect(got.files.map((f) => f.title)).toEqual(['File:Photo 4.jpg']);
    expect(got.notFound).toEqual(['File:Nothing.jpg']);
  });

  it('asks for each file once, fifty at a time', async () => {
    commons.answers = [(q: URLSearchParams) => ({ batchcomplete: true, query: { pages: q.get('pageids')!.split('|').map((id) => photo(Number(id))).reverse() } })];
    // 120 down to 1, each of them asked for twice.
    const ids = Array.from({ length: 120 }, (_, i) => 120 - i);
    const got = await lookupFiles(ids.flatMap((pageid) => [{ pageid }, { pageid }]));
    expect(commons.asked.map((q) => q.get('pageids')!.split('|').length)).toEqual([50, 50, 20]);
    expect(commons.asked.flatMap((q) => q.get('pageids')!.split('|')).map(Number)).toEqual(ids);
    expect(got.files.map((f) => f.mid)).toEqual(ids.map((id) => `M${id}`));
    expect(got.notFound).toEqual([]);
  });

  it('asks nothing when there is nothing to ask', async () => {
    expect(await lookupFiles([])).toEqual({ files: [], notFound: [] });
    expect(await lookupFiles([{}, { title: '' }, { pageid: 0 }])).toEqual({ files: [], notFound: [] });
    expect(commons.asked).toHaveLength(0);
  });
});
