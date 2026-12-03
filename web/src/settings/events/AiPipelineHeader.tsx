import { Cpu, SlidersHorizontal, Sparkles, UiIcon } from '../../components/UiIcon.js';
import type { DecisionMode, LlmStatus, OnnxDatasetStats, OnnxModelsResponse, Settings } from './api.js';

function formatPct(part: number, total: number): string {
  if (!total) return '0%';
  return `${Math.round((part / total) * 100)}%`;
}

/** Three-stage AI pipeline strip showing model status, coverage, speed, and queue backlogs. */
export default function AiPipelineHeader({
  draft,
  llm,
  onnxModels,
  dataset,
}: {
  draft: Settings;
  llm: LlmStatus | null;
  onnxModels: OnnxModelsResponse | null;
  dataset: OnnxDatasetStats | null;
}) {
  const activeModel = draft.onnxModel || onnxModels?.activeModel || onnxModels?.loadedModel || 'Not loaded';
  const totalEvents = dataset?.totalEvents ?? onnxModels?.stats?.total ?? 0;
  const scoredCount = dataset?.onnxScored ?? onnxModels?.stats?.scored ?? 0;
  const uncertain = dataset?.uncertainCount ?? onnxModels?.stats?.uncertain ?? 0;
  const avgLatency = dataset?.avgLatencyMs ?? onnxModels?.stats?.avgLatencyMs ?? null;
  const sorterReady = onnxModels ? onnxModels.runtimeReady !== false && Boolean(onnxModels.loadedModel || onnxModels.activeModel || onnxModels.models.length > 0) : false;

  const mode: DecisionMode = draft.decisionMode ?? 'escalate';
  const decisionProviders = (draft.llmServices ?? []).filter((s) => s.enabled && s.roles.includes('decision') && s.model.trim());
  const stage2Active = mode !== 'off' && (decisionProviders.length > 0 || Boolean(llm?.decision?.configured));
  const stage2Label = decisionProviders[0]?.model || llm?.decision?.model || (decisionProviders.length ? `${decisionProviders.length} provider` : 'No provider');

  const textProviders = (draft.llmServices ?? []).filter((s) => s.enabled && s.roles.includes('text') && s.model.trim());
  const visionProviders = (draft.llmServices ?? []).filter((s) => s.enabled && s.roles.includes('vision') && s.model.trim());
  const textOn = draft.llmEnabled && (textProviders.length > 0 || Boolean(draft.llmModel));
  const visionOn = draft.visionEnabled && (visionProviders.length > 0 || Boolean(draft.visionModel));

  return (
    <div className="aipipe" aria-label="AI pipeline stages">
      <div className={`aipipe__stage${sorterReady ? ' is-ready' : ''}`}>
        <div className="aipipe__head">
          <span className="aipipe__title">
            <UiIcon icon={Cpu} size={14} /> 1. Built-in Event Sorter
          </span>
          <span className={`badge ${sorterReady ? 'badge--live' : ''}`} title={`Active model: ${activeModel}`}>Always-on</span>
        </div>
        <p className="hint hint--flush">
          Checks every scraped listing locally to filter out non-events, assign a category, and score photo appeal.
        </p>
        <div className="aipipe__metrics">
          <div className="aipipe__metric">
            <span className="aipipe__metric-label">Checked</span>
            <span className="aipipe__metric-val">{scoredCount}/{totalEvents} ({formatPct(scoredCount, totalEvents)})</span>
          </div>
          <div className="aipipe__metric">
            <span className="aipipe__metric-label">Avg speed</span>
            <span className="aipipe__metric-val">{avgLatency != null ? `${avgLatency.toFixed(1)} ms` : '—'}</span>
          </div>
          <div className="aipipe__metric">
            <span className="aipipe__metric-label">Uncertain</span>
            <span className={`aipipe__metric-val${uncertain > 0 ? ' is-warn' : ''}`}>{uncertain}</span>
          </div>
        </div>
      </div>

      <div className={`aipipe__stage${stage2Active ? ' is-ready' : ''}`}>
        <div className="aipipe__head">
          <span className="aipipe__title">
            <UiIcon icon={SlidersHorizontal} size={14} /> 2. Second-Opinion Check
          </span>
          <span className={`badge ${stage2Active ? 'badge--accent' : ''}`}>Optional</span>
        </div>
        <p className="hint hint--flush">
          An external decision model can double-check borderline listings or override the built-in sorter.
        </p>
        <div className="aipipe__metrics">
          <div className="aipipe__metric">
            <span className="aipipe__metric-label">Model</span>
            <span className="aipipe__metric-val aipipe__metric-val--text">{stage2Label}</span>
          </div>
          <div className="aipipe__metric">
            <span className="aipipe__metric-label">Reviewed</span>
            <span className="aipipe__metric-val">{dataset?.llmVetted ?? '—'}</span>
          </div>
          <div className="aipipe__metric">
            <span className="aipipe__metric-label">Disagreements</span>
            <span className={`aipipe__metric-val${(dataset?.disagreements ?? 0) > 0 ? ' is-warn' : ''}`}>{dataset?.disagreements ?? 0}</span>
          </div>
        </div>
      </div>

      <div className={`aipipe__stage${textOn || visionOn ? ' is-ready' : ''}`}>
        <div className="aipipe__head">
          <span className="aipipe__title">
            <UiIcon icon={Sparkles} size={14} /> 3. Text &amp; Flyer Cleanup
          </span>
          <span className={`badge ${textOn || visionOn ? 'badge--live' : ''}`}>Optional</span>
        </div>
        <p className="hint hint--flush">
          An AI model rewrites messy titles/descriptions and reads details from flyer images for kept events.
        </p>
        <div className="aipipe__metrics">
          <div className="aipipe__metric">
            <span className="aipipe__metric-label">Text queue</span>
            <span className="aipipe__metric-val">{llm?.backlog ?? 0}</span>
          </div>
          <div className="aipipe__metric">
            <span className="aipipe__metric-label">Flyer queue</span>
            <span className="aipipe__metric-val">{llm?.vision?.backlog ?? 0}</span>
          </div>
          <div className="aipipe__metric">
            <span className="aipipe__metric-label">Cleaned</span>
            <span className="aipipe__metric-val">{llm?.read ?? 0}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
