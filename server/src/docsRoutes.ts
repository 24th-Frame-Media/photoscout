import { Router } from 'express';
import { buildOpenApiSpec } from './openapi.js';
import { publicUrl } from './oauth.js';

const DOCS_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>PhotoScout API Docs</title>
  <style>
    :root { --bg:#0d1016; --panel:#141923; --panel2:#1b2230; --border:#273144; --text:#e8edf5; --muted:#93a1b8; --accent:#4cc3ff; --green:#22c55e; --amber:#f59e0b; --red:#ef4444; --purple:#c084fc; }
    * { box-sizing:border-box; }
    body { margin:0; font:14px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); }
    a { color:var(--accent); text-decoration:none; }
    header { position:sticky; top:0; z-index:10; display:flex; flex-wrap:wrap; gap:12px; align-items:center; justify-content:space-between; padding:14px 20px; background:rgba(13,16,22,.92); backdrop-filter:blur(8px); border-bottom:1px solid var(--border); }
    .brand { display:flex; align-items:center; gap:10px; font-weight:700; font-size:17px; }
    .brand span { color:var(--accent); }
    .pill { font-size:12px; padding:2px 8px; border-radius:999px; background:var(--panel2); border:1px solid var(--border); color:var(--muted); }
    .controls { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
    input, button, textarea { font:inherit; color:var(--text); background:var(--panel2); border:1px solid var(--border); border-radius:8px; padding:6px 10px; }
    button { cursor:pointer; font-weight:600; }
    button.primary { background:var(--accent); border-color:var(--accent); color:#08121a; }
    main { max-width:1100px; margin:0 auto; padding:20px; }
    .intro { background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:16px 18px; margin-bottom:20px; }
    .intro h1 { margin:0 0 6px; font-size:22px; }
    .intro p { margin:0 0 8px; color:var(--muted); }
    .tag { margin:24px 0 10px; display:flex; align-items:baseline; gap:10px; }
    .tag h2 { margin:0; font-size:17px; }
    .tag span { color:var(--muted); font-size:13px; }
    .op { background:var(--panel); border:1px solid var(--border); border-radius:10px; margin-bottom:10px; overflow:hidden; }
    .op__head { display:flex; flex-wrap:wrap; align-items:center; gap:10px; padding:10px 14px; cursor:pointer; }
    .op__head:hover { background:rgba(255,255,255,.02); }
    .method { font-size:11px; font-weight:800; letter-spacing:.04em; text-transform:uppercase; padding:3px 8px; border-radius:6px; min-width:60px; text-align:center; }
    .m-get { background:rgba(76,195,255,.15); color:var(--accent); }
    .m-post { background:rgba(34,197,94,.16); color:var(--green); }
    .m-put, .m-patch { background:rgba(245,158,11,.16); color:var(--amber); }
    .m-delete { background:rgba(239,68,68,.16); color:var(--red); }
    .path { font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-weight:600; font-size:13.5px; }
    .summary { color:var(--muted); flex:1; min-width:180px; }
    .scope { font-family:ui-monospace,monospace; font-size:11.5px; color:var(--purple); background:rgba(192,132,252,.12); padding:2px 7px; border-radius:999px; }
    .op__body { display:none; border-top:1px solid var(--border); padding:14px; background:rgba(0,0,0,.15); }
    .op.open .op__body { display:block; }
    .params { display:grid; gap:8px; margin:10px 0; }
    .param { display:grid; grid-template-columns:160px 1fr; gap:8px; align-items:center; }
    .param label { font-family:ui-monospace,monospace; font-size:12.5px; }
    .param small { display:block; color:var(--muted); font-family:system-ui,sans-serif; font-size:11.5px; }
    pre { margin:10px 0 0; padding:12px; background:#090c11; border:1px solid var(--border); border-radius:8px; overflow:auto; max-height:360px; font-size:12px; }
    .try-row { display:flex; gap:8px; align-items:center; margin-top:10px; }
    .status { font-family:ui-monospace,monospace; font-size:12px; }
  </style>
</head>
<body>
  <header>
    <div class="brand">Photo<span>Scout</span> <span class="pill" id="version">OpenAPI 3.1</span></div>
    <div class="controls">
      <input id="filter" type="search" placeholder="Filter endpoints..." />
      <input id="token" type="password" placeholder="Bearer token or ps_live_ key (optional)" style="width:260px" />
      <a class="pill" href="/api/openapi.json" target="_blank" rel="noopener">openapi.json</a>
      <a class="pill" href="/">Back to App</a>
    </div>
  </header>
  <main>
    <div class="intro">
      <h1>PhotoScout API Explorer</h1>
      <p>API-first endpoints for Spots, Places, Events, Time-of-Day Lighting, Shoot Planning, Rolling Routes, and Live Feeds.</p>
      <p>Leave the token blank to test with your active browser session cookie, or paste a Personal API Key (<code>ps_live_...</code>) or OAuth token.</p>
    </div>
    <div id="root">Loading OpenAPI spec...</div>
  </main>
  <script src="/api/docs/app.js"></script>
</body>
</html>`;

const DOCS_JS = `(() => {
  const root = document.getElementById('root');
  const filterInput = document.getElementById('filter');
  const tokenInput = document.getElementById('token');
  const versionEl = document.getElementById('version');
  let spec = null;

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function render() {
    if (!spec) return;
    const q = (filterInput.value || '').trim().toLowerCase();
    const byTag = new Map();
    for (const t of spec.tags || []) byTag.set(t.name, { desc: t.description || '', ops: [] });

    for (const [pathKey, methods] of Object.entries(spec.paths || {})) {
      for (const [method, op] of Object.entries(methods || {})) {
        const hay = (method + ' ' + pathKey + ' ' + (op.summary || '') + ' ' + (op['x-scope'] || '')).toLowerCase();
        if (q && !hay.includes(q)) continue;
        const tag = (op.tags && op.tags[0]) || 'Other';
        if (!byTag.has(tag)) byTag.set(tag, { desc: '', ops: [] });
        byTag.get(tag).ops.push({ method, pathKey, op });
      }
    }

    root.innerHTML = '';
    for (const [tag, group] of byTag.entries()) {
      if (!group.ops.length) continue;
      const heading = document.createElement('div');
      heading.className = 'tag';
      heading.innerHTML = '<h2>' + esc(tag) + '</h2><span>' + esc(group.desc) + '</span>';
      root.appendChild(heading);

      for (const item of group.ops) {
        const card = document.createElement('div');
        card.className = 'op';
        const scope = item.op['x-scope'] ? '<span class="scope">' + esc(item.op['x-scope']) + '</span>' : '';
        card.innerHTML =
          '<div class="op__head">' +
            '<span class="method m-' + esc(item.method) + '">' + esc(item.method) + '</span>' +
            '<span class="path">' + esc(item.pathKey) + '</span>' +
            '<span class="summary">' + esc(item.op.summary || '') + '</span>' +
            scope +
          '</div>' +
          '<div class="op__body"></div>';

        const head = card.querySelector('.op__head');
        const body = card.querySelector('.op__body');
        head.addEventListener('click', () => {
          const open = card.classList.toggle('open');
          if (open && !body.dataset.built) {
            body.dataset.built = '1';
            buildBody(body, item);
          }
        });
        root.appendChild(card);
      }
    }
    if (!root.children.length) root.textContent = 'No endpoints match that filter.';
  }

  function buildBody(el, { method, pathKey, op }) {
    if (op.description) {
      const p = document.createElement('p');
      p.style.margin = '0 0 10px';
      p.style.color = 'var(--muted)';
      p.textContent = op.description;
      el.appendChild(p);
    }
    const params = op.parameters || [];
    const inputs = new Map();
    if (params.length) {
      const wrap = document.createElement('div');
      wrap.className = 'params';
      for (const param of params) {
        const row = document.createElement('div');
        row.className = 'param';
        const lbl = document.createElement('label');
        lbl.innerHTML = esc(param.name) + (param.required ? ' *' : '') + '<small>' + esc(param.in) + ' · ' + esc(param.description || '') + '</small>';
        const inp = document.createElement('input');
        inp.placeholder = param.name;
        inputs.set(param.in + ':' + param.name, { param, inp });
        row.appendChild(lbl);
        row.appendChild(inp);
        wrap.appendChild(row);
      }
      el.appendChild(wrap);
    }

    let bodyArea = null;
    if (method !== 'get' && method !== 'delete') {
      bodyArea = document.createElement('textarea');
      bodyArea.rows = 4;
      bodyArea.style.width = '100%';
      bodyArea.placeholder = '{ }';
      el.appendChild(bodyArea);
    }

    const row = document.createElement('div');
    row.className = 'try-row';
    const btn = document.createElement('button');
    btn.className = 'primary';
    btn.textContent = 'Try ' + method.toUpperCase();
    const status = document.createElement('span');
    status.className = 'status';
    row.appendChild(btn);
    row.appendChild(status);
    el.appendChild(row);

    const out = document.createElement('pre');
    out.style.display = 'none';
    el.appendChild(out);

    btn.addEventListener('click', async () => {
      let url = pathKey;
      const qs = new URLSearchParams();
      for (const { param, inp } of inputs.values()) {
        const v = inp.value.trim();
        if (!v) continue;
        if (param.in === 'path') url = url.replace('{' + param.name + '}', encodeURIComponent(v));
        else if (param.in === 'query') qs.set(param.name, v);
      }
      const qStr = qs.toString();
      if (qStr) url += '?' + qStr;

      const headers = {};
      const tok = tokenInput.value.trim();
      if (tok) headers['Authorization'] = 'Bearer ' + tok;
      const init = { method: method.toUpperCase(), headers };
      if (bodyArea && bodyArea.value.trim()) {
        headers['Content-Type'] = 'application/json';
        init.body = bodyArea.value;
      }

      status.textContent = 'Sending...';
      try {
        const res = await fetch(url, init);
        const text = await res.text();
        status.textContent = res.status + ' ' + res.statusText;
        out.style.display = 'block';
        try { out.textContent = JSON.stringify(JSON.parse(text), null, 2); }
        catch { out.textContent = text; }
      } catch (err) {
        status.textContent = 'Request failed';
        out.style.display = 'block';
        out.textContent = String(err);
      }
    });
  }

  filterInput.addEventListener('input', render);
  fetch('/api/openapi.json')
    .then((r) => r.json())
    .then((data) => {
      spec = data;
      versionEl.textContent = 'v' + (data.info && data.info.version || '0.4.0') + ' · OpenAPI ' + data.openapi;
      render();
    })
    .catch((err) => { root.textContent = 'Failed to load OpenAPI spec: ' + err; });
})();`;

export function docsRouter(): Router {
  const router = Router();

  router.get('/api/openapi.json', (req, res) => {
    const origin = publicUrl() || `${req.protocol}://${req.get('host') ?? ''}`;
    res.set('Cache-Control', 'no-cache');
    res.json(buildOpenApiSpec(origin));
  });

  router.get('/api/docs', (_req, res) => {
    res.type('html').send(DOCS_HTML);
  });

  router.get('/api/docs/app.js', (_req, res) => {
    res.type('application/javascript').send(DOCS_JS);
  });

  return router;
}
