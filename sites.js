// The "Sites" page: search for a job site and connect it.

let sites = [];
let siteQuery = '';
let importState = {}; // per site: { ok, at, tries, running }

const siteList = document.getElementById('siteList');
const siteInfo = document.getElementById('siteInfo');
const siteSearch = document.getElementById('siteSearch');

async function saveSites(next) {
  sites = next;
  await chrome.storage.local.set({ sites });
}

// Only what needs storing: the catalog entry plus your own status page link.
function storable(site) {
  const { id, name, domains, trackerUrl = '', all = false } = site;
  return { id, name, domains, trackerUrl, all, ...(isMailSite(site) ? { email: true } : {}) };
}

// Gmail: read for status emails, never for applications.
function isMailSite(site) {
  return Boolean(site && (site.email || SITE_CATALOG.find((c) => c.id === site.id)?.email));
}

async function checkMail(site) {
  const { opened } = (await send({ type: 'checkGmailNow' })) || {};
  siteInfo.textContent = opened
    ? `Checking your recent ${site.name.replace(/\s*\(.*\)$/, '')} emails for status updates in a background tab. It closes by itself.`
    : 'Could not open Gmail. Make sure Chrome is allowed to read mail.google.com.';
}

async function connect(site) {
  // Ask Chrome first, while the click still counts as yours.
  const granted = await chrome.permissions.request({ origins: originsFor(site) }).catch(() => false);
  if (!granted) {
    siteInfo.textContent = `Chrome access was not allowed, so ${site.name} was not connected.`;
    return;
  }
  const { sites: current = [] } = await chrome.storage.local.get('sites');
  const next = current.filter((s) => s.id !== site.id).concat(storable(site));
  await saveSites(next);
  siteQuery = '';
  siteSearch.value = '';
  siteInfo.textContent = `${site.name} connected. Reload any ${site.name} tabs that are already open.`;
  renderSites();
  if (isMailSite(site)) checkMail(site);
  else if (canImport(site)) startImport(site);
}

async function startImport(site) {
  const { started } = await send({ type: 'importSite', siteId: site.id });
  siteInfo.textContent = started
    ? `Importing your past ${site.name} applications in a background tab. It closes by itself when done. Make sure you are logged in to ${site.name}.`
    : `Could not open ${site.name}. Try "Import past applications" again.`;
  if (started) importState[site.id] = { ...importState[site.id], running: true };
  renderSites();
}

async function disconnect(site) {
  const { applications = [] } = await chrome.storage.local.get('applications');
  const count = applications.filter((a) => appBelongsTo(a, site, sites)).length;
  if (count && !confirm(`Disconnect ${site.name}? This also deletes its ${count} application${count === 1 ? '' : 's'} from the tracker.`)) return;
  // Delete first: it needs to know which sites are still connected.
  const { deleted = 0 } = (await send({ type: 'deleteSiteApplications', siteId: site.id })) || {};
  const remaining = sites.filter((s) => s.id !== site.id);
  await saveSites(remaining);
  // Give back the Chrome access that no other connected site needs.
  if (!remaining.some((s) => s.all)) {
    const needed = new Set(remaining.flatMap(originsFor));
    const drop = originsFor(site).filter((o) => !needed.has(o));
    if (drop.length) await chrome.permissions.remove({ origins: drop }).catch(() => {});
  }
  siteInfo.textContent = deleted ? `${site.name} disconnected and its ${deleted} application${deleted === 1 ? '' : 's'} deleted.` : `${site.name} disconnected.`;
  renderSites();
}

async function setTrackerUrl(site, input) {
  const value = input.value.trim();
  if (value) {
    const parsed = parseSiteInput(value);
    if (!parsed || !site.domains.some((d) => parsed.domain === d || parsed.domain.endsWith('.' + d))) {
      siteInfo.textContent = `That link is not on ${site.domains.join(' / ')}.`;
      input.value = site.trackerUrl || '';
      return;
    }
  }
  await saveSites(sites.map((s) => (s.id === site.id ? { ...s, trackerUrl: value } : s)));
  siteInfo.textContent = value ? `Status page saved for ${site.name}.` : `Status page removed for ${site.name}.`;
  if (value) startImport({ ...site, trackerUrl: value });
}

function siteRow(site, connected) {
  const tags = [];
  const mail = isMailSite(site);
  if (mail) tags.push(el('span', { className: 'tag good', textContent: 'Reads status emails — only on this computer' }));
  else if (site.all) tags.push(el('span', { className: 'tag', textContent: 'Saves applications on any company career page' }));
  else if (site.trackerUrl) tags.push(el('span', { className: 'tag good', textContent: 'Status updates' }));
  else tags.push(el('span', { className: 'tag', textContent: 'Saves applications' }));
  if (connected && canImport(site) && !mail) {
    const st = importState[site.id] || {};
    if (st.running) tags.push(el('span', { className: 'tag busy', textContent: 'Importing…' }));
    else if (st.ok) tags.push(el('span', { className: 'tag good', textContent: 'Past applications imported' }));
    else if (st.at) {
      tags.push(el('span', {
        className: 'tag bad',
        textContent: `Nothing imported yet: log in to ${site.name}, then click Import, or just open your applications page there`,
      }));
    }
  }

  const logo = site.all
    ? el('span', { className: 'avatar site-logo av-all', 'aria-hidden': 'true' }, [icon('globe', 18)])
    : avatar(site.name, 'site-logo');

  const main = el('div', { className: 'site-main' }, [
    el('div', { className: 'site-name' }, [
      el('b', { textContent: site.name }),
      el('span', {
        className: 'muted',
        textContent: mail ? 'Updates statuses from any website’s emails' : site.all ? 'every website' : site.domains.join(', '),
      }),
    ]),
    el('div', { className: 'site-tags' }, tags),
  ]);

  const actions = el('div', { className: 'site-actions' });
  if (connected) {
    const state = el('span', { className: 'connected' }, [icon('check', 14), 'Connected']);
    const off = el('button', { className: 'btn ghost', type: 'button', textContent: 'Disconnect' });
    off.addEventListener('click', () => disconnect(site));
    actions.append(state);
    if (mail) {
      const check = el('button', { className: 'btn', type: 'button', textContent: 'Check emails now' });
      check.addEventListener('click', () => checkMail(site));
      actions.append(check);
    } else if (canImport(site)) {
      const imp = el('button', { className: 'btn', type: 'button', textContent: 'Import past applications' });
      imp.addEventListener('click', () => startImport(site));
      actions.append(imp);
    }
    actions.append(off);
    // Chrome access can be taken away in Chrome's settings; offer to ask again.
    chrome.permissions.contains({ origins: originsFor(site) }).then((ok) => {
      if (ok) return;
      state.replaceChildren('Needs access');
      state.className = 'warn';
      const allow = el('button', { className: 'btn primary', type: 'button', textContent: 'Allow access' });
      allow.addEventListener('click', () => connect(site));
      actions.prepend(allow);
    });
  } else {
    const on = el('button', { className: 'btn primary', type: 'button', textContent: 'Connect' });
    on.addEventListener('click', () => connect(site));
    actions.append(on);
  }

  const row = el('div', { className: 'site card' + (connected ? ' is-connected' : '') }, [logo, main, actions]);

  if (connected && !site.all && !mail) {
    const tracker = el('input', {
      className: 'tracker input',
      value: site.trackerUrl || '',
      placeholder: 'Found automatically. Paste your "My applications" link only if import fails',
    });
    tracker.addEventListener('change', () => setTrackerUrl(site, tracker));
    row.append(el('label', { className: 'tracker-field' }, [el('span', { textContent: 'My applications page' }), tracker]));
  }
  return row;
}

function renderSites() {
  document.getElementById('siteCount').textContent = sites.length || '';
  const q = norm(siteQuery);
  const typed = parseSiteInput(siteQuery);
  const matchesTyped = (s) => typed && hostInSite(typed.domain, s);

  const connectedIds = new Set(sites.map((s) => s.id));
  let items = [
    ...sites.map((site) => ({ site, connected: true })),
    ...SITE_CATALOG.filter((s) => !connectedIds.has(s.id)).map((site) => ({ site, connected: false })),
  ];
  if (q) {
    items = items.filter(({ site }) => norm(`${site.name} ${site.domains.join(' ')}`).includes(q) || matchesTyped(site));
  }

  // A pasted "My applications" link fills in the status page.
  if (typed?.url) {
    items = items.map((it) => (!it.connected && !it.site.trackerUrl && matchesTyped(it.site) ? { ...it, site: { ...it.site, trackerUrl: typed.url } } : it));
  }

  // Any website that is not in the list can be connected too.
  if (typed && !items.some(({ site }) => matchesTyped(site))) {
    const custom = { id: 'custom:' + typed.domain, name: typed.domain, domains: [typed.domain], trackerUrl: typed.url };
    items.push({ site: custom, connected: false });
  }

  if (!items.length) {
    siteList.replaceChildren(el('div', { className: 'empty' }, [
      el('b', { textContent: 'No site found' }),
      el('p', { textContent: 'Type its address, like example.com, to connect it.' }),
    ]));
    return;
  }
  const on = items.filter((it) => it.connected);
  // Gmail first: it updates statuses from every website.
  const off = items.filter((it) => !it.connected).sort((a, b) => isMailSite(b.site) - isMailSite(a.site));
  const section = (title, group) => (group.length
    ? [el('h3', { className: 'site-section', textContent: `${title} · ${group.length}` }), ...group.map(({ site, connected }) => siteRow(site, connected))]
    : []);
  siteList.replaceChildren(...section('Connected', on), ...section(on.length ? 'More sites' : 'Sites you can connect', off));
}

siteSearch.addEventListener('input', () => {
  siteQuery = siteSearch.value;
  renderSites();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(changes.sites || changes.importState)) return;
  if (changes.sites) sites = changes.sites.newValue || [];
  if (changes.importState) importState = changes.importState.newValue || {};
  if (!document.activeElement?.classList.contains('tracker')) renderSites();
});

// ---------- switching between Applications and Sites ----------

function showView(view) {
  const onSites = view === 'sites';
  document.getElementById('appsView').hidden = onSites;
  document.getElementById('sitesView').hidden = !onSites;
  for (const [id, active] of [['tabApps', !onSites], ['tabSites', onSites]]) {
    const tab = document.getElementById(id);
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-current', active ? 'page' : 'false');
  }
  history.replaceState(null, '', onSites ? '?view=sites' : location.pathname);
  if (onSites) siteSearch.focus();
}

document.getElementById('tabApps').addEventListener('click', () => showView('apps'));
document.getElementById('tabSites').addEventListener('click', () => showView('sites'));

const siteParams = new URLSearchParams(location.search); // read now: the URL is tidied once a view is shown
document.getElementById('siteSearchIcon').append(icon('search', 15));

(async () => {
  ({ sites = [], importState = {} } = await chrome.storage.local.get(['sites', 'importState']));
  const params = siteParams;
  if (params.get('q')) {
    siteQuery = params.get('q');
    siteSearch.value = siteQuery;
  }
  renderSites();
  const wantsApps = params.has('app') || params.has('filter');
  showView(params.get('view') === 'sites' || (!sites.length && !wantsApps) ? 'sites' : 'apps');
})();
