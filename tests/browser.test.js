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
import { startWeb } from './test-page.js';
import { commonChecks } from './common-checks.js';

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
fs.cpSync(path.join(REPO, 'extension'), EXT, { recursive: true });
const bg = path.join(EXT, 'bg', 'core.js');
fs.writeFileSync(bg, fs.readFileSync(bg, 'utf8').replace('const PORT = 8765;', `const PORT = ${WS_PORT};`));
const man = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
man.background = { service_worker: 'background.js' };
// NODEBUG=1: no DevTools protocol, so the Firefox / Zen fallbacks run (synthetic input, inline upload).
const NODEBUG = process.env.NODEBUG === '1';
if (NODEBUG) man.permissions = man.permissions.filter((p) => p !== 'debugger');
delete man.browser_specific_settings;
fs.writeFileSync(path.join(EXT, 'manifest.json'), JSON.stringify(man, null, 2));

const web = startWeb(WEB_PORT);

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
// An agent session in the extension, found by its agent name (as an expression for swEval).
const SESSION = (agent) => `[...sessions.values()].find((s) => s.agent === ${JSON.stringify(agent)})`;
// The banner in a session's current tab, read from the extension's side (it lives in a closed shadow root).
const banner = (agent) => swEval(`(async () => {
  const s = ${SESSION(agent)};
  const [r] = await chrome.scripting.executeScript({ target: { tabId: s.last }, func: () => {
    const o = globalThis.__mbmOverlay;
    return o ? { text: o.text.textContent, label: o.label.textContent, on: o.wrap.classList.contains('on'),
      button: o.btn.textContent, visibility: o.host.style.getPropertyValue('visibility') || 'visible' } : null;
  } });
  return r.result;
})()`);

// A second MCP server, as a second agent session (it takes the next free port).
function startServer(clientName) {
  const child = spawn(process.execPath, [path.join(REPO, 'server.js')], {
    env: { ...process.env, MINI_BROWSER_PORT: String(WS_PORT), MINI_BROWSER_PIN_FILE: path.join(WORK, 'pins.json') },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const wait = new Map();
  let b = '';
  let k = 0;
  child.stdout.on('data', (d) => {
    b += d;
    let i;
    while ((i = b.indexOf('\n')) >= 0) {
      const m = JSON.parse(b.slice(0, i));
      b = b.slice(i + 1);
      wait.get(m.id)?.(m);
    }
  });
  const rpc2 = (method, params) => new Promise((res) => {
    const id = ++k;
    wait.set(id, res);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  rpc2('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: clientName, version: '0' } });
  extraServers.push(child);
  return {
    async call(name, args = {}) {
      const r = await rpc2('tools/call', { name, arguments: args });
      const text = (r.result?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      return { err: !!r.result?.isError, text };
    },
    async stop() { child.stdin.end(); await sleep(300); },
  };
}
const extraServers = [];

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
    const s = ${SESSION('Codex')};
    const g = s?.groupId != null ? await chrome.tabGroups.get(s.groupId) : null;
    return g && { title: g.title, color: g.color };
  })()`);
  check(grp?.title === 'Codex' && grp.color === 'blue', 'agent tab opens in a tab group named after the agent', JSON.stringify(grp));
  check(/"group": "Codex"/.test(tabs.text), 'tabs_list shows the group', tabs.text);
  const readText = await call('page_text');
  const b1 = await banner('Codex');
  check(b1?.on && b1.text === 'Codex is working here' && b1.label === 'Reading page' && b1.button === 'Stop',
    'banner shows "Codex is working here" with the current action', JSON.stringify(b1));
  check(!/working here|Stop/.test(readText.text), 'page_text does not see the banner', readText.text.slice(0, 300));
  const findStop = await call('find', { query: 'stop button' });
  check(!/Stop/.test(findStop.text), 'find does not see the banner button', findStop.text);
  await call('screenshot');
  const b2 = await banner('Codex');
  check(b2?.visibility === 'visible' && b2.label === 'Looking at page', 'banner hidden only during the screenshot', JSON.stringify(b2));

  await swEval(`setStopped(${SESSION('Codex')}, true)`);
  const refused = await call('page_text');
  const b3 = await banner('Codex');
  check(refused.err && /STOPPED/.test(refused.text), 'after Stop every call is refused', refused.text);
  check(b3?.text === 'Codex is stopped' && b3.button === 'Resume', 'banner offers Resume after Stop', JSON.stringify(b3));
  await swEval(`setStopped(${SESSION('Codex')}, false)`);
  const again = await call('page_text');
  check(!again.err, 'Resume lets the agent continue', again.text.slice(0, 200));

  // Site permission: the first click on a new site waits for the user's answer, shown in the tab.
  const firstClick = call('click', { selector: '#user' });
  await sleep(800);
  const asking = await swEval(`(async () => {
    const s = ${SESSION('Codex')};
    const [r] = await chrome.scripting.executeScript({ target: { tabId: s.last }, func: () => {
      const o = globalThis.__mbmOverlay;
      // A click from the page's side is not the user's: it must not answer.
      o?.ask.querySelector('[data-d=once]').click();
      return o && { asking: o.wrap.classList.contains('asking'), q: o.ask.querySelector('.q').textContent };
    } });
    return { ...r.result, badge: await chrome.action.getBadgeText({}), prompts: sitePrompts.size };
  })()`);
  check(asking?.asking && asking.q === 'Let Codex act on 127.0.0.1?' && asking.badge === 'ASK' && asking.prompts === 1,
    'acting on a new site asks the user first (an untrusted click does not answer)', JSON.stringify(asking));
  await swEval('decideSite([...sitePrompts.keys()][0], "once")');
  const clicked = await firstClick;
  check(!clicked.err && /clicked/.test(clicked.text), 'after Allow the action goes ahead', clicked.text);
  const cardGone = await swEval(`(async () => {
    const s = ${SESSION('Codex')};
    const [r] = await chrome.scripting.executeScript({ target: { tabId: s.last },
      func: () => !globalThis.__mbmOverlay.wrap.classList.contains('asking') });
    return r.result;
  })()`);
  check(cardGone === true, 'the question disappears from the tab once answered');
  const noAsk = await call('click', { selector: '#user' });
  check(!noAsk.err, 'Allow lasts for the session', noAsk.text);
  // Block, on another host name for the same server.
  await call('tab_open', { url: `http://localhost:${WEB_PORT}/` });
  const blockedClick = call('click', { selector: '#user' });
  await sleep(800);
  await swEval('decideSite([...sitePrompts.keys()][0], "block")');
  const bc1 = await blockedClick;
  const bc2 = await call('type', { selector: '#user', text: 'x' });
  const readable = await call('page_text');
  check(bc1.err && /said no/.test(bc1.text) && bc2.err && /said no/.test(bc2.text) && !readable.err,
    'Block refuses acting on that site for the session; reading still works', `${bc1.text} | ${bc2.text}`);
  await call('tab_close');

  // Sharing: a tab the user drags into the agent's group becomes an agent tab; dragging it out takes it back.
  const userTab = await swEval(`chrome.tabs.create({ url: ${JSON.stringify(BASE + '?mine')}, active: false }).then((t) => t.id)`);
  await sleep(500);
  const before = await call('tabs_list');
  await swEval(`chrome.tabs.group({ tabIds: [${userTab}], groupId: ${SESSION('Codex')}.groupId })`);
  await sleep(400);
  const shared = await call('tabs_list');
  await swEval(`chrome.tabs.ungroup([${userTab}])`);
  await sleep(400);
  const unshared = await call('tabs_list');
  check(!before.text.includes('?mine') && shared.text.includes('?mine') && !unshared.text.includes('?mine'),
    'dragging a tab into / out of the group shares / unshares it', `${before.text}\n---\n${shared.text}\n---\n${unshared.text}`);

  // A second agent session works side by side: its own port, tab group, tabs, Stop and site answers.
  const second = startServer('claude-code');
  let up2 = false;
  for (let i = 0; i < 30 && !up2; i++) {
    await sleep(300);
    up2 = /in control/.test((await second.call('browsers_list')).text);
  }
  const open2 = await second.call('tab_open', { url: BASE + '?two' });
  const grp2 = await swEval(`(async () => {
    const s = ${SESSION('Claude Code')};
    const g = s?.groupId != null ? await chrome.tabGroups.get(s.groupId) : null;
    return g && { title: g.title, color: g.color, codexGroup: ${SESSION('Codex')}.groupId, own: g.id };
  })()`);
  check(up2 && !open2.err && grp2?.title === 'Claude Code' && grp2.color === 'purple' && grp2.own !== grp2.codexGroup,
    'a second agent session gets its own tab group', JSON.stringify(grp2));
  const list1 = await call('tabs_list');
  const list2 = await second.call('tabs_list');
  check(!list1.text.includes('?two') && list2.text.includes('?two') && !list2.text.includes('"group": "Codex"'),
    'each session lists only its own tabs', `${list1.text}\n---\n${list2.text}`);
  const codexTab = JSON.parse(list1.text)[0].id;
  const cross = await second.call('page_text', { tabId: codexTab });
  check(cross.err && /belongs to another agent session \(Codex\)/.test(cross.text), 'a session cannot use another session\'s tab', cross.text);
  // Site answers are per session ("Allow"), unless "Always allow".
  const click2 = second.call('click', { selector: '#user' });
  await sleep(800);
  const q2 = await swEval('[...sitePrompts.values()].map((q) => q.view.question)');
  await swEval('decideSite([...sitePrompts.keys()][0], "always")');
  const c2 = await click2;
  check(JSON.stringify(q2) === '["Let Claude Code act on 127.0.0.1?"]' && !c2.err, 'each session asks on its own; Always allow',
    `${JSON.stringify(q2)} ${c2.text}`);
  await swEval(`setStopped(${SESSION('Codex')}, true)`);
  const s1 = await call('page_text');
  const s2 = await second.call('page_text');
  await swEval(`setStopped(${SESSION('Codex')}, false)`);
  check(s1.err && /STOPPED/.test(s1.text) && !s2.err, 'Stop stops only that agent', `${s1.text.slice(0, 80)} | ${s2.text.slice(0, 80)}`);
  await second.stop();

  // GIF of the agent's steps.
  const gifFile = path.join(WORK, 'steps.gif');
  const g1 = await call('gif_record', { action: 'start' });
  await call('scroll', { direction: 'down' });
  await call('click', { selector: '#ping' });
  await call('scroll', { direction: 'top' });
  const g2 = await call('gif_record', { action: 'stop', path: gifFile });
  const gifBytes = fs.existsSync(gifFile) ? fs.readFileSync(gifFile) : Buffer.alloc(0);
  const decoded = gifBytes.length ? await swEval(`(async () => {
    const bin = atob(${JSON.stringify(gifBytes.toString('base64'))});
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/gif' }));
    return { width: bmp.width, height: bmp.height };
  })()`).catch((e) => ({ error: e.message })) : null;
  check(!g1.err && !g2.err && gifBytes.slice(0, 6).toString() === 'GIF89a' && gifBytes.at(-1) === 0x3b &&
    /[4-9] frames|\d\d frames/.test(g2.text) && decoded?.width > 100,
  'gif_record saves a GIF the browser can decode', `${g1.text} | ${g2.text} | ${JSON.stringify(decoded)}`);

  await call('tab_open', { url: BASE }).then(() => {}); // the tests below use a fresh agent tab

  // read_page: in Chromium the outline and names come from the browser's accessibility tree
  // (an icon button is named by its image's alt text).
  const rp = await call('read_page');
  const gear = rp.text.match(/\[(\d+)\] button "Settings"/);
  if (!NODEBUG) check(!!gear, 'read_page names elements from the accessibility tree', rp.text.slice(0, 900));
  if (gear) {
    await call('click', { index: Number(gear[1]) });
    const gearOut = await call('run_js', { code: "document.getElementById('out').textContent", confirm: true });
    check(gearOut.text === 'gear', 'read_page numbers work with click', gearOut.text);
  }
  // Console capture from the first line: the inline script's first message (Chromium; tab_open / navigate).
  const early = await call('console_messages');
  if (!NODEBUG) check(/page loaded/.test(early.text), 'console capture includes the first inline message', early.text);

  await commonChecks({ call, check, BASE, REPO, mode: NODEBUG ? 'chromium-nodebug' : 'chromium' });
} catch (e) {
  console.log('FAIL harness:', e.message);
  failed++;
} finally {
  for (const c of extraServers) c.stdin.end();
  browser.kill();
  srv.stdin.end();
  web.close();
  await sleep(800);
  try { fs.rmSync(WORK, { recursive: true, force: true }); } catch {}
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
}
