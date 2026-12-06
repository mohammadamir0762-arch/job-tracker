importScripts('common.js');

const SYNC_EVERY_MINUTES = 360; // check status pages every 6 hours
const PENDING_MAX_AGE = 3 * 60 * 60 * 1000;
const DASHBOARD_URL = chrome.runtime.getURL('dashboard.html');

// ---------- storage ----------

// All writes go through one queue so two updates never overwrite each other.
let queue = Promise.resolve();
function updateApps(fn) {
  const run = queue.then(async () => {
    const { applications = [] } = await chrome.storage.local.get('applications');
    const result = await fn(applications);
    if (result?.save !== false) await chrome.storage.local.set({ applications });
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

async function getApps() {
  const { applications = [] } = await chrome.storage.local.get('applications');
  return applications;
}

async function getSession(key, fallback) {
  return (await chrome.storage.session.get(key))[key] ?? fallback;
}

async function getSites() {
  const { sites = [] } = await chrome.storage.local.get('sites');
  return sites;
}

// ---------- connected sites ----------

// Email sites (Gmail) are read by gmail.js, never by the job-site script.
function isEmailSite(site) {
  return Boolean(site && (site.email || SITE_CATALOG.find((c) => c.id === site.id)?.email));
}

const GMAIL_MATCHES = ['*://mail.google.com/*'];

// Runs the content scripts only on sites you connected and gave access to:
// content.js on job sites, gmail.js on Gmail.
let scriptQueue = Promise.resolve();
function syncContentScripts() {
  scriptQueue = scriptQueue.then(async () => {
    const matches = new Set();
    let gmail = false;
    for (const site of await getSites()) {
      const origins = originsFor(site);
      if (!origins.length || !(await chrome.permissions.contains({ origins }))) continue;
      if (isEmailSite(site)) gmail = true;
      else origins.forEach((o) => matches.add(o));
    }
    await setContentScript('tracker', matches.size
      ? { js: ['common.js', 'content.js'], matches: [...matches], excludeMatches: GMAIL_MATCHES, allFrames: true }
      : null);
    await setContentScript('gmail', gmail ? { js: ['common.js', 'gmail.js'], matches: GMAIL_MATCHES, allFrames: true } : null);
  }).catch((err) => console.error('content script setup failed', err));
  return scriptQueue;
}

// Registers one content script, or removes it (want = null). Nothing changed
// (e.g. only a status page link was saved): the running script is kept.
async function setContentScript(id, want) {
  const [existing] = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  const sig = (s) => (s ? JSON.stringify([[...(s.matches || [])].sort(), [...(s.excludeMatches || [])].sort(), s.js || [], Boolean(s.allFrames)]) : '');
  if (sig(existing) === sig(want)) return;
  if (existing) await chrome.scripting.unregisterContentScripts({ ids: [id] });
  if (want) await chrome.scripting.registerContentScripts([{ id, ...want, runAt: 'document_idle' }]);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.sites) {
    syncContentScripts();
    removeDisconnectedApps();
    removeDisconnectedMessages();
  }
  if (area === 'local' && (changes.applications || changes.settings)) syncReminders();
});

// Applications stay only while their site is connected. Ones you added or saved
// by hand (popup button) always stay.
function removeDisconnectedApps() {
  return updateApps(async (apps) => {
    const sites = await getSites();
    const keep = apps.filter((a) => !a.site || a.manual || sites.some((s) => s.all || hostInSite(a.site, s)));
    const deleted = apps.length - keep.length;
    apps.splice(0, apps.length, ...keep);
    return { save: deleted > 0, deleted };
  });
}
// Rows an older reader saved by mistake, like "Actions required: / Complete".
function removeJunkApps() {
  return updateApps((apps) => {
    const keep = apps.filter((a) => !a.imported || !isJunkApplication(a.company, a.role));
    const deleted = apps.length - keep.length;
    apps.splice(0, apps.length, ...keep);
    return { save: deleted > 0, deleted };
  });
}
chrome.permissions.onAdded.addListener(syncContentScripts);
chrome.permissions.onRemoved.addListener(syncContentScripts);

// ---------- jobs you started applying to ----------
// "Easy Apply" or "Apply on company website" remembers the job, so the final
// submit (often on another site, in a new tab) is saved with the right name.

async function setPending(tabId, job) {
  const pending = await getSession('pending', {});
  pending[tabId] = { job, at: Date.now() };
  await chrome.storage.session.set({ pending });
}

async function getPending(tabId) {
  const p = (await getSession('pending', {}))[tabId];
  return p && Date.now() - p.at < PENDING_MAX_AGE ? p.job : null;
}

chrome.tabs.onCreated.addListener(async (tab) => {
  if (tab.openerTabId == null) return;
  const job = await getPending(tab.openerTabId);
  if (job) setPending(tab.id, job);
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  closeSyncTab(tabId);
  const pending = await getSession('pending', {});
  if (pending[tabId]) {
    delete pending[tabId];
    await chrome.storage.session.set({ pending });
  }
});

// ---------- saving and updating ----------

async function saveApplication(job, tabId, manual = false) {
  if (!job) return { saved: false };
  if (!job.confident && tabId != null) {
    const pending = await getPending(tabId);
    if (pending) job = pending;
  }
  if (!job.company && !job.role) return { saved: false };

  const key = jobKey(job.url);
  return updateApps((apps) => {
    const c = norm(job.company);
    const r = norm(job.role);
    const existing = apps.find((a) => a.key === key || (c && r && norm(a.company) === c && norm(a.role) === r));
    if (existing) return { save: false, saved: false, app: existing };

    const now = Date.now();
    const app = {
      id: crypto.randomUUID(),
      key,
      company: job.company || '',
      role: job.role || '',
      site: siteOf(job.url),
      url: canonicalUrl(job.url),
      status: 'Applied',
      appliedAt: now,
      updatedAt: now,
      history: [{ status: 'Applied', at: now }],
      ...(manual ? { manual: true } : {}),
    };
    apps.unshift(app);
    return { saved: true, app };
  });
}

async function applyStatusUpdates(updates) {
  const { changed } = await updateApps((apps) => {
    const changed = [];
    for (const { id, status } of updates) {
      const app = apps.find((a) => a.id === id);
      if (!app || !STATUSES.includes(status) || !isUpgrade(app.status, status)) continue;
      app.status = status;
      app.updatedAt = Date.now();
      app.history.push({ status, at: app.updatedAt, source: 'page' });
      changed.push(app);
    }
    return { save: changed.length > 0, changed };
  });
  for (const app of changed) notify(app);
  return { changed: changed.length };
}

// Keeps only the fields the tracker page may set, each checked. Others are dropped.
function validFields(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const f of ['company', 'role']) if (typeof input[f] === 'string') out[f] = input[f].trim().slice(0, 300);
  if (typeof input.url === 'string') {
    const u = input.url.trim();
    if (!u) out.url = '';
    else if (/^https?:\/\//i.test(u) && u.length <= 2000) {
      try {
        new URL(u);
        out.url = u;
      } catch {}
    }
  }
  if (STATUSES.includes(input.status)) out.status = input.status;
  if (typeof input.notes === 'string') out.notes = input.notes.slice(0, 5000);
  if (input.interviewAt === null || (Number.isFinite(input.interviewAt) && input.interviewAt > 0)) out.interviewAt = input.interviewAt;
  if (Number.isFinite(input.appliedAt) && input.appliedAt > 0 && input.appliedAt <= Date.now()) out.appliedAt = input.appliedAt;
  return out;
}

function setStatus(app, status, now = Date.now()) {
  if (status === app.status) return;
  app.status = status;
  app.updatedAt = now;
  (app.history ||= []).push({ status, at: now });
}

// An interview date in the future moves an early status to Interview.
function interviewMovesStatus(app, now = Date.now()) {
  if (Number.isFinite(app.interviewAt) && app.interviewAt > now && (app.status === 'Applied' || app.status === 'In review')) {
    setStatus(app, 'Interview', now);
  }
}

// Added-by-hand applications: their key follows their link, so applying to the
// same job later on a site does not save it twice.
function handKey(app, url, apps) {
  if (!url) return 'manual:' + app.id;
  const key = jobKey(url);
  return apps.some((a) => a !== app && a.key === key) ? app.key || 'manual:' + app.id : key;
}

function updateApplication(id, changes) {
  const f = validFields(changes);
  return updateApps((apps) => {
    const app = apps.find((a) => a.id === id);
    if (!app) return { save: false };
    const now = Date.now();
    for (const k of ['company', 'role', 'notes', 'appliedAt']) if (k in f) app[k] = f[k];
    if ('url' in f) {
      if (String(app.key || '').startsWith('manual:') || app.handAdded) app.key = handKey(app, f.url, apps);
      app.url = f.url;
    }
    if (f.status) setStatus(app, f.status, now);
    if ('interviewAt' in f && f.interviewAt !== app.interviewAt) {
      app.interviewAt = f.interviewAt;
      if (!f.status) interviewMovesStatus(app, now);
    }
    return { ok: true };
  });
}

function addApplication(fields) {
  const f = validFields(fields);
  return updateApps((apps) => {
    const now = Date.now();
    const status = f.status || 'Applied';
    const app = {
      id: crypto.randomUUID(),
      key: '',
      company: f.company || '',
      role: f.role || '',
      site: '',
      url: f.url || '',
      status,
      appliedAt: f.appliedAt || now,
      updatedAt: now,
      history: [{ status, at: now }],
      handAdded: true,
      ...(f.notes ? { notes: f.notes } : {}),
      ...(f.interviewAt ? { interviewAt: f.interviewAt } : {}),
    };
    app.key = handKey(app, app.url, apps);
    if (!f.status) interviewMovesStatus(app, now);
    apps.unshift(app);
    return { ok: true, id: app.id };
  });
}

// Disconnecting a site deletes its applications and forgets that it was imported.
async function deleteSiteApplications(siteId) {
  const sites = await getSites();
  const site = sites.find((s) => s.id === siteId);
  if (!site || isEmailSite(site)) return { deleted: 0 }; // Gmail owns no applications
  const { deleted } = await updateApps((apps) => {
    const keep = apps.filter((a) => !appBelongsTo(a, site, sites));
    const deleted = apps.length - keep.length;
    apps.splice(0, apps.length, ...keep);
    return { save: deleted > 0, deleted };
  });
  importStateQueue = importStateQueue.then(async () => {
    const { importState = {} } = await chrome.storage.local.get('importState');
    delete importState[siteId];
    await chrome.storage.local.set({ importState });
  }).catch(() => {});
  await importStateQueue;
  return { deleted };
}

function deleteApplication(id) {
  return updateApps((apps) => {
    const i = apps.findIndex((a) => a.id === id);
    if (i === -1) return { save: false };
    apps.splice(i, 1);
    return { ok: true };
  });
}

function notify(app) {
  chrome.notifications.create(`app:${app.id}:${Date.now()}`, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: `${app.company || 'Application'}: ${app.status}`,
    message: app.role || 'Status changed',
  });
}

// Shows the tracker, reusing a tracker tab that is already open.
async function openDashboard(query = '') {
  let tab = null;
  try {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
    tab = contexts.find((c) => c.tabId >= 0 && c.documentUrl?.startsWith(DASHBOARD_URL));
  } catch {}
  if (!tab) return chrome.tabs.create({ url: DASHBOARD_URL + query });
  // A plain "open the tracker" keeps the page as it is; a link to one application reloads it there.
  await chrome.tabs.update(tab.tabId, query ? { url: DASHBOARD_URL + query, active: true } : { active: true }).catch(() => {});
  if (tab.windowId >= 0) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
}

// Notification ids: msg-<id> (company message), app:<id>:<t> (status change),
// iv:<id>:<t> (interview reminder), weekly:<followup|all>:<t>.
chrome.notifications.onClicked.addListener(async (id) => {
  chrome.notifications.clear(id);
  if (id.startsWith('msg-')) {
    const { messages = [] } = await chrome.storage.local.get('messages');
    const url = messages.find((m) => 'msg-' + m.id === id)?.url;
    return url ? chrome.tabs.create({ url }) : openDashboard();
  }
  const [kind, value] = id.split(':');
  if ((kind === 'app' || kind === 'iv') && value) return openDashboard('?app=' + encodeURIComponent(value));
  if (kind === 'weekly' && value === 'followup') return openDashboard('?filter=followup');
  return openDashboard();
});

// ---------- interview reminders ----------
// Alarms iv-day:<id> (a day before) and iv-hour:<id> (an hour before), kept in
// step with the applications whenever they or the settings change.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

let reminderQueue = Promise.resolve();
function syncReminders() {
  reminderQueue = reminderQueue.then(async () => {
    const { applications = [], settings = {} } = await chrome.storage.local.get(['applications', 'settings']);
    const now = Date.now();
    const want = new Map();
    if (settings.reminders !== false) {
      for (const a of applications) {
        if (!Number.isFinite(a.interviewAt) || a.interviewAt <= now || isFinal(a.status)) continue;
        if (a.interviewAt - DAY_MS > now) want.set('iv-day:' + a.id, a.interviewAt - DAY_MS);
        if (a.interviewAt - HOUR_MS > now) want.set('iv-hour:' + a.id, a.interviewAt - HOUR_MS);
      }
    }
    for (const alarm of await chrome.alarms.getAll()) {
      if (!/^iv-(day|hour):/.test(alarm.name)) continue;
      const when = want.get(alarm.name);
      if (when !== undefined && Math.abs(alarm.scheduledTime - when) < 1000) want.delete(alarm.name);
      else await chrome.alarms.clear(alarm.name);
    }
    for (const [name, when] of want) await chrome.alarms.create(name, { when });
  }).catch((err) => console.error('reminder setup failed', err));
  return reminderQueue;
}

function sameDay(a, b) {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

async function interviewReminder(alarmName) {
  const [kind, id] = alarmName.split(':');
  const { applications = [], settings = {} } = await chrome.storage.local.get(['applications', 'settings']);
  if (settings.reminders === false) return;
  const app = applications.find((a) => a.id === id);
  const now = Date.now();
  if (!app || !Number.isFinite(app.interviewAt) || app.interviewAt <= now || isFinal(app.status)) return;

  const time = new Date(app.interviewAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const left = app.interviewAt - now;
  let when;
  if (kind === 'iv-hour' || left < 2 * HOUR_MS) {
    const mins = Math.max(1, Math.round(left / 60000));
    when = mins >= 50 && mins <= 70 ? 'in 1 hour' : mins > 70 ? `in ${Math.round(mins / 60)} hours` : `in ${mins} min`;
  } else if (sameDay(app.interviewAt, now)) when = 'today';
  else if (sameDay(app.interviewAt, now + DAY_MS)) when = 'tomorrow';
  else when = 'on ' + new Date(app.interviewAt).toLocaleDateString([], { weekday: 'long' });

  chrome.notifications.create(`iv:${app.id}:${now}`, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: `Interview ${when}${app.company ? ' · ' + app.company : ''}`,
    message: `${app.role || 'Interview'} at ${time}`,
    priority: 2,
    requireInteraction: kind === 'iv-hour',
  });
}

// ---------- weekly summary ----------

const WEEKLY_MINUTES = 7 * 24 * 60;
const FOLLOW_UP_AFTER = 14 * DAY_MS;

async function weeklySummary() {
  const { applications = [], settings = {} } = await chrome.storage.local.get(['applications', 'settings']);
  if (settings.weeklySummary === false || !applications.length) return;
  const now = Date.now();
  const weekAgo = now - 7 * DAY_MS;
  const applied = applications.filter((a) => a.appliedAt >= weekAgo).length;
  // A reply = any status after Applied that arrived this week (rejections too).
  const replies = applications.filter((a) => (a.history || []).some((h) => h.status !== 'Applied' && h.at >= weekAgo)).length;
  const waiting = applications.filter((a) => a.status === 'Applied' && a.appliedAt < now - FOLLOW_UP_AFTER).length;
  const interviews = applications.filter(
    (a) => Number.isFinite(a.interviewAt) && a.interviewAt > now && a.interviewAt < now + 7 * DAY_MS && !isFinal(a.status)
  ).length;
  if (!applied && !replies && !interviews) return; // nothing happened this week

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const parts = [`${applied} applied`, `${replies} ${replies === 1 ? 'reply' : 'replies'}`];
  if (interviews) parts.push(plural(interviews, 'interview') + ' coming up');
  if (waiting) parts.push(`${waiting} waiting 2+ weeks`);
  chrome.notifications.create(`weekly:${waiting ? 'followup' : 'all'}:${now}`, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: 'Your week',
    message: parts.join(' · '),
  });
}

// ---------- new messages from companies ----------
// messages: the list shown in the tracker's banner. messageState: per site
// { count: unread number last seen, url: the site's messages page, zeros }.
// seenMessages: conversations already shown, so each one notifies once.

let msgQueue = Promise.resolve();
function messagesSeen(pageUrl, count, link, conversations) {
  const run = msgQueue.then(async () => {
    const site = (await getSites()).find((s) => hostInSite(siteOf(pageUrl), s));
    if (!site) return [];
    const data = await chrome.storage.local.get(['messageState', 'messages', 'seenMessages']);
    const messageState = data.messageState || {};
    const seen = data.seenMessages || [];
    let messages = data.messages || [];
    const st = messageState[site.id] || { count: 0 };
    const str = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
    const page = canonicalUrl(pageUrl);
    if (/^https?:\/\//.test(link) && hostInSite(siteOf(link), site)) st.url = canonicalUrl(link);
    const now = Date.now();

    const fresh = [];
    for (const c of Array.isArray(conversations) ? conversations.slice(0, 20) : []) {
      const from = str(c?.from, 80);
      const text = str(c?.text, 200);
      const key = `${site.id}|${norm(from)}|${norm(text)}`;
      if (!from || seen.includes(key)) continue;
      seen.push(key);
      fresh.push({ id: crypto.randomUUID(), siteId: site.id, site: site.name, from, text, url: page, at: now });
    }

    const n = Number.isInteger(count) && count >= 0 ? Math.min(count, 999) : null;
    let countEntry = null;
    if (n > 0) {
      st.zeros = 0;
      if (!fresh.length && n > (st.count || 0)) {
        countEntry = {
          id: crypto.randomUUID(), siteId: site.id, site: site.name, from: '',
          text: `${n} unread message${n === 1 ? '' : 's'}`, url: st.url || page, at: now, isCount: true,
        };
        messages = messages.filter((m) => !(m.siteId === site.id && m.isCount));
      }
      st.count = n;
    } else if (n === 0) {
      // No unread number on two pages in a row: you read them on the site.
      st.zeros = (st.zeros || 0) + 1;
      if (st.zeros >= 2) {
        st.count = 0;
        messages = messages.filter((m) => m.siteId !== site.id);
      }
    }
    // The actual messages replace the "N unread messages" line.
    if (fresh.length) messages = messages.filter((m) => !(m.siteId === site.id && m.isCount));
    messages = [...fresh, ...(countEntry ? [countEntry] : []), ...messages].slice(0, 30);
    messageState[site.id] = st;
    await chrome.storage.local.set({ messageState, messages, seenMessages: seen.slice(-500) });
    return [...fresh.slice(0, 3), ...(countEntry ? [countEntry] : [])];
  });
  msgQueue = run.catch(() => {});
  return run.then((list) => {
    for (const m of list) notifyMessage(m);
    return { ok: true };
  });
}

function notifyMessage(m) {
  chrome.notifications.create('msg-' + m.id, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: m.from ? `${m.from} (${m.site})` : `New message on ${m.site}`,
    message: m.text || 'You have a new message',
    priority: 2,
  });
}

// The number on the extension's icon = messages in the banner.
function showMessageBadge(messages) {
  chrome.action.setBadgeText({ text: messages.length ? String(Math.min(messages.length, 99)) : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.messages) showMessageBadge(changes.messages.newValue || []);
});

function dismissMessages() {
  msgQueue = msgQueue.then(() => chrome.storage.local.set({ messages: [] })).catch(() => {});
  return msgQueue;
}

// Forget messages of sites that are no longer connected.
function removeDisconnectedMessages() {
  msgQueue = msgQueue.then(async () => {
    const sites = await getSites();
    const { messages = [], messageState = {} } = await chrome.storage.local.get(['messages', 'messageState']);
    const ids = new Set(sites.map((s) => s.id));
    for (const id of Object.keys(messageState)) if (!ids.has(id)) delete messageState[id];
    const keep = messages.filter((m) => ids.has(m.siteId));
    await chrome.storage.local.set({ messageState, ...(keep.length !== messages.length ? { messages: keep } : {}) });
  }).catch(() => {});
  return msgQueue;
}

// Every hour: open each site's messages page (or its applications page) in a
// background tab for a few seconds to read the unread number.
const CHECK_MESSAGES_MINUTES = 60;
async function checkMessages() {
  const { messageState = {} } = await chrome.storage.local.get('messageState');
  for (const site of await getSites()) {
    if (site.all || isEmailSite(site)) continue;
    const url = messageState[site.id]?.url || site.trackerUrl || `https://${site.domains[0]}/`;
    await openTrackerTab(site, url, false);
  }
}

// The page finished looking for messages: close it if it is a check tab (not while importing).
async function messagesDone(tabId) {
  if ((await getSession('importTabs', {}))[tabId]) return;
  setTimeout(() => closeSyncTab(tabId), 3000); // let a status read on the same page finish
}

// ---------- status mentions (emails and job pages) ----------
// A sentence like "we regret to inform you" or "you have been shortlisted",
// found in an email (gmail.js) or on a connected job site's page (content.js).
// The status and the application are worked out here again: what a page sends
// is never trusted. seenMentions: hashes of mentions already handled.

const MENTION_TEXT_MAX = { page: 1000, email: 3000 };
const SEEN_MENTIONS_MAX = 1000;

function textHash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + '.' + text.length;
}

// The application a mention is about: an app, null (none) or 'ambiguous'.
function matchMention(item, candidates, site, source) {
  if (source === 'page' && item.url) {
    const onTracker = site.trackerUrl && trackerMatch(item.url) === trackerMatch(site.trackerUrl);
    const key = onTracker ? '' : jobKey(item.url);
    const byKey = key && candidates.find((a) => a.key === key);
    if (byKey) return byKey;
  }
  const found = (findAppsMentioned(`${item.from} ${item.subject} ${item.text}`, candidates) || []).filter((f) => f?.app);
  if (!found.length) return null;
  // Needs a clear winner: a tiny score lead could still be the wrong role.
  const MARGIN = 0.5;
  if (found.length === 1 || found[0].score - found[1].score >= MARGIN) return found[0].app;
  // A near-tie between several roles at the same company: the one still open.
  const top = found.filter((f) => found[0].score - f.score < MARGIN);
  const core = companyCore(top[0].app.company);
  if (core && top.every((f) => companyCore(f.app.company) === core)) {
    const open = top.filter((f) => !isFinal(f.app.status));
    if (open.length === 1) return open[0].app;
  }
  return 'ambiguous';
}

let mentionQueue = Promise.resolve();
function statusMentions(pageUrl, items) {
  const run = mentionQueue.then(async () => {
    const host = siteOf(pageUrl);
    const sites = await getSites();
    // Gmail counts only when Gmail itself is connected.
    const site = sites.find((s) => hostInSite(host, s)) || (host !== 'mail.google.com' && sites.find((s) => s.all));
    if (!site || !Array.isArray(items)) return { changed: [], banners: [] };
    const source = isEmailSite(site) ? 'email' : 'page';
    const str = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
    const linkOk = (u) => /^https?:\/\//.test(u) && (source === 'email' ? siteOf(u) === 'mail.google.com' : site.all || hostInSite(siteOf(u), site));

    const { seenMentions = [] } = await chrome.storage.local.get('seenMentions');
    const seen = new Set(seenMentions);
    const fresh = [];
    for (const raw of items.slice(0, 30)) {
      const text = str(raw?.text, MENTION_TEXT_MAX[source]);
      const status = text ? detectStatusSentence(text) : null;
      if (!STATUSES.includes(status)) continue;
      const it = { text, status, from: str(raw.from, 120), subject: str(raw.subject, 200), url: linkOk(raw.url) ? String(raw.url).slice(0, 500) : '' };
      // An email seen in the list and then opened is still one email.
      const id = textHash(source === 'email' && it.subject ? `${norm(it.from)}|${norm(it.subject)}|${status}` : `${it.url}|${norm(text)}`);
      if (seen.has(id)) continue;
      seen.add(id);
      fresh.push(it);
    }
    if (!fresh.length) return { changed: [], banners: [] };

    const now = Date.now();
    const { changed, unclear } = await updateApps((apps) => {
      // A job site's page only speaks about applications from that site.
      const candidates = source === 'page' && !site.all ? apps.filter((a) => a.site && hostInSite(a.site, site)) : apps;
      const changed = [];
      const unclear = [];
      for (const it of fresh) {
        const app = matchMention(it, candidates, site, source);
        if (!app || app === 'ambiguous') {
          unclear.push(it);
          continue;
        }
        if (!isUpgrade(app.status, it.status)) continue;
        app.status = it.status;
        app.updatedAt = now;
        app.history = app.history || [];
        app.history.push({ status: it.status, at: now, source, ...(it.subject ? { note: it.subject.slice(0, 120) } : {}) });
        if (!changed.includes(app)) changed.push(app);
      }
      return { save: changed.length > 0, changed, unclear };
    });

    // Emails that clearly are an update but name no single application: show
    // them in the banner so you can update the right one by hand.
    const banners = source === 'email'
      ? unclear.map((it) => {
          const snippet = it.subject && it.text.startsWith(it.subject) ? it.text.slice(it.subject.length).trim() : it.text;
          return {
            id: crypto.randomUUID(), siteId: site.id, site: 'Gmail', from: it.from || 'Email',
            text: [it.subject, snippet].filter(Boolean).join(' — ').slice(0, 200), url: it.url, at: now, status: it.status,
          };
        })
      : [];
    if (banners.length) await addMessages(banners);
    await chrome.storage.local.set({ seenMentions: [...seen].slice(-SEEN_MENTIONS_MAX) });
    return { changed, banners };
  });
  mentionQueue = run.catch(() => {});
  return run.then(({ changed, banners }) => {
    for (const app of changed) notify(app);
    return { changed: changed.length, unclear: banners.length };
  });
}

// Adds entries to the messages banner (newest first), through the messages queue.
function addMessages(entries) {
  const run = msgQueue.then(async () => {
    const { messages = [] } = await chrome.storage.local.get('messages');
    await chrome.storage.local.set({ messages: [...entries, ...messages].slice(0, 30) });
  });
  msgQueue = run.catch(() => {});
  return run;
}

// ---------- checking status pages ----------

// Reads a site's "My applications" page without any tab or window: the page
// loads in a hidden frame of the offscreen reader page (reader.html), the
// content script reads it there (every page of the list when importing), then
// the frame is removed. Reader ids look like "r12"; they take the place of tab ids.
const SYNC_TAB_LIFE = 90 * 1000;
const IMPORT_TAB_LIFE = 6 * 60 * 1000;
const MAX_IMPORT_PAGES = 30;
const READER_URL = 'reader.html';

// The reader frame may show a site that forbids being shown in frames
// (X-Frame-Options / frame-ancestors). Only requests with no tab (the hidden
// reader) lose those headers; pages in your tabs are untouched.
async function allowReaderFrames() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [{
      id: 1,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        responseHeaders: [
          { header: 'x-frame-options', operation: 'remove' },
          { header: 'content-security-policy', operation: 'remove' },
        ],
      },
      condition: { tabIds: [chrome.tabs.TAB_ID_NONE], resourceTypes: ['sub_frame'] },
    }],
  });
}

let readerReady = null;
function ensureReader() {
  readerReady = (readerReady || Promise.resolve()).then(async () => {
    await allowReaderFrames();
    const open = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (!open.length) {
      await chrome.offscreen.createDocument({
        url: READER_URL,
        reasons: ['DOM_SCRAPING'],
        justification: 'Reads your applications pages in the background without opening tabs.',
      });
    }
  });
  readerReady = readerReady.catch((err) => console.error('reader setup failed', err));
  return readerReady;
}

async function openTrackerTab(site, url, importing, life = SYNC_TAB_LIFE) {
  const { readerCount = 0 } = await chrome.storage.session.get('readerCount');
  const id = 'r' + (readerCount + 1);
  await chrome.storage.session.set({ readerCount: readerCount + 1 });
  try {
    await ensureReader();
    const res = await chrome.runtime.sendMessage({ target: 'reader', type: 'open', id, url });
    if (!res?.ok) return false;
  } catch {
    return false;
  }
  const syncTabs = await getSession('syncTabs', []);
  syncTabs.push({ id, until: Date.now() + (importing ? IMPORT_TAB_LIFE : life) });
  const importTabs = await getSession('importTabs', {});
  // hops: links followed to find the applications page. found: applications were read.
  if (importing) importTabs[id] = { siteId: site.id, pages: 0, seen: [], hops: 0, visited: [url], found: false, savedLink: false };
  await chrome.storage.session.set({ syncTabs, importTabs });
  chrome.alarms.create('closeSyncTabs', { periodInMinutes: 1 });
  return true;
}

// Reads every page of each site's list (not just the first) in hidden frames.
async function syncAll() {
  const apps = await getApps();
  const pages = (await getSites()).filter(
    (s) => s.trackerUrl && !isEmailSite(s) && apps.some((a) => !isFinal(a.status) && hostInSite(a.site, s))
  );
  let opened = 0;
  for (const site of pages) if (await openTrackerTab(site, site.trackerUrl, true)) opened++;
  if (apps.some((a) => !isFinal(a.status)) && (await checkGmail())) opened++;
  return { opened };
}

// Opens a Gmail search for recent application emails in a background tab.
// gmail.js reads the results, then says gmailDone and the tab closes.
const GMAIL_SEARCH =
  'newer_than:30d (application OR interview OR shortlisted OR unfortunately OR offer OR selected OR assessment OR regret)';
const GMAIL_TAB_LIFE = 30 * 1000;
async function checkGmail() {
  const gmail = (await getSites()).find(isEmailSite);
  if (!gmail || !(await chrome.permissions.contains({ origins: originsFor(gmail) }))) return false;
  await syncContentScripts(); // make sure gmail.js will run there
  const url = 'https://mail.google.com/mail/u/0/#search/' + encodeURIComponent(GMAIL_SEARCH);
  return openTrackerTab(gmail, url, false, GMAIL_TAB_LIFE);
}

// ---------- importing past applications ----------
// importState: { [siteId]: { ok, at, tries, running } }. ok = applications were read once.

let importStateQueue = Promise.resolve();
function updateImportState(siteId, fn) {
  const run = importStateQueue.then(async () => {
    const { importState = {} } = await chrome.storage.local.get('importState');
    importState[siteId] = { ...importState[siteId], ...fn(importState[siteId] || {}) };
    await chrome.storage.local.set({ importState });
  });
  importStateQueue = run.catch(() => {});
  return run;
}

// Brings in the applications you made before installing the extension. With no
// "My applications" link yet, it opens the site's home page and follows the link to it.
async function importSite(siteId) {
  const site = (await getSites()).find((s) => s.id === siteId);
  if (!canImport(site) || isEmailSite(site)) return { started: false };
  await syncContentScripts(); // make sure the page will be read
  const url = site.trackerUrl || `https://${site.domains[0]}/`;
  const started = await openTrackerTab(site, url, true);
  if (started) await updateImportState(site.id, (s) => ({ at: Date.now(), tries: (s.tries || 0) + 1, running: true }));
  return { started };
}

// Deletes every application (hand-added ones stay) and imports all sites again.
// The old list is kept as appsBackup, so notes and interview dates come back.
async function resetAndReimport() {
  let backup = [];
  await updateApps((apps) => {
    backup = apps.slice();
    const keep = apps.filter((a) => a.handAdded);
    apps.length = 0;
    apps.push(...keep);
    return { save: true };
  });
  await chrome.storage.local.set({ appsBackup: backup, importState: {} });
  let started = 0;
  for (const site of await getSites()) {
    if (canImport(site) && !isEmailSite(site) && (await importSite(site.id)).started) started++;
  }
  if (await checkGmail()) started++;
  return { started };
}

// Tries again, at most once a day and 3 times, for sites that were never imported
// (for example because you were not logged in).
const RETRY_AFTER = 24 * 60 * 60 * 1000;
async function autoImport() {
  const { importState = {} } = await chrome.storage.local.get('importState');
  const { settings = {} } = await chrome.storage.local.get('settings');
  if (settings.autoSync === false) return;
  for (const site of await getSites()) {
    const s = importState[site.id] || {};
    if (canImport(site) && !isEmailSite(site) && !s.ok && (s.tries || 0) < 3 && Date.now() - (s.at || 0) > RETRY_AFTER) await importSite(site.id);
  }
}

// An import tab that found nothing on its page asks to follow a link to the applications page.
async function importHop(tabId, url) {
  const importTabs = await getSession('importTabs', {});
  const state = importTabs[tabId];
  const site = state && (await getSites()).find((s) => s.id === state.siteId);
  if (!site || state.found || state.hops >= 3 || state.visited.includes(url) || !hostInSite(siteOf(url), site)) {
    return { continue: false };
  }
  state.hops++;
  state.visited.push(url);
  await chrome.storage.session.set({ importTabs });
  return { continue: true };
}

// A page on a connected site listed your applications: remember it as that
// site's "My applications" page, unless the site already has a working one.
async function foundTracker(tabId, pageUrl) {
  const site = (await getSites()).find((s) => hostInSite(siteOf(pageUrl), s));
  if (!site) return;
  const importTabs = await getSession('importTabs', {});
  const state = importTabs[tabId];
  if (state) {
    if (state.savedLink) return; // later pages of the same list
    state.savedLink = true;
    await chrome.storage.session.set({ importTabs });
  }
  // The saved link led elsewhere (state.hops > 0): replace it.
  if (site.trackerUrl && !(state?.hops > 0)) return;
  let url;
  try {
    url = new URL(pageUrl);
  } catch {
    return;
  }
  url.hash = '';
  for (const p of ['page', 'p', 'start', 'offset', 'pageNo', 'pageNumber']) url.searchParams.delete(p);
  const sites = await getSites();
  await chrome.storage.local.set({ sites: sites.map((s) => (s.id === site.id ? { ...s, trackerUrl: url.href } : s)) });
}

async function importApplications(siteId, items, tabId) {
  const site = (await getSites()).find((s) => s.id === siteId);
  if (!site || !Array.isArray(items)) return { added: 0 };
  const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 150) : '');

  // Notes and interview dates kept from before a "delete all and import again".
  const { appsBackup = [] } = await chrome.storage.local.get('appsBackup');

  const { added = [], changed = [] } = await updateApps((apps) => {
    const added = [];
    const changed = [];
    const used = new Set();
    let touched = 0;
    for (const it of items.slice(0, 500)) {
      const company = text(it.company);
      const role = text(it.role);
      if (!company || !role || isJunkApplication(company, role)) continue;
      const url = /^https?:\/\//.test(it.url) ? it.url : '';
      const key = url ? jobKey(url) : `${site.id}:${norm(company)}|${norm(role)}`;
      // null: the site's words aren't a status we know; nothing changes then.
      const known = STATUSES.includes(it.status) ? it.status : null;
      const siteStatus = text(it.siteStatus).slice(0, 60);
      const now = Date.now();

      // Same job: same link, or same company and role ("Data Insights Intern" =
      // "Data Insights Intern Internship", "Acme Pvt Ltd" = "Acme").
      // Two different job links are two jobs, even with the same name; and one
      // saved application matches one row of the list at most.
      const linked = (a) => Boolean(url && a.url && /^https?:/.test(a.url) && a.url !== site.trackerUrl && a.key !== key);
      const existing =
        apps.find((a) => a.key === key && !used.has(a.id)) ||
        apps.find((a) => !used.has(a.id) && !linked(a) && sameApplication(a, company, role));
      if (existing) used.add(existing.id);
      if (existing) {
        if (known && isUpgrade(existing.status, known)) {
          existing.status = known;
          existing.updatedAt = now;
          existing.history.push({ status: known, at: now, source: 'page', note: siteStatus || undefined });
          changed.push(existing);
        }
        if (siteStatus) existing.siteStatus = siteStatus;
        // The judge (content.js) read this row differently: worth a look.
        if (it.unsure) existing.unsure = true;
        else delete existing.unsure;
        existing.checkedAt = now;
        touched++;
        continue;
      }
      const status = known || 'Applied';
      const appliedAt = Number.isFinite(it.appliedAt) && it.appliedAt > 0 && it.appliedAt <= now ? it.appliedAt : now;
      const host = siteOf(url);
      const app = {
        id: crypto.randomUUID(),
        key,
        company,
        role,
        site: hostInSite(host, site) ? host : site.domains[0],
        url: url ? canonicalUrl(url) : site.trackerUrl,
        status,
        appliedAt,
        updatedAt: now,
        history: [{ status, at: now }],
        imported: true,
        checkedAt: now,
      };
      if (siteStatus) app.siteStatus = siteStatus;
      if (it.unsure) app.unsure = true;
      const old = appsBackup.find((a) => a.key === key) || appsBackup.find((a) => !linked(a) && sameApplication(a, company, role));
      if (old) {
        for (const f of ['notes', 'interviewAt']) if (old[f]) app[f] = old[f];
        if (old.appliedAt && old.appliedAt < appliedAt) app.appliedAt = old.appliedAt;
      }
      apps.push(app);
      added.push(app);
    }
    return { save: added.length + changed.length + touched > 0, added, changed };
  });
  for (const app of changed) notify(app);

  // Remember that this site's applications were read, so it is not imported again.
  if (items.some((it) => text(it.company) && text(it.role))) {
    await updateImportState(site.id, () => ({ ok: true }));
    const importTabs = await getSession('importTabs', {});
    if (tabId != null && importTabs[tabId] && !importTabs[tabId].found) {
      importTabs[tabId].found = true;
      await chrome.storage.session.set({ importTabs });
    }
  }
  return { added: added.length };
}

// Lets an import tab go to the next page, unless it is looping on the same one.
async function importNextPage(tabId, signature) {
  const importTabs = await getSession('importTabs', {});
  const state = importTabs[tabId];
  if (!state || state.pages >= MAX_IMPORT_PAGES || state.seen.includes(signature)) return { continue: false };
  state.pages++;
  state.seen.push(signature);
  await chrome.storage.session.set({ importTabs });
  return { continue: true };
}

async function closeSyncTab(tabId) {
  const syncTabs = await getSession('syncTabs', []);
  if (!syncTabs.some((t) => t.id === tabId)) return;
  const importTabs = await getSession('importTabs', {});
  const siteId = importTabs[tabId]?.siteId;
  delete importTabs[tabId];
  const left = syncTabs.filter((t) => t.id !== tabId);
  await chrome.storage.session.set({ syncTabs: left, importTabs });
  if (typeof tabId === 'string') {
    await chrome.runtime.sendMessage({ target: 'reader', type: 'close', id: tabId }).catch(() => {});
    if (!left.some((t) => typeof t.id === 'string')) await chrome.offscreen.closeDocument().catch(() => {});
  } else {
    chrome.tabs.remove(tabId).catch(() => {}); // a tab from an older version
  }
  if (siteId) await updateImportState(siteId, () => ({ running: false }));
}

async function ensureAlarm() {
  if (!(await chrome.alarms.get('autoSync'))) {
    chrome.alarms.create('autoSync', { periodInMinutes: SYNC_EVERY_MINUTES, delayInMinutes: 5 });
  }
  if (!(await chrome.alarms.get('checkMessages'))) {
    chrome.alarms.create('checkMessages', { periodInMinutes: CHECK_MESSAGES_MINUTES, delayInMinutes: 2 });
  }
  if (!(await chrome.alarms.get('weeklySummary'))) {
    chrome.alarms.create('weeklySummary', { periodInMinutes: WEEKLY_MINUTES, delayInMinutes: WEEKLY_MINUTES });
  }
  syncReminders();
  const { messages = [] } = await chrome.storage.local.get('messages');
  showMessageBadge(messages);
}
chrome.runtime.onInstalled.addListener(async ({ reason, previousVersion }) => {
  ensureAlarm();
  await syncContentScripts();
  await removeDisconnectedApps();
  await removeJunkApps();
  // First install: go straight to picking sites.
  if (reason === 'install') chrome.tabs.create({ url: DASHBOARD_URL + '?view=sites' });
  else if (reason === 'update' && /^1\.[0-5]\./.test(previousVersion || '')) {
    // 1.6.0 reads lists much better: start over once from what the sites show.
    setTimeout(() => resetAndReimport(), 5000);
  } else {
    // New version: give sites that never imported fresh tries, as the reader may now work.
    const { importState = {} } = await chrome.storage.local.get('importState');
    for (const s of Object.values(importState)) if (!s.ok) Object.assign(s, { tries: 0, at: 0, running: false });
    await chrome.storage.local.set({ importState });
    autoImport();
    // The status reader may have improved: read the status pages again now.
    const { settings = {} } = await chrome.storage.local.get('settings');
    if (settings.autoSync !== false) setTimeout(() => syncAll(), 20000);
  }
});
chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  removeDisconnectedApps();
  removeJunkApps();
  autoImport();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (/^iv-(day|hour):/.test(alarm.name)) return interviewReminder(alarm.name);
  if (alarm.name === 'weeklySummary') return weeklySummary();
  if (alarm.name === 'autoSync') {
    const { settings = {} } = await chrome.storage.local.get('settings');
    if (settings.autoSync !== false) {
      syncAll();
      autoImport();
    }
  }
  if (alarm.name === 'checkMessages') {
    const { settings = {} } = await chrome.storage.local.get('settings');
    if (settings.autoSync !== false) checkMessages();
  }
  if (alarm.name === 'closeSyncTabs') {
    // Close tabs that ran out of time (not logged in, page didn't load, ...).
    const syncTabs = await getSession('syncTabs', []);
    for (const t of syncTabs) if (Date.now() > t.until) await closeSyncTab(t.id);
    if (!(await getSession('syncTabs', [])).length) chrome.alarms.clear('closeSyncTabs');
  }
});

// ---------- messages ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // A hidden reader frame has no tab; it says which reader it is.
  const readerId = !sender.tab && /^https?:/.test(sender.url || '') && /^r\d+$/.test(msg?.readerId || '') ? msg.readerId : null;
  const tabId = sender.tab?.id ?? readerId ?? undefined;
  const fromExtensionPage = sender.url?.startsWith(chrome.runtime.getURL(''));
  if (msg?.target === 'reader') return false; // for reader.js

  const handlers = {
    saveApplication: () => !readerId && saveApplication(msg.job, fromExtensionPage ? null : tabId, fromExtensionPage),
    pendingJob: () => sender.tab?.id != null && setPending(sender.tab.id, msg.job),
    getApplications: async () => {
      const site = (await getSites()).find((s) => s.id === msg.siteId);
      if (!site) return [];
      return (await getApps()).filter((a) => !isFinal(a.status) && hostInSite(a.site, site));
    },
    statusUpdates: () => applyStatusUpdates(msg.updates || []),
    importApplications: () => importApplications(msg.siteId, msg.items, tabId),
    trackerMode: async () => {
      const state = tabId != null && (await getSession('importTabs', {}))[tabId];
      return state ? { importing: true, hops: state.hops, found: state.found, visited: state.visited } : { importing: false };
    },
    importPage: () => (tabId != null ? importNextPage(tabId, String(msg.signature || '')) : { continue: false }),
    importHop: () => (tabId != null ? importHop(tabId, String(msg.url || '')) : { continue: false }),
    foundTracker: () => sender.url && foundTracker(tabId, sender.url),
    trackerDone: () => tabId != null && closeSyncTab(tabId),
    messagesSeen: () => sender.url && messagesSeen(sender.url, msg.count, String(msg.link || ''), msg.conversations),
    messagesDone: () => tabId != null && messagesDone(tabId),
    statusMentions: () => (tabId != null && sender.url ? statusMentions(sender.url, msg.items) : { changed: 0 }),
    gmailDone: () => tabId != null && messagesDone(tabId),
  };
  // Only the extension's own pages may edit or delete.
  if (fromExtensionPage) {
    Object.assign(handlers, {
      syncNow: () => syncAll(),
      importSite: () => importSite(msg.siteId),
      addApplication: () => addApplication(msg.fields),
      updateApplication: () => updateApplication(msg.id, msg.changes || {}),
      deleteApplication: () => deleteApplication(msg.id),
      deleteSiteApplications: () => deleteSiteApplications(msg.siteId),
      resetAndReimport: () => resetAndReimport(),
      dismissMessages: () => dismissMessages(),
      checkMessagesNow: () => checkMessages(),
      checkGmailNow: async () => ({ opened: (await checkGmail()) ? 1 : 0 }),
    });
  }

  const handler = handlers[msg?.type];
  if (!handler) return false;
  Promise.resolve()
    .then(handler)
    .then(sendResponse, (err) => sendResponse({ error: String(err) }));
  return true;
});
