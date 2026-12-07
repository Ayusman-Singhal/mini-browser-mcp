// Toolbar popup: shows whether this browser is in control and lets the user switch.
const $ = (id) => document.getElementById(id);
const ask = (cmd) => chrome.runtime.sendMessage({ cmd });

async function refresh() {
  const s = await ask('status').catch(() => null);
  const show = (id, on) => { $(id).hidden = !on; };
  ['control', 'release', 'access', 'reconnect', 'stop', 'resume', 'mode'].forEach((id) => show(id, false));
  $('others').hidden = true;

  // Where agent tabs open, when this browser has tab groups (Chrome, Edge, Brave; Firefox 138+).
  if (s?.canGroup) {
    show('mode', true);
    for (const r of document.querySelectorAll('input[name=mode]')) r.checked = r.value === s.tabMode;
  }
  if (s?.stopped) {
    show('resume', true);
  } else if (s?.connected && s.active) {
    show('stop', true);
    $('stop').textContent = `Stop ${s.agent || 'the agent'}`;
  }

  if (!s || !s.connected) {
    $('dot').className = 'dot';
    $('state').textContent = 'Not connected';
    $('detail').textContent = 'Waiting for the MCP server. Start your agent (Claude Code, Codex, OpenCode...), then retry.';
    show('reconnect', true);
    return;
  }

  const others = s.others || [];
  if (others.length) {
    $('others').replaceChildren(...others.map((o) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      const role = document.createElement('span');
      name.textContent = `${o.name} (#${o.id})`;
      role.textContent = o.active ? 'in control' : 'standby';
      li.append(name, role);
      return li;
    }));
    $('others').hidden = false;
  }

  if (s.active) {
    $('dot').className = s.stopped ? 'dot' : 'dot on';
    $('state').textContent = s.stopped ? `${s.agent || 'Agent'} is stopped` : `${s.name} is in control`;
    $('detail').textContent = s.stopped
      ? 'Every browser action is refused until you resume.'
      : `${s.agent || 'The agent'} works in this browser${others.length ? '. Other browsers wait on standby.' : '.'}`;
    show('release', others.length > 0);
    show('access', !s.siteAccess);
  } else {
    $('dot').className = 'dot wait';
    $('state').textContent = `${s.name} is on standby`;
    const boss = others.find((o) => o.active);
    $('detail').textContent = boss
      ? `${boss.name} is in control right now.`
      : 'No browser is in control right now.';
    show('control', true);
  }
}

$('control').addEventListener('click', async () => { await ask('activate'); setTimeout(refresh, 300); });
$('release').addEventListener('click', async () => { await ask('release'); setTimeout(refresh, 300); });
$('reconnect').addEventListener('click', async () => { await ask('reconnect'); setTimeout(refresh, 800); });
$('stop').addEventListener('click', async () => { await ask('stop'); refresh(); });
$('resume').addEventListener('click', async () => { await ask('resume'); refresh(); });
for (const r of document.querySelectorAll('input[name=mode]')) {
  r.addEventListener('change', () => chrome.runtime.sendMessage({ cmd: 'tab-mode', mode: r.value }));
}
$('access').addEventListener('click', async () => {
  // Must run inside the click handler: Firefox only shows the prompt for a user gesture.
  await chrome.permissions.request({ origins: ['<all_urls>'] }).catch(() => false);
  refresh();
});
chrome.runtime.onMessage.addListener((m) => { if (m?.cmd === 'state-changed') refresh(); });
refresh();
