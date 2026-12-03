import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { blendPhotoScore } from '../enrich/schema.js';
import { ALL_CATEGORIES, classifyEvent, GENERAL_CATEGORY } from '../sources/topics.js';
import { formatEventText } from './runner.js';

export interface OnnxDatasetStats {
  total: number;
  onnxScored: number;
  onnxUncertain: number;
  llmVetted: number;
  llmRejected: number;
  manualApproved: number;
  manualRejected: number;
  disagreements: number;
  categories: Record<string, number>;
  warnings: string[];
}

export interface OnnxDatasetRecord {
  id: string;
  text: string;
  is_event: boolean;
  not_event_reason: string;
  category: string;
  photo_score: number;
  photo_level: number;
  weight: number;
  label_source: 'gold' | 'teacher' | 'bootstrap';
  disagreement: boolean;
}

export interface OnnxExportResult {
  ok: boolean;
  dir: string;
  trainPath: string;
  valPath: string;
  trainCount: number;
  valCount: number;
  positives: number;
  negatives: number;
  disagreements: number;
}

/** Shared SQL predicate identifying rows where human gold, LLM teacher, and ONNX disagree. */
export const DISAGREEMENT_SQL = `(
  (e.manual_vet = 'approved' AND ((e.llm_vetted_at != '' AND e.llm_vet_note != '') OR (o.event_id IS NOT NULL AND o.is_event_prob < 0.5)))
  OR (e.manual_vet = 'rejected' AND ((e.llm_vetted_at != '' AND e.llm_vet_note = '') OR (o.event_id IS NOT NULL AND o.is_event_prob >= 0.5)))
  OR (e.edit_category != '' AND ((e.llm_category != '' AND e.edit_category != e.llm_category) OR (o.event_id IS NOT NULL AND o.category != '' AND e.edit_category != o.category)))
  OR (e.llm_vetted_at != '' AND o.event_id IS NOT NULL AND (
    (e.llm_vet_note = '' AND o.is_event_prob < 0.5)
    OR (e.llm_vet_note != '' AND o.is_event_prob >= 0.5)
    OR (e.llm_vet_note = '' AND e.llm_category != '' AND o.category != '' AND e.llm_category != o.category)
  ))
)`;

export function getDatasetsDir(outDirOverride?: string): string {
  if (outDirOverride?.trim()) return path.resolve(outDirOverride.trim());
  const envDir = (process.env.PHOTOSCOUT_DATASETS_DIR ?? process.env.PHOTOSCOUT_DATASET_DIR)?.trim();
  if (envDir) return path.resolve(envDir);
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR, 'models', 'datasets');
  if (process.env.EVENT_SCOUT_DATA) return path.resolve(process.env.EVENT_SCOUT_DATA, 'models', 'datasets');
  if (process.env.NODE_TEST_CONTEXT) return path.join(os.tmpdir(), 'photoscout-events-test', 'models', 'datasets');
  return path.resolve(import.meta.dirname, '../../../../data', 'models', 'datasets');
}

interface DatasetQueryRow {
  id: number;
  title: string;
  description: string;
  venue_name: string;
  address: string;
  source: string;
  category: string;
  photo_score: number;
  starred: number;
  llm_vet_note: string;
  llm_vetted_at: string;
  llm_category: string;
  llm_photo_score: number | null;
  edit_category: string;
  edit_photo_score: number | null;
  manual_vet: string;
  manual_vet_reason: string;
  onnx_event_id: string | null;
  onnx_is_event_prob: number | null;
  onnx_category: string | null;
  onnx_uncertain: number | null;
}

function canonicalCategory(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return GENERAL_CATEGORY;
  return ALL_CATEGORIES.find((c) => c.toLowerCase() === trimmed.toLowerCase()) ?? GENERAL_CATEGORY;
}

function mapReasonKey(note: string): string {
  const s = note.trim().toLowerCase();
  if (!s) return 'other';
  if (/ticket|registrat|on sale|entries|entry\b/.test(s)) return 'tickets';
  if (/recap|thank|already over|past event|wrap/.test(s)) return 'recap';
  if (/result|award|news|announcement|blog|press/.test(s)) return 'news';
  if (/merch|promo|advert|travel|package|sponsor|vendor|stallholder|volunteer|homepage|contact|privacy|terms/.test(s)) {
    return 'promo';
  }
  if (/season|calendar|index|list of/.test(s)) return 'season';
  return 'other';
}

function rowHasDisagreement(row: DatasetQueryRow): boolean {
  const hasLlmVet = Boolean(row.llm_vetted_at);
  const llmRejected = hasLlmVet && Boolean(row.llm_vet_note);
  const llmAccepted = hasLlmVet && !row.llm_vet_note;
  const hasOnnx = row.onnx_event_id != null && row.onnx_is_event_prob != null;
  const onnxAccepted = hasOnnx && (row.onnx_is_event_prob as number) >= 0.5;
  const onnxRejected = hasOnnx && (row.onnx_is_event_prob as number) < 0.5;

  if (row.manual_vet === 'approved' && (llmRejected || onnxRejected)) return true;
  if (row.manual_vet === 'rejected' && (llmAccepted || onnxAccepted)) return true;
  if (row.edit_category) {
    if (row.llm_category && row.edit_category !== row.llm_category) return true;
    if (hasOnnx && row.onnx_category && row.edit_category !== row.onnx_category) return true;
  }
  if (hasLlmVet && hasOnnx) {
    if ((llmAccepted && onnxRejected) || (llmRejected && onnxAccepted)) return true;
    if (llmAccepted && row.llm_category && row.onnx_category && row.llm_category !== row.onnx_category) return true;
  }
  return false;
}

const BOOTSTRAP_NEGATIVES: {
  title: string;
  venue: string;
  address: string;
  source: string;
  description: string;
  reason: string;
}[] = [
  {
    title: 'Early Bird Tickets On Sale Friday 9am',
    venue: 'Online Ticket Portal',
    address: '',
    source: 'crawler',
    description: 'General admission and grandstand tickets for next season go on sale Friday morning. Register your account now.',
    reason: 'tickets',
  },
  {
    title: 'Entries Now Open for Spring Championship',
    venue: 'Motorsport Portal',
    address: '',
    source: 'websearch',
    description: 'Competitor entries open today. Submit your entry form before allocation closes next month.',
    reason: 'tickets',
  },
  {
    title: 'Thank You For Joining Our Weekend Show — Full Recap & Gallery',
    venue: 'Bathurst Showground',
    address: 'Bathurst NSW',
    source: 'facebook',
    description: 'What an incredible turnout over the weekend! Check out our recap photos and thank you to all sponsors and volunteers.',
    reason: 'recap',
  },
  {
    title: 'Round 4 Race Recap: How the Battle Unfolded',
    venue: 'Sydney Motorsport Park',
    address: 'Eastern Creek NSW',
    source: 'crawler',
    description: 'A full wrap-up of yesterday afternoon action with driver quotes and highlights from every heat.',
    reason: 'recap',
  },
  {
    title: 'Official Race Results & Championship Standings Updated',
    venue: '',
    address: '',
    source: 'crawler',
    description: 'Lap times, podium results, and updated series points following Sunday racing.',
    reason: 'news',
  },
  {
    title: 'Driver Health Update and Team Announcement',
    venue: '',
    address: '',
    source: 'websearch',
    description: 'Official press release regarding next season team lineup and technical regulations.',
    reason: 'news',
  },
  {
    title: 'Official Team Merchandise — New Hoodies & Caps In Stock',
    venue: 'Online Store',
    address: '',
    source: 'facebook',
    description: 'Shop the 2026 paddock collection online with free shipping on orders over $100.',
    reason: 'promo',
  },
  {
    title: 'VIP Travel & Hotel Package — Book Your Accommodation',
    venue: 'Travel Partner',
    address: '',
    source: 'crawler',
    description: 'Three-night hotel stay, airport transfers, and merchandise pack for touring fans.',
    reason: 'promo',
  },
  {
    title: '2026 Full Season Calendar — Upcoming Rounds',
    venue: 'Various Venues',
    address: 'Australia',
    source: 'crawler',
    description: 'View the complete 12-round calendar across NSW, VIC, QLD, and SA for the upcoming championship season.',
    reason: 'season',
  },
  {
    title: "What's On Event Directory & Calendar",
    venue: 'Regional Council',
    address: '',
    source: 'crawler',
    description: 'Browse all upcoming local events, markets, exhibitions, and festivals across the region.',
    reason: 'season',
  },
  {
    title: 'Volunteer & Marshal Applications Now Open',
    venue: 'Circuit Office',
    address: '',
    source: 'crawler',
    description: 'Apply to become a flag marshal or event volunteer for upcoming club meetings.',
    reason: 'other',
  },
  {
    title: 'Contact Us — Office Hours & General Enquiries',
    venue: 'Clubhouse',
    address: '1 Main St',
    source: 'crawler',
    description: 'Get in touch with our admin team Tuesday to Friday 9am to 5pm.',
    reason: 'other',
  },
  {
    title: 'Stallholder & Vendor Applications',
    venue: 'Showground Office',
    address: '',
    source: 'crawler',
    description: 'Apply for a food van or trade stall permit for future seasonal fairs.',
    reason: 'promo',
  },
  {
    title: 'Membership Renewal & Track Club Benefits',
    venue: 'Online',
    address: '',
    source: 'crawler',
    description: 'Renew your annual club membership to receive priority parking and newsletter updates.',
    reason: 'promo',
  },
  {
    title: 'Pre-Sale Registration Alert: Limited Allocation',
    venue: 'Ticketing Partner',
    address: '',
    source: 'websearch',
    description: 'Sign up to receive your pre-sale access code before general public tickets launch.',
    reason: 'tickets',
  },
];

/** Compute training/readiness statistics over `events` and `event_onnx`. */
export function getOnnxDatasetStats(db: DatabaseSync): OnnxDatasetStats {
  const counts = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN o.event_id IS NOT NULL THEN 1 ELSE 0 END) AS onnx_scored,
         SUM(CASE WHEN o.uncertain = 1 THEN 1 ELSE 0 END) AS onnx_uncertain,
         SUM(CASE WHEN e.llm_vetted_at != '' AND e.llm_vetted_at IS NOT NULL THEN 1 ELSE 0 END) AS llm_vetted,
         SUM(CASE WHEN e.llm_vetted_at != '' AND e.llm_vet_note != '' THEN 1 ELSE 0 END) AS llm_rejected,
         SUM(CASE WHEN e.manual_vet = 'approved' THEN 1 ELSE 0 END) AS manual_approved,
         SUM(CASE WHEN e.manual_vet = 'rejected' THEN 1 ELSE 0 END) AS manual_rejected,
         SUM(CASE WHEN ${DISAGREEMENT_SQL} THEN 1 ELSE 0 END) AS disagreements
       FROM events e
       LEFT JOIN event_onnx o ON o.event_id = CAST(e.id AS TEXT)`,
    )
    .get() as unknown as {
      total: number;
      onnx_scored: number | null;
      onnx_uncertain: number | null;
      llm_vetted: number | null;
      llm_rejected: number | null;
      manual_approved: number | null;
      manual_rejected: number | null;
      disagreements: number | null;
    };

  const catRows = db
    .prepare(
      `SELECT COALESCE(NULLIF(e.edit_category, ''), NULLIF(e.llm_category, ''), NULLIF(o.category, ''), NULLIF(e.category, ''), '${GENERAL_CATEGORY}') AS cat,
              COUNT(*) AS c
         FROM events e
         LEFT JOIN event_onnx o ON o.event_id = CAST(e.id AS TEXT)
        GROUP BY cat`,
    )
    .all() as unknown as { cat: string; c: number }[];

  const categories: Record<string, number> = {};
  for (const r of catRows) {
    categories[r.cat] = Number(r.c);
  }

  const labelStats = db
    .prepare(
      `SELECT
         SUM(CASE WHEN e.manual_vet = 'rejected' OR (e.manual_vet = '' AND e.llm_vetted_at != '' AND e.llm_vet_note != '') THEN 1 ELSE 0 END) AS negs,
         SUM(CASE WHEN e.manual_vet = 'approved' OR (e.manual_vet = '' AND e.llm_vetted_at != '' AND e.llm_vet_note = '') OR (e.manual_vet = '' AND e.llm_vetted_at = '' AND (e.starred = 1 OR e.edit_category != '' OR e.edit_photo_score IS NOT NULL)) THEN 1 ELSE 0 END) AS poss
       FROM events e`,
    )
    .get() as unknown as { negs: number | null; poss: number | null };

  const total = Number(counts.total ?? 0);
  const negatives = Number(labelStats.negs ?? 0);
  const positives = Number(labelStats.poss ?? 0);
  const labeled = positives + negatives;

  const warnings: string[] = [];
  if (labeled < 50) {
    warnings.push(`Low labeled sample count (${labeled}); vet or review more events for stronger generalization.`);
  }
  if (positives === 0) {
    warnings.push('No positive labeled events found yet.');
  }
  if (negatives < 15) {
    warnings.push(`Only ${negatives} negative examples (< 15); enable bootstrapNegatives on export to balance.`);
  }

  return {
    total,
    onnxScored: Number(counts.onnx_scored ?? 0),
    onnxUncertain: Number(counts.onnx_uncertain ?? 0),
    llmVetted: Number(counts.llm_vetted ?? 0),
    llmRejected: Number(counts.llm_rejected ?? 0),
    manualApproved: Number(counts.manual_approved ?? 0),
    manualRejected: Number(counts.manual_rejected ?? 0),
    disagreements: Number(counts.disagreements ?? 0),
    categories,
    warnings,
  };
}

/**
 * Export labeled training/validation JSONL datasets and summary metadata into `data/models/datasets/`.
 * Applies gold (`manual_vet`/`edit_*`/`starred`) > teacher (`llm_*`) precedence and `weight: 2.0` on disagreements.
 */
export function exportOnnxDataset(
  db: DatabaseSync,
  opts: { bootstrapNegatives?: boolean; outDir?: string } = {},
): OnnxExportResult {
  const rows = db
    .prepare(
      `SELECT e.id, e.title, e.description, e.venue_name, e.address, e.source,
              e.category, e.photo_score, e.starred,
              e.llm_vet_note, e.llm_vetted_at, e.llm_category, e.llm_photo_score,
              e.edit_category, e.edit_photo_score,
              e.manual_vet, e.manual_vet_reason,
              o.event_id AS onnx_event_id, o.is_event_prob AS onnx_is_event_prob,
              o.category AS onnx_category, o.uncertain AS onnx_uncertain
         FROM events e
         LEFT JOIN event_onnx o ON o.event_id = CAST(e.id AS TEXT)
        ORDER BY e.id ASC`,
    )
    .all() as unknown as DatasetQueryRow[];

  const records: OnnxDatasetRecord[] = [];
  let positives = 0;
  let negatives = 0;
  let disagreements = 0;

  for (const row of rows) {
    const hasManualVet = row.manual_vet === 'approved' || row.manual_vet === 'rejected';
    const hasLlmVet = Boolean(row.llm_vetted_at);
    const hasGoldMeta = Boolean(row.edit_category) || row.edit_photo_score != null || row.starred === 1;
    if (!hasManualVet && !hasLlmVet && !hasGoldMeta) continue;

    let isEvent: boolean;
    if (row.manual_vet === 'approved') isEvent = true;
    else if (row.manual_vet === 'rejected') isEvent = false;
    else if (hasLlmVet) isEvent = !row.llm_vet_note;
    else isEvent = true;

    const notEventReason = isEvent
      ? 'event'
      : mapReasonKey(row.manual_vet === 'rejected' ? (row.manual_vet_reason || row.llm_vet_note) : row.llm_vet_note);

    const category = canonicalCategory(
      row.edit_category ||
      row.llm_category ||
      classifyEvent(row.title, row.description ?? '', row.category ?? '', row.venue_name ?? '') ||
      row.category ||
      GENERAL_CATEGORY,
    );

    const resolvedScore = row.edit_photo_score ?? row.llm_photo_score ?? blendPhotoScore(row.photo_score ?? 0, null);
    const photoScore = Math.max(0, Math.min(100, Math.round(resolvedScore)));
    const photoLevel = Math.max(0, Math.min(4, Math.round((photoScore / 100) * 4)));

    const disagreement = rowHasDisagreement(row);
    const labelSource: 'gold' | 'teacher' = hasManualVet || hasGoldMeta ? 'gold' : 'teacher';

    records.push({
      id: String(row.id),
      text: formatEventText({
        title: row.title,
        venueName: row.venue_name,
        address: row.address,
        source: row.source,
        description: row.description,
        category: row.category,
      }),
      is_event: isEvent,
      not_event_reason: notEventReason,
      category,
      photo_score: photoScore,
      photo_level: photoLevel,
      weight: disagreement ? 2.0 : 1.0,
      label_source: labelSource,
      disagreement,
    });

    if (isEvent) positives++;
    else negatives++;
    if (disagreement) disagreements++;
  }

  let bootstrapAdded = 0;
  if (opts.bootstrapNegatives && negatives < 15) {
    const needed = 15 - negatives;
    for (let i = 0; i < needed; i++) {
      const tpl = BOOTSTRAP_NEGATIVES[i % BOOTSTRAP_NEGATIVES.length];
      records.push({
        id: `bootstrap-neg-${i + 1}`,
        text: formatEventText({
          title: tpl.title,
          venueName: tpl.venue,
          address: tpl.address,
          source: tpl.source,
          description: tpl.description,
          category: GENERAL_CATEGORY,
        }),
        is_event: false,
        not_event_reason: tpl.reason,
        category: GENERAL_CATEGORY,
        photo_score: 5,
        photo_level: 0,
        weight: 0.75,
        label_source: 'bootstrap',
        disagreement: false,
      });
      negatives++;
      bootstrapAdded++;
    }
  }

  const train: OnnxDatasetRecord[] = [];
  const val: OnnxDatasetRecord[] = [];
  for (let i = 0; i < records.length; i++) {
    if (i % 5 === 4) val.push(records[i]);
    else train.push(records[i]);
  }
  if (records.length >= 2 && val.length === 0 && train.length > 1) {
    val.push(train.pop()!);
  }

  const dir = getDatasetsDir(opts.outDir);
  fs.mkdirSync(dir, { recursive: true });
  const trainPath = path.join(dir, 'train.jsonl');
  const valPath = path.join(dir, 'val.jsonl');
  const summaryPath = path.join(dir, 'summary.json');

  fs.writeFileSync(trainPath, train.map((r) => JSON.stringify(r)).join('\n') + (train.length ? '\n' : ''), 'utf8');
  fs.writeFileSync(valPath, val.map((r) => JSON.stringify(r)).join('\n') + (val.length ? '\n' : ''), 'utf8');

  const result: OnnxExportResult = {
    ok: true,
    dir,
    trainPath,
    valPath,
    trainCount: train.length,
    valCount: val.length,
    positives,
    negatives,
    disagreements,
  };
  fs.writeFileSync(
    summaryPath,
    JSON.stringify({ ...result, bootstrapNegativesAdded: bootstrapAdded, generatedAt: new Date().toISOString() }, null, 2),
    'utf8',
  );

  return result;
}
