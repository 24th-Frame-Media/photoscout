import { api } from './api.js';

/**
 * Where the Convoyage app lives, from the server's CONVOYAGE_URL via GET /api/settings.
 * Read once per page load; '' when it is not set, in which case no link is offered.
 */
let cached: Promise<string> | null = null;

export function convoyageUrl(): Promise<string> {
  cached ??= api.settings().then((s) => s.convoyageUrl ?? '').catch(() => '');
  return cached;
}

/** The cruise's page in Convoyage, or null when Convoyage is not configured. */
export function convoyageCruiseLink(base: string, eventId: string): string | null {
  return base ? `${base.replace(/\/+$/, '')}/cruise/${encodeURIComponent(eventId)}` : null;
}
