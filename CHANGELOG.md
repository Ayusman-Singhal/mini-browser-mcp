# Changelog

## Unreleased

- `docs/protocol.md`: the server↔extension wire protocol — call/result shapes, control messages
  (`hello`, `state`, `ping`, `activate`, `release`), reconnects, several browsers and sessions,
  port handoff, and origin pairing including the popup's `/pair` repair (#2).
- CAPTCHA guard broadened: GeeTest, PerimeterX/HUMAN, DataDome, Kasada and Imperva/Incapsula
  frames, PerimeterX/GeeTest widgets, and more bot-check phrases. Invisible and hidden widgets
  still do not trigger it; browser tests now cover both directions (#1).

## 0.9.1

Docs and packaging cleanup; no server or extension behavior changes.

Packaging

- Releases are automated: pushing a `v<version>` tag runs the tests, builds both browser packages,
  publishes to npm by trusted publishing (OIDC, with provenance — no long-lived token, no 2FA
  bypass), creates the GitHub release with the packages attached, and signs the Firefox package
  with Mozilla when AMO credentials are configured in CI. npm `latest` and the GitHub release now
  move with the version again (they had been stuck at 0.5.4).

README

- Setup rewritten around the latest GitHub release: download the Chrome zip (Load unpacked) or the
  signed Firefox `.xpi` (installs permanently, no `xpinstall.signatures.required` change needed);
  building from source is now marked as the development path, with its unsigned-`.xpi` caveat.
- New Troubleshooting section: "Not connected", the orange ! badge, the Pair this extension button,
  WAIT standby, the site-permission question, and ports.

## 0.9.0

Pairing repair, so a browser update stops bricking the connection.

Fixes

- Reinstalling or updating the extension in Zen/Firefox assigns a new `moz-extension://` ID, and the
  server's first-per-scheme pin then refused every handshake: the popup only said "Not connected"
  while the background looped failed WebSocket attempts on every port. Now a same-scheme pin untouched
  for over a day is pruned on connect and the newcomer paired, and the popup probes each server's new
  localhost `/pair-status` endpoint: when a server is running but doesn't recognize this extension, it
  says so and offers a **Pair this extension** button (POST `/pair`, your click is the consent) that
  replaces the stale pin and reconnects. Deleting `~/.mini-browser-mcp/allowed-origins.json` still
  resets pairing manually.

## 0.8.0

Several agents at once, and your yes before acting on a new site.

Several agent sessions side by side

- Each agent session (one MCP server) gets its own tab group, color, tabs, banner and Stop. Two agents, say
  Claude Code and Codex, now work at the same time instead of taking turns: each server takes the first free
  port from 8765 to 8774 and the extension connects to all of them. A session cannot see or use another
  session's tabs; `tabs_list` shows only its own.
- When an agent restarts, its new session takes over the tabs and group of its old one.
- Taking a port over from an idle session (0.7) now happens only when all ten ports are taken.
- Stop and Resume work per agent, from its banner or from the popup.

Site permissions (like Claude in Chrome)

- The first time an agent clicks, types, fills in a form, presses keys, drags, uploads or runs a script on a
  site, the tab asks "Let Codex act on example.com?": Allow (for this agent session), Always allow, or Block
  (for this session). The call waits up to 25 s for the answer, then tells the agent to ask you.
  Reading pages never asks.
- Only the user's own click answers: the prompt ignores clicks made by scripts or by the agent.
- The popup shows waiting questions, lists the always-allowed sites (remove with ×), and can turn the
  question off. The badge shows ASK while a question waits.

New tool

- `gif_record`: records the agent's next steps as an animated GIF, as the user sees them (page, banner,
  cursor and action labels). `start`, then `stop` saves it (default: the Downloads folder) and returns the
  path. Encoded in the extension: one palette, only the changed part of each frame. At most 150 frames.

Better tools

- `read_page` in Chromium builds the page outline from the browser's accessibility tree: real roles and
  accessible names (an icon button is named by its image's alt text), landmarks, headings, and hidden
  content left out. Element numbers still work with every tool.
- Console capture in Chromium starts before the first line of pages the agent opens with `tab_open` or
  `navigate`, so the first inline `console.log` is kept.
- The network log is saved to session storage every 2 s, so it survives the browser suspending the extension.

Fixes

- Zen and Firefox: every tool failed with "restoreNet is not defined". Firefox runs a background script's
  promises before it loads the next script, so start-up code reached into files not loaded yet. Start-up
  now waits until every background script is loaded.
- `tab_open` reported `about:blank` while a slow page was still loading; it now reports the address loading.

Popup

- Lists the connected agents with their group color, tab count, and Stop / Resume; site questions and
  settings; where agent tabs open.

Tests

- `npm run test:firefox`: the extension in real Zen or Firefox (temporary add-on, throwaway profile, WebDriver
  BiDi). Runs the same checks as `test:browser`, answers the site question with a real click, records a GIF,
  and checks two agent sessions. The checks both browser tests share are in `tests/common-checks.js`.

Packaging

- The extension's background code is split into `extension/bg/*.js` (plain scripts, one shared scope);
  `build.py` checks that Chrome's loader and Firefox's manifest list the same files.
- Extension icons.
- Firefox add-on id: `mini-browser-mcp@ayusman-singhal.github.io` (was `mini-browser-mcp@local`), the id for
  Firefox Add-ons.
- Store screenshots in `docs/store/screenshots/`.
- `python build.py --sign` has Mozilla sign the Firefox package (with your AMO API keys), so release Firefox
  and Zen install it without `xpinstall.signatures.required`.
- `PRIVACY.md`, store listings and permission justifications (`docs/store/`), and the release steps for npm,
  the Chrome Web Store, Edge and Firefox Add-ons (`docs/PUBLISHING.md`).

## 0.7.0

One browser MCP for every agent and every browser: the tools of Claude in Chrome for Claude Code, Codex,
OpenCode, Gemini CLI, Kimi CLI, Cursor, VS Code, Zed and other MCP clients, with any model, in Chrome-family
browsers and in Zen / Firefox.

Looks and works like Claude in Chrome

- Agent tabs open in a tab group in your own window, named after the agent ("Claude Code", "Codex",
  "OpenCode"...; from the MCP client, or `MINI_BROWSER_AGENT_NAME`). The popup can switch back to a
  separate agent window. Browsers without tab groups keep the window.
- Drag one of your tabs into the group to share it with the agent; drag it out to take it back.
- While the agent works: glowing border, a "<agent> is working here" banner with Stop, and a cursor that
  shows each action. Hidden from the agent's screenshots and page reads; fades after 30 s of quiet.
- Stop (banner or popup) refuses every call until Resume. The badge shows STOP meanwhile.
- `tabs_list` shows which tabs are in the agent's group. Manifest: adds `tabGroups`.

Several agent sessions

- A second agent session no longer fails with "port in use": its next tool call takes the browser over
  from the other session once that one has been idle for 10 s (otherwise it is told who is using it).
  The extension reconnects at once and the tab group takes the new agent's name.

New tools

- `read_page`: page outline (landmarks, headings) with the numbered elements inside it.
- `find`: find elements from a few words, best matches first. Knows common synonyms
  ("login" finds "Sign in", "cart" finds "Basket").
- `form_input`: dropdown options by label or value, checkboxes, switches, radios, date / range fields.
  Consent boxes ("I agree...") need `confirm`.
- `drag`: drag between two screenshot points (sliders, sortable lists, HTML5 drag and drop).
- `hover`, by element or screenshot point (Chromium also moves the real pointer, for CSS `:hover`).
- `wait_for`: wait for text or an element to appear or disappear.
- `console_messages` and `network_requests` for debugging, captured in agent tabs only.
- `run_js`, blocked unless `confirm` is true on every call.
- `resize_window` for the agent window.
- `batch`: up to 20 tool calls in one round trip. It stops at the first error unless told otherwise.

Better tools

- `click_at`: `button` (left, right, middle), `clicks` (double, triple) and `modifiers` (ctrl-click...).
- `scroll`: scroll the panel under a screenshot point (`x`, `y`), or bring an element into view
  (`index`, `selector`, `text`).
- `screenshot`: `region` captures part of the page enlarged, to read small text. Every screenshot comes
  with a text note (size, scroll position, how to use its coordinates), also useful for models without vision.
- Page dialogs no longer freeze agent tabs: `alert` is acknowledged, `confirm` / `prompt` are cancelled
  unless the action had `confirm: true`. Each dialog is reported in the action's result and in `console_messages`.
- `click` focuses text fields, so `press_keys` can type right after it.
- `tabs_list` marks the current tab (the one used when `tabId` is left out).
- Element tools see inside open shadow DOM. Element lists show state (value, checked, expanded,
  disabled). Password, one-time-code and card fields never show their value.
- Form fields are named by their `<label>`, `aria-label` or `aria-labelledby` instead of their value.

Zen and Firefox

- `click_at`, `drag`, `press_keys` and `upload_file` now work without the DevTools protocol.
  `upload_file` gets the file bytes from the server (up to 50 MB).
- Manifest: adds `webRequest` and `webNavigation` (read only). The Firefox minimum is now 128.

Any MCP client

- Tool schemas use one plain type per property (Gemini and some OpenAI-compatible clients reject type lists).
  A test checks that every schema stays portable.
- `MINI_BROWSER_TOOLS` offers fewer tools: presets `core` and `read`, names, or `-name` to switch one off.
- `resources/list`, `resources/templates/list` and `prompts/list` answer with empty lists.
- MCP protocol 2025-11-25 supported. The server version now comes from `package.json`.
- README: setup for Claude Code, Codex, OpenCode, Gemini CLI, Qwen Code, Kimi CLI, Cursor, VS Code, Zed,
  Cline and others, and a table that maps Claude in Chrome tools to these tools.

Security fixes

- `press_keys` checked the password guard only once per call: `["Tab", "a"]` could type into a
  password field after `Tab` moved focus there. It now checks before every key that edits text
  (Chromium and Zen / Firefox).
- `run_js` could run the code twice: a failed call (for example after the code navigated) was retried
  through the DevTools protocol. Now only a page that forbids `eval` uses that fallback, and that is
  detected before the code runs.
- `click_at` described a far ancestor (such as `<body>`) when no clickable element was within
  6 levels. This could trip the submit guard on a harmless click. It now uses the element itself.

Other fixes

- `wait_for` reports an invalid CSS selector at once instead of timing out, and accepts `timeout_ms: 0`.
- `navigate` could return before the new page started loading, and report the old page.
- Network events that arrive while the extension restarts are kept for agent tabs instead of dropped.
- `click` reported the element's text from after the click.
- Agent tabs open blank and are claimed before the page loads, so capture covers the first load.

Tests

- `npm run test:browser`: loads the extension into a temporary Chromium profile and checks the tools and
  guard rails on a real page. `NODEBUG=1` runs the Zen / Firefox code paths.

## 0.5.8

- `click_at` takes `hold_ms` (0-10000) to keep the mouse button down, for press-and-hold buttons such as
  "Hold to confirm". The submit guard still applies.

## 0.5.7

- New tool `press_keys`: types text and presses keys (Enter, Tab, Escape, arrows, `ctrl+a`, ...) in the
  focused element through real keyboard input. Reaches shadow DOM such as date pickers and rich editors.
  Pressing Enter needs `confirm`.
- New tool `click_at`: real mouse click at a point from a screenshot, for elements that `page_elements`
  cannot list (shadow DOM, canvas, custom widgets). The element under the point is checked first, so
  submit-like targets still need `confirm`.
- Both use the DevTools protocol and need a Chromium browser (Chrome, Edge, Brave).

## 0.5.6

- Several browsers at once: every browser running the extension stays connected. One is in
  control (badge ON), the others wait on standby (badge WAIT) instead of retrying and failing.
  A later browser never takes over a running session by itself.
- New toolbar popup: shows which browser is in control, with **Control this browser** and
  **Let the other browser control** buttons, plus site-access and retry buttons.
- New tools `browsers_list` and `browser_select` so the agent can switch browsers on request.
  A browser on standby refuses commands.
- New tool `upload_file`: attaches local files to a page's file input (for example a video
  upload) through the DevTools protocol. Blocked unless `confirm: true`; the server checks the
  paths exist and are absolute first. Chromium browsers only.
- `page_elements` and text clicks now include radio buttons, checkboxes and switches (`role=radio`, `role=checkbox`, `role=switch`, native inputs), so forms like YouTube Studio's work.
- Tests extended to 31 checks covering standby, switching, release and the new tools.

## 0.5.5

- Every tool now declares MCP tool annotations: `title`, `readOnlyHint`, `destructiveHint`,
  `idempotentHint` and `openWorldHint`, set to match real behaviour (so hosts can warn before
  invoking destructive tools like `tab_close`).
- Tests moved to `tests/server.test.js` and extended to 24 checks: every declared tool is now
  exercised end to end through the relay, and the annotations are asserted.
- README: npx quick start, comparison table, star call-to-action.

## 0.5.4

- Sticky extension connection: the first browser to connect owns the session. A second
  browser running the extension is refused (with a message) until the first one
  disconnects, instead of both fighting over the WebSocket and losing agent-tab state.
- MCP `initialize` negotiates the protocol version properly: echoes a requested version
  if supported, otherwise answers with `2025-06-18`.
- The server retries binding its port every 30 s when another session holds it, instead
  of staying broken until restarted.
- `build.py` fails fast when `extension/manifest.json` and `package.json` versions
  disagree.
- CI also runs `python build.py`.

## 0.5.3

- First public release.
- MCP server (10 tools: tabs, navigate, page_text, page_elements, click, type, scroll,
  screenshot) with a companion extension for Chromium browsers and Firefox 121+.
- Guard rails: agent tabs only, submit guard, CAPTCHA guard, no password typing,
  http(s)-only URLs, no private windows, trust-on-first-use extension pairing.
- Published on npm as `mini-browser-mcp`.
