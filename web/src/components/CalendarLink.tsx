import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Calendar, UiIcon } from './UiIcon.js';

/**
 * The secret link a calendar app subscribes to: your selected events and shoots.
 * Only a hash is kept, so the link is shown once, when it is made; making
 * another replaces the old one. Settings shows it in full; compact is for the
 * calendar page, where it sits under the controls.
 */
export default function CalendarLink({ compact = false }: { compact?: boolean }) {
  const [exists, setExists] = useState<boolean | null>(null);
  const [url, setUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.calendarLink().then((r) => setExists(r.exists)).catch((err) => setError((err as Error).message)); }, []);

  const run = async (fn: () => Promise<void>) => {
    setError('');
    setCopied(false);
    setBusy(true);
    try { await fn(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const make = () => run(async () => { setUrl((await api.makeCalendarLink()).url); setExists(true); });
  const revoke = () => run(async () => { await api.revokeCalendarLink(); setUrl(''); setExists(false); });
  const copy = () => run(async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // Clipboard access can be denied; the input still selects on focus.
      setError('Could not copy automatically. Select the link and copy it.');
    }
  });

  return (
    <section className={`calendarlink${compact ? ' mt-12' : ''}`}>
      <h2><UiIcon icon={Calendar} size={18} /> Calendar link</h2>
      <p className="hint">
        Subscribe from Google Calendar, Apple Calendar or Outlook to see your selected events and shoots.
        The feed is private to you: keep the link to yourself, since anyone with it can read it.
      </p>
      {url && (
        <>
          <input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Calendar link" />
          <p className="hint">Copy it now. It cannot be shown again; make a new one if you lose it.</p>
        </>
      )}
      <div className="eventcard__actions">
        <button className="primary" disabled={busy || exists === null} onClick={() => void make()}>{exists ? 'Make a new link' : 'Make a link'}</button>
        {url && <button disabled={busy} onClick={() => void copy()}>{copied ? 'Copied' : 'Copy link'}</button>}
        {exists && <button disabled={busy} onClick={() => void revoke()}>Turn it off</button>}
        {exists && !url && <span className="hint">You have a link. Making a new one stops the old one working.</span>}
      </div>
      {error && <p className="status-line error">{error}</p>}
    </section>
  );
}
