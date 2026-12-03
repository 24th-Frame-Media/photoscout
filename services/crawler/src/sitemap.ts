import { fetchXml } from './fetch.js';
import { eventLikeness, isNonEnglishLocaleUrl, isSkippedHost, normalizeUrl, sameSite } from './urls.js';

/**
 * Finding a site's own pages from its sitemap.
 *
 * Search results only ever show a handful of a site's event pages, and a
 * calendar's pagination does not always link the older months. A sitemap is the
 * site saying where everything is, which makes it the cheapest way to look
 * around a site properly rather than one hop from its front page.
 *
 * Sitemap indexes are followed one level deep and capped hard: the point is a
 * better frontier, not a mirror of the whole web site.
 */

export interface SitemapPage {
  url: string;
  score: number;
}

export interface SitemapDiscovery {
  pages: SitemapPage[];
  /** Sitemap documents actually read. */
  files: number;
  /** URLs found before filtering and ranking. */
  urls: number;
}

const MAX_FILES = 4;
const MAX_URLS = 50_000;
const MAX_QUEUED = 120;
const MAX_BYTES = 32 * 1024 * 1024;

/** Split one sitemap (or sitemap index) into its page or child-sitemap URLs. */
export function parseSitemap(xml: string, base: string): { pages: string[]; sitemaps: string[] } {
  const locs: string[] = [];
  for (const m of xml.matchAll(/<loc\b[^>]*>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/loc>/gi)) {
    const raw = m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();
    const url = normalizeUrl(raw, base);
    if (url) locs.push(url);
  }
  return /<sitemapindex\b/i.test(xml) ? { pages: [], sitemaps: locs } : { pages: locs, sitemaps: [] };
}

/** A few conventional places, tried in addition to whatever robots.txt names. */
function conventionalSitemaps(sampleUrl: string): string[] {
  const origin = new URL(sampleUrl).origin;
  return [`${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`, `${origin}/events-sitemap.xml`];
}

/** How much of the path a sitemap URL shares with the page that led here. */
function sharedPathDepth(url: string, preferUrl: string): number {
  try {
    const a = new URL(url).pathname.split('/').filter(Boolean).map((p) => p.toLowerCase());
    const b = new URL(preferUrl).pathname.split('/').filter(Boolean).map((p) => p.toLowerCase());
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n++;
    return n;
  } catch {
    return 0;
  }
}

/**
 * Read a site's sitemaps and return the pages worth queueing, best first.
 *
 * Every URL is normalised, kept on the same site, and passed through the same
 * skips as any discovered link: non-English mirrors, binaries, and hosts the
 * crawler never reads. Nothing here bypasses the crawler's budget; the caller
 * still puts these through `store.offer`, which dedupes and ranks them.
 *
 * `preferUrl` is the page that triggered the lookup. A sitemap is usually the
 * whole site, so URLs under the same area are ranked first: on a state tourism
 * site that is the difference between the town's events and the far coast's.
 */
export async function discoverSitemaps(opts: {
  sampleUrl: string;
  knownSitemaps?: string[];
  preferUrl?: string;
  maxFiles?: number;
  maxUrls?: number;
}): Promise<SitemapDiscovery> {
  const maxFiles = Math.max(1, opts.maxFiles ?? MAX_FILES);
  const maxUrls = Math.max(1, opts.maxUrls ?? MAX_URLS);
  const preferUrl = opts.preferUrl ?? opts.sampleUrl;
  const queue = [...new Set([...(opts.knownSitemaps ?? []), ...conventionalSitemaps(opts.sampleUrl)])].slice(0, maxFiles);
  const seen = new Set<string>();
  const pages = new Set<string>();
  let files = 0;

  while (queue.length > 0 && files < maxFiles) {
    const next = queue.shift()!;
    if (seen.has(next)) continue;
    seen.add(next);
    let body: string;
    try {
      ({ body } = await fetchXml(next, MAX_BYTES));
    } catch {
      continue;
    }
    files++;
    const parsed = parseSitemap(body, next);
    for (const child of parsed.sitemaps) {
      if (queue.length + files < maxFiles * 3 && sameSite(child, opts.sampleUrl) && !seen.has(child)) queue.push(child);
    }
    for (const page of parsed.pages) {
      if (sameSite(page, opts.sampleUrl) && !isSkippedHost(page) && !isNonEnglishLocaleUrl(page)) pages.add(page);
      if (pages.size >= maxUrls) break;
    }
  }

  const ranked = [...pages]
    .map((url) => ({ url, score: eventLikeness(url) + Math.min(sharedPathDepth(url, preferUrl), 4) * 3 }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(maxUrls, MAX_QUEUED));
  return { pages: ranked, files, urls: pages.size };
}
