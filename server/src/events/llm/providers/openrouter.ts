/**
 * OpenRouter (`https://openrouter.ai/api/v1`).
 *
 * Hosts both System One decision models (`typesafe/jev-1.13`, `typesafe/jev-1.14`,
 * `microsoft/microsoft-decision-1.1`, etc.) on `/api/v1/systemone` (and its
 * `/api/alpha/decisions` alias) AND standard chat models on `/api/v1/chat/completions`.
 */
import type { DecisionRequest, JsonRequest, LlmService, Provider, TextRequest } from '../types.js';
import { resolveSystemOneUrl, sendSystemOne } from '../systemone.js';
import { getOnce, httpError, isOk, parseReply } from '../util.js';
import { openaiProvider } from './openai.js';

export const OPENROUTER_DEFAULT_BASE = 'https://openrouter.ai/api/v1';
const OPENROUTER_ALPHA_DECISIONS = 'https://openrouter.ai/api/alpha/decisions';
const LIST_TIMEOUT_MS = 10_000;

const baseOf = (s: LlmService): string => (s.baseUrl.trim() || OPENROUTER_DEFAULT_BASE).replace(/\/+$/, '');

function headersOf(s: LlmService): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'X-Title': 'PhotoScout',
    ...(s.apiKey.trim() ? { Authorization: `Bearer ${s.apiKey.trim()}` } : {}),
  };
}

function asOpenAiService(s: LlmService): LlmService {
  return { ...s, baseUrl: baseOf(s) };
}

export function buildOpenRouterDecisionUrl(s: LlmService): { url: string; fallbackUrl?: string } {
  const url = resolveSystemOneUrl(s.baseUrl, OPENROUTER_DEFAULT_BASE);
  // Only fall back to the OpenRouter alpha alias when targeting OpenRouter itself.
  const isDefaultHost = /^https:\/\/openrouter\.ai\//i.test(url);
  const fallbackUrl = isDefaultHost && !/\/decisions$/i.test(url) ? OPENROUTER_ALPHA_DECISIONS : undefined;
  return { url, fallbackUrl };
}

export const openrouterProvider: Provider = {
  async listModels(s) {
    const base = baseOf(s);
    const reply = await getOnce(`${base}/models`, headersOf(s), LIST_TIMEOUT_MS, base);
    if (!isOk(reply)) throw httpError(reply);
    const body = parseReply<{ data?: { id?: unknown }[] }>(reply.text);
    return (body.data ?? []).flatMap((m) => (typeof m.id === 'string' ? [{ name: m.id, size: 0 }] : []));
  },

  chatJson(s, r: JsonRequest) {
    return openaiProvider.chatJson(asOpenAiService(s), r);
  },

  chatText(s, r: TextRequest) {
    return openaiProvider.chatText(asOpenAiService(s), r);
  },

  decide(s, r: DecisionRequest) {
    const { url, fallbackUrl } = buildOpenRouterDecisionUrl(s);
    return sendSystemOne({
      url,
      fallbackUrl,
      headers: headersOf(s),
      model: s.model,
      request: r,
      what: baseOf(s),
    });
  },
};
