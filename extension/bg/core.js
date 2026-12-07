// Mini Browser MCP extension.
// Connects to the local MCP server over WebSocket and runs its commands.
//
// Guard rails (enforced here, not just by the agent):
// - Agent tabs only: the agent can see and use only tabs it opened (in its tab group, or in its own
//   window), pop-ups those tabs open, and tabs you drag into its group. Your other tabs are never
//   listed, read or changed.
// - Stop: the banner in agent tabs and the popup have a Stop button; every call is refused until Resume.
// - Submit guard: clicks on submit-like buttons (join, submit, pay, delete, ...) and
//   typing with submit are refused unless the call carries confirm: true.
//   The agent must ask you in chat before it sends confirm: true.
// - CAPTCHA guard: when a page shows a CAPTCHA or bot check, clicks, typing and
//   scrolling are refused and reads carry a warning, so the agent stops and asks you.
// - Password fields are never typed into, and their values are never shown.
// - run_js (arbitrary page JavaScript) is refused unless the call carries confirm: true.
// - Console and network capture run only in agent tabs.
// - Page dialogs (alert / confirm / prompt) in agent tabs never freeze the page: confirm and prompt
//   are cancelled unless the action that opened them carried confirm: true.
// - Only http and https pages can be opened (no javascript:, file:, data:, about: or browser pages).
// - Private windows are never used ("incognito": "not_allowed" in the manifest).

// Each agent session runs its own server on the first free port from PORT to PORT + PORT_COUNT - 1.
// The extension keeps a connection to every one of them.
const PORT = 8765;
const PORT_COUNT = 10;

// Firefox and Zen expose Firefox-only APIs (tabs.captureTab) on `browser`.
const FF = globalThis.browser && globalThis.browser.tabs && globalThis.browser.tabs.captureTab ? globalThis.browser : null;

// Site access. Firefox MV3 does not grant <all_urls> until the user allows it.
const ALL_SITES = { origins: ['<all_urls>'] };
async function hasSiteAccess() {
  try { return await chrome.permissions.contains(ALL_SITES); } catch { return true; }
}
async function requireSiteAccess() {
  if (!(await hasSiteAccess())) {
    throw new Error('Site access is off. Click the Mini Browser MCP icon in the toolbar and allow access to all websites, then retry.');
  }
}

const RISKY_WORDS =
  '\\b(submit|send|post|publish|join|apply|enrol+|confirm|pay|buy|purchase|checkout|order|' +
  'delete|remove|sign ?up|register|create account|accept|agree|subscribe|withdraw|transfer|' +
  'connect|link account|authori[sz]e|allow|upload|claim|save)\\b';

// Firefox and Zen load the background scripts one after another, and promises can settle in between:
// start-up work that calls into later files waits for this (start.js, the last file, resolves it).
let markLoaded;
const scriptsLoaded = new Promise((resolve) => { markLoaded = resolve; });

// One connection per server port. Several browsers can run the extension at once: each server puts one
// browser in control and the rest on standby, and tells us which with {"type":"state"} messages.
const conns = new Map(); // port -> { port, ws, open, active, id, others, sid, agent, retry }
let pingTimer = null;

function connectAll() {
  for (let i = 0; i < PORT_COUNT; i++) connectPort(PORT + i);
}

function connectPort(port) {
  let c = conns.get(port);
  if (!c) conns.set(port, (c = { port, ws: null, open: false, active: false, id: null, others: [], sid: null, agent: null, retry: 0 }));
  if (c.ws && (c.ws.readyState === WebSocket.CONNECTING || c.ws.readyState === WebSocket.OPEN)) return;
  clearTimeout(c.retry);
  let ws;
  try {
    ws = new WebSocket(`ws://127.0.0.1:${port}`);
  } catch {
    return;
  }
  c.ws = ws;
  ws.onopen = async () => {
    c.open = true;
    // caps.debugger tells the server whether this browser has the DevTools protocol (Chromium) or
    // needs the Firefox / Zen fallbacks (for example, upload_file then gets the file bytes inline).
    ws.send(JSON.stringify({ type: 'hello', name: await browserName(), caps: { debugger: !!chrome.debugger } }));
    setBadge();
    if (!pingTimer) {
      // WebSocket traffic keeps the Chrome service worker alive. Firefox and Zen suspend idle
      // event pages, so also make a cheap extension API call, which resets that idle timer.
      pingTimer = setInterval(() => {
        for (const x of conns.values()) if (x.open && x.ws?.readyState === WebSocket.OPEN) x.ws.send('{"type":"ping"}');
        chrome.runtime.getPlatformInfo().catch(() => {});
      }, 20000);
    }
  };
  ws.onmessage = (ev) => onServerMessage(c, ws, ev);
  ws.onclose = (ev) => {
    if (c.ws !== ws) return;
    const wasOpen = c.open;
    Object.assign(c, { ws: null, open: false, active: false, others: [] });
    if (wasOpen) {
      setBadge();
      pruneSessions();
    }
    // 4001: another agent session took this port over; its server is listening already.
    c.retry = setTimeout(() => connectPort(port), ev.code === 4001 ? 400 : wasOpen ? 1000 : 3000);
  };
  ws.onerror = () => {}; // onclose follows
}

async function onServerMessage(c, ws, ev) {
  let msg;
  try { msg = JSON.parse(ev.data); } catch { return; }
  // Servers before 0.8 send no session id: the port stands for the session.
  const sid = typeof msg.session === 'string' && msg.session ? msg.session : c.sid || `port:${c.port}`;
  const agent = typeof msg.agent === 'string' && msg.agent.trim() ? msg.agent.trim().slice(0, 40) : null;
  if (msg.type === 'state') {
    c.active = msg.active === true;
    c.id = msg.id ?? null;
    c.others = Array.isArray(msg.others) ? msg.others : [];
    c.sid = sid;
    if (agent) c.agent = agent;
    await getSession(sid, c.agent);
    setBadge();
    return;
  }
  if (msg.type) return;
  const reply = (m) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: msg.id, ...m })); };
  if (!c.active) {
    reply({ error: 'This browser is on standby; another browser is in control.' });
    return;
  }
  c.sid = sid;
  if (agent) c.agent = agent;
  try {
    const S = await getSession(sid, c.agent);
    reply({ result: await runWithActivity(S, msg.method, msg.params || {}) });
  } catch (e) {
    reply({ error: String(e?.message || e) });
  }
}

const openConns = () => [...conns.values()].filter((c) => c.open);
// A session is stopped while its banner says so; any stopped live session shows STOP on the badge.
const anyStopped = () => {
  const live = liveSessions();
  return [...sessions.values()].some((s) => s.stopped && live.has(s.sid));
};

async function setBadge() {
  notifyPopup();
  const open = openConns();
  if (!open.length) {
    chrome.action.setBadgeText({ text: '' });
    chrome.action.setTitle({ title: 'Mini Browser MCP: waiting for an agent' });
    return;
  }
  if (!open.some((c) => c.active)) {
    chrome.action.setBadgeText({ text: 'WAIT' });
    chrome.action.setBadgeBackgroundColor({ color: '#6e7781' });
    chrome.action.setTitle({ title: 'Mini Browser MCP: standby, another browser is in control. Click to switch.' });
    return;
  }
  if (sitePrompts.size) {
    chrome.action.setBadgeText({ text: 'ASK' });
    chrome.action.setBadgeBackgroundColor({ color: '#b54708' });
    chrome.action.setTitle({ title: 'Mini Browser MCP: an agent asks to act on a site. Click to answer.' });
  } else if (anyStopped()) {
    chrome.action.setBadgeText({ text: 'STOP' });
    chrome.action.setBadgeBackgroundColor({ color: '#b54708' });
    chrome.action.setTitle({ title: 'Mini Browser MCP: you stopped an agent. Click to resume.' });
  } else if (await hasSiteAccess()) {
    chrome.action.setBadgeText({ text: 'ON' });
    chrome.action.setBadgeBackgroundColor({ color: '#1a7f37' });
    const n = new Set(open.map((c) => c.sid)).size;
    chrome.action.setTitle({ title: `Mini Browser MCP: ${n} agent session${n === 1 ? '' : 's'} connected` });
  } else {
    chrome.action.setBadgeText({ text: '!' });
    chrome.action.setBadgeBackgroundColor({ color: '#b54708' });
    chrome.action.setTitle({ title: 'Mini Browser MCP: connected, but site access is off. Click to allow.' });
  }
}

async function browserName() {
  try { if (navigator.brave && await navigator.brave.isBrave()) return 'Brave'; } catch {}
  const ua = navigator.userAgent;
  if (FF) {
    // Forks such as Floorp or Waterfox may report their own name here. Zen 1.x reports "Firefox"
    // and a plain Firefox user agent, so it is listed as Firefox unless its user agent says Zen.
    try {
      const info = await FF.runtime.getBrowserInfo();
      if (info?.name && info.name !== 'Firefox') return info.name.slice(0, 40);
    } catch {}
    return /\bZen\b/i.test(ua) ? 'Zen' : 'Firefox';
  }
  const brands = (navigator.userAgentData?.brands || []).map((b) => b.brand);
  if (brands.includes('Microsoft Edge') || /Edg\//.test(ua)) return 'Edge';
  if (brands.includes('Opera') || /OPR\//.test(ua)) return 'Opera';
  if (brands.includes('Vivaldi') || /Vivaldi/.test(ua)) return 'Vivaldi';
  return 'Chrome';
}

function notifyPopup() {
  chrome.runtime.sendMessage({ cmd: 'state-changed' }).catch(() => {}); // fails when no popup is open
}

// Wake up and retry while no server is running.
chrome.alarms.create('reconnect', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connectAll);
chrome.runtime.onStartup.addListener(connectAll);
chrome.runtime.onInstalled.addListener(connectAll);

// The toolbar popup (popup.html) and the banner in agent tabs talk to the extension through these.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  (async () => {
    await ownedReady;
    // From an agent tab: the banner or the site prompt. Web pages cannot send these (only the
    // extension's own scripts reach runtime messaging), and only for the session that owns that tab.
    const fromTab = sender.tab ? sessionOfTab(sender.tab.id) : null;
    if (sender.tab && !fromTab) return null;
    switch (msg?.cmd) {
      case 'status': {
        const live = liveSessions();
        const list = [...sessions.values()].filter((s) => live.has(s.sid)).map((s) => {
          const c = openConns().find((x) => x.sid === s.sid);
          return {
            sid: s.sid, label: s.label, color: s.color, stopped: s.stopped, tabs: s.owned.length,
            port: c?.port, active: !!c?.active, others: c?.others || [],
          };
        });
        return {
          connected: openConns().length > 0, name: await browserName(), siteAccess: await hasSiteAccess(),
          tabMode: await tabMode(), canGroup: !!chrome.tabs.group, sessions: list,
          sites: await siteStatus(),
        };
      }
      case 'stop':
      case 'resume': {
        const targets = fromTab ? [fromTab] : msg.sid ? [sessions.get(msg.sid)].filter(Boolean) : [...sessions.values()];
        for (const S of targets) await setStopped(S, msg.cmd === 'stop');
        return { ok: true };
      }
      case 'tab-mode':
        if (sender.tab) return null;
        await chrome.storage.local.set({ tabMode: msg.mode === 'window' ? 'window' : 'group' });
        return { ok: true };
      case 'activate':
      case 'release': {
        if (sender.tab) return null;
        const c = conns.get(Number(msg.port));
        if (c?.open) c.ws.send(JSON.stringify({ type: msg.cmd }));
        return { ok: true };
      }
      case 'reconnect':
        connectAll();
        setBadge();
        return { ok: true };
      default:
        return handleSiteMessage(msg, sender, fromTab);
    }
  })().then(sendResponse, () => sendResponse(null));
  return true; // answer asynchronously
});
chrome.permissions.onAdded?.addListener(() => setBadge());
chrome.permissions.onRemoved?.addListener(() => setBadge());
