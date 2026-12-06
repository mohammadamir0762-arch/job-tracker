// Runs on Gmail only after you connect Gmail in the Sites tab. It reads the
// emails Gmail is showing (the list, and an opened email) and passes the ones
// that sound like an application update ("we regret to inform you", "you have
// been shortlisted", "interview") to the tracker, which matches them to your
// applications. Nothing leaves this computer, and it never clicks anything.
(() => {
  if (window.__internshipTrackerGmail) return;
  // The top page, or the extension's hidden reader frame; never Gmail's own frames.
  const READER_ID = readerFrameId();
  if (window.top !== window && !READER_ID) return;
  window.__internshipTrackerGmail = true;

  const sent = new Set(); // rows and emails already looked at on this page
  const base = location.origin + location.pathname; // e.g. https://mail.google.com/mail/u/0/

  const clean = (s, n = 3000) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const isUpdate = (text) => typeof detectStatusSentence === 'function' && Boolean(detectStatusSentence(text));

  function send(msg) {
    try {
      return chrome.runtime.sendMessage(READER_ID ? { ...msg, readerId: READER_ID } : msg).catch(() => null);
    } catch {
      return Promise.resolve(null); // the extension was reloaded: this page is stale
    }
  }

  // The list of emails (inbox, a label or search results).
  function readRows() {
    const items = [];
    for (const row of document.querySelectorAll('tr.zA')) {
      const who = row.querySelector('.yW [email], .yP[email], .zF[email]');
      const from = clean(who?.getAttribute('name') || who?.innerText || row.querySelector('.yW')?.innerText, 120);
      const subject = clean(row.querySelector('.bog')?.innerText, 200);
      const snippet = clean(row.querySelector('.y2')?.innerText, 400).replace(/^[-–—\s]+/, '');
      const thread = row.querySelector('[data-legacy-thread-id]')?.getAttribute('data-legacy-thread-id') || '';
      const at = Date.parse(row.querySelector('td.xW span[title], .xW [title]')?.getAttribute('title') || '') || null;
      if (!subject && !snippet) continue;
      items.push({
        key: `row|${thread}|${from}|${subject}|${snippet}`,
        from,
        subject,
        text: clean(`${subject} ${snippet}`),
        at,
        url: /^[\w-]+$/.test(thread) ? `${base}#all/${thread}` : location.href,
      });
    }
    // Gmail changed its page: fall back to the plain text of each row.
    if (!items.length) {
      for (const row of document.querySelectorAll('[role="main"] [role="row"]')) {
        const text = clean(row.innerText, 600);
        if (text.length > 10) items.push({ key: 'text|' + text, from: '', subject: '', text, url: location.href });
      }
    }
    return items;
  }

  // An opened email: every expanded message of the conversation.
  function readOpened() {
    const subject = clean(document.querySelector('h2.hP')?.innerText, 200);
    if (!subject) return [];
    const items = [];
    for (const body of document.querySelectorAll('.a3s')) {
      const box = body.closest('.gs, .adn') || document;
      const who = box.querySelector('.gD[email]');
      const from = clean(who?.getAttribute('name') || who?.innerText, 120);
      const text = clean(body.innerText, 3000);
      if (!text) continue;
      items.push({
        key: `open|${from}|${subject}|${text.slice(0, 300)}`,
        from,
        subject,
        text: clean(`${subject} ${text}`),
        url: location.href,
      });
    }
    return items;
  }

  async function scan() {
    const items = [...readRows(), ...readOpened()].filter((it) => !sent.has(it.key));
    for (const it of items) sent.add(it.key);
    const updates = items.filter((it) => isUpdate(it.text)).map(({ key, ...it }) => ({ ...it, source: 'email' }));
    for (let i = 0; i < updates.length; i += 30) {
      await send({ type: 'statusMentions', items: updates.slice(i, i + 30) });
    }
  }

  // Gmail changes the page all the time: look again at most every 3 seconds.
  let timer = null;
  let last = 0;
  function scanSoon() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      last = Date.now();
      scan();
    }, Math.max(300, last + 3000 - Date.now()));
  }

  addEventListener('hashchange', scanSoon);
  new MutationObserver(scanSoon).observe(document.body || document.documentElement, { childList: true, subtree: true });
  scanSoon();

  // Opened on a search (the tracker's background check): read the results once
  // they are there, then let the tracker close the tab. Your own tabs stay open.
  if (location.hash.startsWith('#search')) {
    (async () => {
      for (let i = 0; i < 3; i++) {
        await new Promise((r) => setTimeout(r, 5000));
        if (document.querySelector('tr.zA, h2.hP')) break;
      }
      await new Promise((r) => setTimeout(r, 1500)); // let the last rows draw
      await scan();
      send({ type: 'gmailDone' });
    })();
  }
})();
