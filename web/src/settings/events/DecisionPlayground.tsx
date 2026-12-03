import { useEffect, useState } from 'react';
import { AlertTriangle, Check, SlidersHorizontal, UiIcon, X } from '../../components/UiIcon.js';
import type { DecisionTestAnswer, DecisionTestResponse, LlmService, OnnxDecisionTestResult } from './api.js';
import { api } from './api.js';

type StageView = {
  ok: boolean;
  model?: string;
  answers?: Record<string, DecisionTestAnswer>;
  uncertain?: boolean;
  latencyMs?: number;
  error?: string;
};

function clampPct(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

function categoryConfidence(ans?: DecisionTestAnswer): number | null {
  if (!ans) return null;
  if (ans.confidence != null) return ans.confidence;
  if (ans.choice && ans.probabilities && ans.probabilities[ans.choice] != null) {
    return ans.probabilities[ans.choice];
  }
  return null;
}

function photoScorePct(ans?: DecisionTestAnswer): number | null {
  if (!ans) return null;
  if (ans.normalized != null) return clampPct(ans.normalized * 100);
  if (ans.score != null) return clampPct(ans.score <= 1 ? ans.score * 100 : ans.score);
  return null;
}

function DecisionStageCard({
  heading,
  stage,
  emptyText,
}: {
  heading: string;
  stage: StageView | null;
  emptyText: string;
}) {
  const isEvent = stage?.answers?.is_event;
  const prob = isEvent?.probability;
  const probPct = prob != null ? clampPct(prob * 100) : null;
  const isPositive = isEvent?.value ?? (prob != null ? prob >= 0.5 : null);
  const notEventReason =
    stage?.answers?.not_event_reason?.choice ||
    stage?.answers?.is_event_reason?.choice ||
    stage?.answers?.reason?.choice;
  const category = stage?.answers?.category;
  const catConf = categoryConfidence(category);
  const photo = stage?.answers?.photo_appeal;
  const photoPct = photoScorePct(photo);

  const barTone = stage?.uncertain
    ? 'probbar--warn'
    : isPositive === true
      ? 'probbar--ok'
      : 'probbar--danger';

  return (
    <div className="playground__card">
      <div className="playground__card-head">
        <strong>{heading}</strong>
        <div className="playground__card-meta">
          {stage?.model && <span className="badge">{stage.model}</span>}
          {stage?.uncertain && <span className="badge badge--accent">Uncertain</span>}
          {stage?.latencyMs != null && <span className="badge playground__mono">{Math.round(stage.latencyMs)} ms</span>}
        </div>
      </div>

      {!stage ? (
        <p className="hint hint--flush">{emptyText}</p>
      ) : !stage.ok ? (
        <p className="hint hint--error hint--flush">
          <UiIcon icon={AlertTriangle} size={14} /> {stage.error || 'Decision check failed'}
        </p>
      ) : (
        <div className="playground__metrics">
          <div className="playground__row">
            <div className="playground__row-top">
              <span className="playground__label">Event verdict</span>
              <span className="playground__mono">
                {probPct != null ? `${probPct}%` : '—'}{' '}
                {isPositive !== null && (
                  <span className={`badge ${isPositive ? 'badge--live' : 'badge--danger'}`}>
                    <UiIcon icon={isPositive ? Check : X} size={14} /> {isPositive ? 'Event' : 'Not event'}
                  </span>
                )}
              </span>
            </div>
            {probPct != null && (
              <progress max={100} value={probPct} className={`probbar ${barTone}`} aria-label={`${heading} event probability`} />
            )}
          </div>

          {notEventReason && (
            <div className="playground__row">
              <div className="playground__row-top">
                <span className="playground__label">Rejection reason</span>
                <span className="badge badge--danger">{notEventReason}</span>
              </div>
            </div>
          )}

          <div className="playground__row">
            <div className="playground__row-top">
              <span className="playground__label">Category</span>
              <span className="playground__mono">
                {category?.choice ? (
                  <>
                    <span className="badge">{category.choice}</span>
                    {catConf != null && <span className="hint hint--flush"> {clampPct(catConf * 100)}%</span>}
                  </>
                ) : (
                  '—'
                )}
              </span>
            </div>
          </div>

          <div className="playground__row">
            <div className="playground__row-top">
              <span className="playground__label">Photo appeal</span>
              <span className="playground__mono">{photoPct != null ? `${photoPct} / 100` : '—'}</span>
            </div>
            {photoPct != null && (
              <progress max={100} value={photoPct} className="probbar probbar--accent" aria-label={`${heading} photo appeal`} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Side-by-side interactive test bench for the built-in sorter and optional second-opinion model. */
export default function DecisionPlayground({
  decisionServices,
  activeOnnxModel,
}: {
  decisionServices: LlmService[];
  activeOnnxModel?: string | null;
}) {
  const [mode, setMode] = useState<'sample' | 'custom'>('sample');
  const [title, setTitle] = useState('');
  const [venue, setVenue] = useState('');
  const [address, setAddress] = useState('');
  const [description, setDescription] = useState('');
  const [includeOnnx, setIncludeOnnx] = useState(true);
  const [serviceId, setServiceId] = useState<string>(() => decisionServices[0]?.id ?? '');
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState('');
  const [result, setResult] = useState<DecisionTestResponse | null>(null);

  useEffect(() => {
    if (serviceId && !decisionServices.some((s) => s.id === serviceId)) {
      setServiceId(decisionServices[0]?.id ?? '');
    } else if (!serviceId && decisionServices.length > 0) {
      setServiceId(decisionServices[0].id);
    }
  }, [decisionServices, serviceId]);

  const runTest = async () => {
    setErr('');
    if (mode === 'custom' && !title.trim()) {
      setErr('Enter an event title to test custom input.');
      return;
    }
    setRunning(true);
    try {
      const res = await api.llmDecideTest({
        ...(serviceId ? { serviceId } : {}),
        includeOnnx,
        ...(mode === 'custom'
          ? {
              state: {
                title: title.trim(),
                venue: venue.trim() || undefined,
                address: address.trim() || undefined,
                description: description.trim() || undefined,
              },
            }
          : {}),
      });
      setResult(res);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  let stage1: OnnxDecisionTestResult | StageView | null = null;
  let stage2: StageView | null = null;
  if (result) {
    if (result.onnx) {
      stage1 = result.onnx;
    } else if (includeOnnx && !serviceId && result.answers) {
      stage1 = {
        ok: result.ok,
        model: result.model ?? activeOnnxModel ?? undefined,
        answers: result.answers,
        latencyMs: result.latencyMs,
        error: result.error || result.message,
      };
    }

    if (serviceId) {
      stage2 = {
        ok: result.ok,
        model: result.model,
        answers: result.answers,
        latencyMs: result.latencyMs,
        error: result.error || result.message,
      };
    }
  }

  return (
    <section className="playground">
      <div className="playground__head">
        <div>
          <h2>
            <UiIcon icon={SlidersHorizontal} size={18} /> Test Event Sorting
          </h2>
          <p className="hint">
            Paste any listing to see how the built-in sorter{activeOnnxModel ? ` (${activeOnnxModel})` : ''} and optional second-opinion model classify it.
          </p>
        </div>
        <div className="seg" role="group" aria-label="Test input mode">
          <button type="button" className={mode === 'sample' ? 'active' : ''} onClick={() => setMode('sample')}>
            Built-in sample
          </button>
          <button type="button" className={mode === 'custom' ? 'active' : ''} onClick={() => setMode('custom')}>
            Custom input
          </button>
        </div>
      </div>

      {mode === 'custom' && (
        <div className="playground__inputs">
          <div className="formrow">
            <label htmlFor="pg-title">Title</label>
            <input
              id="pg-title"
              value={title}
              placeholder="e.g. Bathurst Classic Car Show & Twilight Cruise"
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div className="playground__inputs-row">
            <div className="formrow">
              <label htmlFor="pg-venue">Venue</label>
              <input id="pg-venue" value={venue} placeholder="Venue name" onChange={(e) => setVenue(e.target.value)} />
            </div>
            <div className="formrow">
              <label htmlFor="pg-addr">Address</label>
              <input id="pg-addr" value={address} placeholder="Street or suburb" onChange={(e) => setAddress(e.target.value)} />
            </div>
          </div>
          <div className="formrow playground__desc">
            <label htmlFor="pg-desc">Description</label>
            <textarea
              id="pg-desc"
              rows={3}
              value={description}
              placeholder="Paste listing description or social post text"
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </div>
      )}

      <div className="playground__controls">
        <label className="toggle">
          <input type="checkbox" checked={includeOnnx} onChange={(e) => setIncludeOnnx(e.target.checked)} /> Run built-in sorter
        </label>

        <div className="playground__provider">
          <label htmlFor="pg-service" className="hint hint--flush">Second-opinion model</label>
          <select id="pg-service" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
            <option value="">Built-in sorter only (no second opinion)</option>
            {decisionServices.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label || s.provider} ({s.model})
              </option>
            ))}
          </select>
        </div>

        <button type="button" className="primary" onClick={() => void runTest()} disabled={running || (!includeOnnx && !serviceId)}>
          {running ? 'Running' : 'Run test'}
        </button>
      </div>

      {err && <p className="status-line error">{err}</p>}

      {result && (
        <div className="playground__grid">
          <DecisionStageCard
            heading="Built-in Sorter"
            stage={stage1}
            emptyText={includeOnnx ? 'No result returned from built-in sorter.' : 'Built-in sorter skipped for this test.'}
          />
          <DecisionStageCard
            heading="Second-Opinion Model"
            stage={stage2}
            emptyText={decisionServices.length === 0 ? 'No second-opinion model configured.' : 'Second-opinion check skipped for this test.'}
          />
        </div>
      )}
    </section>
  );
}
