/**
 * The message files have to stay in step: with each other, and with the keys
 * the source code asks for.
 */
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import en from '../src/i18n/en.json';
import nl from '../src/i18n/nl.json';
import qqq from '../src/i18n/qqq.json';
import { usedKeys } from '../scripts/i18n-keys.mjs';

type Messages = Record<string, string>;
const strip = (file: object): Messages => {
  const { '@metadata': _meta, ...messages } = file as Record<string, unknown>;
  return messages as Messages;
};

const english = strip(en);
const translations: Record<string, Messages> = { nl: strip(nl) };
const documentation = strip(qqq);
const keys = Object.keys(english);
const placeholders = (text: string) => [...new Set(text.match(/\$\d/g) ?? [])].sort();

describe('message files', () => {
  it('uses every English message somewhere, and has every message the code asks for', () => {
    const used = usedKeys(fileURLToPath(new URL('../src', import.meta.url)));
    const missing = [...used.keys].filter((key) => !(key in english));
    const unused = keys.filter((key) => !used.keys.has(key) && ![...used.prefixes].some((prefix) => key.startsWith(prefix)));
    expect(missing).toEqual([]);
    expect(unused).toEqual([]);
  });

  it.each(Object.entries(translations))('has a complete %s translation', (_code, messages) => {
    expect(Object.keys(messages)).toEqual(keys);
    for (const key of keys) expect(messages[key], key).toBeTruthy();
  });

  it.each(Object.entries(translations))('keeps the placeholders and plurals of every message in %s', (_code, messages) => {
    for (const key of keys) {
      expect(placeholders(messages[key]), key).toEqual(placeholders(english[key]));
      expect(messages[key].split('{{PLURAL:').length, key).toBe(english[key].split('{{PLURAL:').length);
    }
  });

  it('documents every message and each of its placeholders', () => {
    expect(Object.keys(documentation)).toEqual(keys);
    for (const key of keys) {
      for (const placeholder of placeholders(english[key])) {
        expect(documentation[key], `${key} ${placeholder}`).toContain(`* ${placeholder} `);
      }
    }
  });

  it('contains no markup: messages are shown as plain text', () => {
    for (const messages of [english, ...Object.values(translations)]) {
      for (const key of keys) expect(messages[key], key).not.toMatch(/[<>[\]]|''/);
    }
  });

  it('writes well-formed plurals', () => {
    for (const messages of [english, ...Object.values(translations)]) {
      for (const key of keys) {
        const text = messages[key];
        expect(text.split('{{').length, key).toBe(text.split('}}').length);
        for (const plural of text.match(/\{\{PLURAL:[^}]*\}\}/g) ?? []) {
          expect(plural, key).toMatch(/^\{\{PLURAL:\$\d\|[^|]+\|[^|]+\}\}$/);
        }
      }
    }
  });
});
