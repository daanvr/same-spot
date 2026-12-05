import { describe, expect, it } from 'vitest';
import { countMarks, decodeSetPage, encodeSetPage, wikiSafeJson } from '../src/lib/wikipage';
import { createSet, normalizeSet } from '../src/lib/model';
import { sampleSet } from './helpers';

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

  it('summarises the spots and shows the files as a gallery above the data', () => {
    const set = createSet('Tower');
    set.files.push(
      { mid: 'M1', title: 'File:One.jpg', width: 100, height: 50, mime: 'image/jpeg', url: 'https://upload.wikimedia.org/a.jpg', thumb: 'https://upload.wikimedia.org/a.jpg' },
      { mid: 'M2', title: 'File:Two.jpg', width: 100, height: 50, mime: 'image/jpeg', url: 'https://upload.wikimedia.org/b.jpg', thumb: 'https://upload.wikimedia.org/b.jpg' },
    );
    set.spots.push({
      id: 's1', label: 'Whole tower', color: '#ff3366',
      item: { id: 'Q3368242', label: 'Dom Tower of Utrecht' },
      geo: { lat: 52.09065, lon: 5.121319, radius: 15 },
      marks: { M1: { x: 0.5, y: 0.5, r: 0.2 }, M2: { absent: true } },
    });
    const page = encodeSetPage(set, opts);
    expect(page).toContain("* '''<nowiki>Whole tower</nowiki>''' · [[d:Q3368242|<nowiki>Dom Tower of Utrecht</nowiki>]] (Q3368242) · marked on 1 of 2 files · 52.09065, 5.121319 (within 15 m)");
    expect(page).toContain('<gallery mode="packed" heights="120">\nFile:One.jpg\nFile:Two.jpg\n</gallery>');
    expect(page.indexOf('</gallery>')).toBeLessThan(page.indexOf('<syntaxhighlight'));
    expect(normalizeSet(decodeSetPage(page), HOSTS)).toEqual(set);
  });

  it('never lets a label, item or file name act as wikitext in the summary', () => {
    const set = createSet('X');
    set.files.push(
      { mid: 'M1', title: 'File:Bad]]{{evil}}.jpg', width: 10, height: 10, mime: 'image/jpeg', url: 'https://upload.wikimedia.org/a.jpg', thumb: 'https://upload.wikimedia.org/a.jpg' },
      { mid: 'M2', title: 'File:Pipe|x.jpg', width: 10, height: 10, mime: 'image/jpeg', url: 'https://upload.wikimedia.org/b.jpg', thumb: 'https://upload.wikimedia.org/b.jpg' },
    );
    set.spots.push({
      id: 's1', label: '</nowiki>{{delete}} ~~~~', color: '#ff3366',
      item: { id: 'Q1]]{{x}}', label: '</nowiki>[[Category:Y]]' },
      marks: {},
    });
    const page = encodeSetPage(set, opts);
    const summary = page.slice(0, page.indexOf('<syntaxhighlight'));
    expect(summary).not.toContain('<gallery');
    expect(summary).not.toContain('[[d:');
    expect(summary.match(/<\/nowiki>/g)).toHaveLength(2);
    expect(summary).toContain("'''<nowiki>&lt;/nowiki&gt;{{delete}} &#126;&#126;&#126;&#126;</nowiki>'''");
    expect(summary).not.toContain('~~~~');
  });

  it('writes a plain-text URL for accounts that would hit a CAPTCHA', () => {
    const page = encodeSetPage(createSet('A'), { ...opts, linkable: false });
    expect(page).toContain('<code><nowiki>https://example.org/');
    expect(page).not.toContain('[https://');
  });
});

describe('edit summary', () => {
  it('counts the marks that were placed, not the photos where a spot is not visible', () => {
    const set = sampleSet();
    expect(countMarks(set)).toBe(1);
    set.spots[0].marks.M3 = { x: 0.1, y: 0.2, r: 0 };
    set.spots.push({ id: 'spot2', label: 'Crack', color: '#00b3ff', marks: { M1: { x: 0.3, y: 0.3, r: 0.01 }, M2: { absent: true } } });
    expect(countMarks(set)).toBe(3);
    expect(countMarks(createSet('Empty'))).toBe(0);
  });
});
