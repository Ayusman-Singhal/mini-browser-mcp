// Real-browser test for the Firefox family (Zen, Firefox): installs the extension as a temporary add-on in a
// throwaway profile through WebDriver BiDi, drives the MCP server the way an agent would, and answers the
// site question with a real (trusted) mouse click, as the user would. Your own Zen / Firefox profile is not used.
//
//   npm run test:firefox                        # finds Zen, then Firefox
//   npm run test:firefox -- "C:/path/zen.exe"   # or give the browser
//   HEADFUL=1 npm run test:firefox              # show the window
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startWeb } from './test-page.js';
import { commonChecks } from './common-checks.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANDIDATES = [
  process.argv[2],
  'C:/Program Files/Zen Browser/zen.exe',
  `${process.env.LOCALAPPDATA}/Zen Browser/zen.exe`,
  '/Applications/Zen.app/Contents/MacOS/zen', '/usr/bin/zen-browser', '/usr/bin/zen',
  'C:/Program Files/Mozilla Firefox/firefox.exe', '/Applications/Firefox.app/Contents/MacOS/firefox', '/usr/bin/firefox',
].filter(Boolean);
const BROWSER = CANDIDATES.find((p) => fs.existsSync(p));
if (!BROWSER) {
  console.log('No Zen or Firefox found. Pass its path: npm run test:firefox -- /path/to/zen');
  process.exit(1);
}
console.log(`browser: ${BROWSER}`);

const WS_PORT = 18880;
const WEB_PORT = 18881;
const BIDI_PORT = 18882;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mbm-ff-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, label, extra = '') => {
  console.log(ok ? 'PASS' : 'FAIL', label, ok ? '' : String(extra).slice(0, 600));
  if (!ok) failed++;
};
const info = (msg) => console.log('INFO', msg);

// The Firefox package, as build.py makes it, talking to the test port.
const EXT = path.join(WORK, 'ext');
fs.cpSync(path.join(REPO, 'extension'), EXT, { recursive: true });
fs.rmSync(path.join(EXT, 'background.js'));
const man = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
man.permissions = man.permissions.filter((p) => p !== 'debugger');
man.background = { scripts: man.background.scripts };
fs.writeFileSync(path.join(EXT, 'manifest.json'), JSON.stringify(man, null, 2));
const core = path.join(EXT, 'bg', 'core.js');
fs.writeFileSync(core, fs.readFileSync(core, 'utf8').replace('const PORT = 8765;', `const PORT = ${WS_PORT};`));

// A quiet profile: no first-run pages, no updates, no default-browser question.
const PROFILE = path.join(WORK, 'profile');
fs.mkdirSync(PROFILE);
fs.writeFileSync(path.join(PROFILE, 'user.js'), [
  ['browser.shell.checkDefaultBrowser', false], ['browser.startup.homepage_override.mstone', 'ignore'],
  ['browser.aboutwelcome.enabled', false], ['app.update.enabled', false], ['app.update.auto', false],
  ['datareporting.policy.dataSubmissionEnabled', false], ['toolkit.telemetry.reportingpolicy.firstRun', false],
  ['zen.welcome-screen.seen', true], ['browser.tabs.warnOnClose', false], ['extensions.autoDisableScopes', 0],
].map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n') + '\n');

const web = startWeb(WEB_PORT);
const browser = spawn(BROWSER, [
  '-no-remote', '-profile', PROFILE, '--remote-debugging-port', String(BIDI_PORT),
  ...(process.env.HEADFUL ? [] : ['-headless']), 'about:blank',
], { stdio: 'ignore' });

// ---- WebDriver BiDi ----
let bidi = null;
let bidiId = 0;
const bidiWait = new Map();
async function bidiConnect() {
  for (let i = 0; i < 60; i++) {
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${BIDI_PORT}/session`);
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id != null) bidiWait.get(m.id)?.(m);
      };
      bidi = ws;
      return;
    } catch {
      await sleep(500);
    }
  }
  throw new Error('WebDriver BiDi did not start');
}
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++bidiId;
  bidiWait.set(id, (m) => (m.type === 'error' ? reject(new Error(`${method}: ${m.error} ${m.message}`)) : resolve(m.result)));
  bidi.send(JSON.stringify({ id, method, params }));
});
// Run an expression in the page of a tab (its own realm, not the extension's).
const evalIn = async (context, expression) => (await send('script.evaluate', {
  expression, target: { context }, awaitPromise: true, resultOwnership: 'none',
})).result?.value;
const contextFor = async (match) => {
  const { contexts } = await send('browsingContext.getTree', {});
  return contexts.find((c) => match(c.url))?.context;
};
// A real mouse click, as the user makes it (trusted events).
const userClick = (context, x, y) => send('input.performActions', {
  context,
  actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
    { type: 'pointerMove', x: Math.round(x), y: Math.round(y) }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 },
  ] }],
});

// ---- MCP servers (agent sessions) ----
const servers = [];
function startServer(clientName) {
  const child = spawn(process.execPath, [path.join(REPO, 'server.js')], {
    env: { ...process.env, MINI_BROWSER_PORT: String(WS_PORT), MINI_BROWSER_PIN_FILE: path.join(WORK, 'pins.json') },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  servers.push(child);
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
  const rpc = (method, params) => new Promise((res) => {
    const id = ++k;
    wait.set(id, res);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: clientName, version: '0' } });
  const call = async (name, args = {}) => {
    const r = await rpc('tools/call', { name, arguments: args });
    const content = r.result?.content || [];
    return {
      err: !!r.result?.isError,
      text: content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'),
      images: content.filter((c) => c.type === 'image'),
    };
  };
  return { call, stop: () => child.stdin.end() };
}

// Answers the "Let <agent> act on <host>?" card in the tab with the user's own click on Allow.
// The card sits under the banner, centered; its height depends on how its text wraps, so a few rows are tried.
async function allowSite(urlMatch, pendingCall) {
  const context = await contextFor(urlMatch);
  const vw = await evalIn(context, 'innerWidth');
  const card = Math.min(420, vw * 0.92);
  const x = (vw - card) / 2 + 16 + (card - 32 - 16) / 6;
  let settled = false;
  pendingCall.then(() => { settled = true; });
  for (const y of [168, 150, 186, 135, 200]) {
    await userClick(context, x, y);
    await sleep(500);
    if (settled) return true;
  }
  return false;
}

const BASE = `http://127.0.0.1:${WEB_PORT}/`;
try {
  await bidiConnect();
  await send('session.new', { capabilities: {} });
  const installed = await send('webExtension.install', { extensionData: { type: 'path', path: EXT } });
  check(!!installed?.extension, 'extension installed as a temporary add-on', JSON.stringify(installed));

  const A = startServer('codex-mcp-client');
  let up = false;
  let listed = '';
  for (let i = 0; i < 40 && !up; i++) {
    await sleep(500);
    listed = (await A.call('browsers_list')).text;
    up = /in control/.test(listed);
  }
  check(up, `extension connected (${listed.trim()})`, listed);
  if (!up) throw new Error('no extension');

  const open = await A.call('tab_open', { url: BASE });
  check(!open.err && /E2E/.test(open.text), 'tab_open', open.text);
  const tabs = await A.call('tabs_list');
  if (/"group": "Codex"/.test(tabs.text)) check(true, 'agent tab opens in a tab group named after the agent');
  else info(`no tab group (this browser may not offer tab groups to extensions): ${tabs.text.replace(/\s+/g, ' ')}`);
  const read = await A.call('page_text');
  check(!read.err && /Test page/.test(read.text) && !/working here/.test(read.text), 'page_text, without the banner', read.text.slice(0, 200));
  const found = await A.call('find', { query: 'login button' });
  check(/\[1\] button "Sign in"/.test(found.text), 'find', found.text);

  // Site permission, answered with a real click on Allow in the tab.
  const first = A.call('click', { selector: '#user' });
  await sleep(1000);
  const answered = await allowSite((u) => u.startsWith(BASE), first);
  const firstResult = await Promise.race([first, sleep(3000).then(() => ({ err: true, text: 'no answer' }))]);
  check(answered && !firstResult.err, 'site question answered by the user\'s click on Allow; the click goes ahead', firstResult.text);
  if (!answered) throw new Error('could not answer the site question');

  await commonChecks({ call: A.call, check, BASE, REPO, mode: 'firefox' });

  // GIF of a few steps; the page decodes it to check it is a real GIF.
  const gifFile = path.join(WORK, 'steps.gif');
  await A.call('gif_record', { action: 'start' });
  await A.call('scroll', { direction: 'down' });
  await A.call('click', { selector: '#ping' });
  await A.call('scroll', { direction: 'top' });
  const g = await A.call('gif_record', { action: 'stop', path: gifFile });
  const bytes = fs.existsSync(gifFile) ? fs.readFileSync(gifFile) : Buffer.alloc(0);
  const context = await contextFor((u) => u.startsWith(BASE));
  const size = bytes.length ? await evalIn(context, `(async () => {
    const bin = atob(${JSON.stringify(bytes.toString('base64'))});
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(bin, (c) => c.charCodeAt(0))], { type: 'image/gif' }));
    return bmp.width + 'x' + bmp.height;
  })()`).catch((e) => e.message) : null;
  check(!g.err && bytes.slice(0, 6).toString() === 'GIF89a' && /^\d{3,}x\d+$/.test(String(size)), `gif_record (${g.text.split(':').pop().trim()}; decoded ${size})`, g.text);

  // A second agent session: own tabs (and group), and no access to the first one's tabs.
  const B = startServer('claude-code');
  let up2 = false;
  for (let i = 0; i < 30 && !up2; i++) {
    await sleep(300);
    up2 = /in control/.test((await B.call('browsers_list')).text);
  }
  const open2 = await B.call('tab_open', { url: BASE + '?two' });
  const listA = await A.call('tabs_list');
  const listB = await B.call('tabs_list');
  check(up2 && !open2.err && listB.text.includes('?two') && !listA.text.includes('?two'), 'a second agent session has its own tabs',
    `${listA.text}\n---\n${listB.text}`);
  if (/"group": "Claude Code"/.test(listB.text)) check(true, 'the second session gets its own tab group');
  const aTab = JSON.parse(listA.text)[0].id;
  const cross = await B.call('page_text', { tabId: aTab });
  check(cross.err && /another agent session \(Codex\)/.test(cross.text), 'a session cannot use another session\'s tab', cross.text);
  B.stop();
} catch (e) {
  console.log('FAIL harness:', e.message);
  failed++;
} finally {
  for (const s of servers) s.stdin.end();
  try { await send('session.end', {}); } catch {}
  bidi?.close();
  browser.kill();
  web.close();
  await sleep(1500);
  try { fs.rmSync(WORK, { recursive: true, force: true }); } catch {}
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
}
