const msg = document.getElementById('msg');
const DASHBOARD = chrome.runtime.getURL('dashboard.html');
const FOLLOW_UP_DAYS = 14;

function el(tag, props = {}, children = []) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function openTracker(params = '') {
  chrome.tabs.create({ url: DASHBOARD + params });
  window.close();
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function showCounts() {
  const { applications = [] } = await chrome.storage.local.get('applications');
  const now = Date.now();
  const counts = document.getElementById('counts');
  counts.replaceChildren(
    ...[
      ['Applications', applications.length],
      ['Got a reply', applications.filter((a) => a.status !== 'Applied').length],
      ['Interviews', applications.filter((a) => a.status === 'Interview' || a.interviewAt).length],
    ].map(([label, n]) => el('div', { className: 'count' }, [el('b', { textContent: n }), el('span', { textContent: label })]))
  );

  const next = applications.filter((a) => a.interviewAt > now).sort((a, b) => a.interviewAt - b.interviewAt)[0];
  const nextBtn = document.getElementById('next');
  nextBtn.hidden = !next;
  if (next) {
    const when = new Date(next.interviewAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    nextBtn.replaceChildren(el('small', { textContent: 'Next interview' }), el('b', { textContent: next.company || next.role || 'Interview' }), el('span', { textContent: when }));
    nextBtn.onclick = () => openTracker('?app=' + encodeURIComponent(next.id));
  }

  const follow = applications.filter((a) => a.status === 'Applied' && a.appliedAt > 0 && now - a.appliedAt >= FOLLOW_UP_DAYS * 864e5).length;
  const followBtn = document.getElementById('follow');
  followBtn.hidden = !follow;
  if (follow) {
    followBtn.replaceChildren(
      el('small', { textContent: 'Needs follow-up' }),
      el('b', { textContent: `${follow} application${follow === 1 ? '' : 's'}` }),
      el('span', { textContent: `No reply after ${FOLLOW_UP_DAYS}+ days` })
    );
    followBtn.onclick = () => openTracker('?filter=followup');
  }
}

async function showSite() {
  const tab = await activeTab();
  const host = /^https?:/.test(tab?.url || '') ? siteOf(tab.url) : '';
  const line = document.getElementById('siteLine');
  if (!host) {
    line.textContent = 'Open a job page to save it';
    return;
  }
  const { sites = [] } = await chrome.storage.local.get('sites');
  const site = connectedSiteFor(sites, host);
  if (site) {
    line.textContent = `✓ ${site.name} is connected`;
    line.classList.add('connected');
  } else {
    line.textContent = sites.some((s) => s.all) ? `${host} · covered by "All other websites"` : `${host} is not connected`;
    const btn = document.getElementById('connect');
    btn.hidden = false;
    btn.addEventListener('click', () => openTracker(`?view=sites&q=${encodeURIComponent(host)}`));
  }
}

// Reads the job from the page. Works on any site, connected or not.
async function readJob(tabId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: 'extractJob' });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['common.js', 'content.js'] });
    return chrome.tabs.sendMessage(tabId, { type: 'extractJob' });
  }
}

document.getElementById('save').addEventListener('click', async () => {
  const tab = await activeTab();
  msg.className = '';
  let job;
  try {
    job = await readJob(tab.id);
  } catch {
    msg.textContent = "Can't read this page. Open a job page and try again.";
    msg.className = 'bad';
    return;
  }
  const res = await chrome.runtime.sendMessage({ type: 'saveApplication', job: { ...job, confident: true } });
  if (res?.saved) {
    msg.textContent = `Saved: ${res.app.company || 'Job'} – ${res.app.role || ''}`;
    msg.className = 'good';
  } else if (res?.app) {
    msg.textContent = 'Already saved.';
  } else {
    msg.textContent = 'No job found on this page.';
    msg.className = 'bad';
  }
  showCounts();
});

document.getElementById('open').addEventListener('click', () => openTracker());

showCounts();
showSite();
