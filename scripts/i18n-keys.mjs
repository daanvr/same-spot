/**
 * Lists the message keys the source code uses, so the language files can be
 * checked against them (see tests/i18n.test.ts).
 *
 * A key is any quoted kebab-case string inside a t( … ) call, plus the keys
 * named in string tables that are passed to t() later (label/help fields).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const KEY = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$|^(?:undo|redo|cancel|close|retry|loading)$/;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else if (/\.(vue|ts)$/.test(name)) yield path;
  }
}

/** Text of each t( … ) call, with balanced parentheses. */
function* calls(source) {
  const re = /(?<![\w.$])t\(/g;
  let m;
  while ((m = re.exec(source))) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < source.length && depth > 0; i++) {
      if (source[i] === '(') depth++;
      else if (source[i] === ')') depth--;
    }
    yield source.slice(m.index + m[0].length, i - 1);
  }
}

export function usedKeys(root) {
  const keys = new Set();
  const prefixes = new Set();
  for (const file of walk(root)) {
    const source = readFileSync(file, 'utf8');
    for (const call of calls(source)) {
      for (const m of call.matchAll(/'([^'\n]+)'/g)) if (KEY.test(m[1])) keys.add(m[1]);
      // t(`prefix-${x}`): every key starting with the prefix counts as used.
      for (const m of call.matchAll(/`([a-z0-9-]+-)\$\{/g)) prefixes.add(m[1]);
    }
    // Keys kept in tables: { label: 'some-key', help: 'other-key' }.
    for (const m of source.matchAll(/\b(?:label|help|text|title)(?:Key)?: '([a-z0-9-]+)'/g)) if (KEY.test(m[1])) keys.add(m[1]);
  }
  return { keys, prefixes };
}

if (process.argv[1] && process.argv[1].endsWith('i18n-keys.mjs')) {
  const { keys, prefixes } = usedKeys(new URL('../src', import.meta.url).pathname.replace(/%20/g, ' '));
  console.log([...keys].sort().join('\n'));
  console.log('--- prefixes:', [...prefixes].join(' '));
}
