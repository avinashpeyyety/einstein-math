'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SW_PATH = path.join(ROOT, 'sw.js');
const swSource = fs.readFileSync(SW_PATH, 'utf8');

function extractPrecacheEntries(source) {
  const match = source.match(/const\s+PRECACHE\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(match, 'PRECACHE array not found in sw.js');
  const entries = [];
  for (const m of match[1].matchAll(/['"]([^'"]+)['"]/g)) {
    entries.push(m[1]);
  }
  assert.ok(entries.length > 0, 'PRECACHE array is empty');
  return entries;
}

function collectHtmlAndCssFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectHtmlAndCssFiles(full, out);
    } else if (entry.isFile() && /\.(html?|css)$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

test('every PRECACHE entry in sw.js (other than ./) exists on disk', () => {
  const entries = extractPrecacheEntries(swSource);
  const missing = [];
  for (const entry of entries) {
    if (entry === './') continue;
    const rel = entry.replace(/^\.\//, '');
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) missing.push(entry);
  }
  assert.deepStrictEqual(missing, [], `Missing PRECACHE files: ${missing.join(', ')}`);
});

test('total deduplicated PRECACHE size on disk is <= 3.0 MB', () => {
  const entries = extractPrecacheEntries(swSource);
  const seen = new Set();
  let totalBytes = 0;

  for (const entry of entries) {
    const rel = entry === './' ? 'index.html' : entry.replace(/^\.\//, '');
    const normalized = path.normalize(rel);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    const stat = fs.statSync(path.join(ROOT, normalized));
    totalBytes += stat.size;
  }

  const limit = 3 * 1024 * 1024;
  assert.ok(
    totalBytes <= limit,
    `Deduplicated PRECACHE size ${(totalBytes / (1024 * 1024)).toFixed(2)} MB exceeds 3.00 MB limit (${totalBytes} > ${limit})`
  );
});

test('sw.js defines VENDOR_CACHE and activate preserves MODEL_CACHE, PACK_CACHE, and VENDOR_CACHE', () => {
  assert.match(swSource, /const\s+VENDOR_CACHE\s*=\s*['"]einstein-math-vendor-v1['"];/);

  const activateMatch = swSource.match(/self\.addEventListener\(\s*['"]activate['"][\s\S]*?\}\s*\);/);
  assert.ok(activateMatch, 'activate event listener not found in sw.js');
  const activateBody = activateMatch[0];

  assert.match(activateBody, /k\s*!==\s*MODEL_CACHE/, 'activate must preserve MODEL_CACHE');
  assert.match(activateBody, /k\s*!==\s*PACK_CACHE/, 'activate must preserve PACK_CACHE');
  assert.match(activateBody, /k\s*!==\s*VENDOR_CACHE/, 'activate must preserve VENDOR_CACHE');
});

test('all active .woff2 fonts referenced by vendor/fonts/5431535aff_css2.css are in PRECACHE', () => {
  const cssPath = path.join(ROOT, 'vendor/fonts/5431535aff_css2.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  const activeFonts = [...new Set([...css.matchAll(/url\(\.\/([^)]+\.woff2)\)/g)].map((m) => m[1]))];
  assert.strictEqual(activeFonts.length, 17, `Expected 17 active .woff2 fonts, found ${activeFonts.length}`);

  const precacheSet = new Set(extractPrecacheEntries(swSource));
  const missingFonts = activeFonts.filter((f) => !precacheSet.has(`./vendor/fonts/${f}`));
  assert.deepStrictEqual(missingFonts, [], `Active fonts missing from PRECACHE: ${missingFonts.join(', ')}`);
});

test('zero fonts.googleapis.com or fonts.gstatic.com URLs in any HTML or CSS file', () => {
  const files = collectHtmlAndCssFiles(ROOT);
  const offenders = [];
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    if (/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(content)) {
      offenders.push(path.relative(ROOT, file));
    }
  }
  assert.deepStrictEqual(offenders, [], `External Google Fonts URLs found in: ${offenders.join(', ')}`);
});
