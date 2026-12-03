import { BLOCKING_HOSTS } from './shared/skipHosts.js';

/**
 * Deciding what a URL is and whether it is worth a fetch.
 *
 * All pure, and all of it is what keeps the crawl finite. A frontier that does
 * not normalise will fetch the same page under five spellings, and one that
 * follows every link will spend its budget on login forms and image galleries.
 */

/** Hosts that never yield JSON-LD worth having, or block scrapers outright. */
const SKIP_HOSTS = [
  ...BLOCKING_HOSTS,
  'google.com', 'bing.com', 'duckduckgo.com', 'mojeek.com',
];

/** Extensions that are certainly not a page. */
const BINARY = /\.(jpe?g|png|gif|webp|avif|svg|ico|css|js|mjs|json|xml|pdf|zip|gz|mp[34]|mov|avi|woff2?|ttf|eot)$/i;

/**
 * Query parameters that never change what a page says.
 *
 * Tracking junk mostly. Dropping it is what stops the same event arriving four
 * times because four sites linked it with four different campaign tags.
 */
const JUNK_PARAMS = /^(utm_|fbclid$|gclid$|msclkid$|mc_[ce]id$|ref$|source$|_ga$|igshid$)/i;

/**
 * One spelling per page.
 *
 * Lowercased host, no fragment, no tracking parameters, sorted query, and no
 * trailing slash except at the root. Deliberately keeps meaningful parameters:
 * `?event=123` is a different page and dropping it would lose most of what a
 * calendar plugin publishes.
 */
export function normalizeUrl(raw: string, base?: string): string | null {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  url.hash = '';
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  // Default ports are noise; leaving them in makes two spellings of one page.
  if ((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443')) {
    url.port = '';
  }
  const keep = [...url.searchParams.entries()].filter(([k]) => !JUNK_PARAMS.test(k));
  keep.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  url.search = '';
  for (const [k, v] of keep) url.searchParams.append(k, v);
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) url.pathname = url.pathname.slice(0, -1);
  return url.toString();
}

/** The registrable-ish site, so `www.x.com` and `events.x.com` count as one. */
export function siteOf(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const parts = host.split('.');
    // Good enough for the two-label and three-label cases this meets in
    // practice (example.com, example.com.au). A public-suffix list would be
    // exact, and is not worth a dependency for deciding crawl politeness.
    const take = parts.length > 2 && parts.at(-2)!.length <= 3 && parts.at(-1)!.length <= 3 ? 3 : 2;
    return parts.slice(-take).join('.');
  } catch {
    return '';
  }
}

export function sameSite(a: string, b: string): boolean {
  const sa = siteOf(a);
  return sa !== '' && sa === siteOf(b);
}

/** Somewhere this crawler should never go, whatever links to it. */
export function isSkippedHost(url: string): boolean {
  const site = siteOf(url);
  return SKIP_HOSTS.includes(site) || BINARY.test(new URL(url).pathname);
}

const NON_ENGLISH_PATH_PREFIX =
  /^\/(de|fr|es|it|ja|jp|ko|kr|zh(?:-(?:cn|tw|hans|hant))?|cn|tw|hk|pt(?:-br)?|ru|ar|nl|sv|no|da|fi|pl|tr|vi|th|id|ms|hi|he|el|cs|hu|ro|uk)(?:\/|$)/i;

/**
 * Country-targeted English mirrors of tourism sites: visitnsw.com/my/…,
 * /sg/…, /us/…, /nz/… and /in/… are the same local events again. The prefix
 * alone is too broad to block on a normal site, so it only counts when the
 * next segment is the tourism section this pattern is about.
 */
const COUNTRY_MIRROR_PATH = /^\/(my|sg|us|nz|in)\/(destinations|events)(?:\/|$)/i;

/** Whether a URL points to a non-English localized mirror via path prefix or lang/locale query param. */
export function isNonEnglishLocaleUrl(raw: string): boolean {
  try {
    const u = raw.startsWith('/') ? new URL(raw, 'https://example.invalid') : new URL(raw);
    if (NON_ENGLISH_PATH_PREFIX.test(u.pathname) || COUNTRY_MIRROR_PATH.test(u.pathname)) return true;
    for (const [k, v] of u.searchParams) {
      const key = k.toLowerCase();
      if (key === 'lang' || key === 'locale') {
        const val = v.trim().toLowerCase();
        if (val && !val.startsWith('en')) return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** Whether fetched HTML declares a non-English root `<html lang="...">` attribute. */
export function hasNonEnglishHtmlLang(html: string): boolean {
  const m = /<html\b[^>]*?\s(?:xml:)?lang\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(html);
  if (!m) return false;
  const lang = (m[1] ?? m[2] ?? m[3] ?? '').trim().toLowerCase();
  return Boolean(lang) && !lang.startsWith('en');
}

/**
 * How much a URL looks like it leads to events, from its shape alone.
 *
 * Used to order the frontier rather than to filter it: a wrong guess costs a
 * page, and a page that scores zero is still fetched eventually if there is
 * budget. Ordering is the whole trick, because the budget always runs out
 * before the web does.
 */
export function eventLikeness(url: string, anchorText = ''): number {
  let score = 0;
  const path = (() => {
    try {
      return new URL(url).pathname.toLowerCase();
    } catch {
      return '';
    }
  })();

  if (/\/(events?|whats-?on|gigs?|calendar|programme?|diary|shows?|fixtures?|schedule)(\/|$)/.test(path)) score += 10;
  if (/\/(event|tickets?|festival|markets?|meet|show|motorsport|track-?days?|rally|drift|speedway|dragway|raceway|car-?show|cars-?(?:and|&)?-?coffee|swap-?meet)/.test(path)) score += 5;
  // A date in the path is the strongest signal a page is one listing, not a hub.
  if (/\/20\d\d[-/]\d{1,2}([-/]\d{1,2})?(\/|$)/.test(path)) score += 6;
  if (/\/(tag|category|author|search|login|signin|register|cart|checkout|account|privacy|terms)(\/|$)/.test(path)) score -= 8;
  if (/\/(page|p)\/\d+/.test(path)) score -= 3;
  // Deep paths are usually an individual page; very deep ones are usually junk.
  const depth = path.split('/').filter(Boolean).length;
  if (depth >= 2 && depth <= 4) score += 2;
  if (depth > 6) score -= 4;

  // Anchor text signal: e.g. <a href="/p/123">Track Days & Drift Calendar</a>
  if (anchorText) {
    const t = anchorText.toLowerCase();
    if (/\b(events?|what'?s on|calendar|schedule|fixtures?|race ?meetings?|track ?days?|rally|drift|motorsport|car ?show|cars (?:and|&) coffee|swap ?meet|show ?(?:and|&) ?shine)\b/.test(t)) {
      score += 6;
    }
    if (/\b(privacy|terms|cookie|login|sign in|cart|contact us)\b/.test(t)) {
      score -= 6;
    }
  }
  return score;
}
