import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type * as OrtTypes from 'onnxruntime-node';
import { NOT_EVENT_REASONS } from '../enrich/decision.js';
import type { EnrichVerdict } from '../enrich/schema.js';
import type { DecisionAnswer, DecisionResponse } from '../llm/types.js';
import { ALL_CATEGORIES, GENERAL_CATEGORY } from '../sources/topics.js';
import type { Settings } from '../sources/types.js';
import { detectVehicleProfile } from '../vehicles.js';

export interface OnnxManifest {
  id?: string;
  name?: string;
  version?: string;
  baseModel?: string;
  createdAt?: string;
  maxLength: number;
  inputNames?: string[];
  outputNames?: {
    isEvent?: string;
    notEventReason?: string;
    category?: string;
    photoAppeal?: string;
  };
  labels: {
    notEventReason: string[];
    category: string[];
  };
  metrics?: Record<string, unknown>;
}

export interface OnnxModelSummary {
  id: string;
  name: string;
  version: string;
  baseModel: string;
  backbone: string;
  createdAt: string;
  trainedAt: string;
  sampleCount: number;
  dir: string;
  modelFile: string;
  quantized: boolean;
  quantization: string;
  sizeBytes: number;
  maxLength: number;
  labels: {
    notEventReason: string[];
    category: string[];
  };
  metrics?: Record<string, unknown>;
  loaded: boolean;
  active: boolean;
  mtimeMs: number;
}

export interface OnnxModelInventory {
  dir: string;
  activeModel: string | null;
  models: OnnxModelSummary[];
}

export interface EventTextInput {
  title?: string;
  venue?: string;
  venueName?: string;
  address?: string;
  source?: string;
  vehicles?: string[] | string;
  disciplines?: string[] | string;
  description?: string;
  category?: string;
  startTime?: string;
}

export interface OnnxScoreResult {
  model: string;
  answers: Record<string, DecisionAnswer>;
  response: DecisionResponse;
  verdict: EnrichVerdict;
  isEventProb: number;
  notEventReason: string;
  category: string;
  categoryConf: number;
  photoScore: number;
  uncertain: boolean;
  latencyMs: number;
}

export interface OnnxPassResult {
  model: string | null;
  scored: number;
  uncertain: number;
  skipped: number;
  avgLatencyMs: number;
}

export class OnnxModelNotFoundError extends Error {}

export interface TokenizerOutput {
  input_ids: number[] | bigint[] | BigInt64Array | Int32Array | { data: ArrayLike<number | bigint> };
  attention_mask: number[] | bigint[] | BigInt64Array | Int32Array | { data: ArrayLike<number | bigint> };
  token_type_ids?: number[] | bigint[] | BigInt64Array | Int32Array | { data: ArrayLike<number | bigint> };
}

export type TokenizerCallable = (
  text: string,
  options: { truncation: boolean; max_length: number; padding: boolean; return_tensor: boolean },
) => TokenizerOutput | Promise<TokenizerOutput>;

export interface OrtSessionLike {
  readonly inputNames: readonly string[];
  readonly outputNames?: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: ArrayLike<number> }>>;
  release(): Promise<void>;
}

export interface OnnxRuntimeAdapter {
  loadTokenizer(bundleDir: string): Promise<TokenizerCallable>;
  createSession(modelPath: string, options: OrtTypes.InferenceSession.SessionOptions): Promise<OrtSessionLike>;
  createTensor(type: 'int64', data: BigInt64Array, dims: readonly number[]): unknown;
}

interface LoadedBundle {
  summary: OnnxModelSummary;
  manifest: OnnxManifest;
  session: OrtSessionLike;
  tokenizer: TokenizerCallable;
  runtime: OnnxRuntimeAdapter;
}

const sessionCache = new Map<string, Promise<LoadedBundle>>();
let runtimeOverride: OnnxRuntimeAdapter | null = null;
let defaultRuntimePromise: Promise<OnnxRuntimeAdapter> | null = null;

/** Swap in a mock ONNX runtime/tokenizer for unit tests. Returns a restore callback. */
export function setOnnxRuntimeForTest(adapter: OnnxRuntimeAdapter | null): () => void {
  const prev = runtimeOverride;
  runtimeOverride = adapter;
  clearOnnxCache();
  return () => {
    runtimeOverride = prev;
    clearOnnxCache();
  };
}

/**
 * Resolve the directory holding ONNX model bundles (`data/models/onnx` in production,
 * or under test scratch dirs when `EVENT_SCOUT_DATA` / `NODE_TEST_CONTEXT` is set).
 */
export function getOnnxDir(): string {
  const envDir = process.env.PHOTOSCOUT_ONNX_DIR?.trim();
  if (envDir) return path.resolve(envDir);
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR, 'models', 'onnx');
  if (process.env.EVENT_SCOUT_DATA) return path.resolve(process.env.EVENT_SCOUT_DATA, 'models', 'onnx');
  if (process.env.NODE_TEST_CONTEXT) return path.join(os.tmpdir(), 'photoscout-events-test', 'models', 'onnx');
  return path.resolve(import.meta.dirname, '../../../../data', 'models', 'onnx');
}

function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out = value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((s) => s.trim());
  return out.length > 0 ? out : null;
}

function parseManifest(raw: unknown, id: string, mtimeMs: number): OnnxManifest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const labelsRaw = obj.labels;
  if (!labelsRaw || typeof labelsRaw !== 'object' || Array.isArray(labelsRaw)) return null;
  const labelsObj = labelsRaw as Record<string, unknown>;

  const notEventReason = asStringArray(
    labelsObj.notEventReason ?? labelsObj.notEventReasons ?? labelsObj.not_event_reason,
  );
  const category = asStringArray(labelsObj.category ?? labelsObj.categories);
  if (!notEventReason || !category) return null;

  const maxLengthRaw = Number(obj.maxLength ?? obj.max_length ?? 256);
  const maxLength = Number.isFinite(maxLengthRaw) && maxLengthRaw > 0 ? Math.floor(maxLengthRaw) : 256;
  const inputNames = asStringArray(obj.inputNames ?? obj.input_names ?? obj.inputs) ?? undefined;
  const outRaw = obj.outputNames ?? obj.output_names ?? obj.outputs;
  const outputNames = outRaw && typeof outRaw === 'object' && !Array.isArray(outRaw)
    ? {
        isEvent: typeof (outRaw as Record<string, unknown>).isEvent === 'string'
          ? ((outRaw as Record<string, unknown>).isEvent as string)
          : typeof (outRaw as Record<string, unknown>).is_event === 'string'
            ? ((outRaw as Record<string, unknown>).is_event as string)
            : undefined,
        notEventReason: typeof (outRaw as Record<string, unknown>).notEventReason === 'string'
          ? ((outRaw as Record<string, unknown>).notEventReason as string)
          : typeof (outRaw as Record<string, unknown>).not_event_reason === 'string'
            ? ((outRaw as Record<string, unknown>).not_event_reason as string)
            : undefined,
        category: typeof (outRaw as Record<string, unknown>).category === 'string'
          ? ((outRaw as Record<string, unknown>).category as string)
          : undefined,
        photoAppeal: typeof (outRaw as Record<string, unknown>).photoAppeal === 'string'
          ? ((outRaw as Record<string, unknown>).photoAppeal as string)
          : typeof (outRaw as Record<string, unknown>).photo_appeal === 'string'
            ? ((outRaw as Record<string, unknown>).photo_appeal as string)
            : undefined,
      }
    : undefined;

  const baseModelRaw = obj.backbone ?? obj.baseModel ?? obj.base_model;
  const createdRaw = obj.trainedAt ?? obj.createdAt ?? obj.created_at;

  return {
    id: typeof (obj.id ?? obj.modelId) === 'string' && String(obj.id ?? obj.modelId).trim()
      ? String(obj.id ?? obj.modelId).trim()
      : id,
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : id,
    version: typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim() : '1.0.0',
    baseModel: typeof baseModelRaw === 'string' ? baseModelRaw.trim() : '',
    createdAt: typeof createdRaw === 'string'
      ? createdRaw.trim()
      : new Date(mtimeMs).toISOString(),
    maxLength,
    inputNames,
    outputNames,
    labels: { notEventReason, category },
    metrics: obj.metrics && typeof obj.metrics === 'object' && !Array.isArray(obj.metrics)
      ? (obj.metrics as Record<string, unknown>)
      : undefined,
  };
}

function readBundleEntry(rootDir: string, dirName: string): { summary: OnnxModelSummary; manifest: OnnxManifest } | null {
  const bundleDir = path.join(rootDir, dirName);
  try {
    if (!fs.statSync(bundleDir).isDirectory()) return null;
  } catch {
    return null;
  }

  const manifestPath = path.join(bundleDir, 'manifest.json');
  const tokenizerPath = path.join(bundleDir, 'tokenizer.json');
  if (!fs.existsSync(manifestPath) || !fs.existsSync(tokenizerPath)) return null;

  const int8Path = path.join(bundleDir, 'model.int8.onnx');
  const fp32Path = path.join(bundleDir, 'model.onnx');
  const modelFile = fs.existsSync(int8Path) ? 'model.int8.onnx' : fs.existsSync(fp32Path) ? 'model.onnx' : '';
  if (!modelFile) return null;

  const modelPath = path.join(bundleDir, modelFile);
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }

  const modelStat = fs.statSync(modelPath);
  const manifestStat = fs.statSync(manifestPath);
  const mtimeMs = Math.max(modelStat.mtimeMs, manifestStat.mtimeMs);
  const manifest = parseManifest(manifestJson, dirName, mtimeMs);
  if (!manifest) return null;

  const rawObj = manifestJson as Record<string, unknown>;
  const metricsObj = manifest.metrics ?? {};
  const trainRows = Number(metricsObj.trainRows ?? 0);
  const valRows = Number(metricsObj.valRows ?? 0);
  const sampleCountRaw = Number(rawObj.sampleCount ?? (trainRows + valRows));
  const sampleCount = Number.isFinite(sampleCountRaw) && sampleCountRaw >= 0 ? Math.floor(sampleCountRaw) : 0;
  const quantized = modelFile === 'model.int8.onnx';
  const quantization = typeof rawObj.quantization === 'string' && rawObj.quantization.trim()
    ? rawObj.quantization.trim()
    : quantized ? 'int8' : 'fp32';
  const createdAt = manifest.createdAt ?? new Date(mtimeMs).toISOString();
  const baseModel = manifest.baseModel ?? '';
  const cacheKey = `${bundleDir}::${modelPath}::${mtimeMs}`;

  return {
    manifest,
    summary: {
      id: dirName,
      name: manifest.name ?? dirName,
      version: manifest.version ?? '1.0.0',
      baseModel,
      backbone: baseModel,
      createdAt,
      trainedAt: createdAt,
      sampleCount,
      dir: bundleDir,
      modelFile,
      quantized,
      quantization,
      sizeBytes: modelStat.size,
      maxLength: manifest.maxLength,
      labels: manifest.labels,
      ...(manifest.metrics ? { metrics: manifest.metrics } : {}),
      loaded: sessionCache.has(cacheKey),
      active: false,
      mtimeMs,
    },
  };
}

/** Scan `data/models/onnx/` subdirectories for valid ONNX bundles, newest first. */
export function listOnnxModels(activeModelSetting?: string): OnnxModelInventory {
  const dir = getOnnxDir();
  if (!fs.existsSync(dir)) {
    return { dir, activeModel: null, models: [] };
  }

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const models: OnnxModelSummary[] = [];
  for (const entry of entries) {
    const parsed = readBundleEntry(dir, entry.name);
    if (parsed) models.push(parsed.summary);
  }

  models.sort((a, b) => {
    const tA = Date.parse(a.createdAt);
    const tB = Date.parse(b.createdAt);
    const validA = Number.isFinite(tA);
    const validB = Number.isFinite(tB);
    if (validA && validB && tA !== tB) return tB - tA;
    if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return b.id.localeCompare(a.id);
  });

  const requested = (activeModelSetting ?? '').trim();
  let activeModel: string | null = null;
  if (models.length > 0) {
    if (requested) {
      activeModel = models.find((m) => m.id === requested || m.name === requested)?.id ?? null;
    } else {
      activeModel = models[0].id;
    }
  }

  for (const m of models) {
    m.active = activeModel !== null && m.id === activeModel;
  }

  return { dir, activeModel, models };
}

/** Release and clear all cached ONNX inference sessions and tokenizers. */
export function clearOnnxCache(): number {
  const count = sessionCache.size;
  for (const pending of sessionCache.values()) {
    void pending.then((bundle) => bundle.session.release().catch(() => {})).catch(() => {});
  }
  sessionCache.clear();
  return count;
}

async function getDefaultRuntime(): Promise<OnnxRuntimeAdapter> {
  if (!defaultRuntimePromise) {
    defaultRuntimePromise = (async (): Promise<OnnxRuntimeAdapter> => {
      // Import @huggingface/transformers BEFORE resolving onnxruntime-node so both share the
      // same libonnxruntime.so.1 version (transformers pins 1.30.0 while root has 1.31.1).
      const transformers = await import('@huggingface/transformers');
      const req = createRequire(import.meta.url);
      let ortPath = 'onnxruntime-node';
      try {
        ortPath = createRequire(req.resolve('@huggingface/transformers')).resolve('onnxruntime-node');
      } catch {
        // Fall back to top-level onnxruntime-node when deduped.
      }
      const ort = req(ortPath) as typeof OrtTypes;
      return {
        loadTokenizer: async (bundleDir: string) => {
          const tok = await transformers.AutoTokenizer.from_pretrained(bundleDir, { local_files_only: true });
          return tok as unknown as TokenizerCallable;
        },
        createSession: (modelPath: string, options: OrtTypes.InferenceSession.SessionOptions) =>
          ort.InferenceSession.create(modelPath, options) as Promise<OrtSessionLike>,
        createTensor: (type: 'int64', data: BigInt64Array, dims: readonly number[]) => new ort.Tensor(type, data, dims),
      };
    })().catch((err) => {
      defaultRuntimePromise = null;
      throw err;
    });
  }
  return defaultRuntimePromise;
}

async function getRuntime(): Promise<OnnxRuntimeAdapter> {
  return runtimeOverride ?? getDefaultRuntime();
}

function resolveBundle(modelIdOverride?: string, activeModelSetting?: string): { summary: OnnxModelSummary; manifest: OnnxManifest } | null {
  const target = (modelIdOverride ?? activeModelSetting ?? '').trim();
  const inv = listOnnxModels(target);
  if (!inv.activeModel) return null;
  const parsed = readBundleEntry(inv.dir, inv.activeModel);
  return parsed;
}

async function loadBundle(modelIdOverride?: string, activeModelSetting?: string): Promise<LoadedBundle> {
  const resolved = resolveBundle(modelIdOverride, activeModelSetting);
  if (!resolved) {
    const wanted = (modelIdOverride ?? activeModelSetting ?? '').trim();
    throw new OnnxModelNotFoundError(wanted ? `ONNX model bundle "${wanted}" not found` : 'No valid ONNX model bundle installed');
  }
  const cacheKey = `${resolved.summary.dir}:${resolved.summary.modelFile}:${runtimeOverride ? 'test' : 'prod'}`;
  const cached = sessionCache.get(cacheKey);
  if (cached) return cached;

  const loading = (async (): Promise<LoadedBundle> => {
    const runtime = await getRuntime();
    const modelPath = path.join(resolved.summary.dir, resolved.summary.modelFile);
    const intraOpNumThreads = Math.max(1, Math.min(4, os.cpus().length || 1));
    const [session, tokenizer] = await Promise.all([
      runtime.createSession(modelPath, { executionProviders: ['cpu'], intraOpNumThreads }),
      runtime.loadTokenizer(resolved.summary.dir),
    ]);
    return {
      summary: resolved.summary,
      manifest: resolved.manifest,
      session,
      tokenizer,
      runtime,
    };
  })().catch((err) => {
    sessionCache.delete(cacheKey);
    throw err;
  });

  sessionCache.set(cacheKey, loading);
  return loading;
}

function cleanField(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return !trimmed || trimmed === '(none given)' ? '' : trimmed;
}

function listField(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value.split(',').map((v) => v.trim()).filter(Boolean);
  }
  return [];
}

/**
 * Canonical text formatting shared between ONNX training export and CPU inference.
 *
 * Format:
 *   Title: ...
 *   Venue: ...
 *   Address: ...
 *   Source: ...
 *   [Vehicles: ...]
 *   [Disciplines: ...]
 *   Description: ...
 */
export function formatEventText(state: EventTextInput | string | unknown): string {
  if (typeof state === 'string') return state;
  if (!state || typeof state !== 'object') return '';

  const s = state as Record<string, unknown>;
  const title = cleanField(s.title) || '(none)';
  const rawVenue = cleanField(s.venueName ?? s.venue);
  const venue = rawVenue || '(none)';
  const address = cleanField(s.address) || '(none)';
  const source = cleanField(s.source) || '(none)';
  const rawDesc = cleanField(s.description);
  const description = rawDesc ? rawDesc.slice(0, 1500) : '(none)';

  let vehicles: string[];
  let disciplines: string[];
  if (s.vehicles !== undefined || s.disciplines !== undefined) {
    vehicles = listField(s.vehicles);
    disciplines = listField(s.disciplines);
  } else {
    const profile = detectVehicleProfile(
      title === '(none)' ? '' : title,
      rawDesc,
      rawVenue,
      cleanField(s.category),
    );
    vehicles = profile.vehicles;
    disciplines = profile.disciplines;
  }

  const lines = [
    `Title: ${title}`,
    `Venue: ${venue}`,
    `Address: ${address}`,
    `Source: ${source}`,
  ];
  if (vehicles.length > 0) lines.push(`Vehicles: ${vehicles.join(', ')}`);
  if (disciplines.length > 0) lines.push(`Disciplines: ${disciplines.join(', ')}`);
  lines.push(`Description: ${description}`);
  return lines.join('\n');
}

function toBigIntArray(values: TokenizerOutput['input_ids']): BigInt64Array {
  if (values instanceof BigInt64Array) return values;
  if (Array.isArray(values)) {
    const out = new BigInt64Array(values.length);
    for (let i = 0; i < values.length; i++) out[i] = BigInt(values[i]);
    return out;
  }
  if (ArrayBuffer.isView(values)) {
    const view = values as unknown as ArrayLike<number | bigint>;
    const out = new BigInt64Array(view.length);
    for (let i = 0; i < view.length; i++) out[i] = BigInt(view[i]);
    return out;
  }
  const data = (values as { data: ArrayLike<number | bigint> }).data;
  const out = new BigInt64Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = BigInt(data[i]);
  return out;
}

function sigmoid(x: number): number {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

function softmax(logits: ArrayLike<number>): number[] {
  const n = logits.length;
  if (n === 0) return [];
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = Number(logits[i]);
    if (v > max) max = v;
  }
  const exps = new Array<number>(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const e = Math.exp(Number(logits[i]) - max);
    exps[i] = e;
    sum += e;
  }
  if (sum <= 0) return exps.map(() => 1 / n);
  return exps.map((e) => e / sum);
}

function argmax(probs: number[]): { index: number; value: number } {
  let bestIdx = 0;
  let bestVal = probs[0] ?? 0;
  for (let i = 1; i < probs.length; i++) {
    if (probs[i] > bestVal) {
      bestVal = probs[i];
      bestIdx = i;
    }
  }
  return { index: bestIdx, value: bestVal };
}

function toNumArray(tensor: { data: ArrayLike<number> } | undefined, fallbackLen: number): number[] {
  if (!tensor) return new Array<number>(fallbackLen).fill(0);
  return Array.from(tensor.data, Number);
}

export function isOnnxUncertain(isEventProb: number, categoryConf: number, settings: Partial<Settings>): boolean {
  const low = settings.onnxUncertainLow ?? 0.30;
  const high = settings.onnxUncertainHigh ?? 0.70;
  const minConf = settings.onnxCategoryMinConf ?? 0.65;
  const isEvent = isEventProb >= 0.5;
  return (isEventProb >= low && isEventProb <= high) || (isEvent && categoryConf < minConf);
}

export function humanNotEventReason(reasonKey: string): string {
  const clean = reasonKey.trim();
  if (!clean || clean === 'event') return 'not an event';
  return NOT_EVENT_REASONS[clean] ?? clean;
}

async function scoreWithLoadedBundle(
  bundle: LoadedBundle,
  input: EventTextInput | string,
  settings: Partial<Settings>,
): Promise<OnnxScoreResult> {
  const started = performance.now();
  const text = formatEventText(input);
  const encoded = await bundle.tokenizer(text, {
    truncation: true,
    max_length: bundle.manifest.maxLength,
    padding: false,
    return_tensor: false,
  });

  const inputIds = toBigIntArray(encoded.input_ids);
  const attentionMask = toBigIntArray(encoded.attention_mask);
  const seqLen = inputIds.length;
  const feeds: Record<string, unknown> = {
    input_ids: bundle.runtime.createTensor('int64', inputIds, [1, seqLen]),
    attention_mask: bundle.runtime.createTensor('int64', attentionMask, [1, seqLen]),
  };

  const sessionInputs = bundle.session.inputNames;
  const manifestInputs = bundle.manifest.inputNames;
  const wantsTokenTypeIds = sessionInputs.length > 0
    ? sessionInputs.includes('token_type_ids')
    : (manifestInputs?.includes('token_type_ids') ?? false);
  if (wantsTokenTypeIds) {
    const tti = encoded.token_type_ids
      ? toBigIntArray(encoded.token_type_ids)
      : new BigInt64Array(seqLen);
    feeds.token_type_ids = bundle.runtime.createTensor('int64', tti, [1, seqLen]);
  }

  const outputs = await bundle.session.run(feeds);
  const outNames = bundle.manifest.outputNames;

  const isEventTensor = outputs[outNames?.isEvent ?? 'is_event_logits'] ?? outputs.is_event_logits ?? outputs.logits;
  const isEventRaw = toNumArray(isEventTensor, 1);
  const isEventProb = isEventRaw.length >= 2 ? softmax(isEventRaw.slice(0, 2))[1] : sigmoid(isEventRaw[0] ?? 0);
  const isEvent = isEventProb >= 0.5;

  const reasonLabels = bundle.manifest.labels.notEventReason;
  const reasonTensor = outputs[outNames?.notEventReason ?? 'not_event_reason_logits'] ?? outputs.not_event_reason_logits;
  const reasonProbsArr = softmax(toNumArray(reasonTensor, reasonLabels.length).slice(0, reasonLabels.length));
  const bestReason = argmax(reasonProbsArr);
  const reasonKey = reasonLabels[bestReason.index] ?? 'other';
  const reasonProbs: Record<string, number> = {};
  for (let i = 0; i < reasonLabels.length; i++) reasonProbs[reasonLabels[i]] = reasonProbsArr[i] ?? 0;

  const categoryLabels = bundle.manifest.labels.category;
  const catTensor = outputs[outNames?.category ?? 'category_logits'] ?? outputs.category_logits;
  const catProbsArr = softmax(toNumArray(catTensor, categoryLabels.length).slice(0, categoryLabels.length));
  const bestCat = argmax(catProbsArr);
  const rawCat = categoryLabels[bestCat.index] ?? GENERAL_CATEGORY;
  const category = ALL_CATEGORIES.find((c) => c.toLowerCase() === rawCat.toLowerCase()) ?? rawCat;
  const categoryConf = bestCat.value;
  const catProbs: Record<string, number> = {};
  for (let i = 0; i < categoryLabels.length; i++) catProbs[categoryLabels[i]] = catProbsArr[i] ?? 0;

  const scoreTensor = outputs[outNames?.photoAppeal ?? 'photo_appeal_logits'] ?? outputs.photo_appeal_logits;
  const scoreRaw = toNumArray(scoreTensor, 5);
  const scoreProbsArr = softmax(scoreRaw.slice(0, Math.min(5, scoreRaw.length || 5)));
  const bestScoreLevel = argmax(scoreProbsArr);
  const denom = Math.max(1, scoreProbsArr.length - 1);
  let expected = 0;
  const scoreProbs: Record<string, number> = {};
  for (let i = 0; i < scoreProbsArr.length; i++) {
    expected += i * scoreProbsArr[i];
    scoreProbs[String(i)] = scoreProbsArr[i];
  }
  const normalized = Math.max(0, Math.min(1, expected / denom));
  const photoScore = Math.max(0, Math.min(100, Math.round(normalized * 100)));

  const uncertain = isOnnxUncertain(isEventProb, categoryConf, settings);
  const notEvent = isEvent ? '' : humanNotEventReason(reasonKey);
  const latencyMs = Math.round((performance.now() - started) * 100) / 100;

  const answers: Record<string, DecisionAnswer> = {
    is_event: {
      type: 'noul',
      probability: isEventProb,
      value: isEvent,
      confidence: Math.abs(isEventProb - 0.5) * 2,
    },
    not_event_reason: {
      type: 'choice',
      choice: reasonKey,
      probabilities: reasonProbs,
      confidence: bestReason.value,
    },
    category: {
      type: 'choice',
      choice: category,
      probabilities: catProbs,
      confidence: categoryConf,
    },
    photo_appeal: {
      type: 'score',
      score: expected,
      normalized,
      probabilities: scoreProbs,
      confidence: bestScoreLevel.value,
    },
  };

  const response: DecisionResponse = { model: bundle.summary.id, answers };
  const verdict: EnrichVerdict = { notEvent, category, photoScore };

  return {
    model: bundle.summary.id,
    answers,
    response,
    verdict,
    isEventProb,
    notEventReason: notEvent,
    category,
    categoryConf,
    photoScore,
    uncertain,
    latencyMs,
  };
}

/** Score a single event or decision state on local CPU using the active/requested ONNX bundle. */
export async function scoreEventWithOnnx(
  input: EventTextInput | string,
  settings: Partial<Settings>,
  modelIdOverride?: string,
): Promise<OnnxScoreResult> {
  const bundle = await loadBundle(modelIdOverride, settings.onnxModel);
  return scoreWithLoadedBundle(bundle, input, settings);
}

/** Deterministic fingerprint of canonical event text + ONNX model id. */
export function onnxContentHash(input: EventTextInput, modelId: string): string {
  return crypto.createHash('sha1').update(`${modelId}\n${formatEventText(input)}`).digest('hex');
}

/**
 * Run the always-on local CPU ONNX pass over non-archived events missing or stale in `event_onnx`.
 * Gracefully returns `{ model: null, scored: 0, ... }` when no ONNX model bundle is installed.
 */
export async function runOnnxPass(
  db: DatabaseSync,
  settings: Partial<Settings>,
  opts: { force?: boolean; limit?: number } = {},
): Promise<OnnxPassResult> {
  const resolved = resolveBundle(undefined, settings.onnxModel);
  if (!resolved) {
    return { model: null, scored: 0, uncertain: 0, skipped: 0, avgLatencyMs: 0 };
  }

  const bundle = await loadBundle(resolved.summary.id, settings.onnxModel);
  const rows = db
    .prepare(
      `SELECT e.id, e.title, e.description, e.venue_name, e.address, e.category,
              e.start_time, e.source,
              o.content_hash AS onnx_hash
         FROM events e
         LEFT JOIN event_onnx o ON o.event_id = CAST(e.id AS TEXT)
        WHERE e.archived = 0
        ORDER BY e.first_seen_at DESC, e.id DESC`,
    )
    .all() as unknown as {
      id: number;
      title: string;
      description: string;
      venue_name: string;
      address: string;
      category: string;
      start_time: string;
      source: string;
      onnx_hash: string | null;
    }[];

  const upsert = db.prepare(`
    INSERT INTO event_onnx (
      event_id, content_hash, model, is_event_prob, not_event_reason,
      category, category_conf, photo_score, uncertain, latency_ms, ran_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(event_id) DO UPDATE SET
      content_hash = excluded.content_hash,
      model = excluded.model,
      is_event_prob = excluded.is_event_prob,
      not_event_reason = excluded.not_event_reason,
      category = excluded.category,
      category_conf = excluded.category_conf,
      photo_score = excluded.photo_score,
      uncertain = excluded.uncertain,
      latency_ms = excluded.latency_ms,
      ran_at = excluded.ran_at
  `);

  let scored = 0;
  let uncertain = 0;
  let skipped = 0;
  let totalLatency = 0;
  const maxLimit = opts.limit !== undefined && opts.limit > 0 ? Math.floor(opts.limit) : Number.MAX_SAFE_INTEGER;

  for (const row of rows) {
    const input: EventTextInput = {
      title: row.title,
      description: row.description ?? '',
      venueName: row.venue_name ?? '',
      address: row.address ?? '',
      category: row.category ?? '',
      startTime: row.start_time,
      source: row.source,
    };
    const hash = onnxContentHash(input, bundle.summary.id);
    if (!opts.force && row.onnx_hash === hash) {
      skipped++;
      continue;
    }
    if (scored >= maxLimit) break;

    const result = await scoreWithLoadedBundle(bundle, input, settings);
    upsert.run(
      String(row.id),
      hash,
      result.model,
      result.isEventProb,
      result.notEventReason,
      result.category,
      result.categoryConf,
      result.photoScore,
      result.uncertain ? 1 : 0,
      result.latencyMs,
      Date.now(),
    );
    scored++;
    if (result.uncertain) uncertain++;
    totalLatency += result.latencyMs;
  }

  return {
    model: bundle.summary.id,
    scored,
    uncertain,
    skipped,
    avgLatencyMs: scored > 0 ? Math.round((totalLatency / scored) * 100) / 100 : 0,
  };
}
