import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Clock, UiIcon, X } from '../../components/UiIcon.js';
import { api as coreApi, type TaskStatus as CoreTask } from '../../api.js';
import { activitySnapshot } from '../../activity.js';
import {
  api, type CrawlerStatus, type LlmQueueResponse, type LlmStatus, type LogEntry, type StatusResponse, type TaskStatus,
} from './api.js';

interface MonitorIssue {
  key: string;
  severity: 'error' | 'warning';
  source: string;
  message: string;
  at?: string;
  /** A source that has not been configured, rather than one that broke. */
  setup?: boolean;
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function fmtAgo(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))}s ago`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m ago`;
  return `${Math.round(ms / 3_600_000)}h ago`;
}

/** "(unofficial)" and "(Stealth Browser)" are implementation notes, not names. */
function sourceName(label: string): string {
  return label.replace(/\s*\((?:unofficial|stealth browser)\)\s*$/i, '').trim();
}

/**
 * Unified Live Operations Monitor showing core + events tasks, scraper/crawler
 * stats, source health, AI backlog, and aggregated system errors.
 */
export default function OpsMonitor({ compact = false }: { compact?: boolean }) {
  const [live, setLive] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionNote, setActionNote] = useState('');
  const [loadErr, setLoadErr] = useState('');
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

  const [coreTasks, setCoreTasks] = useState<CoreTask[]>([]);
  const [eventTasks, setEventTasks] = useState<TaskStatus[]>([]);
  const [consoleLogs, setConsoleLogs] = useState<LogEntry[]>([]);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [crawler, setCrawler] = useState<CrawlerStatus | null>(null);
  const [llm, setLlm] = useState<LlmStatus | null>(null);
  const [llmQueue, setLlmQueue] = useState<LlmQueueResponse | null>(null);
  const seqRef = useRef(0);

  const poll = useCallback(async (signal?: AbortSignal) => {
    const errors: string[] = [];
    const results = await Promise.allSettled([
      coreApi.tasks().then((r) => setCoreTasks(r.tasks)),
      api.tasks(seqRef.current, signal).then((r) => {
        setEventTasks(r.tasks);
        seqRef.current = r.seq;
        if (r.log.length > 0) {
          setConsoleLogs((prev) => [...prev, ...r.log].slice(-120));
        }
      }),
      api.status(signal).then(setStatus),
      api.crawlerStatus(signal).then(setCrawler),
      api.llmStatus().then(setLlm),
      api.llmQueue('all', 50).then(setLlmQueue),
    ]);
    for (const r of results) {
      if (r.status === 'rejected' && (r.reason as { name?: string })?.name !== 'AbortError') {
        errors.push((r.reason as Error)?.message ?? 'Status poll failed');
      }
    }
    setLoadErr(errors[0] ?? '');
    setUpdatedAt(Date.now());
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void poll(controller.signal);
    if (!live) return () => controller.abort();
    const timer = setInterval(() => {
      if (!document.hidden) void poll(controller.signal);
    }, 3000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [live, poll]);

  const runCoreTask = async (name: string) => {
    setBusy(`core:${name}`);
    setActionNote('');
    try {
      const r = await coreApi.runTask(name);
      setActionNote(`${name}: ${r.message}`);
      await poll();
    } catch (err) {
      setActionNote((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const runEventTask = async (name: string) => {
    setBusy(`ev:${name}`);
    setActionNote('');
    try {
      const r = await api.runTask(name);
      setActionNote(`${name}: ${r.message}`);
      await poll();
    } catch (err) {
      setActionNote((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const toggleEventTask = async (t: TaskStatus) => {
    setBusy(`toggle:${t.name}`);
    try {
      await api.enableTask(t.name, !t.enabled);
      await poll();
    } finally {
      setBusy(null);
    }
  };

  const runCrawler = async () => {
    setBusy('crawler');
    setActionNote('');
    try {
      const r = await api.crawlerRun();
      setActionNote(r.message ?? 'Crawler run triggered');
      await poll();
    } catch (err) {
      setActionNote((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  // Collect active errors and warnings across sources, crawler, tasks, AI, and client HTTP activity.
  const issues: MonitorIssue[] = [];
  for (const s of status?.sources ?? []) {
    if (s.state === 'error' || s.state === 'missing_config') {
      issues.push({
        key: `src-${s.name}`,
        severity: s.state === 'error' ? 'error' : 'warning',
        source: `Source · ${s.label}`,
        message: s.message || s.state,
        at: s.lastFetch ?? undefined,
        setup: s.state === 'missing_config',
      });
    }
  }
  if (crawler && !crawler.reachable) {
    issues.push({
      key: 'crawler-down',
      severity: 'error',
      source: 'Crawler',
      message: crawler.problem || 'Unreachable',
    });
  } else if (crawler?.last && (crawler.last.failed > 0 || crawler.last.blocked > 0)) {
    issues.push({
      key: 'crawler-warn',
      severity: 'warning',
      source: 'Crawler last cycle',
      message: `${crawler.last.failed} failed, ${crawler.last.blocked} blocked by robots.txt`,
      at: crawler.last.finishedAt ?? crawler.last.startedAt,
    });
  }
  for (const t of [...coreTasks, ...eventTasks]) {
    if (t.enabled && t.lastOk === false) {
      issues.push({
        key: `task-${t.name}`,
        severity: 'error',
        source: `Task · ${t.label}`,
        message: t.lastResult || 'Last run failed',
        at: t.lastRun ?? undefined,
      });
    }
  }
  if (llm?.enabled && !llm.reachable) {
    issues.push({
      key: 'llm-down',
      severity: 'error',
      source: 'AI models',
      message: llm.problem || 'Configured AI provider unreachable',
    });
  }
  for (const item of llmQueue?.queue ?? []) {
    if (item.status === 'failed') {
      issues.push({
        key: `llm-fail-${item.id}`,
        severity: 'warning',
        source: 'AI enrichment',
        message: `${item.title}: inference failed`,
      });
    }
  }
  for (const entry of activitySnapshot().filter((e) => e.level === 'error' || e.level === 'warning').slice(0, 8)) {
    issues.push({
      key: `act-${entry.id}`,
      severity: entry.level === 'error' ? 'error' : 'warning',
      source: entry.service,
      message: entry.message,
      at: new Date(entry.at).toISOString(),
    });
  }

  const errors = issues.filter((i) => !i.setup && i.severity === 'error');
  const warnings = issues.filter((i) => !i.setup && i.severity === 'warning');
  const setup = issues.filter((i) => i.setup);
  const health = errors.length > 0 ? 'Needs attention' : warnings.length > 0 ? 'Warnings' : 'Healthy';

  const runningCount = [...coreTasks, ...eventTasks].filter((t) => t.running).length + (crawler?.running ? 1 : 0) + (status?.refreshing ? 1 : 0);
  const queueCounts = { accepted: 0, rejected: 0, waiting: 0, failed: 0, enriched: 0 };
  for (const q of llmQueue?.queue ?? []) {
    queueCounts[q.status] = (queueCounts[q.status] ?? 0) + 1;
  }

  const cycle = crawler?.current ?? crawler?.last;

  return (
    <section className={`opsmon${compact ? ' opsmon--compact' : ''}`}>
      <div className="opsmon__bar">
        <div className="opsmon__heading">
          <div className="opsmon__titleline">
            <h2 className="m-0">Live Operations Monitor</h2>
            <span className={`opsmon__health opsmon__health--${errors.length ? 'bad' : warnings.length ? 'warn' : 'ok'}`}>
              {health}
            </span>
          </div>
          <p className="hint m-0">
            {updatedAt ? `Updated ${fmtTime(new Date(updatedAt).toISOString())}` : 'Waiting for first poll'} · tasks, sources, crawler, AI
          </p>
        </div>
        <div className="opsmon__controls">
          <label className="opsmon__live">
            <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />
            Auto-poll (3s)
          </label>
          <button type="button" onClick={() => void poll()}>Refresh now</button>
          <button type="button" onClick={() => void runEventTask('events')} disabled={busy !== null}>
            {busy === 'ev:events' ? 'Refreshing…' : 'Refresh events'}
          </button>
          <button type="button" onClick={() => void runCrawler()} disabled={busy !== null}>
            {busy === 'crawler' ? 'Starting…' : 'Run crawler'}
          </button>
        </div>
      </div>

      {actionNote && <p className="status-line ok">{actionNote}</p>}
      {loadErr && <p className="status-line error">{loadErr}</p>}

      <div className="opsmon__stats">
        <div className="opsmon__stat">
          <span className="opsmon__stat-label">Active jobs</span>
          <span className="opsmon__stat-value">{runningCount}</span>
          <span className="hint">{status?.refreshing ? 'Events refreshing' : 'Idle'}</span>
        </div>
        <div className={`opsmon__stat${errors.length ? ' opsmon__stat--bad' : ''}`}>
          <span className="opsmon__stat-label">Errors</span>
          <span className="opsmon__stat-value">{errors.length}</span>
          <span className="hint">{warnings.length} warning{warnings.length === 1 ? '' : 's'} · {setup.length} setup</span>
        </div>
        <div className="opsmon__stat">
          <span className="opsmon__stat-label">Pages this cycle</span>
          <span className="opsmon__stat-value">{crawler?.reachable ? (cycle?.fetched ?? 0) : 0}</span>
          <span className="hint">{crawler?.reachable ? `${cycle?.events ?? 0} events · ${cycle?.failed ?? 0} failed` : (crawler?.problem || 'Crawler offline')}</span>
        </div>
        <div className="opsmon__stat">
          <span className="opsmon__stat-label">Crawler queue</span>
          <span className="opsmon__stat-value">{crawler?.finds ?? 0}</span>
          <span className="hint">{crawler?.feeds ?? 0} feeds · {Object.values(crawler?.pages ?? {}).reduce((a, b) => a + b, 0)} known pages</span>
        </div>
        <div className="opsmon__stat">
          <span className="opsmon__stat-label">AI waiting</span>
          <span className="opsmon__stat-value">{llm?.backlog ?? llmQueue?.totalWaiting ?? 0}</span>
          <span className="hint">{llm ? `${llm.read} read · ${queueCounts.rejected} rejected` : 'Loading'}</span>
        </div>
      </div>

      <div className="opsmon__grid">
        <div className="opsmon__card">
          <h3>Errors ({errors.length})</h3>
          {errors.length === 0 ? (
            <p className="hint">No active errors.</p>
          ) : (
            <ul className="opsmon__list">
              {errors.map((issue) => (
                <li key={issue.key} className="opsmon__issue opsmon__issue--error">
                  <div>
                    <strong>{issue.source}</strong>
                    {issue.at && <span className="hint"> · {fmtAgo(issue.at)}</span>}
                    <div className="opsmon__msg">{issue.message}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {warnings.length > 0 && (
            <details className="opsmon__more">
              <summary>Warnings ({warnings.length})</summary>
              <ul className="opsmon__list">
                {warnings.map((issue) => (
                  <li key={issue.key} className="opsmon__issue opsmon__issue--warning">
                    <div>
                      <strong>{issue.source}</strong>
                      {issue.at && <span className="hint"> · {fmtAgo(issue.at)}</span>}
                      <div className="opsmon__msg">{issue.message}</div>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {setup.length > 0 && (
            <details className="opsmon__more">
              <summary>Setup needed ({setup.length})</summary>
              <ul className="opsmon__list">
                {setup.map((issue) => (
                  <li key={issue.key} className="opsmon__issue">
                    <div>
                      <strong>{issue.source}</strong>
                      {issue.at && <span className="hint"> · {fmtAgo(issue.at)}</span>}
                      <div className="opsmon__msg">{issue.message}</div>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>

        <div className="opsmon__card">
          <h3>Scraper &amp; Sources</h3>
          <div className="opsmon__tablewrap">
            <table className="crawltable opsmon__table">
              <thead>
                <tr><th>Source</th><th>State</th><th className="opsmon__num">Count</th><th>Last fetch</th></tr>
              </thead>
              <tbody>
                {(status?.sources ?? []).map((s) => (
                  <tr key={s.name}>
                    <td className="opsmon__srcname">{sourceName(s.label)}</td>
                    <td>
                      <span className={`evbadge opsmon__state ${s.state === 'error' ? 'evbadge--danger' : s.state === 'ok' ? 'evbadge--ok' : s.state === 'missing_config' ? 'evbadge--warn' : ''}`}>
                        {s.state === 'missing_config' ? 'Unconfigured' : s.state.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="opsmon__num">{s.count}</td>
                    <td title={s.message}>
                      <div>{fmtAgo(s.lastFetch)}</div>
                      {s.message && <div className="opsmon__note">{s.message}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {status?.refreshing && status.progress && (
            <div className="console opsmon__console">
              <div className="console__line console__line--start">
                <span className="console__text">Refreshing ({status.progress.found} found)…</span>
              </div>
              {status.progress.lines.slice(-6).map((line, i) => (
                <div key={i} className="console__line"><span className="console__text">{line}</span></div>
              ))}
            </div>
          )}
        </div>

        <div className="opsmon__card">
          <h3>Crawler Stats & Cycle Output</h3>
          {crawler ? (
            <>
              <div className="chiprow opsmon__chips">
                <span className="chip">
                  {crawler.reachable ? <><UiIcon icon={Activity} size={14} /> Reachable</> : <><UiIcon icon={X} size={14} /> Unreachable</>}
                </span>
                <span className="chip">
                  {crawler.running ? <><UiIcon icon={Activity} size={14} /> Running cycle</> : <><UiIcon icon={Clock} size={14} /> Idle</>}
                </span>
                {cycle && <span className="chip">Seeded: {cycle.seeded}</span>}
                {cycle && <span className="chip">Fetched: {cycle.fetched}</span>}
                {cycle && <span className="chip">Events: {cycle.events}</span>}
                {cycle && <span className="chip">Blocked: {cycle.blocked}</span>}
              </div>
              <div className="console">
                {(cycle?.lines ?? []).length === 0 ? (
                  <div className="console__empty">No recent crawler cycle log lines.</div>
                ) : (
                  (cycle?.lines ?? []).slice(-18).map((line, idx) => (
                    <div key={idx} className="console__line">
                      <span className="console__text">{line}</span>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <p className="hint">Loading crawler telemetry</p>
          )}
        </div>

        <div className="opsmon__card">
          <h3>Background Tasks ({coreTasks.length + eventTasks.length})</h3>
          <div className="opsmon__tablewrap">
            <table className="crawltable opsmon__table opsmon__tasks">
              <thead>
                <tr><th>Task</th><th>Status</th><th>Last run</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {coreTasks.map((t) => (
                  <tr key={`c-${t.name}`}>
                    <td>
                      <strong>{t.label}</strong>
                      <div className="hint">core</div>
                    </td>
                    <td>
                      <span className={`evbadge ${t.running ? 'evbadge--warn' : t.lastOk === false ? 'evbadge--danger' : 'evbadge--ok'}`}>
                        {t.running ? 'running' : t.lastOk === false ? 'failed' : 'ready'}
                      </span>
                    </td>
                    <td>
                      {fmtAgo(t.lastRun)}
                      {t.lastResult && <div className="hint opsmon__result">{t.lastResult}</div>}
                    </td>
                    <td>
                      <button type="button" onClick={() => void runCoreTask(t.name)} disabled={t.running || busy !== null}>
                        Run
                      </button>
                    </td>
                  </tr>
                ))}
                {eventTasks.map((t) => (
                  <tr key={`e-${t.name}`}>
                    <td>
                      <strong>{t.label}</strong>
                      <div className="hint">events · {t.schedule || (t.intervalMinutes ? `${t.intervalMinutes}m` : 'manual')}</div>
                    </td>
                    <td>
                      <span className={`evbadge ${!t.enabled ? '' : t.running ? 'evbadge--warn' : t.lastOk === false ? 'evbadge--danger' : 'evbadge--ok'}`}>
                        {!t.enabled ? 'disabled' : t.running ? 'running' : t.lastOk === false ? 'failed' : 'ready'}
                      </span>
                    </td>
                    <td>
                      {fmtAgo(t.lastRun)}
                      {t.lastResult && <div className="hint opsmon__result">{t.lastResult}</div>}
                    </td>
                    <td className="opsmon__taskbtns">
                      <button type="button" onClick={() => void runEventTask(t.name)} disabled={t.running || busy !== null}>
                        Run
                      </button>
                      {t.canDisable && (
                        <button type="button" onClick={() => void toggleEventTask(t)} disabled={busy !== null}>
                          {t.enabled ? 'Off' : 'On'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="opsmon__card opsmon__wide">
        <div className="opsmon__bar opsmon__bar--tight">
          <h3 className="m-0">Live Task Log ({consoleLogs.length})</h3>
          {consoleLogs.length > 0 && (
            <button type="button" className="linkbtn" onClick={() => setConsoleLogs([])}>Clear view</button>
          )}
        </div>
        <div className="console opsmon__log">
          {consoleLogs.length === 0 ? (
            <div className="console__empty">Waiting for task output…</div>
          ) : (
            consoleLogs.slice(-40).map((entry) => (
              <div
                key={entry.seq}
                className={`console__line console__line--${entry.kind}${entry.failed ? ' is-failed' : ''}`}
              >
                <span className="console__time">{fmtTime(entry.at)}</span>
                <span className="console__task">{entry.task}</span>
                <span className="console__text">{entry.line}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
