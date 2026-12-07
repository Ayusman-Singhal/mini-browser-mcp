// Toolbar popup: the agent sessions working in this browser (Stop / Resume each), site questions waiting
// for an answer, the sites agents may always act on, and where agent tabs open.
const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};

const COLORS = {
  blue: '#2563eb', purple: '#9333ea', cyan: '#0891b2', green: '#16a34a', orange: '#ea580c',
  pink: '#db2777', red: '#dc2626', yellow: '#ca8a04', grey: '#4b5563',
};

async function refresh() {
  const s = await send({ cmd: 'status' }).catch(() => null);
  $('reconnect').hidden = !!s?.connected;
  $('access').hidden = !s || s.siteAccess;

  // Questions from agents waiting for the user: the same as the prompt in the tab.
  $('asks').replaceChildren(...(s?.sites?.prompts || []).map((q) => {
    const buttons = [['once', 'Allow'], ['always', 'Always allow'], ['block', 'Block']].map(([d, text]) => {
      const b = el('button', { textContent: text, className: d === 'once' ? '' : 'secondary' });
      b.addEventListener('click', async () => { await send({ cmd: 'site-decision', id: q.id, decision: d }); refresh(); });
      return b;
    });
    return el('div', { className: 'ask' }, el('div', { className: 'q', textContent: `Let ${q.label} act on ${q.host}?` }),
      el('div', { className: 'buttons' }, ...buttons));
  }));

  const list = s?.sessions || [];
  if (!s || !s.connected) {
    $('dot').className = 'dot';
    $('state').textContent = 'Not connected';
    $('detail').textContent = 'Waiting for an agent. Start one with the Mini Browser MCP server (Claude Code, Codex, OpenCode...), then retry.';
  } else if (!list.some((x) => x.active)) {
    $('dot').className = 'dot wait';
    $('state').textContent = `${s.name} is on standby`;
    $('detail').textContent = 'Another browser is in control. Pick an agent below to control this browser instead.';
  } else {
    const stopped = list.filter((x) => x.stopped).length;
    $('dot').className = stopped ? 'dot' : 'dot on';
    $('state').textContent = `${list.length} agent${list.length === 1 ? '' : 's'} connected`;
    $('detail').textContent = stopped ? 'A stopped agent can do nothing until you resume it.'
      : 'Each agent works in its own tab group. Drag a tab into a group to share it, out to take it back.';
  }

  $('sessions-box').hidden = !list.length;
  $('sessions').replaceChildren(...list.map((x) => {
    const actions = [];
    if (x.active) {
      const b = el('button', { textContent: x.stopped ? 'Resume' : 'Stop', className: x.stopped ? '' : 'stop' });
      b.addEventListener('click', async () => { await send({ cmd: x.stopped ? 'resume' : 'stop', sid: x.sid }); refresh(); });
      actions.push(b);
    }
    // Several browsers connected to this agent: only one is in control.
    if (x.others.length) {
      const b = el('button', { className: 'secondary', textContent: x.active ? 'Let other browser control' : 'Control this browser' });
      b.addEventListener('click', async () => { await send({ cmd: x.active ? 'release' : 'activate', port: x.port }); setTimeout(refresh, 300); });
      actions.push(b);
    }
    const state = !x.active ? 'standby: another browser is in control' : x.stopped ? 'stopped'
      : `${x.tabs} tab${x.tabs === 1 ? '' : 's'}`;
    return el('li', { className: 'session' },
      el('div', { className: 'row' }, el('span', { className: 'swatch', style: `background:${COLORS[x.color] || COLORS.blue}` }),
        el('span', { className: 'name', textContent: x.label }), ...actions),
      el('div', { className: 'meta', textContent: state }));
  }));

  const sites = s?.sites || { ask: true, allowed: [] };
  $('site-ask').checked = sites.ask;
  $('sites-none').hidden = sites.allowed.length > 0;
  $('sites').replaceChildren(...sites.allowed.map((host) => {
    const b = el('button', { textContent: '×', title: `Ask again on ${host}` });
    b.setAttribute('aria-label', `Remove ${host}`);
    b.addEventListener('click', async () => { await send({ cmd: 'site-remove', host }); refresh(); });
    return el('li', {}, el('span', { textContent: host }), b);
  }));

  // Where agent tabs open, when this browser has tab groups (Chrome, Edge, Brave; Firefox 138+).
  $('mode').hidden = !s?.canGroup;
  for (const r of document.querySelectorAll('input[name=mode]')) r.checked = r.value === s?.tabMode;
}

$('reconnect').addEventListener('click', async () => { await send({ cmd: 'reconnect' }); setTimeout(refresh, 800); });
$('site-ask').addEventListener('change', (e) => send({ cmd: 'site-ask', on: e.target.checked }));
for (const r of document.querySelectorAll('input[name=mode]')) {
  r.addEventListener('change', () => send({ cmd: 'tab-mode', mode: r.value }));
}
$('access').addEventListener('click', async () => {
  // Must run inside the click handler: Firefox only shows the prompt for a user gesture.
  await chrome.permissions.request({ origins: ['<all_urls>'] }).catch(() => false);
  refresh();
});
chrome.runtime.onMessage.addListener((m) => { if (m?.cmd === 'state-changed') refresh(); });
refresh();
