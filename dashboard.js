// The Applications page: overview cards, charts, the list and the detail panel.

const FOLLOW_UP_DAYS = 14; // "Applied" this long with no reply = needs a follow-up
const PAGE_SIZE = 50;
const DAY = 864e5;
const NOTES_MAX = 5000;

let apps = [];
let filter = 'All'; // a status, 'All' or 'followup'
let query = '';
let siteFilter = ''; // '' = every site, 'manual' = added by hand, else a host
let sortBy = 'newest';
let shownCount = PAGE_SIZE;
let connectedCount = 0;
let settings = {};
let listRenderLater = false;
let gmailConnected = false;

const startParams = new URLSearchParams(location.search); // read before sites.js tidies the URL

const $ = (id) => document.getElementById(id);
const list = $('list');
const info = $('info');

function send(msg) {
  return chrome.runtime.sendMessage(msg);
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) continue;
    if (k === 'role' || k.startsWith('aria-') || k.startsWith('data-')) node.setAttribute(k, v);
    else node[k] = v;
  }
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

// ---------- icons (drawn inline: no remote files) ----------

const ICONS = {
  sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  search: 'M21 21l-4.35-4.35M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0z',
  plus: 'M12 5v14M5 12h14',
  refresh: 'M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  external: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3',
  trash: 'M3 6h18M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2',
  x: 'M18 6 6 18M6 6l12 12',
  note: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8M10 9H8',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2',
  calendar: 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM16 2v4M8 2v4M3 10h18',
  message: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  briefcase: 'M20 7H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2zM16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16',
  check: 'M20 6 9 17l-5-5',
  globe: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z',
  inbox: 'M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
};
const SVG_NS = 'http://www.w3.org/2000/svg';

function icon(name, size = 16) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
    'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'ico',
  })) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

// ---------- dates ----------

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function startOfWeek(ts) {
  const d = new Date(startOfDay(ts));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // weeks start on Monday
  return d.getTime();
}

function addDays(ts, n) {
  const d = new Date(ts);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

function daysBetween(from, to) {
  return Math.round((startOfDay(to) - startOfDay(from)) / DAY);
}

function shortDate(ts) {
  const d = new Date(ts);
  const opts = { day: 'numeric', month: 'short' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}

function fullDate(ts) {
  return new Date(ts).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function timeOf(ts) {
  return new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// "Today", "3 days ago", "2 weeks ago".
function relDay(ts, now = Date.now()) {
  const d = daysBetween(ts, now);
  if (d <= 0) return 'Today';
  if (d === 1) return 'Yesterday';
  if (d < 7) return `${d} days ago`;
  if (d < 30) return `${plural(Math.round(d / 7), 'week')} ago`;
  if (d < 365) return `${plural(Math.round(d / 30), 'month')} ago`;
  return `${plural(Math.round(d / 365), 'year')} ago`;
}

// "Today", "Tomorrow", "In 3 days", "Tue 9 Dec".
function relFuture(ts, now = Date.now()) {
  const d = daysBetween(now, ts);
  if (d < 0) return shortDate(ts);
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d < 7) return `In ${d} days`;
  return new Date(ts).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

const pad = (n) => String(n).padStart(2, '0');
function toDateInput(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function toDateTimeInput(ts) {
  const d = new Date(ts);
  return `${toDateInput(ts)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ---------- small helpers ----------

function statusKey(status) {
  return (status || 'Applied').toLowerCase().replace(/\s+/g, '-');
}

function needsFollowUp(app, now = Date.now()) {
  return app.status === 'Applied' && app.appliedAt > 0 && now - app.appliedAt >= FOLLOW_UP_DAYS * DAY;
}

function hadInterview(app) {
  return app.status === 'Interview' || Boolean(app.interviewAt) || (app.history || []).some((h) => h.status === 'Interview');
}

function siteName(host) {
  if (!host) return 'Added by hand';
  const known = SITE_CATALOG.find((s) => !s.all && hostInSite(host, s));
  return known ? known.name.replace(/\s*\(.*\)$/, '') : host;
}

function hashOf(text) {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.codePointAt(0)) | 0;
  return Math.abs(h);
}

function avatarClass(name) {
  return 'av-' + (hashOf(norm(name || '?')) % 8);
}

function avatar(name, extra = '') {
  const letter = ((name || '').match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase();
  return el('span', { className: `avatar ${avatarClass(name)} ${extra}`, textContent: letter, 'aria-hidden': 'true' });
}

function isHttp(url) {
  return /^https?:\/\/\S+$/i.test(url || '');
}

function appTitle(app) {
  return app.role || (app.company ? 'Untitled role' : 'New application');
}

// The status in the website's own words ("Not Selected", "Under process"), if read.
function siteSays(app) {
  return typeof app.siteStatus === 'string' ? app.siteStatus.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
}

// "just now", "5 minutes ago", "2 hours ago", "yesterday", "3 days ago".
function relTime(ts, now = Date.now()) {
  const mins = Math.round((now - ts) / 6e4);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${plural(mins, 'minute')} ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${plural(hours, 'hour')} ago`;
  const d = relDay(ts, now);
  return d.charAt(0).toLowerCase() + d.slice(1);
}

// "On Internshala: Not Selected · checked 2 hours ago".
function checkedText(app, now = Date.now()) {
  const words = siteSays(app);
  const site = siteName(app.site);
  const checked = app.checkedAt > 0 ? `checked ${relTime(app.checkedAt, now)}` : '';
  const unsure = app.unsure ? 'please check on the site' : '';
  if (words) return [`On ${site}: ${words}`, checked, unsure].filter(Boolean).join(' · ');
  if (checked) return `${site} shows no status · ${checked}`;
  return 'Not checked yet';
}

// ---------- tooltip (charts) ----------

const tip = $('tooltip');
function showTip(anchor, strong, text) {
  tip.replaceChildren(el('b', { textContent: strong }), el('span', { textContent: text }));
  tip.hidden = false;
  const r = anchor.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  const x = Math.min(Math.max(8, r.left + r.width / 2 - t.width / 2), innerWidth - t.width - 8);
  let y = r.top - t.height - 8;
  if (y < 8) y = r.bottom + 8;
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}
function hideTip() {
  tip.hidden = true;
}
function withTip(node, anchor, strong, text) {
  const show = () => showTip(anchor(), strong, text);
  node.addEventListener('pointerenter', show);
  node.addEventListener('focus', show);
  node.addEventListener('pointerleave', hideTip);
  node.addEventListener('blur', hideTip);
  return node;
}
addEventListener('scroll', hideTip, { passive: true });

// ---------- header ----------

function renderSubtitle() {
  const parts = [plural(apps.length, 'application')];
  parts.push(connectedCount ? `${plural(connectedCount, 'site')} connected` : 'No sites connected yet');
  $('subtitle').textContent = parts.join(' · ');
}

// ---------- overview cards ----------

function statCard({ label, value, sub, subTone = '', onClick, title, iconName }) {
  const children = [
    el('span', { className: 'stat-label' }, [iconName ? icon(iconName, 14) : null, label]),
    el('span', { className: 'stat-value', textContent: value }),
    el('span', { className: `stat-sub ${subTone}`, textContent: sub }),
  ];
  if (!onClick) return el('div', { className: 'stat card' }, children);
  const btn = el('button', { className: 'stat card clickable', type: 'button', title }, children);
  btn.addEventListener('click', onClick);
  return btn;
}

function renderStats(now) {
  const total = apps.length;
  const weekStart = startOfWeek(now);
  const thisWeek = apps.filter((a) => a.appliedAt >= weekStart).length;
  const replied = apps.filter((a) => a.status !== 'Applied').length;
  const rate = total ? Math.round((replied / total) * 100) : 0;
  const interviews = apps.filter(hadInterview).length;
  const next = apps.filter((a) => a.interviewAt > now).sort((a, b) => a.interviewAt - b.interviewAt)[0];
  const follow = apps.filter((a) => needsFollowUp(a, now)).length;

  $('stats').replaceChildren(
    statCard({
      label: 'Applications',
      value: total.toLocaleString(),
      sub: thisWeek ? `+${thisWeek} this week` : 'None sent this week',
      subTone: thisWeek ? 'good' : '',
      iconName: 'briefcase',
    }),
    statCard({
      label: 'Response rate',
      value: `${rate}%`,
      sub: `${replied} of ${total} got a reply`,
      iconName: 'inbox',
    }),
    statCard({
      label: 'Interviews',
      value: interviews,
      sub: next ? `Next: ${relFuture(next.interviewAt, now)}, ${timeOf(next.interviewAt)}` : 'None scheduled',
      iconName: 'calendar',
      onClick: next ? () => openDrawer(next.id) : interviews ? () => setFilter('Interview', true) : null,
      title: next ? 'Open the next interview' : 'Show interviews',
    }),
    statCard({
      label: 'Needs follow-up',
      value: follow,
      sub: `No reply after ${FOLLOW_UP_DAYS}+ days`,
      subTone: follow ? 'warn' : '',
      iconName: 'clock',
      onClick: () => setFilter('followup', true),
      title: 'Show applications that need a follow-up',
    }),
  );
}

// ---------- chart: applications per week ----------

// A clean top value and step for the y axis, with at most 4 gridlines.
function niceScale(max) {
  for (const step of [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000]) {
    if (Math.ceil(max / step) <= 4) return { top: Math.max(step, Math.ceil(max / step) * step), step };
  }
  const step = Math.pow(10, Math.ceil(Math.log10(max / 4)));
  return { top: Math.ceil(max / step) * step, step };
}

function renderWeekChart(now) {
  const box = $('weekChart');
  const first = addDays(startOfWeek(now), -77);
  const weeks = Array.from({ length: 12 }, (_, i) => ({ start: addDays(first, i * 7), count: 0 }));
  for (const a of apps) {
    if (!(a.appliedAt >= first)) continue;
    for (let i = weeks.length - 1; i >= 0; i--) {
      if (a.appliedAt >= weeks[i].start) {
        weeks[i].count++;
        break;
      }
    }
  }
  const max = Math.max(...weeks.map((w) => w.count));
  if (!max) {
    box.replaceChildren(el('p', { className: 'chart-empty', textContent: 'No applications in the last 12 weeks.' }));
    return;
  }
  const { top, step } = niceScale(max);
  const peak = weeks.findIndex((w) => w.count === max);
  const pct = (v) => `${(v / top) * 100}%`;
  const weekText = (w) => `Week of ${shortDate(w.start)} – ${shortDate(addDays(w.start, 6))}`;

  const yAxis = el('div', { className: 'wc-y', 'aria-hidden': 'true' });
  const plot = el('div', { className: 'wc-plot' });
  for (let v = 0; v <= top; v += step) {
    plot.append(el('div', { className: v ? 'wc-grid' : 'wc-base', style: `bottom:${pct(v)}` }));
    yAxis.append(el('span', { textContent: v.toLocaleString(), style: `bottom:${pct(v)}` }));
  }
  const cols = el('div', { className: 'wc-cols' });
  weeks.forEach((w, i) => {
    const current = i === weeks.length - 1;
    const bar = el('div', { className: 'wc-bar' + (current ? ' current' : ''), style: `height:${pct(w.count)}` });
    const showValue = w.count > 0 && (i === peak || current);
    const col = el('div', {
      className: 'wc-col',
      tabIndex: 0,
      role: 'img',
      'aria-label': `${weekText(w)}: ${plural(w.count, 'application')}`,
    }, [showValue ? el('span', { className: 'wc-val', textContent: w.count }) : null, bar]);
    withTip(col, () => (w.count ? bar : col), plural(w.count, 'application'), current ? `This week (from ${shortDate(w.start)})` : weekText(w));
    cols.append(col);
  });
  plot.append(cols);

  const xAxis = el('div', { className: 'wc-x', 'aria-hidden': 'true' }, weeks.map((w, i) =>
    el('span', {
      className: (weeks.length - 1 - i) % 2 ? 'alt' : '',
      textContent: i === weeks.length - 1 ? 'This week' : shortDate(w.start),
    })
  ));

  // The same numbers as a table, for screen readers.
  const table = el('table', { className: 'sr-only' }, [
    el('caption', { textContent: 'Applications per week, last 12 weeks' }),
    el('tr', {}, [el('th', { textContent: 'Week' }), el('th', { textContent: 'Applications' })]),
    ...weeks.map((w) => el('tr', {}, [el('td', { textContent: weekText(w) }), el('td', { textContent: w.count })])),
  ]);

  box.replaceChildren(el('div', { className: 'wc' }, [yAxis, plot, el('span'), xAxis]), table);
}

// ---------- chart: pipeline ----------

function renderPipeline() {
  const box = $('pipeline');
  const total = apps.length;
  if (!total) {
    box.replaceChildren(el('p', { className: 'chart-empty', textContent: 'Nothing here yet.' }));
    return;
  }
  const rows = STATUSES.map((s) => {
    const count = apps.filter((a) => a.status === s).length;
    const share = Math.round((count / total) * 100);
    const bar = el('span', { className: 'pl-bar' + (count ? '' : ' zero'), style: `width:${(count / total) * 100}%` });
    const row = el('button', {
      className: 'pl-row',
      type: 'button',
      'aria-label': `${s}: ${count} (${share}%). Show them`,
    }, [
      el('span', { className: 'pl-label' }, [el('span', { className: `dot st-${statusKey(s)}` }), s]),
      el('span', { className: 'pl-track' }, [bar]),
      el('span', { className: 'pl-count', textContent: count }),
    ]);
    withTip(row, () => (count ? bar : row), `${count} · ${share}%`, `${s} — of ${plural(total, 'application')}`);
    row.addEventListener('click', () => setFilter(s, true));
    return row;
  });
  box.replaceChildren(...rows);
}

// ---------- coming up ----------

function renderUpcoming(now) {
  const box = $('upcoming');
  const items = apps
    .filter((a) => a.interviewAt && a.interviewAt > now - 2 * 3600e3)
    .sort((a, b) => a.interviewAt - b.interviewAt)
    .slice(0, 5);
  box.hidden = !items.length;
  if (!items.length) return box.replaceChildren();
  const d = (ts, opts) => new Date(ts).toLocaleDateString(undefined, opts);
  box.replaceChildren(
    el('div', { className: 'card-head' }, [
      el('h2', { textContent: 'Coming up' }),
      el('span', { className: 'card-sub', textContent: plural(items.length, 'interview') }),
    ]),
    el('div', { className: 'up-list' }, items.map((a) => {
      const btn = el('button', { className: 'up-item', type: 'button' }, [
        el('span', { className: 'up-date', 'aria-hidden': 'true' }, [
          el('small', { textContent: d(a.interviewAt, { month: 'short' }) }),
          el('b', { textContent: d(a.interviewAt, { day: 'numeric' }) }),
        ]),
        el('span', { className: 'up-main' }, [
          el('b', { textContent: `Interview · ${a.company || 'Company'}` }),
          el('span', { textContent: a.role || '' }),
        ]),
        el('span', { className: 'up-when' }, [
          el('b', { textContent: relFuture(a.interviewAt, now) }),
          el('span', { textContent: timeOf(a.interviewAt) }),
        ]),
      ]);
      btn.addEventListener('click', () => openDrawer(a.id));
      return btn;
    })),
  );
}

// ---------- filters ----------

const FILTER_LABEL = { All: 'All', followup: 'Needs follow-up' };

function siteMatch(a) {
  return !siteFilter || (siteFilter === 'manual' ? !a.site : a.site === siteFilter);
}

function statusMatch(a, f, now) {
  return f === 'All' || (f === 'followup' ? needsFollowUp(a, now) : a.status === f);
}

function setFilter(f, scroll = false) {
  filter = f;
  shownCount = PAGE_SIZE;
  renderChips(Date.now());
  renderList(Date.now());
  if (scroll) $('listCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderChips(now) {
  const base = apps.filter(siteMatch);
  const chips = ['All', ...STATUSES, 'followup'].map((f) => {
    const n = base.filter((a) => statusMatch(a, f, now)).length;
    const chip = el('button', {
      className: 'chip' + (filter === f ? ' active' : '') + (f === 'followup' ? ' chip-follow' : ''),
      type: 'button',
      'aria-pressed': String(filter === f),
    }, [
      f !== 'All' && f !== 'followup' ? el('span', { className: `dot st-${statusKey(f)}` }) : null,
      f === 'followup' ? icon('clock', 13) : null,
      FILTER_LABEL[f] || f,
      el('span', { className: 'chip-count', textContent: n }),
    ]);
    chip.addEventListener('click', () => setFilter(f));
    return chip;
  });
  $('chips').replaceChildren(...chips);
}

function renderSiteFilter() {
  const select = $('siteFilter');
  const counts = new Map();
  for (const a of apps) {
    const k = a.site || 'manual';
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  if (siteFilter && !counts.has(siteFilter)) siteFilter = '';
  const options = [el('option', { value: '', textContent: 'All sites' })];
  for (const [k, n] of [...counts].sort((a, b) => b[1] - a[1])) {
    options.push(el('option', { value: k, textContent: `${k === 'manual' ? 'Added by hand' : siteName(k)} (${n})` }));
  }
  select.replaceChildren(...options);
  select.value = siteFilter;
  select.hidden = counts.size < 2 && !siteFilter;
}

// ---------- the list ----------

const SORTERS = {
  newest: (a, b) => (b.appliedAt || 0) - (a.appliedAt || 0) || (b.updatedAt || 0) - (a.updatedAt || 0),
  oldest: (a, b) => (a.appliedAt || 0) - (b.appliedAt || 0),
  updated: (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
  company: (a, b) => (a.company || '￿').localeCompare(b.company || '￿', undefined, { sensitivity: 'base' }),
};

function visibleApps(now) {
  const q = norm(query);
  return apps
    .filter((a) => siteMatch(a) && statusMatch(a, filter, now))
    .filter((a) => !q || norm(`${a.company} ${a.role} ${a.site} ${siteName(a.site)} ${a.notes || ''} ${siteSays(a)}`).includes(q))
    .sort(SORTERS[sortBy]);
}

function groupLabel(ts, now) {
  if (!ts) return 'No date';
  const week = startOfWeek(now);
  if (ts >= week) return 'This week';
  if (ts >= addDays(week, -7)) return 'Last week';
  return new Date(ts).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function badge(cls, iconName, text, title) {
  return el('span', { className: `badge ${cls}`, title }, [icon(iconName, 12), text]);
}

function statusSelect(app, onChange, extra = '') {
  const select = el('select', {
    className: `pill st-${statusKey(app.status)} ${extra}`,
    'aria-label': `Status of ${appTitle(app)}${app.company ? ' at ' + app.company : ''}`,
  }, STATUSES.map((s) => el('option', { value: s, textContent: s })));
  select.value = app.status;
  select.addEventListener('change', () => {
    select.className = `pill st-${statusKey(select.value)} ${extra}`;
    onChange(select.value);
  });
  return select;
}

function renderRow(app, now) {
  const title = appTitle(app);
  const titleBtn = el('button', { className: 'row-title', type: 'button', title, textContent: title });
  const meta = el('div', { className: 'row-meta' }, [
    el('span', { className: 'row-company', textContent: app.company || 'Unknown company', title: app.company || '' }),
    el('span', { className: 'sep', textContent: '·', 'aria-hidden': 'true' }),
    el('span', { textContent: siteName(app.site) }),
  ]);

  const badges = el('div', { className: 'row-badges' });
  if (app.interviewAt && app.interviewAt > now - 2 * 3600e3) {
    badges.append(badge('b-interview', 'calendar', `${relFuture(app.interviewAt, now)}, ${timeOf(app.interviewAt)}`, `Interview: ${fullDate(app.interviewAt)} at ${timeOf(app.interviewAt)}`));
  }
  if (needsFollowUp(app, now)) {
    const days = daysBetween(app.appliedAt, now);
    badges.append(badge('b-wait', 'clock', `Waiting ${days} days`, `No reply for ${days} days. Consider a follow-up.`));
  }
  if (app.notes) badges.append(el('span', { className: 'badge b-note', title: app.notes.slice(0, 200) }, [icon('note', 12), el('span', { className: 'sr-only', textContent: 'Has notes' })]));

  const status = statusSelect(app, (s) => send({ type: 'updateApplication', id: app.id, changes: { status: s } }));
  const statusCell = el('div', { className: 'row-status' }, [status]);
  const words = siteSays(app);
  if (words && (norm(words) !== norm(app.status) || app.unsure)) {
    statusCell.append(el('span', {
      className: 'site-says',
      textContent: `${siteName(app.site)}: ${words}${app.unsure ? ' (?)' : ''}`,
      title: checkedText(app, now),
    }));
  }

  const date = el('span', {
    className: 'row-date',
    textContent: app.appliedAt ? relDay(app.appliedAt, now) : '—',
    title: app.appliedAt ? `Applied ${fullDate(app.appliedAt)}` : '',
  });

  const actions = el('div', { className: 'row-actions' });
  if (isHttp(app.url)) {
    actions.append(el('a', { className: 'icon-btn sm', href: app.url, target: '_blank', rel: 'noopener', title: 'Open job page', 'aria-label': `Open job page for ${title}` }, [icon('external', 15)]));
  }
  const del = el('button', { className: 'icon-btn sm danger', type: 'button', title: 'Delete', 'aria-label': `Delete ${title}` }, [icon('trash', 15)]);
  del.addEventListener('click', () => confirmDelete(app));
  actions.append(del);

  const row = el('div', { className: 'row', 'data-id': app.id }, [
    avatar(app.company || app.role),
    el('div', { className: 'row-main' }, [titleBtn, meta]),
    badges,
    statusCell,
    date,
    actions,
  ]);
  row.addEventListener('click', (e) => {
    if (e.target.closest('select, a, button:not(.row-title)')) return;
    openDrawer(app.id);
  });
  return row;
}

function emptyState(iconName, title, text, actions = []) {
  return el('div', { className: 'empty' }, [
    el('span', { className: 'empty-icon' }, [icon(iconName, 22)]),
    el('b', { textContent: title }),
    el('p', { textContent: text }),
    actions.length ? el('div', { className: 'empty-actions' }, actions) : null,
  ]);
}

function button(text, cls, onClick) {
  const b = el('button', { className: `btn ${cls}`, type: 'button', textContent: text });
  b.addEventListener('click', onClick);
  return b;
}

function renderList(now = Date.now()) {
  const focusedId = document.activeElement?.closest?.('.row')?.dataset.id;
  const shown = visibleApps(now);
  const more = $('more');

  if (!shown.length) {
    let node;
    if (!apps.length) {
      node = emptyState('briefcase', 'No applications yet',
        'Connect the job sites you use: your past applications are imported automatically, and new ones are saved when you apply.',
        [button('Connect a site', 'primary', () => showView('sites')), button('Add one by hand', '', addNew)]);
    } else if (filter === 'followup' && !query) {
      node = emptyState('check', 'Nothing to follow up',
        `Applications with no reply after ${FOLLOW_UP_DAYS} days show up here, so you know when to send a short follow-up.`);
    } else {
      node = emptyState('search', 'Nothing matches', 'Try another search or filter.', [button('Clear filters', '', clearFilters)]);
    }
    list.replaceChildren(node);
    more.hidden = true;
    return;
  }

  const slice = shown.slice(0, shownCount);
  const nodes = [];
  if (sortBy === 'newest' || sortBy === 'oldest') {
    const groupCounts = new Map();
    for (const a of shown) {
      const g = groupLabel(a.appliedAt, now);
      groupCounts.set(g, (groupCounts.get(g) || 0) + 1);
    }
    let last = null;
    for (const a of slice) {
      const g = groupLabel(a.appliedAt, now);
      if (g !== last) {
        nodes.push(el('div', { className: 'group', role: 'heading', 'aria-level': '3' }, [
          g, el('span', { className: 'group-count', textContent: groupCounts.get(g) }),
        ]));
        last = g;
      }
      nodes.push(renderRow(a, now));
    }
  } else {
    nodes.push(...slice.map((a) => renderRow(a, now)));
  }
  list.replaceChildren(...nodes);
  more.hidden = shown.length <= shownCount;
  more.textContent = `Show more (${shown.length - shownCount} left)`;

  if (focusedId) list.querySelector(`.row[data-id="${CSS.escape(focusedId)}"] .row-title`)?.focus();
}

function clearFilters() {
  query = '';
  $('search').value = '';
  siteFilter = '';
  filter = 'All';
  shownCount = PAGE_SIZE;
  render();
}

// ---------- tip: connect Gmail ----------

const gmailTip = el('div', { className: 'banner', hidden: true });
$('stats').before(gmailTip);

function renderGmailTip() {
  const entry = SITE_CATALOG.find((c) => c.email);
  const show = Boolean(entry) && !gmailConnected && settings.hideGmailTip !== true && apps.length > 0;
  gmailTip.hidden = !show;
  if (!show || gmailTip.childElementCount) return;
  const connectBtn = button('Connect Gmail', 'sm primary', async () => {
    await connect(entry); // sites.js; asks Chrome for access while the click still counts
    const { sites: now = [] } = await chrome.storage.local.get('sites');
    info.textContent = now.some((s) => s.id === entry.id)
      ? 'Gmail connected. Checking your recent emails for status updates in a background tab.'
      : 'Gmail was not connected: Chrome access was not allowed.';
  });
  const close = el('button', { className: 'icon-btn sm', type: 'button', title: 'Hide this tip', 'aria-label': 'Hide this tip' }, [icon('x', 15)]);
  close.addEventListener('click', async () => {
    const { settings: current = {} } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...current, hideGmailTip: true } });
  });
  gmailTip.replaceChildren(
    el('div', { className: 'banner-head' }, [
      el('span', { className: 'banner-icon', 'aria-hidden': 'true' }, [icon('inbox', 15)]),
      el('b', { textContent: 'Get status updates from every website' }),
      connectBtn,
      close,
    ]),
    el('p', {
      className: 'muted',
      style: 'margin: 0 0 0 38px',
      textContent: 'Companies send results by email. Connect Gmail and the tracker reads shortlist, interview and rejection emails — only on this computer.',
    }),
  );
}

// ---------- drawing everything ----------

function render() {
  const now = Date.now();
  renderGmailTip();
  const empty = !apps.length;
  $('stats').hidden = empty;
  document.querySelector('.charts').hidden = empty;
  renderSubtitle();
  renderStats(now);
  renderWeekChart(now);
  renderPipeline();
  renderUpcoming(now);
  renderSiteFilter();
  renderChips(now);
  // Don't rebuild the list under an open status menu.
  if (document.activeElement?.closest('#list') && document.activeElement.tagName === 'SELECT') listRenderLater = true;
  else renderList(now);
  refreshDrawer();
}

list.addEventListener('focusout', () => {
  setTimeout(() => {
    if (listRenderLater && !(document.activeElement?.closest('#list') && document.activeElement.tagName === 'SELECT')) {
      listRenderLater = false;
      renderList();
    }
  }, 0);
});

// ---------- detail panel ----------

const drawer = $('drawer');
const overlay = $('overlay');
let drawerId = null;
let drawerIsNew = false;
let drawerReturnFocus = null;
let dr = {}; // the panel's fields
let flushTimer = null;
let savedTimer = null;

function setSaveState(state, text) {
  if (!dr.saveState) return;
  clearTimeout(savedTimer);
  dr.saveState.className = 'save-state ' + state;
  dr.saveState.textContent = text || { saving: 'Saving…', saved: 'All changes saved', error: 'Could not save' }[state] || '';
  if (state === 'saved') savedTimer = setTimeout(() => { if (dr.saveState) dr.saveState.textContent = ''; }, 2500);
}

async function saveChanges(changes) {
  if (!drawerId || !Object.keys(changes).length) return;
  setSaveState('saving');
  try {
    const res = await send({ type: 'updateApplication', id: drawerId, changes });
    if (res && res.ok === false) throw new Error('rejected');
    setSaveState('saved');
  } catch {
    setSaveState('error');
  }
}

// Sends the text fields that differ from what is stored.
function flushDrawer() {
  clearTimeout(flushTimer);
  const app = apps.find((a) => a.id === drawerId);
  if (!app || !dr.company) return;
  const changes = {};
  const company = dr.company.value.trim();
  const role = dr.role.value.trim();
  const url = dr.url.value.trim();
  const notes = dr.notes.value.slice(0, NOTES_MAX);
  if (company !== (app.company || '')) changes.company = company;
  if (role !== (app.role || '')) changes.role = role;
  if (notes !== (app.notes || '')) changes.notes = notes;
  const urlOk = !url || isHttp(url);
  dr.urlError.hidden = urlOk;
  dr.url.setAttribute('aria-invalid', String(!urlOk));
  if (urlOk && url !== (app.url || '')) changes.url = url;
  return saveChanges(changes);
}

function scheduleFlush() {
  clearTimeout(flushTimer);
  setSaveState('pending', 'Editing…');
  flushTimer = setTimeout(flushDrawer, 700);
}

function field(label, control, extra = []) {
  return el('label', { className: 'field' }, [el('span', { className: 'field-label', textContent: label }), control, ...extra]);
}

function buildDrawer(app) {
  dr = {};
  dr.avatar = el('span');
  dr.title = el('h2', { id: 'drawerTitle' });
  dr.sub = el('p', { className: 'drawer-sub' });
  const close = el('button', { className: 'icon-btn', type: 'button', 'aria-label': 'Close', title: 'Close (Esc)' }, [icon('x', 18)]);
  close.addEventListener('click', closeDrawer);
  dr.close = close;

  dr.status = statusSelect(app, (s) => saveChanges({ status: s }), 'pill-lg');
  dr.status.setAttribute('aria-label', 'Status');
  dr.siteLine = el('p', { className: 'site-line-dr' });

  const text = (props) => {
    const input = el('input', { className: 'input', ...props });
    input.addEventListener('input', scheduleFlush);
    input.addEventListener('change', flushDrawer);
    return input;
  };
  dr.company = text({ placeholder: 'Company name', maxLength: 300, autocomplete: 'off' });
  dr.role = text({ placeholder: 'e.g. Data Analyst Intern', maxLength: 300, autocomplete: 'off' });
  dr.url = text({ type: 'url', placeholder: 'https://…', maxLength: 300, autocomplete: 'off' });
  dr.urlError = el('span', { className: 'field-error', textContent: 'Use a link that starts with https://', hidden: true });

  dr.applied = el('input', { className: 'input', type: 'date', max: toDateInput(Date.now()) });
  dr.applied.addEventListener('change', () => {
    if (!dr.applied.value) return;
    const [y, m, d] = dr.applied.value.split('-').map(Number);
    let ts = new Date(y, m - 1, d).getTime();
    const app = apps.find((a) => a.id === drawerId);
    if (!Number.isFinite(ts) || ts > Date.now()) {
      setSaveState('error', 'The applied date can’t be in the future');
      return;
    }
    if (app && app.appliedAt && startOfDay(app.appliedAt) === ts) return;
    if (startOfDay(Date.now()) === ts) ts = Date.now();
    saveChanges({ appliedAt: ts });
  });

  dr.interview = el('input', { className: 'input', type: 'datetime-local' });
  dr.interview.addEventListener('change', () => {
    const ts = dr.interview.value ? new Date(dr.interview.value).getTime() : null;
    if (ts !== null && !Number.isFinite(ts)) return;
    saveChanges({ interviewAt: ts });
  });
  dr.clearInterview = el('button', { className: 'btn ghost sm', type: 'button', textContent: 'Clear' });
  dr.clearInterview.addEventListener('click', () => {
    dr.interview.value = '';
    saveChanges({ interviewAt: null });
  });
  dr.interviewHint = el('span', { className: 'field-hint' });

  dr.notes = el('textarea', { className: 'input notes', rows: 7, maxLength: NOTES_MAX, placeholder: 'Contacts, interview prep, salary, next steps…' });
  dr.notes.addEventListener('input', scheduleFlush);
  dr.notes.addEventListener('change', flushDrawer);

  dr.history = el('ol', { className: 'timeline' });
  dr.openLink = el('a', { className: 'btn', target: '_blank', rel: 'noopener' }, [icon('external', 15), 'Open job page']);
  const del = el('button', { className: 'btn ghost danger', type: 'button' }, [icon('trash', 15), 'Delete']);
  del.addEventListener('click', () => {
    const current = apps.find((a) => a.id === drawerId);
    if (current) confirmDelete(current, true);
  });
  dr.saveState = el('span', { className: 'save-state', role: 'status' });

  drawer.replaceChildren(
    el('div', { className: 'drawer-head' }, [
      dr.avatar,
      el('div', { className: 'drawer-heading' }, [dr.title, dr.sub]),
      close,
    ]),
    el('div', { className: 'drawer-body' }, [
      el('div', { className: 'field' }, [el('span', { className: 'field-label', textContent: 'Status' }), dr.status, dr.siteLine]),
      el('div', { className: 'field-grid' }, [field('Company', dr.company), field('Role', dr.role)]),
      field('Job link', dr.url, [dr.urlError]),
      el('div', { className: 'field-grid' }, [
        field('Applied on', dr.applied),
        el('div', { className: 'field' }, [
          el('label', { className: 'field-label', htmlFor: 'drInterview', textContent: 'Interview' }),
          el('div', { className: 'with-btn' }, [Object.assign(dr.interview, { id: 'drInterview' }), dr.clearInterview]),
          dr.interviewHint,
        ]),
      ]),
      field('Notes', dr.notes),
      el('div', { className: 'field' }, [el('span', { className: 'field-label', textContent: 'History' }), dr.history]),
    ]),
    el('div', { className: 'drawer-foot' }, [del, dr.saveState, dr.openLink]),
  );
  fillDrawer(app, true);
}

// Puts the stored values in the panel, but never under your cursor.
function fillDrawer(app, all = false) {
  const set = (input, value) => {
    if (all || document.activeElement !== input) {
      if (input.value !== value) input.value = value;
    }
  };
  dr.avatar.replaceWith((dr.avatar = avatar(app.company || app.role, 'lg')));
  dr.title.textContent = appTitle(app);
  dr.sub.textContent = [app.company || 'Unknown company', siteName(app.site)].join(' · ');
  if (all || document.activeElement !== dr.status) {
    dr.status.value = app.status;
    dr.status.className = `pill st-${statusKey(app.status)} pill-lg`;
  }
  set(dr.company, app.company || '');
  set(dr.role, app.role || '');
  set(dr.url, app.url || '');
  set(dr.notes, app.notes || '');
  set(dr.applied, app.appliedAt ? toDateInput(app.appliedAt) : '');
  set(dr.interview, app.interviewAt ? toDateTimeInput(app.interviewAt) : '');
  dr.clearInterview.hidden = !app.interviewAt;

  const now = Date.now();
  // What the website itself says, so you can see the true state there.
  dr.siteLine.hidden = !app.site;
  if (app.site) {
    dr.siteLine.replaceChildren(icon('globe', 13), el('span', { textContent: checkedText(app, now) }));
    dr.siteLine.title = siteSays(app) ? `The status exactly as ${siteName(app.site)} shows it` : '';
  }
  if (app.interviewAt && app.interviewAt > now) {
    dr.interviewHint.textContent = settings.reminders === false
      ? `${relFuture(app.interviewAt, now)}. Reminders are off in Settings.`
      : `${relFuture(app.interviewAt, now)}. You’ll get a reminder a day and an hour before.`;
  } else if (app.interviewAt) {
    dr.interviewHint.textContent = 'This interview is in the past.';
  } else {
    dr.interviewHint.textContent = 'Add the date to get reminders.';
  }

  dr.openLink.hidden = !isHttp(app.url);
  if (isHttp(app.url)) dr.openLink.href = app.url;

  // The first "Applied" entry is when it was saved; show the real applied date instead.
  const events = [];
  (app.history || []).forEach((h, i) => {
    if (i === 0 && h.status === 'Applied') {
      if (app.imported) events.push({ at: h.at, text: `Imported from ${siteName(app.site)}`, note: true });
      else if (!app.appliedAt) events.push({ at: h.at, status: h.status });
      return;
    }
    events.push({ at: h.at, status: h.status, source: h.source, evidence: h.note });
  });
  if (app.appliedAt) events.push({ at: app.appliedAt, status: 'Applied', dateOnly: true });
  events.sort((a, b) => b.at - a.at);
  dr.history.replaceChildren(...events.map((ev) =>
    el('li', { className: ev.note ? 'tl-note' : '' }, [
      el('span', { className: ev.status ? `dot st-${statusKey(ev.status)}` : 'dot' }),
      el('span', { className: 'tl-status', textContent: ev.status || ev.text }),
      ev.source
        ? el('span', {
            className: 'field-hint',
            textContent: ev.source === 'email' ? 'from email' : 'from site',
            title: ev.evidence ? `“${ev.evidence}”` : null,
          })
        : null,
      el('span', { className: 'tl-date', textContent: ev.dateOnly ? fullDate(ev.at) : `${fullDate(ev.at)}, ${timeOf(ev.at)}` }),
    ])
  ));
}

function refreshDrawer() {
  if (!drawerId) return;
  const app = apps.find((a) => a.id === drawerId);
  if (!app) {
    closeDrawer(true);
    return;
  }
  fillDrawer(app);
}

function openDrawer(id, { isNew = false } = {}) {
  const app = apps.find((a) => a.id === id);
  if (!app) return;
  if (!drawerId) drawerReturnFocus = document.activeElement;
  else if (drawerId !== id) closeDrawer(false, true);
  drawerId = id;
  drawerIsNew = isNew;
  hideTip();
  buildDrawer(app);
  overlay.hidden = false;
  drawer.hidden = false;
  document.body.classList.add('no-scroll');
  (isNew ? dr.company : dr.close).focus();
}

function isBlank(app) {
  return !app.company && !app.role && !app.url && !app.notes && !app.interviewAt;
}

function closeDrawer(gone = false, switching = false) {
  if (!drawerId) return;
  const id = drawerId;
  if (!gone) {
    flushDrawer();
    // A new application left empty is not worth keeping.
    const app = apps.find((a) => a.id === id);
    const typed = dr.company?.value.trim() || dr.role?.value.trim() || dr.url?.value.trim() || dr.notes?.value.trim();
    if (drawerIsNew && app && isBlank(app) && !typed) send({ type: 'deleteApplication', id });
  }
  drawerId = null;
  drawerIsNew = false;
  dr = {};
  if (switching) return;
  drawer.hidden = true;
  overlay.hidden = true;
  drawer.replaceChildren();
  document.body.classList.remove('no-scroll');
  if (drawerReturnFocus?.isConnected) drawerReturnFocus.focus();
  drawerReturnFocus = null;
}

overlay.addEventListener('click', () => closeDrawer());

// Keep keyboard focus inside the open panel.
drawer.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return;
  const items = [...drawer.querySelectorAll('button, a[href], input, select, textarea')].filter((n) => !n.hidden && n.offsetParent);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
});

function confirmDelete(app, fromDrawer = false) {
  const name = [app.role, app.company].filter(Boolean).join(' at ') || 'this application';
  if (!confirm(`Delete ${name}? This can’t be undone.`)) return;
  if (fromDrawer) closeDrawer(true);
  send({ type: 'deleteApplication', id: app.id });
}

// ---------- adding ----------

async function addNew() {
  showView('apps');
  let res;
  try {
    res = await send({ type: 'addApplication' });
  } catch {
    info.textContent = 'Could not add. Reload the extension and try again.';
    return;
  }
  const { applications = [] } = await chrome.storage.local.get('applications');
  apps = applications;
  // Older background code does not return the id: take the newest empty one it made.
  const id = res?.id || apps.find((a) => String(a.key || '').startsWith('manual:') && isBlank(a))?.id;
  filter = 'All';
  query = '';
  $('search').value = '';
  render();
  if (id) openDrawer(id, { isNew: true });
}

// ---------- toolbar ----------

$('search').addEventListener('input', (e) => {
  query = e.target.value;
  shownCount = PAGE_SIZE;
  renderList();
});

$('siteFilter').addEventListener('change', (e) => {
  siteFilter = e.target.value;
  shownCount = PAGE_SIZE;
  renderChips(Date.now());
  renderList();
});

$('sort').addEventListener('change', (e) => {
  sortBy = e.target.value;
  shownCount = PAGE_SIZE;
  renderList();
});

$('more').addEventListener('click', () => {
  shownCount += PAGE_SIZE;
  renderList();
});

$('add').addEventListener('click', addNew);

$('sync').addEventListener('click', async () => {
  const btn = $('sync');
  btn.disabled = true;
  try {
    const { opened } = await send({ type: 'syncNow' });
    info.textContent = opened
      ? `Checking ${plural(opened, 'site')} in the background (no tabs open). Every page of each list is read, so long lists can take a few minutes.`
      : 'Nothing to check yet. Connect a site with a status page in the Sites tab.';
  } catch {
    info.textContent = 'Could not start the check. Reload the extension and try again.';
  }
  setTimeout(() => { btn.disabled = false; }, 3000);
});

$('export').addEventListener('click', () => {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheets running it as a formula
    return `"${s.replace(/"/g, '""')}"`;
  };
  const day = (ts) => (ts ? toDateInput(ts) : '');
  const dateTime = (ts) => (ts ? toDateTimeInput(ts).replace('T', ' ') : '');
  const lines = [
    ['Company', 'Role', 'Status', 'Site status', 'Last checked', 'Applied', 'Updated', 'Interview', 'Site', 'Link', 'Notes'],
    ...apps.slice().sort(SORTERS.newest).map((a) => [
      a.company, a.role, a.status, siteSays(a), dateTime(a.checkedAt), day(a.appliedAt), day(a.updatedAt), dateTime(a.interviewAt),
      a.site || 'manual', a.url, a.notes || '',
    ]),
  ].map((r) => r.map(cell).join(','));
  const url = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv' }));
  el('a', { href: url, download: `internships-${toDateInput(Date.now())}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

// ---------- settings menu ----------

const settingsBtn = $('settingsBtn');
const settingsMenu = $('settingsMenu');
const SETTING_IDS = ['autoSync', 'reminders', 'weeklySummary'];

function showSettings(show) {
  settingsMenu.hidden = !show;
  settingsBtn.setAttribute('aria-expanded', String(show));
  if (show) settingsMenu.querySelector('input')?.focus();
}
settingsBtn.addEventListener('click', () => showSettings(settingsMenu.hidden));
document.addEventListener('click', (e) => {
  if (!settingsMenu.hidden && !e.target.closest('.menu-wrap')) showSettings(false);
});

function renderSettings() {
  for (const id of SETTING_IDS) $(id).checked = settings[id] !== false;
}

for (const id of SETTING_IDS) {
  $(id).addEventListener('change', async () => {
    const { settings: current = {} } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...current, [id]: $(id).checked } });
  });
}

// Deletes every application and reads them all again from the sites. Notes and
// interview dates come back on the matching applications. Two clicks, no pop-up.
let reimportArmed = 0;
$('reimport').addEventListener('click', async () => {
  const btn = $('reimport');
  if (Date.now() - reimportArmed > 5000) {
    reimportArmed = Date.now();
    btn.textContent = 'Click again to delete all and import';
    setTimeout(() => { if (Date.now() - reimportArmed >= 5000) btn.textContent = 'Delete all and import again'; }, 5100);
    return;
  }
  reimportArmed = 0;
  btn.disabled = true;
  const res = await send({ type: 'resetAndReimport' }).catch(() => null);
  btn.textContent = 'Delete all and import again';
  btn.disabled = false;
  showSettings(false);
  info.textContent = res?.started
    ? `Deleted. Importing again from ${plural(res.started, 'site')} in the background (no tabs open). This can take a few minutes.`
    : 'Deleted, but no site could be read. Connect a site in the Sites tab.';
});

// ---------- keyboard ----------

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!settingsMenu.hidden) {
      showSettings(false);
      settingsBtn.focus();
    } else if (drawerId) {
      closeDrawer();
    }
    return;
  }
  const typing = e.target.closest?.('input, textarea, select, [contenteditable="true"]');
  if (e.key === '/' && !typing && !drawerId && !$('appsView').hidden) {
    e.preventDefault();
    $('search').focus();
  }
});

// ---------- new messages banner ----------

const banner = $('msgBanner');
function renderMessages(messages) {
  banner.hidden = !messages.length;
  if (!messages.length) return banner.replaceChildren();
  const rowsShown = messages.slice(0, 5).map((m) =>
    el('div', { className: 'msg' }, [
      avatar(m.from || m.site, 'sm'),
      el('div', { className: 'msg-main' }, [
        el('b', { textContent: m.from ? `${m.from} · ${m.site}` : m.site }),
        el('span', { textContent: m.text }),
      ]),
      el('span', { className: 'msg-time', textContent: m.at ? relDay(m.at) : '' }),
      isHttp(m.url) ? el('a', { className: 'btn sm', href: m.url, target: '_blank', rel: 'noopener', textContent: 'Open' }) : null,
    ])
  );
  const more = messages.length > 5 ? [el('div', { className: 'msg-more', textContent: `+ ${messages.length - 5} more` })] : [];
  const dismiss = el('button', { className: 'btn ghost sm', type: 'button', textContent: 'Dismiss all' });
  dismiss.addEventListener('click', () => send({ type: 'dismissMessages' }));
  banner.replaceChildren(
    el('div', { className: 'banner-head' }, [
      el('span', { className: 'banner-icon' }, [icon('message', 16)]),
      el('b', { textContent: messages.length === 1 ? 'New message from a company' : `${messages.length} new messages from companies` }),
      dismiss,
    ]),
    ...rowsShown,
    ...more,
  );
}

// ---------- start ----------

settingsBtn.append(icon('sliders', 18));
$('searchIcon').append(icon('search', 15));
$('sync').prepend(icon('refresh', 15));
$('export').prepend(icon('download', 15));
$('add').prepend(icon('plus', 15));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.applications) {
    apps = changes.applications.newValue || [];
    render();
  }
  if (changes.messages) renderMessages(changes.messages.newValue || []);
  if (changes.settings) {
    settings = changes.settings.newValue || {};
    renderSettings();
    renderGmailTip();
    refreshDrawer();
  }
  if (changes.sites) {
    connectedCount = (changes.sites.newValue || []).length;
    gmailConnected = (changes.sites.newValue || []).some((s) => s.email || s.id === 'gmail');
    renderSubtitle();
    renderGmailTip();
  }
});

(async () => {
  const data = await chrome.storage.local.get(['applications', 'settings', 'messages', 'sites']);
  apps = data.applications || [];
  settings = data.settings || {};
  connectedCount = (data.sites || []).length;
  gmailConnected = (data.sites || []).some((s) => s.email || s.id === 'gmail');
  if (startParams.get('filter') === 'followup' || STATUSES.includes(startParams.get('filter'))) filter = startParams.get('filter');
  renderMessages(data.messages || []);
  renderSettings();
  render();
  const openId = startParams.get('app');
  if (openId) {
    showView('apps');
    openDrawer(openId);
  } else if (startParams.get('filter')) {
    showView('apps');
  }
})();
