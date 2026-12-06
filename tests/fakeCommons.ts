/**
 * Commons, as far as the structured data of files goes: what a file says it
 * depicts can be read, and the two edits the tool makes can be made. For the
 * tests of reading, of saving, and of the store that saves.
 *
 * What it gives to read can be real: tests/fixtures/commons-entities.json
 * holds two entities as wbgetentities gave them on Commons on 6 December 2026:
 * a photo with areas on three of its depicts statements (M80857522), and one
 * that says where the camera stood, which way it looked and where its subject
 * is (M4222127).
 *
 * What it answers to an edit follows the documentation of wbsetclaim and
 * wbsetqualifier and Wikibase's code. No edit was made on Commons to find
 * out: that part is not checked against the real thing.
 */
import { createHash, randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import real from './fixtures/commons-entities.json';

export const API = 'https://commons.wikimedia.org/w/api.php';
export const TOKEN = 'the-access-token-of-the-user';
export const REAL_ENTITIES = real.entities as Record<string, any>;
/** The real photo with areas on it. */
export const PHOTO = 'M80857522';

export const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export const hashOf = (text: string) => createHash('sha1').update(text).digest('hex');
export const areaSnak = (value: string) => ({ snaktype: 'value', property: 'P2677', hash: hashOf(`P2677|${value}`), datavalue: { value, type: 'string' } });
export const hashOfArea = (value: string) => areaSnak(value).hash;

/** A depicts statement as Commons keeps one. */
export function depicts(mid: string, item: string, areas: string[] = []) {
  return {
    mainsnak: {
      snaktype: 'value',
      property: 'P180',
      hash: hashOf(`P180|${item}`),
      datavalue: { value: { 'entity-type': 'item', 'numeric-id': Number(item.slice(1)), id: item }, type: 'wikibase-entityid' },
    },
    type: 'statement',
    ...(areas.length ? { qualifiers: { P2677: areas.map(areaSnak) }, 'qualifiers-order': ['P2677'] } : {}),
    id: `${mid}$${randomUUID().toUpperCase()}`,
    rank: 'normal',
  };
}

/** How an edit ends, when not well. */
export type Ending =
  /** It is made, and the answer never arrives. */
  | 'lost'
  /** It never arrives. */
  | 'dropped'
  /** It is made; what comes back is not an answer of the API. */
  | 'unreadable'
  /** It is made; a server in between says "bad gateway". */
  | 'gateway'
  /** It is made, and the answer does not say so. */
  | 'unconfirmed'
  /** It is refused. */
  | { refuse: string; info?: string };

export interface Asked {
  kind: 'token' | 'read' | 'edit';
  q: URLSearchParams;
  href: string;
  headers: Record<string, string>;
  /** Whether the request could be broken off. */
  stoppable: boolean;
  /** When it was made (the tests' own clock). */
  at: number;
}

/** Commons, as far as structured data goes. */
export class Commons {
  entities: Record<string, any> = {};
  /** Whose access token it is; null when the login has lapsed. */
  user: string | null = 'Example';
  csrf = 'd41d8cd98f00b204e9800998ecf8427e65a1b2c3+\\';
  asked: Asked[] = [];
  /** How the next edits end, in order; an edit without an ending is made and answered. */
  endings: Ending[] = [];
  /** Answer this many reads with the files as they were before the last edit: a server that is behind. */
  behind = 0;
  /** An edit that names an older revision than the file's is refused (the real one tries to merge first). */
  strict = false;
  /** Called when an edit comes in, before it is looked at. */
  beforeEdit: (() => void) | null = null;
  /** Called when a file is read, after the answer was made. */
  afterRead: (() => void) | null = null;
  private stale: Record<string, any> | null = null;
  private revision = 2_000_000_000;

  /** A file, with what it says it depicts. */
  file(mid: string, statements: any[] = []) {
    this.entities[mid] = {
      pageid: Number(mid.slice(1)),
      ns: 6,
      title: `File:Photo ${mid.slice(1)}.jpg`,
      lastrevid: ++this.revision,
      modified: '2026-12-01T10:00:00Z',
      type: 'mediainfo',
      id: mid,
      labels: {},
      descriptions: {},
      // A file without statements has an empty list here, not an empty object.
      statements: statements.length ? { P180: statements } : [],
    };
    return this.entities[mid];
  }

  /** The real photo, as it was on Commons. */
  realPhoto() {
    this.entities[PHOTO] = copy(REAL_ENTITIES[PHOTO]);
  }

  /** Someone else changes a file. */
  change(mid: string, how: (statements: Record<string, any[]>) => void) {
    const entity = this.entities[mid];
    if (Array.isArray(entity.statements)) entity.statements = {};
    how(entity.statements);
    entity.lastrevid = ++this.revision;
  }

  /** The statements of a file that say it depicts the item. */
  depicting(mid: string, item: string): any[] {
    const statements = this.entities[mid]?.statements;
    return (Array.isArray(statements) ? [] : statements?.P180 ?? []).filter((s: any) => s.mainsnak?.datavalue?.value?.id === item);
  }

  /** The areas a file has for the item. */
  areas(mid: string, item: string): string[] {
    return this.depicting(mid, item).flatMap((s) => (s.qualifiers?.P2677 ?? []).map((q: any) => q.datavalue.value));
  }

  of(kind: Asked['kind']) { return this.asked.filter((a) => a.kind === kind); }
  get edits() { return this.of('edit'); }
  get kinds() { return this.asked.map((a) => a.kind); }

  fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe(API);
    const post = init.method === 'POST';
    const q = post ? new URLSearchParams(init.body as URLSearchParams) : url.searchParams;
    const headers = { ...(init.headers as Record<string, string>) };
    const action = q.get('action');
    const kind = post ? 'edit' : action === 'wbgetentities' ? 'read' : 'token';
    this.asked.push({ kind, q, href: url.href, headers, stoppable: !!init.signal, at: Date.now() });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const user = headers.Authorization === `Bearer ${TOKEN}` ? this.user : null;

    if (!post && action === 'query' && q.get('meta') === 'tokens' && q.get('type') === 'csrf') {
      // Without a login the API still gives a token: the one for anonymous edits.
      return json({ batchcomplete: true, query: { tokens: { csrftoken: user ? this.csrf : '+\\' } } });
    }
    if (!post && action === 'wbgetentities') {
      expect(q.get('props')).toBe('claims|info');
      let source = this.entities;
      if (this.behind > 0 && this.stale) {
        this.behind--;
        source = this.stale;
      }
      const ids = (q.get('ids') ?? '').split('|');
      expect(ids.length).toBeLessThanOrEqual(50);
      const entities = Object.fromEntries(ids.map((id) => [id, source[id] ? copy(source[id]) : { id, missing: '' }]));
      this.afterRead?.();
      return json({ entities, success: 1 });
    }
    if (post && (action === 'wbsetclaim' || action === 'wbsetqualifier')) {
      this.beforeEdit?.();
      const how = this.endings.shift();
      if (how === 'dropped') throw new TypeError('Failed to fetch');
      if (typeof how === 'object') return json({ error: { code: how.refuse, info: how.info ?? `Refused: ${how.refuse}` } });
      const before = copy(this.entities);
      const result = this.edit(q, user);
      if ('error' in result) return json(result);
      this.stale = before;
      if (how === 'lost') throw new TypeError('Failed to fetch');
      if (how === 'unreadable') return new Response('<html><body>Something went wrong</body></html>', { status: 200 });
      if (how === 'gateway') return new Response('<html><body>502 Bad Gateway</body></html>', { status: 502 });
      if (how === 'unconfirmed') return json({ pageinfo: result.pageinfo });
      return json(result);
    }
    throw new Error(`unexpected request: ${init.method ?? 'GET'} ${url.search}`);
  };

  private edit(q: URLSearchParams, user: string | null): { error: { code: string; info: string } } | { pageinfo: { lastrevid: number }; success: 1; claim: any } {
    const refuse = (code: string, info: string) => ({ error: { code, info } });
    if (q.get('assert') === 'user' && !user) return refuse('assertuserfailed', 'You are no longer logged in, so the action could not be completed.');
    if (q.get('token') !== (user ? this.csrf : '+\\')) return refuse('badtoken', 'Invalid CSRF token.');
    let entity: any;
    let statement: any;
    if (q.get('action') === 'wbsetclaim') {
      const claim = JSON.parse(q.get('claim') ?? 'null');
      const id = /^(M[1-9]\d*)\$[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i.exec(claim?.id ?? '');
      entity = id && this.entities[id[1]];
      if (!entity) return refuse('invalid-claim', 'Cannot tell which file the statement belongs to.');
      const stale = this.staleBase(q, entity);
      if (stale) return stale;
      const item = claim.mainsnak.datavalue.value.id;
      statement = { ...depicts(entity.id, item, (claim.qualifiers?.P2677 ?? []).map((s: any) => s.datavalue.value)), id: claim.id, rank: claim.rank };
      if (Array.isArray(entity.statements)) entity.statements = {};
      const list: any[] = (entity.statements.P180 ??= []);
      // A statement with this id: the call sets it anew. Otherwise it is a new one.
      const at = list.findIndex((s) => s.id.toUpperCase() === claim.id.toUpperCase());
      if (at >= 0) list[at] = statement;
      else list.push(statement);
    } else {
      const guid = q.get('claim') ?? '';
      entity = this.entities[guid.split('$')[0]];
      statement = entity && !Array.isArray(entity.statements)
        ? Object.values<any[]>(entity.statements).flat().find((s) => s.id === guid)
        : undefined;
      if (!statement) return refuse('no-such-claim', 'Could not find the statement.');
      const stale = this.staleBase(q, entity);
      if (stale) return stale;
      expect(q.get('property')).toBe('P2677');
      expect(q.get('snaktype')).toBe('value');
      const value = JSON.parse(q.get('value') ?? 'null');
      if (typeof value !== 'string') return refuse('invalid-snak', 'Not a text.');
      const list: any[] = ((statement.qualifiers ??= {}).P2677 ??= []);
      const hash = q.get('snakhash');
      if (hash) {
        const old = list.find((s) => s.hash === hash);
        if (!old) return refuse('no-such-qualifier', 'Claim does not have a qualifier with the given hash');
        Object.assign(old, areaSnak(value));
      } else {
        if (list.some((s) => s.datavalue.value === value)) return refuse('modification-failed', `Claim has already a qualifier with hash ${hashOfArea(value)}`);
        list.push(areaSnak(value));
      }
      if (!(statement['qualifiers-order'] ??= []).includes('P2677')) statement['qualifiers-order'].push('P2677');
    }
    entity.lastrevid = ++this.revision;
    return { pageinfo: { lastrevid: entity.lastrevid }, success: 1, claim: copy(statement) };
  }

  private staleBase(q: URLSearchParams, entity: any) {
    const base = q.get('baserevid');
    if (this.strict && base && Number(base) !== entity.lastrevid) return { error: { code: 'editconflict', info: 'Edit conflict.' } };
    return null;
  }
}
