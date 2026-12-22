import { test } from 'node:test';
import assert from 'node:assert/strict';

import { EVENT_TOPICS } from '../../src/events/sources/topics.js';
import { compileTerm, indexText, indexTexts, mentionsIn } from '../../src/events/textMatch.js';

/** The regex implementation the compiled matcher replaced. */
function referenceMentions(haystack: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(haystack);
}

test('compiled phrase matching keeps whole-word and punctuation semantics', () => {
  const phrases = new Set<string>([
    "show 'n' shine",
    'r&b',
    'ac/dc',
    'v8',
    '4x4',
    'cars and coffee',
    'off-road',
  ]);
  for (const topic of EVENT_TOPICS) {
    for (const phrase of topic.terms) phrases.add(phrase);
    for (const phrase of topic.hints ?? []) phrases.add(phrase);
  }

  const haystacks = [
    '',
    'car',
    'CAR SHOW',
    'Bathurst art gallery',
    'party weekend',
    'car_show',
    'car-show',
    "Annual Show 'n' Shine",
    'SHOW N SHINE',
    'R&B night',
    'r&b',
    'AC/DC tribute',
    'ac/dc',
    'V8 SUPERCARS',
    'v8supercars',
    '4x4 meet',
    '4wd meet',
    'off-road racing',
    'offroad racing',
    'Bathurst 1000',
    'bathurst1000',
    'Sydney Opera House',
    'Towac Park Racecourse',
    'café art show',
    'art_show',
    'xartx',
  ];

  for (const phrase of phrases) {
    const compiled = compileTerm(phrase);
    for (const haystack of haystacks) {
      assert.equal(
        mentionsIn(indexText(haystack), compiled),
        referenceMentions(haystack, phrase),
        `${JSON.stringify(phrase)} in ${JSON.stringify(haystack)}`,
      );
    }
  }
});

test('shared body/head indexing matches separate indexes, including a slice cutting a word', () => {
  const cases: Array<[string, string]> = [
    ['Car show', 'Car show and shine at the Bathurst circuit'],
    ['Art', `${'x'.repeat(1497)}gallery`.slice(0, 1500)],
    ['', 'anything'],
    ['Party', 'Party'.repeat(1)],
  ];
  for (const [head, body] of cases) {
    const indexes = indexTexts(head, body);
    for (const term of ['car', 'show', 'and', 'shine', 'art', 'gallery', 'gal', 'party', 'bathurst']) {
      const compiled = compileTerm(term);
      assert.equal(
        mentionsIn(indexes.head, compiled),
        referenceMentions(head, term),
        `head ${JSON.stringify(head)} term ${term}`,
      );
      assert.equal(
        mentionsIn(indexes.body, compiled),
        referenceMentions(body, term),
        `body ${JSON.stringify(body.slice(0, 40))} term ${term}`,
      );
    }
  }
});
