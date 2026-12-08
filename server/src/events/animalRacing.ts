/**
 * Animal racing is Sport, never Motorsport.
 *
 * "Race", "races", "racing" and "race day" are shared by horse, harness and
 * greyhound meetings and by motor racing, so the keyword classifier and the
 * models kept filing the former under Motorsport. This module draws the line
 * with one deterministic test both paths use: a meeting is animal racing when
 * it names a horse/harness/greyhound marker and carries no automotive anchor.
 *
 * The anchor list is deliberately explicit. "Raceway" and "speedway" are
 * automotive, "racecourse" is not; a bare "race" proves nothing either way.
 */

/** Wording only used by horse, harness or greyhound racing. */
const ANIMAL_RACING_TERMS = [
  'saddle', 'saddle race', 'saddle races', 'saddle meeting', 'saddle club',
  'jockey', 'jockeys', 'jockey club', 'turf club', 'racing club',
  'racecourse', 'racecourses',
  'picnic race', 'picnic races', 'picnic meeting', 'picnic meetings', 'picnic cup',
  // Bare "race day" is shared with motor racing ("Race day at Mount Panorama").
  'raceday',
  'thoroughbred', 'thoroughbreds',
  'harness', 'harness racing', 'harness meeting',
  'trots', 'trotting', 'pacing', 'pacer', 'pacers',
  'greyhound', 'greyhounds', 'greyhound racing',
  'tab meeting', 'tab race day', 'tab raceday', 'tab cup', 'tabcorp',
  'cup day', 'melbourne cup',
  // "Maiden" and "handicap" also describe people, so they only count as phrases.
  'maiden race', 'maiden races', 'maiden meeting', 'maiden plate',
  'handicap race', 'handicap races', 'handicap meeting', 'furlong',
  'bookmaker', 'punter', 'horse race', 'horse races', 'horse racing',
];

/** Wording that only makes sense for motor vehicles or motor racing. */
const AUTOMOTIVE_ANCHORS = [
  'car', 'cars', 'motor', 'motors', 'motorcycle', 'motorcycles', 'motorbike', 'motorbikes',
  'bike', 'bikes', 'kart', 'karts', 'karting', 'go kart', 'go-kart', 'superkart', 'superkarts',
  'drift', 'drifting', 'drift day', 'speedway', 'raceway', 'dragway', 'drag strip',
  'drag racing', 'drag', 'circuit', 'circuit racing', 'motorsport', 'motorsport park',
  'rally', 'rallysprint', 'rallycross', 'v8', 'v8s', 'supercars', 'supercar',
  'sprintcar', 'sprintcars', 'hot rod', 'hot rods', '4x4', '4wd', 'truck', 'trucks',
  'ute', 'off-road', 'offroad', 'track day', 'track night', 'test and tune',
  'hillclimb', 'motorkhana', 'time attack', 'burnout', 'skid pan', 'traction engine',
  'bathurst 1000', 'motocross', 'enduro', 'touring cars', 'smsp',
];

/** Whole-word/phrase match, so "car" does not fire inside "racecourse". */
function mentions(haystack: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(haystack);
}

/** True when the text names a horse, harness or greyhound meeting. */
export function isAnimalRacing(text: string): boolean {
  return ANIMAL_RACING_TERMS.some((term) => mentions(text, term));
}

/** True when the text carries a motor-vehicle or motor-racing anchor. */
export function hasAutomotiveAnchor(text: string): boolean {
  return AUTOMOTIVE_ANCHORS.some((term) => mentions(text, term));
}

/**
 * The guard itself: an animal meeting with no automotive anchor.
 *
 * "Bathurst Gold Crown harness" and "Towac Park Racecourse picnic races" pass;
 * "Bathurst 1000 race day" and "Sydney Dragway race day" do not.
 */
export function isAnimalRaceMeeting(text: string): boolean {
  return isAnimalRacing(text) && !hasAutomotiveAnchor(text);
}
