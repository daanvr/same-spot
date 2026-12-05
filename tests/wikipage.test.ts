import { describe, expect, it } from 'vitest';
import { decodeSetPage, encodeSetPage, wikiSafeJson } from '../src/lib/wikipage';
import { createSet, normalizeSet } from '../src/lib/model';

const HOSTS = ['upload.wikimedia.org', 'thumb.wikimedia.org'];
const opts = { openUrl: 'https://example.org/#/open/User:X/Same_Spot/y', toolName: 'Same Spot', linkable: true };

describe('wiki page format', () => {
  it('escapes wikitext-significant characters inside strings only', () => {
    const json = wikiSafeJson({ a: '</syntaxhighlight> ~~~~ {{x}} [[y|z]] & "q" \\ é', b: [1, { c: true }] });
    expect(json).not.toMatch(/[<>~|&]/);
    expect(json).not.toContain('{{');
    expect(json).not.toContain('[[');
    expect(JSON.parse(json)).toEqual({ a: '</syntaxhighlight> ~~~~ {{x}} [[y|z]] & "q" \\ é', b: [1, { c: true }] });
  });

  it('round-trips a set through the page text', () => {
    const set = createSet('Tricky </syntaxhighlight> ~~~~ {{subst:CURRENTYEAR}} [[x|]] & "quotes" é 日本');
    set.description = 'Line one\nLine two <nowiki> | ~~~';
    const page = encodeSetPage(set, opts);
    expect(page.match(/<\/syntaxhighlight>/g)).toHaveLength(1);
    expect(page).not.toContain('~~~~');
    const back = normalizeSet(decodeSetPage(page), HOSTS);
    expect(back).toEqual(set);
  });

  it('reads a page that is pure JSON', () => {
    const set = createSet('Plain');
    expect(normalizeSet(decodeSetPage(JSON.stringify(set)), HOSTS)).toEqual(set);
  });

  it('returns null for a page without a set', () => {
    expect(decodeSetPage('Hello world')).toBeNull();
    expect(decodeSetPage('<syntaxhighlight lang="json">{ broken</syntaxhighlight>')).toBeNull();
  });

  it('writes a plain-text URL for accounts that would hit a CAPTCHA', () => {
    const page = encodeSetPage(createSet('A'), { ...opts, linkable: false });
    expect(page).toContain('<code><nowiki>https://example.org/');
    expect(page).not.toContain('[https://');
  });
});
