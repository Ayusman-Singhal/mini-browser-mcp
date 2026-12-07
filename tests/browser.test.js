// Browser test: a real Chromium browser (Chrome, Brave, Edge...) with a copy of the extension, driven
// through server.js over MCP stdio, against a local test page. It checks the guard rails and the
// mouse / keyboard tools for real, which the smoke test (server.test.js) cannot.
//
//   npm run test:browser                       # finds Chrome, Brave or Edge
//   npm run test:browser -- "/path/to/browser"
//   NODEBUG=1 npm run test:browser             # without the DevTools protocol: runs the Firefox / Zen code paths
//
// Branded Google Chrome 137+ ignores --load-extension; Brave, Edge and Chromium still accept it.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANDIDATES = process.platform === 'win32' ? [
  'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
] : process.platform === 'darwin' ? [
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
] : ['/usr/bin/brave-browser', '/usr/bin/microsoft-edge', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'];
const BROWSER = process.argv[2] || process.env.MINI_BROWSER_TEST_BROWSER || CANDIDATES.find((p) => fs.existsSync(p));
if (!BROWSER) {
  console.log('No Chromium browser found. Pass its path: npm run test:browser -- /path/to/browser');
  process.exit(1);
}
console.log(`browser: ${BROWSER}${process.env.NODEBUG === '1' ? ' (without DevTools protocol)' : ''}`);
const WS_PORT = 18780;
const WEB_PORT = 18781;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mbm-e2e-'));
const EXT = path.join(WORK, 'ext');
fs.mkdirSync(EXT);
for (const f of fs.readdirSync(path.join(REPO, 'extension'))) fs.copyFileSync(path.join(REPO, 'extension', f), path.join(EXT, f));
const bg = path.join(EXT, 'background.js');
fs.writeFileSync(bg, fs.readFileSync(bg, 'utf8').replace('const PORT = 8765;', `const PORT = ${WS_PORT};`));
const man = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
man.background = { service_worker: 'background.js' };
// NODEBUG=1: no DevTools protocol, so the Firefox / Zen fallbacks run (synthetic input, inline upload).
const NODEBUG = process.env.NODEBUG === '1';
if (NODEBUG) man.permissions = man.permissions.filter((p) => p !== 'debugger');
delete man.browser_specific_settings;
fs.writeFileSync(path.join(EXT, 'manifest.json'), JSON.stringify(man, null, 2));

const PAGE = `<!doctype html><html><head><title>E2E</title><style>
  #panel { height: 120px; overflow-y: auto; border: 1px solid #999; width: 300px }
  #panel div { height: 40px }
  .item { padding: 8px; margin: 4px; background: #def; width: 200px }
  #drop { width: 220px; height: 60px; background: #fed; margin-top: 8px }
  #far { margin-top: 1600px }
</style></head><body>
<h1>Test page</h1>
<form onsubmit="event.preventDefault(); document.getElementById('out').textContent = 'submitted'">
  <label>User <input id="user" name="user"></label>
  <label>Pass <input id="pass" type="password" name="pass"></label>
  <button type="button" id="signin">Sign in</button>
</form>
<button id="ask" onclick="document.getElementById('out').textContent = 'confirm=' + confirm('Really?')">Open dialog</button>
<button id="ping" onclick="alert('hello there')">Ping</button>
<div id="out">-</div>
<div id="dbl" ondblclick="this.textContent='double ok'" oncontextmenu="event.preventDefault(); this.dataset.ctx='yes'; this.textContent += ' ctx'">dbl target</div>
<div id="panel">${Array.from({ length: 20 }, (_, i) => `<div>row ${i}</div>`).join('')}</div>
<div class="item" id="card" draggable="true" ondragstart="event.dataTransfer.setData('text/plain','card')">drag card</div>
<div id="drop" ondragover="event.preventDefault()" ondrop="event.preventDefault(); this.textContent='dropped ' + event.dataTransfer.getData('text/plain')">drop here</div>
<input type="file" id="file" onchange="this.dataset.got = [...this.files].map((f) => f.name + ':' + f.size).join()">
<p id="tiny" style="font-size:7px">tiny text 4242</p>
<script>console.log('page loaded'); fetch('/api/data').then(r => r.text()).then(t => console.info('api', t));</script>
<div id="far"><button>Far button</button></div>
</body></html>`;

const web = http.createServer((req, res) => {
  if (req.url === '/api/data') { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('nope'); }
  if (req.url === '/csp') {
    res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "script-src 'self' 'unsafe-inline'" });
    return res.end('<!doctype html><title>CSP</title><p>strict page</p>');
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(PAGE);
}).listen(WEB_PORT, '127.0.0.1');

const srv = spawn(process.execPath, [path.join(REPO, 'server.js')], {
  env: { ...process.env, MINI_BROWSER_PORT: String(WS_PORT), MINI_BROWSER_PIN_FILE: path.join(WORK, 'pins.json') },
  stdio: ['pipe', 'pipe', 'pipe'],
});
srv.stderr.on('data', (d) => process.env.DEBUG && process.stderr.write(d));
const waiting = new Map();
let buf = '';
srv.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    waiting.get(m.id)?.(m);
  }
});
let n = 0;
const rpc = (method, params) => new Promise((res) => {
  const id = ++n;
  waiting.set(id, res);
  srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
});
const call = async (name, args = {}) => {
  const r = await rpc('tools/call', { name, arguments: args });
  const text = (r.result?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  const images = (r.result?.content || []).filter((c) => c.type === 'image');
  return { err: !!r.result?.isError, text, images };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, label, extra = '') => {
  console.log(ok ? 'PASS' : 'FAIL', label, ok ? '' : extra.slice(0, 600));
  if (!ok) failed++;
};

const CDP_PORT = 18782;
const browser = spawn(BROWSER, [
  `--user-data-dir=${path.join(WORK, 'profile')}`, `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
  '--disable-features=DisableLoadExtensionCommandLineSwitch', '--no-first-run', '--no-default-browser-check',
  '--headless=new', '--window-size=1280,900', `--remote-debugging-port=${CDP_PORT}`, 'about:blank',
], { stdio: 'ignore' });

// Evaluates an expression in the extension's background service worker (through the browser's own
// DevTools port), to check what the user sees: the tab group, the banner, Stop / Resume.
let swSocket = null;
let swId = 0;
async function swEval(expression) {
  if (!swSocket) {
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const sw = targets.find((t) => t.type === 'service_worker' && /background\.js$/.test(t.url));
    if (!sw) throw new Error('extension service worker not found');
    swSocket = new WebSocket(sw.webSocketDebuggerUrl);
    await new Promise((res, rej) => { swSocket.onopen = res; swSocket.onerror = rej; });
  }
  const id = ++swId;
  return new Promise((resolve, reject) => {
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== id) return;
      swSocket.removeEventListener('message', onMsg);
      if (m.result?.exceptionDetails) reject(new Error(m.result.exceptionDetails.exception?.description || 'eval failed'));
      else resolve(m.result?.result?.value);
    };
    swSocket.addEventListener('message', onMsg);
    swSocket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  });
}
// The banner in the current agent tab, read from the extension's side (it lives in a closed shadow root).
const banner = () => swEval(`(async () => {
  const s = await chrome.storage.session.get('last');
  const [r] = await chrome.scripting.executeScript({ target: { tabId: s.last }, func: () => {
    const o = globalThis.__mbmOverlay;
    return o ? { text: o.text.textContent, label: o.label.textContent, on: o.wrap.classList.contains('on'),
      button: o.btn.textContent, visibility: o.host.style.getPropertyValue('visibility') || 'visible' } : null;
  } });
  return r.result;
})()`);

try {
  await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: '0' } });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) {
    await sleep(500);
    up = /in control/.test((await call('browsers_list')).text);
  }
  check(up, 'extension connected');
  if (!up) throw new Error('no extension');

  const BASE = `http://127.0.0.1:${WEB_PORT}/`;
  const open = await call('tab_open', { url: BASE });
  check(!open.err && /E2E/.test(open.text), 'tab_open', open.text);
  const tabs = await call('tabs_list');
  check(/"current": true/.test(tabs.text), 'tabs_list marks current', tabs.text);

  // 0. Looks and works like Claude in Chrome: a tab group named after the agent, a banner with Stop,
  //    an action cursor, hidden from the agent's own reads and screenshots.
  const grp = await swEval(`(async () => {
    const s = await chrome.storage.session.get('groupId');
    const g = s.groupId != null ? await chrome.tabGroups.get(s.groupId) : null;
    return g && { title: g.title, color: g.color };
  })()`);
  check(grp?.title === 'Codex' && grp.color === 'blue', 'agent tab opens in a tab group named after the agent', JSON.stringify(grp));
  check(/"group": "Codex"/.test(tabs.text), 'tabs_list shows the group', tabs.text);
  const readText = await call('page_text');
  const b1 = await banner();
  check(b1?.on && b1.text === 'Codex is working here' && b1.label === 'Reading page' && b1.button === 'Stop',
    'banner shows "Codex is working here" with the current action', JSON.stringify(b1));
  check(!/working here|Stop/.test(readText.text), 'page_text does not see the banner', readText.text.slice(0, 300));
  const findStop = await call('find', { query: 'stop button' });
  check(!/Stop/.test(findStop.text), 'find does not see the banner button', findStop.text);
  await call('screenshot');
  const b2 = await banner();
  check(b2?.visibility === 'visible' && b2.label === 'Looking at page', 'banner hidden only during the screenshot', JSON.stringify(b2));

  await swEval('setStopped(true)');
  const refused = await call('page_text');
  const b3 = await banner();
  check(refused.err && /STOPPED/.test(refused.text), 'after Stop every call is refused', refused.text);
  check(b3?.text === 'Codex is stopped' && b3.button === 'Resume', 'banner offers Resume after Stop', JSON.stringify(b3));
  await swEval('setStopped(false)');
  const again = await call('page_text');
  check(!again.err, 'Resume lets the agent continue', again.text.slice(0, 200));

  // Sharing: a tab the user drags into the agent's group becomes an agent tab; dragging it out takes it back.
  const userTab = await swEval(`chrome.tabs.create({ url: ${JSON.stringify(BASE + '?mine')}, active: false }).then((t) => t.id)`);
  await sleep(500);
  const before = await call('tabs_list');
  await swEval(`chrome.storage.session.get('groupId').then((s) => chrome.tabs.group({ tabIds: [${userTab}], groupId: s.groupId }))`);
  await sleep(400);
  const shared = await call('tabs_list');
  await swEval(`chrome.tabs.ungroup([${userTab}])`);
  await sleep(400);
  const unshared = await call('tabs_list');
  check(!before.text.includes('?mine') && shared.text.includes('?mine') && !unshared.text.includes('?mine'),
    'dragging a tab into / out of the group shares / unshares it', `${before.text}\n---\n${shared.text}\n---\n${unshared.text}`);
  await call('tab_open', { url: BASE }).then(() => {}); // the tests below use a fresh agent tab

  // 1. Password guard: Tab from the user field into the password field, then a letter.
  await call('click', { selector: '#user' });
  const focusUser = await call('run_js', { code: 'document.activeElement.id', confirm: true });
  check(focusUser.text === 'user', 'click focuses a text field', focusUser.text);
  const pk = await call('press_keys', { keys: ['Tab', 's', 'e'] });
  const passVal = await call('run_js', { code: "document.getElementById('pass').value", confirm: true });
  check(pk.err && /password/i.test(pk.text) && passVal.text === '', 'press_keys stops when Tab lands on a password field', pk.text + ' | ' + passVal.text);
  await call('click', { selector: '#user' });
  await call('type', { selector: '#user', text: '' });
  const typed = await call('press_keys', { text: 'bob', keys: ['ArrowLeft', 'x'] });
  const userVal = await call('run_js', { code: "document.getElementById('user').value", confirm: true });
  check(!typed.err && userVal.text === 'boxb', 'press_keys still types in normal fields', typed.text + ' | ' + userVal.text);

  // 2. Dialogs: confirm cancelled without confirm, accepted with it; alert reported; page keeps working.
  const d1 = await call('click', { selector: '#ask' });
  const out1 = await call('run_js', { code: "document.getElementById('out').textContent", confirm: true });
  check(/confirm \(cancelled\): "Really\?"/.test(d1.text) && out1.text === 'confirm=false', 'confirm() cancelled and reported', d1.text + ' | ' + out1.text);
  const d2 = await call('click', { selector: '#ask', confirm: true });
  const out2 = await call('run_js', { code: "document.getElementById('out').textContent", confirm: true });
  check(/accepted/.test(d2.text) && out2.text === 'confirm=true', 'confirm() accepted when the action was confirmed', d2.text + ' | ' + out2.text);
  const d3 = await call('click', { text: 'Ping' });
  check(/alert \(acknowledged\): "hello there"/.test(d3.text), 'alert() reported', d3.text);
  const pt = await call('page_text');
  check(!pt.err && /Test page/.test(pt.text), 'page still responsive after dialogs');

  // 3. find with synonyms.
  const f1 = await call('find', { query: 'login button' });
  check(/\[1\] button "Sign in"/.test(f1.text), 'find: "login" finds "Sign in"', f1.text);

  // 4. wait_for: bad selector fails at once; timeout_ms 0 is honoured.
  let t0 = Date.now();
  const w1 = await call('wait_for', { selector: 'div[[[' });
  check(w1.err && /Invalid selector/.test(w1.text) && Date.now() - t0 < 3000, 'wait_for rejects an invalid selector at once', w1.text);
  t0 = Date.now();
  const w2 = await call('wait_for', { text: 'never there', timeout_ms: 0 });
  check(w2.err && /Timed out after 0.0s/.test(w2.text) && Date.now() - t0 < 3000, 'wait_for timeout_ms 0', w2.text);

  // 5. Screenshot note + coordinates for mouse tools.
  const shot = await call('screenshot');
  check(shot.images.length === 1 && /x, y in this image/.test(shot.text), 'screenshot has image and note', shot.text);
  const rect = async (sel) => JSON.parse((await call('run_js', {
    code: `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); const d = devicePixelRatio; return JSON.stringify({ x: (r.left + r.width / 2) * d, y: (r.top + r.height / 2) * d, x0: r.left * d, y0: r.top * d, x1: r.right * d, y1: r.bottom * d }); })()`,
    confirm: true,
  })).text);

  await call('scroll', { selector: '#dbl' });
  let r = await rect('#dbl');
  const dbl = await call('click_at', { x: r.x, y: r.y, clicks: 2 });
  const dblText = await call('run_js', { code: "document.getElementById('dbl').textContent", confirm: true });
  check(!dbl.err && /double-clicked/.test(dbl.text) && /double ok/.test(dblText.text), 'click_at double click', dbl.text + ' | ' + dblText.text);
  r = await rect('#dbl');
  const ctx = await call('click_at', { x: r.x, y: r.y, button: 'right' });
  const ctxVal = await call('run_js', { code: "document.getElementById('dbl').dataset.ctx || ''", confirm: true });
  check(!ctx.err && ctxVal.text === 'yes', 'click_at right click fires contextmenu', ctx.text + ' | ' + ctxVal.text);

  // 6. Scroll the panel under a point.
  await call('scroll', { selector: '#panel' });
  r = await rect('#panel');
  const sp = await call('scroll', { direction: 'down', x: r.x, y: r.y });
  const top = await call('run_js', { code: "document.getElementById('panel').scrollTop", confirm: true });
  check(!sp.err && Number(top.text) > 0, 'scroll at a point scrolls that panel', sp.text + ' | ' + top.text);

  // 7. HTML5 drag and drop.
  await call('scroll', { selector: '#card' });
  const a = await rect('#card');
  const b = await rect('#drop');
  const dr = await call('drag', { from_x: a.x, from_y: a.y, to_x: b.x, to_y: b.y });
  const dropText = await call('run_js', { code: "document.getElementById('drop').textContent", confirm: true });
  check(!dr.err && dropText.text === 'dropped card', 'drag: HTML5 drag and drop', dr.text + ' | ' + dropText.text);

  // 8. Zoomed region.
  const tiny = await rect('#tiny');
  const z = await call('screenshot', { region: [tiny.x0, tiny.y0, tiny.x0 + 200, tiny.y1] });
  if (NODEBUG) check(z.err && /not available/.test(z.text), 'screenshot region refused without zoom support', z.text);
  else check(z.images.length === 1 && /Zoomed view/.test(z.text), 'screenshot region', z.text);

  const upl = await call('upload_file', { paths: [path.join(REPO, 'package.json')], selector: '#file', confirm: true });
  const got = await call('run_js', { code: "document.getElementById('file').dataset.got || ''", confirm: true });
  check(!upl.err && got.text === 'package.json:' + fs.statSync(path.join(REPO, 'package.json')).size, 'upload_file attaches the file', upl.text + ' | ' + got.text);

  // 9. Console (incl. dialogs) and network.
  const cm = await call('console_messages');
  check(/api nope/.test(cm.text) && /\[dialog\]/.test(cm.text), 'console_messages has logs and dialogs', cm.text);
  const nr = await call('network_requests', { only_errors: true });
  check(/GET 404 .*\/api\/data/.test(nr.text), 'network_requests shows the 404', nr.text);

  // 10. run_js on a CSP page without unsafe-eval: runs exactly once through the fallback.
  await call('navigate', { url: BASE + 'csp' });
  const j1 = await call('run_js', { code: 'window.n = (window.n || 0) + 1; window.n', confirm: true });
  const j2 = await call('run_js', { code: 'window.n = (window.n || 0) + 1; window.n', confirm: true });
  if (NODEBUG) check(j1.err && /Nothing was run/.test(j1.text), 'run_js under CSP refuses without running', j1.text);
  else check(j1.text === '1' && j2.text === '2', 'run_js under CSP runs the code once per call', `${j1.text} / ${j2.text}`);

  // 11. Guard rails still hold.
  await call('navigate', { url: BASE });
  const j3 = await call('run_js', { code: 'throw new Error("boom")', confirm: true });
  check(j3.err && /boom/.test(j3.text), 'run_js reports the code\'s own error', j3.text);
  const blocked = await call('run_js', { code: '1' });
  check(blocked.err && /BLOCKED/.test(blocked.text), 'run_js without confirm is blocked');
  const pw = await call('form_input', { selector: '#pass', value: 'x' });
  check(pw.err && /password/i.test(pw.text), 'form_input refuses password field', pw.text);
} catch (e) {
  console.log('FAIL harness:', e.message);
  failed++;
} finally {
  browser.kill();
  srv.stdin.end();
  web.close();
  await sleep(800);
  try { fs.rmSync(WORK, { recursive: true, force: true }); } catch {}
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
}
