/**
 * TokenRouter (`https://api.tokenrouter.io/v1`).
 *
 * One OpenAI-compatible key and endpoint in front of several model families:
 * `deepseek/...`, `anthropic:...`, `openai:...`, `gemini:...`, and the
 * `auto:balance` router. Chat completions and `/models` only; TokenRouter does
 * not expose the System One decisions API.
 */
import type { JsonRequest, LlmService, Provider, TextRequest } from '../types.js';
import { getOnce, httpError, isOk, parseReply } from '../util.js';
import { openaiProvider } from './openai.js';

export const TOKENROUTER_DEFAULT_BASE = 'https://api.tokenrouter.io/v1';
const LIST_TIMEOUT_MS = 10_000;

const baseOf = (s: LlmService): string => (s.baseUrl.trim() || TOKENROUTER_DEFAULT_BASE).replace(/\/+$/, '');

/** The key travels in this header only; it is never put in a URL or a message. */
function headersOf(s: LlmService): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(s.apiKey.trim() ? { Authorization: `Bearer ${s.apiKey.trim()}` } : {}),
  };
}

function asOpenAiService(s: LlmService): LlmService {
  return { ...s, baseUrl: baseOf(s) };
}

export const tokenrouterProvider: Provider = {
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
};
