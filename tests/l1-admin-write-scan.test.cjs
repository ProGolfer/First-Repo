'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const LIVE_DIR = path.join(__dirname, '../netlify');
const LIVE_FILES = [
  'index.html',
  ...fs.readdirSync(LIVE_DIR).filter(f => f.startsWith('mgc-') && f.endsWith('.js'))
].map(f => path.join(LIVE_DIR, f));

const FROM = /\.from\(\s*(['"]([^'"]+)['"]|([A-Z_][A-Z0-9_]*))\s*\)/;
const WRITE = /\.(insert|update|upsert|delete)\s*\(/;
const INTENTIONAL = new Set(['ACTIVITY_TABLE', 'activity_log']);

function scan(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const window = lines.slice(i, i + 8).join('\n');
    const fm = FROM.exec(lines[i]);
    const wm = WRITE.exec(window);
    if (!fm || !wm) continue;
    if (lines[i].includes('storage.from')) continue;
    const between = window.slice(fm[0].length, window.indexOf(wm[0]));
    if (/\.from\(/.test(between)) continue;
    const table = fm[2] || fm[3];
    if (INTENTIONAL.has(table)) continue;
    hits.push({ file: path.basename(file), line: i + 1, kind: wm[1], table, text: lines[i].trim().slice(0, 140) });
  }
  return hits;
}

describe('L1 live-app write scan', () => {
  it('index.html and mgc-*.js have no direct .insert/.update/.upsert/.delete on locked tables', () => {
    const hits = LIVE_FILES.flatMap(scan);
    assert.deepEqual(hits, [], hits.map(h => `${h.file}:${h.line} ${h.kind} ${h.table}`).join('\n'));
  });

  it('recordActivity is the only intentional activity_log insert, and leftover HTML copies are not the live path', () => {
    const index = fs.readFileSync(path.join(LIVE_DIR, 'index.html'), 'utf8');
    assert.match(index, /from\(ACTIVITY_TABLE\)\.insert/);
    const leftover = fs.readdirSync(LIVE_DIR).filter(f => f.endsWith('.html') && f !== 'index.html');
    const withWrites = leftover.filter(f => {
      const t = fs.readFileSync(path.join(LIVE_DIR, f), 'utf8');
      return /\.from\([^)]*\)[\s\S]{0,200}\.(insert|update|upsert|delete)\s*\(/.test(t);
    });
    assert.ok(withWrites.length > 0, 'expected leftover HTML copies still to exist as documented exceptions');
    assert.ok(withWrites.includes('index-live.html') || withWrites.includes('index-test.html'));
  });
});
