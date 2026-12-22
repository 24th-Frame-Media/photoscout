/**
 * Ready-made search topics.
 *
 * Writing good queries by hand is the fiddly part of getting anything out of
 * the search and Facebook sources, and the terms that work are not obvious —
 * "car meet" and "cruise night" surface completely different listings, and a
 * country town's calendar is mostly shows, campdrafts and rodeos that no
 * generic "events near me" query ever returns. Picking a topic expands to the
 * whole set. Custom terms still work exactly as before and are simply appended.
 */

import { isAnimalRaceMeetingText } from '../animalRacing.js';
import { anyMentionText, compileTerm, compileTermSet, indexText, indexTexts, keyTokenOf, mentionsIn, tokensIn, type CompiledTerm, type TextIndex } from '../textMatch.js';

export interface EventTopic {
  key: string;
  label: string;
  /** Plain name, used as the event's category. The label keeps the emoji. */
  category: string;
  /** Short phrases, combined with the area name by each adapter. */
  terms: string[];
  /**
   * Extra words that identify the topic in an event's own title or blurb but
   * make poor search queries — "v8" finds nothing useful on its own, yet an
   * event with it in the title is unmistakably motorsport.
   */
  hints?: string[];
}

export const EVENT_TOPICS: EventTopic[] = [
  {
    key: 'motorsport',
    category: 'Motorsport',
    hints: [
      'v8', 'supercars', 'sprint', 'supersprint', 'circuit', 'circuit racing', 'grand prix', 'raceway', 'motorsport park', 'smsp', 'track night',
      'go kart', 'karting', 'superkart', 'burnout', 'skid pan', 'drag racing', 'dragway', 'drag strip', 'roll racing',
      'speedway', 'sprintcar', 'dirt track', 'rally', 'tarmac rally', 'gravel rally', 'rallysprint', 'rallycross',
      'time attack', 'superlap', 'test and tune', 'happy laps', 'drift', 'drifting', 'drift practice', 'matsuri',
      'superbike', 'motocross', 'supercross', 'enduro', 'endurocross', 'supermoto', 'flat track',
      'khanacross', 'autocross', 'gymkhana', 'rock crawling', 'off-road racing', 'tractor pull', 'bathurst 1000',
    ],
    label: '🏁 Motorsport',
    terms: [
      'motorsport', 'race meeting', 'track day', 'drift day', 'hillclimb', 'motorkhana',
      'rally', 'time attack', 'drag racing', 'speedway', 'motocross', 'karting',
    ],
  },
  {
    key: 'cars',
    category: 'Cars & bikes',
    hints: [
      'classic car', 'hot rod', 'rat rod', 'street machine', 'muscle car', 'jdm', '4x4', '4wd', 'overlander',
      'motorbike', 'motorcycle', 'cafe racer', 'dirt bike', 'adventure bike', 'ute muster', 'auto', 'v-twin',
      'harley', 'cars and coffee', 'bikes and coffee', 'cruise', 'cruise-in', 'car club', 'holden', 'falcon', 'mustang',
      'car and bike show', 'car & bike show', 'bike show', 'car show', 'truck show', 'ute show', 'concours',
      "show 'n' shine", 'show & shine', 'car meet', 'bike meet', 'car rally', 'poker run', 'toy run',
    ],
    label: '🚗 Cars & bikes',
    terms: ['car show', 'car meet', 'cars and coffee', 'cruise night', 'swap meet', 'motorcycle rally', 'bike run', 'show and shine', '4x4 meet'],
  },
  {
    key: 'music',
    category: 'Live music',
    hints: [
      'band', 'dj', 'acoustic', 'orchestra', 'choir', 'tribute', 'jazz', 'blues', 'rock', 'singer',
      // Tour patterns
      'tour', 'on tour', 'touring', 'world tour', 'australian tour', 'national tour', 'album tour',
      // Performance terms
      'live in concert', 'live on stage', 'live performance', 'tribute show', 'tribute band', 'cover band',
      'covers', 'soundtrack', 'album launch', 'ep launch', 'headline show', 'headlining',
      // Instruments
      'guitar', 'bass', 'drums', 'piano', 'keys', 'synthesizer', 'vocalist', 'vocals',
      // Classical / choral
      'symphony', 'philharmonic', 'quartet', 'ensemble', 'recital', 'opera', 'aria', 'choral',
      // Genres
      'metal', 'heavy metal', 'punk', 'pop', 'indie', 'folk', 'hip hop', 'rap', 'r&b', 'soul',
      'funk', 'electronic', 'techno', 'edm', 'house music', 'disco', 'reggae', 'ska', 'bluegrass', 'country music',
      // Iconic touring acts / bands
      'pink floyd', 'led zeppelin', 'beatles', 'queen', 'fleetwood mac', 'ac/dc', 'elton john', 'david bowie', 'inxs', 'coldplay', 'metallica',
    ],
    label: '🎸 Live music',
    terms: ['live music', 'gig', 'concert', 'music festival', 'open mic'],
  },
  {
    key: 'nightlife',
    category: 'Nightlife',
    hints: [
      'bar', 'nightclub', 'karaoke', 'bingo', 'quiz night',
      'rave', 'dj set', 'silent disco', 'club night', 'cocktails', 'karaoke night',
    ],
    label: '🎉 Parties & nightlife',
    terms: ['party', 'club night', 'dance party', 'trivia night'],
  },
  {
    key: 'festivals',
    category: 'Festivals',
    hints: ['fete', 'fair', 'street party', 'expo'],
    label: '🎪 Festivals',
    terms: ['festival', 'street festival', 'carnival', 'parade'],
  },
  {
    key: 'markets',
    category: 'Markets',
    hints: ['market', 'garage sale', 'boot sale', 'stalls'],
    label: '🧺 Markets & fairs',
    terms: ['markets', 'farmers market', 'craft fair', 'car boot sale'],
  },
  {
    key: 'country',
    category: 'Country & agricultural',
    hints: ['show society', 'ag show', 'livestock', 'equestrian', 'horse', 'cattle', 'sheep', 'ploughing', 'woodchop'],
    label: '🐎 Country & agricultural',
    terms: ['agricultural show', 'rodeo', 'campdraft', 'field days', 'sheep dog trials'],
  },
  {
    key: 'sport',
    category: 'Sport',
    hints: ['football', 'rugby', 'cricket', 'netball', 'soccer', 'golf', 'marathon', 'triathlon', 'league', 'bowls', 'tennis', 'boxing', 'racing club', 'harness racing', 'races', 'basketball', 'hockey', 'swimming'],
    label: '⚽ Sport',
    terms: ['sports match', 'race day', 'fun run', 'cycling race'],
  },
  {
    key: 'arts',
    category: 'Arts & culture',
    hints: [
      'art', 'museum', 'play', 'musical', 'workshop', 'poetry', 'film', 'cinema', 'drawing', 'craft',
      'comedy', 'stand up', 'comedian', 'theatre', 'theater', 'ballet', 'stage play', 'broadway', 'cabaret', 'magic show', 'circus',
    ],
    label: '🎨 Arts & culture',
    terms: ['exhibition', 'gallery opening', 'theatre', 'comedy night'],
  },
  {
    key: 'food',
    category: 'Food & drink',
    hints: ['degustation', 'tasting', 'winery', 'brewery', 'distillery', 'high tea', 'dinner', 'bbq'],
    label: '🍷 Food & drink',
    terms: ['food festival', 'wine festival', 'brewery event', 'long lunch'],
  },
  {
    key: 'community',
    category: 'Community',
    hints: ['charity', 'volunteer', 'council', 'library', 'church', 'club meeting', 'agm', 'blood drive'],
    label: '🤝 Community',
    terms: ['community event', 'fundraiser', 'open day', 'working bee'],
  },
  {
    key: 'heritage',
    category: 'Heritage & machinery',
    hints: ['steam', 'vintage', 'heritage', 'railway', 'locomotive', 'aviation', 'aircraft', 'tractor'],
    label: '🚂 Heritage & machinery',
    terms: ['heritage railway', 'vintage machinery', 'steam rally', 'air show', 'museum open day'],
  },
  {
    key: 'seasonal',
    category: 'Seasonal',
    hints: ['halloween', 'easter', 'anzac', 'carols', 'nye', 'boxing day'],
    label: '🎆 Seasonal & fireworks',
    terms: ['fireworks', 'new years eve', 'australia day', 'christmas carols', 'anzac day'],
  },
];

const BY_KEY = new Map(EVENT_TOPICS.map((t) => [t.key, t]));

/**
 * Expand selected topics into search phrases for a place.
 *
 * `format` differs per adapter because the engines want different shapes: a web
 * search reads best as natural language ("car show in Bathurst"), while
 * Facebook's own search does better with the bare pairing.
 */
export function expandTopics(
  keys: string[] | undefined, place: string, format: (term: string, place: string) => string
): string[] {
  if (!keys?.length || !place.trim()) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    for (const term of BY_KEY.get(key)?.terms ?? []) {
      const query = format(term, place.trim());
      if (seen.has(query)) continue;
      seen.add(query);
      out.push(query);
    }
  }
  return out;
}

/** The topics to search `place` for: its own when it has any, else the global ones. */
export function topicsFor(
  settings: { eventTopics?: string[]; areaTopics?: Record<string, string[]> }, place: string
): string[] {
  const own = settings.areaTopics?.[place.trim().toLowerCase()];
  return own?.length ? own : settings.eventTopics ?? [];
}

export const webQuery = (term: string, place: string): string => `${term} in ${place}`;
export const fbQuery = (term: string, place: string): string => `${place} ${term}`;

/**
 * Take a bounded slice of the queries, moving the window each hour.
 *
 * Thirteen topics expand to sixty-odd phrases, and firing all of them at a
 * search engine every refresh is both slow and a good way to get rate-limited.
 * Truncating would mean the tail never ran at all, so the window rotates
 * instead: every phrase comes up over a few refreshes, and any one refresh stays
 * cheap. Derived from the clock rather than stored, since refreshes are hourly
 * anyway and two in a row should not repeat the same slice.
 */
export function rotateQueries(queries: string[], limit: number, now = Date.now()): string[] {
  if (queries.length <= limit) return queries;
  const offset = (Math.floor(now / 3_600_000) * limit) % queries.length;
  return [...queries.slice(offset), ...queries.slice(0, offset)].slice(0, limit);
}

/** The catch-all, for anything the classifier cannot place. */
export const GENERAL_CATEGORY = 'Event';

export const ALL_CATEGORIES = [...EVENT_TOPICS.map((t) => t.category), GENERAL_CATEGORY];

/**
 * Category names a source handed us that carry no information.
 *
 * Facebook labels every listing "Facebook", and several sources say "Event",
 * which is what everything already is. Treating those as real categories left
 * 132 of 138 events filed under "Event" and made the filter useless.
 */
const USELESS = new Set(['event', 'events', 'other', 'general', 'misc', 'facebook', 'eventbrite', 'ticketmaster', 'seatgeek', 'websearch', 'ical', '']);

const VENUE_PERFORMANCE_REGEX = /\b(entertainment centre|theatre|theater|concert hall|opera house|auditorium|amphitheatre)\b/i;
const VENUE_MOTORSPORT_REGEX = /\b(circuit|raceway|speedway|dragway|motorsport park)\b/i;

// 'race', 'racing' and 'drive' used to be here, but they anchor on any
// running race or "Adventure Race" too, dragging non-automotive events
// through this gate. Car-specific terms only.
const AUTO_ANCHORS = [
  'car', 'cars', 'bike', 'bikes', 'motorcycle', 'motorbike', 'vehicle', 'auto',
  'ute', 'harley', 'truck', '4x4', '4wd', 'off-road', 'offroad', 'hot rod', 'muscle car', 'jdm', 'cruiz',
  'raceway', 'speedway', 'motorsport', 'kart', 'karting', 'drift', 'drifting', 'matsuri',
  'rally', 'rallysprint', 'targa', 'hillclimb', 'motorkhana', 'khanacross', 'autocross', 'gymkhana',
  'time attack', 'supersprint', 'track day', 'track night', 'smsp', 'roll racing', 'motocross', 'enduro', 'supermoto', 'sprintcar',
  'circuit', 'dragway', 'drag strip', 'skid pan', 'burnout', 'bathurst 1000',
  'show and shine', "show 'n' shine", 'show & shine', 'cars and coffee', 'swap meet',
];
const AUTO_ANCHOR_MATCHERS = compileTermSet(AUTO_ANCHORS);

function hasAutomotiveAnchorText(text: string): boolean {
  return anyMentionText(text, AUTO_ANCHOR_MATCHERS) || VENUE_MOTORSPORT_REGEX.test(text);
}

function phraseWeight(phrase: string): { title: number; body: number } {
  const words = phrase.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 3) {
    return { title: 25, body: 5 };
  }
  if (words.length === 2) {
    return { title: 16, body: 3 };
  }
  if (phrase.trim().length >= 4) {
    return { title: 8, body: 1 };
  }
  return { title: 4, body: 1 };
}

const stripS = (s: string): string => s.replace(/s$/, '');

interface CompiledTopicTerm {
  lower: string;
  lowerNoS: string;
  matcher: CompiledTerm;
  index: TextIndex;
}

interface CompiledPhrase {
  matcher: CompiledTerm;
  title: number;
  body: number;
}

interface CompiledTopic {
  category: string;
  categoryMatcher: CompiledTerm;
  categoryLower: string;
  categoryLowerNoS: string;
  cleanLabel: string;
  cleanLabelNoS: string;
  labelIndex: TextIndex;
  phrases: CompiledPhrase[];
  terms: CompiledTopicTerm[];
}

const COMPILED_TOPICS: CompiledTopic[] = EVENT_TOPICS.map((topic) => {
  const cleanLabel = topic.label.replace(/^[^\w\s]+/, '').trim().toLowerCase();
  const categoryLower = topic.category.toLowerCase();
  const phrases = [...new Set([...topic.terms, ...(topic.hints ?? [])])].map((phrase) => {
    const weight = phraseWeight(phrase);
    return { matcher: compileTerm(phrase), title: weight.title, body: weight.body };
  });
  const terms = topic.terms.map((term) => {
    const lower = term.toLowerCase();
    return {
      lower,
      lowerNoS: stripS(lower),
      matcher: compileTerm(term),
      index: indexText(term),
    };
  });
  return {
    category: topic.category,
    categoryMatcher: compileTerm(topic.category),
    categoryLower,
    categoryLowerNoS: stripS(categoryLower),
    cleanLabel,
    cleanLabelNoS: stripS(cleanLabel),
    labelIndex: indexText(topic.label),
    phrases,
    terms,
  };
});

interface SingleTopicPhrase {
  topic: number;
  title: number;
  body: number;
}

interface MultiTopicPhrase {
  topic: number;
  matcher: CompiledTerm;
  title: number;
  body: number;
  seen: number;
}

/**
 * Phrase index over every topic: single-word phrases are looked up by the
 * haystack's tokens directly, and multi-word phrases only when one of their
 * required words is present.
 */
const SINGLE_TOPIC_PHRASES = new Map<string, SingleTopicPhrase[]>();
const MULTI_TOPIC_PHRASES_BY_TOKEN = new Map<string, MultiTopicPhrase[]>();
const MULTI_TOPIC_PHRASES_NO_TOKEN: MultiTopicPhrase[] = [];
let multiPhraseGeneration = 0;

for (let topicIndex = 0; topicIndex < COMPILED_TOPICS.length; topicIndex++) {
  for (const phrase of COMPILED_TOPICS[topicIndex].phrases) {
    if (phrase.matcher.single) {
      const entry: SingleTopicPhrase = { topic: topicIndex, title: phrase.title, body: phrase.body };
      const list = SINGLE_TOPIC_PHRASES.get(phrase.matcher.phrase);
      if (list) list.push(entry);
      else SINGLE_TOPIC_PHRASES.set(phrase.matcher.phrase, [entry]);
      continue;
    }
    const entry: MultiTopicPhrase = {
      topic: topicIndex,
      matcher: phrase.matcher,
      title: phrase.title,
      body: phrase.body,
      seen: 0,
    };
    const key = keyTokenOf(phrase.matcher);
    if (key === null) {
      MULTI_TOPIC_PHRASES_NO_TOKEN.push(entry);
      continue;
    }
    const list = MULTI_TOPIC_PHRASES_BY_TOKEN.get(key);
    if (list) list.push(entry);
    else MULTI_TOPIC_PHRASES_BY_TOKEN.set(key, [entry]);
  }
}

interface SourceCategoryContext {
  normCat: string;
  normCatNoS: string;
  matcher: CompiledTerm;
  index: TextIndex;
}

const SOURCE_MATCH_CACHE_LIMIT = 256;
const sourceMatchCache = new Map<string, boolean[]>();

function sourceCategoryContext(suppliedLower: string): SourceCategoryContext {
  return {
    normCat: suppliedLower,
    normCatNoS: stripS(suppliedLower),
    matcher: compileTerm(suppliedLower),
    index: indexText(suppliedLower),
  };
}

function topicMatchesSourceCategory(topic: CompiledTopic, source: SourceCategoryContext): boolean {
  const { normCat } = source;
  if (!normCat) return false;

  if (normCat === topic.categoryLower || normCat === topic.cleanLabel) return true;

  if (source.normCatNoS === topic.categoryLowerNoS || source.normCatNoS === topic.cleanLabelNoS) return true;

  if (mentionsIn(topic.labelIndex, source.matcher) || mentionsIn(source.index, topic.categoryMatcher)) return true;

  for (const term of topic.terms) {
    if (
      normCat === term.lower ||
      source.normCatNoS === term.lowerNoS ||
      mentionsIn(source.index, term.matcher) ||
      mentionsIn(term.index, source.matcher)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Source categories repeat across every row, so resolve each against the
 * topics once and remember the per-topic verdicts.
 */
function sourceCategoryMatches(suppliedLower: string): boolean[] {
  const cached = sourceMatchCache.get(suppliedLower);
  if (cached) return cached;
  const source = sourceCategoryContext(suppliedLower);
  const matches = COMPILED_TOPICS.map((topic) => topicMatchesSourceCategory(topic, source));
  if (sourceMatchCache.size >= SOURCE_MATCH_CACHE_LIMIT) {
    const oldest = sourceMatchCache.keys().next().value;
    if (oldest !== undefined) sourceMatchCache.delete(oldest);
  }
  sourceMatchCache.set(suppliedLower, matches);
  return matches;
}

/**
 * Work out what kind of event this is, from what it says about itself.
 *
 * Specificity weighting favours multi-word phrases over single words, and
 * title matches over body matches. Contextual clues like venue types and
 * source categories provide priors, while automotive categories require an
 * explicit automotive anchor to prevent false positives.
 */
export function classifyEvent(
  title: string,
  description = '',
  sourceCategory = '',
  venueName = ''
): string {
  const base = `${title} ${description}`;
  const fullText = `${base} ${venueName}`;
  const { head: headIndex, body: bodyIndex } = indexTexts(title, base.slice(0, 1500));

  const supplied = sourceCategory.trim();
  const suppliedLower = supplied.toLowerCase();
  const validSourceCat = supplied !== '' && !USELESS.has(suppliedLower);

  // A horse, harness or greyhound meeting is Sport before any scoring runs.
  // "Race", "race day" and "racing" are motorsport hints too, and a saddle
  // race was landing in Seasonal off "Anzac Day" and in Motorsport off "race".
  if (isAnimalRaceMeetingText(fullText)) return 'Sport';

  let best: { category: string; score: number } | null = null;
  const sourceMatches = validSourceCat ? sourceCategoryMatches(suppliedLower) : null;
  const venuePerformance = venueName ? VENUE_PERFORMANCE_REGEX.test(venueName) : false;
  const venueMotorsport = venueName ? VENUE_MOTORSPORT_REGEX.test(venueName) : false;
  const automotiveAnchor = hasAutomotiveAnchorText(fullText);

  const scores = new Array<number>(COMPILED_TOPICS.length).fill(0);
  const headTokens = tokensIn(headIndex);
  const bodyTokens = tokensIn(bodyIndex);

  for (const token of headTokens) {
    const entries = SINGLE_TOPIC_PHRASES.get(token);
    if (!entries) continue;
    for (const entry of entries) scores[entry.topic] += entry.title;
  }
  for (const token of bodyTokens) {
    if (headTokens.has(token)) continue;
    const entries = SINGLE_TOPIC_PHRASES.get(token);
    if (!entries) continue;
    for (const entry of entries) scores[entry.topic] += entry.body;
  }

  const generation = ++multiPhraseGeneration;
  for (const token of headTokens) {
    const entries = MULTI_TOPIC_PHRASES_BY_TOKEN.get(token);
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.seen === generation) continue;
      entry.seen = generation;
      if (mentionsIn(headIndex, entry.matcher)) scores[entry.topic] += entry.title;
      else if (mentionsIn(bodyIndex, entry.matcher)) scores[entry.topic] += entry.body;
    }
  }
  for (const token of bodyTokens) {
    const entries = MULTI_TOPIC_PHRASES_BY_TOKEN.get(token);
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.seen === generation) continue;
      entry.seen = generation;
      if (mentionsIn(headIndex, entry.matcher)) scores[entry.topic] += entry.title;
      else if (mentionsIn(bodyIndex, entry.matcher)) scores[entry.topic] += entry.body;
    }
  }
  for (const entry of MULTI_TOPIC_PHRASES_NO_TOKEN) {
    if (mentionsIn(headIndex, entry.matcher)) scores[entry.topic] += entry.title;
    else if (mentionsIn(bodyIndex, entry.matcher)) scores[entry.topic] += entry.body;
  }

  for (let topicIndex = 0; topicIndex < COMPILED_TOPICS.length; topicIndex++) {
    const topic = COMPILED_TOPICS[topicIndex];
    let score = scores[topicIndex];

    // Venue Context Prior
    if (venuePerformance && (topic.category === 'Live music' || topic.category === 'Arts & culture')) {
      score += 6;
    }
    if (venueMotorsport && (topic.category === 'Motorsport' || topic.category === 'Cars & bikes')) {
      score += 12;
    }

    // Source Category Boost
    if (sourceMatches && sourceMatches[topicIndex]) {
      score += 12;
    }

    // Automotive Anchor Requirement:
    // For Cars & bikes and Motorsport, do NOT assign the category unless the text has at least one automotive anchor
    if (
      (topic.category === 'Cars & bikes' || topic.category === 'Motorsport') &&
      !automotiveAnchor
    ) {
      score = 0;
    }

    if (score > 0 && (!best || score > best.score)) {
      best = { category: topic.category, score };
    }
  }

  if (best) return best.category;

  if (validSourceCat) {
    if (
      (suppliedLower === 'cars & bikes' || suppliedLower === 'motorsport') &&
      !automotiveAnchor
    ) {
      return GENERAL_CATEGORY;
    }
    return supplied;
  }

  return GENERAL_CATEGORY;
}
