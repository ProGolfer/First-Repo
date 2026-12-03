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

  it('recordActivity is the only intentional activity_log insert, and leftover HTML copies are quarantined out of the publish dir', () => {
    const index = fs.readFileSync(path.join(LIVE_DIR, 'index.html'), 'utf8');
    assert.match(index, /from\(ACTIVITY_TABLE\)\.insert/);
    const liveHtml = fs.readdirSync(LIVE_DIR).filter(f => f.endsWith('.html'));
    const unexpected = liveHtml.filter(f => !['index.html', 'legacy-removed.html'].includes(f));
    assert.deepEqual(unexpected, [], 'publish dir still has leftover HTML: ' + unexpected.join(', '));
    const retired = fs.readFileSync(path.join(LIVE_DIR, 'legacy-removed.html'), 'utf8');
    assert.doesNotMatch(retired, /\.from\([^)]*\)[\s\S]{0,200}\.(insert|update|upsert|delete)\s*\(/);
    const qdir = path.join(__dirname, '../quarantine/legacy-html');
    assert.ok(fs.existsSync(path.join(qdir, 'index-live.html')));
    assert.ok(fs.existsSync(path.join(qdir, 'index-test.html')));
    assert.ok(fs.existsSync(path.join(qdir, 'README.md')));
  });

  it('service worker does not cache pages and the Netlify publish config retires old URLs', () => {
    const sw = fs.readFileSync(path.join(LIVE_DIR, 'mgc-sw.js'), 'utf8');
    assert.match(sw, /does NOT cache pages/);
    assert.doesNotMatch(sw, /addEventListener\(\s*['"]fetch['"]/);
    assert.match(sw, /caches\.delete/);
    const toml = fs.readFileSync(path.join(__dirname, '../netlify.toml'), 'utf8');
    assert.match(toml, /publish = "netlify"/);
    assert.match(toml, /index-live\.html/);
    assert.match(toml, /to = "\/index\.html"/);
    assert.match(toml, /force = true/);
    const headers = fs.readFileSync(path.join(LIVE_DIR, '_headers'), 'utf8');
    assert.match(headers, /Cache-Control: no-store/);
  });
});
