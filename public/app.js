// CS Tracker dashboard. Plain JS + hand-rolled SVG; no build step.
const $ = (sel) => document.querySelector(sel);
const SVG_NS = 'http://www.w3.org/2000/svg';

const saved = JSON.parse(localStorage.getItem('cs-tracker-filters') || '{}');
const state = { source: saved.source ?? 'all', last: saved.last ?? '50', metric: saved.metric ?? 'rating' };

// ---------- helpers ----------

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (v, digits = 0) => (v == null || Number.isNaN(v) ? '—' : Number(v).toFixed(digits));
const pct = (v) => (v == null ? '—' : `${fmt(v, 1)}%`);
const mapName = (m) => {
  if (!m) return 'Unknown map';
  const base = m.replace(/^(de|cs|ar|dz|gd)_/, '').replace(/_/g, ' ');
  return base.charAt(0).toUpperCase() + base.slice(1);
};
const date = (unix) =>
  new Date(unix * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const dateTime = (unix) =>
  new Date(unix * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const SOURCE_LABEL = { faceit: 'FACEIT', mm: 'Matchmaking', demo: 'Demo' };
const kd = (k, d) => (k == null || d == null ? null : d === 0 ? k : k / d);
const hsPct = (m) => (m.kills ? (100 * (m.headshots ?? 0)) / m.kills : null);

async function api(path, init) {
  const res = await fetch(path, init);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}
const query = () => `source=${state.source}&last=${state.last === 'all' ? '' : state.last}`;

// ---------- segmented controls ----------

function bindSeg(el, key, onChange) {
  const sync = () => el.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === state[key])));
  el.querySelectorAll('button').forEach((b) => {
    b.setAttribute('role', 'radio');
    b.addEventListener('click', () => {
      state[key] = b.dataset.v;
      localStorage.setItem('cs-tracker-filters', JSON.stringify(state));
      sync();
      onChange();
    });
  });
  sync();
}

// ---------- tooltip ----------

const tooltip = $('#tooltip');
function showTooltip(html, clientX, clientY) {
  tooltip.innerHTML = html;
  tooltip.hidden = false;
  const { width, height } = tooltip.getBoundingClientRect();
  let x = clientX + 14;
  let y = clientY - height - 10;
  if (x + width > window.innerWidth - 8) x = clientX - width - 14;
  if (y < 8) y = clientY + 16;
  tooltip.style.left = `${x}px`;
  tooltip.style.top = `${y}px`;
}
const hideTooltip = () => (tooltip.hidden = true);
const tRow = (label, value) => `<div class="t-row"><span>${esc(label)}</span><span>${esc(value)}</span></div>`;

// ---------- line chart ----------

function niceTicks(min, max, count = 4) {
  const span = max - min || Math.abs(max) || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => span / s <= count) ?? 10 * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toFixed(10)));
  return ticks;
}

function el(tag, attrs = {}, parent) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent?.appendChild(node);
  return node;
}

/**
 * points: [{x:number, y:number|null, tooltip:string}]
 * opts: {height, yFormat, reference, avgWindow, showDots, xLabel(x)->string, xIsTime}
 */
function lineChart(container, points, opts) {
  container.innerHTML = '';
  const valid = points.filter((p) => p.y != null && Number.isFinite(p.y));
  if (valid.length === 0) {
    container.innerHTML = `<div class="empty">${esc(opts.emptyText ?? 'No data yet')}</div>`;
    return;
  }
  const width = Math.max(container.clientWidth, 280);
  const height = opts.height ?? 240;
  const m = { top: 12, right: 18, bottom: 26, left: 44 };
  const iw = width - m.left - m.right;
  const ih = height - m.top - m.bottom;

  const ys = valid.map((p) => p.y);
  if (opts.reference != null) ys.push(opts.reference);
  const ticks = niceTicks(Math.min(...ys), Math.max(...ys));
  const y0 = ticks[0];
  const y1 = ticks.at(-1);
  const xs = valid.map((p) => p.x);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const sx = (x) => m.left + (xMax === xMin ? iw / 2 : ((x - xMin) / (xMax - xMin)) * iw);
  const sy = (y) => m.top + ih - ((y - y0) / (y1 - y0 || 1)) * ih;

  const svg = el('svg', { viewBox: `0 0 ${width} ${height}`, height, role: 'img', 'aria-label': opts.ariaLabel ?? 'chart' }, container);

  // gridlines + y ticks
  for (const t of ticks) {
    el('line', { x1: m.left, x2: width - m.right, y1: sy(t), y2: sy(t), stroke: 'var(--grid)', 'stroke-width': 1 }, svg);
    el('text', { x: m.left - 8, y: sy(t) + 4, 'text-anchor': 'end' }, svg).textContent = opts.yFormat(t);
  }
  el('line', { x1: m.left, x2: width - m.right, y1: m.top + ih, y2: m.top + ih, stroke: 'var(--axis)', 'stroke-width': 1 }, svg);

  // x labels: first and last (and middle if room)
  const xLabelAt = [valid[0], valid.length > 2 && iw > 420 ? valid[Math.floor(valid.length / 2)] : null, valid.at(-1)].filter(Boolean);
  xLabelAt.forEach((p, i) => {
    const anchor = i === 0 ? 'start' : i === xLabelAt.length - 1 ? 'end' : 'middle';
    el('text', { x: sx(p.x), y: height - 6, 'text-anchor': valid.length === 1 ? 'middle' : anchor }, svg).textContent = opts.xLabel(p);
  });

  if (opts.reference != null) {
    el('line', { x1: m.left, x2: width - m.right, y1: sy(opts.reference), y2: sy(opts.reference), stroke: 'var(--axis)', 'stroke-width': 1 }, svg);
    el('text', { x: width - m.right, y: sy(opts.reference) - 5, 'text-anchor': 'end' }, svg).textContent = opts.referenceLabel ?? '';
  }

  // rolling average or plain line
  let linePts = valid.map((p) => [sx(p.x), sy(p.y)]);
  if (opts.avgWindow) {
    linePts = valid.map((p, i) => {
      const win = valid.slice(Math.max(0, i - opts.avgWindow + 1), i + 1);
      return [sx(p.x), sy(win.reduce((s, q) => s + q.y, 0) / win.length)];
    });
  }
  if (linePts.length > 1) {
    el('path', {
      d: linePts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(''),
      fill: 'none',
      stroke: 'var(--series-1)',
      'stroke-width': 2,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    }, svg);
  }

  if (opts.showDots) {
    for (const p of valid) {
      el('circle', { cx: sx(p.x), cy: sy(p.y), r: 4, fill: 'var(--series-1)', 'fill-opacity': 0.45, stroke: 'var(--surface-1)', 'stroke-width': 2 }, svg);
    }
  } else {
    const [lx, ly] = linePts.at(-1);
    el('circle', { cx: lx, cy: ly, r: 4, fill: 'var(--series-1)', stroke: 'var(--surface-1)', 'stroke-width': 2 }, svg);
    if (opts.endLabel) {
      el('text', {
        x: lx - 8,
        y: ly - 10,
        'text-anchor': 'end',
        // surface-colored halo keeps the label legible where it crosses the line
        style: 'fill: var(--text-primary); font-weight: 600; font-size: 12px; paint-order: stroke; stroke: var(--surface-1); stroke-width: 4px; stroke-linejoin: round',
      }, svg).textContent =
        opts.endLabel;
    }
  }

  // hover layer: crosshair + focused marker + tooltip
  const cross = el('line', { y1: m.top, y2: m.top + ih, stroke: 'var(--axis)', 'stroke-width': 1, visibility: 'hidden' }, svg);
  const focus = el('circle', { r: 5, fill: 'var(--series-1)', stroke: 'var(--surface-1)', 'stroke-width': 2, visibility: 'hidden' }, svg);
  const hit = el('rect', { x: m.left - 6, y: 0, width: iw + 12, height, fill: 'transparent' }, svg);
  hit.addEventListener('mousemove', (e) => {
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    let best = 0;
    valid.forEach((p, i) => {
      if (Math.abs(sx(p.x) - px) < Math.abs(sx(valid[best].x) - px)) best = i;
    });
    const p = valid[best];
    cross.setAttribute('x1', sx(p.x));
    cross.setAttribute('x2', sx(p.x));
    cross.setAttribute('visibility', 'visible');
    focus.setAttribute('cx', sx(p.x));
    focus.setAttribute('cy', sy(p.y));
    focus.setAttribute('visibility', 'visible');
    showTooltip(p.tooltip, e.clientX, e.clientY);
  });
  hit.addEventListener('mouseleave', () => {
    cross.setAttribute('visibility', 'hidden');
    focus.setAttribute('visibility', 'hidden');
    hideTooltip();
  });
  if (opts.onClick) {
    hit.style.cursor = 'pointer';
    hit.addEventListener('click', (e) => {
      const rect = svg.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * width;
      const p = valid.reduce((a, b) => (Math.abs(sx(b.x) - px) < Math.abs(sx(a.x) - px) ? b : a));
      opts.onClick(p);
    });
  }

  if (opts.legend) {
    const legend = document.createElement('div');
    legend.className = 'legend';
    legend.innerHTML = opts.legend;
    container.appendChild(legend);
  }
}

// ---------- renderers ----------

function renderTiles(s) {
  const tiles = [
    { label: 'Rating 1.0', value: fmt(s.rating, 2), sub: `${s.matches} match${s.matches === 1 ? '' : 'es'}`, hero: true },
    { label: 'Win rate', value: pct(s.winRate), sub: `${s.wins}W · ${s.losses}L${s.ties ? ` · ${s.ties}T` : ''}` },
    { label: 'K/D', value: fmt(s.kd, 2), sub: `${s.kills} / ${s.deaths} / ${s.assists}` },
    { label: 'ADR', value: fmt(s.adr, 1), sub: `${fmt(s.kpr, 2)} kills per round` },
    { label: 'Headshot %', value: pct(s.hsPct), sub: 'of kills' },
    {
      label: 'KAST',
      value: pct(s.kast),
      sub: s.kastMatches
        ? `${pct(s.openingDuelWinRate)} opening duels won · from ${s.kastMatches} parsed demo${s.kastMatches === 1 ? '' : 's'}`
        : 'needs demo-parsed matches',
    },
  ];
  $('#tiles').innerHTML = tiles
    .map(
      (t) => `<div class="tile${t.hero ? ' hero' : ''}"><div class="label">${esc(t.label)}</div>
      <div class="value">${esc(t.value)}</div><div class="sub">${esc(t.sub)}</div></div>`,
    )
    .join('');
}

const METRICS = {
  rating: { title: 'Rating by match', value: (m) => m.rating, fmt: (v) => fmt(v, 2), reference: 1, referenceLabel: 'average (1.00)' },
  adr: { title: 'ADR by match', value: (m) => m.adr, fmt: (v) => fmt(v, 0), reference: null },
  kd: { title: 'K/D by match', value: (m) => kd(m.kills, m.deaths), fmt: (v) => fmt(v, 2), reference: 1, referenceLabel: '1.00' },
  hs: { title: 'Headshot % by match', value: hsPct, fmt: (v) => `${fmt(v, 0)}%`, reference: null },
};

function matchTooltip(m, metric) {
  return `<div class="t-title">${esc(mapName(m.map))} · ${esc(m.team_score ?? '?')}–${esc(m.opp_score ?? '?')} ${esc(m.result ?? '')}</div>
    ${tRow(METRICS[metric].title.split(' by')[0], METRICS[metric].fmt(METRICS[metric].value(m)))}
    ${tRow('K / D / A', `${m.kills ?? '—'} / ${m.deaths ?? '—'} / ${m.assists ?? '—'}`)}
    ${tRow('Source', SOURCE_LABEL[m.source] ?? m.source)}
    ${tRow('Played', dateTime(m.played_at))}`;
}

function renderTrend(matches) {
  const metric = METRICS[state.metric];
  $('#trendTitle').textContent = metric.title;
  const points = matches.map((m, i) => ({ x: i, y: metric.value(m), match: m, tooltip: matchTooltip(m, state.metric) }));
  lineChart($('#trendChart'), points, {
    yFormat: metric.fmt,
    reference: metric.reference,
    referenceLabel: metric.referenceLabel,
    avgWindow: 10,
    showDots: true,
    xLabel: (p) => date(p.match.played_at),
    ariaLabel: `${metric.title}, ${matches.length} matches`,
    emptyText: 'No matches with your stats yet. Configure a source and sync.',
    legend: `<span class="key"><span class="swatch-dot"></span>Each match</span><span class="key"><span class="swatch-line"></span>10-match average</span>`,
    onClick: (p) => openMatch(p.match.id),
  });
}

function renderElo(rows, profile, visible) {
  const card = $('#eloCard');
  card.hidden = !visible || (!profile && rows.length === 0);
  if (card.hidden) return;
  $('#eloSubtitle').textContent = profile
    ? `Currently ${profile.elo ?? '?'} (level ${profile.level ?? '?'}). History is recorded each time the tracker syncs.`
    : '';
  const points = rows.map((r) => ({
    x: r.recorded_at,
    y: r.elo,
    tooltip: `<div class="t-title">${esc(r.elo)} Elo</div>${tRow('Level', r.level ?? '—')}${tRow('Recorded', dateTime(r.recorded_at))}`,
    recorded_at: r.recorded_at,
  }));
  lineChart($('#eloChart'), points, {
    height: 200,
    yFormat: (v) => fmt(v, 0),
    xLabel: (p) => date(p.recorded_at),
    endLabel: rows.length ? String(rows.at(-1).elo) : null,
    ariaLabel: 'FACEIT Elo over time',
    emptyText: 'No Elo recorded yet',
  });
}

function renderMaps(maps) {
  const table = $('#maps');
  if (!maps.length) {
    table.innerHTML = '<tbody><tr><td class="muted">No matches yet</td></tr></tbody>';
    return;
  }
  table.innerHTML = `<thead><tr><th>Map</th><th class="num">Matches</th><th class="num">Win rate</th><th class="num">K/D</th><th class="num">ADR</th><th class="num">Rating</th></tr></thead>
    <tbody>${maps
      .map(
        (m) => `<tr><td>${esc(mapName(m.map))}</td><td class="num">${m.matches}</td>
        <td class="num">${pct(m.winRate)}<span class="meter" aria-hidden="true"><span style="width:${m.winRate ?? 0}%"></span></span></td>
        <td class="num">${fmt(m.kd, 2)}</td><td class="num">${fmt(m.adr, 1)}</td><td class="num">${fmt(m.rating, 2)}</td></tr>`,
      )
      .join('')}</tbody>`;
}

function renderMatches(matches) {
  const table = $('#matches');
  if (!matches.length) {
    table.innerHTML = '<tbody><tr><td class="muted">No matches stored yet.</td></tr></tbody>';
    return;
  }
  table.innerHTML = `<thead><tr><th>Date</th><th>Source</th><th>Map</th><th>Score</th><th class="num">K / D / A</th>
    <th class="num">ADR</th><th class="num">HS%</th><th class="num">KAST</th><th class="num">Rating</th></tr></thead>
    <tbody>${matches
      .map(
        (m) => `<tr class="row" tabindex="0" data-id="${esc(m.id)}">
        <td>${esc(date(m.played_at))}</td>
        <td><span class="chip">${esc(SOURCE_LABEL[m.source] ?? m.source)}</span></td>
        <td>${esc(mapName(m.map))}</td>
        <td>${m.result ? `<span class="result ${esc(m.result)}" aria-label="${esc({ W: 'Win', L: 'Loss', T: 'Tie' }[m.result])}">${esc(m.result)}</span>` : ''}${esc(m.team_score ?? '?')}–${esc(m.opp_score ?? '?')}</td>
        <td class="num">${m.kills == null ? '—' : `${m.kills} / ${m.deaths} / ${m.assists}`}</td>
        <td class="num">${fmt(m.adr, 0)}</td>
        <td class="num">${m.kills ? fmt(hsPct(m), 0) + '%' : '—'}</td>
        <td class="num">${m.kast == null ? '—' : fmt(m.kast, 0) + '%'}</td>
        <td class="num">${fmt(m.rating, 2)}</td></tr>`,
      )
      .join('')}</tbody>`;
}

const STATS_NOTE = {
  'faceit-api': 'Stats from the FACEIT API. KAST and opening duels need the demo: drop it in the demo inbox to add them.',
  'gc-scoreboard': "Valve had already deleted this demo, so these are the Game Coordinator's basic scoreboard numbers (no ADR or KAST).",
  demo: 'Stats parsed from the match demo.',
};

function scoreboardTable(players, rounds) {
  return `<div class="table-wrap"><table class="data scoreboard"><thead><tr><th>Player</th><th class="num">K</th><th class="num">D</th><th class="num">A</th>
    <th class="num">+/-</th><th class="num">ADR</th><th class="num">HS%</th><th class="num">KAST</th><th class="num">2K/3K/4K/5K</th>
    <th class="num">Opening K–D</th><th class="num">MVP</th><th class="num">Rating</th></tr></thead><tbody>${players
      .map((p) => {
        const multi = [p.k2, p.k3, p.k4, p.k5].every((v) => v == null) ? '—' : [p.k2, p.k3, p.k4, p.k5].map((v) => v ?? '—').join(' / ');
        const opening = p.first_kills == null ? '—' : `${p.first_kills}–${p.first_deaths ?? '—'}`;
        const diff = p.kills != null && p.deaths != null ? p.kills - p.deaths : null;
        return `<tr class="${p.is_me ? 'is-me' : ''}"><td>${esc(p.name ?? p.player_key)}${p.is_me ? ' <span class="chip">you</span>' : ''}</td>
          <td class="num">${p.kills ?? '—'}</td><td class="num">${p.deaths ?? '—'}</td><td class="num">${p.assists ?? '—'}</td>
          <td class="num">${diff == null ? '—' : diff > 0 ? `+${diff}` : diff}</td><td class="num">${fmt(p.adr, 0)}</td>
          <td class="num">${p.kills ? fmt((100 * (p.headshots ?? 0)) / p.kills, 0) + '%' : '—'}</td>
          <td class="num">${p.kast == null ? '—' : fmt(p.kast, 0) + '%'}</td><td class="num">${multi}</td><td class="num">${opening}</td>
          <td class="num">${p.mvps ?? '—'}</td><td class="num">${fmt(p.rating, 2)}</td></tr>`;
      })
      .join('')}</tbody></table></div>`;
}

let openId = null;
async function openMatch(id) {
  document.querySelectorAll('tr.detail').forEach((r) => r.remove());
  if (openId === id) {
    openId = null;
    history.replaceState(null, '', location.pathname);
    return;
  }
  openId = id;
  history.replaceState(null, '', `#match=${encodeURIComponent(id)}`);
  const row = document.querySelector(`#matches tr.row[data-id="${CSS.escape(id)}"]`);
  const { match, teams } = await api(`/api/matches/${encodeURIComponent(id)}`);
  const detail = document.createElement('tr');
  detail.className = 'detail';
  const link = match.external_url
    ? `<a href="${esc(match.external_url)}" target="_blank" rel="noopener noreferrer">Open on FACEIT</a>`
    : '';
  const share = match.share_code ? `<span>Share code <code>${esc(match.share_code)}</code></span>` : '';
  const hasMe = teams[0].some((p) => p.is_me);
  detail.innerHTML = `<td colspan="9">
    <div class="meta"><strong>${esc(mapName(match.map))} ${esc(match.team_score ?? '?')}–${esc(match.opp_score ?? '?')}</strong>
      <span>${esc(dateTime(match.played_at))}</span><span>${esc(match.mode ?? '')}</span><span>${esc(match.rounds ?? '?')} rounds</span>${share}${link}</div>
    <div class="teams">
      <div><h3>${hasMe ? 'Your team' : 'Team A'} · ${esc(match.team_score ?? '?')}</h3>${scoreboardTable(teams[0], match.rounds)}</div>
      <div><h3>${hasMe ? 'Opponents' : 'Team B'} · ${esc(match.opp_score ?? '?')}</h3>${scoreboardTable(teams[1], match.rounds)}</div>
    </div>
    <p class="note">${esc(STATS_NOTE[match.stats_source] ?? '')}</p></td>`;
  if (row) {
    row.after(detail);
    detail.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

$('#matches').addEventListener('click', (e) => {
  const row = e.target.closest('tr.row');
  if (row) openMatch(row.dataset.id);
});
$('#matches').addEventListener('keydown', (e) => {
  const row = e.target.closest('tr.row');
  if (row && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    openMatch(row.dataset.id);
  }
});

// ---------- status / setup ----------

function renderMe(status) {
  const f = status.me.faceit;
  if (f) {
    $('#me').innerHTML = `${f.avatar ? `<img src="${esc(f.avatar)}" alt="" />` : ''}<strong>${esc(f.nickname)}</strong>
      <span class="level" title="FACEIT level">${esc(f.level ?? '?')}</span><span class="muted">${esc(f.elo ?? '?')} Elo</span>`;
  } else if (status.me.steamId) {
    $('#me').innerHTML = `<span class="muted">Steam ${esc(status.me.steamId)}</span>`;
  }
}

let setupRendered = false;
function renderSetup(status) {
  const s = status.sources;
  const done = '<span class="ok-mark" aria-label="done">✓</span>';
  const [inbox, ...others] = s.demoFolders;
  const replays = others.find((d) => /replays$/i.test(d));
  const items = [
    s.steamSession
      ? `<li>${done} <strong>Matchmaking:</strong> signed in to Steam. Each sync fetches your last 8 Premier / Competitive / Wingman matches automatically. Play more than 8 between syncs? Add the older ones by share code below.</li>`
      : '<li><strong>Matchmaking (automatic):</strong> run <code>npm run steam:login</code> once and sign in with your Steam account. No API key needed; the tracker then fetches your last 8 matches every sync.</li>',
    `<li><strong>Matchmaking (manual):</strong> in CS2 open <em>Watch → Your Matches</em> and download a match. ${
      replays ? `Demos in <code>${esc(replays)}</code> are imported automatically.` : `Then copy the demo into <code>${esc(inbox)}</code>.`
    }</li>`,
    s.faceitApi
      ? `<li>${done} <strong>FACEIT:</strong> synced through the FACEIT API.</li>`
      : `<li><strong>FACEIT:</strong> open a match room on faceit.com, click <em>Watch demo</em> and save the file into <code>${esc(inbox)}</code>. Compressed downloads (.gz / .zst / .bz2) are fine.</li>`,
  ];
  if (!status.me.steamId) {
    items.push('<li>Set <code>STEAM_ID64</code> in <code>.env</code> (or sign in with <code>npm run steam:login</code>) so the tracker knows which player is you.</li>');
  }
  const setup = $('#setup');
  const wasOpen = setup.querySelector('details')?.open;
  setup.innerHTML = `<details ${(setupRendered ? wasOpen : status.matchCount === 0) ? 'open' : ''}>
    <summary>Getting your matches in</summary><ul>${items.join('')}</ul>
    <p class="muted small">New demos are picked up on every sync (${status.sync.intervalMinutes > 0 ? `every ${esc(status.sync.intervalMinutes)} min, or ` : ''}press <em>Sync now</em>).</p></details>`;
  setupRendered = true;
}

$('#shareCodeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#shareCode');
  const msg = $('#shareCodeMsg');
  const res = await fetch('/api/sharecodes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: input.value.trim() }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.ok) {
    input.value = '';
    msg.textContent = 'Queued. It will appear after the sync finishes.';
    wasRunning = true;
    setTimeout(refreshStatus, 1000);
  } else {
    msg.textContent = body.error ?? 'Could not add that code';
  }
});

function renderLog(log) {
  $('#log').innerHTML = log
    .map((l) => `<li class="${esc(l.level)}">${esc(dateTime(l.at))} [${esc(l.source)}] ${esc(l.message)}</li>`)
    .join('') || '<li class="muted">Nothing yet</li>';
}

let wasRunning = false;
async function refreshStatus() {
  const status = await api('/api/status');
  renderMe(status);
  renderSetup(status);
  renderLog(status.log);
  const sync = status.sync;
  const btn = $('#syncBtn');
  btn.disabled = sync.running;
  btn.textContent = sync.running ? 'Syncing…' : 'Sync now';
  const pending = status.shareCodes?.pending ?? 0;
  $('#syncStatus').textContent = sync.running
    ? 'Fetching new matches…'
    : `${sync.last ? `Last sync ${dateTime(sync.last.finishedAt / 1000)}` : 'Never synced'}${pending ? ` · ${pending} matchmaking match(es) queued` : ''}`;
  if (wasRunning && !sync.running) refreshData();
  wasRunning = sync.running;
  setTimeout(refreshStatus, sync.running ? 2000 : 30000);
  return status;
}

$('#syncBtn').addEventListener('click', async () => {
  $('#syncBtn').disabled = true;
  await api('/api/sync', { method: 'POST' });
  wasRunning = true;
});

// ---------- data ----------

let lastTrend = [];
async function refreshData() {
  const q = query();
  const [summary, trend, maps, matches, elo, status] = await Promise.all([
    api(`/api/summary?${q}`),
    api(`/api/trend?${q}`),
    api(`/api/maps?${q}`),
    api(`/api/matches?${q}`),
    api('/api/elo'),
    api('/api/status'),
  ]);
  lastTrend = trend;
  renderTiles(summary);
  renderTrend(trend);
  renderMaps(maps);
  renderMatches(matches);
  renderElo(elo, status.me.faceit, state.source === 'all' || state.source === 'faceit');
  openId = null;
  const linked = decodeURIComponent(location.hash.match(/^#match=(.+)$/)?.[1] ?? '');
  if (linked) openMatch(linked);
}

bindSeg($('#sourceFilter'), 'source', refreshData);
bindSeg($('#lastFilter'), 'last', refreshData);
bindSeg($('#metricFilter'), 'metric', () => renderTrend(lastTrend));

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(refreshData, 150);
});

refreshStatus();
refreshData();
