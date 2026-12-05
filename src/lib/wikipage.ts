/**
 * The wiki page format a set is saved in.
 *
 * A set lives on Commons as an ordinary user subpage (wikitext): a short
 * human-readable header followed by the JSON in a <syntaxhighlight> block. A
 * plain page needs nothing more than the "edit / create pages" grants — a
 * User:…/x.json page would need the far more sensitive "edit your user
 * CSS/JSON/JavaScript" grant.
 *
 * The JSON is written so that nothing a user typed can act as wikitext:
 * inside string values the characters < > ~ { } [ ] | & are emitted as \uXXXX
 * escapes. That keeps a label like "</syntaxhighlight>" or "~~~~" from closing
 * the block or being expanded on save, and it is still plain, valid JSON.
 */
import type { SpotSet } from './model';

const OPEN = '<syntaxhighlight lang="json">';
const CLOSE = '</syntaxhighlight>';
export const PAGE_MARKER = 'same-spot-data';

const ESCAPE_IN_STRINGS = new Set(['<', '>', '~', '{', '}', '[', ']', '|', '&']);

/** JSON.stringify, with wikitext-significant characters escaped inside strings. */
export function wikiSafeJson(value: unknown): string {
  const json = JSON.stringify(value, null, 1);
  let out = '';
  let inString = false;
  for (let i = 0; i < json.length; i++) {
    const ch = json[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (ch === '\\') {
      out += ch + json[i + 1];
      i++;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }
    out += ESCAPE_IN_STRINGS.has(ch) ? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}` : ch;
  }
  return out;
}

/** Text that is safe to show inside <nowiki>…</nowiki>. */
function nowikiText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/~/g, '&#126;')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface EncodeOptions {
  /** Deep link that opens this page in the tool. */
  openUrl: string;
  toolName: string;
  /**
   * Write the deep link as a clickable external link. Accounts that are not
   * yet autoconfirmed get a CAPTCHA for new external links, which an API
   * client cannot answer — for them the URL is written as plain text.
   */
  linkable: boolean;
}

export function encodeSetPage(set: SpotSet, opts: EncodeOptions): string {
  const title = nowikiText(set.title);
  const marks = set.spots.reduce((n, s) => n + Object.keys(s.marks).length, 0);
  const link = opts.linkable
    ? `[${opts.openUrl} Open this set in ${opts.toolName}]`
    : `Open this set in ${opts.toolName}: <code><nowiki>${nowikiText(opts.openUrl)}</nowiki></code>`;
  return [
    `<!-- ${PAGE_MARKER} v1: written by the ${opts.toolName} tool. Edit it with the tool rather than by hand. -->`,
    `'''${opts.toolName} set: <nowiki>${title}</nowiki>''' (${set.files.length} files, ${set.spots.length} spots, ${marks} marks)`,
    '',
    `The same spots, marked across several Commons files. ${link}`,
    '',
    OPEN,
    wikiSafeJson(set),
    CLOSE,
    '',
  ].join('\n');
}

/**
 * Pull the JSON out of a saved page. Accepts the wrapped format above and a
 * page that is JSON through and through. Returns the parsed value, or null
 * when the page holds no set.
 */
export function decodeSetPage(text: string): unknown | null {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      /* fall through to the wrapped format */
    }
  }
  const start = text.search(/<syntaxhighlight\s+lang\s*=\s*["']?json["']?[^>]*>/i);
  if (start === -1) return null;
  const bodyStart = text.indexOf('>', start) + 1;
  const end = text.indexOf(CLOSE, bodyStart);
  if (end === -1) return null;
  try {
    return JSON.parse(text.slice(bodyStart, end));
  } catch {
    return null;
  }
}
