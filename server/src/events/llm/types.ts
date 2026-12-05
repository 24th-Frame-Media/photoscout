/**
 * The shapes every model service is spoken to through.
 *
 * A service is one configured place to ask a model something: a local Ollama,
 * OpenRouter, OpenCode, a System One decision endpoint, an OpenAI-compatible
 * server, Claude or Gemini. The router picks among the services that have a
 * given role, and each provider turns a request into its own wire format.
 * Nothing outside this folder should know which is which.
 */

/**
 * What a service is used for.
 * - `text`: the listing pass and the importer (generative JSON).
 * - `vision`: flyers.
 * - `chat`: the Matrix bot.
 * - `decision`: non-generative System One decision models (Jev, Nimble, Tev1…)
 *   for fast probabilistic vetting, categorisation and photo-appeal scoring.
 */
export type LlmRole = 'text' | 'vision' | 'chat' | 'decision';
export const LLM_ROLES: readonly LlmRole[] = ['text', 'vision', 'chat', 'decision'];

export type ProviderId =
  | 'ollama'
  | 'openrouter'
  | 'opencode'
  | 'systemone'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'tokenrouter';

export const PROVIDER_IDS: readonly ProviderId[] = [
  'ollama',
  'openrouter',
  'opencode',
  'systemone',
  'openai',
  'anthropic',
  'gemini',
  'tokenrouter',
];

/** Providers that can speak the System One / Decisions API (`POST .../systemone` or `/decisions`). */
export const DECISION_PROVIDERS: ReadonlySet<ProviderId> = new Set([
  'ollama',
  'openrouter',
  'opencode',
  'systemone',
  'openai',
]);

/** Which service takes the next request when several can do the same job. */
export type LlmStrategy = 'least_busy' | 'round_robin' | 'random';
export const LLM_STRATEGIES: readonly LlmStrategy[] = ['least_busy', 'round_robin', 'random'];

export interface LlmService {
  id: string;
  label: string;
  provider: ProviderId;
  /** Ollama and OpenAI-compatible servers: the address. Blank means the provider's own. */
  baseUrl: string;
  /** A credential: never sent back. Ollama has none. */
  apiKey: string;
  model: string;
  roles: LlmRole[];
  enabled: boolean;
  /**
   * False asks the model to answer without reasoning first. Only the OpenAI
   * provider acts on it (through `chat_template_kwargs`, which Strata, vLLM and
   * llama.cpp honour); Ollama already never thinks and the others never ask to.
   */
  thinking: boolean;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface JsonRequest {
  prompt: string;
  /** JSON Schema the answer must match. */
  schema: Record<string, unknown>;
  /** Base64 JPEG/PNG/WebP data, for the vision models. */
  images?: string[];
  timeoutMs: number;
  /** Ollama only: minutes to keep the model resident between calls. */
  keepAliveMinutes?: number;
  /** Ollama only: the context window to ask for. */
  numCtx?: number;
}

export interface TextRequest {
  messages: ChatMessage[];
  timeoutMs: number;
  /** Ollama only. */
  numCtx?: number;
}

export interface NoulQuestion {
  type: 'noul';
  instructions: string;
  /** Criteria describing true/false outcomes, or a plain description string. */
  criteria?: { true: string; false: string } | string;
}

export interface ChoiceQuestion {
  type: 'choice';
  instructions: string;
  /** Map of option key -> description (or null), or list of option keys. */
  criteria: Record<string, string | null> | string[];
}

export interface ScoreQuestion {
  type: 'score';
  instructions: string;
  /** Ordered rubric levels from lowest to highest (2 to 10 levels). */
  criteria: string[] | Record<string, string>;
}

export type DecisionQuestion = NoulQuestion | ChoiceQuestion | ScoreQuestion;

export interface DecisionRequest {
  /** Context / evidence the decision model evaluates (string, JSON object, or array). */
  state: unknown;
  /** Named typed questions to evaluate in a single pass. */
  questions: Record<string, DecisionQuestion>;
  timeoutMs: number;
  /** Ollama only: minutes to keep the model resident between calls. */
  keepAliveMinutes?: number;
}

export interface NoulAnswer {
  type: 'noul';
  /** Calibrated probability of the condition holding true (0.0 to 1.0). */
  probability: number;
  /** Convenience boolean (`probability >= 0.5`). */
  value: boolean;
  confidence?: number;
}

export interface ChoiceAnswer {
  type: 'choice';
  /** Highest-probability option key. */
  choice: string;
  probabilities: Record<string, number>;
  confidence?: number;
}

export interface ScoreAnswer {
  type: 'score';
  /** Raw probability-weighted numeric score reported by the model. */
  score: number;
  /** Normalized 0.0 to 1.0 position across the ordered rubric levels. */
  normalized: number;
  probabilities: Record<string, number>;
  confidence?: number;
}

export type DecisionAnswer = NoulAnswer | ChoiceAnswer | ScoreAnswer;

export interface DecisionResponse {
  model: string;
  answers: Record<string, DecisionAnswer>;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cost?: number;
  };
}

export interface ModelInfo {
  name: string;
  /** Bytes on disk where the service reports it; 0 otherwise. */
  size: number;
}

export interface Provider {
  listModels(s: LlmService): Promise<ModelInfo[]>;
  chatJson(s: LlmService, r: JsonRequest): Promise<unknown>;
  chatText(s: LlmService, r: TextRequest): Promise<string>;
  /** Evaluate typed decision questions (System One / Decisions API). Optional for generative-only providers. */
  decide?(s: LlmService, r: DecisionRequest): Promise<DecisionResponse>;
}

/** A service as the status page sees it: how it stands, and never its key. */
export interface LlmServiceStatus {
  id: string;
  label: string;
  provider: ProviderId;
  model: string;
  roles: LlmRole[];
  enabled: boolean;
  reachable: boolean;
  /** Why not, when unreachable. */
  problem: string;
  models: ModelInfo[];
  /** Whether the service's model is among the ones it reports. */
  modelAvailable: boolean;
}

/** A failure the caller can show. Anything else is a bug. */
export class LlmError extends Error {}
