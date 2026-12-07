// ---------- Activity banner, border and cursor in agent tabs ----------
// While the agent works, its tab shows a glowing border, a "<agent> is working here" banner with a
// Stop button, and a cursor with the current action ("Clicking", "Reading page"...). It is drawn in a
// closed shadow root on top of the page (nothing on the page can style or read it), ignores the mouse
// except for the Stop / Resume button, and fades out by itself 30 seconds after the last action.

const IDLE_MS = 30000;

const LABELS = {
  tabs_list: 'Checking tabs', tab_open: 'Opening page', navigate: 'Navigating', page_text: 'Reading page',
  page_elements: 'Reading page', read_page: 'Reading page', find: 'Finding', click: 'Clicking', type: 'Typing',
  form_input: 'Filling in form', press_keys: 'Typing', hover: 'Hovering', scroll: 'Scrolling', wait_for: 'Waiting',
  screenshot: 'Looking at page', click_at: 'Clicking', drag: 'Dragging', upload_file: 'Uploading file',
  console_messages: 'Reading console', network_requests: 'Reading network log', run_js: 'Running script',
  resize_window: 'Resizing window',
};

function activityLabel(method, p) {
  const base = LABELS[method] || 'Working';
  const what = method === 'find' ? p.query : method === 'navigate' || method === 'tab_open' ? p.url
    : (method === 'click' || method === 'hover') && p.text ? p.text : '';
  return what ? `${base} ${JSON.stringify(String(what).slice(0, 60))}` : base;
}

// Runs in the top frame of an agent tab (extension's isolated world). Builds the overlay once per page.
function overlayCtl(cmd) {
  try {
    let o = globalThis.__mbmOverlay;
    if (o && !o.host.isConnected && document.documentElement) document.documentElement.appendChild(o.host);
    if (!o) {
      if (!cmd.show && !cmd.stopped) return;
      if (!document.documentElement) return;
      const host = document.createElement('mbm-agent-overlay');
      host.style.cssText = 'all:initial !important;position:fixed !important;inset:0 !important;' +
        'z-index:2147483647 !important;pointer-events:none !important;display:block !important;';
      const shadow = host.attachShadow({ mode: 'closed' });
      shadow.innerHTML = `<style>
        .wrap { --c: var(--agent, 37, 99, 235); font: 500 13px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
        .wrap.stopped { --c: 180, 83, 9; }
        .frame { position: fixed; inset: 0; pointer-events: none; opacity: 0; transition: opacity .35s;
          box-shadow: inset 0 0 0 2px rgba(var(--c), .9), inset 0 0 24px 4px rgba(var(--c), .45), inset 0 0 80px 14px rgba(var(--c), .16);
          animation: glow 2.8s ease-in-out infinite; }
        @keyframes glow {
          0%, 100% { box-shadow: inset 0 0 0 2px rgba(var(--c), .9), inset 0 0 24px 4px rgba(var(--c), .45), inset 0 0 80px 14px rgba(var(--c), .16); }
          50% { box-shadow: inset 0 0 0 2px rgba(var(--c), .7), inset 0 0 34px 8px rgba(var(--c), .32), inset 0 0 110px 20px rgba(var(--c), .10); }
        }
        .pill { position: fixed; top: 10px; left: 50%; transform: translate(-50%, -16px); opacity: 0;
          transition: opacity .3s, transform .3s; display: flex; align-items: center; gap: 10px;
          padding: 5px 5px 5px 12px; border-radius: 999px; background: rgb(var(--c)); color: #fff;
          box-shadow: 0 6px 24px rgba(0, 0, 0, .3); white-space: nowrap; max-width: 90vw; }
        .dot { width: 8px; height: 8px; border-radius: 50%; background: #fff; flex: none; animation: blink 1.2s ease-in-out infinite; }
        @keyframes blink { 50% { opacity: .35; } }
        .text { overflow: hidden; text-overflow: ellipsis; }
        .btn { pointer-events: none; cursor: pointer; border: 0; border-radius: 999px; padding: 5px 11px;
          background: rgba(255, 255, 255, .22); color: #fff; font: inherit; font-weight: 600; }
        .btn:hover { background: rgba(255, 255, 255, .36); }
        .btn:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
        .cursor { position: fixed; left: 0; top: 0; opacity: 0; display: flex; align-items: flex-start; gap: 2px;
          transition: transform .45s cubic-bezier(.2, .8, .2, 1), opacity .3s; will-change: transform; }
        .cursor svg { width: 22px; height: 22px; flex: none; filter: drop-shadow(0 1px 2px rgba(0, 0, 0, .45)); }
        .cursor path { fill: rgb(var(--c)); stroke: #fff; stroke-width: 1.6; stroke-linejoin: round; }
        .label { margin-top: 15px; padding: 3px 8px; border-radius: 6px; background: rgb(var(--c)); color: #fff;
          font-size: 12px; font-weight: 600; white-space: nowrap; max-width: 300px; overflow: hidden; text-overflow: ellipsis;
          box-shadow: 0 2px 8px rgba(0, 0, 0, .25); }
        .on .frame, .on .cursor { opacity: 1; }
        .on .pill { opacity: 1; transform: translate(-50%, 0); }
        .on .btn { pointer-events: auto; }
        .on.passive .btn { pointer-events: none; }
        .stopped .frame { animation: none; box-shadow: inset 0 0 0 2px rgba(var(--c), .8); }
        .stopped .dot { animation: none; }
        .stopped .cursor { opacity: 0; }
        .ask { position: fixed; top: 58px; left: 50%; transform: translateX(-50%); display: none; width: min(420px, 92vw);
          padding: 14px 16px; border-radius: 12px; background: #fff; color: #1f2328; pointer-events: auto;
          box-shadow: 0 10px 40px rgba(0, 0, 0, .35), 0 0 0 2px rgb(var(--c)); font-size: 14px; line-height: 1.4; }
        .asking .ask { display: block; }
        .ask .q { font-weight: 600; }
        .ask .why { margin-top: 4px; color: #59636e; font-size: 12.5px; font-weight: 400; }
        .ask .row { display: flex; gap: 8px; margin-top: 12px; }
        .ask button { flex: 1; cursor: pointer; border-radius: 8px; padding: 7px 8px; font: inherit; font-size: 13px;
          font-weight: 600; border: 1px solid #d1d9e0; background: #f6f8fa; color: #1f2328; }
        .ask button.go { background: rgb(var(--c)); border-color: rgb(var(--c)); color: #fff; }
        .ask button:focus-visible { outline: 2px solid rgb(var(--c)); outline-offset: 2px; }
        .passive .ask { pointer-events: none; }
        @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
      </style>
      <div class="wrap">
        <div class="frame"></div>
        <div class="pill" role="status"><span class="dot"></span><span class="text"></span><button class="btn" type="button"></button></div>
        <div class="ask" role="dialog" aria-label="Site permission"><div class="q"></div><div class="why"></div>
          <div class="row"><button type="button" class="go" data-d="once">Allow</button>
          <button type="button" data-d="always">Always allow</button><button type="button" data-d="block">Block</button></div></div>
        <div class="cursor"><svg viewBox="0 0 24 24"><path d="M4 2.5l15.5 9.8-6.9 1.4 3.7 7.5-3 1.4-3.6-7.6L4.4 19.6z"/></svg><span class="label"></span></div>
      </div>`;
      document.documentElement.appendChild(host);
      const $ = (sel) => shadow.querySelector(sel);
      o = globalThis.__mbmOverlay = {
        host, wrap: $('.wrap'), text: $('.text'), btn: $('.btn'), cursor: $('.cursor'), label: $('.label'),
        ask: $('.ask'), askId: null,
        agent: 'Agent', stopped: false, passive: false, timer: 0,
        // Move the cursor to a point in CSS pixels, kept inside the window.
        moveCss(x, y) {
          const cx = Math.max(0, Math.min(innerWidth - 24, x));
          const cy = Math.max(0, Math.min(innerHeight - 24, y));
          this.cursor.style.transform = `translate(${cx}px, ${cy}px)`;
        },
      };
      o.moveCss(16, innerHeight - 56);
      o.btn.addEventListener('click', (e) => {
        e.stopPropagation();
        // Only a real click by the user. The agent's own clicks never reach here: the button ignores
        // the mouse while the agent clicks by position, and a stopped agent cannot click at all.
        if (!e.isTrusted || o.passive) return;
        chrome.runtime.sendMessage({ cmd: o.stopped ? 'resume' : 'stop' }).catch(() => {});
      });
      // Site permission answers. Same rule: only the user's own click counts.
      o.ask.addEventListener('click', (e) => {
        e.stopPropagation();
        const d = e.target?.closest?.('button')?.dataset?.d;
        if (!d || !e.isTrusted || o.passive || !o.askId) return;
        chrome.runtime.sendMessage({ cmd: 'site-decision', id: o.askId, decision: d }).catch(() => {});
      });
    }
    if (cmd.hide) {
      clearTimeout(o.timer);
      o.wrap.classList.remove('on');
      return;
    }
    if (cmd.conceal != null) o.host.style.setProperty('visibility', cmd.conceal ? 'hidden' : 'visible', 'important');
    if (cmd.passive != null) {
      o.passive = cmd.passive;
      o.wrap.classList.toggle('passive', o.passive);
    }
    if (cmd.agent) o.agent = cmd.agent;
    if (cmd.rgb) o.wrap.style.setProperty('--agent', cmd.rgb);
    if (cmd.ask !== undefined) {
      o.askId = cmd.ask ? cmd.ask.id : null;
      if (cmd.ask) {
        o.ask.querySelector('.q').textContent = cmd.ask.question;
        o.ask.querySelector('.why').textContent = cmd.ask.why;
      }
      o.wrap.classList.toggle('asking', !!cmd.ask);
      if (cmd.ask) o.wrap.classList.add('on');
    }
    if (cmd.stopped != null) o.stopped = cmd.stopped;
    if (cmd.label) o.label.textContent = cmd.label;
    o.wrap.classList.toggle('stopped', o.stopped);
    o.text.textContent = o.stopped ? `${o.agent} is stopped` : `${o.agent} is working here`;
    o.btn.textContent = o.stopped ? 'Resume' : 'Stop';
    if (cmd.path) {
      const d = window.devicePixelRatio || 1;
      const [a, b] = cmd.path;
      o.moveCss(a[0] / d, a[1] / d);
      if (b) setTimeout(() => o.moveCss(b[0] / d, b[1] / d), 420);
    }
    if (cmd.show || o.stopped) {
      o.wrap.classList.add('on');
      clearTimeout(o.timer);
      // A stopped banner stays until Resume; otherwise it fades once the agent goes quiet.
      if (!o.stopped) o.timer = setTimeout(() => o.wrap.classList.remove('on'), cmd.idleMs || 30000);
    } else if (cmd.stopped === false && !cmd.show) {
      clearTimeout(o.timer);
      o.timer = setTimeout(() => o.wrap.classList.remove('on'), 4000);
    }
  } catch {}
}

async function overlay(tabId, cmd) {
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: overlayCtl, args: [cmd] });
  } catch {} // not a web page, or between loads
}

// The banner takes the color of the session's tab group.
const GROUP_RGB = {
  blue: '37, 99, 235', purple: '147, 51, 234', cyan: '8, 145, 178', green: '22, 163, 74', orange: '234, 88, 12',
  pink: '219, 39, 119', red: '220, 38, 38', yellow: '202, 138, 4', grey: '75, 85, 99',
};
const look = (S) => ({ agent: S.label, rgb: GROUP_RGB[S.color] || GROUP_RGB.blue, stopped: S.stopped });

// Last action per session, in memory: for the banner after a page load.
const activity = new Map(); // sid -> { at, label }

const showActivity = (S, tabId, label, path) =>
  overlay(tabId, { show: true, ...look(S), label, idleMs: IDLE_MS, ...(path ? { path } : {}) });

async function setStopped(S, on) {
  S.stopped = on;
  await saveSessions();
  setBadge();
  await Promise.all(S.owned.map((id) => overlay(id, { ...look(S), stopped: on })));
}

const STOPPED_ERROR = 'STOPPED: the user pressed Stop in the browser. Do not continue this task: tell the user what ' +
  'you were doing and ask how to go on. They resume it from the banner in the tab or the extension icon.';

// Where a call's cursor goes, in screenshot pixels: the point it clicks, hovers or drags.
function activityPath(method, p) {
  if (method === 'drag' && [p.from_x, p.from_y, p.to_x, p.to_y].every(Number.isFinite)) {
    return [[p.from_x, p.from_y], [p.to_x, p.to_y]];
  }
  if ((method === 'click_at' || method === 'hover' || method === 'scroll') && Number.isFinite(p.x) && Number.isFinite(p.y)) {
    return [[p.x, p.y]];
  }
  return null;
}

// Clicks by position must pass through the banner's button, so it ignores the mouse meanwhile.
const POINTER_TOOLS = new Set(['click_at', 'drag', 'hover']);
// Calls that do not need a tab, or manage tabs themselves.
const NO_TAB_TOOLS = new Set(['tabs_list', 'tab_open', 'tab_close', 'gif_record']);

async function runWithActivity(S, method, p) {
  if (S.stopped && method !== 'tabs_list') throw new Error(STOPPED_ERROR);
  const want = p.tabId ?? S.last;
  const tabId = S.owned.includes(want) ? want : null;
  const label = activityLabel(method, p);
  activity.set(S.sid, { at: Date.now(), label });
  // Acting on a site the user has not allowed yet asks first (see sites.js).
  if (tabId != null && ACTING_TOOLS.has(method)) await checkSite(S, tabId, method);
  const pointer = POINTER_TOOLS.has(method) && tabId != null;
  if (tabId != null && !NO_TAB_TOOLS.has(method)) {
    await overlay(tabId, { show: true, ...look(S), label, idleMs: IDLE_MS,
      path: activityPath(method, p) || undefined, passive: pointer || undefined });
  }
  try {
    return await run(S, method, p);
  } finally {
    activity.set(S.sid, { at: Date.now(), label });
    if (pointer) overlay(tabId, { passive: false });
    if (method === 'tab_open' && S.last != null) showActivity(S, S.last, label);
    // A GIF being recorded gets a frame after every action (see gif.js).
    if (method !== 'gif_record' && method !== 'screenshot') await gifFrame(S).catch(() => {});
  }
}

// A new page in an agent tab has no banner yet: draw it again while the agent is still working.
const redrawAfterLoad = async (tabId) => {
  await ownedReady;
  const S = sessionOfTab(tabId);
  if (!S) return;
  const a = activity.get(S.sid);
  if (S.stopped) overlay(tabId, { ...look(S), stopped: true });
  else if (a && Date.now() - a.at < IDLE_MS) showActivity(S, tabId, a.label);
  const ask = [...sitePrompts.values()].find((q) => q.tabId === tabId);
  if (ask) overlay(tabId, { ...look(S), ask: ask.view });
};
if (chrome.webNavigation?.onDOMContentLoaded) {
  chrome.webNavigation.onDOMContentLoaded.addListener((d) => { if (d.frameId === 0) redrawAfterLoad(d.tabId); });
} else {
  chrome.tabs.onUpdated.addListener((id, info) => { if (info.status === 'complete') redrawAfterLoad(id); });
}

// Console capture starts on every page load in an agent tab, as soon as the new document commits
// and before its scripts run. (tabs.onUpdated "loading" can fire while the old document is still there.)
if (chrome.webNavigation) {
  chrome.webNavigation.onCommitted.addListener(async (d) => {
    await ownedReady;
    if (ownedCache.has(d.tabId)) hookConsole(d.tabId, d.frameId);
  });
} else {
  chrome.tabs.onUpdated.addListener(async (id, info) => {
    await ownedReady;
    if (info.status === 'loading' && ownedCache.has(id)) hookConsole(id);
  });
}
