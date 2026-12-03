import { activityFetch as fetch } from '../../activity.js';
import type {
  AdminEvent, CrawlerFind, CrawlerPageRow, CrawlerStatus, CrawlPageReport, DecisionTestResponse, DensityArea, DensityGrid, DensityStatus, EventEdit, EventTopic, GeocodeResult,
  IcalPreview, LlmQueueResponse, LlmStatus, LogEntry, NotifyStatus, OnnxDatasetStats, OnnxExportResponse, OnnxModelsResponse, OnnxRunResponse, PhotoConditions, ReviewDecision, Settings, StatusResponse, TaskStatus, VenueHistory, VenueReading, VersionInfo,
} from './types.js';

export * from './types.js';

/** The events engine's own API, which the server only opens to admins. */
const BASE = '/api/events-admin';

/** The events service has no address yet (the proxy answers 503). */
export class NotSetUp extends Error {
  constructor() { super('Set the events service URL under Instance first.'); this.name = 'NotSetUp'; }
}
export class Unauthorized extends Error {}

function failure(res: Response, body: { error?: string }): Error {
  if (res.status === 503) return new NotSetUp();
  if (res.status === 401) return new Unauthorized(body.error ?? 'Sign in again');
  return new Error(body.error ?? `HTTP ${res.status}`);
}

async function raw(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(BASE + path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
}

async function call<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await raw(path, method, body, signal);
  if (!res.ok) throw failure(res, await res.json().catch(() => ({})));
  return res.json() as Promise<T>;
}

/** For calls whose refusal carries a reason worth showing (a busy task, a bad feed). */
async function callLenient<T extends object>(path: string, body: unknown, fallback: T): Promise<T> {
  const res = await raw(path, 'POST', body);
  if (res.status === 503 || res.status === 401) throw failure(res, await res.json().catch(() => ({})));
  const data = (await res.json().catch(() => ({}))) as Partial<T>;
  return { ...fallback, message: `HTTP ${res.status}`, ...data } as T;
}

type Ok = { ok: boolean; message: string };

export const api = {
  status: (signal?: AbortSignal) => call<StatusResponse>('/status', 'GET', undefined, signal),
  settings: () => call<Settings>('/settings'),
  saveSettings: (s: Partial<Settings>) => call<Settings>('/settings', 'PUT', s),
  topics: () => call<{ topics: EventTopic[]; categories?: string[]; categoryTree?: Record<string, string[]> }>('/topics'),
  geocode: (q: string) => call<GeocodeResult[]>(`/geocode?q=${encodeURIComponent(q)}`),
  refresh: () => call<StatusResponse>('/refresh', 'POST', {}),
  version: () => call<VersionInfo>('/version'),
  crawlerStatus: (signal?: AbortSignal) => call<CrawlerStatus>('/crawler/status', 'GET', undefined, signal),
  crawlerPages: (sort: 'reads' | 'recent' | 'yield') => call<{ pages: CrawlerPageRow[]; problem?: string }>(`/crawler/pages?sort=${sort}`),
  crawlerEvents: () => call<{ events: CrawlerFind[]; count: number; problem?: string }>('/crawler/events'),
  crawlerRun: () => call<{ ok: boolean; message?: string }>('/crawler/run', 'POST', {}),
  crawlerCrawl: (url: string) =>
    callLenient<CrawlPageReport>('/crawler/crawl', { url }, { url, ok: false, message: '', events: [], links: 0, feeds: [] }),
  icalPreview: (url: string) => callLenient<IcalPreview>('/ical/preview', { url }, { url, ok: false, message: '' } as IcalPreview),
  notifyStatus: () => call<NotifyStatus>('/notify/status'),
  notifyLooks: (id: string) => call<Ok>('/notify/looks', 'POST', { id }),
  notifyTest: (id: string) => call<Ok>('/notify/test', 'POST', { id }),
  llmStatus: () => call<LlmStatus>('/llm/status'),
  onnxModels: () => call<OnnxModelsResponse>('/onnx/models'),
  onnxDataset: () => call<OnnxDatasetStats>('/onnx/dataset'),
  onnxExport: (bootstrapNegatives = false) =>
    callLenient<OnnxExportResponse>('/onnx/export', { bootstrapNegatives }, { ok: false }),
  onnxReload: () =>
    callLenient<{ ok: boolean; activeModel?: string | null; loadedModel?: string | null; message?: string; error?: string }>('/onnx/reload', {}, { ok: false }),
  onnxRun: (force = false) =>
    callLenient<OnnxRunResponse>('/onnx/run', { force }, { ok: false }),
  llmDecideTest: (
    opts?:
      | string
      | {
          serviceId?: string;
          state?: { title: string; venue?: string; address?: string; source?: string; description?: string };
          includeOnnx?: boolean;
        },
  ) => {
    const payload =
      typeof opts === 'string'
        ? { sample: true, ...(opts ? { serviceId: opts } : {}) }
        : opts?.state
          ? {
              sample: false,
              state: opts.state,
              ...(opts.serviceId ? { serviceId: opts.serviceId } : {}),
              ...(opts.includeOnnx !== undefined ? { includeOnnx: opts.includeOnnx } : {}),
            }
          : {
              sample: true,
              ...(opts?.serviceId ? { serviceId: opts.serviceId } : {}),
              ...(opts?.includeOnnx !== undefined ? { includeOnnx: opts.includeOnnx } : {}),
            };
    return callLenient<DecisionTestResponse>('/llm/decide', payload, { ok: false });
  },
  llmQueue: (status = 'all', limit = 100) => call<LlmQueueResponse>(`/llm/queue?status=${encodeURIComponent(status)}&limit=${limit}`),
  llmReset: () => call<{ cleared: number }>('/llm/reset', 'POST', {}),
  visionReset: () => call<{ cleared: number }>('/vision/reset', 'POST', {}),
  // `since` is the highest sequence number already held, so a poll carries only what is new.
  tasks: (since = 0, signal?: AbortSignal) => call<{ tasks: TaskStatus[]; log: LogEntry[]; seq: number }>(`/tasks?since=${since}`, 'GET', undefined, signal),
  // A refused run (already going, or sharing a busy browser) answers 409 with a reason worth showing.
  runTask: (name: string, body: { holdSeconds?: number } = {}) => callLenient<Ok>(`/tasks/${encodeURIComponent(name)}/run`, body, { ok: false, message: '' }),
  enableTask: (name: string, enabled: boolean) => callLenient<Ok>(`/tasks/${encodeURIComponent(name)}/enable`, { enabled }, { ok: false, message: '' }),
  densityStatus: (signal?: AbortSignal) => call<DensityStatus>('/density/status', 'GET', undefined, signal),
  densityRefresh: () => call<Ok>('/density/refresh', 'POST', {}),
  densityDiscover: () => call<Ok>('/density/discover', 'POST', {}),
  densityAreas: () => call<{ areas: DensityArea[] }>('/density/areas'),
  venues: (area: string) => call<VenueReading[]>(`/density/${encodeURIComponent(area)}/venues`),
  venueHistory: (area: string, venue: string, days = 14) =>
    call<VenueHistory>(`/density/${encodeURIComponent(area)}/history?venue=${encodeURIComponent(venue)}&days=${days}`),
  densityGrid: (area: string, query = '') => call<DensityGrid>(`/density/${encodeURIComponent(area)}${query}`),
  photo: () => call<PhotoConditions>('/photo'),
  // The whole upcoming list as the engine has it, hidden events included (the public list leaves them out).
  events: () => call<AdminEvent[]>('/events'),
  reviewEvents: (archived = false, limit = 500) =>
    call<AdminEvent[]>(`/events?includeRaw=1&limit=${limit}${archived ? '&archived=1' : ''}`),
  event: (group: string) => call<AdminEvent>(`/events/${encodeURIComponent(group)}`),
  editEvent: (group: string, patch: EventEdit) => call<{ updated: string[]; event: AdminEvent }>(`/events/${encodeURIComponent(group)}`, 'PATCH', patch),
  reviewEvent: (group: string, decision: ReviewDecision, reason = '') =>
    call<{ ok: boolean; event: AdminEvent }>(`/events/${encodeURIComponent(group)}/review`, 'POST', { decision, reason }),
  revetEvent: (group: string) =>
    call<{ ok: boolean; cleared: number; event: AdminEvent | null }>(`/events/${encodeURIComponent(group)}/revet`, 'POST', {}),
  mergeEvents: (groups: string[], parent?: string) => call<{ group: string; merged: number }>('/merge', 'POST', { groups, parent }),
  unmergeEvent: (group: string) => call<{ split: number }>(`/unmerge/${encodeURIComponent(group)}`, 'POST', {}),
  setEventParent: (group: string, id: number) => call<{ event: AdminEvent | null }>(`/events/${encodeURIComponent(group)}/parent`, 'POST', { id }),
  hideEventForAll: (group: string, hidden: boolean) => call<{ ok: boolean }>(`/groups/${encodeURIComponent(group)}`, 'POST', { hidden }),
  archivePast: () => call<{ archived?: number }>('/archive', 'POST', {}),
};
