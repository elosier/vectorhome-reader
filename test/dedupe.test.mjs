// Cross-feed duplicate detection: key rules (pure) + insert/list behaviour
// against a throwaway DB. Never touches live data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.READER_DB = join(mkdtempSync(join(tmpdir(), 'vhr-dedupe-')), 'test.db');
const { itemDupKey, canonicalUrl } = await import('../lib/dedupe.js');
const { default: db } = await import('../db.js');
const { insertItems } = await import('../lib/feeds.js');

const key = (link, title = 'Some headline', guid = link) => itemDupKey({ link, title, guid });

test('dup key: same article under different URL shapes', () => {
  // Radio-Canada: the article number is the identity, whatever the path/slug/title.
  const rc = key('https://ici.radio-canada.ca/nouvelle/2294992/ia-maths', 'Le blues');
  assert.equal(rc, key('https://ici.radio-canada.ca/article/info/2294992/ia-maths-suite', 'Autre titre'));
  assert.notEqual(rc, key('https://ici.radio-canada.ca/nouvelle/2294993/ia-maths', 'Le blues'));
  // Elsewhere: number + slug + title must all match; the section path may differ.
  assert.equal(key('https://www.ledevoir.com/monde/1018052/gadi-eisenkot'),
    key('https://ledevoir.com/monde/moyen-orient/1018052/gadi-eisenkot/'));
  assert.notEqual(key('https://example.com/20261019/first'), key('https://example.com/20261019/second'));
  // Tracking noise, scheme, www and case of the title don't matter.
  assert.equal(key('http://www.example.com/a/b/?utm_source=rss&id=7#xtor=RSS-1', 'Été à Montréal'),
    key('https://example.com/a/b?id=7&fbclid=x', 'ÉTÉ À MONTRÉAL!'));
  // Google Alerts redirect wrappers resolve to the real article.
  assert.equal(key('https://www.google.com/url?rct=j&url=https://example.com/story&ct=ga&usg=abc'),
    key('https://example.com/story'));
});

test('dup key: things that must never be merged', () => {
  // Same URL but different titles (a feed whose items all link to one page).
  assert.notEqual(key('https://example.com/news', 'First'), key('https://example.com/news', 'Second'));
  // Meaningful query parameters and fragments are part of the identity.
  assert.notEqual(key('https://example.com/p?id=1'), key('https://example.com/p?id=2'));
  assert.notEqual(key('https://example.com/changelog#v1'), key('https://example.com/changelog#v2'));
  // No usable identity => never a duplicate.
  assert.equal(key('https://example.com/'), null);
  assert.equal(key('not a url'), null);
  assert.equal(key(null), null);
  assert.equal(canonicalUrl('mailto:someone@example.com'), null);
  // Scraped newsletter editions share the page URL; left to their own handling.
  const page = 'https://example.com/newsletter';
  assert.equal(itemDupKey({ link: page, title: 'Edition', guid: page + '#n:abc-123' }), null);
});

const feed = (name) => Number(db.prepare('INSERT INTO feeds (title, feed_url) VALUES (?, ?)')
  .run(name, `https://feeds.test/${name}`).lastInsertRowid);
const item = (guid, link, title = 'Headline') =>
  ({ guid, title, link, author: null, summary: null, content: '<p>x</p>', published_at: new Date().toISOString() });
const readState = (feedId, guid) => db.prepare('SELECT is_read FROM items WHERE feed_id = ? AND guid = ?').get(feedId, guid).is_read;

test('insert: a duplicate from another feed is stored read, the first stays unread', () => {
  const a = feed('a'); const b = feed('b');
  assert.equal(insertItems(a, [item('g1', 'https://ici.radio-canada.ca/nouvelle/2000001/x'), item('g2', 'https://example.com/only-in-a')]), 2);
  // Feed B: same article under the other URL shape, plus one of its own.
  const added = insertItems(b, [item('h1', 'https://ici.radio-canada.ca/article/info/2000001/x'), item('h2', 'https://example.com/only-in-b')]);
  assert.equal(added, 1, 'the duplicate does not count as a new article');
  assert.equal(readState(a, 'g1'), 0);
  assert.equal(readState(b, 'h1'), 1);
  assert.equal(readState(b, 'h2'), 0);
  // Same feed, new guid for the same article (re-slugged update): also a duplicate.
  insertItems(a, [item('g1-bis', 'https://ici.radio-canada.ca/nouvelle/2000001/y', 'Retitled')]);
  assert.equal(readState(a, 'g1-bis'), 1);
  // Re-fetching changes nothing.
  assert.equal(insertItems(b, [item('h1', 'https://ici.radio-canada.ca/article/info/2000001/x')]), 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM items WHERE is_read = 0').get().c, 3);
});

test('insert: an article already read is not resurfaced by another feed', () => {
  const a = feed('c'); const b = feed('d');
  insertItems(a, [item('r1', 'https://example.com/read-me', 'Read me')]);
  db.prepare('UPDATE items SET is_read = 1 WHERE feed_id = ?').run(a);
  insertItems(b, [item('r2', 'https://www.example.com/read-me?utm_source=x', 'Read me')]);
  assert.equal(readState(b, 'r2'), 1);
});
