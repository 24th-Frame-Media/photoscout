/**
 * AI enrichment for photography locations (spots, places, and OSM candidates).
 *
 * Uses the same two-tier architecture as event enrichment:
 * 1. System One decision models (`decision` pool) for fast calibrated vetting,
 *    subject classification, 0..100 photo-appeal scoring, and best-light phase.
 *    Low-value OSM candidates are gated before any generative call runs.
 * 2. Generative text models (`text` pool) for practical scouting notes, clean
 *    titles (when blank/noisy), tags, and structured `goodTimes` suggestions.
 *
 * Works in hybrid (decision + text), decision-only, or text-only modes.
 */
import type { Db } from './db.js';
import type { GoodTimes, Phase } from './goodTimes.js';
import { DEFAULT_GOOD_TIMES, parseGoodTimes } from './goodTimes.js';
import type { TaskLog, TaskResult } from './tasks/registry.js';
import { getSettings as getEventSettings } from './events/db.js';
import { chatJson, decide, poolKey } from './events/llm/router.js';
import { servicesFor } from './events/llm/services.js';
import { LlmError, type DecisionQuestion, type DecisionResponse } from './events/llm/types.js';
import type { Settings as EventSettings } from './events/sources/types.js';

const DECISION_TIMEOUT_MS = 30_000;
const TEXT_TIMEOUT_MS = 60_000;

export const LOCATION_SUBJECTS = [
  'landscape',
  'architecture',
  'heritage',
  'rail',
  'coastal',
  'urban',
  'industrial',
  'nature',
  'astro',
] as const;
export type LocationSubject = (typeof LOCATION_SUBJECTS)[number];

export const LIGHT_PREFERENCES = [
  'golden_hour',
  'blue_hour',
  'daylight',
  'night_astro',
  'overcast',
] as const;
export type LightPreference = (typeof LIGHT_PREFERENCES)[number];

const SUBJECT_CRITERIA: Record<LocationSubject, string> = {
  landscape: 'Lookouts, valleys, mountains, cliffs, gorges, plains, scenic vistas',
  architecture: 'Bridges, towers, lighthouses, notable buildings, modern structures',
  heritage: 'Ruins, historic homesteads, disused stations, old silos, heritage machinery',
  rail: 'Railway lines, viaducts, stations, yards, crossings, freight corridors',
  coastal: 'Beaches, headlands, rock pools, jetties, piers, sea cliffs, estuaries',
  urban: 'Cityscapes, street corners, alleys, skylines, murals, waterfronts',
  industrial: 'Silos, mines, power stations, ports, quarries, water towers, factories',
  nature: 'Waterfalls, forests, wetlands, rivers, wildlife habitats, rock formations',
  astro: 'Dark-sky clearings, elevated horizons, wide open spaces suited to Milky Way or star trails',
};

const LIGHT_CRITERIA: Record<LightPreference, string> = {
  golden_hour: 'Best in warm low-angle sunrise or sunset light',
  blue_hour: 'Best at twilight with artificial lights or calm reflective skies',
  daylight: 'Best in clear daytime light (e.g. interiors, action, overhead detail, canyons)',
  night_astro: 'Best at night for astrophotography, city lights, or long exposures',
  overcast: 'Best in soft diffused light (e.g. waterfalls, forests, moody ruins, industrial textures)',
};

export const LOCATION_APPEAL_LEVELS: readonly string[] = [
  'Generic roadside pullout, private property, or visually plain utility structure (0-15)',
  'Minor local interest with limited composition options (20-40)',
  'Decent regional subject worth a stop when passing nearby (45-65)',
  'Strong photographic subject with clear leading lines, vista, heritage or atmosphere (70-85)',
  'Iconic or standout location worth planning a dedicated shoot around (90-100)',
];

const LIGHT_TO_PHASES: Record<LightPreference, Phase[]> = {
  golden_hour: ['sunrise', 'golden_am', 'golden_pm', 'sunset'],
  blue_hour: ['blue', 'sunset'],
  daylight: ['day'],
  night_astro: ['night', 'astro'],
  overcast: ['day', 'golden_am', 'golden_pm'],
};

export interface LocationEnrichInput {
  kind: 'spot' | 'place' | 'candidate';
  name: string;
  notes?: string;
  access?: string;
  lat: number;
  lng: number;
  facingDeg?: number | null;
  tags?: string[] | Record<string, string>;
}

export interface LocationEnrichment {
  worthShooting: boolean;
  worthProbability: number | null;
  photoScore: number | null;
  subject: LocationSubject | null;
  bestLight: LightPreference | null;
  suggestedName?: string;
  notes?: string;
  tags: string[];
  goodTimes?: Partial<GoodTimes>;
  model: string;
  gated?: boolean;
  enrichedAt: string;
}

/** Extract clean, human-useful tags from raw OpenStreetMap key/value tags. */
export function osmTagsToSpotTags(raw: Record<string, string>): string[] {
  const out = new Set<string>();
  const add = (t: string) => {
    const clean = t.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
    if (clean && clean.length <= 32) out.add(clean);
  };
  if (raw.tourism === 'viewpoint') add('viewpoint');
  if (raw.historic) add(raw.historic === 'yes' ? 'historic' : raw.historic);
  if (raw.man_made) add(raw.man_made.replace(/_/g, '-'));
  if (raw.railway) add('rail');
  if (raw.abandoned || Object.keys(raw).some((k) => k.startsWith('abandoned:'))) add('abandoned');
  if (raw.disused || Object.keys(raw).some((k) => k.startsWith('disused:'))) add('disused');
  if (raw.heritage) add('heritage');
  if (raw.natural) add(raw.natural.replace(/_/g, '-'));
  return [...out].slice(0, 8);
}

/** Build the structured state fed to a System One decision model for one location. */
export function buildLocationDecisionState(input: LocationEnrichInput): Record<string, unknown> {
  const state: Record<string, unknown> = {
    kind: input.kind,
    name: input.name.trim() || '(unnamed)',
    coordinates: `${input.lat.toFixed(5)}, ${input.lng.toFixed(5)}`,
  };
  if (input.notes?.trim()) state.notes = input.notes.trim().slice(0, 1200);
  if (input.access?.trim()) state.access = input.access.trim().slice(0, 400);
  if (input.facingDeg != null && Number.isFinite(input.facingDeg)) state.facingDeg = Math.round(input.facingDeg);
  if (input.tags) {
    if (Array.isArray(input.tags)) {
      if (input.tags.length > 0) state.tags = input.tags.slice(0, 20);
    } else if (Object.keys(input.tags).length > 0) {
      state.osmTags = input.tags;
    }
  }
  return state;
}

/** Build the System One questions for evaluating a photography location. */
export function buildLocationDecisionQuestions(): Record<string, DecisionQuestion> {
  return {
    worth_shooting: {
      type: 'noul',
      instructions: 'Is this a genuinely worthwhile, publicly accessible photography location rather than generic clutter, private property, or an unnamed non-subject?',
      criteria: {
        true: 'A real viewpoint, landmark, ruin, lighthouse, silo, bridge, railway feature, beach, heritage site, or scenic location worth photographing.',
        false: 'Private farm shed or residence, generic highway rest area, empty/unidentifiable unnamed pin, duplicate utility pole, or restricted site.',
      },
    },
    subject: {
      type: 'choice',
      instructions: 'Which single primary photography subject category fits this location best?',
      criteria: SUBJECT_CRITERIA,
    },
    photo_appeal: {
      type: 'score',
      instructions: 'How visually compelling is this location for a stills photographer?',
      criteria: [...LOCATION_APPEAL_LEVELS],
    },
    best_light: {
      type: 'choice',
      instructions: 'Which lighting condition suits this location best?',
      criteria: LIGHT_CRITERIA,
    },
  };
}

/** Convert System One answers into normalized location decision fields. */
export function readLocationDecision(res: DecisionResponse): Pick<
  LocationEnrichment,
  'worthShooting' | 'worthProbability' | 'photoScore' | 'subject' | 'bestLight'
> {
  const worthAns = res.answers.worth_shooting;
  const worthProbability = worthAns?.type === 'noul' ? Math.round(worthAns.probability * 1000) / 1000 : null;
  const worthShooting = worthAns?.type === 'noul' ? worthAns.value : true;

  const subjectAns = res.answers.subject;
  const subject =
    subjectAns?.type === 'choice'
      ? (LOCATION_SUBJECTS.find((s) => s === subjectAns.choice.trim().toLowerCase()) ?? null)
      : null;

  const scoreAns = res.answers.photo_appeal;
  const photoScore =
    scoreAns?.type === 'score' && Number.isFinite(scoreAns.normalized)
      ? Math.max(0, Math.min(100, Math.round(scoreAns.normalized * 100)))
      : null;

  const lightAns = res.answers.best_light;
  const bestLight =
    lightAns?.type === 'choice'
      ? (LIGHT_PREFERENCES.find((l) => l === lightAns.choice.trim().toLowerCase()) ?? null)
      : null;

  return { worthShooting, worthProbability, photoScore, subject, bestLight };
}

const TEXT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    worthShooting: { type: 'boolean' },
    photoScore: { type: 'integer', minimum: 0, maximum: 100 },
    subject: { type: 'string', enum: [...LOCATION_SUBJECTS] },
    bestLight: { type: 'string', enum: [...LIGHT_PREFERENCES] },
    suggestedName: { type: ['string', 'null'] },
    notes: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    conditions: { type: 'array', items: { type: 'string' } },
    avoid: { type: 'string' },
  },
  required: ['notes', 'tags'],
};

function buildLocationTextPrompt(input: LocationEnrichInput, includeDecisions: boolean): string {
  const lines = [
    'You are helping a photographer scout a real-world location.',
    'Write only facts grounded in the details below. Never invent roads, parking, opening hours, or landmarks not stated.',
    '',
    `Kind: ${input.kind}`,
    `Name: ${input.name.trim() || '(unnamed)'}`,
    `Coordinates: ${input.lat.toFixed(5)}, ${input.lng.toFixed(5)}`,
  ];
  if (input.facingDeg != null) lines.push(`Camera facing: ${Math.round(input.facingDeg)}°`);
  if (input.access?.trim()) lines.push(`Access: ${input.access.trim()}`);
  if (input.notes?.trim()) lines.push(`Existing notes: ${input.notes.trim()}`);
  if (input.tags) {
    lines.push(`Tags: ${Array.isArray(input.tags) ? input.tags.join(', ') : JSON.stringify(input.tags)}`);
  }
  lines.push(
    '',
    'Return JSON with:',
    '- notes: 1-2 crisp sentences of practical photography scouting context (what is here, useful framing/light considerations). Empty string if there is nothing meaningful to add.',
    '- tags: 1-5 short lowercase tags (e.g. "viewpoint", "ruins", "rail", "sunrise", "heritage").',
    '- suggestedName: a clean display name ONLY if Name is "(unnamed)" or raw code; otherwise null.',
    '- conditions: optional short weather/light conditions (e.g. "clear sky", "fog", "calm water").',
    '- avoid: optional brief warning if tags/access suggest one (e.g. "midday glare", "private land").',
  );
  if (includeDecisions) {
    lines.push(
      `- worthShooting: true if publicly shootable & worthwhile, false if generic/private/junk.`,
      `- photoScore: integer 0..100 for photographic appeal.`,
      `- subject: one of ${LOCATION_SUBJECTS.join(', ')}.`,
      `- bestLight: one of ${LIGHT_PREFERENCES.join(', ')}.`,
    );
  }
  return lines.join('\n');
}

function cleanTags(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
    if (clean && clean.length <= 32) out.add(clean);
    if (out.size >= 8) break;
  }
  return [...out];
}

/** Whether any AI service (`decision` or `text`) is configured for location enrichment. */
export function locationAiAvailable(settings: EventSettings = getEventSettings()): boolean {
  return servicesFor('decision', settings).length > 0 || servicesFor('text', settings).length > 0;
}

/**
 * Enrich one photography location (spot, place, or candidate) using configured
 * System One decision models and/or generative text models.
 */
export async function enrichLocation(
  input: LocationEnrichInput,
  settings: EventSettings = getEventSettings(),
): Promise<LocationEnrichment> {
  const hasDecision = servicesFor('decision', settings).length > 0;
  const hasText = servicesFor('text', settings).length > 0;
  if (!hasDecision && !hasText) {
    throw new LlmError('No AI model configured in Settings — add a Decisions or Listings service first');
  }

  let worthShooting = true;
  let worthProbability: number | null = null;
  let photoScore: number | null = null;
  let subject: LocationSubject | null = null;
  let bestLight: LightPreference | null = null;
  const modelParts: string[] = [];

  if (hasDecision) {
    const decRes = await decide(
      {
        state: buildLocationDecisionState(input),
        questions: buildLocationDecisionQuestions(),
        timeoutMs: DECISION_TIMEOUT_MS,
      },
      {},
      settings,
    );
    const parsed = readLocationDecision(decRes);
    worthShooting = parsed.worthShooting;
    worthProbability = parsed.worthProbability;
    photoScore = parsed.photoScore;
    subject = parsed.subject;
    bestLight = parsed.bestLight;
    modelParts.push(`decision:${poolKey('decision', settings) || decRes.model}`);
  }

  // Gate low-value OSM candidates before spending generative tokens.
  const gated = hasDecision && input.kind === 'candidate' && !worthShooting;

  let suggestedName: string | undefined;
  let notes: string | undefined;
  let textTags: string[] = [];
  let conditions: string[] = [];
  let avoid: string | undefined;

  if (hasText && !gated) {
    const raw = (await chatJson(
      'text',
      {
        prompt: buildLocationTextPrompt(input, !hasDecision),
        schema: TEXT_SCHEMA,
        timeoutMs: TEXT_TIMEOUT_MS,
      },
      settings,
    )) as Record<string, unknown>;
    modelParts.push(`text:${poolKey('text', settings)}`);

    if (!hasDecision) {
      if (typeof raw.worthShooting === 'boolean') worthShooting = raw.worthShooting;
      if (typeof raw.photoScore === 'number' && Number.isFinite(raw.photoScore)) {
        photoScore = Math.max(0, Math.min(100, Math.round(raw.photoScore)));
      }
      if (typeof raw.subject === 'string') {
        subject = LOCATION_SUBJECTS.find((s) => s === raw.subject) ?? null;
      }
      if (typeof raw.bestLight === 'string') {
        bestLight = LIGHT_PREFERENCES.find((l) => l === raw.bestLight) ?? null;
      }
    }
    if (typeof raw.suggestedName === 'string' && raw.suggestedName.trim()) {
      suggestedName = raw.suggestedName.trim().slice(0, 120);
    }
    if (typeof raw.notes === 'string' && raw.notes.trim()) {
      notes = raw.notes.trim().slice(0, 600);
    }
    textTags = cleanTags(raw.tags);
    if (Array.isArray(raw.conditions)) {
      conditions = raw.conditions
        .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        .map((c) => c.trim().slice(0, 40))
        .slice(0, 6);
    }
    if (typeof raw.avoid === 'string' && raw.avoid.trim()) {
      avoid = raw.avoid.trim().slice(0, 160);
    }
  }

  const baseTags = input.tags && !Array.isArray(input.tags) ? osmTagsToSpotTags(input.tags) : [];
  const mergedTags = [...new Set([...baseTags, ...(subject ? [subject] : []), ...textTags])].slice(0, 8);
  const goodTimes: Partial<GoodTimes> = {};
  if (bestLight) goodTimes.phases = LIGHT_TO_PHASES[bestLight];
  if (conditions.length > 0) goodTimes.conditions = conditions;
  if (avoid) goodTimes.avoid = avoid;

  return {
    worthShooting,
    worthProbability,
    photoScore,
    subject,
    bestLight,
    ...(suggestedName ? { suggestedName } : {}),
    ...(notes ? { notes } : {}),
    tags: mergedTags,
    ...(Object.keys(goodTimes).length > 0 ? { goodTimes } : {}),
    model: modelParts.join('|'),
    ...(gated ? { gated: true } : {}),
    enrichedAt: new Date().toISOString(),
  };
}

/** Parse a stored `ai_enrichment` JSON column safely. */
export function parseLocationEnrichment(raw: string | null | undefined): LocationEnrichment | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as LocationEnrichment) : null;
  } catch {
    return null;
  }
}

/** Build initial spot fields when promoting an OSM candidate (merging OSM tags + AI enrichment). */
export function candidatePromotionDefaults(row: {
  name: string;
  tags: string;
  ai_enrichment?: string | null;
}): { name: string; notes: string; tags: string[]; goodTimes: GoodTimes } {
  let osmTags: Record<string, string> = {};
  try {
    const parsed = JSON.parse(row.tags);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) osmTags = parsed;
  } catch {
    // ignore malformed tag blob
  }
  const ai = parseLocationEnrichment(row.ai_enrichment);
  const name = row.name.trim() || ai?.suggestedName || osmTags.description?.slice(0, 80) || 'Candidate';
  const notes = ai?.notes || osmTags.description || '';
  const tags = [...new Set([...osmTagsToSpotTags(osmTags), ...(ai?.tags ?? [])])].slice(0, 8);
  const goodTimes = ai?.goodTimes
    ? parseGoodTimes({ ...DEFAULT_GOOD_TIMES, ...ai.goodTimes })
    : DEFAULT_GOOD_TIMES;
  return { name, notes, tags, goodTimes };
}

/** Background task: enrich un-enriched OSM candidates with the configured decision/text pool. */
export async function runCandidateEnrichment(
  db: Db,
  log: TaskLog,
  limit = 40,
  settings: EventSettings = getEventSettings(),
): Promise<TaskResult> {
  if (!locationAiAvailable(settings)) {
    return { ok: true, message: 'No AI model configured in Settings' };
  }
  const rows = db.handle
    .prepare('SELECT id, name, lat, lng, tags FROM candidates WHERE ai_enrichment IS NULL ORDER BY fetched_at DESC LIMIT ?')
    .all(Math.max(1, limit)) as { id: string; name: string; lat: number; lng: number; tags: string }[];

  if (rows.length === 0) return { ok: true, message: 'all candidates already enriched' };

  const save = db.handle.prepare('UPDATE candidates SET ai_enrichment = ? WHERE id = ?');
  let done = 0;
  let gated = 0;
  let failed = 0;

  for (const row of rows) {
    let osmTags: Record<string, string> = {};
    try {
      osmTags = JSON.parse(row.tags);
    } catch {
      osmTags = {};
    }
    try {
      const result = await enrichLocation(
        { kind: 'candidate', name: row.name, lat: row.lat, lng: row.lng, tags: osmTags },
        settings,
      );
      save.run(JSON.stringify(result), row.id);
      done++;
      if (result.gated) gated++;
    } catch (err) {
      failed++;
      const message = (err as Error).message;
      log(`${row.name || row.id}: ${message}`);
      if (err instanceof LlmError && /cannot reach|No answer/i.test(message)) {
        return { ok: false, message: `${message} after ${done} candidate${done === 1 ? '' : 's'}` };
      }
    }
  }

  const gateNote = gated > 0 ? `, ${gated} gated` : '';
  log(`${done} enriched${gateNote}, ${failed} failed`);
  return {
    ok: failed < rows.length,
    message: `enriched ${done}${gateNote}${failed ? `, ${failed} failed` : ''}`,
  };
}
