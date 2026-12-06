// Runs on every page. It does two things:
// 1. When you submit a job application, it saves the job.
// 2. On a site's "My applications" page, it reads the status of your saved jobs.

(() => {
  // Email sites are read by gmail.js, never by this script.
  if (location.hostname === 'mail.google.com') return;
  if (window.__internshipTrackerLoaded) return;
  window.__internshipTrackerLoaded = true;

  // Buttons that only start an application: remember the job, don't save yet.
  const START_RE = /^(easy apply|apply on company (website|site)|i'?m interested|start (your )?application)$/i;
  // Buttons that send an application: save the job.
  const SUBMIT_RE = /^(submit( your| my)? application|submit|send application|apply|apply now|apply for this (job|position|internship|role)|confirm( and)? apply|complete( your)? application|finish( application)?)$/i;
  const JOB_URL_RE = /job|career|intern|apply|vacanc|opening|position|recruit|hiring|talent/i;

  // ---------- messaging ----------

  // Hidden reader frame (see reader.js): acts like the top page, never saves jobs.
  const READER_ID = readerFrameId();
  const TOP = window.top === window || Boolean(READER_ID);

  function send(msg) {
    try {
      return chrome.runtime.sendMessage(READER_ID ? { ...msg, readerId: READER_ID } : msg).catch(() => null);
    } catch {
      return Promise.resolve(null); // extension was reloaded; this page has an old copy
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'extractJob' && window.top === window) {
      sendResponse(extractJob());
    }
  });

  // ---------- reading the job from the page ----------

  function findJobPosting(node) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const n of node) {
        const found = findJobPosting(n);
        if (found) return found;
      }
      return null;
    }
    const type = node['@type'];
    if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'))) return node;
    return findJobPosting(node['@graph']);
  }

  function getJsonLdJob() {
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const found = findJobPosting(JSON.parse(s.textContent));
        if (found) return found;
      } catch {
        // bad JSON on the page; skip it
      }
    }
    return null;
  }

  function clean(text) {
    return (text || '').split('\n').map((s) => s.trim()).find(Boolean)?.slice(0, 120) || '';
  }

  function pick(selectors) {
    for (const sel of selectors) {
      const text = clean(document.querySelector(sel)?.innerText);
      if (text) return text;
    }
    return '';
  }

  function meta(name) {
    return clean(document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.content);
  }

  function extractJob() {
    const host = location.hostname;
    const ld = getJsonLdJob();
    const org = ld?.hiringOrganization;
    let role = clean(ld?.title);
    let company = clean(typeof org === 'string' ? org : org?.name);

    if (host.endsWith('linkedin.com')) {
      role ||= pick(['.job-details-jobs-unified-top-card__job-title', '.jobs-unified-top-card__job-title', '.top-card-layout__title']);
      company ||= pick(['.job-details-jobs-unified-top-card__company-name', '.jobs-unified-top-card__company-name', '.topcard__org-name-link']);
    } else if (host.endsWith('internshala.com')) {
      role ||= pick(['.individual_internship_header .profile', '.profile_on_detail_page', '.heading_4_5.profile', '.profile']);
      company ||= pick(['.individual_internship_header .company_name', '.company_name a', '.company_name', '.link_display_like_text']);
    } else if (host.includes('indeed.')) {
      role ||= pick(['[data-testid="jobsearch-JobInfoHeader-title"]', '.jobsearch-JobInfoHeader-title']);
      company ||= pick(['[data-testid="inlineHeader-companyName"]', '[data-company-name="true"]']);
    }

    const confident = Boolean(role && company);
    role ||= meta('og:title') || pick(['h1']) || clean(document.title.split(/\s[|–-]\s/)[0]);
    company ||= companyFromUrl(location.href) || meta('og:site_name');

    return { company, role, url: location.href, confident };
  }

  // ---------- saving when you apply ----------

  function looksLikeJobPage() {
    return JOB_URL_RE.test(location.hostname + location.pathname) || Boolean(getJsonLdJob());
  }

  function buttonText(el) {
    return (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  }

  let lastSave = 0;
  async function saveJob() {
    if (Date.now() - lastSave < 3000) return;
    lastSave = Date.now();
    const res = await send({ type: 'saveApplication', job: extractJob() });
    if (res?.saved) toast(`Saved to tracker: ${res.app.company || res.app.role}`);
  }

  document.addEventListener(
    'click',
    (e) => {
      if (READER_ID) return; // the reader's own clicks (Next page) are not applications
      const btn = e.target.closest?.('button, a, input[type="submit"], input[type="button"], [role="button"]');
      if (!btn) return;
      const text = buttonText(btn);
      if (!text || text.length > 40 || !looksLikeJobPage()) return;
      if (SUBMIT_RE.test(text)) saveJob();
      else if (START_RE.test(text)) send({ type: 'pendingJob', job: extractJob() });
    },
    true
  );

  // Application forms usually ask for a resume, so a submitted form with a file field counts.
  document.addEventListener(
    'submit',
    (e) => {
      if (!READER_ID && e.target.querySelector?.('input[type="file"]') && looksLikeJobPage()) saveJob();
    },
    true
  );

  function toast(text) {
    const el = document.createElement('div');
    el.textContent = text;
    Object.assign(el.style, {
      position: 'fixed',
      zIndex: '2147483647',
      bottom: '20px',
      right: '20px',
      background: '#111827',
      color: '#fff',
      padding: '10px 14px',
      borderRadius: '8px',
      font: '14px system-ui, sans-serif',
      boxShadow: '0 4px 12px rgba(0,0,0,.3)',
    });
    document.documentElement.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  // ---------- reading statuses on "My applications" pages ----------

  // ---------- reading a status from a row or card ----------
  // Status words can be in the text, in a badge, in a tooltip or label, or only in
  // a class name ("status_not_selected", "badge--shortlisted", "isRejected").

  const STATUS_ATTRS = ['title', 'aria-label', 'data-status', 'data-state', 'data-original-title', 'data-bs-original-title', 'data-tooltip', 'data-tip', 'data-title', 'alt'];
  const BADGE_CLASS_RE = /status|badge|\btag|tag[-_]|pill|label|chip|state|stage/i;
  // Class words that describe the look of a button or tab, not your application.
  const UI_STATE_WORDS = new Set(['selected', 'active', 'current', 'checked', 'focus', 'focused', 'hover', 'disabled', 'enabled', 'expanded', 'collapsed', 'open', 'opened', 'closed', 'show', 'shown', 'hidden', 'visible', 'new', 'read', 'unread', 'seen', 'viewed', 'primary', 'secondary', 'success', 'danger', 'warning', 'info', 'light', 'dark', 'muted', 'applied']);
  const STEP_MARK_WORDS = /\b(active|current|completed|done|checked|is current)\b/;

  function classWords(el) {
    const cls = el.getAttribute('class') || '';
    return cls.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  }

  // A status written only in class names. "applied" there counts only as a last resort.
  function statusFromClasses(words) {
    if (!words.length) return null;
    const meaningful = words.some((w) => /^(status|stage|application|applicant|candidate)$/.test(w));
    const kept = meaningful ? words : words.filter((w) => !UI_STATE_WORDS.has(w));
    const status = detectStatus(kept.join(' '));
    if (status) return status;
    return words.includes('applied') && meaningful ? 'Applied' : null;
  }

  // The most advanced status in a list; Rejected wins a tie with Offer.
  function bestStatus(list) {
    let best = null;
    for (const s of list) {
      if (!best || STATUS_RANK[s] > STATUS_RANK[best] || (s === 'Rejected' && best === 'Offer')) best = s;
    }
    return best;
  }

  // Visible-ish text with spaces between elements, so words don't run together.
  function textOf(root) {
    const parts = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(n.parentElement?.tagName || '') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let n;
    while ((n = walker.nextNode())) parts.push(n.data);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  // The status of the application shown in this row or card, or null.
  // skip: texts to ignore (the company and role, which may contain status words).
  // allBadge: every element counts as a status badge (e.g. the "Status" column).
  function statusOfElement(root, skip = [], allBadge = false) {
    const strong = []; // from badges, labels and status classes
    const weak = []; // from tooltips of other elements
    let classApplied = false;
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|svg)$/i.test(el.tagName)) continue;
      const words = classWords(el);
      const badge = allBadge || el.getAttribute('role') === 'status' || el.hasAttribute('data-status') || BADGE_CLASS_RE.test(words.join(' '));
      const marked = el.hasAttribute('aria-current') || STEP_MARK_WORDS.test(words.join(' '));
      for (const name of STATUS_ATTRS) {
        const v = el.getAttribute(name);
        if (!v || v.length > 60) continue;
        const s = detectStatus(v);
        if (s) (badge ? strong : weak).push({ s, marked });
      }
      if (!badge) continue;
      if (el !== root || allBadge) {
        const t = norm(el.textContent);
        if (t && t.length <= 40) {
          const s = detectStatus(t);
          if (s) strong.push({ s, marked });
        }
      }
      const c = statusFromClasses(words);
      if (c === 'Applied') classApplied = true;
      else if (c) strong.push({ s: c, marked });
    }
    // Three or more different stages named in small pieces of text: a progress bar
    // listing every step. Only the highlighted steps (active / completed) count.
    const steps = [];
    for (const el of root.querySelectorAll('*')) {
      if (el.children.length) continue;
      const t = norm(el.textContent);
      const s = t && t.length <= 40 ? detectStatus(t) : null;
      if (!s) continue;
      const box = el.closest('li, [class*="step" i]') || el;
      const mark = (e) => e && (e.hasAttribute('aria-current') || STEP_MARK_WORDS.test(classWords(e).join(' ')));
      steps.push({ s, marked: mark(el) || mark(el.parentElement) || mark(box) });
    }
    if (new Set(steps.map((x) => x.s)).size >= 3 || new Set(strong.map((x) => x.s)).size >= 3) {
      const marked = [...strong, ...steps].filter((x) => x.marked).map((x) => x.s);
      return marked.length ? bestStatus(marked) : null;
    }
    if (strong.length) return bestStatus(strong.map((x) => x.s));
    let text = norm(textOf(root));
    for (const s of skip) if (s) text = text.replace(norm(s), ' ');
    const all = [detectStatus(text), ...weak.map((x) => x.s)].filter(Boolean);
    if (all.length) return bestStatus(all);
    return classApplied ? 'Applied' : null;
  }

  // Finds each saved job's card on the page and reads the status written in it.
  function matchStatuses(apps) {
    const blocks = [];
    for (const el of document.querySelectorAll('li, tr, article, [role="listitem"], [role="row"], div')) {
      const text = norm(el.textContent);
      if (text.length > 15 && text.length < 700) blocks.push({ el, text });
    }
    blocks.sort((a, b) => a.text.length - b.text.length); // smallest card first

    const companies = apps.map((a) => norm(a.company)).filter((c) => c.length > 1);
    const updates = [];

    for (const app of apps) {
      const company = norm(app.company);
      const role = norm(app.role);
      if (company.length < 2) continue;
      const others = companies.filter((c) => c !== company);
      const sameCompany = companies.filter((c) => c === company).length;

      // Other roles at the same company: a block holding one of them spans two cards.
      const sameCoRoles = apps
        .filter((a) => a.id !== app.id && norm(a.company) === company && norm(a.role) && norm(a.role) !== role)
        .map((a) => norm(a.role));

      // From the smallest block up to the whole card. "Applied" (often just
      // "Applied on 4 Dec") is not final: keep growing, the real status may sit
      // further along the row ("Not Selected").
      const tryFind = (needRole) => {
        let found = null;
        for (const { el, text } of blocks) {
          if (!text.includes(company) || (needRole && !text.includes(role))) continue;
          if (others.some((o) => text.includes(o))) continue; // this block spans another job's card
          if (sameCoRoles.some((r) => !role.includes(r) && text.includes(r))) continue;
          const status = statusOfElement(el, [app.company, app.role]);
          if (status && status !== 'Applied') return status;
          if (status) found = status;
        }
        return found;
      };

      const status = (role && tryFind(true)) || (sameCompany === 1 ? tryFind(false) : null);
      if (status && status !== app.status) updates.push({ id: app.id, status });
    }
    return updates;
  }

  // ---------- reading every application listed on the page ----------

  const JOB_LINK_RE = /job|intern|career|position|opening|vacanc|apply|application/i;
  const NOISE_RE = /\bago\b|^[\d\s,.+]+$|^(promoted|easy apply|actively recruiting|view|view details|withdraw|review application|more|verified|new)$/;

  function safeKey(href) {
    try {
      return jobKey(href);
    } catch {
      return '';
    }
  }

  function isNoiseLine(line, role) {
    const l = norm(line);
    return (
      l === norm(role) || l.length < 2 || l.length > 80 || NOISE_RE.test(l) ||
      (detectStatus(l) && l.length < 40) || Boolean(parseAppliedDate(l))
    );
  }

  // Pages laid out as a table with headings like "Company", "Profile", "Status".
  function readTables(seenRoots) {
    const items = [];
    for (const table of document.querySelectorAll('table')) {
      const heads = [...table.querySelectorAll('th')].map((th) => norm(th.innerText));
      const col = (re) => heads.findIndex((h) => re.test(h));
      const c = col(/company|organi[sz]ation|employer/);
      const r = col(/profile|role|title|position|job|internship|opportunity/);
      const s = col(/status/);
      const d = col(/applied|date/);
      if (c < 0 || r < 0) continue;
      seenRoots.push(table);
      for (const tr of table.rows) {
        const cells = tr.querySelectorAll('td');
        if (cells.length <= Math.max(c, r)) continue;
        const cell = (i) => (i >= 0 && cells[i] ? clean(cells[i].innerText) : '');
        const company = cell(c);
        const role = cell(r);
        // The status column first (text, tooltip or class), then the whole row.
        const status = (s >= 0 && cells[s] ? statusOfElement(cells[s], [], true) : null) || statusOfElement(tr, [company, role]);
        items.push({
          company,
          role,
          status: status || 'Applied',
          appliedAt: parseAppliedDate(cell(d)),
          url: tr.querySelector('a[href^="http"]')?.href || '',
        });
      }
    }
    return items;
  }

  // Pages laid out as cards: each card has a link to the job and a status.
  function readCards(seenRoots) {
    const here = location.pathname;
    const groups = new Map(); // one entry per job, even if the title and logo both link to it
    for (const a of document.querySelectorAll('a[href]')) {
      if (seenRoots.some((r) => r.contains(a)) || a.closest('nav, header, footer, aside')) continue;
      let u;
      try {
        u = new URL(a.href);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(u.protocol) || u.pathname === here || !JOB_LINK_RE.test(u.pathname + u.search)) continue;
      // Buttons in a row ("View feedback", "Complete", icon links) are not jobs: they
      // must not split the row, or the status next to them is never seen.
      if (isActionLabel(a.innerText)) continue;
      const k = safeKey(a.href);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(a);
    }

    const items = [];
    for (const [k, links] of groups) {
      const role = links
        .map((l) => clean(l.innerText))
        .filter((t) => t.length >= 3 && !(detectStatus(t) && t.length < 25))
        .sort((a, b) => b.length - a.length)[0];
      if (!role) continue;

      // Grow from the link to the whole card, stopping before it takes in another job.
      let card = links[0];
      while (card.parentElement && card.parentElement !== document.body) {
        const p = card.parentElement;
        if ((p.innerText || '').length > 1500) break;
        if ([...p.querySelectorAll('a[href]')].some((a) => groups.has(safeKey(a.href)) && safeKey(a.href) !== k)) break;
        card = p;
      }

      const named = [...card.querySelectorAll('[class*="company" i], [class*="subtitle" i], [data-testid*="company" i]')]
        .map((e) => clean(e.innerText))
        .find((t) => t && norm(t) !== norm(role));
      const lines = (card.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
      const company = named || lines.find((l) => !isNoiseLine(l, role)) || '';
      const status = statusOfElement(card, [role, company]);
      // No status in the card: probably a suggested job, not one you applied to.
      if (!company || !status) continue;
      items.push({ company: clean(company), role, status, appliedAt: parseAppliedDate(card.innerText), url: links[0].href });
    }
    return items;
  }

  // Unstop "My registrations": cards without links, title in h2, company in h3.
  // The "All" tab also lists quizzes and competitions: keep only jobs and internships.
  const NOT_JOB_RE = /quiz|hackathon|competition|challenge|contest|olympiad|scholarship|workshop|webinar|conference|festival|\bfest\b|summit|case study|championship|league|bootcamp|ideathon|datathon|mock test|course/i;
  function readUnstop() {
    if (!location.hostname.endsWith('unstop.com')) return [];
    const tab = document.querySelector('.un_tabs span.active')?.id || 'all';
    if (!['all', 'internships', 'jobs'].includes(tab)) return [];
    const items = [];
    for (const card of document.querySelectorAll('app-my-registrations .item')) {
      const role = clean(card.querySelector('.cptn h2')?.innerText);
      const company = clean(card.querySelector('.cptn h3')?.innerText);
      if (!role || !company || (tab === 'all' && NOT_JOB_RE.test(role))) continue;
      const text = card.innerText || '';
      if (/\bincomplete\b/i.test(text)) continue; // registration not finished
      const registered = text.match(/registered on:?\s*([^\n]+)/i);
      items.push({
        company,
        role,
        status: statusOfElement(card, [role, company]) || 'Applied',
        appliedAt: registered ? parseAppliedDate(registered[1]) : null,
        url: '',
      });
    }
    return items;
  }

  // ---------- reading the list as records and columns ----------
  // Most "My applications" pages repeat one block per application (a table row, a
  // card). Find the repeated blocks, line up the same spot in each block (a column),
  // then decide which column is the role, the company and the status from what its
  // values look like across all rows, not from one row on its own.

  const REC_SKIP_TAGS = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|SELECT|OPTION|TEXTAREA|IFRAME|CANVAS|VIDEO|AUDIO|INPUT)$/i;
  const FORMAT_TAGS = /^(B|I|EM|STRONG|SMALL|MARK|SUP|SUB|U|BR|WBR|ABBR|TIME|BDI|BDO)$/;
  // Class words that change from row to row: state, colours, the status itself.
  const VARYING_CLASS_WORDS = new Set([...UI_STATE_WORDS, 'odd', 'even', 'first', 'last', 'highlight', 'highlighted', 'error', 'green', 'red', 'yellow', 'orange', 'blue', 'grey', 'gray', 'purple', 'pink', 'teal', 'fade', 'completed', 'complete', 'done', 'pending', 'rejected', 'hired']);
  const HEADER_WORD_RE = /^(company|company name|organi[sz]ation|employer|profile|role|job|job title|title|position|internship|opportunity|designation|status|application status|current status|stage|applied|applied on|date|date applied|applied date|registered on|actions?|applicants?|number of applicants|no\.? of applicants|location|stipend|salary|details|review application|chat|match|resume match|feedback|deadline|posted|posted on|type)$/i;
  const LABEL_RE = /^(application status|current status|status|stage|result|company|company name|employer|organi[sz]ation|role|profile|position|job title|designation|applied on|applied|date applied|applied date|registered on)\s*[:\-–]?\s*$/i;
  const LABEL_VALUE_RE = /^(application status|current status|status|stage|result|company|employer|organi[sz]ation|role|profile|position|job title|designation|applied on|date applied|registered on)\s*[:\-–]\s*(.{1,80})$/i;
  const STATUS_HEAD_RE = /status|stage|result|outcome|progress|state/i;
  const ROLE_HEAD_RE = /profile|role|title|position|job|internship|opportunity|designation/i;
  const COMPANY_HEAD_RE = /company|organi[sz]ation|employer|recruiter|firm/i;
  const DATE_HEAD_RE = /applied|date|registered|submitted/i;
  const COLOR_WORDS = /^(green|red|orange|yellow|amber|success|danger|warning|positive|negative|error)$/;
  const NOT_COMPANY_HEAD_RE = /department|team|function|category|type|location|city|req|requisition|\bid\b|number|deadline|posted|registered|duration|stipend|salary|experience|skills?|\bby\b|openings?|applicants?|date|status|stage/i;
  const COMPANY_KEY_RE = /compan|employer|organi[sz]|\borg\b|firm|recruiter|brand|subtitle|subhead|secondary|hirer|startup/i;
  const ROLE_KEY_RE = /title|role|profile|position|designation|job-?name|opportunit|heading/i;
  const STATUS_KEY_RE = /status|stage|badge|pill|chip|\btag|state|label/i;
  const LOCATION_RE = /remote|work from home|\bwfh\b|on-?site|hybrid|in-?office|\b(india|usa|united states|uk|bangalore|bengaluru|mumbai|delhi|new delhi|pune|hyderabad|chennai|kolkata|noida|gurgaon|gurugram|ahmedabad|jaipur|london|new york|san francisco|singapore|dubai|berlin|toronto)\b/i;
  const MONEY_RE = /₹|\$|€|£|\/\s?(month|mo|year|yr|hr|hour)|per (month|annum|year|hour)|\blpa\b|stipend|salary|\bctc\b|unpaid|\binr\b|\busd\b/i;
  const DURATION_RE = /^\d+\s*(months?|weeks?|days?|yrs?|years?)$/i;
  const APPLY_BUTTON_RE = /^((easy|quick|1-click|one click) )?apply( now| on company (website|site)| here)?$|^save( job)?$|^not interested$/i;
  const STEP_MARK_RE = /\b(active|current|completed|complete|done|checked|passed|reached|filled|finished)\b/;
  const NOT_JOB_ROLE_RE = /quiz|hackathon|competition|challenge|contest|olympiad|scholarship|workshop|webinar|conference|festival|\bfest\b|summit|case study|championship|league|bootcamp|ideathon|datathon|mock test|course/i;

  let lastRecordEls = [];

  function cleanText(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  const MONTH_DATE_RE = /\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?'?,?\s*'?\d{2,4}\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+\d{4}\b/i;
  function isDateText(v) {
    if (!parseAppliedDate(v)) return /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$|^\d{4}-\d{2}-\d{2}/.test(v.trim()) || (v.length <= 40 && MONTH_DATE_RE.test(v) && !detectStatus(v.replace(MONTH_DATE_RE, ' ').replace(/\b(applied|submitted|registered)( on)?\b/gi, ' ')));
    const st = detectStatus(v);
    return !st || st === 'Applied';
  }

  function isNumberText(v) {
    return /^[\d\s,.+%#()-]+$/.test(v) || /^\d[\d,.]*\+?\s*(applicants?|applications?|views?|candidates?|openings?)$/i.test(v);
  }

  // The hidden reader frame has no screen, so nothing gets a layout box there:
  // then "shown" is decided from styles alone (display, visibility, hidden).
  function noLayout() {
    return window.innerWidth === 0 && window.innerHeight === 0;
  }
  let hiddenCache = new WeakMap();
  function styleHidden(el) {
    if (!el || el === document.documentElement || el === document.body) return false;
    if (hiddenCache.has(el)) return hiddenCache.get(el);
    const cs = getComputedStyle(el);
    const hidden = el.hidden || cs.display === 'none' || cs.visibility === 'hidden' || cs.contentVisibility === 'hidden' || styleHidden(el.parentElement);
    hiddenCache.set(el, hidden);
    return hidden;
  }
  function shownEl(el) {
    if (noLayout()) return !styleHidden(el);
    return el.getClientRects().length > 0;
  }

  // Class names that are the same in every row (not state, status or colour).
  // While reading one group: the class names most of its rows use somewhere.
  let groupClasses = null;
  function stableClasses(el) {
    const out = [];
    for (const t of (el.getAttribute('class') || '').split(/\s+/)) {
      // Generated names (styled-components, CSS modules) differ in every row.
      if (!t || /\d/.test(t) || t.length > 40 || /^(sc|css|jsx|emotion|svelte|styled)-|__[a-z0-9]{5,}$|^_[a-z0-9]{5,}$/i.test(t)) continue;
      const w = t.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
      if (!w.length || w.some((x) => VARYING_CLASS_WORDS.has(x)) || detectStatus(w.join(' '))) continue;
      if (groupClasses && !groupClasses.has(t)) continue;
      out.push(t);
    }
    return out.sort();
  }

  function segLabel(el) {
    return el.tagName.toLowerCase() + (stableClasses(el).length ? '.' + stableClasses(el).join('.') : '');
  }

  // The text written in this element itself (plus plain bold/italic words inside it).
  function ownText(el) {
    let t = '';
    for (const c of el.childNodes) {
      if (c.nodeType === 3) t += c.data;
      else if (c.nodeType === 1 && FORMAT_TAGS.test(c.tagName) && !c.getAttribute('class')) t += ' ' + c.textContent + ' ';
    }
    return cleanText(t);
  }

  // A progress bar with every step named; the highlighted one is the status.
  function findStepper(rec) {
    for (const box of rec.querySelectorAll('ol, ul, div, nav, section')) {
      const kids = [...box.children].filter(shownEl);
      if (kids.length < 3 || kids.length > 10) continue;
      // Steps are alike: same tag, one short name each, no dates.
      if (kids.some((k) => k.tagName !== kids[0].tagName)) continue;
      const labels = kids.map((k) => cleanText(textOf(k)));
      if (labels.some((l) => !l || l.length > 40 || isDateText(l))) continue;
      const known = labels.filter((l) => detectStatus(l)).length;
      const looksLikeSteps = /step|progress|timeline|track|stage|pipeline|journey/i.test(box.getAttribute('class') || '');
      if (new Set(labels.map(norm)).size < kids.length || !(known >= 3 || (known >= 2 && looksLikeSteps))) continue;
      const marks = (k) => {
        const own = `${classWords(k).join(' ')} ${(k.getAttribute('data-state') || '').toLowerCase()} ${(k.getAttribute('data-status') || '').toLowerCase()}`;
        const inner = [...k.querySelectorAll('*')].slice(0, 6).map((e) => classWords(e).join(' ')).join(' ');
        return { current: k.hasAttribute('aria-current') || /\b(active|current)\b/.test(own), done: STEP_MARK_RE.test(own) || STEP_MARK_RE.test(inner) };
      };
      const m = kids.map(marks);
      let i = m.findIndex((x) => x.current);
      if (i < 0) for (let j = m.length - 1; j >= 0; j--) if (m[j].done) { i = j; break; }
      return { box, raw: i >= 0 ? labels[i] : '' };
    }
    return null;
  }

  // Every piece of text, tooltip and status class in a record, with its spot.
  // key: the spot by tag and stable class names; tkey: by tag and position only.
  function recordFields(rec, skipBoxes) {
    const fields = [];
    let order = 0;
    const visit = (el, key, tkey, link, head) => {
      if (REC_SKIP_TAGS.test(el.tagName) || skipBoxes.has(el)) return;
      if (el !== rec && !shownEl(el)) return;
      if (el.tagName === 'A' && el.hasAttribute('href')) link = el;
      if (/^H[1-6]$/.test(el.tagName) || el.getAttribute('role') === 'heading') head = true;
      const text = ownText(el);
      const base = { el, link, head };
      if (text && text.length <= 200) fields.push({ ...base, key, tkey, text, kind: 'text', order: order++ });
      for (const name of STATUS_ATTRS) {
        const v = cleanText(el.getAttribute(name));
        if (!v || v.length > 60 || norm(v) === norm(text) || norm(v) === norm(el.textContent)) continue;
        fields.push({ ...base, key: key + '@' + name, tkey: tkey + '@' + name, text: v, kind: 'attr', attr: name, order: order++ });
      }
      const words = classWords(el);
      const cs = words.length ? statusFromClasses(words) : null;
      if (cs && cs !== 'Applied') {
        const phrase = words.filter((w) => !/^(status|stage|badge|tag|pill|label|chip|state|is|has|application|applicant|candidate|icon|ic|fa|text|bg|color)$/.test(w)).join(' ');
        fields.push({ ...base, key: key + '@class', tkey: tkey + '@class', text: phrase, kind: 'class', order: order++ });
      }
      const counts = new Map();
      const tcounts = new Map();
      const merged = [...el.childNodes].some((c) => c.nodeType === 3 && c.data.trim());
      for (const c of el.children) {
        if (merged && FORMAT_TAGS.test(c.tagName) && !c.getAttribute('class')) continue;
        const lab = segLabel(c);
        const n = counts.get(lab) || 0;
        counts.set(lab, n + 1);
        const tl = c.tagName.toLowerCase();
        const tn = tcounts.get(tl) || 0;
        tcounts.set(tl, tn + 1);
        const cell = (c.tagName === 'TD' || c.tagName === 'TH') && typeof c.cellIndex === 'number' ? 'c' + c.cellIndex : null;
        visit(c, `${key}/${cell || lab + ':' + n}`, `${tkey}/${cell || tl + ':' + tn}`, link, head);
      }
    };
    visit(rec, '', '', null, false);
    // "Status: Under review" in one piece, or a label followed by its value.
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (f.kind !== 'text') continue;
      const lv = f.text.match(LABEL_VALUE_RE);
      if (lv) {
        f.label = lv[1];
        f.text = cleanText(lv[2]);
      } else if (LABEL_RE.test(f.text) && (/[:\-–]\s*$/.test(f.text) || !detectStatus(f.text))) {
        const next = fields.slice(i + 1).find((g) => g.kind === 'text');
        if (next && !LABEL_RE.test(next.text)) next.label = f.text.replace(/[:\-–]\s*$/, '');
        f.isLabel = true;
      } else {
        // Any other "Deadline: 13 Dec", "Location: Pune": a labelled value.
        const gl = f.text.match(/^([A-Za-z][A-Za-z .'/()-]{1,28}?)\s*:\s+(\S.{0,120})$/);
        if (gl && !/^https?$/i.test(gl[1])) {
          f.label = f.label || gl[1];
          f.text = cleanText(gl[2]);
        } else if (/^[A-Za-z][A-Za-z .'/()-]{1,28}:$/.test(f.text)) {
          const next = fields.slice(i + 1).find((g) => g.kind === 'text');
          if (next && !next.label) next.label = f.text.slice(0, -1);
          f.isLabel = true;
        }
      }
    }
    return fields.filter((f) => !f.isLabel);
  }

  function firstSeg(key) {
    return key.split('@')[0].split('/')[1] || '';
  }

  function lastSeg(key) {
    const parts = key.split('@')[0].split('/');
    return parts[parts.length - 1] || '';
  }

  // Column names: a table's headings, or a heading row above the cards.
  function headerMap(members, group) {
    const byKey = new Map();
    const table = members[0].closest('table');
    if (table && members[0].tagName === 'TR') {
      const headRow = [...table.rows].find((r) => r.querySelector('th') && !r.querySelector('td'));
      if (headRow) for (const th of headRow.cells) byKey.set('c' + th.cellIndex, cleanText(th.textContent));
    }
    // A heading row: one of the repeated blocks, or the block just before them.
    const candidates = [...group.headers];
    const prev = members[0].previousElementSibling;
    if (prev && prev.children.length >= 2) candidates.push(prev);
    const outerPrev = members[0].parentElement?.previousElementSibling;
    if (outerPrev) {
      if (outerPrev.children.length >= 2) candidates.push(outerPrev);
      candidates.push(...outerPrev.querySelectorAll('[role="row"]'));
    }
    for (const h of candidates) {
      const kids = [...h.children];
      const texts = kids.map((k) => cleanText(k.textContent));
      if (texts.filter((t) => HEADER_WORD_RE.test(t)).length < 2) continue;
      const counts = new Map();
      const tcounts = new Map();
      kids.forEach((k, i) => {
        const lab = segLabel(k);
        const n = counts.get(lab) || 0;
        counts.set(lab, n + 1);
        const tl = k.tagName.toLowerCase();
        const tn = tcounts.get(tl) || 0;
        tcounts.set(tl, tn + 1);
        if (!texts[i]) return;
        byKey.set(`${lab}:${n}`, texts[i]);
        byKey.set(`${tl}:${tn}`, texts[i]);
        if (k.cellIndex != null && (k.tagName === 'TD' || k.tagName === 'TH')) byKey.set('c' + k.cellIndex, texts[i]);
      });
    }
    return byKey;
  }

  function isHeaderBlock(el) {
    if (el.tagName === 'TR' && el.querySelector('th') && !el.querySelector('td')) return true;
    if (el.getAttribute('role') === 'row' && el.querySelector('[role="columnheader"]')) return true;
    const kids = [...el.children].map((k) => cleanText(k.textContent)).filter(Boolean);
    return kids.length >= 2 && kids.filter((t) => HEADER_WORD_RE.test(t)).length >= Math.max(2, kids.length - 1);
  }

  // What an element is built of: tags and stable class names of its descendants.
  function shapeOf(el) {
    const out = new Set();
    const walk = (e, path, depth) => {
      for (const c of e.children) {
        if (REC_SKIP_TAGS.test(c.tagName)) continue;
        const p = path + '>' + c.tagName;
        out.add(p);
        if (depth < 3 && out.size < 80) walk(c, p, depth + 1);
      }
    };
    walk(el, '', 1);
    return out;
  }

  // The members built like most of the others.
  function alikeMembers(rows) {
    if (rows.length < 2) return rows;
    const sample = rows.slice(0, 40);
    const shapes = sample.map(shapeOf);
    const sim = (a, b) => {
      if (!a.size && !b.size) return 1;
      let both = 0;
      for (const x of a) if (b.has(x)) both++;
      return both / (a.size + b.size - both);
    };
    const keepIdx = new Set();
    shapes.forEach((sh, i) => {
      let total = 0;
      shapes.forEach((s, j) => {
        if (j !== i) total += sim(sh, s);
      });
      if (total / (shapes.length - 1) >= 0.35) keepIdx.add(i);
    });
    const ref = shapes.filter((_, i) => keepIdx.has(i));
    return rows.filter((r, i) => {
      if (i < sample.length) return keepIdx.has(i);
      if (!ref.length) return false;
      const sh = shapeOf(r);
      return ref.reduce((t, s) => t + sim(sh, s), 0) / ref.length >= 0.35;
    });
  }

  // Inside the site's menus and side bars (by class name), not its content.
  const CHROME_WORDS = /^(sidebar|menu|navbar|nav|navigation|breadcrumbs?|dropdown|footer|header|topbar|drawer|megamenu)$/;
  function inChrome(el) {
    for (let e = el, i = 0; e && e !== document.body && i < 4; e = e.parentElement, i++) {
      if (classWords(e).some((w) => CHROME_WORDS.test(w))) return true;
    }
    return false;
  }

  // One application shown on its own: a card named like one, with a link.
  function singleCard(el) {
    const len = (el.textContent || '').length;
    return len < 1200 && Boolean(el.querySelector('a[href]')) && classWords(el).some((w) => /^(application|applications|card|item|row|entry|submission|candidacy)$/.test(w));
  }

  // Groups of sibling blocks that look alike: candidate lists of applications.
  function findRepeatedBlocks() {
    const groups = [];
    for (const parent of document.body.querySelectorAll('*')) {
      if (parent.children.length < 1 || REC_SKIP_TAGS.test(parent.tagName)) continue;
      if (parent.closest('nav, header, footer, aside, [role="navigation"], [role="menu"], [role="menubar"], [role="tablist"], [aria-hidden="true"]')) continue;
      if (inChrome(parent)) continue;
      const byTag = new Map();
      for (const c of parent.children) {
        if (REC_SKIP_TAGS.test(c.tagName) || /^(BR|HR|IMG|LABEL|THEAD|TFOOT|CAPTION|COLGROUP)$/.test(c.tagName)) continue;
        if (!byTag.has(c.tagName)) byTag.set(c.tagName, []);
        byTag.get(c.tagName).push(c);
      }
      for (const [, sibs] of byTag) {
        // Class names most of them share; rows differing only in state still match.
        const freq = new Map();
        for (const s of sibs) for (const t of new Set(stableClasses(s))) freq.set(t, (freq.get(t) || 0) + 1);
        const core = [...freq].filter(([, n]) => n >= Math.max(2, sibs.length * 0.5)).map(([t]) => t);
        const bySig = new Map();
        for (const s of sibs) {
          const cls = stableClasses(s);
          const sig = core.filter((t) => cls.includes(t)).join('.');
          if (!bySig.has(sig)) bySig.set(sig, []);
          bySig.get(sig).push(s);
        }
        for (const [, members] of bySig) {
          const headers = members.filter(isHeaderBlock);
          const rows = members.filter((m) => !headers.includes(m) && shownEl(m));
          const listy = /^(UL|OL|TBODY|TABLE)$/.test(parent.tagName) || /^(list|rowgroup|table|grid|feed)$/.test(parent.getAttribute('role') || '');
          if (rows.length < 2 && !(rows.length === 1 && (listy || singleCard(rows[0])))) continue;
          // A record has at least two separate texts (a role and a company).
          const okRows = rows.filter((m) => {
            const len = (m.textContent || '').trim().length;
            if (len < 6 || len > 3000) return false;
            let texts = 0;
            const w = document.createTreeWalker(m, NodeFilter.SHOW_TEXT);
            while (w.nextNode() && texts < 2) if (w.currentNode.data.trim()) texts++;
            return texts >= 2 || Boolean(m.querySelector('img[alt]'));
          });
          if (okRows.length < rows.length * 0.6) continue;
          // Rows of one list are built the same way inside; unrelated siblings
          // (a title box next to a status box) are not.
          const alike = alikeMembers(rows);
          if (alike.length < 2 && !(alike.length === 1 && (rows.length === 1 && (listy || singleCard(rows[0]))))) continue;
          groups.push({ parent, members: alike, headers });
        }
      }
    }
    return groups;
  }

  function columnsOf(fieldsPer, keyName) {
    const cols = new Map();
    fieldsPer.forEach((fields, i) => {
      for (const f of fields) {
        const k = f[keyName];
        if (!cols.has(k)) cols.set(k, { key: k, byRec: new Map(), order: 0, kind: f.kind });
        const col = cols.get(k);
        if (!col.byRec.has(i)) col.byRec.set(i, f);
      }
    });
    for (const col of cols.values()) {
      const fs = [...col.byRec.values()];
      col.order = fs.reduce((s, f) => s + f.order, 0) / fs.length;
    }
    return [...cols.values()];
  }

  function statsOf(col, n, heads) {
    const fs = [...col.byRec.values()];
    const vals = fs.map((f) => f.text);
    const c = vals.length || 1;
    const frac = (fn) => vals.filter(fn).length / c;
    const head = heads.get(firstSeg(col.key)) || fs.find((f) => f.label)?.label || '';
    const own = lastSeg(col.key) + ' ' + (col.key.split('@')[1] || '');
    return {
      cov: vals.length / n,
      avgLen: vals.reduce((s, v) => s + v.length, 0) / c,
      distinct: new Set(vals.map(norm)).size / c,
      dateFrac: frac(isDateText),
      numFrac: frac(isNumberText),
      actionFrac: frac((v) => isActionLabel(v)),
      vocabFrac: frac((v) => v.length <= 40 && !isDateText(v) && Boolean(detectStatus(v))),
      colorFrac: fs.filter((f) => f.kind === 'text' && f.text.length <= 30 && classWords(f.el).some((w) => COLOR_WORDS.test(w))).length / c,
      titleFrac: frac((v) => JOB_TITLE_WORD_RE.test(v)),
      locFrac: frac((v) => LOCATION_RE.test(v) || MONEY_RE.test(v) || DURATION_RE.test(v)),
      linkFrac: fs.filter((f) => f.link && JOB_LINK_RE.test(f.link.getAttribute('href') || '')).length / c,
      anyLinkFrac: fs.filter((f) => f.link).length / c,
      headFrac: fs.filter((f) => f.head).length / c,
      appliedPrefix: frac((v) => /^(applied|submitted|registered|application sent)\b/i.test(v)),
      head,
      own,
      kind: col.kind,
      attr: fs[0].attr || '',
    };
  }

  // The employer whose careers site this is ("Acme Careers", the logo's name).
  let pageCompanyCache;
  function pageCompany() {
    if (pageCompanyCache !== undefined) return pageCompanyCache;
    const bad = (t) => !t || t.length > 50 || /^(logo|home|careers?|jobs?|menu|profile|avatar)$/i.test(t) || /^https?:/i.test(t);
    const names = [
      document.querySelector('meta[property="og:site_name"]')?.content,
      ...[...document.querySelectorAll('header img[alt], [class*="logo" i] img[alt], a[href="/"] img[alt]')].map((i) => i.alt),
      ...[...document.images].slice(0, 30).filter((i) => i.alt && [...i.attributes].some((a) => a.name !== 'alt' && /logo/i.test(a.value))).map((i) => i.alt),
    ].map((t) => cleanText(String(t || '').replace(/\s*(logo|careers?|jobs)$/i, '')));
    const fromTitle = document.title.match(/^(?:.*[|–-]\s*)?(.{2,40}?)\s+(?:careers?|jobs|career site|talent)\b/i) || document.title.match(/\b(?:careers?|jobs) (?:at|@) (.{2,40}?)(?:\s*[|–-]|$)/i);
    if (fromTitle) names.push(cleanText(fromTitle[1]));
    pageCompanyCache = names.find((t) => !bad(t)) || '';
    return pageCompanyCache;
  }

  // "Applied 2w ago", "Shortlisted · 3 days ago", "Applied on 4 Dec": the status words only.
  function cleanStatusText(t) {
    let v = cleanText(t)
      .replace(/\s*[·•|,-]?\s*(\d+\s*(s|m|h|d|w|mo|y|yr|mins?|hours?|hrs?|days?|weeks?|months?|years?)|an? (hour|day|week|month|year)|few (days|weeks))\s+ago$/i, '')
      .replace(/\s*[·•|,-]?\s*(on|since)?\s*\d{1,2}(st|nd|rd|th)?\s+[a-z]{3,9}\.?'?,?\s*'?\d{0,4}$/i, '')
      .replace(/\s*[·•|,-]?\s*(on|since)?\s*[a-z]{3,9}\.?\s+\d{1,2},?\s*\d{0,4}$/i, (m) => (MONTH_DATE_RE.test(m) || /\b(on|since)\b/i.test(m) ? '' : m));
    return v || cleanText(t);
  }

  // Which column is which, for one group of records.
  function readGroup(group, onTracker) {
    const recs = group.members;
    const n = recs.length;
    const steppers = recs.map(findStepper);
    // Class names only a few rows have (generated names like "styles--nih6") don't line rows up.
    const freq = new Map();
    for (const r of recs) {
      const seen = new Set();
      for (const e of [r, ...r.querySelectorAll('[class]')]) for (const t of (e.getAttribute('class') || '').split(/\s+/)) if (t) seen.add(t);
      for (const t of seen) freq.set(t, (freq.get(t) || 0) + 1);
    }
    groupClasses = n < 2 ? null : new Set([...freq].filter(([, c]) => c >= Math.max(2, n * 0.5)).map(([t]) => t));
    let fieldsPer;
    try {
      fieldsPer = recs.map((r, i) => recordFields(r, new Set(steppers[i] ? [steppers[i].box] : [])));
    } finally {
      groupClasses = null;
    }
    const heads = headerMap(recs, group);
    let best = null;
    // Line up by class names first; by position only when that fits better.
    for (const keyName of ['key', 'tkey']) {
      const cols = columnsOf(fieldsPer, keyName).map((col) => ({ col, st: statsOf(col, n, heads) }));
      const textCols = cols.filter((c) => c.st.kind === 'text' || (c.st.kind === 'attr' && c.st.attr === 'alt'));

      let role = null;
      for (const c of textCols) {
        const st = c.st;
        if (st.kind !== 'text' || st.cov < 0.5 || st.avgLen < 3 || st.avgLen > 150) continue;
        if (st.dateFrac > 0.3 || st.numFrac > 0.3 || st.actionFrac > 0.3 || st.vocabFrac > 0.5 || st.locFrac > 0.5) continue;
        let score = 2 * st.linkFrac + 1.5 * st.headFrac + 2.5 * st.titleFrac + st.cov + 0.5 * st.distinct;
        if (ROLE_KEY_RE.test(st.own)) score += 1.5;
        if (COMPANY_KEY_RE.test(st.own)) score -= 2;
        if (ROLE_HEAD_RE.test(st.head) && !STATUS_HEAD_RE.test(st.head)) score += 3;
        if (COMPANY_HEAD_RE.test(st.head)) score -= 3;
        if (!role || score > role.score) role = { ...c, score };
      }
      if (!role) continue;

      let company = null;
      for (const c of textCols) {
        const st = c.st;
        if (c === role || c.col.key === role.col.key || st.cov < 0.4 || st.avgLen < 2 || st.avgLen > 100) continue;
        if (st.dateFrac > 0.3 || st.numFrac > 0.3 || st.actionFrac > 0.3 || st.vocabFrac > 0.5) continue;
        const sameAsRole = [...c.col.byRec].filter(([i, f]) => norm(role.col.byRec.get(i)?.text) === norm(f.text)).length;
        if (sameAsRole > c.col.byRec.size * 0.5) continue;
        // Reference numbers and other labelled facts are not employers.
        if ([...c.col.byRec.values()].filter((f) => /^[A-Z]{0,6}[-_#: ]?\d{3,}[\w-]*$/i.test(f.text)).length > c.col.byRec.size * 0.5) continue;
        if (st.head && NOT_COMPANY_HEAD_RE.test(st.head) && !COMPANY_HEAD_RE.test(st.head)) continue;
        const alt = st.kind === 'attr';
        let score = st.cov + (st.titleFrac < 0.35 ? 1 : -1.5) - 2 * st.locFrac + 0.3 * st.distinct;
        if (COMPANY_KEY_RE.test(st.own)) score += 2.5;
        if (alt) score += /logo/i.test([...c.col.byRec.values()][0].text) ? 1 : -0.5;
        if (COMPANY_HEAD_RE.test(st.head)) score += 3;
        if (ROLE_HEAD_RE.test(st.head) || STATUS_HEAD_RE.test(st.head) || DATE_HEAD_RE.test(st.head)) score -= 2;
        if (/location|city|place|address|salary|stipend|duration/i.test(st.own + ' ' + st.head)) score -= 2;
        // Usually written right after (or before) the role.
        const gap = Math.abs(c.col.order - role.col.order);
        score += gap <= 3 ? 1 : gap <= 6 ? 0.4 : 0;
        if (!company || score > company.score) company = { ...c, score };
      }

      const statusCols = [];
      for (const c of cols) {
        const st = c.st;
        if (c.col.key === role.col.key || (company && c.col.key === company.col.key)) continue;
        if (st.avgLen > 40 || st.dateFrac > 0.3 || st.numFrac > 0.5 || st.actionFrac > 0.5) continue;
        const head = STATUS_HEAD_RE.test(st.head);
        if (!(st.vocabFrac > 0 || head || st.colorFrac >= 0.6)) continue;
        if (st.kind === 'attr' && st.attr === 'alt' && !head) continue;
        let score = 3 * st.vocabFrac + (head ? 3 : 0) + (STATUS_KEY_RE.test(st.own) ? 1 : 0) + st.cov - 2 * st.titleFrac;
        const count = c.col.byRec.size;
        if (count >= 4 && st.distinct <= 0.6) score += 1;
        if (st.kind === 'text') score += 0.3;
        statusCols.push({ ...c, score });
      }
      statusCols.sort((a, b) => b.score - a.score);
      const dateCol = cols
        .filter((c) => c.st.kind === 'text' && c.st.dateFrac >= 0.5 && c.st.cov >= 0.3)
        .sort((a, b) => b.st.appliedPrefix - a.st.appliedPrefix + (DATE_HEAD_RE.test(b.st.head) ? 1 : 0) - (DATE_HEAD_RE.test(a.st.head) ? 1 : 0))[0];

      const quality = role.score + (company ? company.score : 0) + (statusCols[0] ? statusCols[0].score : 0);
      if (!best || quality > best.quality) best = { role, company, statusCols, dateCol, quality, keyName };
    }
    if (!best) return null;

    // A status cell from a table heading ("Application status"), read as a whole.
    const statusCell = [...heads].find(([k, h]) => /^c\d+$/.test(k) && STATUS_HEAD_RE.test(h))?.[0];

    const items = [];
    let withStatus = 0;
    let recommendations = 0;
    recs.forEach((rec, i) => {
      const roleF = best.role.col.byRec.get(i);
      if (!roleF) return;
      let role = clean(roleF.text);
      let company = best.company ? clean(best.company.col.byRec.get(i)?.text || '') : '';
      if (!company) {
        const at = role.match(/^(.{3,}?)\s+(?:at|@)\s+(.{2,})$/i);
        if (at) [, role, company] = at;
      }
      company = cleanText(company.split(/\s[·•|]\s/)[0].replace(/\s*(company )?logo$/i, ''));
      // One employer's own careers site: the rows don't repeat its name.
      if (!company && !best.company) company = pageCompany();
      if (!role || !company) return;

      // A status written out beats a highlighted step; a step beats unknown words.
      let colRaw = '';
      let known = '';
      for (const sc of best.statusCols) {
        const f = sc.col.byRec.get(i);
        if (!f || !f.text) continue;
        if (!colRaw) colRaw = f.text;
        if (detectStatus(f.text)) {
          known = f.text;
          break;
        }
      }
      let raw = cleanStatusText(known || steppers[i]?.raw || colRaw);
      if (!raw && statusCell != null) {
        const cell = rec.cells?.[Number(statusCell.slice(1))];
        if (cell) {
          const st = statusOfElement(cell, [], true);
          raw = st ? cleanText(cell.textContent) || st : '';
          if (raw && !detectStatus(raw) && st) raw = st;
        }
      }
      const dateF = best.dateCol?.col.byRec.get(i);
      const dateText = dateF?.text || '';
      const appliedDate = Boolean(dateF) && (/^(applied|submitted|registered|application sent)\b/i.test(dateText) || /applied|submitted|registered/i.test(dateF.label || '') || /applied|submitted|registered/i.test(best.dateCol.st.head));
      if ((!raw || !detectStatus(raw)) && /^(applied|submitted|application sent)\b/i.test(dateText)) raw = 'Applied';
      const applicantAction = [...rec.querySelectorAll('button, a, [role="button"]')].some((b) => /^(withdraw( application)?|view application|track( application)?|review application)$/i.test(cleanText(b.innerText || b.getAttribute('aria-label'))));
      const evid = Boolean(raw || appliedDate || applicantAction);
      if (evid) withStatus++;
      const recText = cleanText(rec.textContent);
      if (/\bincomplete\b|\bdraft\b|not submitted/i.test(raw || '') || /\bregistration incomplete\b|\bincomplete\b/i.test(recText)) return;
      if (NOT_JOB_ROLE_RE.test(role) && !/intern|job|develop|engineer|analyst|associate/i.test(role)) return;
      const applyBtn = [...rec.querySelectorAll('button, a, [role="button"]')].some((b) => APPLY_BUTTON_RE.test(cleanText(b.innerText || b.getAttribute('aria-label'))));
      if (applyBtn && !raw) recommendations++;

      const link = roleF.link && /^https?:/.test(roleF.link.href) ? roleF.link.href : '';
      const status = raw ? detectStatus(raw) : null;
      items.push({
        company,
        role,
        status,
        siteStatus: raw.slice(0, 60),
        appliedAt: parseAppliedDate(dateText) || null,
        url: link,
        _rec: rec,
        _evid: evid,
      });
    });
    if (!items.length) return null;
    // Evidence that these are your applications, not suggested jobs.
    // In a list of applications, a row with no status or applied date at all is an ad.
    if (withStatus / items.length >= 0.5) for (let k = items.length - 1; k >= 0; k--) if (!items[k]._evid) items.splice(k, 1);
    items.forEach((it) => delete it._evid);
    if (!items.length) return null;
    const sure = items.filter((it) => it.status).length;
    const evidence = n === 1 ? sure === 1 : withStatus / items.length >= 0.5 || steppers.some(Boolean);
    if (!evidence || recommendations > items.length * 0.5) return null;
    return { items, recs, best, score: best.quality + Math.log2(items.length + 1), onTracker };
  }

  // All applications on the page, read from its repeated blocks.
  function readRecords() {
    const here = (location.hostname + location.pathname).replace(/^www\./, '');
    const onTracker = APPS_PATH_RE.test(location.pathname) || /applied|applications|registrations/i.test(here);
    const found = [];
    for (const g of findRepeatedBlocks()) {
      let res = null;
      try {
        res = readGroup(g, onTracker);
      } catch (err) {
        console.debug('Internship Tracker: group read failed', err);
      }
      if (res) found.push(res);
    }
    // A block holding several applications is a section, not one application:
    // keep the inner list. A wrapper around exactly one card keeps the outer one.
    const keep = found.filter((a) => !found.some((b) => {
      if (a === b) return false;
      const inside = (x, y) => x.recs.some((r) => y.recs.some((o) => r !== o && r.contains(o)));
      if (inside(a, b)) return a.recs.some((r) => b.recs.filter((o) => r.contains(o)).length >= 2);
      if (inside(b, a)) return !b.recs.some((r) => a.recs.filter((o) => r.contains(o)).length >= 2);
      return false;
    }));
    const items = [];
    const seen = new Set();
    lastRecordEls = [];
    for (const g of keep) {
      for (const it of g.items) {
        const sig = `${norm(it.company)}|${norm(it.role)}|${it.url}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        lastRecordEls.push(it._rec);
        delete it._rec;
        items.push(it);
      }
    }
    return items;
  }

  // Pipeline step 3, an independent judge: reads each row's status again with a
  // different method (badges, tooltips, class names and the row's whole text,
  // statusOfElement) and compares. It never changes what the reader found; it
  // marks rows where the two disagree, so they aren't trusted blindly.
  function judgeItems(items, els) {
    items.forEach((it, i) => {
      const el = els[i];
      if (!el) return;
      const other = statusOfElement(el, [it.role, it.company]) || null;
      it.judge = other;
      const same = other === it.status || (!it.status && (!other || other === 'Applied')) || (it.status === 'Applied' && !other);
      if (!same) it.unsure = true;
    });
    return items;
  }

  function readApplicationsPage() {
    hiddenCache = new WeakMap();
    let items = [];
    try {
      items = judgeItems(readRecords(), lastRecordEls);
    } catch (err) {
      console.debug('Internship Tracker: record reader failed', err);
    }
    // Older readers only when the record reader finds nothing.
    if (!items.length) {
      const seenRoots = [];
      items = [...readTables(seenRoots), ...readCards(seenRoots), ...readUnstop()];
    }
    return items
      .filter((it) => it.company && it.role && norm(it.company) !== norm(it.role) && !isJunkApplication(it.company, it.role))
      .slice(0, 500);
  }

  function isDisabled(el, stop) {
    for (let e = el; e && e !== stop; e = e.parentElement) {
      if (e.disabled || e.getAttribute('aria-disabled') === 'true' || /disabled/.test(e.className)) return true;
    }
    return false;
  }

  // A "Load more" / "Show more" button under the list, if there is one.
  function findLoadMore() {
    for (const el of document.querySelectorAll('button, a, [role="button"]')) {
      const label = cleanText(el.innerText || el.getAttribute('aria-label') || '');
      if (/^(load|show|view|see) more( applications| results| items| jobs| internships)?$/i.test(label) && !isDisabled(el, el.parentElement) && shownEl(el)) return el;
    }
    return null;
  }

  // The "Next" button of the list, if there is one.
  function findNextPage() {
    for (const el of document.querySelectorAll('button, a, [role="button"]')) {
      const label = (el.getAttribute('aria-label') || el.innerText || el.title || '').trim();
      if (!/^(next|next page|go to next page|›|»|→|>)$/i.test(label)) continue;
      if (isDisabled(el, el.parentElement)) continue;
      return el;
    }
    // Arrows drawn as pictures in a pagination bar ("Angle right icon"). "Double right" is the last page.
    for (const bar of document.querySelectorAll('[class*="pagination" i]')) {
      for (const img of bar.querySelectorAll('img[alt]')) {
        const alt = img.alt.toLowerCase();
        if (/right|next/.test(alt) && !/double|last/.test(alt) && !isDisabled(img, bar)) return img;
      }
    }
    // Numbered pages only: click the number after the current one.
    const current = [
      ...document.querySelectorAll('[aria-current="true"], [aria-current="page"], [class*="pagination" i] .active'),
    ].find((e) => /^\d+$/.test(e.innerText.trim()));
    if (current) {
      const list = current.closest('ul, ol, nav, [class*="pagination" i]');
      const want = String(Number(current.innerText.trim()) + 1);
      // The innermost match, where the click handler usually is.
      return [...(list?.querySelectorAll('button, a, li, span') || [])].filter((e) => e.innerText.trim() === want).pop() || null;
    }
    return null;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let scanRun = 0;

  // Addresses and link texts of "My applications" pages.
  const APPS_PATH_RE = /applied|applications?\b|myapply|application-?status|registrations|my-items/i;
  const APPS_TEXT_RE = /^((my|view|all|track) )?((job|internship) )?(applications?|applied( jobs| internships)?|application (status|history)|registrations)$|^my (jobs|registrations)$/i;

  // The link on this page most likely to lead to your list of applications.
  function findApplicationsLink(site, visited) {
    const here = location.href.split('#')[0];
    let best = '';
    let bestScore = 0;
    for (const a of document.querySelectorAll('a[href]')) {
      let u;
      try {
        u = new URL(a.href);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(u.protocol) || !hostInSite(u.hostname, site)) continue;
      u.hash = '';
      if (u.href === here || visited.includes(u.href)) continue;
      const text = (a.innerText || a.textContent || a.getAttribute('aria-label') || a.title || '').replace(/\s+/g, ' ').trim();
      // Long numbers in the address mean a single job, not the list.
      const pathOk = APPS_PATH_RE.test(u.pathname) && !/\d{4,}/.test(u.pathname);
      const score = (APPS_TEXT_RE.test(text) ? 2 : 0) + (pathOk ? 1 : 0);
      if (score > bestScore) {
        best = u.href;
        bestScore = score;
      }
    }
    return best;
  }

  async function scanTrackerPage() {
    if (!TOP) return;
    const run = ++scanRun;
    let sites;
    try {
      ({ sites = [] } = await chrome.storage.local.get('sites'));
    } catch {
      return; // extension was reloaded; this page has an old copy
    }
    const site = sites.find((s) => hostInSite(location.hostname, s));
    if (!site) return;
    const here = (location.hostname + location.pathname).replace(/^www\./, '');
    const tracker = trackerMatch(site.trackerUrl || '');
    const onTracker = Boolean(tracker) && here.startsWith(tracker);
    const looksLikeList = APPS_PATH_RE.test(location.pathname);

    const mode = (await send({ type: 'trackerMode' })) || {};
    if (!mode.importing && !onTracker && !looksLikeList) return;
    if (run !== scanRun) return;

    let items = [];
    // An import tab on another page (like the home page) only looks for the link to the list.
    if (onTracker || looksLikeList || mode.hops > 0) {
      const apps = (await send({ type: 'getApplications', siteId: site.id })) || [];
      // These pages load their list late, so look a few times.
      let waited = 0;
      for (const at of mode.importing ? [3000, 6000] : [2500, 5000, 9000]) {
        await sleep(at - waited);
        waited = at;
        if (run !== scanRun) return; // the page changed; a newer scan is running
        const found = readApplicationsPage();
        if (found.length) {
          items = found;
          send({ type: 'importApplications', siteId: site.id, items: found });
        }
        // Old company-only matching: only when the list itself could not be read.
        const updates = apps.length && !found.length ? matchStatuses(apps) : [];
        if (updates.length) send({ type: 'statusUpdates', updates });
      }
      if (items.length) send({ type: 'foundTracker' });
    }

    // Importing and no list here: follow the link to "My applications".
    if (mode.importing && !items.length && !mode.found) {
      let link = '';
      for (const wait of [3000, 3000]) {
        await sleep(wait);
        if (run !== scanRun) return;
        link = findApplicationsLink(site, mode.visited || []);
        if (link) break;
      }
      const res = link && (await send({ type: 'importHop', url: link }));
      if (res?.continue) {
        location.href = link;
        return;
      }
    }

    // Importing: "Load more" buttons and lists that grow as you scroll.
    if (mode.importing && items.length) {
      for (let round = 0; round < 25; round++) {
        const more = findLoadMore();
        if (more) more.click();
        else {
          const last = lastRecordEls[lastRecordEls.length - 1];
          last?.scrollIntoView({ block: 'end' });
          window.scrollTo(0, document.documentElement.scrollHeight);
        }
        await sleep(2500);
        if (run !== scanRun) return;
        const found = readApplicationsPage();
        if (found.length <= items.length) break;
        items = found;
        send({ type: 'importApplications', siteId: site.id, items: found });
      }
    }

    // Importing: go through every page of the list.
    if (mode.importing && items.length) {
      const next = findNextPage();
      const signature = items.slice(0, 3).map((i) => `${i.company}|${i.role}`).join(';');
      const res = next && (await send({ type: 'importPage', signature }));
      if (res?.continue) {
        const before = location.href;
        next.click();
        // If the address didn't change, the list changed in place: read it again.
        setTimeout(() => {
          if (run === scanRun && location.href === before) scanTrackerPage();
        }, 3500);
        return;
      }
    }
    send({ type: 'trackerDone' });
  }

  // ---------- status news written anywhere on a connected site ----------
  // Notifications, banners and job pages: "Your application for X at Y has been
  // shortlisted", "Application status: Not selected". The background finds which
  // saved application each one is about (by the job link, else by company and role).

  const STATUS_HINT_RE = /regret|unfortunately|shortlist|select|interview|offer|reject|declin|viewed|reviewed|downloaded|round|assessment|assignment|test|hired|unsuccessful|candidate|status|qualif|congratulat/i;
  const SENTENCE_SKIP_TAGS = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|INPUT|SELECT|OPTION|svg|CODE|PRE|IFRAME|CANVAS|VIDEO|AUDIO|NAV|FOOTER)$/i;
  // A job ad's own text talks about candidates in general, never about you.
  const JOB_AD_AREA_RE = /description|job-?details|about-?(the-?)?(job|company|role|internship)|responsibilit|requirement|qualification|\bjd\b|perks|benefits|who-?can-?apply/i;
  // A short badge next to your application: "Application viewed", "Not selected".
  const STATUS_LABEL_RE = /^(application |resume |cv |profile )(viewed|seen|reviewed|downloaded|shortlisted)\b|^(not selected|not shortlisted|rejected|declined|unsuccessful|shortlisted|under review|in review|under consideration|interview scheduled|interviewing|offer (received|extended)|offered|hired)$/i;

  // The smallest text blocks that tell your application's status in a sentence.
  function findStatusSentences() {
    const body = document.body;
    if (!body || !STATUS_HINT_RE.test(body.textContent || '')) return [];
    const found = [];
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_ELEMENT, {
      acceptNode(n) {
        if (SENTENCE_SKIP_TAGS.test(n.tagName) || n.getAttribute('role') === 'navigation' || n.isContentEditable) return NodeFilter.FILTER_REJECT;
        if (JOB_AD_AREA_RE.test(`${n.id || ''} ${n.getAttribute('class') || ''}`)) return NodeFilter.FILTER_REJECT;
        // Shorter than a sentence: nothing inside can be one either.
        return (n.textContent || '').length < 20 ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      },
    });
    let n;
    while ((n = walker.nextNode())) {
      const raw = (n.textContent || '').replace(/\s+/g, ' ').trim();
      if (raw.length < 20 || raw.length > 600 || !STATUS_HINT_RE.test(raw)) continue;
      const text = textOf(n);
      if (text.length < 20 || text.length > 400 || !detectStatusSentence(text)) continue;
      found.push({ el: n, text });
    }
    // Keep the innermost blocks, so two notifications are never sent as one...
    const inner = found.filter((f) => !found.some((o) => o !== f && f.el.contains(o.el)));
    // ...then widen each to its whole item (the company is often in its own element),
    // stopping before it takes in another piece of news.
    return inner.map((f) => {
      let box = f.el;
      let text = f.text;
      for (let i = 0; i < 3 && box.parentElement && box.parentElement !== document.body; i++) {
        const up = box.parentElement;
        if (inner.some((o) => o !== f && up.contains(o.el))) break;
        const t = textOf(up);
        if (t.length > 400) break;
        box = up;
        text = t;
      }
      return text;
    });
  }

  // On a job's own page: the status shown for your application to it.
  function findJobPageStatus() {
    if (READER_ID || window.top !== window || !looksLikeJobPage()) return [];
    const out = new Set();
    // "Application status: Under review", in one element or a label and its value.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode()) && out.size < 3) {
      if (!/status/i.test(n.data)) continue;
      let box = n.parentElement;
      for (let i = 0; box && i < 3; i++) {
        const text = textOf(box);
        if (text.length > 160) break;
        const m = text.match(/\b(?:application|your|current) status\s*(?:is|:|-|–|—)?\s*:?\s*([a-z][a-z ]{2,30})/i);
        const st = m && detectStatus(m[1]);
        if (st && st !== 'Applied') {
          out.add(`Application status: ${m[1].trim()}`);
          break;
        }
        box = box.parentElement;
      }
    }
    // A badge next to the "Applied" mark of this job (not of jobs listed below it).
    for (const mark of document.querySelectorAll('button, a, span, div, [role="button"]')) {
      if (out.size >= 3) break;
      const own = [...mark.childNodes].filter((c) => c.nodeType === 3).map((c) => c.data).join(' ').trim();
      if (!/^applied\b/i.test(own) || own.length > 40 || mark.closest('li, [role="listitem"], [role="option"]')) continue;
      let box = mark;
      for (let i = 0; i < 2 && box.parentElement && box.parentElement !== document.body && textOf(box.parentElement).length <= 300; i++) box = box.parentElement;
      for (const el of box.querySelectorAll('*')) {
        if (el.children.length || el.closest('li, [role="listitem"], [role="option"]')) continue;
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (t.length <= 40 && STATUS_LABEL_RE.test(t) && detectStatus(t) && detectStatus(t) !== 'Applied') out.add(`Application status: ${t}`);
      }
    }
    return [...out];
  }

  const sentMentions = new Set();
  function reportStatusMentions() {
    const items = [];
    const add = (text, url) => {
      const key = `${url || ''}|${text}`;
      if (sentMentions.has(key) || items.length >= 30) return;
      sentMentions.add(key);
      // Sentences are matched by the company and role they name; a job page's own label by its link.
      items.push(url ? { text: text.slice(0, 1000), url, source: 'page' } : { text: text.slice(0, 1000), source: 'page' });
    };
    try {
      for (const text of findStatusSentences()) add(text, '');
      for (const text of findJobPageStatus()) add(text, location.href);
    } catch (err) {
      console.debug('Internship Tracker: status scan failed', err);
    }
    if (items.length) send({ type: 'statusMentions', items });
  }

  // Pages that load news later (notification menus, chat): look again when the page changes.
  let statusObserver = null;
  let statusTimer = null;
  let statusScans = 0;
  function watchStatusChanges() {
    if (statusObserver || !document.body) return;
    statusObserver = new MutationObserver((records) => {
      if (statusTimer || statusScans >= 40) return;
      const big = records.some((r) => [...r.addedNodes].some((a) => (a.textContent || '').length >= 20));
      if (!big) return;
      statusTimer = setTimeout(() => {
        statusTimer = null;
        statusScans++;
        reportStatusMentions();
      }, 4000);
    });
    statusObserver.observe(document.body, { childList: true, subtree: true });
  }

  let statusRun = 0;
  async function scanStatusText() {
    const run = ++statusRun;
    statusScans = 0;
    let sites;
    try {
      ({ sites = [] } = await chrome.storage.local.get('sites'));
    } catch {
      return; // extension was reloaded; this page has an old copy
    }
    // Only on sites you connected by name, never on "All other websites".
    if (!sites.some((s) => !s.email && hostInSite(location.hostname, s))) return;
    let waited = 0;
    for (const at of [2500, 6500]) {
      await sleep(at - waited);
      waited = at;
      if (run !== statusRun) return;
      reportStatusMentions();
    }
    watchStatusChanges();
  }

  // ---------- new messages from companies ----------
  // Works the same on every site: the unread number on the "Messages" / "Chat" /
  // "Inbox" link, plus the unread conversations when you are on the messages page.

  const MSG_LABEL_RE = /messag|chat|inbox|conversation/i;
  const MSG_TEXT_RE = /^(messag(es|ing)|chats?|inbox|conversations)\b/i;
  const MSG_PAGE_RE = /messag|chat|inbox|conversation/i;
  const TIME_RE = /^(\d{1,2}[:.]\d{2}\s*(am|pm)?|now|just now|yesterday|today|(mon|tue|wed|thu|fri|sat|sun)[a-z]*)$/i;

  function shown(node) {
    if (noLayout()) return !styleHidden(node);
    return node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
  }

  // The unread number shown on (or right next to) a messages link: "3", "9+", or "3 new" in its label.
  function badgeCount(el) {
    const aria = (el.getAttribute('aria-label') || el.title || '').match(/(\d+)\+?\s*(new|unread)/i);
    if (aria) return Number(aria[1]);
    const parent = el.parentElement;
    for (const node of parent && parent.children.length <= 3 ? [el, parent] : [el]) {
      for (const d of node.querySelectorAll('*')) {
        if (d.children.length) continue;
        const t = (d.textContent || '').trim();
        if (/^\d{1,3}\+?$/.test(t) && shown(d)) return parseInt(t, 10);
      }
    }
    return 0;
  }

  // { count, link } for the site's messages link, or null if there is none on this page.
  function findMessagesBadge(site) {
    let best = null;
    for (const el of document.querySelectorAll('a[href], button, [role="button"], [role="link"]')) {
      const text = (el.innerText || '').trim();
      const label = `${el.getAttribute('aria-label') || ''} ${el.title || ''} ${el.getAttribute('href') || ''}`;
      if (text.length > 40 || !(MSG_LABEL_RE.test(label) || MSG_TEXT_RE.test(text))) continue;
      const count = badgeCount(el);
      // "Message this person" buttons in the page are not the inbox; only trust menus for "no unread".
      const inMenu = Boolean(el.closest('header, nav, [role="navigation"], [class*="header" i], [class*="navbar" i], [class*="sidebar" i]'));
      if (!count && !inMenu) continue;
      let link = '';
      try {
        const u = new URL(el.href);
        if (hostInSite(u.hostname, site)) link = u.href.split('#')[0];
      } catch {
        // a button, not a link
      }
      if (!best || count > best.count || (!best.link && link && count === best.count)) best = { count, link };
    }
    return best;
  }

  // On a messages page: who wrote and what, for each unread conversation.
  function readUnreadConversations() {
    const rows = new Set();
    for (const el of document.querySelectorAll('[class*="unread" i], [aria-label*="unread" i], [data-unread="true"]')) {
      const row = el.closest('li, [role="listitem"], [role="row"], [role="option"], tr, a') || el;
      const len = (row.innerText || '').length;
      if (len > 5 && len < 600 && shown(row)) rows.add(row);
    }
    const items = [];
    for (const row of rows) {
      if ([...rows].some((r) => r !== row && row.contains(r))) continue; // keep the smallest row
      const lines = (row.innerText || '').split('\n').map((s) => s.trim())
        .filter((l) => l.length > 1 && !/^\d{1,3}\+?$/.test(l) && !TIME_RE.test(l) && !parseAppliedDate(l) && !/^(unread|new)$/i.test(l));
      if (!lines.length) continue;
      const from = lines[0].slice(0, 80);
      const text = (lines.slice(1).sort((a, b) => b.length - a.length)[0] || '').slice(0, 200);
      items.push({ from, text });
    }
    return items.slice(0, 20);
  }

  let msgRun = 0;
  async function scanMessages() {
    if (!TOP) return;
    hiddenCache = new WeakMap();
    const run = ++msgRun;
    let sites;
    try {
      ({ sites = [] } = await chrome.storage.local.get('sites'));
    } catch {
      return;
    }
    const site = sites.find((s) => hostInSite(location.hostname, s));
    if (!site) return; // only on sites you connected, never on "All other websites"
    // Messages often load late, so look twice and report the most seen.
    let badge = null;
    const conversations = new Map();
    let waited = 0;
    for (const at of [4000, 9000]) {
      await sleep(at - waited);
      waited = at;
      if (run !== msgRun) return;
      const b = findMessagesBadge(site);
      if (b && (!badge || b.count > badge.count || (!badge.link && b.link))) badge = b;
      if (MSG_PAGE_RE.test(location.pathname)) {
        for (const c of readUnreadConversations()) conversations.set(`${c.from}|${c.text}`, c);
      }
    }
    if (badge || conversations.size) {
      await send({ type: 'messagesSeen', count: badge ? badge.count : null, link: badge?.link || '', conversations: [...conversations.values()] });
    }
    send({ type: 'messagesDone' });
  }

  // Some sites change pages without reloading, so watch the address.
  let lastUrl = '';
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      scanMessages();
      scanTrackerPage();
      scanStatusText();
    }
  }, 2000);
})();
