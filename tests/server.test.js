// Smoke test: starts server.js, fakes the extension, checks the MCP round trip,
// the tool annotations, and that every declared tool relays end to end.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 18765;
// Own pin file, so the fake extension never pairs with the real server config.
const PIN_FILE = path.join(os.tmpdir(), `mbm-test-pins-${process.pid}.json`);
fs.rmSync(PIN_FILE, { force: true });
const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  cwd: ROOT,
  env: { ...process.env, MINI_BROWSER_PORT: String(PORT), MINI_BROWSER_PIN_FILE: PIN_FILE, MINI_BROWSER_HANDOFF_IDLE_MS: '1500', MINI_BROWSER_PORT_COUNT: '1' },
  stdio: ['pipe', 'pipe', 'inherit'],
});

const waiting = new Map();
let buf = '';
srv.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const msg = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    waiting.get(msg.id)?.(msg);
  }
});
let id = 0;
const rpc = (method, params) => new Promise((res) => {
  const n = ++id;
  waiting.set(n, res);
  srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, label) => { console.log(ok ? 'PASS' : 'FAIL', label); if (!ok) process.exitCode = 1; };

await sleep(500);

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
check(init.result?.serverInfo?.name === 'mini-browser', 'initialize');
check(init.result?.protocolVersion === '2025-06-18', 'protocol version echoed');

const older = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } });
check(older.result?.protocolVersion === '2025-03-26', 'older supported version echoed');

const unknown = await rpc('initialize', { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: 't', version: '0' } });
check(unknown.result?.protocolVersion === '2025-11-25', 'unsupported version falls back to the newest');
const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
check(init.result?.serverInfo?.version === pkgVersion, 'serverInfo.version comes from package.json');
check(typeof init.result?.instructions === 'string' && /untrusted/.test(init.result.instructions), 'instructions sent');

// Clients that ask for resources or prompts get empty lists, not an error.
const res = await rpc('resources/list', {});
const prompts = await rpc('prompts/list', {});
const templates = await rpc('resources/templates/list', {});
check(Array.isArray(res.result?.resources) && Array.isArray(prompts.result?.prompts) &&
  Array.isArray(templates.result?.resourceTemplates), 'resources/list and prompts/list answer empty');
const nope = await rpc('no/such', {});
check(nope.error?.code === -32601, 'unknown method gets -32601');

const list = await rpc('tools/list', {});
check(list.result?.tools?.length === 27, `tools/list (${list.result?.tools?.length} tools)`);

// Schemas every MCP client accepts (Claude, Codex / OpenAI, Gemini, Kimi, GLM, OpenCode, Cursor...):
// one plain type per property, items on every array, required names that exist, no $ref / oneOf.
const schemaProblems = [];
const PLAIN = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array']);
const walk = (where, sch) => {
  if (!sch || typeof sch !== 'object') return schemaProblems.push(`${where}: no schema`);
  if (!PLAIN.has(sch.type)) schemaProblems.push(`${where}: type ${JSON.stringify(sch.type)}`);
  for (const bad of ['$ref', 'oneOf', 'anyOf', 'allOf', '$schema', 'additionalProperties']) {
    if (bad in sch) schemaProblems.push(`${where}: uses ${bad}`);
  }
  if (sch.type === 'array') walk(`${where}[]`, sch.items);
  if (sch.type === 'object' && sch.properties) {
    for (const [k, v] of Object.entries(sch.properties)) walk(`${where}.${k}`, v);
    for (const r of sch.required || []) if (!(r in sch.properties)) schemaProblems.push(`${where}: required ${r} not a property`);
  }
};
for (const t of list.result?.tools || []) {
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(t.name)) schemaProblems.push(`${t.name}: name`);
  if (!t.description || t.description.length > 1024) schemaProblems.push(`${t.name}: description length`);
  walk(t.name, t.inputSchema);
}
check(schemaProblems.length === 0, `tool schemas are portable${schemaProblems.length ? ` (${schemaProblems.join('; ')})` : ''}`);

// Every tool must declare all four hints as explicit booleans, plus a title.
const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'];
const missing = (list.result?.tools || [])
  .filter((t) => !t.annotations || typeof t.annotations.title !== 'string' ||
    HINTS.some((h) => typeof t.annotations[h] !== 'boolean'))
  .map((t) => t.name);
check(missing.length === 0, `all tools carry title + four boolean hints${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`);

const noExt = await rpc('tools/call', { name: 'tabs_list', arguments: {} });
check(noExt.result?.isError && /not connected/.test(noExt.result.content[0].text), 'error when extension missing');

// A web page origin must be refused.
const refused = await new Promise((res) => {
  const bad = new WebSocket(`ws://127.0.0.1:${PORT}`, { origin: 'https://evil.example' });
  bad.on('open', () => { bad.close(); res(false); });
  bad.on('error', () => res(true));
});
check(refused, 'web page origin refused');

// Fake extension: answers every method so each tool's relay path can be exercised.
const TAB = { id: 1, active: true, title: 'Hi', url: 'https://x.test' };
const fake = new WebSocket(`ws://127.0.0.1:${PORT}`, { origin: 'chrome-extension://abc' });
await new Promise((r) => fake.on('open', r));
const fakeCalls = [];
fake.on('message', (d) => {
  const m = JSON.parse(d);
  if (m.method) fakeCalls.push(m);
  const ok = (result) => fake.send(JSON.stringify({ id: m.id, result }));
  switch (m.method) {
    case 'tabs_list': return ok([TAB]);
    case 'tab_open': return ok({ ...TAB, id: 2, title: 'New' });
    case 'tab_close': return ok('closed');
    case 'navigate': return ok(TAB);
    case 'page_text': return ok('Hello page');
    case 'page_elements': return ok('2 elements\n[1] a "x"');
    case 'click':
      return m.params?.index === 9
        ? fake.send(JSON.stringify({ id: m.id, error: 'No element [9]' }))
        : ok('clicked a "x"');
    case 'type': return ok('typed into input');
    case 'scroll': return ok('scrolled to 100');
    case 'screenshot': return ok({ image: 'data:image/jpeg;base64,QUJD', note: 'Screenshot of tab 1: 100x50 px' });
    case 'upload_file': return ok('attached 1 file(s)');
    case 'find': return ok('1 match for "search"\n[1] input search "Search"');
    case 'read_page': return ok('3 elements\nnav "Main"\n  [1] a "Home"');
    case 'gif_record':
      return m.params?.action === 'stop'
        ? ok({ gif: Buffer.from('GIF89a-test').toString('base64'), frames: 2, width: 1, height: 1, seconds: 1.5 })
        : ok('Recording.');
    case 'run_js':
      return m.params?.confirm === true ? ok('42') : fake.send(JSON.stringify({ id: m.id, error: 'BLOCKED: run_js needs confirm' }));
    default: return ok('ok');
  }
});
await sleep(200);

const tabs = await rpc('tools/call', { name: 'tabs_list', arguments: {} });
check(/x\.test/.test(tabs.result?.content?.[0]?.text), 'tabs_list relayed');

// A second browser waits on standby: it gets state messages, never the calls.
const second = new WebSocket(`ws://127.0.0.1:${PORT}`, { origin: 'moz-extension://def' });
const secondStates = [];
let secondGotCall = false;
second.on('message', (d) => {
  const m = JSON.parse(d);
  if (m.type === 'state') secondStates.push(m); else secondGotCall = true;
});
await new Promise((r) => second.on('open', r));
second.send(JSON.stringify({ type: 'hello', name: 'Firefox' }));
await sleep(300);
const still = await rpc('tools/call', { name: 'tabs_list', arguments: {} });
check(!still.result?.isError && !secondGotCall && secondStates.at(-1)?.active === false,
  'second browser waits on standby, original keeps the session');

const listed = await rpc('tools/call', { name: 'browsers_list', arguments: {} });
const ltext = listed.result?.content?.[0]?.text || '';
check(/\(in control\)/.test(ltext) && /Firefox \(standby\)/.test(ltext), 'browsers_list shows control and standby');
const secondId = secondStates.at(-1)?.id;
const firstId = Number((ltext.match(/#(\d+) [^\n]*\(in control\)/) || [])[1]);

const sel = await rpc('tools/call', { name: 'browser_select', arguments: { id: secondId } });
await sleep(200);
check(!sel.result?.isError && secondStates.at(-1)?.active === true, 'browser_select moves control');
second.send(JSON.stringify({ type: 'release' }));
await sleep(300);
const back = await rpc('tools/call', { name: 'tabs_list', arguments: {} });
check(!back.result?.isError && /x\.test/.test(back.result?.content?.[0]?.text), 'release hands control back');
const unknownBrowser = await rpc('tools/call', { name: 'browser_select', arguments: { id: 999 } });
check(unknownBrowser.result?.isError, 'browser_select refuses an unknown id');

// Pairing repair (0.9.0): a reinstalled Firefox-family extension arrives with a new moz UUID and
// the stale pin used to lock it out forever. The popup's Pair button and the day-stale prune fix it.
const savedPins = fs.readFileSync(PIN_FILE, 'utf8');
const staleDay = new Date(Date.now() - 2 * 86400000);
const writePins = (list, when) => { fs.writeFileSync(PIN_FILE, JSON.stringify(list) + '\n'); if (when) fs.utimesSync(PIN_FILE, when, when); };
const tryOpen = (origin) => new Promise((res) => {
  const s = new WebSocket(`ws://127.0.0.1:${PORT}`, { origin });
  const to = setTimeout(() => { try { s.close(); } catch {} res(false); }, 2500);
  s.on('open', () => { clearTimeout(to); res(s); });
  s.on('error', () => { clearTimeout(to); res(false); });
});
writePins(['chrome-extension://abc', 'moz-extension://old-uuid'], staleDay);
const psRes = await fetch(`http://127.0.0.1:${PORT}/pair-status`, { headers: { origin: 'moz-extension://new-uuid' } });
const ps = await psRes.json();
check(psRes.ok && ps.paired === false && ps.canPair === true, 'pair-status reports an unpaired extension behind a stale pin');
const pairRes = await fetch(`http://127.0.0.1:${PORT}/pair`, { method: 'POST', headers: { origin: 'moz-extension://new-uuid', 'x-mini-browser': 'pair' } });
const pairJson = await pairRes.json().catch(() => ({}));
const pinsAfterPair = JSON.parse(fs.readFileSync(PIN_FILE, 'utf8'));
check(pairRes.ok && pairJson.paired === true && pinsAfterPair.includes('moz-extension://new-uuid')
  && !pinsAfterPair.includes('moz-extension://old-uuid') && pinsAfterPair.includes('chrome-extension://abc'),
  'POST /pair replaces the stale same-scheme pin and keeps the other scheme');
writePins(['chrome-extension://abc', 'moz-extension://ancient-uuid'], staleDay);
const fresh = await tryOpen('moz-extension://fresh-uuid');
const pinsAfterPrune = JSON.parse(fs.readFileSync(PIN_FILE, 'utf8'));
check(fresh !== false && pinsAfterPrune.includes('moz-extension://fresh-uuid') && !pinsAfterPrune.includes('moz-extension://ancient-uuid'),
  'a day-old same-scheme pin is pruned on connect and the newcomer paired');
if (fresh) fresh.close();
const stranger = await tryOpen('moz-extension://stranger-uuid');
check(stranger === false, 'a fresh same-scheme pin still refuses a stranger origin');
fs.writeFileSync(PIN_FILE, savedPins); // restore for the sections below (open sockets are unaffected)

const shot = await rpc('tools/call', { name: 'screenshot', arguments: {} });
check(shot.result?.content?.[0]?.type === 'image' && shot.result.content[0].data === 'QUJD', 'screenshot becomes image content');
check(shot.result?.content?.[1]?.type === 'text' && /100x50/.test(shot.result.content[1].text), 'screenshot note follows as text');

const click = await rpc('tools/call', { name: 'click', arguments: { index: 9 } });
check(click.result?.isError && /No element/.test(click.result.content[0].text), 'extension error relayed');

const missingFile = await rpc('tools/call', { name: 'upload_file', arguments: { paths: [path.join(ROOT, 'no-such-file.mp4')], confirm: true } });
check(missingFile.result?.isError && /File not found/.test(missingFile.result.content[0].text), 'upload_file refuses a missing file');
const relative = await rpc('tools/call', { name: 'upload_file', arguments: { paths: ['package.json'], confirm: true } });
check(relative.result?.isError && /absolute/.test(relative.result.content[0].text), 'upload_file refuses a relative path');

// Exercise every declared tool end to end through the relay.
const TOOL_ARGS = {
  tabs_list: {},
  tab_open: { url: 'https://x.test' },
  tab_close: { tabId: 1 },
  navigate: { tabId: 1, url: 'https://x.test' },
  page_text: {},
  page_elements: {},
  click: { index: 1 },
  type: { index: 1, text: 'hi' },
  scroll: { direction: 'down', x: 300, y: 400 },
  screenshot: {},
  upload_file: { paths: [path.join(ROOT, 'package.json')], confirm: true },
  press_keys: { keys: ['Tab'] },
  click_at: { x: 10, y: 20, button: 'right', clicks: 2, modifiers: 'ctrl' },
  drag: { from_x: 10, from_y: 20, to_x: 200, to_y: 20 },
  read_page: {},
  find: { query: 'search box' },
  form_input: { index: 1, value: 'Blue' },
  hover: { index: 1 },
  wait_for: { text: 'Done' },
  console_messages: {},
  network_requests: {},
  run_js: { code: '6 * 7', confirm: true },
  resize_window: { width: 1280, height: 800 },
  gif_record: { action: 'start' },
  batch: { actions: [{ tool: 'page_text' }, { tool: 'screenshot' }] },
  browsers_list: {},
  browser_select: { id: firstId },
};
for (const tool of list.result.tools) {
  const args = TOOL_ARGS[tool.name];
  const r = await rpc('tools/call', { name: tool.name, arguments: args });
  const content = r.result?.content?.[0];
  const wantImage = tool.name === 'screenshot';
  if (!args) { check(false, `tool relay: ${tool.name} has no test arguments`); continue; }
  check(!r.result?.isError && content &&
    content.type === (wantImage ? 'image' : 'text'),
  `tool relay: ${tool.name}`);
}

// gif_record stop: the server saves the GIF the extension encoded, where the agent asked.
const gifFile = path.join(os.tmpdir(), `mbm-test-${process.pid}.gif`);
const gifBad = await rpc('tools/call', { name: 'gif_record', arguments: { action: 'stop', path: 'relative.gif' } });
check(gifBad.result?.isError && /absolute/.test(gifBad.result.content[0].text), 'gif_record refuses a relative path');
const gifSaved = await rpc('tools/call', { name: 'gif_record', arguments: { action: 'stop', path: gifFile } });
check(!gifSaved.result?.isError && fs.existsSync(gifFile) && fs.readFileSync(gifFile, 'latin1') === 'GIF89a-test' &&
  /2 frames/.test(gifSaved.result.content[0].text), `gif_record saves the GIF (${gifSaved.result?.content?.[0]?.text})`);
fs.rmSync(gifFile, { force: true });

// batch: runs steps in order and returns every result, images included.
const batch = await rpc('tools/call', { name: 'batch', arguments: { actions: [
  { tool: 'find', args: { query: 'search' } },
  { tool: 'screenshot' },
] } });
const bc = batch.result?.content || [];
check(!batch.result?.isError && /\[1\/2\] find/.test(bc[0]?.text) && /Search/.test(bc[1]?.text) &&
  bc.some((c) => c.type === 'image'), 'batch runs steps in order');

const stopped = await rpc('tools/call', { name: 'batch', arguments: { actions: [
  { tool: 'run_js', args: { code: '1' } },
  { tool: 'page_text' },
] } });
const st = (stopped.result?.content || []).map((c) => c.text).join('\n');
check(stopped.result?.isError && /BLOCKED/.test(st) && /1 remaining step/.test(st) && !/Hello page/.test(st),
  'batch stops at the first error');

const kept = await rpc('tools/call', { name: 'batch', arguments: { stop_on_error: false, actions: [
  { tool: 'nope' },
  { tool: 'page_text' },
] } });
const kt = (kept.result?.content || []).map((c) => c.text).join('\n');
check(kept.result?.isError && /Unknown tool: nope/.test(kt) && /Hello page/.test(kt), 'batch can continue past errors');

const nested = await rpc('tools/call', { name: 'batch', arguments: { actions: [{ tool: 'batch', args: { actions: [] } }] } });
check(nested.result?.isError, 'batch refuses nested batch');

// Chromium extension: upload_file passes paths only, never file bytes.
fakeCalls.length = 0;
await rpc('tools/call', { name: 'upload_file', arguments: { paths: [path.join(ROOT, 'package.json')], confirm: true } });
check(fakeCalls[0]?.params?.paths?.length === 1 && !fakeCalls[0].params.files, 'upload_file sends paths only to Chromium');

// Firefox / Zen extension (no DevTools protocol): the server sends the file bytes inline.
fake.send(JSON.stringify({ type: 'hello', name: 'Zen', caps: { debugger: false } }));
await sleep(200);
fakeCalls.length = 0;
await rpc('tools/call', { name: 'upload_file', arguments: { paths: [path.join(ROOT, 'package.json')], confirm: true } });
const sent = fakeCalls[0]?.params?.files?.[0];
const want = fs.readFileSync(path.join(ROOT, 'package.json')).toString('base64');
check(sent?.name === 'package.json' && sent.type === 'application/json' && sent.data === want,
  'upload_file sends file bytes to Firefox / Zen');
const zenListed = await rpc('tools/call', { name: 'browsers_list', arguments: {} });
check(/Zen \(in control\)/.test(zenListed.result?.content?.[0]?.text), 'browser name from hello is shown');

// The agent's name (from the MCP client) travels with every call, for the tab group and the banner.
await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
fakeCalls.length = 0;
await rpc('tools/call', { name: 'page_text', arguments: {} });
check(fakeCalls[0]?.agent === 'Claude Code', `agent name sent to the extension (${fakeCalls[0]?.agent})`);

const sessionA = fakeCalls[0]?.session;
check(typeof sessionA === 'string' && sessionA.length > 8, 'every call carries the session id');

// Sessions side by side: a second server takes the next free port, and the extension (connected to both)
// tells their calls apart by session id.
{
  const srvC = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, MINI_BROWSER_PORT: String(PORT), MINI_BROWSER_PIN_FILE: PIN_FILE },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const got = new Map();
  let bufC = '';
  srvC.stdout.on('data', (d) => {
    bufC += d;
    let i;
    while ((i = bufC.indexOf('\n')) >= 0) {
      const m = JSON.parse(bufC.slice(0, i));
      bufC = bufC.slice(i + 1);
      got.get(m.id)?.(m);
    }
  });
  const rpcC = (n, method, params) => new Promise((res) => {
    got.set(n, res);
    srvC.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });
  await sleep(400);
  await rpcC(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: '0' } });
  const states = [];
  const callsC = [];
  const fakeC = new WebSocket(`ws://127.0.0.1:${PORT + 1}`, { origin: 'chrome-extension://abc' });
  fakeC.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.type === 'state') states.push(m);
    if (!m.method) return;
    callsC.push(m);
    fakeC.send(JSON.stringify({ id: m.id, result: 'page in session C' }));
  });
  await new Promise((r) => fakeC.on('open', r));
  await sleep(200);
  const rC = await rpcC(2, 'tools/call', { name: 'page_text', arguments: {} });
  const rA = await rpc('tools/call', { name: 'page_text', arguments: {} });
  check(!rC.result?.isError && /session C/.test(rC.result.content[0].text) && /Hello page/.test(rA.result?.content?.[0]?.text),
    'a second session runs side by side on the next port');
  check(states.at(-1)?.agent === 'Codex' && states.at(-1)?.session === callsC[0]?.session && callsC[0]?.session !== sessionA,
    `the extension learns each session's id and agent name (${states.at(-1)?.agent})`);
  fakeC.close();
  srvC.stdin.end();
  await sleep(300);
}

// New arguments reach the extension unchanged.
fakeCalls.length = 0;
await rpc('tools/call', { name: 'scroll', arguments: { index: 4 } });
await rpc('tools/call', { name: 'screenshot', arguments: { region: [0, 0, 100, 50] } });
check(fakeCalls[0]?.params?.index === 4 && fakeCalls[1]?.params?.region?.length === 4, 'scroll index and screenshot region relayed');

// Two agent sessions: a second server on the same port takes the browser over once the first is idle,
// instead of failing with "port in use".
const srvB = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  cwd: ROOT,
  env: { ...process.env, MINI_BROWSER_PORT: String(PORT), MINI_BROWSER_PIN_FILE: PIN_FILE, MINI_BROWSER_PORT_COUNT: '1' },
  stdio: ['pipe', 'pipe', 'ignore'],
});
const waitingB = new Map();
let bufB = '';
srvB.stdout.on('data', (d) => {
  bufB += d;
  let i;
  while ((i = bufB.indexOf('\n')) >= 0) {
    const m = JSON.parse(bufB.slice(0, i));
    bufB = bufB.slice(i + 1);
    waitingB.get(m.id)?.(m);
  }
});
let idB = 0;
const rpcB = (method, params) => new Promise((res) => {
  const n = ++idB;
  waitingB.set(n, res);
  srvB.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
});
const textOf = (r) => r.result?.content?.map((c) => c.text).join(' ') || '';
await sleep(400);
await rpcB('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'opencode', version: '0' } });
await rpc('tools/call', { name: 'page_text', arguments: {} });
const busyB = await rpcB('tools/call', { name: 'page_text', arguments: {} });
check(busyB.result?.isError && /in use by Claude Code/.test(textOf(busyB)), `a second session waits while the first is busy (${textOf(busyB).slice(0, 80)})`);
// The first server drops the extension with code 4001; the extension reconnects, now to the second server.
let fakeB = null;
const callsB = [];
// Like the real extension: retry shortly after a 4001 close, and again on failure.
const reconnectB = () => {
  fakeB = new WebSocket(`ws://127.0.0.1:${PORT}`, { origin: 'chrome-extension://abc' });
  fakeB.on('error', () => setTimeout(reconnectB, 300));
  fakeB.on('message', (d) => {
    const m = JSON.parse(d);
    if (!m.method) return;
    callsB.push(m);
    fakeB.send(JSON.stringify({ id: m.id, result: 'page in session B' }));
  });
};
fake.on('close', (code) => { if (code === 4001) setTimeout(reconnectB, 300); });
await sleep(1700);
const tookB = await rpcB('tools/call', { name: 'page_text', arguments: {} });
check(!tookB.result?.isError && /session B/.test(textOf(tookB)) && callsB[0]?.agent === 'OpenCode',
  `a second session takes the browser over from an idle one (${textOf(tookB).slice(0, 80)})`);
const backA = await rpc('tools/call', { name: 'page_text', arguments: {} });
check(backA.result?.isError && /in use by OpenCode/.test(textOf(backA)), `the first session is told who has the browser (${textOf(backA).slice(0, 80)})`);
fakeB?.close();
srvB.stdin.end();

fake.close();
srv.stdin.end();

// MINI_BROWSER_TOOLS: a preset plus extra names, minus switched-off tools.
const PORT2 = PORT + 1;
const srv2 = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  cwd: ROOT,
  env: { ...process.env, MINI_BROWSER_PORT: String(PORT2), MINI_BROWSER_PIN_FILE: PIN_FILE, MINI_BROWSER_TOOLS: 'core,console_messages,-run_js,-click_at' },
  stdio: ['pipe', 'pipe', 'ignore'],
});
const answers = [];
let buf2 = '';
srv2.stdout.on('data', (d) => {
  buf2 += d;
  let i;
  while ((i = buf2.indexOf('\n')) >= 0) { answers.push(JSON.parse(buf2.slice(0, i))); buf2 = buf2.slice(i + 1); }
});
const send2 = (n, method, params) => srv2.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
await sleep(400);
send2(1, 'tools/list', {});
send2(2, 'tools/call', { name: 'run_js', arguments: { code: '1', confirm: true } });
send2(3, 'tools/call', { name: 'batch', arguments: { actions: [{ tool: 'run_js', args: { code: '1', confirm: true } }] } });
await sleep(400);
const names = (answers.find((a) => a.id === 1)?.result?.tools || []).map((t) => t.name);
check(names.includes('find') && names.includes('console_messages') && !names.includes('run_js') &&
  !names.includes('click_at') && !names.includes('page_elements'), `MINI_BROWSER_TOOLS filters the list (${names.length} tools)`);
const off = answers.find((a) => a.id === 2)?.result;
check(off?.isError && /switched off/.test(off.content[0].text), 'a switched-off tool is refused');
const offBatch = answers.find((a) => a.id === 3)?.result;
check(offBatch?.isError && /switched off/.test(offBatch.content.map((c) => c.text).join(' ')), 'batch cannot reach a switched-off tool');
srv2.stdin.end();
