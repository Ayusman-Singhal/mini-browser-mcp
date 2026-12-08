// ---------- Site permissions (like Claude in Chrome) ----------
// Reading a page is always allowed. Acting on it (click, type, fill in forms, keys, drag, upload, scripts)
// needs the user's yes once per site: the tab shows "Let Codex act on example.com?" with Allow (until this
// agent session ends), Always allow, and Block (for this session). The popup shows the same question,
// lists the sites that are always allowed, and can turn the question off.
//
// Only the user can answer: the prompt's buttons take only real clicks, and every tool that could click
// them is itself waiting for the answer. Pages cannot reach the extension's messaging.

const ACTING_TOOLS = new Set(['click', 'type', 'form_input', 'press_keys', 'click_at', 'drag', 'upload_file', 'run_js']);
const ASK_WAIT_MS = 25000;
const sitePrompts = new Map(); // id -> { id, sid, tabId, host, view, waiters: [resolve] }

const VERBS = {
  click: 'click', type: 'type', form_input: 'fill in a form', press_keys: 'press keys', click_at: 'click',
  drag: 'drag', upload_file: 'upload a file', run_js: 'run a script',
};

async function siteSettings() {
  const s = await chrome.storage.local.get({ siteAsk: true, sites: {} });
  return { ask: s.siteAsk !== false, sites: s.sites && typeof s.sites === 'object' ? s.sites : {} };
}

function hostOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname.replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}

// A rule for example.com also covers mail.example.com.
function siteRule(sites, host) {
  for (let h = host; h; ) {
    if (sites[h]) return sites[h];
    const dot = h.indexOf('.');
    if (dot < 0) break;
    h = h.slice(dot + 1);
    if (!h.includes('.')) break; // never a bare top-level domain such as "com"
  }
  return null;
}

async function checkSite(S, tabId, method) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const host = tab && hostOf(tab.url);
  if (!host) return;
  const { ask, sites } = await siteSettings();
  if (siteRule(sites, host) === 'allow' || (S.allowedHosts || []).includes(host)) return;
  if ((S.blockedHosts || []).includes(host)) {
    throw new Error(`BLOCKED: the user said no to ${S.label} acting on ${host}. Do not retry; reading the page still works. ` +
      'Ask the user in chat how to go on.');
  }
  if (!ask) return;
  const answer = await askSite(S, tabId, host, method);
  if (answer === 'block') return checkSite(S, tabId, method); // reports the block
  if (answer !== 'once' && answer !== 'always') {
    throw new Error(`WAITING FOR PERMISSION: the user has not yet allowed ${S.label} to act on ${host}. The browser is asking ` +
      'them now (in the tab and on the extension icon). Tell the user to answer it, then retry this call. ' +
      'Reading the page (page_text, find, read_page, screenshot) works meanwhile.');
  }
}

// Shows the question (or joins one already showing for this session and site) and waits for the answer.
function askSite(S, tabId, host, method) {
  let q = [...sitePrompts.values()].find((x) => x.sid === S.sid && x.host === host);
  if (!q) {
    const id = crypto.randomUUID();
    q = {
      id, sid: S.sid, tabId, host, waiters: [],
      view: {
        id, question: `Let ${S.label} act on ${host}?`,
        why: `It wants to ${VERBS[method] || 'act'} on this site. Allow lets it click, type and fill in forms here until ` +
          'this agent session ends. Reading pages never needs permission.',
      },
    };
    sitePrompts.set(id, q);
    setBadge();
  }
  q.tabId = tabId;
  overlay(tabId, { ...look(S), ask: q.view });
  return new Promise((resolve) => {
    q.waiters.push(resolve);
    setTimeout(() => resolve('timeout'), ASK_WAIT_MS);
  });
}

async function decideSite(id, decision) {
  const q = sitePrompts.get(id);
  if (!q || !['once', 'always', 'block'].includes(decision)) return false;
  sitePrompts.delete(id);
  const S = sessions.get(q.sid);
  if (decision === 'always') {
    const { sites } = await siteSettings();
    sites[q.host] = 'allow';
    await chrome.storage.local.set({ sites });
  } else if (S) {
    const key = decision === 'once' ? 'allowedHosts' : 'blockedHosts';
    S[key] = [...new Set([...(S[key] || []), q.host])];
    await saveSessions();
  }
  overlay(q.tabId, { ask: false }); // not null: Chrome drops null properties from executeScript args
  q.waiters.forEach((resolve) => resolve(decision));
  setBadge();
  return true;
}

// A question for a tab that closes, or a session that ends, is dropped.
function dropPrompts(match) {
  for (const [id, q] of sitePrompts) {
    if (!match(q)) continue;
    sitePrompts.delete(id);
    q.waiters.forEach((resolve) => resolve('timeout'));
  }
  setBadge();
}
chrome.tabs.onRemoved.addListener((id) => dropPrompts((q) => q.tabId === id));

async function siteStatus() {
  const { ask, sites } = await siteSettings();
  return {
    ask,
    allowed: Object.keys(sites).filter((h) => sites[h] === 'allow').sort(),
    prompts: [...sitePrompts.values()].map((q) => ({ id: q.id, host: q.host, label: sessions.get(q.sid)?.label || 'Agent' })),
  };
}

async function handleSiteMessage(msg, sender, fromTab) {
  switch (msg?.cmd) {
    case 'site-decision': {
      const q = sitePrompts.get(msg.id);
      // From a tab, only the prompt shown in that session's own tab can be answered.
      if (!q || (sender.tab && (fromTab?.sid !== q.sid || sender.tab.id !== q.tabId))) return null;
      return { ok: await decideSite(msg.id, msg.decision) };
    }
    case 'site-remove': {
      if (sender.tab) return null;
      const { sites } = await siteSettings();
      delete sites[String(msg.host)];
      await chrome.storage.local.set({ sites });
      return { ok: true };
    }
    case 'site-ask': {
      if (sender.tab) return null;
      await chrome.storage.local.set({ siteAsk: msg.on !== false });
      return { ok: true };
    }
    default:
      return null;
  }
}
