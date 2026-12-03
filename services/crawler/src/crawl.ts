import { config } from './config.js';
import { BlockedError, FetchError, fetchPage, permitted, robotsFor } from './fetch.js';
import {
  eventFromPost, facebookEventIds, facebookEventsUrl, instagramPost, instagramProfilePosts, postUrl, SOCIAL_SITES,
  SocialLink, socialKind, socialLinksFrom, titleOf,
} from './extract/social.js';
import { eventsFromHtml, hasDatedEvent } from './extract/jsonld.js';
import { eventsFromMicrodata } from './extract/microdata.js';
import { eventsFromEmbedded } from './extract/embedded.js';
import { eventsFromLanguage, pageDefaults } from './extract/language.js';import { crawlableLinks, feedsFrom, looksLikeEventHub, nextPageLinks, relatedSiteLinks } from './extract/links.js';
import { Interest } from './queries.js';
import { seedFrom } from './seeds.js';
import { discoverSitemaps } from './sitemap.js';
import * as store from './store.js';
import { CrawledEvent } from './types.js';
import { hasNonEnglishHtmlLang, isNonEnglishLocaleUrl, isSkippedHost, normalizeUrl, siteOf } from './urls.js';

/**
 * One pass of the crawl.
 *
 * Budgeted rather than exhaustive. The web does not run out, so the only
 * question is what the next few hundred pages are spent on, and the answer is:
 * pages that look like events, on sites that have produced events before,
 * never two at once on the same host.
 */

export interface CycleReport {
  startedAt: string;
  finishedAt: string | null;
  seeded: number;
  fetched: number;
  failed: number;
  blocked: number;
  events: number;
  feeds: number;
  lines: string[];
}

let current: CycleReport | null = null;
let last: CycleReport | null = null;
let running = false;

export const status = () => ({ running, current, last });

/**
 * Where to look, as event-scout last described it.
 *
 * Kept in the database rather than in memory. It used to be learned only when
 * the app asked for events, and forgotten on restart, so a restarted crawler
 * sat idle until the app's next refresh — up to six hours — came round and
 * mentioned an area again.
 */
export const knownInterests = (): Interest[] => store.getJson<Interest[]>('interests', []);
export const setInterests = (list: Interest[]): void => store.setJson('interests', list);

/** Whether there is anything to do: somewhere to search, or pages to read. */
export const hasWork = (): boolean => knownInterests().length > 0 || store.listSeeds().length > 0;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function extractPageEvents(html: string, url: string): Promise<CrawledEvent[]> {
  let found = eventsFromHtml(html, url);
  // A page whose structured event is already past must not fall through to
  // reading its prose: the body also carries the site's other events, and the
  // first date in it is then another listing's. The past event is simply not
  // this crawl's to keep. Only a page with no dated event at all gets guessed.
  if (found.length === 0 && !hasDatedEvent(html)) found = eventsFromMicrodata(html, url);
  if (found.length === 0 && !hasDatedEvent(html)) found = eventsFromEmbedded(html, url);
  if (found.length === 0 && !hasDatedEvent(html)) {
    const areas = knownInterests().map((i) => i.city);
    const llmConfig = { ollamaUrl: config.ollamaUrl, llmModel: config.llmModel };
    found = await eventsFromLanguage(html, url, areas, new Date(), llmConfig);
  }
  // Structured data often omits the flyer image and price that the page's own
  // metadata carries. Fill them only when the page holds one event: on a
  // listing page the hero image belongs to the page, not to each listing.
  if (found.length === 1) {
    const page = pageDefaults(html, url);
    const event = found[0];
    if (!event.imageUrl && page.imageUrl) event.imageUrl = page.imageUrl;
    if (!event.priceText && page.priceText) event.priceText = page.priceText;
    if (!event.description && page.description) event.description = page.description;
  }
  return found;
}

/** Pages whose links are worth following — a site that has never produced an event still gets one hop. */
function shouldFollow(depth: number, events: number, hub: boolean): boolean {
  if (depth >= config.maxDepth) return false;
  // A page that yielded events is a listing worth expanding. A page that did
  // not still gets followed at depth 0, because a site's front page rarely
  // carries the events itself and always links to the page that does. A hub is
  // followed even when its listings are rendered without parseable dates.
  return events > 0 || depth === 0 || hub;
}

/**
 * Read a site's sitemaps once a week and put what they name into the frontier.
 *
 * Called from the first page read on a site. `sitemapTried` is marked before
 * the fetch so two concurrent pages cannot both do it, and a site whose
 * sitemaps are broken waits out the week rather than being retried every cycle.
 */
async function queueSiteSitemaps(site: string, sampleUrl: string, lines: string[]): Promise<void> {
  if (store.sitemapTried(site)) return;
  store.markSitemapTried(site, 0);
  try {
    const rules = await robotsFor(site, sampleUrl);
    const found = await discoverSitemaps({ sampleUrl, knownSitemaps: rules.sitemaps });
    let added = 0;
    for (const page of found.pages) if (store.offer(page.url, 1, page.score + 3)) added++;
    store.markSitemapTried(site, found.urls);
    if (lines.length < 40 && found.files > 0) {
      lines.push(`  sitemap ${site}: ${found.urls} urls, ${added} queued`);
    }
  } catch {
    // A broken sitemap is not a failed page. The week's wait is enough.
  }
}

async function crawlOne(
  url: string,
  depth: number,
  report: CycleReport,
  perSite: Map<string, number>
): Promise<void> {
  if (isNonEnglishLocaleUrl(url)) {
    store.markFailed(url, 'non-English locale URL', true);
    return;
  }

  // Instagram and Facebook go their own way: see readSocial.
  const social = config.social ? socialKind(url) : null;
  if (social?.kind === 'facebook-event') {
    store.offerSocial(social, url);
    store.markDone(url, 0, 'handed to event-scout');
    return;
  }
  if (social) return crawlSocial(url, social, report);

  const site = siteOf(url);
  try {
    if (!(await permitted(url))) {
      store.markFailed(url, 'robots.txt', true);
      report.blocked++;
      return;
    }
  } catch (err) {
    store.markFailed(url, `robots: ${(err as Error).message}`, true);
    report.blocked++;
    return;
  }

  store.touchHost(site);
  let page;
  try {
    page = await fetchPage(url);
  } catch (err) {
    const permanent = err instanceof BlockedError || /HTTP 4\d\d|not html/.test((err as Error).message);
    store.markFailed(url, (err as Error).message, permanent);
    store.touchHost(site, true);
    report.failed++;
    if (report.lines.length < 40) report.lines.push(`  ${url.slice(0, 80)}: ${(err as Error).message}`);
    return;
  }

  if (isNonEnglishLocaleUrl(page.url) || hasNonEnglishHtmlLang(page.html)) {
    store.markFailed(url, 'non-English page', true);
    report.fetched++;
    return;
  }

  const found = await extractPageEvents(page.html, page.url);
  let fresh = 0;
  for (const event of found) if (store.keep(event)) fresh++;
  report.events += found.length;
  report.fetched++;

  for (const feed of feedsFrom(page.html, page.url)) {
    store.rememberFeed(feed, page.url);
    report.feeds++;
  }

  // Links out to Instagram and Facebook. Off-site, so never followed as the
  // site's own links are, but where most small events are actually announced.
  if (config.social) for (const link of socialLinksFrom(page.html, page.url)) store.offerSocial(link, page.url);

  const hub = looksLikeEventHub(page.html, page.url);
  if (shouldFollow(depth, found.length, hub)) {
    const budget = config.maxPagesPerSite - (perSite.get(site) ?? 0);
    for (const link of crawlableLinks(page.html, page.url).slice(0, Math.max(0, budget))) {
      if (isSkippedHost(link.url) || isNonEnglishLocaleUrl(link.url)) continue;
      store.offer(link.url, depth + 1, link.score);
    }

    // A calendar's next pages are often scored as plumbing; queue them by name.
    for (const next of nextPageLinks(page.html, page.url)) store.offer(next, depth + 1, 9);

    // A listing that yielded events may point at the council, club or promoter
    // holding the canonical page. One or two of those, not a tour of the web.
    if (found.length > 0) {
      for (const related of relatedSiteLinks(page.html, page.url)) store.offer(related, 1, 7);
    }
  }

  await queueSiteSitemaps(site, page.url, report.lines);

  store.markDone(url, found.length, '', fresh);
}

/**
 * One Instagram or Facebook page.
 *
 * Instagram is read as a person's browser would read it. robots.txt is not
 * asked of either: both say no to every crawler, and reading them anyway is
 * the decision recorded in config.ts. Instagram gets a real browser's headers
 * because without them the page is an empty shell; Facebook is asked as
 * itself, with the crawler's own honest user agent and no cookie. What keeps
 * this from being a nuisance is pace: one request every CRAWLER_SOCIAL_DELAY_MS,
 * at most CRAWLER_SOCIAL_PER_CYCLE a cycle, an account only as often as it has
 * earned (store.requeueDue) and each post only ever once.
 *
 * `fresh` is what the read turned up that was new, which is what a revisit is
 * for. An Instagram account's own read holds no event, so it reports none: what
 * it earns arrives through the posts it leads to.
 */
async function readSocial(link: SocialLink): Promise<{ events: CrawledEvent[]; posts: number; note: string; fresh: number }> {
  const site = siteOf(link.url);
  store.setHostDelay(site, config.socialDelayMs);
  store.touchHost(site);

  if (link.kind === 'facebook-page') {
    const page = await fetchPage(facebookEventsUrl(link));
    const ids = facebookEventIds(page.html);
    let fresh = 0;
    for (const id of ids) {
      const found = { kind: 'facebook-event' as const, id, url: `https://www.facebook.com/events/${id}/` };
      if (store.offerSocial(found, link.url)) fresh++;
    }
    // Logged out, Facebook sends a Page's list of events as a shell that fills
    // in from GraphQL. Nothing found is an empty read, and the Page backs off.
    return {
      events: [], posts: ids.length, fresh,
      note: ids.length ? `${ids.length} event links` : 'no event links logged out',
    };
  }

  const page = await fetchPage(link.url, { browser: true });

  if (link.kind === 'instagram-profile') {
    const codes = instagramProfilePosts(page.html);
    for (const code of codes) store.offerSocial({ kind: 'instagram-post', id: code, url: postUrl(code) }, link.url);
    return { events: [], posts: codes.length, note: `${codes.length} recent posts`, fresh: 0 };
  }

  const post = instagramPost(page.html, link.id);
  if (!post) throw new FetchError('no caption on the page; Instagram may be asking for a login');
  const event = eventFromPost(post, new Date());
  const fresh = event && store.keep(event) ? 1 : 0;
  return { events: event ? [event] : [], posts: 0, note: event ? '' : 'no upcoming date in the caption', fresh };
}

async function crawlSocial(url: string, link: SocialLink, report: CycleReport): Promise<void> {
  try {
    const got = await readSocial(link);
    report.fetched++;
    report.events += got.events.length;
    store.markDone(url, got.events.length || got.posts, got.note, got.fresh);
  } catch (err) {
    const message = (err as Error).message;
    // A post that is gone is gone; anything else is tried again tomorrow.
    store.markFailed(url, message, err instanceof BlockedError || /HTTP 404/.test(message));
    store.touchHost(siteOf(url), true);
    report.failed++;
    if (report.lines.length < 40) report.lines.push(`  ${url.slice(0, 80)}: ${message}`);
  }
}

export async function runCycle(log: (line: string) => void = () => {}): Promise<CycleReport> {
  if (running) throw new Error('already running');
  running = true;

  const report: CycleReport = {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    seeded: 0, fetched: 0, failed: 0, blocked: 0, events: 0, feeds: 0,
    lines: [],
  };
  current = report;

  try {
    // A listing page is never finished: next week it has different events on
    // it. Which pages come round again, and how soon, is what each has earned:
    // sites, Instagram accounts and Facebook Pages alike. See revisit.ts.
    const requeued = store.requeueDue(config.maxPagesPerRun);
    if (requeued) log(`  ${requeued} pages due again`);

    // Pinned pages come round every six hours whatever else is queued.
    const pinned = store.requeueSeeds(6);
    if (pinned) log(`  ${pinned} pinned pages due again`);

    const interests = knownInterests();
    const queued = store.countPages().queued ?? 0;
    if (queued < config.maxPagesPerRun && interests.length) {
      report.seeded = await seedFrom(interests, log);
      log(`  seeded ${report.seeded} new pages from ${interests.length} area(s)`);
    }

    const perSite = new Map<string, number>();
    while (report.fetched + report.failed + report.blocked < config.maxPagesPerRun) {
      // Sites that have had their share this cycle are left out of the pick,
      // so a big calendar near the top of the queue cannot stall the rest.
      const spent = [...perSite]
        .filter(([site, n]) => n >= (SOCIAL_SITES.has(site) ? config.maxSocialPerCycle : config.maxPagesPerSite))
        .map(([site]) => site);
      const cooling = store.sitesOnCooldown(config.minHostDelayMs, config.maxHostDelayMs);
      const batch = store.nextBatch(config.concurrency, [...cooling, ...spent]);
      if (batch.length === 0) {
        // Nothing left but sites that are resting or have had their share.
        // Wait out a rest; stop once only spent sites, or nothing, remain.
        if (store.nextBatch(1, spent).length === 0) break;
        await sleep(config.minHostDelayMs);
        continue;
      }
      for (const item of batch) {
        const site = siteOf(item.url);
        perSite.set(site, (perSite.get(site) ?? 0) + 1);
      }
      await Promise.all(batch.map((item) => crawlOne(item.url, item.depth, report, perSite)));
    }

    const dropped = store.tidyFinds();
    if (dropped) log(`  dropped ${dropped} finds that are now past`);
  } finally {
    report.finishedAt = new Date().toISOString();
    running = false;
    current = null;
    last = report;
    // Written down for the graph. A cycle is not undone by failing to record
    // it, so a database that will not take the row is a line in the log.
    try {
      store.recordCycle(report);
    } catch (err) {
      log(`  could not record the cycle: ${(err as Error).message}`);
    }
  }

  log(
    `  fetched ${report.fetched}, ${report.events} events, ${report.feeds} feeds, ` +
      `${report.failed} failed, ${report.blocked} blocked by robots`
  );
  return report;
}

export interface PageReport {
  url: string;
  finalUrl?: string;
  ok: boolean;
  message: string;
  events: CrawledEvent[];
  links: number;
  feeds: string[];
  /** Times this page has been read, this time included. */
  reads?: number;
}

/**
 * Read one page now, outside the cycle, and say what was on it.
 *
 * For an address someone wants checked: a venue they have just found, a link
 * they were sent. The same rules as the crawl — robots.txt, the address check,
 * HTML only — and what it finds is kept exactly as a crawled page's would be.
 * Its links go into the queue, so the rest of the site is followed next cycle
 * without anyone having to pin it.
 *
 * Not held back by the per-site pause. One request a person asked for is not
 * the burst the pause exists to prevent, and making them wait to be told what
 * is on a page would only be irritating.
 */
export async function crawlUrlNow(raw: string): Promise<PageReport> {
  const nothing = { events: [] as CrawledEvent[], links: 0, feeds: [] as string[] };
  const url = normalizeUrl(raw.trim());
  if (!url) return { url: raw, ok: false, message: 'That is not a web address.', ...nothing };
  const social = config.social ? socialKind(url) : null;
  if (social) return readSocialNow(url, social);
  // Facebook shows its searches only to someone signed in, which the crawler
  // never is. The Facebook source in Settings is, with a cookie.
  if (/^https?:\/\/([a-z]+\.)?facebook\.com\//i.test(url)) {
    return {
      url,
      ok: false,
      message:
        'The crawler reads Facebook Pages and event pages only. For a Facebook search, add the search words under Facebook in Settings, which reads them signed in.',
      ...nothing,
    };
  }
  store.offer(url, 0, store.PINNED_SCORE);

  try {
    if (!(await permitted(url))) {
      store.markFailed(url, 'robots.txt', true);
      return {
        url,
        ok: false,
        message: "That site's robots.txt asks crawlers not to read this page, so it has not been read.",
        ...nothing,
      };
    }
  } catch (err) {
    return { url, ok: false, message: (err as Error).message, ...nothing };
  }

  store.touchHost(siteOf(url));
  let page;
  try {
    page = await fetchPage(url);
  } catch (err) {
    store.markFailed(url, (err as Error).message, err instanceof BlockedError);
    return { url, ok: false, message: `Could not read it: ${(err as Error).message}`, ...nothing };
  }

  const events = await extractPageEvents(page.html, page.url);
  let fresh = 0;
  for (const event of events) if (store.keep(event)) fresh++;
  const feeds = feedsFrom(page.html, page.url);
  for (const feed of feeds) store.rememberFeed(feed, page.url);
  if (config.social) for (const link of socialLinksFrom(page.html, page.url)) store.offerSocial(link, page.url);
  const links = crawlableLinks(page.html, page.url, config.maxPagesPerSite).filter((l) => !isSkippedHost(l.url));
  for (const link of links) store.offer(link.url, 1, link.score);
  for (const next of nextPageLinks(page.html, page.url)) store.offer(next, 1, 9);
  if (events.length > 0) for (const related of relatedSiteLinks(page.html, page.url)) store.offer(related, 1, 7);
  await queueSiteSitemaps(siteOf(page.url), page.url, []);
  store.markDone(url, events.length, '', fresh);

  return {
    url,
    finalUrl: page.url === url ? undefined : page.url,
    ok: true,
    message:
      events.length > 0
        ? `Found ${events.length} event${events.length === 1 ? '' : 's'}.`
        : 'No structured event data on this page itself.',
    events,
    links: links.length,
    feeds,
    reads: store.readsOf(url),
  };
}

/** "Read a page now" for an Instagram or Facebook link: see readSocial. */
async function readSocialNow(url: string, link: SocialLink): Promise<PageReport> {
  const nothing = { events: [] as CrawledEvent[], links: 0, feeds: [] as string[] };
  store.offerSocial(link, url);
  if (link.kind === 'facebook-event') {
    return {
      url: link.url,
      ok: true,
      message: 'A Facebook event. The app reads it with its Facebook reader on its next refresh.',
      ...nothing,
    };
  }
  try {
    const got = await readSocial(link);
    store.markDone(link.url, got.events.length || got.posts, got.note, got.fresh);
    if (link.kind === 'facebook-page') {
      return {
        url: link.url,
        ok: true,
        message: got.posts
          ? `A Facebook Page: ${got.posts} event link${got.posts === 1 ? '' : 's'} noted for the app to read.`
          : 'A Facebook Page. Logged out, Facebook shows no list of its events, so none were found.',
        ...nothing,
        reads: store.readsOf(link.url),
      };
    }
    if (link.kind === 'instagram-profile') {
      return {
        url: link.url,
        ok: true,
        message: `An Instagram profile: ${got.posts} recent post${got.posts === 1 ? '' : 's'} queued for the next cycle.`,
        ...nothing,
        links: got.posts,
        reads: store.readsOf(link.url),
      };
    }
    return {
      url: link.url,
      ok: true,
      message: got.events.length
        ? 'Found an event in the caption.'
        : 'Read the post, but its caption names no date on or after the day it was posted.',
      ...nothing,
      events: got.events,
      reads: store.readsOf(link.url),
    };
  } catch (err) {
    store.markFailed(link.url, (err as Error).message);
    return { url: link.url, ok: false, message: `Could not read it: ${(err as Error).message}`, ...nothing };
  }
}

/** What peekPost hands back: the event if the caption dates it, and the post either way. */
export interface PostPeek {
  ok: boolean;
  message: string;
  events: CrawledEvent[];
  post?: { title: string; caption: string; imageUrl: string; url: string; author: string; postedAt: string | null };
}

/**
 * An Instagram post read for event-scout's "Add from a link", and nothing more.
 *
 * Unlike "Read a page now", nothing is kept and nothing is queued: the person
 * adding it is about to check it by hand, and the app stores what they save.
 * The caption comes back even when it names no date, because the form can take
 * the date from them. Here rather than in the app because this is where
 * Instagram is read with a browser's headers.
 */
export async function peekPost(raw: string): Promise<PostPeek> {
  if (!config.social) return { ok: false, message: 'Reading Instagram is switched off here (CRAWLER_SOCIAL).', events: [] };
  const url = normalizeUrl(raw.trim());
  const link = url ? socialKind(url) : null;
  if (link?.kind !== 'instagram-post') return { ok: false, message: 'Only an Instagram post can be read this way.', events: [] };
  try {
    const page = await fetchPage(link.url, { browser: true });
    const post = instagramPost(page.html, link.id);
    if (!post) return { ok: false, message: 'No caption on the page; Instagram may be asking for a login.', events: [] };
    const event = eventFromPost(post, new Date());
    return {
      ok: true,
      message: event ? 'Found a date in the caption.' : 'Read the caption, but it names no upcoming date.',
      events: event ? [event] : [],
      post: {
        title: titleOf(post),
        caption: post.caption,
        imageUrl: post.imageUrl ?? '',
        url: post.url,
        author: post.author,
        postedAt: post.postedAt?.toISOString() ?? null,
      },
    };
  } catch (err) {
    return { ok: false, message: `Could not read it: ${(err as Error).message}`, events: [] };
  }
}
