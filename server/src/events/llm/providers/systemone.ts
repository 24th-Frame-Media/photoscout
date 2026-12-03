/**
 * Generic System One / Decisions API provider (local or hosted).
 *
 * Works with any local or cloud server implementing the System One / Decisions
 * protocol: TypeSafe direct API, self-hosted Jev / vLLM / SGLang decision
 * servers, local Ollama `/v1/systemone`, FastRouter, Cloudflare, or custom
 * proxies. API key is optional so local servers work with zero credentials.
 */
import { LlmError, type DecisionRequest, type LlmService, type ModelInfo, type Provider } from '../types.js';
import { ollamaUrl } from '../services.js';
import { resolveModelsUrl, resolveSystemOneUrl, sendSystemOne } from '../systemone.js';
import { getOnce, httpError, isOk, parseReply } from '../util.js';

const LIST_TIMEOUT_MS = 8_000;

const defaultBase = (): string => `${ollamaUrl(undefined).replace(/\/+$/, '')}/v1`;

function headersOf(s: LlmService): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(s.apiKey.trim() ? { Authorization: `Bearer ${s.apiKey.trim()}` } : {}),
  };
}

export const systemoneProvider: Provider = {
  async listModels(s): Promise<ModelInfo[]> {
    const def = defaultBase();
    const modelsUrl = resolveModelsUrl(s.baseUrl, def);
    const what = s.baseUrl.trim() || def;
    const reply = await getOnce(modelsUrl, headersOf(s), LIST_TIMEOUT_MS, what);
    if (isOk(reply)) {
      const body = parseReply<{ data?: { id?: unknown; name?: unknown }[]; models?: { name?: unknown; size?: number }[] }>(reply.text);
      if (Array.isArray(body.data)) {
        return body.data.flatMap((m) =>
          typeof m.id === 'string'
            ? [{ name: m.id, size: 0 }]
            : typeof m.name === 'string'
              ? [{ name: m.name, size: 0 }]
              : []
        );
      }
      if (Array.isArray(body.models)) {
        return body.models.flatMap((m) => (typeof m.name === 'string' ? [{ name: m.name, size: m.size ?? 0 }] : []));
      }
      return [];
    }
    // Many dedicated decision servers only expose POST /v1/systemone or /decisions and return 404/405 on /models.
    if (reply.status === 404 || reply.status === 405) return [];
    throw httpError(reply);
  },

  async chatJson() {
    throw new LlmError('System One decision service does not generate text — tick Decisions only');
  },

  async chatText() {
    throw new LlmError('System One decision service does not generate text — tick Decisions only');
  },

  decide(s, r: DecisionRequest) {
    const def = defaultBase();
    return sendSystemOne({
      url: resolveSystemOneUrl(s.baseUrl, def),
      headers: headersOf(s),
      model: s.model,
      request: r,
      what: s.baseUrl.trim() || def,
    });
  },
};
