import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Shoot, type ShootInput, type User } from './api.js';

/** The slice of the diary the page is showing, as ISO instants. */
export interface ShootsRange {
  from: string;
  to: string;
}

/**
 * The signed-in user's shoots for one range of days, refetched when the range
 * changes. A visitor has no diary: the hook stays empty and never calls the API.
 *
 * Creating, updating and deleting refresh the local list from the server's
 * answer, so the page does not have to reload the whole range.
 */
export function useShoots(user: User | null, range: ShootsRange | null) {
  const [shoots, setShoots] = useState<Shoot[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reloads, setReloads] = useState(0);
  // Only the newest range's answer may land; a slow earlier one is dropped.
  const generation = useRef(0);

  const from = range?.from ?? '';
  const to = range?.to ?? '';
  const enabled = Boolean(user && from && to);

  useEffect(() => {
    if (!enabled) {
      setShoots([]);
      setLoading(false);
      setError('');
      return;
    }
    const gen = ++generation.current;
    let stop = false;
    setLoading(true);
    setError('');
    api.shoots(from, to)
      .then((list) => { if (!stop && gen === generation.current) setShoots(list); })
      .catch((err) => { if (!stop && gen === generation.current) setError((err as Error).message); })
      .finally(() => { if (!stop && gen === generation.current) setLoading(false); });
    return () => { stop = true; };
  }, [enabled, from, to, reloads]);

  const create = useCallback(async (input: ShootInput): Promise<Shoot> => {
    const shoot = await api.createShoot(input);
    setShoots((list) => [...list.filter((s) => s.id !== shoot.id), shoot]);
    setError('');
    return shoot;
  }, []);

  const update = useCallback(async (id: string, input: ShootInput): Promise<Shoot> => {
    const shoot = await api.updateShoot(id, input);
    setShoots((list) => list.map((s) => (s.id === shoot.id ? shoot : s)));
    setError('');
    return shoot;
  }, []);

  const remove = useCallback(async (id: string): Promise<void> => {
    await api.deleteShoot(id);
    setShoots((list) => list.filter((s) => s.id !== id));
    setError('');
  }, []);

  const reload = useCallback(() => setReloads((n) => n + 1), []);

  return { shoots, loading, error, create, update, remove, reload };
}
