// ---------- Helpers ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// skipBlank: ignore the blank page a new tab shows before its real URL loads.
// fresh: ignore a late "complete" from the page that is being left; wait for the new load to start first.
function waitForLoad(tabId, { skipBlank = false, fresh = false, timeoutMs = 15000 } = {}) {
  let started = !fresh;
  return new Promise((resolve) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve();
    };
    const listener = (id, info, t) => {
      if (id !== tabId) return;
      if (info.status === 'loading') started = true;
      if (info.status !== 'complete' || !started) return;
      if (skipBlank && (!t?.url || t.url === 'about:blank')) return;
      done();
    };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

// Only web pages. Blocks javascript:, file:, data:, about:, browser and extension pages.
function normalizeUrl(url) {
  const raw = String(url || '').trim();
  const full = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  let u;
  try { u = new URL(full); } catch { throw new Error(`Not a valid URL: ${raw}`); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error(`Only http and https pages can be opened (got ${u.protocol}).`);
  }
  return u.href;
}

// A tab whose page has not loaded yet shows about:blank: report the address it is loading instead.
const tabInfo = (t) => {
  const loading = t.status === 'loading' && t.pendingUrl && (!t.url || t.url === 'about:blank');
  return { id: t.id, active: t.active, title: loading ? '(loading)' : t.title, url: loading ? t.pendingUrl : t.url,
    ...(t.status === 'loading' ? { loading: true } : {}) };
};

// Run pageAction in every frame (or the given frames). Returns [{ frameId, result }].
// Web apps often render inside iframes, so reads cover all frames.
async function inFrames(tabId, action, opts, frameIds) {
  const target = frameIds ? { tabId, frameIds } : { tabId, allFrames: true };
  const exec = () => chrome.scripting.executeScript({
    target,
    func: pageAction,
    args: [action, { ...opts, riskyWords: RISKY_WORDS }],
  });
  let res;
  try {
    res = await exec();
  } catch (e) {
    // Zen / Firefox: a tab opened in the background can refuse scripts for a moment after load
    // ("An unexpected error occurred"). Wait briefly and try once more.
    await sleep(1200);
    res = await exec();
  }
  return res.filter((r) => r && r.result != null).sort((a, b) => a.frameId - b.frameId);
}

// Run in one frame and surface its error.
async function inFrame(tabId, frameId, action, opts) {
  const [r] = await inFrames(tabId, action, opts, [frameId]);
  const out = r?.result;
  if (out && out.error) throw new Error(out.error);
  return out;
}

async function assertNoCaptcha(tabId) {
  const res = await inFrames(tabId, 'captcha', {});
  const hit = res.find((r) => r.result.captcha);
  if (hit) {
    throw new Error(`BLOCKED: CAPTCHA or bot check detected (${hit.result.captcha}). Ask the user to solve it, then continue.`);
  }
}

// Find which frame should receive a click/type: by element number, or first frame with a match.
async function targetFrame(tabId, p) {
  if (p.index != null) {
    const key = `elements:${tabId}`;
    const { [key]: elementMap = {} } = await store.get(key);
    const hit = elementMap[`${tabId}:${p.index}`];
    if (!hit) throw new Error(`No element [${p.index}]. Run page_elements again.`);
    return { frameId: hit[0], opts: { ...p, index: hit[1] } };
  }
  const res = await inFrames(tabId, 'has', p);
  // Best match across all frames, so an exact "Back" in a frame beats "Submit feedback" on top.
  const hit = res.filter((r) => r.result.found).sort((a, b) => a.result.score - b.result.score)[0];
  if (!hit) throw new Error(p.selector ? `No element matches ${p.selector}` : `No button or link with text "${p.text}"`);
  return { frameId: hit.frameId, opts: p };
}

const withTimeout = (promise, ms, what) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), ms)),
]);

// Screenshot through the DevTools protocol. Chrome shows a short "started debugging" bar
// while attached; we detach right after the capture.
async function debuggerShot(tabId, fullPage, clip) {
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  try {
    const send = (method, params) => chrome.debugger.sendCommand(target, method, params);
    let params = { format: 'jpeg', quality: 70, fromSurface: true };
    if (clip) {
      // Page coordinates (CSS pixels from the top of the document).
      params = { ...params, quality: 85, captureBeyondViewport: true, clip };
    } else if (fullPage) {
      const m = await send('Page.getLayoutMetrics');
      const size = m.cssContentSize || m.contentSize;
      const width = Math.ceil(size.width);
      const height = Math.min(Math.ceil(size.height), 6000); // keep the image a sane size
      const scale = Math.min(1, 1280 / width);
      params = { ...params, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale } };
    }
    const r = await withTimeout(send('Page.captureScreenshot', params), 10000, 'screenshot');
    return `data:image/jpeg;base64,${r.data}`;
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

// Attach local files to a file input through the DevTools protocol (DOM.setFileInputFiles).
// The page gets normal input/change events, as if the user picked the files.
async function debuggerUpload(tabId, selector, files) {
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  try {
    const send = (method, params) => chrome.debugger.sendCommand(target, method, params);
    await send('DOM.enable');
    const { result } = await send('Runtime.evaluate', {
      expression: `document.querySelector(${JSON.stringify(selector)})`,
      returnByValue: false,
    });
    if (!result || !result.objectId || result.subtype === 'null') {
      throw new Error(`No element matches ${selector} in the top frame`);
    }
    const { result: kind } = await send('Runtime.callFunctionOn', {
      objectId: result.objectId,
      functionDeclaration: 'function () { return this.tagName + ":" + (this.type || ""); }',
      returnByValue: true,
    });
    if (kind?.value !== 'INPUT:file') throw new Error(`${selector} is ${kind?.value}, not a file input`);
    await send('DOM.setFileInputFiles', { files, objectId: result.objectId });
    return `attached ${files.length} file(s) to ${selector}: ${files.map((f) => f.split(/[\\/]/).pop()).join(', ')}`;
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}
