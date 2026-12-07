// ---------- Console capture and page dialogs (agent tabs only) ----------
// A small hook in the page's own JavaScript world keeps the last 500 console messages and
// uncaught errors. It is injected only into agent tabs, never into the user's other tabs.
//
// The same hook answers alert / confirm / prompt itself. A real dialog would freeze the page,
// and every later tool call on that tab would time out. alert is acknowledged; confirm and
// prompt are cancelled, unless the action that opened them carried the user's confirm: true
// (then confirm returns true and prompt its default value). Each dialog is reported in the
// result of the action that opened it, and logged as level "dialog".

function consoleHook() {
  if (window.__mbmConsole) return;
  const buf = [];
  buf.dialogs = []; // not yet reported to the agent
  buf.accept = false; // set only around an action the user confirmed
  Object.defineProperty(window, '__mbmConsole', { value: buf, enumerable: false });
  // Wrapped functions print like the originals, so pages that check console.log.toString() see no change.
  const nativeText = Function.prototype.toString;
  const wrap = (fn, orig) => {
    try { Object.defineProperty(fn, 'toString', { value: () => nativeText.call(orig), configurable: true }); } catch {}
    return fn;
  };
  const fmt = (a) => {
    try {
      if (typeof a === 'string') return a;
      if (a === undefined) return 'undefined';
      if (a instanceof Error) {
        // Chromium's stack starts with "Name: message"; Firefox's is only the frames.
        const head = `${a.name}: ${a.message}`;
        const stack = String(a.stack || '');
        return stack.startsWith(head) ? stack : `${head}\n${stack}`.trim();
      }
      if (typeof a === 'function') return `[function ${a.name || 'anonymous'}]`;
      if (a && typeof a === 'object' && a.nodeType) return `<${String(a.nodeName).toLowerCase()}>`;
      const s = JSON.stringify(a);
      return s === undefined ? String(a) : s.slice(0, 2000);
    } catch {
      try { return String(a); } catch { return '[unprintable]'; }
    }
  };
  const push = (level, args) => {
    buf.push({ level, t: Date.now(), text: args.map(fmt).join(' ').slice(0, 2000) });
    if (buf.length > 500) buf.splice(0, buf.length - 500);
  };
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    const orig = console[level];
    if (typeof orig !== 'function') continue;
    console[level] = wrap(function (...args) {
      push(level, args);
      return orig.apply(this, args);
    }, orig);
  }
  const dialog = (kind, message, answer) => {
    const text = String(message ?? '').slice(0, 500);
    const outcome = kind === 'alert' ? 'acknowledged' : answer === false || answer === null ? 'cancelled' : 'accepted';
    buf.dialogs.push({ kind, text, outcome });
    if (buf.dialogs.length > 20) buf.dialogs.shift();
    push('dialog', [`${kind} (${outcome}): ${text}`]);
    return answer;
  };
  const origAlert = window.alert;
  const origConfirm = window.confirm;
  const origPrompt = window.prompt;
  window.alert = wrap(function alert(message) { dialog('alert', message); }, origAlert);
  window.confirm = wrap(function confirm(message) { return dialog('confirm', message, buf.accept === true); }, origConfirm);
  window.prompt = wrap(function prompt(message, value) {
    return dialog('prompt', message, buf.accept === true ? String(value ?? '') : null);
  }, origPrompt);
  addEventListener('error', (e) => {
    if (e instanceof ErrorEvent) push('error', [e.error || `${e.message} (${e.filename}:${e.lineno})`]);
    else if (e.target && e.target !== window) push('error', [`failed to load ${e.target.src || e.target.href || e.target.tagName}`]);
  }, true);
  addEventListener('unhandledrejection', (e) => push('error', ['Unhandled promise rejection:', e.reason]));
}

function readConsole(clear) {
  const b = window.__mbmConsole;
  if (!b) return null;
  const entries = JSON.parse(JSON.stringify(b));
  if (clear) b.length = 0;
  return { url: location.href, entries };
}

async function hookConsole(tabId, frameId) {
  try {
    await chrome.scripting.executeScript({
      target: frameId == null ? { tabId, allFrames: true } : { tabId, frameIds: [frameId] },
      world: 'MAIN', injectImmediately: true, func: consoleHook,
    });
  } catch {} // not a web page yet, or no site access
}

// Runs in the page: arm (true) or disarm (false) dialog acceptance, and take the dialogs
// shown since the last call.
function dialogControl(accept) {
  const b = window.__mbmConsole;
  if (!b || !b.dialogs) return [];
  b.accept = accept === true;
  return b.dialogs.splice(0).map((d) => ({ kind: d.kind, text: d.text, outcome: d.outcome }));
}

async function dialogControlAll(tabId, accept) {
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true }, world: 'MAIN', func: dialogControl, args: [accept],
    });
    return res.flatMap((r) => (Array.isArray(r?.result) ? r.result : []));
  } catch {
    return []; // the page is between loads
  }
}

// Wraps an action that can open alert / confirm / prompt. When the user confirmed the action,
// the page's own "Are you sure?" confirm is accepted too; otherwise it is cancelled.
// Dialogs the action opened are added to its result.
async function withDialogs(tabId, confirmed, action) {
  if (confirmed === true) await dialogControlAll(tabId, true);
  let result;
  try {
    result = await action();
  } finally {
    const shown = await dialogControlAll(tabId, false);
    if (shown.length && typeof result === 'string') {
      result += '\n' + shown.map((d) => `Page ${d.kind} (${d.outcome}): "${d.text}"`).join('\n');
    }
  }
  return result;
}

// ---------- Network capture (agent tabs only) ----------
// Observes requests with webRequest (read only, nothing is blocked or changed). Requests from
// the user's own tabs are ignored on arrival. Keeps the last 300 per agent tab, saved to session storage
// every 2 seconds so an extension restart (the browser suspends idle workers) does not lose them.

const NET_MAX = 300;
const netLog = new Map(); // tabId -> [{ method, url, type, t, status, error, ms }]
const netById = new Map(); // requestId -> entry, until the request finishes
let netDirty = false;

async function restoreNet() {
  const { netLog: saved } = await store.get({ netLog: {} }).catch(() => ({ netLog: {} }));
  for (const [id, list] of Object.entries(saved || {})) {
    const tabId = Number(id);
    // Requests that arrived before the restore come after the saved ones.
    if (ownedCache.has(tabId) && Array.isArray(list)) netLog.set(tabId, [...list, ...(netLog.get(tabId) || [])].slice(-NET_MAX));
  }
}
setInterval(() => {
  if (!netDirty || !ownedLoaded) return;
  netDirty = false;
  const out = {};
  for (const [id, list] of netLog) if (ownedCache.has(id)) out[id] = list;
  store.set({ netLog: out }).catch(() => {});
}, 2000);

function netEvent(kind, d) {
  if (!ownedLoaded) {
    // Only agent tabs are kept once the tab list is known; until then hold a few events.
    if (d.tabId >= 0 && earlyNet.length < 500) earlyNet.push([kind, d]);
    return;
  }
  if (kind === 'start') {
    if (!ownedCache.has(d.tabId)) return;
    const e = { method: d.method, url: d.url, type: d.type, t: d.timeStamp, status: null, error: null, ms: null };
    let list = netLog.get(d.tabId);
    if (!list) netLog.set(d.tabId, (list = []));
    list.push(e);
    if (list.length > NET_MAX) list.splice(0, list.length - NET_MAX);
    netById.set(d.requestId, e);
    netDirty = true;
    if (netById.size > 2000) netById.delete(netById.keys().next().value);
    return;
  }
  const e = netById.get(d.requestId);
  if (!e) return;
  netById.delete(d.requestId);
  e.status = d.statusCode ?? null;
  e.error = d.error || null;
  e.ms = Math.round(d.timeStamp - e.t);
  netDirty = true;
}

if (chrome.webRequest) {
  const filter = { urls: ['<all_urls>'] };
  chrome.webRequest.onBeforeRequest.addListener((d) => netEvent('start', d), filter);
  // A redirect finishes this entry; the next hop arrives as a new onBeforeRequest.
  chrome.webRequest.onBeforeRedirect.addListener((d) => netEvent('end', d), filter);
  chrome.webRequest.onCompleted.addListener((d) => netEvent('end', d), filter);
  chrome.webRequest.onErrorOccurred.addListener((d) => netEvent('end', d), filter);
}

// A pattern from the agent: a regular expression if it parses, otherwise plain text.
function patternTest(pattern) {
  if (!pattern) return () => true;
  let re;
  try { re = new RegExp(pattern, 'i'); } catch { re = new RegExp(String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
  return (s) => re.test(s);
}
