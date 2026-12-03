import { useEffect, useState } from 'react';
import { api, type LocationEnrichment } from '../api.js';
import { Camera, Sun, UiIcon } from './UiIcon.js';

const LIGHT_LABEL: Record<string, string> = {
  golden_hour: 'Golden hour',
  blue_hour: 'Blue hour',
  daylight: 'Daylight',
  night_astro: 'Night / Astro',
  overcast: 'Overcast / Soft',
};

/** Compact badge row for spot/candidate AI verdicts (photo appeal, subject, best light). */
export function LocationAiBadges({ ai }: { ai: LocationEnrichment }) {
  return (
    <div className="chiprow">
      {ai.photoScore != null && (
        <span className="chip" title="AI photo appeal score"><UiIcon icon={Camera} size={14} /> {ai.photoScore}/100</span>
      )}
      {ai.subject && <span className="chip">{ai.subject}</span>}
      {ai.bestLight && <span className="chip"><UiIcon icon={Sun} size={14} /> {LIGHT_LABEL[ai.bestLight] ?? ai.bestLight}</span>}
      {!ai.worthShooting && <span className="chip">Low photo potential</span>}
    </div>
  );
}

/**
 * Reusable AI Scouting Card for spots, places, and OSM candidates.
 * Runs System One decision scoring + optional generative notes/tags, and lets
 * editors preview and apply suggestions non-destructively.
 */
export default function LocationAiCard({
  kind,
  id,
  initial,
  canApply,
  onApplied,
  onEnriched,
}: {
  kind: 'spot' | 'place' | 'candidate';
  id: string;
  initial?: LocationEnrichment;
  canApply?: boolean;
  onApplied?: () => Promise<void> | void;
  onEnriched?: (ai: LocationEnrichment) => void;
}) {
  const [ai, setAi] = useState<LocationEnrichment | undefined>(initial);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setAi(initial);
    setStatus('');
    setError('');
  }, [id, initial]);

  async function run(apply: boolean) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      if (kind === 'spot') {
        const res = await api.enrichSpot(id, apply);
        setAi(res.enrichment);
        onEnriched?.(res.enrichment);
        if (res.applied) {
          setStatus('Applied AI notes, tags & good times.');
          await onApplied?.();
        }
      } else if (kind === 'place') {
        const res = await api.enrichPlace(id, apply);
        setAi(res.enrichment);
        onEnriched?.(res.enrichment);
        if (res.applied) {
          setStatus('Applied AI scouting notes.');
          await onApplied?.();
        }
      } else {
        const res = await api.enrichCandidate(id);
        setAi(res.enrichment);
        onEnriched?.(res.enrichment);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ marginTop: 10 }}>
      <h4>AI Scouting</h4>
      {ai ? (
        <>
          <LocationAiBadges ai={ai} />
          {ai.notes && <p className="panel__notes">{ai.notes}</p>}
          {ai.tags.length > 0 && (
            <div className="chiprow">
              {ai.tags.map((t) => <span key={t} className="chip">#{t}</span>)}
            </div>
          )}
          <p className="hint" style={{ marginTop: 4 }}>
            Model: {ai.model || 'AI'}
            {ai.worthProbability != null ? ` · confidence ${Math.round(ai.worthProbability * 100)}%` : ''}
          </p>
        </>
      ) : (
        <p className="hint">Score photo appeal, subject, best light, and scouting notes with configured AI models.</p>
      )}
      {error && <p className="status-line error">{error}</p>}
      {status && <p className="hint">{status}</p>}
      <div className="panel__actions" style={{ marginTop: 6 }}>
        <button type="button" disabled={busy} onClick={() => void run(false)}>
          {busy ? 'Analysing' : ai ? 'Re-analyse with AI' : 'Analyse with AI'}
        </button>
        {canApply && kind !== 'candidate' && (
          <button type="button" className="primary" disabled={busy} onClick={() => void run(true)}>
            {busy ? 'Applying' : 'Apply to blanks'}
          </button>
        )}
      </div>
    </div>
  );
}
