/**
 * Translating PhotoScout's event enrichment jobs into System One decision
 * questions (`noul`, `choice`, `score`) and reading calibrated verdicts back.
 *
 * Three of the six enrichment jobs are pure decisions — yes/no vetting,
 * categorical classification, and ordinal photo-appeal scoring — which
 * non-generative decision models (Jev, Nimble, Tev1, Clef…) answer directly
 * with calibrated probabilities and zero output tokens. The remaining three
 * (`describe`, `rename`, `extract`) stay on generative `text` models, and when
 * a decision model vets a listing as not an event, the slower generative call
 * is skipped altogether.
 */
import { isAnimalRaceMeeting } from '../animalRacing.js';
import type { DecisionQuestion, DecisionRequest, DecisionResponse } from '../llm/types.js';
import { ALL_CATEGORIES, GENERAL_CATEGORY } from '../sources/topics.js';
import { detectVehicleProfile } from '../vehicles.js';
import { describeStart, type EnrichInput, type EnrichJob, type EnrichVerdict } from './schema.js';

/** Enrichment jobs that a System One decision model can answer natively. */
export const DECISION_ENRICH_JOBS: readonly EnrichJob[] = ['vet', 'classify', 'score'];

const DECISION_JOB_SET = new Set<EnrichJob>(DECISION_ENRICH_JOBS);

/** Split enabled enrichment jobs into those handled by a decision model vs generative text. */
export function splitEnrichJobs(jobs: EnrichJob[]): { decisionJobs: EnrichJob[]; textJobs: EnrichJob[] } {
  const decisionJobs: EnrichJob[] = [];
  const textJobs: EnrichJob[] = [];
  for (const j of jobs) {
    if (DECISION_JOB_SET.has(j)) decisionJobs.push(j);
    else textJobs.push(j);
  }
  return { decisionJobs, textJobs };
}

/** Human-readable reasons used when `vet` decides a listing is not an event. */
export const NOT_EVENT_REASONS: Record<string, string> = {
  event: 'An actual upcoming event people can attend at the stated time',
  tickets: 'tickets or registrations opening',
  recap: 'a recap or thank-you for a past event',
  news: 'results, awards, news or announcement',
  promo: 'merchandise, travel package or advert',
  season: 'a season or list of multiple events',
  other: 'not an event',
};

const CATEGORY_CRITERIA: Record<string, string> = {
  Motorsport: 'Competitive or track driving/riding in motor vehicles only — racing, track days, drift days, rally, rallysprint, hillclimb, motorkhana, khanacross, speedway, drag/roll racing, karting, motocross, enduro. Never horse, harness or greyhound racing',
  'Cars & bikes': 'Non-competitive car, 4x4, truck, classic, JDM, hot rod, or motorcycle shows, meets, cars & coffee, cruises, swap meets and show & shine',
  'Live music': 'Live bands, concerts, gigs, touring musicians, DJs, choirs, orchestras and music festivals',
  Nightlife: 'Bars, nightclubs, club nights, parties, trivia/quiz nights, karaoke and raves',
  Festivals: 'Street festivals, carnivals, parades, expos, fetes and multi-attraction public festivals',
  Markets: 'Farmers markets, craft fairs, car boot sales, twilight markets and stall markets',
  'Country & agricultural': 'Agricultural shows, rodeos, campdrafts, field days, livestock and equestrian events',
  Sport: 'Competitive non-motor sports matches, fun runs, marathons, race days (including horse, harness and greyhound racing — saddle races, picnic races, jockey/turf clubs, racecourses, cup meetings), cycling and club sport',
  'Arts & culture': 'Exhibitions, galleries, museums, theatre, comedy, film, workshops, cabaret and performances',
  'Food & drink': 'Food/wine festivals, tastings, wineries, breweries, distilleries, degustations and long lunches',
  Community: 'Charity fundraisers, council/library open days, church events, working bees and club meetings',
  'Heritage & machinery': 'Genuinely old or preserved things — steam, vintage machinery, heritage rail, historic aviation, re-enactments',
  Seasonal: 'Fireworks, New Year’s Eve, Australia Day, Christmas carols, ANZAC Day, Easter and Halloween events',
  [GENERAL_CATEGORY]: 'Only when none of the other specific categories fit',
};

/** Ordered 5-point photography rubric mapped to 0..100. */
export const PHOTO_APPEAL_LEVELS: readonly string[] = [
  'Webinars, online-only events, classes, courses, AGMs or trivia (0-15)',
  'Talks, tours, presentations, award nights or club meetings (20-40)',
  'Community fairs, museum open days, small markets or indoor exhibitions (45-65)',
  'Car and bike shows, live bands, rodeos or big outdoor markets (70-85)',
  'Fireworks, air shows, parades, festivals of light or motorsport on track (90-100)',
];

/** Build the structured `state` object fed to a decision model for one listing. */
export function buildDecisionState(input: EnrichInput, timeZone?: string): Record<string, string> {
  const profile = detectVehicleProfile(input.title, input.description, input.venueName, input.category);
  return {
    title: input.title,
    starts: describeStart(input.startTime, timeZone),
    venue: input.venueName || '(none given)',
    address: input.address || '(none given)',
    source: input.source,
    ...(profile.vehicles.length > 0 ? { vehicles: profile.vehicles.join(', ') } : {}),
    ...(profile.disciplines.length > 0 ? { disciplines: profile.disciplines.join(', ') } : {}),
    description: input.description ? input.description.slice(0, 1500) : '(none given)',
  };
}

/** Build the System One `questions` dictionary for the requested decision-capable jobs. */
export function buildDecisionQuestions(jobs: EnrichJob[]): Record<string, DecisionQuestion> {
  const want = new Set(jobs);
  const questions: Record<string, DecisionQuestion> = {};

  if (want.has('vet')) {
    questions.is_event = {
      type: 'noul',
      instructions:
        'Does this listing announce one particular real-world event that people can attend at the stated start time?',
      criteria: {
        true:
          'Announces a specific show, meet, market, race, gig, festival, open day, performance or class happening at the stated time.',
        false:
          'Tickets/entries/registrations going on sale (time is the sale, not the event); a recap, thank-you or photos from something already over; race results or news; merchandise or travel packages; a business talking about itself; or a season/list of many different events.',
      },
    };
    questions.not_event_reason = {
      type: 'choice',
      instructions: 'What kind of listing is this? Pick "event" if it is a real upcoming event people can attend.',
      criteria: NOT_EVENT_REASONS,
    };
  }

  if (want.has('classify')) {
    const criteria: Record<string, string> = {};
    for (const cat of ALL_CATEGORIES) {
      criteria[cat] = CATEGORY_CRITERIA[cat] ?? cat;
    }
    questions.category = {
      type: 'choice',
      instructions:
        `Which single category fits this listing best? Use "${GENERAL_CATEGORY}" only when none of the others fit.`,
      criteria,
    };
  }

  if (want.has('score')) {
    questions.photo_appeal = {
      type: 'score',
      instructions: 'How much visual action, spectacle, and subject matter is there for a stills photographer to shoot?',
      criteria: [...PHOTO_APPEAL_LEVELS],
    };
  }

  return questions;
}

/**
 * Convert calibrated System One decision answers into PhotoScout's `EnrichVerdict`.
 */
export function readDecisionVerdict(
  response: DecisionResponse,
  jobs: EnrichJob[],
  input?: EnrichInput
): EnrichVerdict {
  const want = new Set(jobs);
  const out: EnrichVerdict = {};

  if (want.has('vet')) {
    const isEvent = response.answers.is_event;
    if (isEvent && isEvent.type === 'noul') {
      if (isEvent.value) {
        out.notEvent = '';
      } else {
        const reasonAns = response.answers.not_event_reason;
        const key = reasonAns && reasonAns.type === 'choice' ? reasonAns.choice : 'other';
        out.notEvent = key !== 'event' && NOT_EVENT_REASONS[key] ? NOT_EVENT_REASONS[key] : 'not an event';
      }
    }
  }

  if (want.has('classify')) {
    const cat = response.answers.category;
    if (cat && cat.type === 'choice') {
      const match = ALL_CATEGORIES.find((c) => c.toLowerCase() === cat.choice.trim().toLowerCase());
      if (match) {
        // The model still says Motorsport for a saddle race now and then; the
        // text settles it. Same guard as refineCategory and classifyEvent.
        out.category =
          (match === 'Motorsport' || match === 'Cars & bikes') &&
          input &&
          isAnimalRaceMeeting(`${input.title} ${input.description} ${input.venueName}`)
            ? 'Sport'
            : match;
      }
    }
  }

  if (want.has('score')) {
    const score = response.answers.photo_appeal;
    if (score && score.type === 'score' && Number.isFinite(score.normalized)) {
      out.photoScore = Math.max(0, Math.min(100, Math.round(score.normalized * 100)));
    }
  }

  return out;
}

/**
 * A tiny built-in sample event probe for verifying any decision service from Settings
 * or `POST /api/events-admin/llm/decide`.
 */
export function sampleDecisionProbe(timeoutMs = 20_000): DecisionRequest {
  const sample: EnrichInput = {
    title: 'Bathurst Classic Cars & Coffee',
    description: 'Monthly morning meet for classic, muscle and JDM cars at Mount Panorama Pit Complex. Free spectator entry, coffee vans on site from 7:30am.',
    venueName: 'Mount Panorama Pit Complex',
    address: 'Bathurst NSW',
    category: '',
    startTime: '2026-10-18T07:30:00+11:00',
    source: 'probe',
  };
  return {
    state: buildDecisionState(sample, 'Australia/Sydney'),
    questions: buildDecisionQuestions(['vet', 'classify', 'score']),
    timeoutMs,
  };
}
