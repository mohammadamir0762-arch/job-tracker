// Offscreen page (never shown). The background asks it to load a site's
// "My applications" page in a hidden frame; content.js reads that frame.
// No tabs or windows are opened, and nothing here talks to any server itself.

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target !== 'reader' || sender.id !== chrome.runtime.id || sender.tab) return false;
  if (msg.type === 'open' && /^r\d+$/.test(msg.id) && /^https?:\/\//.test(msg.url)) {
    document.querySelector(`iframe[name="it-reader:${msg.id}"]`)?.remove();
    const frame = document.createElement('iframe');
    frame.name = 'it-reader:' + msg.id;
    // No popups and no taking over this page.
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
    frame.style.cssText = 'width:1366px;height:900px;border:0';
    frame.src = msg.url;
    document.body.append(frame);
    sendResponse({ ok: true });
  } else if (msg.type === 'close') {
    document.querySelector(`iframe[name="it-reader:${msg.id}"]`)?.remove();
    sendResponse({ ok: true, left: document.querySelectorAll('iframe').length });
  } else if (msg.type === 'list') {
    sendResponse({ ids: [...document.querySelectorAll('iframe')].map((f) => f.name.split(':')[1]) });
  } else {
    return false;
  }
  return false;
});
