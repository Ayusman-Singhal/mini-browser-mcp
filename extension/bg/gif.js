// ---------- GIF recording (gif_record) ----------
// Records the agent's steps as an animated GIF, the way the user sees them: page, banner, cursor and action
// labels. After "start", every tool call of that session adds a frame of its current tab; "stop" encodes
// the GIF here and sends it to the server, which saves it to a file.

const GIF_MAX_FRAMES = 150;
const GIF_MAX_WIDTH = 800;
const recordings = new Map(); // sid -> { frames: [{ image, t }], started, full }

async function gifRecord(S, p) {
  const action = String(p.action || '').toLowerCase();
  const rec = recordings.get(S.sid);
  if (action === 'start') {
    recordings.set(S.sid, { frames: [], started: Date.now(), full: false });
    // A GIF shows what the user sees, so the agent's tab comes to the front of its window.
    const tabId = S.owned.includes(S.last) ? S.last : S.owned[S.owned.length - 1];
    if (tabId != null) await chrome.tabs.update(tabId, { active: true }).catch(() => {});
    await gifFrame(S, true);
    const n = recordings.get(S.sid).frames.length;
    return n ? 'Recording. Every following step adds a frame; call gif_record with action "stop" to save the GIF.'
      : 'Recording, but the first frame could not be captured (no agent tab yet?). Frames are added after each step.';
  }
  if (action === 'cancel') {
    recordings.delete(S.sid);
    return rec ? 'Recording discarded.' : 'Nothing was being recorded.';
  }
  if (action === 'stop') {
    if (!rec) throw new Error('Nothing is being recorded. Call gif_record with action "start" first.');
    recordings.delete(S.sid);
    await gifFrameInto(S, rec, true); // the final state
    if (!rec.frames.length) throw new Error('No frames were captured.');
    const gif = await encodeGif(rec.frames);
    return { gif: gif.base64, frames: rec.frames.length, width: gif.width, height: gif.height,
      seconds: Math.round((rec.frames[rec.frames.length - 1].t - rec.started) / 100) / 10, full: rec.full };
  }
  throw new Error('action must be start, stop or cancel.');
}

async function gifFrame(S, now = false) {
  const rec = recordings.get(S.sid);
  if (rec) await gifFrameInto(S, rec, now);
}

async function gifFrameInto(S, rec, now) {
  if (rec.frames.length >= GIF_MAX_FRAMES) {
    rec.full = true;
    return;
  }
  const tabId = S.owned.includes(S.last) ? S.last : S.owned[S.owned.length - 1];
  if (tabId == null) return;
  if (!now) await sleep(350); // let the cursor reach its target
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  let image = null;
  // The visible tab, without the DevTools protocol: attaching shows a bar that shifts the page.
  if (tab.active) image = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 80 }).catch(() => null);
  if (!image && FF) image = await firefoxShot(tabId, false, null).catch(() => null);
  // A tab in the background may not paint at all: do not wait long for it.
  if (!image && chrome.debugger) image = await withTimeout(debuggerShot(tabId, false, null), 3000, 'frame').catch(() => null);
  if (image) rec.frames.push({ image, t: Date.now() });
}

// ---- Encoder: one 256-color palette for the whole GIF, unchanged pixels left transparent. ----

async function decodeFrame(dataUrl, size) {
  // No fetch(): the extension's Content Security Policy allows connections to the local server only.
  const [head, b64] = dataUrl.split(',');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: head.slice(5).split(';')[0] || 'image/jpeg' });
  const bmp = await createImageBitmap(blob);
  if (!size) {
    const scale = Math.min(1, GIF_MAX_WIDTH / bmp.width);
    size = { width: Math.max(1, Math.round(bmp.width * scale)), height: Math.max(1, Math.round(bmp.height * scale)) };
  }
  const canvas = new OffscreenCanvas(size.width, size.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0, size.width, size.height);
  bmp.close?.();
  return { size, rgba: ctx.getImageData(0, 0, size.width, size.height).data };
}

// Popularity palette over 15-bit colors: screens are mostly flat colors, so the most used ones are the palette.
function buildPalette(frames) {
  const count = new Uint32Array(32768);
  const sum = new Float64Array(32768 * 3);
  for (const f of frames) {
    const d = f.rgba;
    for (let i = 0; i < d.length; i += 8) { // every second pixel is plenty
      const k = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
      count[k]++;
      sum[k * 3] += d[i]; sum[k * 3 + 1] += d[i + 1]; sum[k * 3 + 2] += d[i + 2];
    }
  }
  const keys = [];
  for (let k = 0; k < 32768; k++) if (count[k]) keys.push(k);
  keys.sort((a, b) => count[b] - count[a]);
  const palette = []; // index 255 stays free for "unchanged" (transparent)
  for (const k of keys.slice(0, 255)) {
    palette.push([Math.round(sum[k * 3] / count[k]), Math.round(sum[k * 3 + 1] / count[k]), Math.round(sum[k * 3 + 2] / count[k])]);
  }
  while (palette.length < 256) palette.push([0, 0, 0]);
  // Nearest palette entry for every 15-bit color.
  const lookup = new Uint8Array(32768);
  for (let k = 0; k < 32768; k++) {
    const r = ((k >> 10) << 3) | 4, g = (((k >> 5) & 31) << 3) | 4, b = ((k & 31) << 3) | 4;
    let best = 0, bestD = Infinity;
    for (let j = 0; j < 255; j++) {
      const p = palette[j];
      const dd = (p[0] - r) * (p[0] - r) * 3 + (p[1] - g) * (p[1] - g) * 4 + (p[2] - b) * (p[2] - b) * 2;
      if (dd < bestD) { bestD = dd; best = j; if (!dd) break; }
    }
    lookup[k] = best;
  }
  return { palette, lookup };
}

// GIF LZW (same scheme as omggif's encoder).
function lzw(indices, minCodeSize, out) {
  out.push(minCodeSize);
  const bytes = [];
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let nextCode = eoiCode + 1;
  let codeSize = minCodeSize + 1;
  let cur = 0;
  let shift = 0;
  const emit = (code) => {
    cur |= code << shift;
    shift += codeSize;
    while (shift >= 8) { bytes.push(cur & 0xff); cur >>= 8; shift -= 8; }
  };
  let table = new Map();
  emit(clearCode);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const code = table.get(key);
    if (code !== undefined) { prefix = code; continue; }
    emit(prefix);
    if (nextCode === 4096) {
      emit(clearCode);
      nextCode = eoiCode + 1;
      codeSize = minCodeSize + 1;
      table = new Map();
    } else {
      if (nextCode >= (1 << codeSize)) codeSize++;
      table.set(key, nextCode++);
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoiCode);
  if (shift > 0) bytes.push(cur & 0xff);
  for (let i = 0; i < bytes.length; i += 255) {
    const n = Math.min(255, bytes.length - i);
    out.push(n);
    for (let j = 0; j < n; j++) out.push(bytes[i + j]);
  }
  out.push(0);
}

async function encodeGif(frames) {
  const first = await decodeFrame(frames[0].image);
  const { width, height } = first.size;
  const decoded = [first];
  for (const f of frames.slice(1)) decoded.push(await decodeFrame(f.image, first.size));
  const { palette, lookup } = buildPalette(decoded);
  const out = [];
  const u16 = (v) => out.push(v & 0xff, (v >> 8) & 0xff);
  for (const c of 'GIF89a') out.push(c.charCodeAt(0));
  u16(width); u16(height);
  out.push(0xf7, 0, 0); // global color table of 256 entries
  for (const p of palette) out.push(p[0], p[1], p[2]);
  out.push(0x21, 0xff, 0x0b, ...'NETSCAPE2.0'.split('').map((c) => c.charCodeAt(0)), 3, 1, 0, 0, 0); // loop forever
  let prev = null;
  for (let n = 0; n < decoded.length; n++) {
    const d = decoded[n].rgba;
    const idx = new Uint8Array(width * height);
    for (let i = 0, j = 0; j < idx.length; i += 4, j++) {
      idx[j] = lookup[((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3)];
    }
    // Only the part that changed since the previous frame; unchanged pixels inside it are transparent.
    let x0 = 0, y0 = 0, x1 = width - 1, y1 = height - 1;
    if (prev) {
      x0 = width; y0 = height; x1 = -1; y1 = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const j = y * width + x;
          if (idx[j] !== prev[j]) {
            if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
      }
      if (x1 < 0) { x0 = 0; y0 = 0; x1 = 0; y1 = 0; } // nothing changed: one transparent pixel
    }
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    const sub = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const j = (y + y0) * width + (x + x0);
        sub[y * w + x] = prev && idx[j] === prev[j] ? 255 : idx[j];
      }
    }
    const next = frames[n + 1]?.t ?? frames[n].t + 2000;
    const delay = Math.max(30, Math.min(3000, next - frames[n].t)) / 10;
    out.push(0x21, 0xf9, 4, prev ? 0x05 : 0x04); // keep the previous frame; 255 is transparent after the first
    u16(Math.round(delay));
    out.push(255, 0);
    out.push(0x2c); u16(x0); u16(y0); u16(w); u16(h); out.push(0);
    lzw(sub, 8, out);
    prev = idx;
  }
  out.push(0x3b);
  const bytes = Uint8Array.from(out);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return { base64: btoa(bin), width, height };
}
