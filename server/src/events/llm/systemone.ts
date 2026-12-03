/**
 * Shared System One / Decisions API client.
 *
 * Non-generative decision models (TypeSafe Jev, Bespoke Nimble, Together Tev1,
 * Cloudflare Clef, Microsoft Decision-1, etc.) all speak the same structured
 * decision protocol: send a `state` and typed `questions` (`noul`, `choice`,
 * `score`), and get back calibrated probabilities rather than free-form text.
 *
 * Used by:
 * - OpenRouter (`https://openrouter.ai/api/v1/systemone` or `/api/alpha/decisions`)
 * - OpenCode Zen (`https://opencode.ai/zen/v1/systemone`)
 * - Local Ollama (`http://localhost:11434/v1/systemone`)
 * - Any local or hosted System One / Decisions-compatible gateway
 */
import {
  LlmError,
  type ChoiceAnswer,
  type DecisionAnswer,
  type DecisionQuestion,
  type DecisionRequest,
  type DecisionResponse,
  type NoulAnswer,
  type ScoreAnswer,
} from './types.js';
import { httpError, isOk, isRecord, parseReply, sendWithRetries } from './util.js';

const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

/**
 * Resolve a configured base URL into the concrete System One / Decisions POST endpoint.
 *
 * Accepts:
 * - Full decision endpoints (`.../systemone`, `.../decisions`) verbatim
 * - Versioned API roots (`.../v1`, `.../zen/v1`, `.../api/v1`) -> appends `/systemone`
 * - Bare host roots (`http://localhost:11434`, `http://127.0.0.1:8080`) -> appends `/v1/systemone`
 */
export function resolveSystemOneUrl(baseUrl: string, defaultBase: string): string {
  const clean = (baseUrl.trim() || defaultBase).replace(/\/+$/, '');
  if (/\/(systemone|decisions)$/i.test(clean)) return clean;
  if (/\/(v\d+(?:beta|alpha)?|alpha)$/i.test(clean)) return `${clean}/systemone`;
  return `${clean}/v1/systemone`;
}

/**
 * Derive a `/models` listing URL from a System One / API base URL.
 */
export function resolveModelsUrl(baseUrl: string, defaultBase: string): string {
  const clean = (baseUrl.trim() || defaultBase).replace(/\/+$/, '');
  if (/\/(systemone|decisions)$/i.test(clean)) {
    return clean.replace(/\/(systemone|decisions)$/i, '/models');
  }
  if (/\/(v\d+(?:beta|alpha)?|alpha)$/i.test(clean)) return `${clean}/models`;
  return `${clean}/v1/models`;
}

export interface SystemOneCallOptions {
  url: string;
  /** Alternate endpoint to try once if the primary endpoint answers 404/405. */
  fallbackUrl?: string;
  headers: Record<string, string>;
  model: string;
  request: DecisionRequest;
  /** Optional Ollama-style keep_alive duration (e.g. "10m"). */
  keepAlive?: string;
  /** Human-readable server label for connection error messages. */
  what: string;
}

export function buildSystemOneBody(
  model: string,
  request: DecisionRequest,
  keepAlive?: string,
): Record<string, unknown> {
  return {
    model,
    state: request.state,
    questions: request.questions,
    ...(keepAlive ? { keep_alive: keepAlive } : {}),
  };
}

function numberOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function readProbabilities(raw: unknown): Record<string, number> {
  if (!isRecord(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    const n = numberOf(v);
    if (n !== undefined) out[k] = n;
  }
  return out;
}

function scoreLevelKeys(question: DecisionQuestion | undefined): string[] {
  if (!question || question.type !== 'score') return [];
  if (Array.isArray(question.criteria)) return question.criteria;
  return Object.keys(question.criteria);
}

function normalizeNoul(raw: unknown): NoulAnswer {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const probability = clamp01(raw);
    return { type: 'noul', probability, value: probability >= 0.5 };
  }
  if (typeof raw === 'boolean') {
    return { type: 'noul', probability: raw ? 1 : 0, value: raw };
  }
  if (!isRecord(raw)) {
    throw new LlmError('decision model returned an unreadable noul answer');
  }
  const prob =
    numberOf(raw.noul) ??
    numberOf(raw.probability) ??
    numberOf(raw.yes) ??
    (isRecord(raw.probabilities) ? numberOf(raw.probabilities.true ?? raw.probabilities.yes) : undefined);
  if (prob === undefined) {
    if (typeof raw.value === 'boolean') {
      return { type: 'noul', probability: raw.value ? 1 : 0, value: raw.value, confidence: numberOf(raw.confidence) };
    }
    throw new LlmError('decision model omitted probability on noul answer');
  }
  const probability = clamp01(prob);
  const confidence = numberOf(raw.confidence);
  return {
    type: 'noul',
    probability,
    value: probability >= 0.5,
    ...(confidence !== undefined ? { confidence } : {}),
  };
}

function normalizeChoice(raw: unknown): ChoiceAnswer {
  if (typeof raw === 'string' && raw.trim()) {
    return { type: 'choice', choice: raw.trim(), probabilities: { [raw.trim()]: 1 } };
  }
  if (!isRecord(raw)) {
    throw new LlmError('decision model returned an unreadable choice answer');
  }
  const probabilities = readProbabilities(raw.probabilities);
  let choice =
    (typeof raw.choice === 'string' && raw.choice.trim()) ||
    (typeof raw.selected === 'string' && raw.selected.trim()) ||
    (typeof raw.label === 'string' && raw.label.trim()) ||
    '';

  if (!choice) {
    // Pick the option with the highest probability when the server returns only the distribution.
    let bestProb = -1;
    for (const [k, p] of Object.entries(probabilities)) {
      if (p > bestProb) {
        bestProb = p;
        choice = k;
      }
    }
  }
  if (!choice) throw new LlmError('decision model returned no selected choice');
  const confidence = numberOf(raw.confidence);
  return {
    type: 'choice',
    choice,
    probabilities,
    ...(confidence !== undefined ? { confidence } : {}),
  };
}

function normalizeScore(raw: unknown, question: DecisionQuestion | undefined): ScoreAnswer {
  const levels = scoreLevelKeys(question);
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const denom = levels.length > 1 ? levels.length - 1 : 1;
    const normalized = raw <= 1 && raw >= 0 && denom === 1 ? raw : clamp01(raw / denom);
    return { type: 'score', score: raw, normalized, probabilities: {} };
  }
  if (!isRecord(raw)) {
    throw new LlmError('decision model returned an unreadable score answer');
  }
  const probabilities = readProbabilities(raw.probabilities);
  const rawScore = numberOf(raw.score) ?? numberOf(raw.position) ?? numberOf(raw.value);

  // Prefer computing normalized position directly from the ordered level probability
  // distribution when available — this is invariant to 0-based vs 1-based score indexing.
  let normalized: number | undefined;
  const probEntries = Object.entries(probabilities);
  if (probEntries.length >= 2) {
    let weighted = 0;
    let total = 0;
    // Match named levels first if keys match the question criteria.
    const namedMatches = levels.length >= 2 && levels.every((k) => k in probabilities);
    if (namedMatches) {
      const denom = levels.length - 1;
      for (let i = 0; i < levels.length; i++) {
        const p = probabilities[levels[i]];
        weighted += p * (i / denom);
        total += p;
      }
    } else {
      // Otherwise check numeric keys ("0","1","2",... or "1","2","3",...).
      const numeric = probEntries
        .map(([k, p]) => ({ idx: Number(k), p }))
        .filter((e) => Number.isFinite(e.idx))
        .sort((a, b) => a.idx - b.idx);
      if (numeric.length >= 2) {
        const minIdx = numeric[0].idx;
        const span = numeric[numeric.length - 1].idx - minIdx;
        if (span > 0) {
          for (const { idx, p } of numeric) {
            weighted += p * ((idx - minIdx) / span);
            total += p;
          }
        }
      }
    }
    if (total > 0) normalized = clamp01(weighted / total);
  }

  const score = rawScore ?? (normalized !== undefined && levels.length > 1 ? normalized * (levels.length - 1) : 0);
  if (normalized === undefined) {
    if (rawScore === undefined) {
      throw new LlmError('decision model omitted score value');
    }
    const maxIndex = Math.max(1, levels.length - 1);
    normalized = clamp01(rawScore / maxIndex);
  }

  const confidence = numberOf(raw.confidence);
  return {
    type: 'score',
    score,
    normalized,
    probabilities,
    ...(confidence !== undefined ? { confidence } : {}),
  };
}

/**
 * Parse a System One / Decisions API JSON response into normalized typed answers.
 */
export function parseSystemOneResponse(
  text: string,
  modelFallback: string,
  questions: Record<string, DecisionQuestion>,
): DecisionResponse {
  const body = parseReply<Record<string, unknown>>(text);
  const rawBag = body.answers ?? body.decisions ?? body.results;

  const rawMap: Record<string, unknown> = {};
  if (isRecord(rawBag)) {
    Object.assign(rawMap, rawBag);
  } else if (Array.isArray(rawBag)) {
    const keys = Object.keys(questions);
    rawBag.forEach((item, i) => {
      if (isRecord(item)) {
        const key =
          (typeof item.id === 'string' && item.id) ||
          (typeof item.key === 'string' && item.key) ||
          (typeof item.name === 'string' && item.name) ||
          keys[i];
        if (key) rawMap[key] = item;
      } else if (keys[i]) {
        rawMap[keys[i]] = item;
      }
    });
  } else {
    throw new LlmError('decision model response contained no answers');
  }

  const answers: Record<string, DecisionAnswer> = {};
  for (const [key, q] of Object.entries(questions)) {
    if (!(key in rawMap)) continue;
    const raw = rawMap[key];
    const reportedType = isRecord(raw) && typeof raw.type === 'string' ? raw.type : q.type;
    if (q.type === 'noul' || reportedType === 'noul') {
      answers[key] = normalizeNoul(raw);
    } else if (q.type === 'choice' || reportedType === 'choice') {
      answers[key] = normalizeChoice(raw);
    } else {
      answers[key] = normalizeScore(raw, q);
    }
  }

  if (Object.keys(answers).length === 0) {
    throw new LlmError('decision model answered none of the requested questions');
  }

  const rawUsage = isRecord(body.usage) ? body.usage : undefined;
  const usage = rawUsage
    ? {
        inputTokens: numberOf(rawUsage.input_tokens ?? rawUsage.prompt_tokens),
        outputTokens: numberOf(rawUsage.output_tokens ?? rawUsage.completion_tokens),
        cost: numberOf(rawUsage.cost),
      }
    : undefined;

  return {
    model: typeof body.model === 'string' && body.model.trim() ? body.model : modelFallback,
    answers,
    ...(usage ? { usage } : {}),
  };
}

/**
 * Send a decision evaluation request to any System One / Decisions API endpoint.
 */
export async function sendSystemOne(opts: SystemOneCallOptions): Promise<DecisionResponse> {
  const deadline = Date.now() + opts.request.timeoutMs;
  const body = JSON.stringify(buildSystemOneBody(opts.model, opts.request, opts.keepAlive));

  let reply = await sendWithRetries(
    opts.url,
    { method: 'POST', headers: opts.headers, body },
    deadline,
    opts.what,
  );

  // Some gateways (e.g. OpenRouter alpha alias) expose `/api/alpha/decisions` alongside `/api/v1/systemone`.
  if ((reply.status === 404 || reply.status === 405) && opts.fallbackUrl && opts.fallbackUrl !== opts.url) {
    reply = await sendWithRetries(
      opts.fallbackUrl,
      { method: 'POST', headers: opts.headers, body },
      deadline,
      opts.what,
    );
  }

  if (!isOk(reply)) throw httpError(reply);
  return parseSystemOneResponse(reply.text, opts.model, opts.request.questions);
}
