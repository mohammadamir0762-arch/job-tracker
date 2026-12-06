// Shared by the background worker, the content script and the dashboard.

const STATUSES = ['Applied', 'In review', 'Interview', 'Offer', 'Rejected'];
const STATUS_RANK = { Applied: 0, 'In review': 1, Interview: 2, Offer: 3, Rejected: 3 };

// Sites you can connect. trackerUrl is the site's "My applications" page,
// used for importing and status updates. Sites without one get it found
// automatically. noImport: no list of your applications exists there.
// You can also connect any other website.
const SITE_CATALOG = [
  { id: 'linkedin', name: 'LinkedIn', domains: ['linkedin.com'], trackerUrl: 'https://www.linkedin.com/my-items/saved-jobs/?cardType=APPLIED' },
  { id: 'internshala', name: 'Internshala', domains: ['internshala.com'], trackerUrl: 'https://internshala.com/student/applications' },
  { id: 'indeed', name: 'Indeed', domains: ['indeed.com'], trackerUrl: 'https://myjobs.indeed.com/applied' },
  { id: 'naukri', name: 'Naukri', domains: ['naukri.com'], trackerUrl: 'https://www.naukri.com/myapply/historypage' },
  { id: 'unstop', name: 'Unstop', domains: ['unstop.com'], trackerUrl: 'https://unstop.com/user/registrations/all/all' },
  { id: 'wellfound', name: 'Wellfound (AngelList)', domains: ['wellfound.com'], trackerUrl: 'https://wellfound.com/jobs/applications' },
  { id: 'glassdoor', name: 'Glassdoor', domains: ['glassdoor.com', 'glassdoor.co.in'] },
  { id: 'foundit', name: 'Foundit (Monster)', domains: ['foundit.in'] },
  { id: 'instahyre', name: 'Instahyre', domains: ['instahyre.com'] },
  { id: 'cutshort', name: 'Cutshort', domains: ['cutshort.io'] },
  { id: 'greenhouse', name: 'Greenhouse (company job forms)', domains: ['greenhouse.io'], noImport: true },
  { id: 'lever', name: 'Lever (company job forms)', domains: ['lever.co'], noImport: true },
  { id: 'workday', name: 'Workday (company job forms)', domains: ['myworkdayjobs.com'], noImport: true },
  { id: 'ashby', name: 'Ashby (company job forms)', domains: ['ashbyhq.com'], noImport: true },
  { id: 'smartrecruiters', name: 'SmartRecruiters', domains: ['smartrecruiters.com'] },
  { id: 'workable', name: 'Workable', domains: ['workable.com'] },
  // email: read for status emails (by gmail.js), never for applications.
  { id: 'gmail', name: 'Gmail (status emails)', domains: ['mail.google.com'], email: true, noImport: true },
  { id: 'all', name: 'All other websites', domains: [], all: true },
];

// Whether past applications can be imported from this site.
function canImport(site) {
  if (!site || site.all || site.email || SITE_CATALOG.find((c) => c.id === site.id)?.email) return false;
  return Boolean(site.trackerUrl) || !SITE_CATALOG.find((c) => c.id === site.id)?.noImport;
}

// Whether a saved application came from this connected site. "All other websites"
// owns the applications that no other connected site covers. Added-by-hand ones belong to none.
function appBelongsTo(app, site, sites) {
  const host = app.site;
  if (!host) return false;
  if (!site.all) return hostInSite(host, site);
  return !sites.some((s) => s.id !== site.id && hostInSite(host, s));
}

// The Chrome access a site needs. "*.x.com" also covers x.com itself.
function originsFor(site) {
  return site.all ? ['*://*/*'] : site.domains.map((d) => `*://*.${d}/*`);
}

function hostInSite(host, site) {
  return !site.all && site.domains.some((d) => host === d || host.endsWith('.' + d));
}

function connectedSiteFor(sites, host) {
  return sites.find((s) => hostInSite(host, s));
}

// "linkedin.com/my-items/saved-jobs" from a status page link, to recognise that page.
function trackerMatch(url) {
  try {
    const u = new URL(url);
    return (u.hostname.replace(/^www\./, '') + u.pathname).replace(/\/$/, '');
  } catch {
    return '';
  }
}

// Reads "naukri.com" or a full link typed into the site search.
function parseSiteInput(text) {
  let t = (text || '').trim();
  if (!t.includes('.') || /\s/.test(t)) return null;
  if (!/^https?:\/\//i.test(t)) t = 'https://' + t;
  try {
    const u = new URL(t);
    const domain = u.hostname.replace(/^www\./, '').toLowerCase();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(domain)) return null;
    return { domain, url: u.pathname.length > 1 ? u.href : '' };
  } catch {
    return null;
  }
}

// Status words on list pages and badges. Checked in order: the first rule that matches wins.
// Not statuses (give null): "No longer accepting applications" (the job closed),
// "Withdrawn", "Archived", "Completed", "Expired", "Closed".
const STATUS_RULES = [
  ['Rejected', /not selected|rejected|not moving forward|no longer (being )?consider|no longer (under|in) consideration|unfortunately|position (has been )?filled|application declined|\bdeclined\b|not shortlisted|not hired|disqualified|not qualified|did not qualify|\beliminated\b|\bregret\b|\bunsuccessful\b|not progressed|not (been )?(taken|moved) forward|not a (good )?(fit|match)|not suitable|not interested|not considered|not proceeding|not accepted/],
  // "Selected for interview" / "for the next round" is a step, not an offer.
  ['Interview', /(selected|shortlisted|invited|called) for (an? |the )?interview|interview (scheduled|round)|phone screen|(hr|technical|final|managerial) (round|interview)/],
  ['In review', /(selected|shortlisted|qualified|moved|promoted) (for|to|in) (the )?next (round|stage)|qualified for (the )?round|cleared (the )?round|assignment (received|sent)|under evaluation/],
  // Not "job offer" / "pre-placement offer" (perks of a job ad), not "if selected".
  ['Offer', /(?<!\b(job|placement|ppo|full[- ]time|with|with an?) )\boffer(ed)?\b(?! (upon|on|after|based))|\bhired\b|(?<!\b(if|be|get|gets|getting|once|when|are|were|being|will|not) )\bselected\b/],
  ['Interview', /interview/],
  ['In review', /shortlisted|under review|in review|in consideration|under consideration|under screening|\bscreening\b|application viewed|resume viewed|\bviewed\b|\bseen\b|(?<!not (yet )?)\breviewed\b|resume downloaded|in progress|in process|under process|on hold|waitlist(ed)?|wait list(ed)?|in conversation|\binterested\b|assessment|assignment|test pending|\bqualified\b|next round|\bround \d/],
  ['Applied', /\bapplied\b|submitted|application (sent|received)|\bpending\b|awaiting (review|response)/],
];

// Job boards: their domain name is not the company's name.
const JOB_BOARDS = /linkedin|indeed|internshala|naukri|glassdoor|unstop|wellfound|angel|monster|foundit|shine|instahyre|cutshort|hirect|apna/;

function norm(s) {
  return (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function detectStatus(text) {
  const t = norm(text);
  for (const [status, re] of STATUS_RULES) if (re.test(t)) return status;
  return null;
}

// Only move a status forward, and never change a final one.
function isUpgrade(oldStatus, newStatus) {
  if (oldStatus === newStatus || isFinal(oldStatus)) return false;
  return (STATUS_RANK[newStatus] ?? -1) > (STATUS_RANK[oldStatus] ?? -1);
}

function isFinal(status) {
  return status === 'Offer' || status === 'Rejected';
}

// ---------- statuses written in sentences (emails, notifications, banners) ----------
// Only clear, personal news about your own application counts. Job ads ("shortlisted
// candidates will be contacted"), job alerts and plain "applied" give nothing.

// Sentences about everyone, or about what may happen later: not news about you.
const GENERIC_STATUS_TEXT_RE = new RegExp([
  /\b(shortlisted|selected|eligible|interested|successful|qualified|suitable|potential|deserving|final) (candidates?|applicants?|students?|ones|profiles?)\b/,
  /\b(candidates?|applicants?|students?) (who|will|shall|must|may|can|should|that|selected|shortlisted|need)\b/,
  /\bif (you are|you're|you get|you have been|selected|shortlisted|chosen)\b/,
  /\b(once|after|when|as soon as) (you are |you're |you get )?(selected|shortlisted|hired)\b/,
  /\b(once|after|when|as soon as) we('ve| have)? (reviewed|review|receive|go through)\b/,
  /\bwill be (contacted|notified|called|invited|informed|shortlisted|selected|shared|sent|communicated|conducted)\b/,
  /\b(interview|selection|hiring|recruitment|application) (process|procedure)\b/,
  /\brounds? of (interviews?|selection|assessment)\b/,
  /\bapply (now|today|here|before)\b/,
  /\b(jobs?|internships?|opportunities|openings) (for you|matching|recommended|you may like|based on your)\b/,
  /\b(job|internship) alerts?\b/,
  /\brecommended for you\b|\bsimilar (jobs|internships|roles)\b|\bwho can apply\b|\bskills? required\b|\bnumber of openings\b/,
].map((r) => r.source).join('|'));

// [status, pattern] for one sentence (lower case). "Selected / hired" patterns of
// Offer are skipped in sentences about a step (interview, next round, test).
const STATUS_SENTENCE_RULES = [
  ['Rejected', /\bwe regret to (inform|let you know|tell|share|say)\b/],
  ['Rejected', /\bregret(fully)?,? (to inform|that we|we (are|will|cannot|can't|have))\b/],
  ['Rejected', /\b(you|your (application|candidature|candidacy|profile|resume|cv|submission))( (for|to|at|with) [^.]{1,80}?)? (has|have|was|were|is|are|had)( not|n't)( been)? (selected|shortlisted|successful|accepted|chosen|progressed|moved forward|taken forward|considered further)\b/],
  ['Rejected', /\byour (application|candidature|candidacy|profile|resume|cv|submission)( (for|to|at|with) [^.]{1,80}?)? (has been|was|is|have been|got) (rejected|declined|unsuccessful|turned down|not selected|not shortlisted|not taken forward)\b/],
  ['Rejected', /\b(unfortunately|sadly|regrettably)\b.{0,200}?\b(not (been )?(selected|shortlisted|successful|chosen)|not (be )?(moving|move|proceeding|proceed|progressing|progress|going|go)( forward| ahead| further)?|not able to (offer|move|proceed|progress|take)|unable to (offer|move|proceed|progress|take)|other candidates?|another candidate|unsuccessful|decided not to|(will|would) not be (moving|taking|proceeding|progressing)|position (has been|was|is) (filled|closed)|no longer (being )?consider)/],
  ['Rejected', /\b(decided|chosen|chose|opted|decide|choose) to (move|go|proceed|continue|progress|pursue)( forward| ahead)? with (other|another|different|a different) (candidates?|applicants?|profiles?)\b/],
  ['Rejected', /\b(move|moving|proceed|proceeding|go|going|continue|continuing|pursue|pursuing)( forward| ahead)? with (other|another) (candidates?|applicants?)\b/],
  ['Rejected', /\bnot (to |be )?(move|moving|proceed|proceeding|progress|progressing|go|going) (forward|ahead|further) with your (application|candidacy|candidature|profile)\b/],

  // Not "pleased to offer you a great work culture / the opportunity to learn" (job ads).
  ['Offer', /\b(pleased|happy|delighted|excited|thrilled|glad) to (offer you (the|this|an?|our) (\w+ ){0,4}(position|role|internship|job|post|offer)\b|extend (to you )?(you )?(an|the|this|our) (\w+ )?offer|make you an offer)/],
  ['Offer', /\b(your|attached|enclosed|find|sending|sent|released|issued|here is|here's|sign|accept) (the |your |an |our )?(internship |job )?offer letter\b/],
  ['Offer', /\bcongratulations?\b.{0,40}?\bon (your )?(new )?(offer|selection|being selected|being hired|getting selected)\b/],
  ['Offer', /\bcongratulations?\b.{0,150}?\b(you('ve| have)? been|you are|you're|you got) (selected|hired|chosen)\b/],
  ['Offer', /\b(you('ve| have) been|you are|you're) (selected|hired|chosen) (for|as) (the |an? |our )?(\w+ ){0,6}(intern|internship|position|role|job|program|programme|post|opening|opportunity)\b/],
  ['Offer', /\b(pleased|happy|delighted|excited|glad) to (inform|let) you (know )?that you('ve| have)? been (selected|hired|chosen)\b/],

  ['Interview', /\b(invite|invites|invited|inviting|invitation)( you)? (to|for) (an? |the |your )?(\w+ ){0,3}interview/],
  ['Interview', /\b(we('d| would) like to|we want to|we wish to|we'd love to|would like to|like to|pleased to|happy to|glad to) (schedule|set up|arrange|book|invite you (to|for)|have)\b[^.]{0,60}?\binterview/],
  ['Interview', /\b(you|your (application|profile|candidature|candidacy|resume|cv))( (for|to|at) [^.]{1,80}?)? (have|has) been (selected|shortlisted|invited|called|moved forward|chosen) for (an? |the |your )?(\w+ ){0,3}interview/],
  ['Interview', /\byour (\w+ ){0,2}interview (has been |is |was )?(scheduled|confirmed|booked|rescheduled|fixed)\b/],
  ['Interview', /^(\W*)(\w+ ){0,3}interview (has been |is )?(scheduled|confirmed|booked|rescheduled)\b/],
  ['Interview', /\binterview (invitation|invite|call letter|confirmation)\b/],
  ['Interview', /\b(please |kindly )?(schedule|book|pick|choose|select|confirm) (your |an |the )?(\w+ )?interview (slot|time|date)\b/],

  ['In review', /\byour (application|candidature|candidacy|resume|cv|submission)( (for|to|at|with) [^.]{1,80}?)? (has been|was|is being|is now|is|got|have been) (viewed|seen|reviewed|opened|downloaded|shortlisted|forwarded|moved forward|under review|in review|being reviewed|under consideration|in process|on hold|progressed|qualified)\b/],
  ['In review', /\b(you('ve| have) been|you are|you're|you have) (shortlisted|qualified|moved forward|progressed|advanced|promoted)\b/],
  ['In review', /\byou('ve| have)? (qualified|cleared|passed|made it) (for |to |through )?(the |this )?(next |first |second |third |\w+ )?(round|stage|level)\b/],
  ['In review', /\b(moved|progressed|advanced|promoted|qualified|selected|shortlisted)( you)? (to|for|in|into) (the )?(next|further|following) (round|stage|step|level)\b/],
  ['In review', /\b(viewed|reviewed|downloaded|opened|checked|seen|shortlisted) your (application|resume|cv)\b/],
  ['In review', /\b(assessment|assignment|online test|coding test|coding challenge|aptitude test|test|task|case study) (link|invitation|invite)\b|\b(assessment|assignment|test|coding challenge|task) (has been|is) (sent|shared|assigned|live|available|ready)\b/],
  ['In review', /\b(invite|invited|inviting) you to (take|complete|attempt|appear for|participate in|submit) (an? |the |our |this )?(\w+ ){0,3}(assessment|assignment|test|challenge|task)\b/],
];

// "Pvt. Ltd." must not end a sentence.
const ABBREV_DOT_RE = /\b(pvt|ltd|inc|co|corp|llc|llp|mr|mrs|ms|dr|st|no|jr|sr|etc|vs|e\.g|i\.e)\./gi;
const STEP_WORDS_RE = /\binterview|\bnext (round|stage|step)|\bround ?\d|\bassessment|\bassignment|\btest\b|\bshortlist/;

// The status of your application told in free text (an email, a notification), or null.
function detectStatusSentence(text) {
  const raw = String(text || '').slice(0, 5000).replace(/[’‘`]/g, "'").replace(ABBREV_DOT_RE, '$1');
  const sentences = raw.split(/(?<=[.!?])\s+|\n+|\s[•|]\s/).map(norm).filter((s) => s.length > 3);
  const found = new Set();
  for (const s of sentences) {
    // "Application status: Not selected" / "Status of your application ... changed to Shortlisted"
    const label = s.match(/\b(?:application|your|current|candidate) status\s*(?:is|:|-|–|—|changed to|updated to)\s*:?\s*([a-z][a-z ]{1,40})/)
      || s.match(/\bstatus (?:of|for) your application\b.{0,100}?\b(?:is|has been|was)\s+(?:changed |updated |moved )?(?:to\s+)?:?\s*([a-z][a-z ]{1,40})/);
    if (label) {
      const st = detectStatus(label[1]);
      if (st && st !== 'Applied') found.add(st);
    }
    if (GENERIC_STATUS_TEXT_RE.test(s)) continue;
    const step = STEP_WORDS_RE.test(s);
    for (const [status, re] of STATUS_SENTENCE_RULES) {
      if (!re.test(s)) continue;
      if (status === 'Offer' && step && !/offer/.test(s)) continue;
      found.add(status);
    }
  }
  // Both good and bad news: unclear, so say nothing.
  if (found.has('Rejected') && found.has('Offer')) return null;
  for (const status of ['Rejected', 'Offer', 'Interview', 'In review']) if (found.has(status)) return status;
  return null;
}

// ---------- which saved application a text is about ----------

const COMPANY_SUFFIX_WORDS = new Set(['private', 'pvt', 'limited', 'ltd', 'llp', 'inc', 'incorporated', 'llc', 'corp', 'corporation', 'co', 'company', 'gmbh', 'plc', 'opc', 'pte', 'pty', '&', 'and']);
const ROLE_FILLER_WORDS = new Set(['internship', 'internships', 'intern', 'interns', 'trainee', 'job', 'role', 'position', 'opening', 'work', 'from', 'home', 'remote', 'wfh', 'part', 'full', 'time', 'paid', 'unpaid', 'the', 'a', 'an', 'and', 'of', 'for', 'in', 'at', 'with', 'to', 'on', '&', '-']);
// One-word company names that are everyday words: also need the role in the text.
const COMMON_COMPANY_WORDS = new Set(['career', 'careers', 'data', 'tech', 'digital', 'global', 'cloud', 'labs', 'media', 'group', 'team', 'jobs', 'work', 'hire', 'india', 'solutions', 'services', 'systems', 'software', 'consulting', 'academy', 'learning', 'education', 'foundation', 'ventures', 'capital', 'studio', 'studios', 'design', 'creative', 'marketing', 'health', 'finance', 'quick', 'smart', 'next', 'future', 'bright', 'prime', 'apex', 'alpha', 'beta', 'nova', 'zen', 'growth', 'impact', 'vision', 'unstop', 'internshala', 'linkedin', 'indeed', 'naukri']);

function mentionWords(text) {
  return String(text || '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9&]+/g, ' ').trim();
}

// "Acme Technology Private Limited" → "acme technology". Only legal endings are dropped.
function companyCore(name) {
  let s = String(name || '').toLowerCase().replace(/['’]/g, '');
  s = s.replace(/\.(co\.in|com|in|io|ai|co|org|net|app|tech|dev|xyz)\b/g, ' ').replace(/\([^)]*\)/g, ' ');
  const words = mentionWords(s).split(' ').filter(Boolean);
  while (words.length > 1 && COMPANY_SUFFIX_WORDS.has(words[words.length - 1])) words.pop();
  if (words.length > 1 && words[0] === 'the') words.shift();
  return words.join(' ');
}

// The saved applications a text talks about, best match first: [{ app, score }].
// The company must appear as whole words; the role makes the match stronger.
function findAppsMentioned(text, apps) {
  const t = ' ' + mentionWords(text) + ' ';
  const out = [];
  for (const app of apps || []) {
    const core = companyCore(app.company);
    if (core.length < 3 || !t.includes(' ' + core + ' ')) continue;
    const roleText = mentionWords(app.role);
    const main = roleText.split(' ').filter((w) => w.length > 1 && !ROLE_FILLER_WORDS.has(w));
    const inText = main.filter((w) => t.includes(' ' + w + ' ')).length;
    const fullRole = roleText.length > 2 && t.includes(' ' + roleText + ' ');
    const roleScore = fullRole ? 3 : main.length ? (2 * inText) / main.length : 0;
    const vague = !core.includes(' ') && (core.length <= 3 || COMMON_COMPANY_WORDS.has(core));
    if (vague && !fullRole && roleScore < 1) continue;
    out.push({ app, score: 1 + Math.min(core.length, 30) / 100 + roleScore });
  }
  return out.sort((a, b) => b.score - a.score);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const UNIT_MS = { minute: 6e4, hour: 36e5, day: 864e5, week: 6048e5, month: 2592e6, year: 31536e6 };

// Reads "Applied 3d ago", "2 weeks ago", "2 Dec' 25" or "Dec 2, 2025". Returns a timestamp or null.
function parseAppliedDate(text, now = Date.now()) {
  const t = norm(text);
  const rel = t.match(/(\d+)\s*(months?|mo|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wk|w|years?|yrs?|y)\s+ago\b/);
  if (rel) {
    const u = rel[2];
    const unit = /^mo/.test(u) ? 'month' : /^m/.test(u) ? 'minute' : /^h/.test(u) ? 'hour' : /^d/.test(u) ? 'day' : /^w/.test(u) ? 'week' : 'year';
    return now - Number(rel[1]) * UNIT_MS[unit];
  }
  if (/\btoday\b|just now/.test(t)) return now;
  if (/\byesterday\b/.test(t)) return now - UNIT_MS.day;

  const mon = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
  const dayFirst = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${mon}'?,?\\s*(\\d{4}|\\d{2})?\\b`));
  const monFirst = t.match(new RegExp(`\\b${mon}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s*(\\d{4})?\\b`));
  let day, month, year;
  if (dayFirst) [, day, month, year] = dayFirst;
  else if (monFirst) [, month, day, year] = monFirst;
  else return null;

  const nowDate = new Date(now);
  const y = year ? Number(year.length === 2 ? '20' + year : year) : nowDate.getFullYear();
  let date = new Date(y, MONTHS.indexOf(month), Number(day));
  if (!year && date.getTime() > now) date = new Date(y - 1, MONTHS.indexOf(month), Number(day));
  const ts = date.getTime();
  return Number.isFinite(ts) && ts <= now ? ts : null;
}

function siteOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// A stable id for a job, so the same job is never saved twice.
function jobKey(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    if (host.endsWith('linkedin.com')) {
      const id = (u.pathname.match(/\/jobs\/view\/(\d+)/) || [])[1] || u.searchParams.get('currentJobId');
      if (id) return 'linkedin:' + id;
    }
    if (host.includes('indeed.')) {
      const jk = u.searchParams.get('jk') || u.searchParams.get('vjk');
      if (jk) return 'indeed:' + jk;
    }
    const path = u.pathname.replace(/\/(apply|application|applications\/new)\/?$/i, '').replace(/\/$/, '');
    return host + path;
  } catch {
    return url || '';
  }
}

function canonicalUrl(url) {
  const key = jobKey(url);
  if (key.startsWith('linkedin:')) return `https://www.linkedin.com/jobs/view/${key.slice(9)}/`;
  if (key.startsWith('indeed:')) return `https://www.indeed.com/viewjob?jk=${key.slice(7)}`;
  try {
    const u = new URL(url);
    u.hash = '';
    return u.toString();
  } catch {
    return url || '';
  }
}

function companyFromUrl(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    const first = u.pathname.split('/').filter(Boolean)[0];
    if (/greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|recruitee\.com/.test(host) && first) {
      return pretty(first);
    }
    if (host.endsWith('myworkdayjobs.com')) return pretty(host.split('.')[0]);
    if (JOB_BOARDS.test(host)) return '';
    const parts = host.split('.');
    const name = parts.length > 2 && parts.at(-2).length <= 3 ? parts.at(-3) : parts.at(-2);
    return pretty(name || '');
  } catch {
    return '';
  }
}

function pretty(slug) {
  return slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// "Data Analyst Internship" and "Data Analyst Intern" are the same role.
function roleCore(role) {
  return mentionWords(role).split(' ').filter((w) => w.length > 1 && !ROLE_FILLER_WORDS.has(w)).join(' ');
}

// The same application seen twice: same company (legal ending ignored) and same role.
function sameApplication(app, company, role) {
  if (norm(app.company) === norm(company) && norm(app.role) === norm(role)) return true;
  const c = companyCore(company);
  const r = roleCore(role);
  return Boolean(c && r) && companyCore(app.company) === c && roleCore(app.role) === r;
}

// Button-like link text ("View feedback", "Complete", "Start chat"), not a job title.
const ACTION_LABEL_RE = /^(view|see|open|complete|continue|start|resume|submit|review|edit|update|withdraw|chat|message|feedback|details|know more|read more|learn more|take|attempt|apply|track|download|upload|share|save|remove|delete|cancel|go to|click here|here|more)\b/i;
const JOB_TITLE_WORD_RE = /intern|develop|engineer|analyst|design|manag|associate|executive|trainee|assistant|scien|market|sales|writer|editor|consult|research|specialist|officer|lead|coordinator|representative/i;
function isActionLabel(text) {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  if (!t) return true;
  return t.length <= 24 && ACTION_LABEL_RE.test(t) && !JOB_TITLE_WORD_RE.test(t);
}

// Rows that are not applications: "Actions required: Complete", labels, buttons.
function isJunkApplication(company, role) {
  const c = (company || '').trim();
  return /:$/.test(c) || /^(actions? (required|needed)|note|status|deadline|applied on)\b/i.test(c) || isActionLabel(role);
}

// In a hidden frame the extension's reader page opened (never a tab): its id, else null.
function readerFrameId() {
  if (typeof window === 'undefined' || window.top === window) return null;
  try {
    const top = location.ancestorOrigins?.[location.ancestorOrigins.length - 1];
    if (top !== 'chrome-extension://' + chrome.runtime.id) return null;
  } catch {
    return null;
  }
  const m = /^it-reader:(r\d+)$/.exec(window.name || '');
  return m ? m[1] : null;
}

// Lets Node load this file for tests; does nothing in Chrome.
if (typeof module !== 'undefined') {
  module.exports = {
    STATUSES, SITE_CATALOG, norm, detectStatus, isUpgrade, isFinal, siteOf, jobKey, canonicalUrl, companyFromUrl,
    originsFor, hostInSite, connectedSiteFor, canImport, appBelongsTo, trackerMatch, parseSiteInput, parseAppliedDate,
    STATUS_RANK, detectStatusSentence, companyCore, findAppsMentioned, isActionLabel, isJunkApplication, roleCore, sameApplication,
  };
}
