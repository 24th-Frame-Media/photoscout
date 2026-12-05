import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ClipboardList,
  Clock,
  Cpu,
  Image,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  UiIcon,
  X,
} from '../../components/UiIcon.js';
import AiPipelineHeader from './AiPipelineHeader.js';
import {
  api,
  DecisionMode,
  LlmQueueItem,
  LlmRole,
  LlmService,
  LlmServiceStatus,
  LlmStatus,
  LlmStrategy,
  OnnxDatasetStats,
  OnnxModelsResponse,
  ProviderId,
  Settings as SettingsType,
} from './api.js';
import DecisionPlayground from './DecisionPlayground.js';
import OnnxStudio from './OnnxStudio.js';
import { ConfirmButton, SaveBar, SetUpNotice, useEventSettings } from './shared.js';
import { safeHref } from './text.js';

type SubTab = 'pipeline' | 'onnx' | 'queue';
type QueueFilter = 'all' | 'pending' | 'vetted' | 'uncertain' | 'disagreed';

const DECISION_MODES: { value: DecisionMode; label: string; hint: string }[] = [
  {
    value: 'escalate',
    label: 'Only check uncertain listings',
    hint: 'The built-in sorter checks every listing first; the second-opinion model runs only when confidence lands in the uncertain range.',
  },
  {
    value: 'override',
    label: 'Always double-check and override',
    hint: 'Always ask an external second-opinion model about new listings and let its verdict override the built-in sorter.',
  },
  {
    value: 'shadow',
    label: 'Compare silently in background for training',
    hint: 'Keep the built-in sorter live while quietly running the second-opinion model alongside it to collect disagreements for training.',
  },
  {
    value: 'off',
    label: 'Off — rely on built-in sorter only',
    hint: 'Never send listings to an external decision model; rely solely on the built-in event sorter.',
  },
];

/** The AI & Decisions tab: 3-stage pipeline header, providers/thresholds, built-in sorter training, and review queue. */
export default function Model() {
  const s = useEventSettings();
  const [subTab, setSubTab] = useState<SubTab>('pipeline');
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [llm, setLlm] = useState<LlmStatus | null>(null);
  const [onnxModels, setOnnxModels] = useState<OnnxModelsResponse | null>(null);
  const [dataset, setDataset] = useState<OnnxDatasetStats | null>(null);
  const [metaLoading, setMetaLoading] = useState(false);
  const [metaError, setMetaError] = useState('');

  const reloadMeta = useCallback(async () => {
    setMetaLoading(true);
    setMetaError('');
    const [llmRes, modelsRes, datasetRes] = await Promise.allSettled([
      api.llmStatus(),
      api.onnxModels(),
      api.onnxDataset(),
    ]);
    if (llmRes.status === 'fulfilled') setLlm(llmRes.value);
    else setLlm(null);

    if (modelsRes.status === 'fulfilled') setOnnxModels(modelsRes.value);
    else setMetaError(modelsRes.reason instanceof Error ? modelsRes.reason.message : 'Failed to load sorter models');

    if (datasetRes.status === 'fulfilled') setDataset(datasetRes.value);
    setMetaLoading(false);
  }, []);

  useEffect(() => {
    void reloadMeta();
  }, [reloadMeta]);

  useEffect(() => {
    if (s.saved) void reloadMeta();
  }, [s.saved, reloadMeta]);

  if (s.notSetUp) return <SetUpNotice />;
  if (!s.draft) return s.error ? <p className="status-line error">{s.error}</p> : <p className="hint">Loading</p>;

  const draft = s.draft;
  const set = s.set;

  return (
    <>
      <AiPipelineHeader draft={draft} llm={llm} onnxModels={onnxModels} dataset={dataset} />

      <div className="tabs aitabs" role="tablist" aria-label="AI and decision sections">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'pipeline'}
          className={`tab${subTab === 'pipeline' ? ' active' : ''}`}
          onClick={() => setSubTab('pipeline')}
        >
          Pipeline &amp; Providers
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'onnx'}
          className={`tab${subTab === 'onnx' ? ' active' : ''}`}
          onClick={() => setSubTab('onnx')}
        >
          Built-in Sorter &amp; Training
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'queue'}
          className={`tab${subTab === 'queue' ? ' active' : ''}`}
          onClick={() => setSubTab('queue')}
        >
          Review Queue
          {(llm?.backlog ?? 0) > 0 && <span className="badge aitabs__badge">{llm?.backlog}</span>}
        </button>
      </div>

      {subTab === 'pipeline' && (
        <PipelineSection
          draft={draft}
          set={set}
          llm={llm}
          onnxModels={onnxModels}
          onRefresh={() => void reloadMeta()}
        />
      )}

      {subTab === 'onnx' && (
        <OnnxStudio
          draft={draft}
          set={set}
          modelsData={onnxModels}
          dataset={dataset}
          loading={metaLoading}
          error={metaError}
          onRefresh={reloadMeta}
          onNavigateQueue={(nextFilter) => {
            setQueueFilter(nextFilter);
            setSubTab('queue');
          }}
        />
      )}

      {subTab === 'queue' && (
        <LlmQueueSection filter={queueFilter} setFilter={setQueueFilter} />
      )}

      <SaveBar save={s.save} dirty={s.dirty} saved={s.saved} busy={s.busy} error={s.error} canRefresh={draft.lat != null} />
    </>
  );
}

const PROVIDER_NAME: Record<ProviderId, string> = {
  ollama: 'Ollama',
  openrouter: 'OpenRouter',
  opencode: 'OpenCode Zen',
  systemone: 'System One',
  openai: 'OpenAI',
  anthropic: 'Claude',
  gemini: 'Gemini',
  tokenrouter: 'TokenRouter',
};

const PROVIDER_LABEL: Record<ProviderId, string> = {
  ollama: 'Ollama (local / this network)',
  openrouter: 'OpenRouter (Jev, Decisions & chat)',
  opencode: 'OpenCode Zen (Jev & chat)',
  systemone: 'System One / Decisions API (local or custom)',
  openai: 'OpenAI or compatible',
  anthropic: 'Anthropic Claude',
  gemini: 'Google Gemini',
  tokenrouter: 'TokenRouter (OpenAI-compatible router)',
};

const ROLE_LABEL: [LlmRole, string][] = [
  ['decision', 'Decisions'],
  ['text', 'Listings'],
  ['vision', 'Flyers'],
  ['chat', 'Chat'],
];

const ROLES_FOR_PROVIDER: Record<ProviderId, readonly LlmRole[]> = {
  ollama: ['decision', 'text', 'vision', 'chat'],
  openrouter: ['decision', 'text', 'vision', 'chat'],
  opencode: ['decision', 'text', 'vision', 'chat'],
  systemone: ['decision'],
  openai: ['decision', 'text', 'vision', 'chat'],
  anthropic: ['text', 'vision', 'chat'],
  gemini: ['text', 'vision', 'chat'],
  tokenrouter: ['text', 'vision', 'chat'],
};

const ADDRESS_PLACEHOLDER: Partial<Record<ProviderId, string>> = {
  ollama: 'http://localhost:11434',
  openrouter: 'https://openrouter.ai/api/v1 (leave blank for default)',
  opencode: 'https://opencode.ai/zen/v1 (leave blank for default)',
  systemone: 'http://localhost:11434/v1 or https://.../v1/systemone',
  openai: 'https://api.openai.com/v1',
  tokenrouter: 'https://api.tokenrouter.io/v1 (leave blank for default)',
};

const MODEL_PLACEHOLDER: Record<ProviderId, string> = {
  ollama: 'e.g. qwen3:8b or nimble',
  openrouter: 'e.g. typesafe/jev-1.13',
  opencode: 'e.g. jev-1.13 or jev-1.13-free',
  systemone: 'e.g. nimble, tev1, typesafe/jev-1.13',
  openai: 'model name',
  anthropic: 'e.g. claude-sonnet-4-5',
  gemini: 'e.g. gemini-2.5-flash',
  tokenrouter: 'e.g. deepseek/deepseek-v4.1-flash-1017-free or auto:balance',
};

const KEY_OPTIONAL = new Set<ProviderId>(['ollama', 'systemone', 'opencode']);

const newId = (): string => Math.random().toString(36).slice(2, 10);

function blankService(roles: LlmRole[] = []): LlmService {
  return { id: newId(), label: '', provider: 'ollama', baseUrl: '', apiKey: '', model: '', roles, enabled: true, thinking: true };
}

/** Converts legacy top-level Ollama fields into unified LlmService entries on demand. */
function seedFromLegacy(draft: SettingsType): LlmService[] {
  const out: LlmService[] = [];
  if (draft.llmUrl || draft.llmModel) {
    out.push({
      id: newId(),
      label: 'Ollama',
      provider: 'ollama',
      baseUrl: draft.llmUrl,
      apiKey: '',
      model: draft.llmModel,
      roles: ['text', 'chat'],
      enabled: true,
      thinking: true,
    });
  }
  if (draft.visionModel) {
    out.push({
      id: newId(),
      label: 'Ollama (vision)',
      provider: 'ollama',
      baseUrl: draft.llmUrl,
      apiKey: '',
      model: draft.visionModel,
      roles: ['vision'],
      enabled: true,
      thinking: true,
    });
  }
  return out;
}

function PipelineSection({
  draft,
  set,
  llm,
  onnxModels,
  onRefresh,
}: {
  draft: SettingsType;
  set: (patch: Partial<SettingsType>) => void;
  llm: LlmStatus | null;
  onnxModels: OnnxModelsResponse | null;
  onRefresh: () => void;
}) {
  const [onnxBusy, setOnnxBusy] = useState(false);
  const [onnxMsg, setOnnxMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [resetMsg, setResetMsg] = useState('');
  const [visionMsg, setVisionMsg] = useState('');

  const services = draft.llmServices ?? [];
  const statusOf = (id: string): LlmServiceStatus | undefined => llm?.services?.find((x) => x.id === id);
  const putServices = (next: LlmService[]) => set({ llmServices: next });
  const addProvider = (roles: LlmRole[] = []) => {
    const base = services.length === 0 && (draft.llmUrl || draft.llmModel || draft.visionModel)
      ? seedFromLegacy(draft)
      : services;
    putServices([...base, blankService(roles)]);
  };

  const models = onnxModels?.models ?? [];
  const selectedOnnx = draft.onnxModel ?? '';
  const hasSelectedOption = !selectedOnnx || models.some((m) => m.id === selectedOnnx);

  const mode: DecisionMode = draft.decisionMode ?? 'escalate';
  const modeSpec = DECISION_MODES.find((m) => m.value === mode) ?? DECISION_MODES[0];
  const decisionProviders = services.filter((svc) => svc.roles.includes('decision'));
  const enabledDecisionProviders = decisionProviders.filter((svc) => svc.enabled && svc.model.trim());
  const jobs = llm?.availableJobs ?? [];

  const runOnnxNow = async () => {
    setOnnxBusy(true);
    setOnnxMsg(null);
    try {
      const res = await api.onnxRun(false);
      if (!res.ok) {
        setOnnxMsg({ ok: false, text: res.error || res.message || 'Sorting check failed' });
      } else {
        const parts: string[] = [];
        if (res.processed != null) parts.push(`${res.processed} processed`);
        if (res.scored != null) parts.push(`${res.scored} scored`);
        if (res.uncertain != null) parts.push(`${res.uncertain} uncertain`);
        setOnnxMsg({ ok: true, text: res.message || (parts.length ? `Sorting check finished: ${parts.join(', ')}.` : 'Sorting check finished.') });
        onRefresh();
      }
    } catch (e) {
      setOnnxMsg({ ok: false, text: (e as Error).message });
    } finally {
      setOnnxBusy(false);
    }
  };

  return (
    <>
      <section>
        <div className="aistage__head">
          <h2>
            <UiIcon icon={Cpu} size={18} /> Built-in Event Sorter
          </h2>
          <span className="badge badge--live">Always-on</span>
        </div>
        <p className="hint">
          Runs automatically on every incoming listing on this server to decide whether it is a real event, pick its category, and score its photo appeal. No external AI service is required.
        </p>

        <div className="formrow">
          <label htmlFor="onnx-model">Active sorter model</label>
          <select
            id="onnx-model"
            value={selectedOnnx}
            onChange={(e) => set({ onnxModel: e.target.value })}
          >
            <option value="">Auto (latest active model)</option>
            {!hasSelectedOption && <option value={selectedOnnx}>{selectedOnnx}</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}{m.active ? ' — active' : ''}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => void runOnnxNow()} disabled={onnxBusy}>
            {onnxBusy ? 'Checking' : 'Check unscored events'}
          </button>
        </div>

        <div className="formrow aithresholds">
          <label>Uncertain range (low / high)</label>
          <div className="aithresholds__inputs">
            <label className="aithresholds__field">
              <span>Low</span>
              <input
                type="number"
                min={0}
                max={1}
                step={0.05}
                className="input--narrow"
                value={draft.onnxUncertainLow ?? 0.35}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (!Number.isNaN(v)) set({ onnxUncertainLow: v });
                }}
              />
            </label>
            <label className="aithresholds__field">
              <span>High</span>
              <input
                type="number"
                min={0}
                max={1}
                step={0.05}
                className="input--narrow"
                value={draft.onnxUncertainHigh ?? 0.65}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (!Number.isNaN(v)) set({ onnxUncertainHigh: v });
                }}
              />
            </label>
            <label className="aithresholds__field">
              <span>Minimum category confidence</span>
              <input
                type="number"
                min={0}
                max={1}
                step={0.05}
                className="input--narrow"
                value={draft.onnxCategoryMinConf ?? 0.5}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (!Number.isNaN(v)) set({ onnxCategoryMinConf: v });
                }}
              />
            </label>
          </div>
        </div>
        <p className="hint hint--flush">
          Listings scoring inside this range are marked uncertain and handed to a second-opinion check if enabled.
        </p>

        {onnxMsg && (
          <p className={`status-line ${onnxMsg.ok ? 'ok' : 'error'}`}>{onnxMsg.text}</p>
        )}
      </section>

      <section>
        <h2>
          <UiIcon icon={SlidersHorizontal} size={18} /> Second-Opinion Decision Check
        </h2>
        <p className="hint">
          Controls when external decision models review or override the built-in event sorter.
        </p>

        <div className="formrow">
          <label htmlFor="decision-mode">Decision mode</label>
          <select
            id="decision-mode"
            value={mode}
            onChange={(e) => set({ decisionMode: e.target.value as DecisionMode })}
          >
            {DECISION_MODES.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </div>
        <p className="hint aihint--tight">{modeSpec.hint}</p>

        <div className="formrow">
          <label htmlFor="decision-strategy">Provider strategy</label>
          <select
            id="decision-strategy"
            value={draft.llmStrategy ?? 'least_busy'}
            onChange={(e) => set({ llmStrategy: e.target.value as LlmStrategy })}
          >
            <option value="least_busy">Least busy</option>
            <option value="round_robin">Take turns</option>
            <option value="random">Random</option>
          </select>
        </div>

        <div className="aiprovider-summary">
          <div className="aiprovider-summary__head">
            <span className="hint hint--flush">
              Decision providers ({decisionProviders.length})
            </span>
            <button type="button" className="sm" onClick={() => addProvider(['decision'])}>
              + Add decision provider
            </button>
          </div>
          {decisionProviders.length === 0 ? (
            <p className="hint hint--flush">
              No provider has the <em>Decisions</em> role enabled. Add one below or tick <em>Decisions</em> on a provider card.
            </p>
          ) : (
            <div className="aiprovider-summary__list">
              {decisionProviders.map((svc) => {
                const st = statusOf(svc.id);
                return (
                  <div key={svc.id} className="aiprovider-chip">
                    <span className={`notify__dot ${st ? (st.reachable ? 'is-ok' : 'is-bad') : ''}`} />
                    <strong>{svc.label || PROVIDER_NAME[svc.provider]}</strong>
                    {svc.model && <code>{svc.model}</code>}
                    {!svc.enabled && <span className="badge">Off</span>}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section>
        <h2>
          <UiIcon icon={Sparkles} size={18} /> Text &amp; Flyer Cleanup
        </h2>
        <p className="hint">
          Rewrites messy titles and descriptions, reads venue or price details from flyer images, and keeps scraped originals untouched.
        </p>

        <div className="aistage__block">
          <div className="aistage__subhead">
            <h3>Listing text enrichment</h3>
            <label className="toggle">
              <input
                type="checkbox"
                checked={draft.llmEnabled === true}
                onChange={(e) => set({ llmEnabled: e.target.checked })}
              />{' '}
              Enabled
            </label>
          </div>

          <div className="formrow">
            <label>Jobs</label>
            <div className="stack-1">
              {jobs.map((job) => (
                <label className="toggle toggle--plain" key={job.key}>
                  <input
                    type="checkbox"
                    checked={draft.llmJobs.includes(job.key)}
                    onChange={(e) =>
                      set({
                        llmJobs: e.target.checked
                          ? [...draft.llmJobs, job.key]
                          : draft.llmJobs.filter((j) => j !== job.key),
                      })
                    }
                  />{' '}
                  <strong>{job.label}</strong> — <span className="hint hint--flush">{job.hint}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="formrow">
            <label>Schedule</label>
            <input
              type="number"
              min={5}
              max={1440}
              className="input--narrow"
              value={draft.llmIntervalMinutes}
              onChange={(e) => set({ llmIntervalMinutes: Number(e.target.value) })}
            />
            <span className="hint hint--flush">min,</span>
            <input
              type="number"
              min={1}
              max={500}
              className="input--narrow"
              value={draft.llmMaxPerRun}
              onChange={(e) => set({ llmMaxPerRun: Number(e.target.value) })}
            />
            <span className="hint hint--flush">events per pass</span>
          </div>

          {llm && (
            <p className="hint mt-1">
              {llm.backlog > 0
                ? `${llm.backlog} event${llm.backlog === 1 ? '' : 's'} waiting to be enriched.`
                : 'No text backlog waiting.'}{' '}
              Run manually from the Tasks tab.
            </p>
          )}

          <ConfirmButton
            label="Forget what it decided"
            question={
              llm?.read
                ? `Forget what the model made of ${llm.read} event${llm.read === 1 ? '' : 's'}? Nothing scraped is lost.`
                : 'Forget every verdict? Nothing scraped is lost.'
            }
            confirmLabel="Forget them"
            onConfirm={() =>
              void api.llmReset().then((r) => {
                setResetMsg(`Forgot ${r.cleared} verdict${r.cleared === 1 ? '' : 's'}; the next pass reconsiders everything.`);
                onRefresh();
              })
            }
          />
          {resetMsg && <p className="hint hint--flush mt-2">{resetMsg}</p>}
        </div>

        <div className="aistage__block">
          <div className="aistage__subhead">
            <h3>
              <UiIcon icon={Image} size={16} /> Flyer Vision
            </h3>
            <label className="toggle">
              <input
                type="checkbox"
                checked={draft.visionEnabled === true}
                onChange={(e) => set({ visionEnabled: e.target.checked })}
              />{' '}
              Enabled
            </label>
          </div>
          <p className="hint">
            Reads event flyers using providers ticked for <em>Flyers</em> and fills only missing venue, address, or price fields.
          </p>

          <div className="formrow">
            <label>Schedule</label>
            <input
              type="number"
              min={5}
              max={1440}
              className="input--narrow"
              value={draft.visionIntervalMinutes}
              onChange={(e) => set({ visionIntervalMinutes: Number(e.target.value) })}
            />
            <span className="hint hint--flush">min,</span>
            <input
              type="number"
              min={1}
              max={200}
              className="input--narrow"
              value={draft.visionMaxPerRun}
              onChange={(e) => set({ visionMaxPerRun: Number(e.target.value) })}
            />
            <span className="hint hint--flush">flyers per pass</span>
          </div>

          {llm?.vision && (
            <p className="hint mt-1">
              {llm.vision.backlog > 0
                ? `${llm.vision.backlog} flyer${llm.vision.backlog === 1 ? '' : 's'} missing venue, address, or price.`
                : 'No flyers queued for reading.'}
            </p>
          )}

          <ConfirmButton
            label="Forget what it read"
            question={
              llm?.vision.read
                ? `Forget ${llm.vision.read} flyer reading${llm.vision.read === 1 ? '' : 's'}? Nothing scraped is lost.`
                : 'Forget every flyer reading? Nothing scraped is lost.'
            }
            confirmLabel="Forget them"
            onConfirm={() =>
              void api.visionReset().then((r) => {
                setVisionMsg(`Forgot ${r.cleared} flyer reading${r.cleared === 1 ? '' : 's'}.`);
                onRefresh();
              })
            }
          />
          {visionMsg && <p className="hint hint--flush mt-2">{visionMsg}</p>}
        </div>

        <div className="aistage__block">
          <div className="aistage__subhead">
            <h3>Model providers</h3>
            <div className="notify__actions mt-0">
              <button type="button" onClick={() => addProvider([])}>+ Add provider</button>
              {services.length > 0 && <button type="button" onClick={onRefresh}>Check providers</button>}
            </div>
          </div>

          {services.length === 0 ? (
            <div className="ailegacy-empty">
              <p className="hint hint--flush">
                No model providers configured yet. Add a provider for <em>Decisions</em>, <em>Listings</em>, <em>Flyers</em>, or <em>Chat</em>.
              </p>
              {(draft.llmUrl || draft.llmModel || draft.visionModel) && (
                <button
                  type="button"
                  className="sm"
                  onClick={() => putServices(seedFromLegacy(draft))}
                >
                  Import legacy Ollama ({draft.llmModel || draft.llmUrl})
                </button>
              )}
            </div>
          ) : (
            services.map((svc) => (
              <ServiceCard
                key={svc.id}
                svc={svc}
                status={statusOf(svc.id)}
                update={(next) => putServices(services.map((x) => (x.id === svc.id ? next : x)))}
                remove={() => putServices(services.filter((x) => x.id !== svc.id))}
              />
            ))
          )}
        </div>
      </section>

      <DecisionPlayground
        decisionServices={enabledDecisionProviders}
        activeOnnxModel={draft.onnxModel || onnxModels?.activeModel || onnxModels?.loadedModel}
      />
    </>
  );
}

function ServiceCard({
  svc,
  status,
  update,
  remove,
}: {
  svc: LlmService;
  status: LlmServiceStatus | undefined;
  update: (next: LlmService) => void;
  remove: () => void;
}) {
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (patch: Partial<LlmService>) => update({ ...svc, ...patch });
  const keyed = svc.provider !== 'ollama';
  const addressed = svc.provider in ADDRESS_PLACEHOLDER;
  const allowedRoles = ROLES_FOR_PROVIDER[svc.provider] ?? ['text', 'vision', 'chat'];
  const listId = `llm-models-${svc.id}`;
  const toggleRole = (role: LlmRole, on: boolean) =>
    set({ roles: ROLE_LABEL.map(([r]) => r).filter((r) => allowedRoles.includes(r) && (r === role ? on : svc.roles.includes(r))) });

  const changeProvider = (nextProvider: ProviderId) => {
    const allowed = ROLES_FOR_PROVIDER[nextProvider];
    const kept = svc.roles.filter((r) => allowed.includes(r));
    const roles = nextProvider === 'systemone' ? (['decision'] as LlmRole[]) : kept;
    setTestResult(null);
    set({ provider: nextProvider, roles });
  };

  const runDecisionTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.llmDecideTest(svc.id);
      if (!res.ok) {
        setTestResult({ ok: false, text: res.error || res.message || 'Decision test failed' });
      } else {
        const isEv = res.answers?.is_event;
        const cat = res.answers?.category;
        const score = res.answers?.photo_appeal;
        const parts: string[] = [];
        if (isEv?.probability != null) parts.push(`event: ${Math.round(isEv.probability * 100)}%`);
        if (cat?.choice) parts.push(`category: ${cat.choice}`);
        if (score?.normalized != null) parts.push(`photo: ${Math.round(score.normalized * 100)}`);
        const ms = res.latencyMs != null ? ` in ${res.latencyMs}ms` : '';
        setTestResult({
          ok: true,
          text: `${res.model || svc.model}${ms}${parts.length ? ` — ${parts.join(', ')}` : ''}`,
        });
      }
    } catch (err) {
      setTestResult({ ok: false, text: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };

  return (
    <details className="notify__target" open={!svc.model}>
      <summary>
        <span className={`notify__dot ${status ? (status.reachable ? 'is-ok' : 'is-bad') : ''}`} />
        <strong>{svc.label || PROVIDER_NAME[svc.provider]}</strong>
        {svc.model && <span>· {svc.model}</span>}
        <span className="aisvc__roles">
          {svc.roles.map((r) => (
            <span key={r} className="badge">{r}</span>
          ))}
        </span>
        {!svc.enabled && <span className="hint">(off)</span>}
      </summary>

      <div className="formrow">
        <label>Name</label>
        <input
          value={svc.label}
          placeholder={PROVIDER_NAME[svc.provider]}
          onChange={(e) => set({ label: e.target.value })}
        />
        <label className="toggle">
          <input type="checkbox" checked={svc.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Enabled
        </label>
        {svc.provider === 'openai' && (
          <label className="toggle">
            <input type="checkbox" checked={svc.thinking} onChange={(e) => set({ thinking: e.target.checked })} /> Thinking
          </label>
        )}
      </div>
      {svc.provider === 'openai' && (
        <p className="hint aihint--tight">
          Thinking off asks the model to answer without reasoning first (OpenAI-compatible servers such as Strata, vLLM, llama.cpp).
        </p>
      )}

      <div className="formrow">
        <label>Provider</label>
        <select value={svc.provider} onChange={(e) => changeProvider(e.target.value as ProviderId)}>
          {(Object.keys(PROVIDER_LABEL) as ProviderId[]).map((p) => (
            <option key={p} value={p}>
              {PROVIDER_LABEL[p]}
            </option>
          ))}
        </select>
      </div>

      {addressed && (
        <div className="formrow">
          <label>Address</label>
          <input
            value={svc.baseUrl}
            placeholder={ADDRESS_PLACEHOLDER[svc.provider] ?? ''}
            onChange={(e) => set({ baseUrl: e.target.value })}
          />
        </div>
      )}
      {svc.provider === 'openai' && (
        <p className="hint aihint--tight">
          Blank is OpenAI itself; change it for LM Studio, vLLM, or any OpenAI / System One gateway.
        </p>
      )}
      {svc.provider === 'openrouter' && (
        <p className="hint aihint--tight">
          Uses OpenRouter&apos;s System One / Decisions API for models like <code>typesafe/jev-1.13</code> or{' '}
          <code>microsoft/microsoft-decision-1.1</code>, and chat completions for generative models.
        </p>
      )}
      {svc.provider === 'opencode' && (
        <p className="hint aihint--tight">
          Uses OpenCode Zen&apos;s <code>/zen/v1/systemone</code> endpoint for Jev decision models (e.g.{' '}
          <code>jev-1.13</code>, <code>jev-1.13-free</code>). API key is optional for free routes.
        </p>
      )}
      {svc.provider === 'systemone' && (
        <p className="hint aihint--tight">
          Any local or hosted System One / Decisions server (local Ollama <code>/v1/systemone</code>, TypeSafe API,
          vLLM, or a custom gateway). Paste either the root URL or the full <code>/systemone</code> / <code>/decisions</code> URL.
        </p>
      )}
      {svc.provider === 'tokenrouter' && (
        <p className="hint aihint--tight">
          One key for OpenAI, Anthropic, Gemini and DeepSeek models. Model IDs use the router&apos;s names, e.g.{' '}
          <code>deepseek/deepseek-v4.1-flash-1017-free</code>, <code>anthropic:claude-sonnet-4-5</code>, or{' '}
          <code>auto:balance</code>. Chat and vision only; TokenRouter has no System One decisions API.
        </p>
      )}

      {keyed && (
        <div className="formrow">
          <label>API key</label>
          <input
            type="password"
            autoComplete="off"
            value={svc.apiKey ?? ''}
            placeholder={
              svc.apiKey === null
                ? 'will be removed on save'
                : svc.apiKeySet
                  ? 'Key saved — leave blank to keep'
                  : KEY_OPTIONAL.has(svc.provider) || (svc.provider === 'openai' && svc.baseUrl.trim() !== '')
                    ? 'Optional for local / free endpoints'
                    : 'Paste the key'
            }
            onChange={(e) => set({ apiKey: e.target.value })}
          />
          {svc.apiKey === null ? (
            <button type="button" onClick={() => set({ apiKey: '' })}>Keep</button>
          ) : svc.apiKeySet ? (
            <button type="button" className="danger" onClick={() => set({ apiKey: null })}>Remove key</button>
          ) : null}
        </div>
      )}

      <div className="formrow">
        <label>Model</label>
        <input
          value={svc.model}
          list={listId}
          placeholder={MODEL_PLACEHOLDER[svc.provider]}
          onChange={(e) => set({ model: e.target.value })}
        />
        <datalist id={listId}>
          {(status?.models ?? []).map((m) => (
            <option key={m.name} value={m.name}>
              {m.size ? `${Math.round(m.size / 1e9)} GB` : ''}
            </option>
          ))}
        </datalist>
      </div>

      <div className="formrow">
        <label>Used for</label>
        <div className="aisvc__role-checks">
          {ROLE_LABEL.filter(([role]) => allowedRoles.includes(role)).map(([role, label]) => (
            <label className="toggle toggle--plain" key={role}>
              <input
                type="checkbox"
                checked={svc.roles.includes(role)}
                onChange={(e) => toggleRole(role, e.target.checked)}
              />{' '}
              {label}
            </label>
          ))}
        </div>
      </div>

      {svc.provider === 'ollama' && svc.roles.includes('decision') && (
        <p className="hint aihint--tight">
          Local Ollama decision models (such as <code>nimble</code>, <code>tev1</code>, or <code>clef</code>) are called
          via Ollama&apos;s native <code>/v1/systemone</code> endpoint.
        </p>
      )}

      {svc.enabled && (
        <ServiceStatusLine svc={svc} status={status} />
      )}

      {testResult && (
        <p className={`hint mt-1 ${testResult.ok ? '' : 'hint--error'}`}>
          {testResult.ok && <><UiIcon icon={Check} size={14} />{' '}</>}
          {testResult.text}
        </p>
      )}

      <div className="notify__actions">
        {svc.enabled && svc.roles.includes('decision') && svc.model.trim() && (
          <button type="button" onClick={() => void runDecisionTest()} disabled={testing}>
            {testing ? 'Testing decision' : 'Test decision'}
          </button>
        )}
        <button type="button" className="notify__remove" onClick={remove}>
          Remove service
        </button>
      </div>
    </details>
  );
}

/** What the server found when it asked the service: reachable, its model, or why not. */
function ServiceStatusLine({ svc, status }: { svc: LlmService; status: LlmServiceStatus | undefined }) {
  const needsKey = !KEY_OPTIONAL.has(svc.provider) && !(svc.provider === 'openai' && svc.baseUrl.trim() !== '');
  if (!status) {
    return needsKey && !svc.apiKeySet && !svc.apiKey ? (
      <p className="hint hint--error">Needs an API key.</p>
    ) : (
      <p className="hint">Save to check this service.</p>
    );
  }
  if (!status.reachable) {
    return (
      <p className="hint hint--error">
        {status.problem}.
        {svc.provider === 'ollama' && (
          <>
            {' '}In Docker the host&apos;s Ollama is <code>http://host.docker.internal:11434</code>, not localhost.
          </>
        )}
      </p>
    );
  }
  if (svc.provider === 'ollama' && svc.model && !status.modelAvailable) {
    return (
      <p className="hint hint--error">
        {svc.model} is not installed — try: ollama pull {svc.model}
      </p>
    );
  }
  if (status.models.length === 0 && (svc.provider === 'systemone' || svc.provider === 'opencode')) {
    return <p className="hint">Reachable — save and click Test decision to verify the model.</p>;
  }
  return (
    <p className="hint">
      Reachable — {status.models.length} model{status.models.length === 1 ? '' : 's'}
      {svc.model && status.modelAvailable ? ', and this one is among them' : ''}.
    </p>
  );
}

function OnnxQueueBadge({ item }: { item: LlmQueueItem }) {
  const prob = item.onnx_is_event_prob;
  const uncertain = Boolean(item.onnx_uncertain);
  if (prob == null && !item.onnx_category && item.onnx_photo_score == null) {
    return <span className="hint hint--flush">—</span>;
  }
  const pct = prob != null ? Math.round(prob * 100) : null;
  const tone = uncertain ? 'badge--accent' : pct != null && pct >= 50 ? 'badge--live' : 'badge--danger';

  return (
    <div className="evq-onnx">
      <div className="evq-onnx__badges">
        {pct != null && (
          <span className={`badge ${tone} evq-mono`} title={item.onnx_not_event_reason || item.onnx_model || undefined}>
            {pct}%
          </span>
        )}
        {uncertain && <span className="badge badge--accent">Uncertain</span>}
      </div>
      {(item.onnx_category || item.onnx_latency_ms != null) && (
        <div className="evq-onnx__meta">
          {item.onnx_category && (
            <span>
              {item.onnx_category}
              {item.onnx_category_conf != null ? ` (${Math.round(item.onnx_category_conf * 100)}%)` : ''}
            </span>
          )}
          {item.onnx_latency_ms != null && (
            <span className="evq-mono">{Math.round(item.onnx_latency_ms)} ms</span>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Events currently waiting for or recently checked by the built-in sorter and optional AI cleanup.
 */
function LlmQueueSection({
  filter,
  setFilter,
}: {
  filter: QueueFilter;
  setFilter: (next: QueueFilter) => void;
}) {
  const [queue, setQueue] = useState<LlmQueueItem[]>([]);
  const [totalWaiting, setTotalWaiting] = useState(0);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [running, setRunning] = useState(false);
  const [runMsg, setRunMsg] = useState('');

  const loadQueue = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.llmQueue(filter, 300);
      setQueue(res.queue);
      setTotalWaiting(res.totalWaiting);
    } catch {
      // Ignored if failed
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  useEffect(() => {
    setPage(0);
  }, [filter]);

  const runCheck = async () => {
    setRunning(true);
    setRunMsg('');
    try {
      const res = await api.runTask('enrich');
      setRunMsg(res.message || (res.ok ? 'Started model check.' : 'Could not run.'));
      setTimeout(() => void loadQueue(), 2000);
    } catch (err) {
      setRunMsg((err as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const filtered = queue.filter((item) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (
      item.title.toLowerCase().includes(q) ||
      (item.venueName && item.venueName.toLowerCase().includes(q)) ||
      (item.address && item.address.toLowerCase().includes(q)) ||
      item.source.toLowerCase().includes(q)
    );
  });

  const PAGE_SIZE = 25;
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const displayed = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  return (
    <section>
      <h2>
        <UiIcon icon={ClipboardList} size={18} /> Events queued to be checked
        {totalWaiting > 0 && (
          <span className="badge badge--accent evq-waiting">
            {totalWaiting} waiting
          </span>
        )}
      </h2>
      <p className="hint">
        Listings waiting for or recently checked by the built-in sorter and optional AI cleanup.
      </p>

      <div className="evq-toolbar">
        <input
          type="search"
          className="evq-toolbar__search"
          placeholder="Filter by title, venue, source"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(0); }}
        />
        <select
          className="evq-toolbar__filter"
          value={filter}
          onChange={(e) => { setFilter(e.target.value as QueueFilter); setPage(0); }}
        >
          <option value="all">All ({queue.length})</option>
          <option value="pending">Waiting to be checked</option>
          <option value="vetted">Already checked / cleaned</option>
          <option value="uncertain">Borderline / uncertain</option>
          <option value="disagreed">Disagreed with review</option>
        </select>
        <button type="button" onClick={() => void loadQueue()} disabled={loading}>
          {loading ? 'Refreshing' : <><UiIcon icon={RefreshCw} size={16} /> Refresh</>}
        </button>
        <button type="button" className="primary" onClick={() => void runCheck()} disabled={running}>
          {running ? 'Starting' : 'Run check now'}
        </button>
        {runMsg && <span className="hint hint--flush">{runMsg}</span>}
      </div>

      {displayed.length === 0 ? (
        <p className="hint">{loading ? 'Loading queue' : 'No queued events match.'}</p>
      ) : (
        <div className="evq-tablewrap">
          <table className="crawltable crawltable--wide evq-table">
            <thead>
              <tr>
                <th className="evq-col-source">Source</th>
                <th>When</th>
                <th>Title</th>
                <th>Where</th>
                <th className="evq-col-onnx">Built-in check</th>
                <th className="evq-col-status">Status</th>
              </tr>
            </thead>
            <tbody>
              {displayed.map((item) => (
                <tr key={item.id}>
                  <td>
                    <span className="badge evq-source-badge">{item.source}</span>
                  </td>
                  <td className="crawltable__when evq-when">
                    {new Date(item.startTime).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                  </td>
                  <td>
                    {item.url ? (
                      <a href={safeHref(item.url)} target="_blank" rel="noreferrer" className="evq-title">
                        {item.title}
                      </a>
                    ) : (
                      <span className="evq-title">{item.title}</span>
                    )}
                  </td>
                  <td className="evq-where">
                    {[item.venueName, item.address].filter(Boolean).join(' · ') || '—'}
                  </td>
                  <td>
                    <OnnxQueueBadge item={item} />
                  </td>
                  <td>
                    {item.status === 'waiting' && (
                      <span className="evq-status evq-status--waiting"><UiIcon icon={Clock} size={14} /> Waiting</span>
                    )}
                    {item.status === 'accepted' && (
                      <span className="evq-status evq-status--ok"><UiIcon icon={Check} size={14} /> Event</span>
                    )}
                    {item.status === 'rejected' && (
                      <span className="evq-status evq-status--rejected" title={item.vetNote}>
                        <UiIcon icon={X} size={14} /> Not event
                      </span>
                    )}
                    {item.status === 'enriched' && (
                      <span className="evq-status evq-status--ok"><UiIcon icon={Check} size={14} /> Enriched</span>
                    )}
                    {item.status === 'failed' && (
                      <span className="evq-status evq-status--failed"><UiIcon icon={AlertTriangle} size={14} /> Failed</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {pages > 1 && (
            <div className="pager">
              <button type="button" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                ‹ Prev
              </button>
              <span className="hint hint--flush">
                {page + 1} of {pages} ({filtered.length} events)
              </span>
              <button type="button" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>
                Next ›
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
