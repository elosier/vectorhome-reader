// Cross-feed duplicate detection.
//
// Several feeds of one site often carry the same article (e.g. Radio-Canada's
// "À la une", regional and science feeds), sometimes under two URL shapes.
// Every item gets a `dup_key`: a canonical identity for the article it points
// to. Two items with the same key are the same article; the oldest one (lowest
// id) is the one the reader shows, the others are stored already-read.
//
// Pure functions only (no DB access) so db.js can use them for its backfill.

// Bump when the key algorithm changes: db.js recomputes every stored key.
export const DUP_KEY_VERSION = 1;

// Sites whose URLs carry a stable article number that survives a re-slugged or
// retitled update, so the number alone identifies the article.
const ID_ONLY_HOSTS = ['radio-canada.ca'];

// Query parameters that only track where a click came from.
const TRACKING_PARAM = /^(utm_\w+|at_\w+|xtor|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|_hsenc|_hsmi|cmp|ocid|ncid|ref_src|smid|traffic_source)$/i;
// Fragments used the same way (#xtor=RSS-1, #utm_source=…). Any other fragment
// is kept: changelog-style feeds tell their items apart with it.
const TRACKING_FRAGMENT = /^#(xtor|utm_\w+|at_\w+|echobox|cmp)=/i;
// A path segment that is an article number: 2294992, or 1-10786661.
const ID_SEGMENT = /^(\d+-)?\d{6,}$/;

const hostMatches = (host, list) => list.some((h) => host === h || host.endsWith('.' + h));

// Lowercase, accent-free, punctuation-free title for comparison.
export function normTitle(title) {
  return String(title || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// Canonical form of an article URL, or null when there is nothing usable.
// Returns { key, idOnly }: idOnly means the key alone identifies the article.
export function canonicalUrl(link) {
  let u;
  try { u = new URL(String(link || '').trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

  // Google Alerts wrap the real article in a redirect URL.
  if (/^(www\.)?google\.[a-z.]+$/i.test(u.hostname) && u.pathname === '/url') {
    const target = u.searchParams.get('url') || u.searchParams.get('q');
    try { if (target) u = new URL(target); } catch { /* keep the wrapper */ }
  }

  const host = u.hostname.toLowerCase().replace(/^(www|m|amp)\./, '');
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs[segs.length - 1] === 'amp') segs.pop();

  // Sites often publish one article under several section paths
  // (/nouvelle/123456/slug, /article/info/123456/slug). Key on the number.
  const at = segs.findIndex((s) => ID_SEGMENT.test(s));
  if (at >= 0) {
    if (hostMatches(host, ID_ONLY_HOSTS)) return { key: `${host}#${segs[at]}`, idOnly: true };
    // Elsewhere the slug after the number must match too, so a date-like or
    // category number can never merge two different articles.
    if (at < segs.length - 1) return { key: `${host}#${segs.slice(at).join('/')}`, idOnly: false };
  }

  if (!segs.length && !u.search) return null; // a bare homepage link identifies nothing
  const query = [...u.searchParams].filter(([k]) => !TRACKING_PARAM.test(k))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&');
  const frag = u.hash.length > 1 && !TRACKING_FRAGMENT.test(u.hash) ? u.hash : '';
  return { key: host + '/' + segs.join('/') + (query ? '?' + query : '') + frag, idOnly: false };
}

// Identity key for a stored item ({ guid, link, title }), or null for "never a
// duplicate". Same canonical URL AND same title => same article; the title is
// part of the key so a feed whose items all link to one page isn't collapsed.
export function itemDupKey(item) {
  if (!item || !item.link) return null;
  // Scraped page-articles (newsletter editions) all share the page's URL and
  // are told apart by a content hash in the guid — they have their own
  // near-duplicate handling in feeds.js.
  if (item.guid && String(item.guid).startsWith(item.link + '#n:')) return null;
  const c = canonicalUrl(item.link);
  if (!c) return null;
  if (c.idOnly) return c.key;
  const t = normTitle(item.title);
  return t ? `${c.key}|${t}` : null;
}
