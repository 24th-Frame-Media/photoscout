import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Check,
  Cpu,
  RefreshCw,
  UiIcon,
} from '../../components/UiIcon.js';
import type {
  OnnxDatasetStats,
  OnnxExportResponse,
  OnnxModelMetrics,
  OnnxModelsResponse,
  OnnxModelSummary,
  Settings,
} from './api.js';
import { api } from './api.js';

const TRAINING_CLI = [
  'uv run --directory ml python export_dataset.py',
  'uv run --directory ml python train_decision.py',
  'uv run --directory ml python bench_gliner.py',
].join('\n');

function formatBundleSize(m: OnnxModelSummary): string {
  if (m.sizeMb != null) return `${m.sizeMb.toFixed(1)} MB`;
  if (m.sizeBytes != null) return `${(m.sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
  return '—';
}

function formatMetrics(metrics?: OnnxModelMetrics): string {
  if (!metrics) return '—';
  const parts: string[] = [];
  const evAcc = metrics.is_event_f1 ?? metrics.isEventF1;
  const catAcc = metrics.category_f1 ?? metrics.categoryF1;
  if (evAcc != null) parts.push(`Events ${Math.round(evAcc * 100)}%`);
  if (catAcc != null) parts.push(`Categories ${Math.round(catAcc * 100)}%`);
  return parts.length > 0 ? parts.join(' · ') : '—';
}

/** Built-in event sorter models, training data readiness, export, and developer training commands. */
export default function OnnxStudio({
  draft,
  set,
  modelsData,
  dataset,
  loading,
  error,
  onRefresh,
  onNavigateQueue,
}: {
  draft: Settings;
  set: (patch: Partial<Settings>) => void;
  modelsData: OnnxModelsResponse | null;
  dataset: OnnxDatasetStats | null;
  loading: boolean;
  error: string;
  onRefresh: () => Promise<void>;
  onNavigateQueue?: (filter: 'uncertain' | 'disagreed') => void;
}) {
  const [busyAction, setBusyAction] = useState<'reload' | 'run' | 'force' | 'export' | null>(null);
  const [actionMsg, setActionMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [exportRes, setExportRes] = useState<OnnxExportResponse | null>(null);
  const [bootstrapNegatives, setBootstrapNegatives] = useState(false);
  const [bootstrapTouched, setBootstrapTouched] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);

  const negativeCount = (dataset?.manualRejected ?? 0) + (dataset?.llmRejected ?? 0);
  const lowNegatives = dataset ? (dataset.lowNegatives ?? negativeCount < 25) : false;

  useEffect(() => {
    if (!bootstrapTouched && dataset) {
      setBootstrapNegatives(lowNegatives);
    }
  }, [bootstrapTouched, dataset, lowNegatives]);

  const models = modelsData?.models ?? [];
  const activeId = modelsData?.activeModel ?? '';
  const selectedId = draft.onnxModel ?? activeId;

  const handleReload = async () => {
    setBusyAction('reload');
    setActionMsg(null);
    try {
      const res = await api.onnxReload();
      if (!res.ok) {
        setActionMsg({ ok: false, text: res.error || res.message || 'Reload failed' });
      } else {
        setActionMsg({
          ok: true,
          text: res.message || `Reloaded sorter${res.loadedModel ? ` (${res.loadedModel})` : ''}.`,
        });
        await onRefresh();
      }
    } catch (e) {
      setActionMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRun = async (force = false) => {
    setBusyAction(force ? 'force' : 'run');
    setActionMsg(null);
    try {
      const res = await api.onnxRun(force);
      if (!res.ok) {
        setActionMsg({ ok: false, text: res.error || res.message || 'Sorting check failed' });
      } else {
        const parts: string[] = [];
        if (res.processed != null) parts.push(`${res.processed} processed`);
        if (res.scored != null) parts.push(`${res.scored} scored`);
        if (res.uncertain != null) parts.push(`${res.uncertain} uncertain`);
        if (res.avgLatencyMs != null) parts.push(`${res.avgLatencyMs.toFixed(1)} ms avg`);
        setActionMsg({
          ok: true,
          text: res.message || (parts.length > 0 ? `Sorting check complete: ${parts.join(', ')}.` : 'Sorting check complete.'),
        });
        await onRefresh();
      }
    } catch (e) {
      setActionMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExport = async () => {
    setBusyAction('export');
    setActionMsg(null);
    try {
      const res = await api.onnxExport(bootstrapNegatives);
      setExportRes(res);
      if (!res.ok) {
        setActionMsg({ ok: false, text: res.error || res.message || 'Export failed' });
      }
    } catch (e) {
      setActionMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusyAction(null);
    }
  };

  const copyCli = async () => {
    try {
      await navigator.clipboard.writeText(TRAINING_CLI);
      setCopiedCli(true);
      setTimeout(() => setCopiedCli(false), 1800);
    } catch {
      // Clipboard API unavailable in non-secure contexts
    }
  };

  const categoryEntries = Object.entries(dataset?.categories ?? {}).sort((a, b) => b[1] - a[1]);
  const totalEvents = dataset?.totalEvents ?? 0;
  const coveragePct = totalEvents > 0 && dataset ? Math.round((dataset.onnxScored / totalEvents) * 100) : 0;

  return (
    <>
      <section>
        <div className="onnx__head">
          <div>
            <h2>
              <UiIcon icon={Cpu} size={18} /> Built-in Event Sorter
            </h2>
            <p className="hint hint--flush">
              Learns from your event approvals, rejections, and edits so PhotoScout can sort new listings locally in milliseconds.
              {modelsData?.loadedModel && (
                <> Active model: <code>{modelsData.loadedModel}</code>.</>
              )}
            </p>
          </div>
          <div className="onnx__actions">
            <button type="button" onClick={() => void onRefresh()} disabled={loading || busyAction !== null}>
              <UiIcon icon={RefreshCw} size={14} /> {loading ? 'Refreshing' : 'Refresh'}
            </button>
            <button type="button" onClick={() => void handleReload()} disabled={busyAction !== null}>
              {busyAction === 'reload' ? 'Reloading' : 'Reload'}
            </button>
            <button type="button" className="primary" onClick={() => void handleRun(false)} disabled={busyAction !== null}>
              {busyAction === 'run' ? 'Checking' : 'Check unscored events'}
            </button>
            <button type="button" onClick={() => void handleRun(true)} disabled={busyAction !== null}>
              {busyAction === 'force' ? 'Re-scoring' : 'Re-score all'}
            </button>
          </div>
        </div>

        {error && <p className="status-line error">{error}</p>}
        {modelsData?.problem && <p className="status-line error">{modelsData.problem}</p>}
        {actionMsg && (
          <p className={`status-line ${actionMsg.ok ? 'ok' : 'error'}`}>
            {actionMsg.ok ? <UiIcon icon={Check} size={14} /> : <UiIcon icon={AlertTriangle} size={14} />} {actionMsg.text}
          </p>
        )}
        {draft.onnxModel && draft.onnxModel !== activeId && (
          <p className="hint mt-2">
            Selected model <code>{draft.onnxModel}</code> is pending save. Use the save bar below to apply it.
          </p>
        )}

        {models.length === 0 ? (
          <p className="hint mt-3">
            No sorter models installed yet. Export training data below to build your first model.
          </p>
        ) : (
          <div className="onnx__tablewrap">
            <table className="crawltable crawltable--wide onnxtable">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Size</th>
                  <th>Accuracy</th>
                  <th>Updated</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {models.map((m) => {
                  const isActive = m.active === true || activeId === m.id;
                  const isSelected = selectedId === m.id;
                  return (
                    <tr key={m.id}>
                      <td>
                        <code>{m.id}</code>
                        {m.error && <div className="hint hint--error hint--flush">{m.error}</div>}
                      </td>
                      <td className="onnxtable__mono">{formatBundleSize(m)}</td>
                      <td className="onnxtable__mono">{formatMetrics(m.metrics)}</td>
                      <td className="onnxtable__mono">
                        {m.trainedAt ? new Date(m.trainedAt).toLocaleDateString() : '—'}
                      </td>
                      <td>
                        <div className="onnxtable__id">
                          {isActive && <span className="badge badge--live">Active</span>}
                          {isSelected && !isActive && <span className="badge badge--accent">Selected</span>}
                          {m.loaded && !isActive && <span className="badge">Loaded</span>}
                          {m.valid === false && (
                            <span className="badge badge--danger" title={m.error}>Invalid</span>
                          )}
                          {!isActive && !isSelected && !m.loaded && m.valid !== false && (
                            <span className="badge">Ready</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="sm"
                          disabled={isSelected || m.valid === false}
                          onClick={() => set({ onnxModel: m.id })}
                        >
                          {isSelected ? 'Selected' : 'Use'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2>
          <UiIcon icon={BarChart3} size={18} /> Training data from your reviews
        </h2>
        <p className="hint">
          Shows how many events are ready, how many you&apos;ve manually approved or rejected, and how many disagreements were found — the best examples for teaching the sorter.
        </p>

        {dataset ? (
          <>
            <div className="crawlstats">
              <div className="crawlstat">
                <span className="crawlstat__value">{dataset.totalEvents}</span>
                <span className="crawlstat__label">Total events</span>
              </div>
              <div className="crawlstat">
                <span className="crawlstat__value">{dataset.onnxScored}</span>
                <span className="crawlstat__label">Sorted</span>
                <span className="crawlstat__hint">{coveragePct}% checked</span>
              </div>
              <div className={`crawlstat${dataset.uncertainCount > 0 ? ' onnxstat--warn' : ''}`}>
                <span className="crawlstat__value">{dataset.uncertainCount}</span>
                <span className="crawlstat__label">Uncertain</span>
                {onNavigateQueue && dataset.uncertainCount > 0 && (
                  <button type="button" className="evs-linky" onClick={() => onNavigateQueue('uncertain')}>
                    Inspect queue
                  </button>
                )}
              </div>
              <div className="crawlstat">
                <span className="crawlstat__value">{dataset.manualApproved} / {dataset.manualRejected}</span>
                <span className="crawlstat__label">Your reviews</span>
                <span className="crawlstat__hint">approved / rejected</span>
              </div>
              <div className="crawlstat">
                <span className="crawlstat__value">{dataset.llmVetted ?? 0} / {dataset.llmRejected ?? 0}</span>
                <span className="crawlstat__label">Second-opinion</span>
                <span className="crawlstat__hint">kept / rejected</span>
              </div>
              <div className={`crawlstat${dataset.disagreements > 0 ? ' onnxstat--warn' : ''}`}>
                <span className="crawlstat__value">{dataset.disagreements}</span>
                <span className="crawlstat__label">Disagreements</span>
                {onNavigateQueue && dataset.disagreements > 0 ? (
                  <button type="button" className="evs-linky" onClick={() => onNavigateQueue('disagreed')}>
                    Inspect queue
                  </button>
                ) : (
                  <span className="crawlstat__hint">Sorter vs review</span>
                )}
              </div>
            </div>

            {categoryEntries.length > 0 && (
              <div className="onnx__cats">
                <span className="onnx__sublabel">Category distribution</span>
                <div className="chiprow">
                  {categoryEntries.map(([cat, count]) => (
                    <span key={cat} className="badge onnx__cat">
                      <span>{cat}</span>
                      <span className="onnxtable__mono">{count}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {((dataset.warnings && dataset.warnings.length > 0) || lowNegatives) && (
              <div className="onnx__warnings">
                {dataset.warnings?.map((w, i) => (
                  <div key={i} className="onnx__warning">
                    <UiIcon icon={AlertTriangle} size={14} /> <span>{w}</span>
                  </div>
                ))}
                {lowNegatives && !dataset.warnings?.some((w) => w.toLowerCase().includes('negative')) && (
                  <div className="onnx__warning">
                    <UiIcon icon={AlertTriangle} size={14} />{' '}
                    <span>Few rejected examples ({negativeCount}). Enable &ldquo;Include starter non-event examples&rdquo; when exporting training data.</span>
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <p className="hint">{loading ? 'Loading training data stats' : 'Training data statistics unavailable.'}</p>
        )}

        <div className="onnx__export">
          <div className="onnx__export-bar">
            <button type="button" className="primary" onClick={() => void handleExport()} disabled={busyAction !== null}>
              {busyAction === 'export' ? 'Exporting' : 'Export training data'}
            </button>
            <label className="toggle">
              <input
                type="checkbox"
                checked={bootstrapNegatives}
                onChange={(e) => {
                  setBootstrapTouched(true);
                  setBootstrapNegatives(e.target.checked);
                }}
              />
              <span>Include starter non-event examples</span>
              {lowNegatives && <span className="badge badge--accent">Recommended</span>}
            </label>
          </div>

          {exportRes && exportRes.ok && (
            <div className="onnx__export-res">
              <div>
                <strong>Exported:</strong> <code>{exportRes.path || exportRes.file || 'training data'}</code>
              </div>
              <div className="onnx__splits">
                {(exportRes.splits?.train ?? exportRes.counts?.train) != null && (
                  <span className="badge onnxtable__mono">training {exportRes.splits?.train ?? exportRes.counts?.train}</span>
                )}
                {(exportRes.splits?.val ?? exportRes.counts?.val) != null && (
                  <span className="badge onnxtable__mono">validation {exportRes.splits?.val ?? exportRes.counts?.val}</span>
                )}
                {(exportRes.splits?.test ?? exportRes.counts?.test) != null && (
                  <span className="badge onnxtable__mono">test {exportRes.splits?.test ?? exportRes.counts?.test}</span>
                )}
                {exportRes.counts?.positives != null && (
                  <span className="badge badge--live onnxtable__mono">+ {exportRes.counts.positives}</span>
                )}
                {exportRes.counts?.negatives != null && (
                  <span className="badge badge--danger onnxtable__mono">- {exportRes.counts.negatives}</span>
                )}
                {exportRes.counts?.bootstrapNegatives != null && exportRes.counts.bootstrapNegatives > 0 && (
                  <span className="badge onnxtable__mono">starter {exportRes.counts.bootstrapNegatives}</span>
                )}
                {exportRes.total != null && (
                  <span className="badge onnxtable__mono">total {exportRes.total}</span>
                )}
              </div>
              {exportRes.message && <p className="hint hint--flush">{exportRes.message}</p>}
            </div>
          )}
        </div>

        <details className="onnx__cli">
          <summary className="onnx__sublabel">Developer training commands</summary>
          <div className="onnx__cli-head">
            <span className="hint hint--flush">Run locally to export data, train a model, and benchmark accuracy.</span>
            <button type="button" className="sm" onClick={() => void copyCli()}>
              {copiedCli ? <><UiIcon icon={Check} size={14} /> Copied</> : 'Copy commands'}
            </button>
          </div>
          <pre className="onnx__cli-code"><code>{TRAINING_CLI}</code></pre>
        </details>
      </section>
    </>
  );
}
