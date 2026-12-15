# Mini Browser MCP

[![CI](https://github.com/Ayusman-Singhal/mini-browser-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/Ayusman-Singhal/mini-browser-mcp/actions)
[![npm](https://img.shields.io/npm/v/mini-browser-mcp)](https://www.npmjs.com/package/mini-browser-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A518-blue.svg)](package.json)
[![M8ven Score](https://m8ven.ai/badge/mcp/ayusman-singhal-mini-browser-mcp-1a4a07?v=e05c1734d93580d8cf66c3e160940775)](https://m8ven.ai/mcp/ayusman-singhal-mini-browser-mcp-1a4a07?s=readme)

Mini Browser MCP lets any AI agent use **your own browser**, with your logins, the way Claude in Chrome
does for Claude. It works with every MCP client: Claude Code, Codex, OpenCode, Gemini CLI, Kimi CLI,
Cursor, VS Code, Zed, Cline and others. The model can be Claude, GPT, Gemini, Kimi, GLM, Qwen, DeepSeek
or a local one.

It works in **Chrome-family** browsers (Chrome, Edge, Brave, Opera, Vivaldi, Arc) and **Firefox-family**
browsers (Firefox 128+, Zen and other Gecko browsers). Every tool works in both. Safari is not supported.

```
your agent (any MCP client)  --stdio-->  server.js  --ws://127.0.0.1:8765-8774-->  extension  -->  your tabs
```

<p align="center">
  <img src="docs/demo.gif" alt="Mini Browser MCP searching Wikipedia: opens its own window, types a query, refuses to submit without the user's confirm, then submits and reads the result" width="880">
</p>

<p align="center">⭐ If this project is useful, please star the repo — it helps others find it!</p>

## Quick start

1. Add the server to your agent (see [Connect your agent](#connect-your-agent) for other clients):
   ```
   claude mcp add -s user mini-browser -- npx -y mini-browser-mcp      # Claude Code
   codex mcp add mini-browser -- npx -y mini-browser-mcp               # Codex CLI
   ```
2. Load the extension into your browser (see [Setup](#setup), step 2).
3. Start a new agent session. The extension icon shows a green **ON** badge when it is connected.

## Why

Browser-automation MCPs usually run a separate, logged-out browser: you have to sign in to every
site again, and captchas pop up on every second page. This one drives **your** browser instead,
so your sessions are already there. Guard rails keep the agent inside its own tabs.

Claude in Chrome does this for Claude, in Chrome. Mini Browser MCP offers the same kind of tools to
every agent and every model, in Chrome-family and Firefox-family browsers, with the guard rails
enforced in the extension, not left to the model.

## What you see in the browser

It looks and works like Claude in Chrome, for whichever agent you use:

- **A tab group in your own window, one per agent.** Agent tabs open in a colored tab group named after
  the agent ("Claude Code", "Codex", "OpenCode", "Gemini"...). Several agents work side by side: each
  has its own group, color and tabs, and cannot see or use the others'. The name comes from the MCP
  client; set `MINI_BROWSER_AGENT_NAME` on the server to choose your own.
- **Share a tab by dragging it into a group.** That agent can then use it. Drag it out to take it back.
- **Ask before acting on a new site.** The first time an agent wants to click or type on a site, the tab
  asks "Let Codex act on example.com?": **Allow** (for this agent session), **Always allow**, or **Block**.
  Reading pages never asks. The popup lists the always-allowed sites and can turn the question off.
- **"Codex is working here".** While the agent works, its tab has a glowing border, a banner with a
  **Stop** button, and a cursor that shows each action ("Clicking", "Typing", "Reading page"...).
  It fades 30 seconds after the last action. The agent never sees it: it is hidden from screenshots
  and from page reads, and pages cannot read or restyle it.
- **Stop.** The banner and the extension popup stop an agent at once: every browser call is refused
  until you press **Resume** (on the banner or in the popup), and the agent is told to ask you how to go on.
  Other agents keep working.
- **GIFs of what the agent did.** Ask the agent to record its steps (`gif_record`): you get an animated GIF
  with the cursor and action labels, saved to your Downloads folder.
- **Prefer a separate window?** Pick "In a separate window" in the extension popup. Browsers without
  tab groups (Firefox before 138) always use a separate window.

## Tools

| Tool | What it does |
|---|---|
| `tabs_list` | List the agent's tabs; `current` marks the one used when `tabId` is left out |
| `tab_open` | Open a URL in a new agent tab |
| `tab_close` | Close an agent tab |
| `navigate` | Load a URL in a tab, or `back` / `forward` |
| `page_text` | Visible page text, in parts for long pages |
| `find` | Find elements from a few words ("search box", "login button"), best matches first |
| `read_page` | Page outline: landmarks and headings with the numbered elements inside them (from the browser's accessibility tree in Chromium) |
| `page_elements` | Numbered list of links, buttons and inputs, with their state (value, checked, expanded) |
| `click` | Click by number, CSS selector or visible text |
| `type` | Type into an input, optionally submit |
| `form_input` | Pick a dropdown option, tick a checkbox / switch / radio, set a date or range field |
| `press_keys` | Keyboard input in the focused element: text, Enter, Tab, arrows, `ctrl+a`... (Enter needs `confirm`) |
| `hover` | Hover an element or a screenshot point, for hover menus and tooltips |
| `scroll` | Scroll the page, the panel under a screenshot point, or one element into view |
| `wait_for` | Wait for text or an element to appear or disappear |
| `screenshot` | JPEG of a tab (visible part or full page), or an enlarged `region` to read small text |
| `click_at` | Click at a screenshot point: left / right / middle, double or triple click, with modifier keys, or press and hold |
| `drag` | Drag from one screenshot point to another: sliders, sortable lists, drag and drop |
| `upload_file` | Attach local files to a file input, e.g. a video upload (needs `confirm`) |
| `console_messages` | Console logs, uncaught errors and page dialogs of an agent tab |
| `network_requests` | Requests an agent tab made: method, status, type, time, URL |
| `run_js` | Run JavaScript in the page and get the result (needs `confirm` every time) |
| `resize_window` | Resize the window that holds the agent tab, e.g. to check a mobile layout |
| `gif_record` | Record the next steps as an animated GIF (`start`, then `stop` saves it) |
| `batch` | Run up to 20 of the tools above in one call |
| `browsers_list` | List browsers running the extension and which one is in control |
| `browser_select` | Move control to another connected browser |

Every element tool (`find`, `read_page`, `page_elements`, `click`, `type`, `form_input`, `hover`, `scroll`)
also sees inside open shadow DOM (web components, YouTube, Reddit, many date pickers). Element numbers
come from the latest `find`, `read_page` or `page_elements` call.

### Coming from Claude in Chrome

| Claude in Chrome | Mini Browser MCP |
|---|---|
| `tabs_context_mcp`, `tabs_create_mcp`, `tabs_close_mcp` | `tabs_list`, `tab_open`, `tab_close` |
| `navigate` | `navigate` |
| `read_page`, `find`, `form_input`, `get_page_text` | `read_page`, `find`, `form_input`, `page_text` |
| `computer`: screenshot, zoom | `screenshot` (with `region` to zoom) |
| `computer`: click, right / double / triple click, hover | `click_at` (`button`, `clicks`, `modifiers`), `hover` |
| `computer`: drag | `drag` |
| `computer`: type, key | `press_keys` (or `type` for a whole field) |
| `computer`: scroll, scroll to | `scroll` (`x`, `y` for a panel; `index` / `selector` for an element) |
| `computer`: wait | `wait_for` |
| `javascript_tool` | `run_js` |
| `read_console_messages`, `read_network_requests` | `console_messages`, `network_requests` |
| `resize_window`, `file_upload`, `browser_batch` | `resize_window`, `upload_file`, `batch` |
| `list_connected_browsers`, `select_browser` | `browsers_list`, `browser_select` |
| `gif_creator` | `gif_record` |

Not included: dropping a screenshot into a page.

## Connect your agent

The server is one command: `npx -y mini-browser-mcp` (or `node /path/to/mini-browser-mcp/server.js`
from a clone). It speaks MCP over stdio, so it works in any client that supports local (stdio) MCP
servers. The model does not matter: GLM, Kimi, Qwen or GPT through OpenCode, Claude Code, Cline and
others all get the same tools.

**Claude Code**
```
claude mcp add -s user mini-browser -- npx -y mini-browser-mcp
```

**Codex CLI** (`codex mcp add mini-browser -- npx -y mini-browser-mcp`, or `~/.codex/config.toml`):
```toml
[mcp_servers.mini-browser]
command = "npx"
args = ["-y", "mini-browser-mcp"]
```

**OpenCode** (`opencode.json`):
```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "mini-browser": { "type": "local", "command": ["npx", "-y", "mini-browser-mcp"], "enabled": true }
  }
}
```

**Gemini CLI, Qwen Code, Kimi CLI, Cursor, Windsurf, Cline, Roo Code, Claude Desktop** and most
others use the common `mcpServers` format. Put it in that client's MCP settings file (for example
`~/.gemini/settings.json`, `~/.qwen/settings.json`, `~/.cursor/mcp.json`, or the file given to
`kimi --mcp-config-file`):
```json
{
  "mcpServers": {
    "mini-browser": { "command": "npx", "args": ["-y", "mini-browser-mcp"] }
  }
}
```

**VS Code** (`.vscode/mcp.json`):
```json
{
  "servers": {
    "mini-browser": { "type": "stdio", "command": "npx", "args": ["-y", "mini-browser-mcp"] }
  }
}
```

**Zed** (`settings.json`):
```json
{
  "context_servers": {
    "mini-browser": { "source": "custom", "command": "npx", "args": ["-y", "mini-browser-mcp"], "env": {} }
  }
}
```

On Windows, a client that cannot start `npx` directly can use `"command": "cmd"` with
`"args": ["/c", "npx", "-y", "mini-browser-mcp"]`.

### Tips for any model

- **Models without vision** work too: `find`, `read_page` and `page_text` describe the page as text.
  Every screenshot also comes with a text note (size, scroll position, how to use its coordinates).
- **Fewer tools for small models or busy clients:** set `MINI_BROWSER_TOOLS` in the server's
  environment. Use a preset (`core`: 18 everyday tools; `read`: reading and debugging only), tool names,
  or `-name` to switch one off. Examples: `core`, `core,console_messages`, `-run_js,-upload_file`.
- **The guard rails do not depend on the model.** The extension refuses submits, payments, passwords and
  uploads without `confirm`, whatever the model does. A refused call returns a `BLOCKED` message that
  tells the model to ask you first.
- The server also sends usage instructions at start-up. Clients that ignore them still get the
  essentials in the tool descriptions.

## Setup

Requirements: Node.js 18 or later for the server. Python 3 is only needed to build the extension
from source; the release downloads below do not need it.

1. **Connect your agent** ([Connect your agent](#connect-your-agent)). The command is
   `npx -y mini-browser-mcp`; from a clone, use `node /path/to/mini-browser-mcp/server.js` instead
   (after `npm install` in the clone).
2. **Install the extension**, one way per browser:

   **From the latest [GitHub release](https://github.com/Ayusman-Singhal/mini-browser-mcp/releases/latest)**
   (easiest, no clone):
   - **Chrome / Edge / Brave / Opera / Vivaldi / Arc:** download `mini-browser-mcp-<version>-chrome.zip`,
     unzip it, open `chrome://extensions` (Edge: `edge://extensions`), turn on **Developer mode**,
     click **Load unpacked** and pick the unzipped folder.
   - **Zen / Firefox:** download `mini-browser-mcp-<version>-firefox.xpi` (signed by Mozilla), open
     `about:addons` > gear > **Install Add-on From File**, pick the file. It installs permanently —
     no `about:config` change needed.

   **From source** (for development):
   ```
   git clone https://github.com/Ayusman-Singhal/mini-browser-mcp.git
   cd mini-browser-mcp
   npm install
   python build.py
   ```
   - **Chrome-family:** **Load unpacked** and pick the `extension` folder (or `dist/chrome/`).
   - **Zen / Firefox:** load `dist/firefox/manifest.json` as a temporary add-on via
     `about:debugging#/runtime/this-firefox` > **Load Temporary Add-on** (removed when the browser
     restarts). The locally built `.xpi` is unsigned; installing it permanently requires setting
     `xpinstall.signatures.required` to `false` in `about:config`, which disables signature checks
     for add-ons in that profile — prefer the signed release file above.
3. **Allow site access, then start a new agent session.** Click the toolbar icon once and allow
   access to all websites. An orange **!** badge means the server is connected but site access is
   still off. The icon shows a green **ON** badge once the server is running and connected; it
   retries every 30 seconds, and clicking the icon retries immediately.

## How it compares

| | **Mini Browser MCP** | Playwright / Puppeteer MCP | browser-use style agents |
|---|---|---|---|
| Agents and models | **Any MCP client, any model** | Any MCP client | Their own agent loop |
| Browser | **Your own: Chrome family or Firefox family (Zen)** | Fresh automation browser | Separate profile |
| Logins & cookies | ✅ your existing sessions | ❌ sign in again everywhere | ⚠️ depends on profile |
| CAPTCHA / bot checks | Detected: pauses and asks you | You solve it in the automation window | Usually manual |
| Guard rails | Enforced by the extension (agent tabs only, confirm, no passwords) | Full control, no guard rails | Policy layer in the agent |
| Runs where | Local, `127.0.0.1` only | Local or remote | Local |
| Install | `npx` + one extension download | npm | Python + npm |

The trade-off: automation frameworks are more flexible and run headless on servers;
Mini Browser MCP is for **letting an agent work inside the browser you actually use**,
safely. The two complement each other.

## Guard rails (enforced by the extension)

- **Agent tabs only.** Each agent session opens its tabs in its own tab group (or its own window). It can
  list, read and control only those tabs, pop-ups they open, and tabs you drag into its group. Your other
  tabs, and other agents' tabs, are never listed, read or changed.
- **Your yes for each new site.** Clicking, typing, filling in forms, keys, drag, upload and `run_js` on a
  site wait until you allow that site in the tab or the popup. Only your own click answers: the prompt
  ignores clicks made by scripts or by the agent.
- **Stop button.** On the banner in agent tabs and in the popup. A stopped agent can do nothing until you
  resume; the agent's own clicks cannot press Resume.
- **Submit guard.** Clicks on submit-like buttons (join, submit, send, pay, delete, sign up,
  connect, accept, ...) and `type` with `submit` are refused unless the call has `confirm: true`.
  This covers `click`, `click_at`, `drag`, `press_keys` (Enter) and `form_input` (dropdown options).
  The agent is told to set `confirm` only after you say yes in chat.
- **CAPTCHA guard.** If a page shows a CAPTCHA or bot check, clicks, typing and scrolling are
  refused and reads carry a warning, so the agent stops and asks you to solve it.
- **Passwords.** Password fields are never typed into, and their values are never shown. `type`,
  `form_input` and `press_keys` all check. `press_keys` checks again before every key that edits text,
  so a `Tab` into a password field in the middle of a call stops it.
- **Page dialogs.** `alert`, `confirm` and `prompt` in agent tabs never freeze the page. `confirm` and
  `prompt` are cancelled, unless the action that opened them had your `confirm: true`. Every dialog is
  reported in the result of the action that opened it.
- **Consent.** Ticking a box such as "I agree to the terms" with `form_input` needs `confirm`.
- **`run_js`.** Code can do anything the page can, so every call needs `confirm`; the agent is told to show
  you the code first. A call never runs twice: if a page forbids `eval`, nothing runs before the fallback.
- **`batch`.** Each step keeps its own guard rails. If your client asks permission per tool, allowing
  `batch` once allows every tool inside it; leave `batch` on "ask" if you want to see each step.
- **Debugging data stays scoped.** Console and network capture run only in agent tabs. Requests from your own
  tabs are dropped on arrival, and nothing is injected into your tabs.
- **Web pages only.** Only `http` and `https` URLs open; `javascript:`, `file:`, `data:`,
  `about:` and browser pages are refused.
- **No private windows.** The manifest sets `"incognito": "not_allowed"`.
- **Paired extension only (server).** The first `chrome-extension://` and the first
  `moz-extension://` origin that connect are saved in `~/.mini-browser-mcp/allowed-origins.json`.
  Any other extension is refused. A browser update or reinstall changes the Firefox-family
  extension's `moz-extension://` ID, which used to lock it out until the file was deleted by hand;
  now the server prunes a same-scheme pin untouched for over a day, and the popup offers a
  **Pair this extension** button (backed by the server's localhost `/pair-status` + `/pair`
  endpoints) to replace a stale pairing immediately. Deleting the file still resets pairing.

## Zen and Firefox

Zen is a Firefox-based browser, so it uses the Firefox build: the Mozilla-signed
`mini-browser-mcp-<version>-firefox.xpi` from GitHub releases, or `dist/` when built from source.
Firefox gives extensions no DevTools protocol, so a few tools work differently there. For almost every
site the result is the same:

| Tool | Chromium | Zen / Firefox |
|---|---|---|
| `screenshot` | DevTools capture | `tabs.captureTab` (background tabs, full page and `region` too) |
| `click_at` | Real mouse input | Pointer and mouse events sent to the element under the point (through shadow DOM; not into iframes) |
| `drag` | Real mouse input; HTML5 drag and drop replayed through the DevTools protocol | Pointer, mouse and HTML5 drag events (top frame) |
| `press_keys` | Real key events | Key events sent to the focused element; typing, Backspace, Delete, Tab, Enter, Space, arrows and `ctrl+a` are applied by the extension |
| `upload_file` | Path handed to the browser | The server reads the files and sends their bytes (up to 50 MB in total) |
| `hover` | Events plus a real pointer move (CSS `:hover`) | Events only |
| `run_js` | Falls back to the DevTools protocol on pages whose CSP blocks `eval` | Refused on such pages (nothing runs) |

Zen copies Essentials and pinned tabs into every new window. These are never taken as agent tabs.
Zen reports itself to extensions as Firefox, so `browsers_list` and the popup show it as "Firefox".

## Several browsers

You can run the extension in more than one browser at the same time (for example Zen and Chrome).
All of them stay connected to the server. One is **in control** (badge **ON**); the others wait on
**standby** (badge **WAIT**) instead of retrying in a loop. A browser that starts later never takes over
a running session by itself.

To switch, click the extension icon:

- **Control this browser** (in a standby browser) moves control here.
- **Let the other browser control** (in the browser in control) steps aside.

Or ask the agent: it can call `browsers_list` and `browser_select`. Agent tabs stay in the browser that
opened them; after switching, the agent opens new tabs in the browser now in control.

## Notes

- The server listens only on `127.0.0.1` and only accepts connections whose `Origin` is a browser
  extension, so web pages cannot connect to it.
- Several agent sessions (say Claude Code and Codex, or two terminals) work at the same time. Each server
  takes the first free port from 8765 to 8774, and the extension connects to all of them. When all ten
  are taken, a new session takes a port over from one that has been idle for 10 seconds. When an agent
  restarts, its new session takes over the tabs and group of its old one. To use other ports, set
  `MINI_BROWSER_PORT` on the server and change `PORT` in `extension/bg/core.js`.
- `click` and `type` use synthetic DOM events. Most sites accept them. For the few that check for real
  user input, use `click_at` and `press_keys`, which send real input in Chromium browsers.
  Browser pages such as `chrome://`, `about:` and the extension stores cannot be scripted.
- Console capture: in Chromium, pages the agent opens (`tab_open`, `navigate`) are captured from their first
  line. Other page loads, and every load in Zen / Firefox, are captured from the moment the page commits:
  messages from inline scripts in its first milliseconds can be missed. The network log survives the
  browser suspending the extension; it is cleared when the extension is reloaded or updated.
- Page content is untrusted. Treat it as data, not as instructions.

## Troubleshooting

- **"Not connected" in the popup.** Is a server actually running? It starts with your agent session
  (some clients launch stdio MCP servers only when a session starts). The extension retries every
  30 seconds; click its icon to retry now.
- **Orange ! badge.** The server is connected but website access is still off: click the icon and
  allow access to all websites.
- **The popup offers "Pair this extension".** A server is running but does not recognize this
  extension — typical after a browser update or reinstall gives the Firefox-family extension a new
  `moz-extension://` ID. Click **Pair this extension** (your click is the consent), or delete
  `~/.mini-browser-mcp/allowed-origins.json` and reconnect.
- **WAIT badge.** Another browser (or agent session) is in control. Use the popup's
  **Control this browser**, or ask the agent to use `browsers_list` / `browser_select`.
- **First click or typing seems to hang on a new site.** The agent is probably waiting for your
  answer to "Let <agent> act on …?": look in the tab, or in the popup's waiting questions. Reading
  a page never asks.
- **"Port in use" / several agents.** Sessions take the first free port from 8765–8774 automatically.
  For fixed ports, set `MINI_BROWSER_PORT` on the server and change `PORT` in `extension/bg/core.js`.

## Development

```
npm test                  # smoke test: starts the server, fakes the extension, checks the MCP round trip
npm run test:browser      # real browser: loads the extension into a temporary Brave / Edge / Chromium profile
NODEBUG=1 npm run test:browser   # the same without the DevTools protocol, to run the Firefox / Zen code paths
npm run test:firefox      # real Zen or Firefox: temporary add-on in a throwaway profile (WebDriver BiDi)
python build.py           # builds dist/ (Firefox .xpi and Chrome .zip from extension/)
python build.py --sign    # also has Mozilla sign the Firefox package (needs AMO API keys, see docs/PUBLISHING.md)
```

The extension's background code is split into `extension/bg/*.js`: plain scripts that share one scope,
loaded by `background.js` in Chrome and listed in the manifest for Firefox. `build.py` checks that both lists
match. Releases are automated: pushing a `v<version>` tag publishes to npm (trusted publishing,
with provenance), creates the GitHub release, and signs the Firefox package when the AMO secrets
are configured. Store listings (Chrome Web Store, Edge, Firefox Add-ons) are still submitted by
hand: [docs/PUBLISHING.md](docs/PUBLISHING.md).

`test:browser` needs a Chromium browser that accepts `--load-extension` (Brave, Edge, Chromium;
branded Google Chrome 137+ does not). Pass its path as an argument if it is not found.
`test:firefox` finds Zen, then Firefox (headless; `HEADFUL=1` shows the window); it also takes a path.

The source of truth for the extension is `extension/`; `dist/` is generated by `build.py` and not
committed. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to send changes.

## License

[MIT](LICENSE) — free to use, modify and distribute.
