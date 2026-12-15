# Server ↔ extension protocol

How `server.js` (the MCP server) and the browser extension talk to each other. Everything is
localhost-only: the server binds `127.0.0.1`, the extension dials `ws://127.0.0.1:<port>`, and
web pages can neither connect nor call the HTTP endpoints described below.

```
MCP client ──stdio──► server.js ──ws://127.0.0.1:8765-8774──► extension (bg/core.js) ──► your tabs
                          ▲                                          │
                          └──────────── popup ◄── runtime messages ─┘
                          popup ──http://127.0.0.1:<port>/pair-status|/pair──► server.js
```

## Ports and sessions

- Each server process is one **agent session**. It takes the first free port from
  `MINI_BROWSER_PORT` (default 8765) over a range of `MINI_BROWSER_PORT_COUNT` ports
  (default 10, clamped to 1–10), so several sessions run side by side on 8765–8774.
- The extension keeps **one WebSocket connection per port**, to every server it finds.
- Every server process has a random `session` UUID. It rides on every call and state message so
  the extension can keep each session's tabs, tab group, banner and Stop state apart. A session
  cannot see or use another session's tabs.
- Servers before 0.8 send no `session`; the extension then falls back to `port:<port>` as the
  session id.
- If no port is free, the server retries binding every 30 s, and its next tool call tries the
  handoff below. `MINI_BROWSER_PORT` must match `PORT`/`PORT_COUNT` in `extension/bg/core.js`
  (and the popup's probe range 8765–8774) or the extension will not find the server.

## Tool calls (the main traffic)

One MCP tool call becomes one WebSocket message in each direction. `batch` never appears on the
wire: the server decomposes it into individual calls. `method` is the tool name (`click`,
`page_text`, …; dispatch is in `extension/bg/commands.js`).

Server → extension:

```json
{ "id": 42, "method": "click", "params": { "index": 3 }, "agent": "Codex", "session": "9f3c…" }
```

Extension → server (exactly one reply per call):

```json
{ "id": 42, "result": { "ok": true } }
{ "id": 42, "error": "BLOCKED: …" }
```

Rules:

- `id` is a per-server incrementing number; replies echo it. Calls have **no `type` field** —
  messages with a `type` are control messages (below).
- A call times out after 30 s (`CALL_TIMEOUT_MS` in `server.js`). Pending calls are rejected
  when the extension disconnects or control moves to another browser.
- Guard-rail refusals come back as `error` strings starting with `BLOCKED:`; the server surfaces
  them to the agent as tool errors.
- Two calls carry file data inline:
  - `upload_file` in Firefox/Zen (`caps.debugger` false): the server reads the files and sends
    `params.files: [{ name, type, data }]` with `data` base64 (50 MB total). In Chromium the
    server passes local `params.paths` and the extension hands them to the DevTools protocol.
  - `gif_record` `stop`: the extension replies with `result.gif` (base64 GIF, ≤150 frames);
    the server writes the file and reports the path.

## Control messages (extension ↔ server)

| Message | Direction | Shape | Meaning |
|---|---|---|---|
| `hello` | ext → server | `{ "type": "hello", "name": "Zen", "caps": { "debugger": false } }` | Sent on open. `name` labels the browser in `browsers_list`; `debugger` is true only in Chromium (DevTools protocol available). |
| `state` | server → ext | `{ "type": "state", "id": 2, "active": true, "others": [{ "id": 1, "name": "Chrome", "active": false }], "session": "…", "agent": "Codex" }` | Who is in control. Sent on connect, on `hello`, and whenever control changes. Drives the badge (ON/WAIT). |
| `ping` | ext → server | `{ "type": "ping" }` | Keep-alive every 20 s on each open connection. The traffic (plus a `chrome.runtime.getPlatformInfo()` call) keeps the Chrome service worker and Firefox event page awake. The server ignores it. |
| `activate` | ext → server | `{ "type": "activate" }` | "Control this browser" in the popup: clears this browser's released flag and makes it active. |
| `release` | ext → server | `{ "type": "release" }` | "Let the other browser control": this browser steps aside; control passes to the next connected browser that has not released. |

Messages that are not valid JSON are ignored on both sides.

### Which browser is in control

Several browsers can run the extension at once. Each server keeps a client list and exactly one
**active** socket (`ext` in `server.js`); only that browser receives tool calls. The first
browser to connect becomes active; later ones start on standby — a new browser never takes over
a running session by itself. Control moves only when the user asks: the popup buttons above, or
the `browser_select` tool (which is the server-side equivalent of `activate`). As a backstop, a
standby extension refuses any call it receives with an error instead of executing it.

### Reconnects

When a socket closes the extension retries after 400 ms (close code 4001, a handoff — the new
server is already listening), 1 s after an established connection drops, or 3 s after a failed
attempt. A `chrome.alarms` timer retries all ports every 30 s while nothing is connected, and
the popup's reconnect button forces an immediate retry.

## Port handoff (session ↔ session, HTTP)

Only when all ports are taken: a server whose next tool call finds no free port asks an idle
session to hand its port over.

`POST /handoff` on the holder's port, headers `x-mini-browser: handoff`, **no `Origin` header**,
body `{ "agent": "<asking agent>" }` (≤2000 bytes). The holder replies:

- `200 { "agent": "<holder agent>", "busy": false }` and hands over when it is idle: no pending
  calls and no tool call in the last `MINI_BROWSER_HANDOFF_IDLE_MS` (default 10 s). It closes its
  HTTP server and every WebSocket with code **4001**, then starts looking for a port again.
- `409 { "agent": "…", "busy": true }` otherwise; the asker tries the next port and eventually
  errors naming the busy agent.

The custom header forces a CORS preflight for cross-site browser requests, and preflights are
never answered, so web pages cannot trigger a handoff.

## Pairing (who may connect at all)

The WebSocket upgrade is gated on the `Origin` header (`verifyClient`): only
`chrome-extension://…` and `moz-extension://…` origins are accepted; web pages (http/https
origins) are refused before the socket opens.

Trust-on-first-use pinning, per scheme, in `~/.mini-browser-mcp/allowed-origins.json`
(a JSON array of origin strings, mode 0600; override with `MINI_BROWSER_PIN_FILE`):

1. The first origin seen for a scheme (`chrome-extension` or `moz-extension`) is pinned and
   allowed. The other scheme pins independently, so Chrome and Firefox can both be paired.
2. A *different* origin of an already-pinned scheme is refused — with one exception: if the pin
   file was last written over 24 hours ago, the same-scheme pin is treated as stale (a Firefox
   reinstall/update gets a new `moz-extension://` UUID), pruned, and the newcomer pinned.
3. The popup **Pair this extension** button covers the fresh-pin case; your click is the consent
   the pin exists to record:
   - Popup probes `GET /pair-status` on each port 8765–8774 (600 ms timeout). Reply:
     `{ agent, port, paired, canPair, pinnedSchemes }`, where `canPair` means "a pin exists for
     my scheme but it is not me". `Access-Control-Allow-Origin` is echoed only to extension
     origins.
   - `POST /pair` with header `x-mini-browser: pair` and an extension `Origin` replaces the
     same-scheme pin with the caller's origin: `{ "paired": true, "origin": "…" }`. An
     `OPTIONS /pair` preflight from an extension origin is answered accordingly.
   - The popup then asks the background to reconnect.
4. Deleting the pin file resets pairing: the next extension of each scheme to connect is pinned.

Any other HTTP request to the server's port gets `426` ("WebSocket only").

## Version notes

- Pre-0.8 servers send no `session` (extension falls back to `port:<n>`) and know no `/pair`
  endpoints; the popup probe simply finds nothing.
- `caps.debugger` has been sent since the Firefox fallbacks; older extensions omit it and are
  treated as no-debugger browsers.
