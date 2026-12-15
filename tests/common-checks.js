// Checks that run the same way in every browser: only MCP tool calls, no browser-specific hooks.
// mode: 'chromium' (DevTools protocol), 'chromium-nodebug' (Firefox code paths in Chromium), 'firefox'.
import fs from 'node:fs';
import path from 'node:path';

export async function commonChecks({ call, check, BASE, REPO, mode }) {
  const noDevtools = mode !== 'chromium';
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
  if (mode === 'chromium-nodebug') check(z.err && /not available/.test(z.text), 'screenshot region refused without zoom support', z.text);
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
  if (noDevtools) check(j1.err && /Nothing was run/.test(j1.text), 'run_js under CSP refuses without running', j1.text);
  else check(j1.text === '1' && j2.text === '2', 'run_js under CSP runs the code once per call', `${j1.text} / ${j2.text}`);

  // 11. Guard rails still hold.
  await call('navigate', { url: BASE });
  const j3 = await call('run_js', { code: 'throw new Error("boom")', confirm: true });
  check(j3.err && /boom/.test(j3.text), 'run_js reports the code\'s own error', j3.text);
  const blocked = await call('run_js', { code: '1' });
  check(blocked.err && /BLOCKED/.test(blocked.text), 'run_js without confirm is blocked');
  const pw = await call('form_input', { selector: '#pass', value: 'x' });
  check(pw.err && /password/i.test(pw.text), 'form_input refuses password field', pw.text);

  // 12. CAPTCHA guard: provider widgets/frames and bot-check text block actions and warn on
  // reads; invisible or hidden widgets do not block (fewer false positives).
  await call('navigate', { url: BASE + 'captcha' });
  const capText = await call('page_text');
  check(!capText.err && /WARNING: CAPTCHA/.test(capText.text), 'captcha page warns on read', capText.text.slice(0, 120));
  const capClick = await call('click', { selector: '#normal' });
  check(capClick.err && /BLOCKED: CAPTCHA/.test(capClick.text), 'captcha widget/frame/text blocks click', capClick.text);
  await call('navigate', { url: BASE + 'captcha-iframe' });
  const capFrame = await call('click', { selector: '#normal' });
  check(capFrame.err && /BLOCKED: CAPTCHA/.test(capFrame.text), 'GeeTest captcha frame blocks click', capFrame.text);
  await call('navigate', { url: BASE + 'captcha-invisible' });
  const invClick = await call('click', { selector: '#normal' });
  const invOut = await call('run_js', { code: "document.getElementById('out').textContent", confirm: true });
  check(!invClick.err && invOut.text === 'clicked normal', 'invisible/hidden captcha widgets do not block', invClick.text + ' | ' + invOut.text);
  await call('navigate', { url: BASE });}
