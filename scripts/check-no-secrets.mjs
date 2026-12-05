#!/usr/bin/env node
/**
 * Release guard: fails when anything that looks like an OAuth access token is
 * in the build output (dist/) or in a git-tracked file.
 *
 * Checks for (1) the actual local dev token, if oauth_config.local.json
 * exists on this machine, and (2) any JWT-shaped string at all. Run it after
 * `npm run build` and before every push; CI runs it too.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => path.relative(root, p);
const problems = [];

const needles = [];
const localFile = path.join(root, 'oauth_config.local.json');
if (fs.existsSync(localFile)) {
  try {
    const token = JSON.parse(fs.readFileSync(localFile, 'utf8')).accessToken;
    if (typeof token === 'string' && token.length >= 60) {
      const mid = Math.floor(token.length / 2);
      needles.push(token.slice(0, 24), token.slice(mid, mid + 24), token.slice(-24));
    }
  } catch { /* unreadable local file: the generic check below still runs */ }
}
// header.payload.signature, each part base64url; header and payload start with "eyJ"
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = new Set();
const dist = path.join(root, 'dist');
if (fs.existsSync(dist)) for (const f of walk(dist)) files.add(f);
let tracked = [];
try {
  tracked = execSync('git ls-files -z', { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
} catch { /* not a git checkout */ }
for (const f of tracked) files.add(path.join(root, f));

for (const file of files) {
  const name = rel(file);
  if (/oauth_config\.local/.test(name) || /(^|\/)\.env(\.|$)/.test(name)) {
    problems.push(`${name}: a local secrets file must not be tracked or built`);
    continue;
  }
  let text;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 20 * 1024 * 1024) continue;
    text = fs.readFileSync(file, 'latin1');
  } catch { continue; }
  if (needles.some((n) => text.includes(n))) problems.push(`${name}: contains the local dev access token`);
  else if (JWT.test(text)) problems.push(`${name}: contains a token-shaped string (JWT)`);
}

// A scan that looked at nothing proves nothing: refuse to pass vacuously.
if (files.size === 0) problems.push('nothing was scanned (no dist/ and no tracked files found)');
if (process.argv.includes('--require-dist') && !fs.existsSync(dist)) problems.push('dist/ is missing: run `npm run build` first');

if (problems.length) {
  console.error('SECRET CHECK FAILED');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log(`Secret check passed: ${files.size} files scanned (${fs.existsSync(dist) ? 'dist + ' : ''}${tracked.length} tracked), ${needles.length ? 'local token + ' : ''}generic token pattern, no hits.`);
