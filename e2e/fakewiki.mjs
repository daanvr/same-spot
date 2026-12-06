/**
 * A small Wikimedia for the walk-throughs: Wikidata and Wikimedia Commons as
 * far as the tool asks them things, kept in memory. One item with a place, a
 * handful of photos around it, and the two write calls the tool makes.
 *
 * It answers the way the real API does for these requests (the shapes were
 * read off live answers in December 2026); anything it does not know is
 * noted in `unknown`, so that a walk-through fails when the tool starts
 * asking something new instead of quietly getting nothing.
 *
 * It only accepts edits from a token of the sign-in stand-in
 * (dev/oauth-standin.ts hands out "standin-access-N" in the tests), which no
 * real server would take.
 */
import { createHash, randomUUID } from 'node:crypto';

const R = 6_371_008.8;
const rad = (deg) => (deg * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/** The point `m` metres from another, `bearing` degrees from north. */
export function away(from, bearing, m) {
  const d = m / R;
  const b = rad(bearing);
  const lat1 = rad(from.lat);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 = rad(from.lon) + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: deg(lat2), lon: deg(lon2) };
}

function distance(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const hash = (value) => createHash('sha1').update(JSON.stringify(value)).digest('hex');

export const ITEM = 'Q1001';
export const OTHER_ITEM = 'Q1002';
export const LONG_ITEM = 'Q1003';
export const PLACE = { lat: 52.0907, lon: 5.1214 };
export const CATEGORY = 'Category:Example Bridge';
/** The token of a user who is logged in at the stand-in. */
const STANDIN_TOKEN = /^Bearer standin-access-\d+$/;

const itemSnak = (id) => ({
  snaktype: 'value',
  property: 'P180',
  hash: hash(['P180', id]),
  datavalue: { value: { 'entity-type': 'item', 'numeric-id': Number(id.slice(1)), id }, type: 'wikibase-entityid' },
});
const areaSnak = (value) => ({ snaktype: 'value', property: 'P2677', hash: hash(['P2677', value]), datavalue: { value, type: 'string' } });

/** A "depicts" statement as Commons stores it. */
function depicts(mid, item, areas = []) {
  const statement = { mainsnak: itemSnak(item), type: 'statement', id: `${mid}$${randomUUID().toUpperCase()}`, rank: 'normal' };
  if (areas.length) {
    statement.qualifiers = { P2677: areas.map(areaSnak) };
    statement['qualifiers-order'] = ['P2677'];
  }
  return statement;
}

export function makeWiki({ userName = 'Example' } = {}) {
  const items = {
    [ITEM]: {
      labels: { en: 'Example Bridge', nl: 'Voorbeeldbrug' },
      descriptions: { en: 'bridge in Exampleland', nl: 'brug in Voorbeeldland' },
      coord: PLACE,
      category: CATEGORY,
    },
    [OTHER_ITEM]: {
      labels: { en: 'Example Tower', nl: 'Voorbeeldtoren' },
      descriptions: { en: 'tower in Exampleland', nl: 'toren in Voorbeeldland' },
      coord: away(PLACE, 90, 300),
    },
    [LONG_ITEM]: {
      labels: {
        en: 'The bridge with the very long name over the river with the even longer name',
        nl: 'De brug met de heel lange naam over de rivier met de nog langere naam',
      },
      descriptions: { en: 'bridge that tests the top bar', nl: 'brug die de bovenbalk beproeft' },
      coord: PLACE,
    },
  };

  let revision = 5000;
  const files = new Map();
  const add = (id, title, width, height, extra = {}) => {
    const mid = `M${id}`;
    files.set(id, {
      id, mid, title: `File:${title}`, width, height,
      user: 'Ann', timestamp: `2020-05-01T10:${String(id % 60).padStart(2, '0')}:00Z`,
      categories: [], statements: {}, revid: ++revision,
      ...extra,
    });
    return files.get(id);
  };
  // Says it depicts the item, without saying where in the image.
  add(101, 'Bridge from the quay.jpg', 4000, 3000, { camera: away(PLACE, 225, 30), categories: [CATEGORY] })
    .statements.P180 = [depicts('M101', ITEM)];
  // Says where already: someone else's area, which is never to be changed.
  add(102, 'Bridge at night.jpg', 3000, 4000, { object: away(PLACE, 10, 3), categories: [CATEGORY], user: 'Ben' })
    .statements.P180 = [depicts('M102', ITEM, ['pct:20,30,40,25'])];
  add(103, 'Under the bridge.jpg', 4000, 3000, { object: away(PLACE, 120, 8) });
  // Depicts something else, and was taken close by.
  add(104, 'Quay with boats.jpg', 4500, 3000, { camera: away(PLACE, 0, 45), user: 'Cat' })
    .statements.P180 = [depicts('M104', OTHER_ITEM)];
  add(105, 'Street view.jpg', 3000, 3000, { camera: away(PLACE, 90, 70), user: 'Cat' });
  add(106, 'Old drawing of the bridge.png', 2000, 1500, { categories: [CATEGORY], user: 'Dee', mime: 'image/png' });
  // Far off, looking at the item: states its direction in the structured data.
  const far = add(107, 'Skyline from the west.jpg', 4000, 3000, { camera: away(PLACE, 270, 400), user: 'Eve' });
  far.statements.P1259 = [{
    mainsnak: {
      snaktype: 'value', property: 'P1259', hash: hash(['P1259', 107]),
      datavalue: { value: { latitude: far.camera.lat, longitude: far.camera.lon, altitude: null, precision: 0.00001, globe: 'http://www.wikidata.org/entity/Q2' }, type: 'globecoordinate' },
    },
    type: 'statement', id: `M107$${randomUUID().toUpperCase()}`, rank: 'normal',
    qualifiers: { P7787: [{ snaktype: 'value', property: 'P7787', hash: hash(['P7787', 90]), datavalue: { value: { amount: '+90', unit: 'http://www.wikidata.org/entity/Q28390' }, type: 'quantity' } }] },
    'qualifiers-order': ['P7787'],
  }];
  add(108, 'Party on the bridge.jpg', 4000, 3000, { camera: away(PLACE, 180, 20), categories: [CATEGORY] });
  add(109, 'Somewhere else entirely.jpg', 4000, 3000, { camera: away(PLACE, 45, 2500) });

  const wiki = {
    userName,
    files,
    /** Every request, as { host, action, params, user }. */
    asked: [],
    /** The edits that were made, as { action, params, bearer }. */
    edits: [],
    /** Requests the fake has no answer for. */
    unknown: [],
    /** Make the next edits end badly: 'lost' applies the edit and then drops the answer. */
    nextEdits: [],
    answer,
    file: (id) => files.get(id),
    statementsOf: (id, item = ITEM) => (files.get(id)?.statements.P180 ?? []).filter((s) => s.mainsnak.datavalue.value.id === item),
  };

  // ---- What a page of a file looks like in action=query --------------------------------------------------
  const underscored = (title) => title.replace(/^File:/, '').replace(/ /g, '_');
  function page(file, params, index) {
    const out = { pageid: file.id, ns: 6, title: file.title };
    if (index !== undefined) out.index = index;
    const props = String(params.prop ?? '').split('|');
    if (props.includes('imageinfo')) {
      const name = encodeURIComponent(underscored(file.title));
      const width = Number(params.iiurlwidth) || 330;
      out.imageinfo = [{
        timestamp: file.timestamp,
        user: file.user,
        size: 1_000_000,
        width: file.width,
        height: file.height,
        thumburl: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/${name}/${width}px-${name}`,
        thumbwidth: width,
        thumbheight: Math.round((width * file.height) / file.width),
        url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${name}`,
        descriptionurl: `https://commons.wikimedia.org/wiki/File:${name}`,
        sha1: hash(file.title),
        mime: file.mime ?? 'image/jpeg',
        mediatype: 'BITMAP',
        extmetadata: {
          Artist: { value: `<a href="//commons.wikimedia.org/wiki/User:${file.user}">${file.user}</a>` },
          LicenseShortName: { value: 'CC BY-SA 4.0' },
          DateTimeOriginal: { value: file.timestamp.slice(0, 10) },
          ImageDescription: { value: file.title.replace(/^File:|\.\w+$/g, '') },
        },
      }];
    }
    if (props.includes('coordinates')) {
      const coordinates = [];
      if (file.camera) coordinates.push({ lat: file.camera.lat, lon: file.camera.lon, primary: true, type: 'camera', globe: 'earth' });
      if (file.object) coordinates.push({ lat: file.object.lat, lon: file.object.lon, primary: false, type: 'object', globe: 'earth' });
      if (coordinates.length) out.coordinates = coordinates;
    }
    return out;
  }
  const pages = (list, params, indexed = false) => ({ batchcomplete: true, query: { pages: list.map((f, i) => page(f, params, indexed ? i + 1 : undefined)) } });

  const entity = (file) => ({
    type: 'mediainfo',
    id: file.mid,
    pageid: file.id,
    ns: 6,
    title: file.title,
    lastrevid: file.revid,
    modified: '2026-12-01T00:00:00Z',
    labels: {},
    descriptions: {},
    statements: Object.keys(file.statements).length ? structuredClone(file.statements) : [],
  });

  // ---- Wikidata -------------------------------------------------------------------------------------------
  function itemEntity(id, params) {
    const item = items[id];
    if (!item) return { id, missing: '' };
    const wanted = params.languages ? String(params.languages).split('|') : Object.keys(item.labels);
    const terms = (all) => Object.fromEntries(wanted.filter((l) => all[l]).map((l) => [l, { language: l, value: all[l] }]));
    const props = String(params.props ?? 'labels|descriptions|claims|sitelinks').split('|');
    const out = { type: 'item', id };
    if (props.includes('labels')) out.labels = terms(item.labels);
    if (props.includes('descriptions')) out.descriptions = terms(item.descriptions);
    if (props.includes('claims')) {
      out.claims = item.coord ? {
        P625: [{
          mainsnak: {
            snaktype: 'value', property: 'P625',
            datavalue: { value: { latitude: item.coord.lat, longitude: item.coord.lon, altitude: null, precision: 0.00001, globe: 'http://www.wikidata.org/entity/Q2' }, type: 'globecoordinate' },
          },
          type: 'statement', id: `${id}$coord`, rank: 'normal',
        }],
      } : {};
    }
    if (props.includes('sitelinks')) out.sitelinks = item.category ? { commonswiki: { site: 'commonswiki', title: item.category, badges: [] } } : {};
    return out;
  }

  function wikidata(params) {
    if (params.action === 'wbgetentities') {
      return { entities: Object.fromEntries(String(params.ids).split('|').map((id) => [id, itemEntity(id, params)])), success: 1 };
    }
    if (params.action === 'wbsearchentities') {
      const text = String(params.search).toLowerCase();
      const lang = items[ITEM].labels[params.language] ? params.language : 'en';
      const found = Object.entries(items).filter(([id, item]) => id.toLowerCase() === text || Object.values(item.labels).some((l) => l.toLowerCase().startsWith(text)));
      return {
        searchinfo: { search: params.search },
        search: found.map(([id, item]) => ({ id, label: item.labels[lang], description: item.descriptions[lang], match: { type: 'label', language: lang, text: item.labels[lang] } })),
        success: 1,
      };
    }
    if (params.action === 'query' && params.list === 'search') return { batchcomplete: true, query: { search: [] } };
    if (params.action === 'query' && params.list === 'geosearch') {
      const [lat, lon] = String(params.gscoord).split('|').map(Number);
      const found = Object.entries(items)
        .map(([id, item]) => ({ id, item, dist: distance({ lat, lon }, item.coord) }))
        .filter((r) => r.dist <= Number(params.gsradius))
        .sort((a, b) => a.dist - b.dist);
      return { batchcomplete: true, query: { geosearch: found.map((r, i) => ({ pageid: 9000 + i, ns: 0, title: r.id, lat: r.item.coord.lat, lon: r.item.coord.lon, dist: Math.round(r.dist * 10) / 10, primary: true })) } };
    }
    return null;
  }

  // ---- Commons: reading -------------------------------------------------------------------------------------
  const all = () => [...files.values()];
  const says = (file, item) => (file.statements.P180 ?? []).some((s) => s.mainsnak.datavalue.value.id === item);

  function commonsQuery(params, user) {
    if (params.meta === 'userinfo') {
      return { batchcomplete: true, query: { userinfo: user ? { id: 7, name: user, rights: ['edit', 'skipcaptcha'] } : { id: 0, name: '127.0.0.1', anon: true, rights: ['read'] } } };
    }
    if (params.meta === 'tokens') {
      return { batchcomplete: true, query: { tokens: { csrftoken: user ? `csrf-of-${user}+\\` : '+\\' } } };
    }
    if (params.generator === 'search') {
      const query = String(params.gsrsearch);
      const item = /haswbstatement:P180=(Q\d+)/.exec(query)?.[1];
      const category = /deepcategory:"([^"]+)"/.exec(query)?.[1];
      const found = item ? all().filter((f) => says(f, item)) : category ? all().filter((f) => f.categories.includes(`Category:${category}`)) : [];
      const out = pages(found, params, true);
      out.query.searchinfo = { totalhits: found.length };
      return out;
    }
    if (params.generator === 'geosearch') {
      const [north, west, south, east] = String(params.ggsbbox).split('|').map(Number);
      const inside = (p) => !!p && p.lat <= north && p.lat >= south && p.lon >= west && p.lon <= east;
      return pages(all().filter((f) => inside(f.camera) || inside(f.object)), params);
    }
    if (params.generator === 'categorymembers') {
      return pages(all().filter((f) => f.categories.includes(params.gcmtitle)), params);
    }
    if (params.generator === 'allimages') {
      const mine = all().filter((f) => f.user === params.gaiuser).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      const from = String(params.gaistart ?? '');
      const list = params.gaidir === 'descending'
        ? mine.filter((f) => !from || f.timestamp <= from).reverse()
        : mine.filter((f) => !from || f.timestamp >= from);
      return pages(list.slice(0, Number(params.gailimit) || 50), params);
    }
    if (params.generator === 'prefixsearch') {
      const text = String(params.gpssearch).toLowerCase().replace(/^category:/, '');
      const hit = CATEGORY.toLowerCase().replace(/^category:/, '').startsWith(text);
      const count = all().filter((f) => f.categories.includes(CATEGORY)).length;
      return { batchcomplete: true, query: { pages: hit ? [{ pageid: 700, ns: 14, title: CATEGORY, index: 1, categoryinfo: { size: count, pages: 0, files: count, subcats: 0 } }] : [] } };
    }
    if (params.titles && String(params.prop).includes('pageprops')) {
      const known = params.titles === CATEGORY;
      return { batchcomplete: true, query: { pages: [known ? { pageid: 700, ns: 14, title: CATEGORY, pageprops: { wikibase_item: ITEM } } : { ns: 14, title: params.titles, missing: true }] } };
    }
    if (params.pageids) {
      const ids = String(params.pageids).split('|').map(Number);
      return { batchcomplete: true, query: { pages: ids.map((id) => (files.has(id) ? page(files.get(id), params) : { pageid: id, missing: true })) } };
    }
    return null;
  }

  // ---- Commons: the two edits ---------------------------------------------------------------------------------
  const refuse = (code, info) => ({ error: { code, info } });

  function edit(params, user, bearer) {
    if (params.assert === 'user' && !user) return refuse('assertuserfailed', 'You are no longer logged in, so the action could not be completed.');
    if (params.token !== `csrf-of-${user}+\\`) return refuse('badtoken', 'Invalid CSRF token.');
    let file;
    let statement;
    if (params.action === 'wbsetclaim') {
      let claim;
      try { claim = JSON.parse(params.claim); } catch { return refuse('invalid-claim', 'The claim is not valid JSON.'); }
      const id = /^M(\d+)\$[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/.exec(claim?.id ?? '');
      file = id && files.get(Number(id[1]));
      if (!file) return refuse('invalid-claim', 'The statement id does not belong to a file.');
      if (claim.type !== 'statement' || claim.mainsnak?.property !== 'P180' || claim.mainsnak?.datavalue?.type !== 'wikibase-entityid') {
        return refuse('invalid-claim', 'Not a depicts statement.');
      }
      statement = { mainsnak: itemSnak(claim.mainsnak.datavalue.value.id), type: 'statement', id: claim.id, rank: claim.rank ?? 'normal' };
      const areas = (claim.qualifiers?.P2677 ?? []).map((q) => q.datavalue.value);
      if (areas.length) {
        statement.qualifiers = { P2677: areas.map(areaSnak) };
        statement['qualifiers-order'] = ['P2677'];
      }
      const list = (file.statements.P180 ??= []);
      const at = list.findIndex((s) => s.id === claim.id);
      if (at >= 0) list[at] = statement;
      else list.push(statement);
    } else {
      const id = /^M(\d+)\$/.exec(params.claim ?? '');
      file = id && files.get(Number(id[1]));
      statement = file && Object.values(file.statements).flat().find((s) => s.id === params.claim);
      if (!statement) return refuse('no-such-claim', 'Could not find the statement.');
      if (params.property !== 'P2677' || params.snaktype !== 'value') return refuse('invalid-snak', 'Not an area.');
      const snak = areaSnak(JSON.parse(params.value));
      const have = (statement.qualifiers ??= {}).P2677 ?? [];
      if (params.snakhash) {
        const at = have.findIndex((q) => q.hash === params.snakhash);
        if (at < 0) return refuse('no-such-qualifier', 'Could not find the qualifier.');
        have[at] = snak;
      } else {
        if (have.some((q) => q.hash === snak.hash)) return refuse('modification-failed', 'The statement has already a qualifier with this hash.');
        have.push(snak);
      }
      statement.qualifiers.P2677 = have;
      statement['qualifiers-order'] = [...new Set([...(statement['qualifiers-order'] ?? []), 'P2677'])];
    }
    file.revid = ++revision;
    wiki.edits.push({ action: params.action, params, bearer, file: file.mid });
    return { pageinfo: { lastrevid: file.revid }, success: 1, claim: structuredClone(statement) };
  }

  /** Answer one request of the tool: { url, method, headers, body } gives { status, body }. */
  function answer({ url, method = 'GET', headers = {}, body = '' }) {
    const at = new URL(url);
    const params = Object.fromEntries([...at.searchParams, ...new URLSearchParams(body)]);
    const bearer = headers.Authorization ?? headers.authorization ?? '';
    const user = STANDIN_TOKEN.test(bearer) ? wiki.userName : null;
    wiki.asked.push({ host: at.hostname, method, action: params.action, params, user });
    const json = (value, status = 200) => ({ status, body: JSON.stringify(value) });
    if (bearer && !user) return json(refuse('mwoauth-invalid-authorization', 'The authorization headers in your request are not valid.'));
    if (at.pathname !== '/w/api.php') return json({}, 404);

    let result = null;
    if (at.hostname === 'www.wikidata.org') {
      result = wikidata(params);
    } else if (at.hostname === 'commons.wikimedia.org') {
      if (params.action === 'query') result = commonsQuery(params, user);
      else if (params.action === 'wbgetentities') {
        result = {
          entities: Object.fromEntries(String(params.ids).split('|').map((mid) => {
            const file = files.get(Number(mid.slice(1)));
            return [mid, file ? entity(file) : { id: mid, missing: '' }];
          })),
          success: 1,
        };
      } else if (params.action === 'wbsetclaim' || params.action === 'wbsetqualifier') {
        if (method !== 'POST') return json(refuse('mustbeposted', 'The module requires a POST request.'));
        const how = wiki.nextEdits.shift();
        if (how === 'refused') return json(refuse('permissiondenied', 'You are not allowed to edit this page.'));
        result = edit(params, user, bearer);
        // The edit was made and its answer never arrived.
        if (how === 'lost' && result.success) return { status: 0, body: '' };
      }
    }
    if (!result) {
      wiki.unknown.push(`${at.hostname} ${JSON.stringify(params)}`);
      return json(refuse('unknown-in-the-fake', 'The fake wiki of the browser tests has no answer for this request.'));
    }
    return json(result);
  }

  return wiki;
}

/** A picture to show for a file: its size, a colour of its own, and its name. */
export function pictureFor(wiki, url) {
  const name = decodeURIComponent(url.pathname.split('/').pop() ?? '').replace(/^\d+px-/, '').replace(/_/g, ' ');
  const file = [...wiki.files.values()].find((f) => f.title === `File:${name}`);
  const width = file?.width ?? 400;
  const height = file?.height ?? 300;
  const hue = ((file?.id ?? 0) * 47) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + `<rect width="100%" height="100%" fill="hsl(${hue} 45% 55%)"/>`
    + `<circle cx="${width / 2}" cy="${height / 2}" r="${Math.min(width, height) / 5}" fill="hsl(${hue} 60% 30%)"/></svg>`;
}
