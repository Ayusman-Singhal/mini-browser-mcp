// ---------- Real input through the DevTools protocol ----------
// These reach places the DOM helpers cannot: shadow DOM (date pickers, custom editors) and
// pages that ignore synthetic events. Chromium only; Firefox / Zen use the fallbacks in pageAction
// ("point", "keys", "upload").

const KEYS = {
  enter: ['Enter', 'Enter', 13, '\r'], tab: ['Tab', 'Tab', 9], escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27],
  backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46], space: [' ', 'Space', 32, ' '],
  arrowup: ['ArrowUp', 'ArrowUp', 38], arrowdown: ['ArrowDown', 'ArrowDown', 40],
  arrowleft: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39],
  home: ['Home', 'Home', 36], end: ['End', 'End', 35], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34],
};
const MODS = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, shift: 8 };

function parseKey(spec) {
  const parts = String(spec).split('+').map((s) => s.trim()).filter(Boolean);
  const name = parts.pop() || '';
  let modifiers = 0;
  for (const m of parts) {
    if (!(m.toLowerCase() in MODS)) throw new Error(`Unknown modifier "${m}" in "${spec}"`);
    modifiers |= MODS[m.toLowerCase()];
  }
  const known = KEYS[name.toLowerCase()];
  if (known) return { key: known[0], code: known[1], vk: known[2], text: modifiers ? undefined : known[3], modifiers };
  if (name.length === 1) {
    const up = name.toUpperCase();
    const code = /[A-Z]/.test(up) ? `Key${up}` : /[0-9]/.test(name) ? `Digit${name}` : undefined;
    return { key: name, code, vk: up.charCodeAt(0), text: modifiers & ~MODS.shift ? undefined : name, modifiers };
  }
  throw new Error(`Unknown key "${spec}". Use names like Enter, Tab, Escape, ArrowDown, Backspace, or ctrl+a.`);
}

async function withDebugger(tabId, fn) {
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  try {
    return await fn((method, params) => chrome.debugger.sendCommand(target, method, params));
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

const PASSWORD_BLOCKED = 'BLOCKED: the focused field is a password field. The user must type passwords themselves.';

// Keys that change a field's text. Any earlier key in the same call may have moved focus
// (Tab, a shortcut, a click on Space...), so before each of these the focus is checked again.
const editsText = (k) => k.key === 'Backspace' || k.key === 'Delete' || (!!k.text && k.key !== 'Enter');

async function debuggerKeys(tabId, text, keys) {
  return withDebugger(tabId, async (send) => {
    const done = [];
    if (text) {
      await send('Input.insertText', { text });
      done.push(`typed ${text.length} characters`);
    }
    let pressed = false;
    for (const spec of keys || []) {
      const k = parseKey(spec);
      if (pressed && editsText(k) && (await focusedFrame(tabId)).password) {
        throw new Error(`${PASSWORD_BLOCKED} Focus moved there during this call; stopped after: ${done.join(', ') || 'nothing'}.`);
      }
      pressed = true;
      const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers: k.modifiers };
      await send('Input.dispatchKeyEvent', { ...base, type: k.text ? 'keyDown' : 'rawKeyDown', text: k.text, unmodifiedText: k.text });
      await send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
      done.push(spec);
    }
    return done.length ? `pressed: ${done.join(', ')}` : 'nothing to press';
  });
}

// What a click at (x, y) would hit, looking through shadow roots, for the submit guard.
function describePointExpr(x, y) {
  return `(() => {
    let el = document.elementFromPoint(${x}, ${y});
    while (el && el.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(${x}, ${y});
      if (!inner || inner === el) break;
      el = inner;
    }
    if (!el) return null;
    const sel = 'a,button,[role=button],[role=link],[role=menuitem],[role=tab],[role=radio],[role=checkbox],[role=option],input,label,summary';
    // Nearest clickable ancestor within 6 levels; otherwise the element itself (not a far ancestor).
    let target = el;
    for (let t = el, i = 0; i < 6 && t; i++) {
      if (t.matches && t.matches(sel)) { target = t; break; }
      t = t.parentElement || (t.getRootNode && t.getRootNode().host) || null;
    }
    const text = String(target.innerText || target.value || (target.getAttribute && target.getAttribute('aria-label')) || '')
      .replace(/\\s+/g, ' ').trim().slice(0, 200);
    return { tag: target.tagName, text, type: target.type || '', form: !!target.form };
  })()`;
}

const blockedAction = (label) => new Error(`BLOCKED: ${label} looks like a submit or irreversible action. ` +
  'Ask the user in chat; only after they say yes, repeat the call with confirm: true.');

// Screenshots are in device pixels; input events use CSS pixels.
async function cssPoint(send, x, y) {
  const { result } = await send('Runtime.evaluate', { expression: 'window.devicePixelRatio', returnByValue: true });
  const s = result?.value || 1;
  return [x / s, y / s];
}

// What is under a point, and whether clicking it needs the user's confirm.
async function pointTarget(send, cx, cy, x, y) {
  const { result } = await send('Runtime.evaluate', { expression: describePointExpr(cx, cy), returnByValue: true });
  const hit = result?.value;
  if (!hit) throw new Error(`Nothing at (${x}, ${y}). Coordinates are in screenshot pixels.`);
  const label = `${hit.tag.toLowerCase()} "${hit.text.slice(0, 80)}"`;
  const risky = (hit.type === 'submit' && hit.form) || new RegExp(RISKY_WORDS, 'i').test(hit.text);
  return { label, risky };
}

// CDP modifier bits: alt 1, ctrl 2, meta 4, shift 8.
function parseModifiers(list) {
  let bits = 0;
  for (const m of Array.isArray(list) ? list : String(list || '').split(/[+,\s]+/)) {
    if (!m) continue;
    const bit = MODS[String(m).toLowerCase()];
    if (!bit) throw new Error(`Unknown modifier "${m}". Use ctrl, shift, alt or meta.`);
    bits |= bit;
  }
  return bits;
}

async function debuggerClickAt(tabId, x, y, { confirm, holdMs = 0, button = 'left', clicks = 1, modifiers = 0 } = {}) {
  return withDebugger(tabId, async (send) => {
    const [cx, cy] = await cssPoint(send, x, y);
    const { label, risky } = await pointTarget(send, cx, cy, x, y);
    // A right click opens a context menu and activates nothing, so it skips the submit guard.
    if (risky && button !== 'right' && confirm !== true) throw blockedAction(label);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, modifiers });
    for (let n = 1; n <= clicks; n++) {
      const ev = { x: cx, y: cy, button, clickCount: n, modifiers };
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...ev });
      // Press-and-hold buttons ("Hold to confirm") need the button kept down for a while.
      if (holdMs > 0 && clicks === 1) await sleep(holdMs);
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...ev });
    }
    return `${clickWord(button, clicks, holdMs)} ${label} at (${x}, ${y})`;
  });
}

const clickWord = (button, clicks, holdMs) => holdMs > 0 && clicks === 1 ? `held ${holdMs} ms on`
  : `${['', '', 'double-', 'triple-'][clicks] || ''}${button === 'left' ? '' : button + '-'}clicked`;

// Drag with real mouse input. HTML5 drag and drop does not start from synthesized mouse events,
// so drags are intercepted (Input.setInterceptDrags) and replayed as drag events at the target,
// the same way Puppeteer does it. Pointer-based drags (sliders, sortable lists) get the moves.
async function debuggerDrag(tabId, from, to, { confirm, steps = 12 } = {}) {
  return withDebugger(tabId, async (send) => {
    const [fx, fy] = await cssPoint(send, from[0], from[1]);
    const [tx, ty] = await cssPoint(send, to[0], to[1]);
    const { label, risky } = await pointTarget(send, fx, fy, from[0], from[1]);
    if (risky && confirm !== true) throw blockedAction(`dragging ${label}`);
    let data = null;
    const onEvent = (src, method, params) => {
      if (src.tabId === tabId && method === 'Input.dragIntercepted') data = params.data;
    };
    chrome.debugger.onEvent.addListener(onEvent);
    try {
      await send('Input.setInterceptDrags', { enabled: true }).catch(() => {});
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fx, y: fy });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fx, y: fy, button: 'left', buttons: 1, clickCount: 1 });
      for (let i = 1; i <= steps && !data; i++) {
        const x = fx + ((tx - fx) * i) / steps;
        const y = fy + ((ty - fy) * i) / steps;
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
        await sleep(16);
      }
      if (data) {
        for (const type of ['dragEnter', 'dragOver', 'drop']) {
          await send('Input.dispatchDragEvent', { type, x: tx, y: ty, data });
        }
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tx, y: ty, button: 'left', buttons: 0, clickCount: 1 });
      return `dragged ${label} from (${from[0]}, ${from[1]}) to (${to[0]}, ${to[1]})${data ? ' (drag and drop)' : ''}`;
    } finally {
      chrome.debugger.onEvent.removeListener(onEvent);
      await send('Input.setInterceptDrags', { enabled: false }).catch(() => {});
    }
  });
}

// Firefox / Zen: tabs.captureTab works on background tabs and can capture the full page.
async function firefoxShot(tabId, fullPage, clip) {
  const opts = { format: 'jpeg', quality: 70 };
  if (clip) {
    opts.quality = 85;
    opts.rect = { x: clip.x, y: clip.y, width: clip.width, height: clip.height };
    opts.scale = clip.scale;
  } else if (fullPage) {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }),
    });
    const width = Math.max(1, r?.result?.w || 1280);
    const height = Math.min(Math.max(1, r?.result?.h || 800), 6000);
    opts.rect = { x: 0, y: 0, width, height };
    opts.scale = Math.min(1, 1280 / width);
  }
  return withTimeout(FF.tabs.captureTab(tabId, opts), 10000, 'screenshot');
}

// Viewport size, zoom and scroll position of the top frame, for screenshot notes and zoomed regions.
async function viewInfo(tabId) {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({
        dpr: window.devicePixelRatio || 1, sx: scrollX, sy: scrollY, w: innerWidth, h: innerHeight,
        sh: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0),
      }),
    });
    if (r?.result) return r.result;
  } catch {}
  return null;
}

// region [x0, y0, x1, y1] in screenshot pixels -> page rectangle in CSS pixels, rendered sharper.
function regionClip(region, v) {
  if (!Array.isArray(region) || region.length !== 4 || !region.every(Number.isFinite)) {
    throw new Error('region must be [x0, y0, x1, y1]: four numbers in screenshot pixels.');
  }
  const [x0, y0, x1, y1] = region;
  const left = Math.max(0, Math.min(x0, x1));
  const top = Math.max(0, Math.min(y0, y1));
  const width = Math.abs(x1 - x0) / v.dpr;
  const height = Math.abs(y1 - y0) / v.dpr;
  if (width < 4 || height < 4) throw new Error('region is too small; make it at least a few pixels wide and tall.');
  // Small regions are enlarged so text becomes readable, up to 3x and about 1600 px wide.
  const scale = Math.min(3, Math.max(v.dpr, Math.min(1600 / width, 1600 / height)));
  return { x: v.sx + left / v.dpr, y: v.sy + top / v.dpr, width, height, scale };
}

function shotNote(tab, v, { fullPage, region }) {
  if (region) {
    return `Zoomed view of region [${region.join(', ')}] of tab ${tab.id}. Its pixels are not screenshot coordinates: ` +
      'take x, y for click_at / hover / drag from a normal screenshot.';
  }
  if (fullPage) {
    return `Full page of tab ${tab.id}, scaled down. Its pixels do not match click_at coordinates: scroll there and take ` +
      'a normal screenshot before clicking by position.';
  }
  if (!v) return `Screenshot of tab ${tab.id}.`;
  const maxY = Math.max(0, Math.round(v.sh - v.h));
  return `Screenshot of tab ${tab.id}: ${Math.round(v.w * v.dpr)}x${Math.round(v.h * v.dpr)} px (zoom ${v.dpr}), ` +
    `scrolled ${Math.round(v.sy)} of ${maxY} CSS px. x, y in this image work with click_at, hover, drag and scroll. ` +
    'For small text use region to zoom in; if you cannot see images, use read_page, find or page_text.';
}

const captchaNote = (c) =>
  c ? `WARNING: CAPTCHA or bot check detected (${c}). Stop and ask the user to solve it.\n\n` : '';

// The frame that holds keyboard focus: the one whose document has focus, else the deepest frame
// with a focused field (the agent window is often in the background, so no document has focus).
async function focusedFrame(tabId) {
  const res = await inFrames(tabId, 'focusInfo', {});
  const real = res.filter((r) => r.result.tag && !/^(IFRAME|FRAME|BODY|HTML)$/.test(r.result.tag));
  const hit = real.find((r) => r.result.focus) || real[real.length - 1] || null;
  return hit ? { frameId: hit.frameId, password: !!hit.result.password, tag: hit.result.tag } : { frameId: 0, password: false, tag: null };
}

// Runs in the page's own world for run_js. The result of the last expression is returned;
// a returned Promise is awaited.
async function evalInPage(code) {
  const ser = (v) => {
    if (v === undefined) return 'undefined';
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object' && v.nodeType === 1) return String(v.outerHTML).slice(0, 5000);
    try {
      const s = JSON.stringify(v, null, 2);
      return s === undefined ? String(v) : s;
    } catch {
      return String(v);
    }
  };
  // Probe first: if the page's Content Security Policy (or Trusted Types) forbids eval, say so
  // before the agent's code has run, so a fallback can run it exactly once.
  try {
    (0, eval)('0');
  } catch (e) {
    return { error: e instanceof Error ? `${e.name}: ${e.message}` : String(e), csp: true };
  }
  try {
    let v = (0, eval)(code);
    if (v && typeof v.then === 'function') v = await v;
    return { ok: ser(v).slice(0, 20000) };
  } catch (e) {
    // Name and message only: the stack would point into this wrapper, not the agent's code.
    return { error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
  }
}

async function debuggerEval(tabId, code) {
  return withDebugger(tabId, async (send) => {
    const r = await withTimeout(send('Runtime.evaluate', {
      expression: code, awaitPromise: true, returnByValue: true, userGesture: true,
    }), 20000, 'run_js');
    if (r.exceptionDetails) return { error: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
    const v = r.result || {};
    if (v.type === 'undefined') return { ok: 'undefined' };
    if (typeof v.value === 'string') return { ok: v.value.slice(0, 20000) };
    return { ok: JSON.stringify(v.value ?? v.description ?? null, null, 2).slice(0, 20000) };
  });
}

async function debuggerMove(tabId, x, y) {
  return withDebugger(tabId, (send) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }));
}

const BLOCKED_ENTER = 'BLOCKED: pressing Enter can submit a form. Ask the user in chat; only after they say yes, ' +
  'repeat the call with confirm: true.';

// ---------- Console capture from the first line of a page (Chromium) ----------
// Navigations the agent starts (tab_open, navigate) register the console hook with the DevTools protocol
// before the page loads, so even the first inline script's messages are kept. Other loads (links the page
// follows) get the hook when the page commits, as in Firefox / Zen.
async function navigateWithHook(tabId, go) {
  if (!chrome.debugger) return go();
  const target = { tabId };
  let attached = false;
  try {
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    await chrome.debugger.sendCommand(target, 'Page.enable');
    await chrome.debugger.sendCommand(target, 'Page.addScriptToEvaluateOnNewDocument', { source: `(${consoleHook})()` });
  } catch {
    if (attached) await chrome.debugger.detach(target).catch(() => {});
    attached = false;
  }
  try {
    return await go();
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => {});
  }
}

// ---------- read_page from the browser's accessibility tree (Chromium) ----------
// The browser knows each element's real role and accessible name (aria-labelledby, alt text, implicit
// landmarks...) and what is hidden from users. The outline of the top frame comes from that tree; the
// numbered elements are the ones page_elements lists (marked data-mbm in the page), so numbers still work
// with click, type and the rest.

const AX_LANDMARKS = new Set(['banner', 'navigation', 'main', 'complementary', 'contentinfo', 'form', 'search', 'region',
  'dialog', 'alertdialog', 'article']);
// Form fields keep the page-side description, which never shows password or card values.
const AX_FIELDS = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider', 'checkbox', 'radio', 'switch',
  'listbox', 'menuitemcheckbox', 'menuitemradio']);

async function axOutline(tabId, entries) {
  const byI = new Map(entries.filter((e) => e.i != null).map((e) => [e.i, e]));
  const { dom, ax } = await withDebugger(tabId, async (send) => {
    const doc = await send('DOM.getDocument', { depth: -1, pierce: true });
    const tree = await send('Accessibility.getFullAXTree', {});
    return { dom: doc.root, ax: tree.nodes || [] };
  });
  // backendNodeId -> element number (data-mbm), in this document and its shadow roots.
  const marks = new Map();
  const walkDom = (n) => {
    const a = n.attributes || [];
    for (let k = 0; k < a.length; k += 2) if (a[k] === 'data-mbm') marks.set(n.backendNodeId, Number(a[k + 1]));
    for (const c of n.children || []) walkDom(c);
    for (const c of n.shadowRoots || []) walkDom(c);
  };
  walkDom(dom);
  const nodes = new Map(ax.map((n) => [n.nodeId, n]));
  const prop = (n, name) => (n.properties || []).find((x) => x.name === name)?.value?.value;
  const lines = []; // { depth, text } or { depth, i }
  const used = new Set();
  const visit = (n, depth) => {
    if (!n || lines.length > 2000) return;
    const role = n.role?.value || '';
    const name = String(n.name?.value || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    let d = depth;
    const mark = n.backendDOMNodeId != null ? marks.get(n.backendDOMNodeId) : undefined;
    if (!n.ignored && mark != null && byI.has(mark) && !used.has(mark)) {
      used.add(mark);
      let text = byI.get(mark).text;
      if (!AX_FIELDS.has(role) && name) {
        const states = [];
        if (prop(n, 'disabled')) states.push('disabled');
        const exp = prop(n, 'expanded');
        if (exp !== undefined) states.push(exp ? 'expanded' : 'collapsed');
        const pressed = prop(n, 'pressed');
        if (pressed !== undefined) states.push(pressed === true || pressed === 'true' ? 'pressed' : 'not pressed');
        if (prop(n, 'selected')) states.push('selected');
        text = `${role || 'element'} "${name}"${states.length ? ` (${states.join(', ')})` : ''}`;
      }
      lines.push({ depth, i: mark, text });
    } else if (!n.ignored && AX_LANDMARKS.has(role) && (role !== 'region' || name)) {
      lines.push({ depth, text: name ? `${role} "${name}"` : role });
      d = depth + 1;
    } else if (!n.ignored && role === 'heading' && name) {
      const level = prop(n, 'level');
      lines.push({ depth, text: `${level ? `h${level}` : 'heading'} "${name}"` });
    }
    for (const id of n.childIds || []) visit(nodes.get(id), d);
  };
  visit(ax[0], 0);
  // Listed elements the tree leaves out (hidden from assistive technology, but visible) come last.
  const rest = entries.filter((e) => e.i != null && !used.has(e.i));
  if (rest.length) {
    lines.push({ depth: 0, text: 'other elements (not in the accessibility tree)' });
    for (const e of rest) lines.push({ depth: 1, i: e.i, text: e.text });
  }
  return lines;
}
