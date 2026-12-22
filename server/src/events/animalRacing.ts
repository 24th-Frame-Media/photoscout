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

import { anyMentionIn, anyMentionText, compileTermSet, indexText, TextIndex } from './textMatch.js';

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

const ANIMAL_RACING_MATCHERS = compileTermSet(ANIMAL_RACING_TERMS);
const AUTOMOTIVE_ANCHOR_MATCHERS = compileTermSet(AUTOMOTIVE_ANCHORS);

/** True when the indexed text names a horse, harness or greyhound meeting. */
export function isAnimalRacingIn(index: TextIndex): boolean {
  return anyMentionIn(index, ANIMAL_RACING_MATCHERS);
}

/** True when the indexed text carries a motor-vehicle or motor-racing anchor. */
export function hasAutomotiveAnchorIn(index: TextIndex): boolean {
  return anyMentionIn(index, AUTOMOTIVE_ANCHOR_MATCHERS);
}

/** True when a raw text string names a horse, harness or greyhound meeting. */
export function isAnimalRacingText(text: string): boolean {
  return anyMentionText(text, ANIMAL_RACING_MATCHERS);
}

/** True when a raw text string carries a motor-vehicle or motor-racing anchor. */
export function hasAutomotiveAnchorText(text: string): boolean {
  return anyMentionText(text, AUTOMOTIVE_ANCHOR_MATCHERS);
}

/** True when the text names a horse, harness or greyhound meeting. */
export function isAnimalRacing(text: string): boolean {
  return isAnimalRacingIn(indexText(text));
}

/** True when the text carries a motor-vehicle or motor-racing anchor. */
export function hasAutomotiveAnchor(text: string): boolean {
  return hasAutomotiveAnchorIn(indexText(text));
}

/**
 * The guard itself: an animal meeting with no automotive anchor.
 *
 * "Bathurst Gold Crown harness" and "Towac Park Racecourse picnic races" pass;
 * "Bathurst 1000 race day" and "Sydney Dragway race day" do not.
 */
export function isAnimalRaceMeetingIn(index: TextIndex): boolean {
  return isAnimalRacingIn(index) && !hasAutomotiveAnchorIn(index);
}

export function isAnimalRaceMeetingText(text: string): boolean {
  return isAnimalRacingText(text) && !hasAutomotiveAnchorText(text);
}

export function isAnimalRaceMeeting(text: string): boolean {
  return isAnimalRaceMeetingText(text);
}
