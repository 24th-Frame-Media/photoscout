/**
 * The event category tree, as data.
 *
 * Adding a category or a second level is one object below — no branching code,
 * no regex to edit in two places. Matching is a whole-word/phrase search, so
 * "art" does not fire on "Bathurst" and "race" does not fire on "embrace".
 *
 * Order matters within a main category: the first subcategory whose term is
 * present wins, so put the specific ones before the generic ones.
 */

import { isAnimalRaceMeeting, isAnimalRaceMeetingIn } from './animalRacing.js';
import { compileTerms, indexText, mentionsIn, type CompiledTerm } from './textMatch.js';

interface SubcategoryDef {
  name: string;
  terms: string[];
}

interface MainCategoryDef {
  /** Kept for symmetry with the search topics; not used by the matcher. */
  label?: string;
  subcategories: SubcategoryDef[];
}

const TREE: Record<string, MainCategoryDef> = {
  Motorsport: {
    subcategories: [
      { name: 'Rally', terms: ['rally', 'rallysprint', 'tarmac rally', 'gravel rally', 'rallycross', 'autocross', 'khanacross'] },
      { name: 'Drift', terms: ['drift', 'drifting', 'drift practice', 'matsuri', 'skid pan'] },
      { name: 'Track day', terms: ['track day', 'track night', 'supersprint', 'sprint', 'happy laps', 'test and tune', 'time attack', 'superlap', 'hillclimb', 'motorkhana'] },
      { name: 'Speedway', terms: ['speedway', 'sprintcar', 'dirt track', 'flat track'] },
      { name: 'Drag racing', terms: ['drag racing', 'dragway', 'drag strip', 'burnout', 'roll racing'] },
      { name: 'Motocross', terms: ['motocross', 'supercross', 'enduro', 'endurocross', 'supermoto'] },
      { name: 'Karting', terms: ['karting', 'go kart', 'superkart'] },
      { name: 'Off-road', terms: ['off-road racing', 'off road racing', 'rock crawling', 'tractor pull', '4x4 racing'] },
      { name: 'Race', terms: ['race meeting', 'race day', 'race', 'races', 'racing', 'raceway', 'circuit racing', 'grand prix', 'supercars', 'v8', 'sprint race', 'motorsport'] },
    ],
  },
  'Cars & bikes': {
    subcategories: [
      { name: 'Swap meet', terms: ['swap meet', 'swapmeet', 'autojumble'] },
      { name: 'Show & shine', terms: ['show and shine', "show 'n' shine", 'show n shine', 'show & shine', 'concours', 'car show', 'bike show', 'truck show', 'ute show'] },
      { name: 'Auction', terms: ['auction'] },
      { name: 'Car meet', terms: ['cars and coffee', 'cars & coffee', 'bikes and coffee', 'bikes & coffee', 'car meet', 'bike meet', 'street meet', 'cruise night', 'cruise-in', 'poker run', 'toy run', 'car club', 'cruise'] },
      { name: '4x4 & off-road', terms: ['4x4', '4wd', 'overlander', 'off-road', 'off road'] },
      { name: 'Bikes', terms: ['motorcycle', 'motorbike', 'cafe racer', 'dirt bike', 'adventure bike', 'harley', 'v-twin'] },
    ],
  },
  'Live music': {
    subcategories: [
      { name: 'Festival', terms: ['festival', 'fest'] },
      { name: 'Open mic', terms: ['open mic', 'open-mic'] },
      { name: 'Concert', terms: ['carols', 'christmas concert', 'xmas concert', 'orchestra', 'symphony', 'philharmonic', 'quartet', 'ensemble', 'recital', 'opera', 'choir', 'choral', 'concert', 'live in concert', 'live on stage', 'stage', 'show'] },
      { name: 'DJ set', terms: ['dj', 'dj set', 'electronic', 'techno', 'edm', 'rave'] },
      { name: 'Gig', terms: ['gig', 'band', 'tribute', 'cover band', 'album launch', 'ep launch', 'live music', 'world tour', 'national tour', 'australian tour', 'album tour', 'country night'] },
    ],
  },
  'Arts & culture': {
    subcategories: [
      { name: 'Exhibition', terms: ['exhibition', 'gallery', 'museum', 'retrospective', 'installation'] },
      { name: 'Theatre', terms: ['theatre', 'theater', 'stage play', 'musical', 'ballet', 'opera', 'cabaret', 'circus'] },
      { name: 'Comedy', terms: ['comedy', 'stand-up', 'stand up', 'comedian'] },
      { name: 'Film', terms: ['film', 'cinema', 'screening', 'movie'] },
      { name: 'Workshop', terms: ['workshop', 'class', 'drawing', 'sketch', 'painting', 'craft', 'ceramic', 'mosaic'] },
      { name: 'Literature', terms: ['poetry', 'poet', 'author', 'book', 'writing', 'literature', 'storytelling'] },
    ],
  },
  Festivals: {
    subcategories: [
      { name: 'Music', terms: ['music festival', 'band', 'concert', 'live music'] },
      { name: 'Food & drink', terms: ['food', 'wine', 'beer', 'brew', 'taste', 'culinary'] },
      { name: 'Arts & culture', terms: ['art', 'craft', 'film', 'culture', 'heritage'] },
      { name: 'Community', terms: ['community', 'family', 'street', 'village', 'school'] },
    ],
  },
  Markets: {
    subcategories: [
      { name: 'Farmers market', terms: ['farmers market', 'farmers market', 'produce market', 'growers market'] },
      { name: 'Craft market', terms: ['craft market', 'artisan market', 'makers market', 'handmade'] },
      { name: 'Swap meet', terms: ['swap meet', 'car boot', 'boot sale', 'garage sale'] },
      { name: 'Night market', terms: ['night market', 'twilight market', 'evening market'] },
    ],
  },
  Community: {
    subcategories: [
      { name: 'Fundraiser', terms: ['fundraiser', 'fundraising', 'charity', 'appeal', 'donation'] },
      { name: 'Club meeting', terms: ['club meeting', 'agm', 'members meeting', 'society meeting'] },
      { name: 'Library', terms: ['storytime', 'story time', 'library', 'reading'] },
      { name: 'Family', terms: ['family', 'kids', 'children', 'playgroup', 'picnic'] },
      { name: 'School', terms: ['school', 'student', 'university', 'tafe', 'education'] },
      { name: 'Faith', terms: ['church', 'service', 'carols', 'faith', 'prayer'] },
      { name: 'Community event', terms: ['parkrun', 'fun run', 'walk', 'march'] },
    ],
  },
  'Food & drink': {
    subcategories: [
      { name: 'Festival', terms: ['festival', 'feast', 'street food'] },
      { name: 'Class', terms: ['class', 'workshop', 'cooking', 'bake', 'masterclass'] },
      { name: 'Long lunch', terms: ['long lunch', 'dinner', 'degustation', 'banquet'] },
      { name: 'Tasting', terms: ['tasting', 'winery', 'brewery', 'distillery', 'cellar door'] },
    ],
  },
  Sport: {
    subcategories: [
      { name: 'Football', terms: ['football', 'soccer', 'afl'] },
      { name: 'Rugby', terms: ['rugby', 'league', 'union', 'sevens'] },
      { name: 'Match', terms: ['cricket', 'netball', 'basketball', 'hockey', 'lawn bowls', 'bowls club', 'tennis', 'golf'] },
      { name: 'Running', terms: ['parkrun', 'marathon', 'fun run', 'half marathon', 'triathlon', 'athletics', 'cross country'] },
      { name: 'Cycling', terms: ['cycling', 'bike race', 'criterium', 'mtb'] },
      { name: 'Racing', terms: ['horse racing', 'horse race', 'harness racing', 'harness', 'greyhound', 'greyhound racing', 'races', 'race day', 'raceday', 'race meeting', 'racing club', 'turf club', 'jockey club', 'jockey', 'saddle', 'saddle race', 'picnic race', 'picnic races', 'racecourse', 'thoroughbred', 'trots', 'trotting', 'pacing', 'tab meeting', 'tab race day', 'cup day', 'melbourne cup', 'maiden race', 'maiden plate', 'handicap race', 'furlong'] },
    ],
  },
  'Country & agricultural': {
    subcategories: [
      { name: 'Rodeo', terms: ['rodeo', 'bull ride', 'bucking', 'bronc'] },
      { name: 'Equestrian', terms: ['campdraft', 'draft', 'cutting', 'horse trials', 'equestrian', 'showjumping'] },
      { name: 'Field day', terms: ['field day', 'field days', 'farm walk', 'ploughing', 'harvest'] },
      { name: 'Agricultural show', terms: ['agricultural show', 'ag show', 'show society', 'livestock', 'sheep', 'cattle', 'woodchop'] },
    ],
  },
  'Heritage & machinery': {
    subcategories: [
      { name: 'Steam', terms: ['steam', 'steam train', 'steam engine', 'traction engine'] },
      { name: 'Vintage', terms: ['vintage', 'classic machinery', 'historic vehicle'] },
      { name: 'Rail', terms: ['railway', 'railway station', 'heritage rail', 'railway museum'] },
      { name: 'Aviation', terms: ['aviation', 'airshow', 'air show', 'aircraft', 'aeroplane'] },
      { name: 'Re-enactment', terms: ['re-enactment', 'reenactment', 'historical display', 'battle'] },
      { name: 'Machinery', terms: ['machinery', 'engine', 'tractor', 'stationary engine'] },
    ],
  },
  Nightlife: {
    subcategories: [
      { name: 'Club night', terms: ['club night', 'nightclub', 'rave', 'silent disco'] },
      { name: 'Trivia', terms: ['trivia', 'quiz'] },
      { name: 'Karaoke', terms: ['karaoke'] },
      { name: 'Party', terms: ['party', 'dance party', 'dj set', 'cocktails'] },
    ],
  },
  Seasonal: {
    subcategories: [
      { name: 'Christmas', terms: ['christmas', 'xmas', 'advent', 'carols'] },
      { name: 'Easter', terms: ['easter', 'good friday', 'egg hunt'] },
      { name: 'Halloween', terms: ['halloween', 'spooky', 'fright night'] },
      { name: 'Winter', terms: ['winter', 'snow', 'frost'] },
      { name: 'Summer', terms: ['summer', 'new year', 'nye'] },
    ],
  },
  // The catch-all still gets a useful second level: an unclassified listing
  // that says "workshop" or "walking tour" is more use with that on the card.
  Event: {
    subcategories: [
      { name: 'Workshop', terms: ['workshop', 'class', 'masterclass', 'craft', 'make a', 'make your', 'learn to'] },
      { name: 'Exhibition', terms: ['exhibition', 'gallery', 'museum', 'installation'] },
      { name: 'Tour', terms: ['walking tour', 'guided tour', 'tour', 'open day', 'open garden'] },
      { name: 'Talk', terms: ['talk', 'lecture', 'author', 'storytime', 'story time', 'panel'] },
      { name: 'Market', terms: ['farmers market', 'market', 'makers market'] },
      { name: 'Dining', terms: ['dinner', 'long lunch', 'high tea', 'degustation', 'feast'] },
      { name: 'Wellness', terms: ['yoga', 'wellness', 'meditation', 'sound bath'] },
      { name: 'Seasonal', terms: ['christmas', 'xmas', 'carols', 'easter', 'halloween', 'new year', 'nye'] },
      { name: 'Festival', terms: ['festival', 'fest', 'carnival', 'fete', 'fair'] },
      { name: 'Show', terms: ['show', 'display', 'expo', 'exhibition'] },
    ],
  },
};

/** Main category -> its second-level names, for admin lists and tests. */
export const CATEGORY_TREE: Record<string, string[]> = Object.fromEntries(
  Object.entries(TREE).map(([main, def]) => [main, def.subcategories.map((s) => s.name)])
);

interface CompiledSubcategory {
  name: string;
  terms: CompiledTerm[];
}

/** Terms compiled once, so a classifier pass never rebuilds a matcher per row. */
const COMPILED_TREE: Record<string, CompiledSubcategory[]> = Object.fromEntries(
  Object.entries(TREE).map(([main, def]) => [
    main,
    def.subcategories.map((sub) => ({ name: sub.name, terms: compileTerms(sub.terms) })),
  ])
);

/** The subcategory for one event, or '' when nothing more specific fits. */
export function classifySubcategory(category: string, title = '', description = '', venue = ''): string {
  const def = COMPILED_TREE[category];
  if (!def) return '';
  const index = indexText(`${title}\n${description}\n${venue}`);
  // "Race", "races" and "race day" are shared with horse, harness and greyhound
  // meetings. A motorsport-shaped main category with animal-racing wording and
  // no vehicle anchor gets no motorsport subcategory at all; refineCategory in
  // turn moves the event to Sport / Racing.
  if ((category === 'Motorsport' || category === 'Cars & bikes') && isAnimalRaceMeetingIn(index)) {
    return '';
  }
  for (const sub of def) {
    for (const term of sub.terms) {
      if (mentionsIn(index, term)) return sub.name;
    }
  }
  return '';
}

/** Every main category that has a second level. */
export function mainCategoriesWithSubcategories(): string[] {
  return Object.keys(TREE);
}

/**
 * Lift a catch-all event into a real main category when its second level says
 * what it is. "Event / Workshop" is an Arts & culture event; "Event / Market"
 * is a market. Only the catch-all is changed: a category a source or a person
 * chose is left alone.
 */
const SUB_TO_MAIN: Record<string, string> = {
  Exhibition: 'Arts & culture',
  Workshop: 'Arts & culture',
  Tour: 'Arts & culture',
  Talk: 'Arts & culture',
  Film: 'Arts & culture',
  Market: 'Markets',
  Dining: 'Food & drink',
  Festival: 'Festivals',
  Seasonal: 'Seasonal',
  Wellness: 'Community',
  Show: 'Arts & culture',
};

export function refineCategory(
  category: string,
  subcategory: string,
  title = '',
  description = '',
  venue = ''
): string {
  const text = `${title}\n${description}\n${venue}`;
  // A race meeting of horses, harness horses or greyhounds is Sport, whichever
  // source or model filed it under Motorsport. The venue matters: "Towac Park
  // Racecourse" names the animal kind even when the title only says "Race
  // Meeting". Motor racing keeps its category because it carries a car,
  // speedway, raceway or circuit anchor. See animalRacing.ts.
  if (isAnimalRaceMeeting(text)) return 'Sport';
  // A car or bike show is Cars & bikes, whatever a source called it. The
  // wording is specific enough not to catch the Royal Bathurst Show.
  if (/\b(car|bike|motorcycle|motorbike|truck|ute|4wd|4x4|hot rod|classic car)\b[^.\n]{0,50}\b(show|meet|display|concours)\b|\b(show ?(?:and|&|'n'|n) ?shine|cars (?:and|&) coffee|car meet|bike meet|street meet|swap meet)\b/i.test(text)) {
    return 'Cars & bikes';
  }
  if (category !== 'Event') return category;
  return SUB_TO_MAIN[subcategory] ?? category;
}
