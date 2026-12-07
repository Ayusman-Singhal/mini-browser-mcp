// ---------- Agent sessions and their tabs (kept in session storage so a worker restart keeps them) ----------
// Every agent session (one MCP server: a Claude Code, Codex or OpenCode window...) has its own tabs and its
// own tab group, named after the agent. Sessions run side by side: one cannot see or use another's tabs.
//
// A session is keyed by the id its server sends. When an agent restarts, its new server has a new id: the
// new session adopts the tabs of the old session with the same agent name, if that one is gone.

const store = chrome.storage.session;
const sessions = new Map(); // sid -> { sid, agent, label, color, owned: [], windowId, groupId, last, stopped }

// In-memory copy of every agent tab id (all sessions), for listeners that must answer synchronously
// (network capture sees requests from every tab and drops all but agent tabs at once).
// After a worker restart the copy is empty until session storage answers; network events
// from that short gap are held and replayed, so agent-tab requests are not lost.
const ownedCache = new Set();
let ownedLoaded = false;
const earlyNet = [];

const GROUP_COLORS = ['blue', 'purple', 'cyan', 'green', 'orange', 'pink', 'red', 'yellow'];

function rebuildOwned() {
  ownedCache.clear();
  for (const s of sessions.values()) s.owned.forEach((id) => ownedCache.add(id));
}

const ownedReady = scriptsLoaded.then(() => store.get({ sessions: {} })).then(async ({ sessions: saved }) => {
  for (const [sid, s] of Object.entries(saved || {})) {
    sessions.set(sid, { sid, agent: 'Agent', label: 'Agent', color: 'blue', owned: [], windowId: null,
      groupId: null, last: null, stopped: false, ...s });
  }
  rebuildOwned();
  ownedLoaded = true;
  await restoreNet();
  for (const [kind, d] of earlyNet.splice(0)) netEvent(kind, d);
});

let saving = Promise.resolve();
function saveSessions() {
  rebuildOwned();
  const snapshot = Object.fromEntries([...sessions].map(([sid, s]) => [sid, { ...s }]));
  saving = saving.then(() => store.set({ sessions: snapshot })).catch(() => {});
  return saving;
}

const sessionOfTab = (tabId) => [...sessions.values()].find((s) => s.owned.includes(tabId)) || null;
const sessionOfGroup = (groupId) => (groupId == null || groupId < 0 ? null
  : [...sessions.values()].find((s) => s.groupId === groupId) || null);

// Ids of sessions whose server is connected right now (set in core.js).
const liveSessions = () => new Set([...conns.values()].filter((c) => c.open && c.sid).map((c) => c.sid));

// "Claude Code", or "Claude Code 2" while another live session already has that name.
function uniqueLabel(agent, sid) {
  const live = liveSessions();
  const taken = new Set([...sessions.values()].filter((s) => s.sid !== sid && (live.has(s.sid) || s.owned.length))
    .map((s) => s.label));
  if (!taken.has(agent)) return agent;
  for (let n = 2; ; n++) if (!taken.has(`${agent} ${n}`)) return `${agent} ${n}`;
}

// The session for a server's id, created (or adopted from a finished session of the same agent) when new.
async function getSession(sid, agent) {
  await ownedReady;
  agent = String(agent || '').trim().slice(0, 40) || null;
  let s = sessions.get(sid);
  if (!s) {
    const live = liveSessions();
    const orphan = agent && [...sessions.values()].find((o) => o.agent === agent && !live.has(o.sid) && o.sid !== sid);
    if (orphan) {
      sessions.delete(orphan.sid);
      s = { ...orphan, sid };
    } else {
      const used = new Set([...sessions.values()].map((o) => o.color));
      const color = GROUP_COLORS.find((c) => !used.has(c)) || GROUP_COLORS[sessions.size % GROUP_COLORS.length];
      s = { sid, agent: agent || 'Agent', label: '', color, owned: [], windowId: null, groupId: null, last: null, stopped: false };
    }
    sessions.set(sid, s);
    s.label = uniqueLabel(s.agent, sid);
    await saveSessions();
    renameGroup(s);
  } else if (agent && agent !== s.agent) {
    // The MCP client told its name after the session started (initialize).
    s.agent = agent;
    s.label = uniqueLabel(agent, sid);
    await saveSessions();
    renameGroup(s);
  }
  return s;
}

// Sessions that ended and hold no tabs are forgotten.
async function pruneSessions() {
  const live = liveSessions();
  let changed = false;
  for (const [sid, s] of sessions) {
    if (!live.has(sid) && !s.owned.length) { sessions.delete(sid); changed = true; }
  }
  if (changed) await saveSessions();
}

async function ownTab(S, id) {
  for (const o of sessions.values()) {
    if (o !== S && o.owned.includes(id)) o.owned = o.owned.filter((x) => x !== id);
  }
  if (!S.owned.includes(id)) S.owned.push(id);
  S.last = id;
  await saveSessions();
  hookConsole(id);
}

async function disownTab(id) {
  const S = sessionOfTab(id);
  ownedCache.delete(id);
  if (!S) return;
  S.owned = S.owned.filter((x) => x !== id);
  if (S.last === id) S.last = null;
  await saveSessions();
  overlay(id, { hide: true });
}

async function getTab(S, tabId) {
  const id = tabId ?? S.last ?? S.owned[S.owned.length - 1];
  if (id == null) throw new Error('No agent tab yet. Use tab_open first.');
  if (!S.owned.includes(id)) {
    throw new Error(sessionOfTab(id)
      ? `Tab ${id} belongs to another agent session (${sessionOfTab(id).label}). Use tab_open to open your own.`
      : `Tab ${id} was not opened by the agent. Only agent tabs can be used.`);
  }
  if (S.last !== id) {
    S.last = id;
    await saveSessions();
  }
  return chrome.tabs.get(id);
}

chrome.tabs.onCreated.addListener(async (tab) => {
  if (tab.openerTabId == null) return;
  await ownedReady;
  const S = sessionOfTab(tab.openerTabId);
  if (!S) return;
  await ownTab(S, tab.id); // pop-up from an agent tab
  if (S.groupId != null && tab.groupId !== S.groupId) await joinGroup(S, tab.id);
});
chrome.tabs.onRemoved.addListener(async (id) => {
  await ownedReady;
  ownedCache.delete(id);
  netLog.delete(id);
  netDirty = true;
  store.remove(`elements:${id}`).catch(() => {});
  const S = sessionOfTab(id);
  if (!S) return;
  S.owned = S.owned.filter((x) => x !== id);
  if (S.last === id) S.last = null;
  await saveSessions();
});
chrome.windows.onRemoved.addListener(async (id) => {
  await ownedReady;
  let changed = false;
  for (const s of sessions.values()) if (s.windowId === id) { s.windowId = null; changed = true; }
  if (changed) await saveSessions();
});

// ---------- Tab groups (like Claude in Chrome) ----------
// Where agent tabs open: "group" puts them in a named, colored tab group in the user's own window, one
// group per agent session; "window" keeps them in a separate agent window (also the fallback when the
// browser has no tab groups, such as Firefox before 138). The user picks in the popup.
//
// The group is also how the user shares and takes back tabs: dragging one of their tabs into an
// agent's group hands it to that agent; dragging an agent tab out of the group takes it back.

async function tabMode() {
  const { tabMode: m } = await chrome.storage.local.get({ tabMode: 'group' });
  return m === 'group' && chrome.tabs.group ? 'group' : 'window';
}

async function agentGroup(S) {
  if (S.groupId == null || !chrome.tabGroups) return null;
  return chrome.tabGroups.get(S.groupId).catch(() => null);
}

function renameGroup(S) {
  agentGroup(S).then((g) => g && g.title !== S.label && chrome.tabGroups.update(g.id, { title: S.label })).catch(() => {});
}

// Put a tab into the session's group, creating the group (named after the agent) when needed.
async function joinGroup(S, tabId) {
  if (!chrome.tabs.group || (await tabMode()) !== 'group') return;
  try {
    const group = await agentGroup(S);
    const tab = await chrome.tabs.get(tabId);
    if (group && group.windowId === tab.windowId) {
      await chrome.tabs.group({ tabIds: [tabId], groupId: group.id });
      if (group.title !== S.label) chrome.tabGroups.update(group.id, { title: S.label }).catch(() => {});
      return;
    }
    const groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId: tab.windowId } });
    S.groupId = groupId;
    await saveSessions();
    await chrome.tabGroups?.update(groupId, { title: S.label, color: S.color }).catch(() => {});
  } catch {} // pop-up windows and some forks cannot group tabs
}

chrome.tabs.onUpdated.addListener(async (id, info) => {
  if (!('groupId' in info)) return;
  await ownedReady;
  const into = sessionOfGroup(info.groupId);
  const from = sessionOfTab(id);
  if (into && from !== into) {
    await ownTab(into, id); // the user dragged a tab into an agent's group
  } else if (from && from.groupId != null && info.groupId !== from.groupId && !into) {
    await disownTab(id); // the user dragged an agent tab out of its group
  }
});
chrome.tabGroups?.onRemoved?.addListener(async (g) => {
  await ownedReady;
  const S = sessionOfGroup(g.id);
  if (S) {
    S.groupId = null;
    await saveSessions();
  }
});
