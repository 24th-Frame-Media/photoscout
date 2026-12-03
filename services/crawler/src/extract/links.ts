import { eventLikeness, isNonEnglishLocaleUrl, isSkippedHost, normalizeUrl, sameSite } from '../urls.js';

/**
 * What else on a page is worth fetching.
 *
 * Extracts links with their visible anchor text so motorsport/event links
 * ("Track Days", "What's On", "Rally Calendar") outrank boilerplate navigation
 * even when URL paths are opaque.
 */

export interface ExtractedLink {
  url: string;
  text: string;
}

/** Every anchor href on a page with normalised absolute URL and visible anchor text. */
export function linksWithTextFrom(html: string, pageUrl: string): ExtractedLink[] {
  const byUrl = new Map<string, string>();
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = m[1].trim();
    if (!href || href.startsWith('#') || /^(javascript|mailto|tel):/i.test(href)) continue;
    const url = normalizeUrl(href, pageUrl);
    if (!url) continue;
    const text = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    const prev = byUrl.get(url);
    if (!prev || text.length > prev.length) byUrl.set(url, text);
  }
  // Fallback for self-closing or unclosed anchors without </a>
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["']/gi)) {
    const href = m[1].trim();
    if (!href || href.startsWith('#') || /^(javascript|mailto|tel):/i.test(href)) continue;
    const url = normalizeUrl(href, pageUrl);
    if (url && !byUrl.has(url)) byUrl.set(url, '');
  }
  return [...byUrl.entries()].map(([url, text]) => ({ url, text }));
}

/** Every href on a page, normalised and absolute. */
export function linksFrom(html: string, pageUrl: string): string[] {
  return linksWithTextFrom(html, pageUrl).map((l) => l.url);
}

/**
 * The links worth queueing, best first, using both URL structure and anchor text.
 */
export function crawlableLinks(html: string, pageUrl: string, limit = 40): { url: string; score: number }[] {
  const scored = linksWithTextFrom(html, pageUrl)
    .filter((l) => l.url !== pageUrl && sameSite(l.url, pageUrl) && !isSkippedHost(l.url) && !isNonEnglishLocaleUrl(l.url))
    .map((l) => ({ url: l.url, score: eventLikeness(l.url, l.text) }))
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

/**
 * Calendar feeds (`.ics`, `?ical=1`) advertised or linked by a page.
 */
export function feedsFrom(html: string, pageUrl: string): string[] {
  const out = new Set<string>();

  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/type\s*=\s*["']text\/calendar["']/i.test(tag)) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const url = href && normalizeUrl(href, pageUrl);
    if (url) out.add(url);
  }
  for (const url of linksFrom(html, pageUrl)) {
    if (/\.ics(\?|$)/i.test(url) || /[?&]ical=1/i.test(url) || /\/\?ical=/i.test(url)) out.add(url);
  }
  return [...out];
}

/**
 * Whether a page looks like a listing hub rather than one event.
 *
 * A real calendar often states no dates in a form the extractors recognise, so
 * `found.length` alone would stop the crawl one hop too early. Many same-site
 * links that score as event pages, or a title that names a calendar, is the
 * signal to follow the page anyway.
 */
export function looksLikeEventHub(html: string, pageUrl: string): boolean {
  const links = linksWithTextFrom(html, pageUrl).filter(
    (l) => l.url !== pageUrl && sameSite(l.url, pageUrl) && !isSkippedHost(l.url) && !isNonEnglishLocaleUrl(l.url)
  );
  let eventLinks = 0;
  for (const link of links) if (eventLikeness(link.url, link.text) >= 8) eventLinks++;

  const heading =
    /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1].replace(/<[^>]+>/g, ' ').slice(0, 160) ??
    /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1].replace(/<[^>]+>/g, ' ').slice(0, 160) ??
    '';
  const named = /\b(events?|what'?s on|whats on|calendar|diary|programme|schedule|fixtures?|race meetings?|track ?days?|motorsport|things to do)\b/i.test(
    heading
  );
  return eventLinks >= 5 || (named && eventLinks >= 2);
}

/**
 * The page's own next pages: `rel=next`, "Next / Older / More", and the usual
 * `?page=2`, `?paged=3`, `?offset=30` spellings. Kept out of the ordinary link
 * ranking because a pagination URL can look like plumbing and be scored down.
 */
export function nextPageLinks(html: string, pageUrl: string, limit = 3): string[] {
  const out: string[] = [];
  for (const link of linksWithTextFrom(html, pageUrl)) {
    if (link.url === pageUrl || !sameSite(link.url, pageUrl)) continue;
    if (isSkippedHost(link.url) || isNonEnglishLocaleUrl(link.url)) continue;
    const text = link.text.trim();
    const labelled = /^(next|next page|older|older posts|more|load more|show more|›|»|→)$/i.test(text);
    const paged = /[?&](page|paged|pg|offset|start)=\d+/i.test(link.url);
    if (labelled || paged) out.push(link.url);
    if (out.length >= limit) break;
  }
  return [...new Set(out)];
}

/**
 * A page's few outbound "official site" links.
 *
 * Only used when the page itself yielded events: a club's listing often links
 * to the council, promoter or venue that carries the canonical date. Capped at
 * two so one page cannot turn a crawl into a tour of the open web.
 */
export function relatedSiteLinks(html: string, pageUrl: string, limit = 2): string[] {
  const out: string[] = [];
  for (const link of linksWithTextFrom(html, pageUrl)) {
    if (sameSite(link.url, pageUrl)) continue;
    if (isSkippedHost(link.url) || isNonEnglishLocaleUrl(link.url)) continue;
    if (/(^|\.)(facebook|instagram|twitter|x|youtube|tiktok)\.com$/i.test(new URL(link.url).hostname.replace(/^www\./, ''))) continue;
    if (!/\b(official|website|event page|promoter|organiser|organizer|council|club|venue|tickets?)\b/i.test(link.text)) continue;
    if (eventLikeness(link.url, link.text) < 6) continue;
    out.push(link.url);
    if (out.length >= limit) break;
  }
  return [...new Set(out)];
}
