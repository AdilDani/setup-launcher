'use strict';
/**
 * Browser tab recovery: the parsing and matching logic, on fixed inputs.
 *
 * The two live sources — the session file on disk and the accessibility tree —
 * change from minute to minute, so neither can be asserted against. Everything
 * here feeds the pure functions the same shapes those sources produce, so a
 * regression in matching is caught without depending on which tabs happen to be
 * open right now.
 *
 *   node tools/test-tabs.js
 */
const assert = require('assert');
const tabs = require('../src/tabs');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}\n         ${err.message}`);
  }
}

const session = [
  { tabId: 1, url: 'https://mangadex.org/title/blame', title: 'BLAME! - MangaDex' },
  { tabId: 2, url: 'https://github.com/microsoft/PowerToys', title: 'microsoft/PowerToys: Microsoft PowerToys' },
  { tabId: 3, url: 'https://music.youtube.com/watch?v=abc', title: 'YouTube Music' },
  { tabId: 4, url: 'https://www.mangago.me/read-manga/nerd_project/uu/br_chapter-185805/pg-2/', title: null },
  { tabId: 5, url: 'http://localhost:5173/admin', title: 'Makla - Admin' },
];

console.log('\ntitle normalisation strips the browser\'s own badges');

test('memory-usage badge is removed', () => {
  assert.strictEqual(tabs.normalizeTitle('Makla - Admin - Memory usage - 125 MB'), 'Makla - Admin');
});

test('inactive-tab badge is removed', () => {
  assert.strictEqual(
    tabs.normalizeTitle('BLAME! - MangaDex - Inactive tab - 160 MB freed up'),
    'BLAME! - MangaDex');
});

test('sleeping and audio badges are removed', () => {
  assert.strictEqual(tabs.normalizeTitle('YouTube Music - Sleeping'), 'YouTube Music');
  assert.strictEqual(tabs.normalizeTitle('YouTube Music – Audio playing'), 'YouTube Music');
});

test('unread counter prefix is removed', () => {
  assert.strictEqual(tabs.normalizeTitle('(41) WhatsApp'), 'WhatsApp');
});

test('a plain title is left alone', () => {
  assert.strictEqual(tabs.normalizeTitle('BLAME! - MangaDex'), 'BLAME! - MangaDex');
});

console.log('\nmatching live tab names against the session snapshot');

test('exact titles match', () => {
  const r = tabs.matchTabs(['BLAME! - MangaDex'], session);
  assert.strictEqual(r.tabs.length, 1);
  assert.strictEqual(r.tabs[0].url, 'https://mangadex.org/title/blame');
  assert.strictEqual(r.tabs[0].confidence, 'exact');
});

test('a badge-decorated name still matches exactly', () => {
  const r = tabs.matchTabs(['BLAME! - MangaDex - Inactive tab - 160 MB freed up'], session);
  assert.strictEqual(r.stats.exact, 1);
  assert.strictEqual(r.tabs[0].url, 'https://mangadex.org/title/blame');
});

test('an untitled page shows its address, and matches on that', () => {
  const r = tabs.matchTabs(['mangago.me/read-manga/nerd_project/uu/br_chapter-185805/pg-2/'], session);
  assert.strictEqual(r.stats.url, 1);
  assert.ok(r.tabs[0].url.includes('br_chapter-185805'));
});

test('a truncated title falls back to a fuzzy match', () => {
  const r = tabs.matchTabs(['microsoft/PowerToys: Microsoft PowerToys is a collection'], session);
  assert.strictEqual(r.stats.fuzzy + r.stats.exact, 1);
  assert.strictEqual(r.tabs[0].url, 'https://github.com/microsoft/PowerToys');
});

test('a tab opened since the snapshot is reported, not guessed', () => {
  const r = tabs.matchTabs(['Some Brand New Page Nobody Has Seen'], session);
  assert.strictEqual(r.tabs.length, 0);
  assert.strictEqual(r.unmatched.length, 1);
  assert.strictEqual(r.stats.missed, 1);
});

test('order is preserved, since the strip order is the tab order', () => {
  const r = tabs.matchTabs(['Makla - Admin', 'BLAME! - MangaDex', 'YouTube Music'], session);
  assert.deepStrictEqual(r.tabs.map((t) => t.url), [
    'http://localhost:5173/admin',
    'https://mangadex.org/title/blame',
    'https://music.youtube.com/watch?v=abc',
  ]);
});

test('a mixed window reports both halves accurately', () => {
  const r = tabs.matchTabs(['BLAME! - MangaDex', 'Brand New Thing', 'Makla - Admin'], session);
  assert.strictEqual(r.tabs.length, 2);
  assert.strictEqual(r.unmatched.length, 1);
  assert.strictEqual(r.stats.exact, 2);
});

test('no live tabs yields nothing rather than throwing', () => {
  const r = tabs.matchTabs([], session);
  assert.deepStrictEqual(r.tabs, []);
  assert.deepStrictEqual(r.unmatched, []);
});

test('an empty snapshot leaves every tab unmatched', () => {
  const r = tabs.matchTabs(['BLAME! - MangaDex'], []);
  assert.strictEqual(r.tabs.length, 0);
  assert.strictEqual(r.unmatched.length, 1);
});

console.log('\nreading the session file');

test('a non-SNSS buffer yields no tabs rather than throwing', () => {
  assert.deepStrictEqual(tabs.tabsFromSession(Buffer.from('not a session file at all')), []);
});

test('an empty buffer is handled', () => {
  assert.deepStrictEqual(tabs.tabsFromSession(Buffer.alloc(0)), []);
});

test('a truncated record stops the walk instead of over-reading', () => {
  const buf = Buffer.alloc(16);
  buf.write('SNSS', 0, 'ascii');
  buf.writeInt32LE(1, 4);
  buf.writeUInt16LE(9999, 8);   // claims far more than remains
  assert.deepStrictEqual(tabs.tabsFromSession(buf), []);
});

test('only supported browsers are attempted', () => {
  assert.ok(tabs.isSupported('chrome.exe'));
  assert.ok(tabs.isSupported('msedge.exe'));
  assert.ok(!tabs.isSupported('firefox.exe'));   // different format, not yet handled
  assert.ok(!tabs.isSupported('Code.exe'));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
