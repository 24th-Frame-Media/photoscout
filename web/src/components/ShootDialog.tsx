import { useEffect, useState, type FormEvent } from 'react';
import type { Shoot, ShootInput, ShootStatus } from '../api.js';
import Modal from './Modal.js';
import { Camera, UiIcon, XCircle } from './UiIcon.js';

export interface ShootDialogProps {
  open: boolean;
  /** A shoot to edit, or the seeds of a new one (the day and hours, a spot). */
  initial?: Partial<Shoot>;
  onSave: (input: ShootInput) => Promise<unknown>;
  onDelete?: () => Promise<unknown>;
  onClose: () => void;
}

const STATUSES: { key: ShootStatus; label: string }[] = [
  { key: 'planned', label: 'Planned' },
  { key: 'booked', label: 'Booked' },
  { key: 'done', label: 'Done' },
  { key: 'cancelled', label: 'Cancelled' },
];

const pad = (n: number): string => String(n).padStart(2, '0');

/** A local `YYYY-MM-DDTHH:mm` for a datetime-local input, from an ISO instant or one already in that shape. */
function toLocalInput(value?: string | null): string {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value)) return value.slice(0, 16);
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Today at 09:00, the default a new shoot starts at when nothing better is known. */
function defaultStart(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T09:00`;
}

/**
 * Make or change a shoot: title, when, status and notes. Kept generic so the
 * calendar and Plan Shoot share it; the caller owns the API call and the list.
 * Escape, the backdrop and the close button all close it (see Modal).
 */
export default function ShootDialog({ open, initial, onSave, onDelete, onClose }: ShootDialogProps) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [start, setStart] = useState(() => toLocalInput(initial?.startTime) || defaultStart());
  const [end, setEnd] = useState(() => toLocalInput(initial?.endTime));
  const [status, setStatus] = useState<ShootStatus>(initial?.status ?? 'planned');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Reopen with whatever the caller now holds: the seeds for a new shoot, or the shoot being edited.
  const signature = [open, initial?.id, initial?.title, initial?.startTime, initial?.endTime, initial?.status, initial?.notes].join('\u0000');
  useEffect(() => {
    if (!open) return;
    setTitle(initial?.title ?? '');
    setStart(toLocalInput(initial?.startTime) || defaultStart());
    setEnd(toLocalInput(initial?.endTime));
    setStatus(initial?.status ?? 'planned');
    setNotes(initial?.notes ?? '');
    setError('');
    setBusy(false);
    // `signature` carries every seed above; the object itself changes identity each render.
  }, [signature]);

  if (!open) return null;

  const editing = Boolean(initial?.id);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const clean = title.trim();
    if (!clean) {
      setError('Give the shoot a title.');
      return;
    }
    const startMs = Date.parse(start);
    if (Number.isNaN(startMs)) {
      setError('Pick a start time.');
      return;
    }
    const endMs = end ? Date.parse(end) : NaN;
    if (end && Number.isNaN(endMs)) {
      setError('The end time is not a date.');
      return;
    }
    if (end && endMs < startMs) {
      setError('The end cannot be before the start.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSave({
        title: clean,
        startTime: new Date(startMs).toISOString(),
        endTime: end ? new Date(endMs).toISOString() : null,
        notes,
        status,
        spotId: initial?.spotId ?? null,
        lat: initial?.lat ?? null,
        lng: initial?.lng ?? null,
        spotName: initial?.spotName ?? '',
      });
      onClose();
    } catch (err) {
      setError((err as Error).message || 'Could not save the shoot.');
      setBusy(false);
    }
  }

  async function remove() {
    if (!onDelete || !window.confirm('Delete this shoot?')) return;
    setBusy(true);
    setError('');
    try {
      await onDelete();
      onClose();
    } catch (err) {
      setError((err as Error).message || 'Could not delete the shoot.');
      setBusy(false);
    }
  }

  return (
    <Modal label={editing ? 'Edit shoot' : 'Add shoot'} size="small" onClose={onClose} className="shootdialog">
      <form className="shootform" onSubmit={submit}>
        <h2 className="shootform__title"><UiIcon icon={Camera} size={18} /> {editing ? 'Edit shoot' : 'Add shoot'}</h2>
        {initial?.spotName && <p className="hint"><UiIcon icon={Camera} size={14} /> {initial.spotName}</p>}

        <label className="shootform__field">
          <span>Title</span>
          <input value={title} maxLength={150} required autoFocus onChange={(e) => setTitle(e.target.value)} />
        </label>

        <label className="shootform__field">
          <span>Starts</span>
          <input type="datetime-local" value={start} required onChange={(e) => setStart(e.target.value)} />
        </label>

        <label className="shootform__field">
          <span>Ends <span className="hint">(optional)</span></span>
          <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>

        <label className="shootform__field">
          <span>Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as ShootStatus)}>
            {STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>

        <label className="shootform__field">
          <span>Notes</span>
          <textarea value={notes} maxLength={4000} rows={4} onChange={(e) => setNotes(e.target.value)} />
        </label>

        {error && <p className="status-line error" role="alert">{error}</p>}

        <div className="shootform__actions">
          {onDelete && editing && (
            <button type="button" className="shootform__delete" onClick={remove} disabled={busy}>
              <UiIcon icon={XCircle} size={14} /> Delete
            </button>
          )}
          <span className="shootform__spacer" />
          <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Add shoot'}</button>
        </div>
      </form>
    </Modal>
  );
}
