/**
 * OpenCode Zen (`https://opencode.ai/zen/v1`).
 *
 * Exposes System One decision models (`jev-1.13`, `jev-1.13-free`, etc.) at
 * `POST /zen/v1/systemone` alongside OpenAI-compatible chat completions.
 */
import type { DecisionRequest, JsonRequest, LlmService, Provider, TextRequest } from '../types.js';
import { resolveModelsUrl, resolveSystemOneUrl, sendSystemOne } from '../systemone.js';
import { getOnce, httpError, isOk, parseReply } from '../util.js';
import { openaiProvider } from './openai.js';

export const OPENCODE_DEFAULT_BASE = 'https://opencode.ai/zen/v1';
const LIST_TIMEOUT_MS = 10_000;

const baseOf = (s: LlmService): string => (s.baseUrl.trim() || OPENCODE_DEFAULT_BASE).replace(/\/+$/, '');

function headersOf(s: LlmService): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(s.apiKey.trim() ? { Authorization: `Bearer ${s.apiKey.trim()}` } : {}),
  };
}

function asOpenAiService(s: LlmService): LlmService {
  return { ...s, baseUrl: baseOf(s) };
}

export const opencodeProvider: Provider = {
  async listModels(s) {
    const modelsUrl = resolveModelsUrl(s.baseUrl, OPENCODE_DEFAULT_BASE);
    const reply = await getOnce(modelsUrl, headersOf(s), LIST_TIMEOUT_MS, baseOf(s));
    // Some Zen / gateway mirrors expose /systemone without a /models listing route.
    if (reply.status === 404 || reply.status === 405) return [];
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
    return sendSystemOne({
      url: resolveSystemOneUrl(s.baseUrl, OPENCODE_DEFAULT_BASE),
      headers: headersOf(s),
      model: s.model,
      request: r,
      what: baseOf(s),
    });
  },
};
